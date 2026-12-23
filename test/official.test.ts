import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InfoData, RegistryListData, SearchData } from '../src/types.js';
import { cleanupTmp, sandbox } from './helpers.js';

let server: Server;
let url = '';
beforeAll(async () => {
  // A minimal Agenteca server: the package list of GET /api/v1/packages.
  // The version of a package and its files: what ahub reads to show it without git.
  const COMMIT = 'c'.repeat(40);
  const SKILL = '---\nname: review\ndescription: Reviews a diff.\n---\nRead the diff.\n';
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/v1/packages/1/versions/1.0.0') {
      res.end(JSON.stringify({ version: '1.0.0', commit: COMMIT, treeSha256: 'sha256:abc' }));
      return;
    }
    if (req.url === '/api/v1/packages/1/versions/1.0.0/files') {
      res.end(
        JSON.stringify({
          files: [
            { path: 'apm.yml', size: 30, content: 'name: code-review\nversion: 1.0.0\n' },
            { path: '.apm/skills/review/SKILL.md', size: SKILL.length, content: SKILL },
            { path: 'logo.png', size: 2048, content: null },
          ],
        }),
      );
      return;
    }
    if (req.url === '/api/v1/packages/1?lang=en') {
      res.end(JSON.stringify({ id: 1, examples: ['Review my last commit', 42] }));
      return;
    }
    if (!req.url?.startsWith('/api/v1/packages?')) {
      res.statusCode = 404;
      res.end('{}');
      return;
    }
    // The server searches: ahub shows its answers as they are.
    const review = req.url.includes('q=review');
    // The catalog translates the description when ahub asks in French.
    const fr = req.url.includes('lang=fr');
    res.end(
      JSON.stringify({
        items: [
          {
            id: 1,
            name: 'code-review',
            source: 'acme/code-review#v1.0.0',
            title: fr ? 'Relire du code' : 'Review code',
            description: fr ? 'Relit une modification' : 'Reviews a diff',
            descriptionLanguage: fr ? 'fr' : null,
            latestVersion: '1.0.0',
            tools: ['claude'],
            webUrl: 'https://agenteca.example/packages/1',
            stars: 1234,
            rating: { average: 4.5, count: 12 },
          },
          ...(review
            ? []
            : [{ id: 2, name: 'legacy', source: 'acme/legacy#v1.0.0', latestVersion: '1.0.0' }]),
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
    expect(human).toContain('★ 4.5/5 (12)  GitHub ☆ 1234\n  Review code\n  Reviews a diff');
    expect((await sb.text(['registry', 'list'])).out).toContain('agenteca (official)');

    const off = await sb.json(['registry', 'remove', 'agenteca']);
    expect(off.envelope.ok).toBe(true);
    expect((await sb.json<RegistryListData>(['registry', 'list'])).envelope.data!.registries).toEqual([]);
    expect((await sb.json<SearchData>(['search', 'review'])).envelope.warnings[0]!.code).toBe('NO_REGISTRY');

    const on = await sb.json(['registry', 'add', url]);
    expect(on.envelope.data).toEqual({ name: 'agenteca', url, kind: 'server', builtIn: true });
    expect((await sb.json<RegistryListData>(['registry', 'list'])).envelope.data!.registries).toHaveLength(1);
  });

  it('shows a package of the catalog from the files its server indexed, with no git', async () => {
    // No mirror and no network: the repository acme/code-review cannot be cloned.
    const sb = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url });
    const info = await sb.json<InfoData>(['info', 'code-review', '--files']);
    expect(info.envelope.ok).toBe(true);
    expect(info.envelope.data).toMatchObject({
      name: 'code-review',
      title: 'Review code',
      version: '1.0.0',
      dep: 'acme/code-review#v1.0.0',
      commit: 'c'.repeat(40),
      webUrl: 'https://agenteca.example/packages/1',
      contents: { skills: ['review'], scripts: [] },
      scan: { blocked: false },
      examples: ['Review my last commit'],
    });
    expect((await sb.text(['info', 'code-review'])).out).toContain(
      'What you can ask it:\n  - Review my last commit',
    );
    expect(info.envelope.data!.files).toEqual([
      {
        path: '.apm/skills/review/SKILL.md',
        size: expect.any(Number),
        text: expect.stringContaining('Read the diff.'),
      },
      { path: 'apm.yml', size: 30, text: 'name: code-review\nversion: 1.0.0\n' },
      { path: 'logo.png', size: 2048 },
    ]);
  });

  it('reads with git when the server does not serve the files', async () => {
    const sb = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url });
    // Package 2 has no version on the server (an older server, for instance): ahub falls back to
    // git, which cannot reach the repository in this test.
    const info = await sb.json<InfoData>(['info', 'legacy']);
    expect(info.envelope.ok).toBe(false);
    expect(info.envelope.error!.code).toMatch(/GIT_FAILED|RESOLUTION_FAILED/);
  });

  it('shows the descriptions in the language of ahub, when the catalog translated them', async () => {
    const sb = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url, AHUB_LANG: 'fr' });
    const found = await sb.json<SearchData>(['search', 'review']);
    expect(found.envelope.data!.results[0]).toMatchObject({
      name: 'code-review',
      title: 'Relire du code',
      description: 'Relit une modification',
      descriptionLanguage: 'fr',
    });
    const info = await sb.json<InfoData>(['info', 'code-review']);
    expect(info.envelope.data).toMatchObject({
      title: 'Relire du code',
      description: 'Relit une modification',
      descriptionLanguage: 'fr',
    });

    const en = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url, AHUB_LANG: 'en' });
    const enInfo = await en.json<InfoData>(['info', 'code-review']);
    expect(enInfo.envelope.data!.description).toBeUndefined();
    expect(enInfo.envelope.data!.descriptionLanguage).toBeUndefined();
  });
});
