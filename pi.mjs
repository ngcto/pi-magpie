import { createCatalog, KEY, TTL } from './catalog.mjs';

function piModels(routes) {
  return Object.values(routes).flatMap(({ api, baseURL, models }) => models.map(row => {
    const gemini = api === 'google-generative-ai';
    const native = !gemini && api !== 'openai-completions';
    return {
      id: row.id, name: row.name ?? row.id,
      input: gemini ? ['text'] : row.input ?? ['text'],
      contextWindow: row.contextWindow ?? 128000,
      maxTokens: row.maxTokens ?? 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      reasoning: Object.keys(row.reasoningEfforts ?? {}).length > 0,
      ...(row.reasoningEfforts && { thinkingLevelMap: row.reasoningEfforts }),
      ...(!gemini && row.compat && { compat: row.compat }),
      ...(native && { api, baseUrl: baseURL }),
    };
  }));
}

export default async function magpie(pi) {
  if (!process.env.MAGPIE_GW_URL || !process.env[KEY]) return;
  const catalog = createCatalog();
  let current;
  const config = {
    baseUrl: catalog.root + '/v1',
    apiKey: '$' + KEY,
    api: 'openai-completions',
    compat: { sendSessionAffinityHeaders: true },
    refreshModels: async () => piModels(await catalog.get({ force: true })),
  };
  async function refresh() {
    const routes = await catalog.get();
    if (routes === current) return;
    pi.registerProvider('magpie', { ...config, models: piModels(routes) });
    current = routes;
  }
  // If the first boot has no cache and the gateway is down, keep Pi usable.
  const safeRefresh = () => refresh().catch(() => {});
  await safeRefresh();
  let timer;
  pi.on('session_start', () => {
    timer ??= setInterval(safeRefresh, TTL).unref();
  });
  pi.on('session_shutdown', () => {
    clearInterval(timer);
    timer = undefined;
  });
}
