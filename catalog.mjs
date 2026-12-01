import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { parse } from 'yaml';

export const KEY = 'MAGPIE_API_KEY';
export const TTL = 300_000;
export const protocols = {
  magpie: ['openai-completions', '/v1'],
  'magpie-responses': ['openai-responses', '/v1'],
  'magpie-anthropic': ['anthropic-messages', ''],
  'magpie-gemini': ['google-generative-ai', '/v1beta'],
};
const fields = ['id', 'name', 'input', 'contextWindow', 'maxTokens', 'reasoningEfforts', 'compat'];

// The generator rejects browser fetch metadata, which Node's fetch adds too.
function gatewayRequest(url, { body, method, headers, signal }) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers, signal }, res => {
      resolve({ ok: res.statusCode === 200, status: res.statusCode, body: Readable.toWeb(res) });
    });
    req.on('error', reject);
    req.end(body);
  });
}

function normalize(raw, root) {
  const routes = {};
  const ids = new Set();
  for (const [name, entry] of Object.entries(raw)) {
    if (!Object.hasOwn(protocols, name)) throw new Error('Unknown Magpie route');
    const [api, suffix] = protocols[name];
    if (entry.api !== api || entry.baseURL !== root + suffix || entry.apiKeyEnv !== KEY ||
        !Array.isArray(entry.models)) throw new Error('Invalid Magpie route');
    const models = entry.models.map(row => {
      if (typeof row.id !== 'string' || !row.id || ids.has(row.id)) throw new Error('Invalid Magpie model ID');
      ids.add(row.id);
      return Object.fromEntries(fields.filter(k => Object.hasOwn(row, k)).map(k => [k, row[k]]));
    });
    routes[name] = { api, baseURL: root + suffix, apiKeyEnv: KEY, displayName: entry.displayName ?? name, models };
  }
  if (!ids.size) throw new Error('Empty Magpie catalog');
  return routes;
}

export function createCatalog({
  gateway = process.env.MAGPIE_GW_URL, key = process.env[KEY],
  dir = join(homedir(), '.cache', 'mausbot-magpie'), fetcher = gatewayRequest, now = Date.now,
} = {}) {
  if (!gateway || !key) throw new Error('Magpie gateway URL and API key are required');
  const url = new URL(gateway);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Magpie gateway must be a credential-free HTTPS URL');
  }
  const root = url.href.replace(/\/+$/, '').replace(/\/v1$/, '');
  const path = join(dir, createHash('sha256').update(JSON.stringify([root, key])).digest('hex') + '.json');
  let state, pending, retryAt = 0;
  const initial = readFile(path, 'utf8').then(text => {
    const disk = JSON.parse(text);
    if (disk.version === 1 && Number.isFinite(disk.at) && disk.at <= now()) {
      state = { at: disk.at, routes: normalize(disk.routes, root) };
    }
  }).catch(() => {});

  async function json(endpoint, body) {
    const response = await fetcher(root + endpoint, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Magpie catalog HTTP ${response.status}`);
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4_000_000) {
        await reader.cancel();
        throw new Error('Magpie catalog exceeded response limit');
      }
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  async function update() {
    try {
      const [generated, live] = await Promise.all([
        json('/v1/magpie/agent-config', {
          agent: 'dsh', gateway: root, key_env: KEY, version: '0.2.2-rc.5',
        }),
        json('/v1/models'),
      ]);
      const files = generated.files.filter(file => file.path === '.dsh/settings.yaml');
      if (files.length !== 1) throw new Error('Magpie did not return native dsh settings');
      const routes = normalize(parse(files[0].content)['llm-pi-ai'].providers, root);
      const native = new Set(Object.values(routes).flatMap(route => route.models.map(m => m.id)));
      const suffixes = new Set([...native].map(id => id.split('/').at(-1)));
      const chat = routes.magpie ??= {
        api: 'openai-completions', baseURL: root + '/v1', apiKeyEnv: KEY, displayName: 'Magpie', models: [],
      };
      for (const row of live.data) {
        if (row.type !== 'model' || !suffixes.has(row.id) || native.has(row.id)) continue;
        native.add(row.id);
        chat.models.push({
          id: row.id, name: row.display_name ?? row.id, input: ['text'],
          contextWindow: row.context_window, maxTokens: row.max_output_tokens,
        });
      }
      const snapshot = { version: 1, at: now(), routes: normalize(routes, root) };
      const serialized = JSON.stringify(snapshot);
      if (serialized.includes(key)) throw new Error('Unexpected credential in catalog');
      state = snapshot;
      const temp = path + '.' + randomUUID();
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(temp, serialized, { flag: 'wx', mode: 0o600 });
        await rename(temp, path);
      } finally {
        await rm(temp, { force: true });
      }
    } catch {
      retryAt = now() + 30_000;
      if (!state) throw new Error('Magpie catalog is unavailable and there is no cached catalog');
    }
    return state.routes;
  }

  return {
    root,
    async get({ force = false } = {}) {
      await initial;
      if (!force && state && (now() < retryAt || now() - state.at < TTL)) return state.routes;
      pending ??= update().finally(() => { pending = undefined; });
      return pending;
    },
  };
}
