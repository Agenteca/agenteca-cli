import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RegistryListData, SearchData } from '../src/types.js';
import { cleanupTmp, sandbox } from './helpers.js';

let server: Server;
let url = '';
beforeAll(async () => {
  // A minimal Agenteca server: the package list of GET /api/v1/packages.
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (!req.url?.startsWith('/api/v1/packages')) {
      res.statusCode = 404;
      res.end('{}');
      return;
    }
    res.end(
      JSON.stringify({
        items: [
          {
            name: 'code-review',
            source: 'acme/code-review#v1.0.0',
            description: 'Reviews a diff',
            latestVersion: '1.0.0',
            tools: ['claude'],
            webUrl: 'https://agenteca.example/packages/1',
            stars: 1234,
            rating: { average: 4.5, count: 12 },
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await cleanupTmp();
});

describe('official catalog', () => {
  it('is searched with no configuration, and can be turned off and on again', async () => {
    const sb = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url });
    const list = await sb.json<RegistryListData>(['registry', 'list']);
    expect(list.envelope.data!.registries).toEqual([
      { name: 'agenteca', url, kind: 'server', builtIn: true },
    ]);

    const found = await sb.json<SearchData>(['search', 'review']);
    expect(found.envelope.data!.results).toEqual([
      expect.objectContaining({
        name: 'code-review',
        registry: 'agenteca',
        webUrl: 'https://agenteca.example/packages/1',
        stars: 1234,
        rating: { average: 4.5, count: 12 },
      }),
    ]);
    expect(found.envelope.warnings).toEqual([]);
    const human = (await sb.text(['search', 'review'])).out;
    expect(human).toContain('https://agenteca.example/packages/1');
    expect(human).toContain('★ 4.5/5 (12)  GitHub ☆ 1234');
    expect((await sb.text(['registry', 'list'])).out).toContain('agenteca (official)');

    const off = await sb.json(['registry', 'remove', 'agenteca']);
    expect(off.envelope.ok).toBe(true);
    expect((await sb.json<RegistryListData>(['registry', 'list'])).envelope.data!.registries).toEqual([]);
    expect((await sb.json<SearchData>(['search', 'review'])).envelope.warnings[0]!.code).toBe('NO_REGISTRY');

    const on = await sb.json(['registry', 'add', url]);
    expect(on.envelope.data).toEqual({ name: 'agenteca', url, kind: 'server', builtIn: true });
    expect((await sb.json<RegistryListData>(['registry', 'list'])).envelope.data!.registries).toHaveLength(1);
  });
});
