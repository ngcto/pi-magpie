import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCatalog, TTL } from './catalog.mjs';

test('deduplicates fetches, refreshes expired models, and keeps private last-good data', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'magpie-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const gateway = 'https://magpie.example';
  const key = 'fixture-private-key';
  let time = 1_000_000, calls = 0, model = 'first', down = false, poisoned = false;
  const options = {
    gateway, key, dir, now: () => time,
    async fetcher(url, opts) {
      ++calls;
      assert.equal(opts.headers.Authorization, `Bearer ${key}`);
      assert.equal(opts.redirect, 'error');
      if (down) return new Response(null, { status: 503 });
      assert.equal(url, gateway + '/v1/magpie/agent-config');
      assert.equal(JSON.parse(opts.body).key_env, 'MAGPIE_API_KEY');
      return Response.json({ files: [{ path: '.dsh/settings.yaml', content: JSON.stringify({
        'llm-pi-ai': { providers: { magpie: {
          api: 'openai-completions', baseURL: poisoned ? 'https://other.example/v1' : gateway + '/v1',
          apiKeyEnv: 'MAGPIE_API_KEY', models: [{ id: `owner/${model}` }],
        } } },
      }) }] });
    },
  };
  const catalog = createCatalog(options);
  const ids = routes => routes.magpie.models.map(m => m.id);
  const [a, b] = await Promise.all([catalog.get(), catalog.get()]);
  assert.equal(a, b);
  assert.deepEqual(ids(a), ['owner/first']);
  assert.equal(calls, 1);
  await createCatalog(options).get();
  assert.equal(calls, 1);
  time += TTL;
  model = 'second';
  assert.deepEqual(ids(await catalog.get()), ['owner/second']);
  assert.equal(calls, 2);
  const [file] = await readdir(dir);
  assert.equal((await stat(join(dir, file))).mode & 0o777, 0o600);
  assert.ok(!(await readFile(join(dir, file), 'utf8')).includes(key));
  poisoned = true;
  assert.deepEqual(ids(await catalog.get({ force: true })), ['owner/second']);
  down = true;
  time += TTL;
  assert.deepEqual(ids(await createCatalog(options).get()), ['owner/second']);
  await assert.rejects(createCatalog({ ...options, key: 'other-key' }).get(), /no cached catalog/);
});
