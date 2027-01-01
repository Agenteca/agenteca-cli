import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChangeData, InfoData, PacksData, RegistryListData, SearchData } from '../src/types.js';
import { cleanupTmp, demoPackage, gitRepo, sandbox } from './helpers.js';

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
      // Only names are read: an address, an unknown application or a name that is not one is left out.
      const chatApps = [
        { app: 'claude-app', skills: ['review'], href: 'https://elsewhere.example/review.skill' },
        { app: 'gemini-app', skills: ['../../etc'] },
        { app: 'other-app', skills: ['review'] },
      ];
      res.end(JSON.stringify({ version: '1.0.0', commit: COMMIT, treeSha256: 'sha256:abc', chatApps }));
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
    if (req.url === '/api/v1/collections') {
      res.end(
        JSON.stringify({
          items: [
            {
              slug: 'writing',
              title: 'Writing',
              description: 'Write better.',
              translations: { fr: { title: 'Écriture', description: 'Écrire mieux.' } },
              packageCount: 1,
              webUrl: 'https://agenteca.example/collections/writing',
            },
            { slug: 'empty', title: 'Empty', description: '', translations: {}, packageCount: 0 },
            { slug: 'sales', title: 'Sales', packageCount: 1, choiceCount: 3 },
            { slug: '../bad', title: 'Bad', packageCount: 3 },
          ],
        }),
      );
      return;
    }
    if (req.url?.startsWith('/api/v1/packages?') && req.url.includes('collection=writing')) {
      const item = { id: 5, name: 'demo-pack', source: 'acme/demo-pack#v1.0.0', title: 'Write texts' };
      res.end(JSON.stringify({ items: [{ ...item, latestVersion: '1.0.0' }] }));
      return;
    }
    if (req.url?.startsWith('/api/v1/packages?') && req.url.includes('collection=sales')) {
      const item = (id: number, name: string, choice: object) => ({
        id,
        name,
        source: `acme/kit/${name}`,
        title: `Title of ${name}`,
        examples: [`Ask ${name}.`],
        choice,
      });
      res.end(
        JSON.stringify({
          items: [
            item(6, 'meetings', {
              kind: 'task',
              label: 'Prepare a meeting',
              selected: true,
              connections: false,
            }),
            item(7, 'proposals', { kind: 'task', label: 'Write a proposal', selected: false }),
            item(8, 'crm', { kind: 'app', label: 'Contacts', selected: false }),
          ],
        }),
      );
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
            examples: [fr ? 'Relis mon dernier commit.' : 'Review my last commit.'],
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

  it('lists the packs, shows one and installs it whole', async () => {
    const repo = await gitRepo(demoPackage('1.0.0'), 'v1.0.0');
    const sb = await sandbox({ 'github.com/acme/demo-pack': repo }, { AHUB_DEFAULT_REGISTRY: url });
    const all = await sb.json<PacksData>(['packs']);
    expect(all.envelope.data).toEqual({
      packs: [
        {
          name: 'writing',
          title: 'Writing',
          description: 'Write better.',
          registry: 'agenteca',
          count: 1,
          webUrl: 'https://agenteca.example/collections/writing',
        },
        { name: 'sales', title: 'Sales', registry: 'agenteca', count: 1, offeredCount: 2 },
      ],
      failures: [],
    });
    expect((await sb.text(['packs', '--lang', 'fr'])).out).toContain(
      'Écriture  (1 paquets)\n  Écrire mieux.\n  ahub add pack:writing',
    );
    const one = await sb.json<PacksData>(['packs', 'writing']);
    expect(one.envelope.data!.packs[0]!.packages).toEqual([
      expect.objectContaining({ name: 'demo-pack', registry: 'agenteca', title: 'Write texts' }),
    ]);
    const plan = await sb.json<ChangeData>(['add', 'pack:writing', '--tool', 'claude', '--dry-run']);
    expect(plan.envelope.data!.packages.map((p) => p.name)).toEqual(['demo-pack']);
    const done = await sb.json<ChangeData>(['add', 'pack:writing@agenteca', '--tool', 'claude', '--yes']);
    expect(done.envelope.ok).toBe(true);
    const none = await sb.json(['add', 'pack:cooking', '--tool', 'claude', '--yes']);
    expect(none.envelope.error).toMatchObject({ code: 'NOT_FOUND' });
    expect(none.envelope.error!.message).toContain('writing');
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
    const href = `${url}/api/v1/packages/1/versions/1.0.0/skills/review.skill?app=claude-app`;
    expect(info.envelope.data!.chatApps).toEqual([{ app: 'claude-app', skills: [{ name: 'review', href }] }]);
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

  it('ends an installation with something to ask, in the language of ahub', async () => {
    const repo = await gitRepo(
      { 'SKILL.md': '---\nname: review\ndescription: Reviews.\n---\nRead.\n' },
      'v1.0.0',
    );
    const mirrors = { 'github.com/acme/code-review': repo };
    const env = { AHUB_DEFAULT_REGISTRY: url };
    const sb = await sandbox(mirrors, env);
    const add = ['add', 'code-review', '--tool', 'claude'];
    expect((await sb.text([...add, '--dry-run'])).out).not.toContain('Review my last commit.');
    expect((await sb.text([...add, '--yes'])).out).toContain(
      'To try it, start a new conversation with Claude Code in this folder and ask, for example:\n  Review my last commit.\n',
    );
    // Nothing new was installed: nothing to try.
    expect((await sb.text([...add, '--yes'])).out).not.toContain('Review my last commit.');

    const fr = await sandbox(mirrors, { ...env, AHUB_LANG: 'fr' });
    const all = await fr.text(['add', 'code-review', '--global', '--tool', 'claude,cursor', '--yes']);
    expect(all.out).toContain(
      'Pour l’essayer, ouvrez une nouvelle conversation avec votre assistant et demandez par exemple :\n  Relis mon dernier commit.\n',
    );
    // A package named by its repository: the catalog is not asked about it.
    const named = await (
      await sandbox(mirrors, env)
    ).json<ChangeData>([...['add', 'acme/code-review', '--tool', 'claude', '--yes']]);
    expect(named.envelope.data!.applied).toBe(true);
    expect(named.envelope.data!.examples).toBeUndefined();
  });

  it('installs what a pack takes, or what is chosen in it, without the services nobody asked for', async () => {
    const skill = (name: string) => `---\nname: ${name}\ndescription: Do ${name}.\n---\n`;
    const server = (name: string) => ({ type: 'http', url: `https://${name}.example/mcp` });
    const kit = await gitRepo({
      'meetings/.claude-plugin/plugin.json': '{"name":"meetings"}',
      'meetings/skills/meetings/SKILL.md': skill('meetings'),
      'meetings/.mcp.json': JSON.stringify({ mcpServers: { crm: server('crm'), chat: server('chat') } }),
      'proposals/SKILL.md': skill('proposals'),
      'crm/.claude-plugin/plugin.json': '{"name":"crm"}',
      'crm/.mcp.json': JSON.stringify({ mcpServers: { crm: server('crm') } }),
    });
    const sb = await sandbox({ 'github.com/acme/kit': kit }, { AHUB_DEFAULT_REGISTRY: url });
    const names = (r: { envelope: { data: ChangeData | null } }) =>
      r.envelope.data!.packages.map((p) => [p.name, p.contents.mcpServers, p.leftOut ?? []]);

    const list = await sb.json<PacksData>(['packs']);
    expect(list.envelope.data!.packs.find((p) => p.name === 'sales')).toMatchObject({
      count: 1,
      offeredCount: 2,
    });
    const shown = (await sb.json<PacksData>(['packs', 'sales'])).envelope.data!.packs[0]!;
    expect(shown.packages!.map((p) => p.name)).toEqual(['meetings']);
    expect(shown.offered!.map((p) => [p.name, p.choice!.kind])).toEqual([
      ['proposals', 'task'],
      ['crm', 'app'],
    ]);
    expect((await sb.text(['packs', 'sales'])).out).toContain(
      'ahub add pack:sales --only meetings,proposals',
    );

    const whole = await sb.json<ChangeData>(['add', 'pack:sales', '--tool', 'claude', '--dry-run']);
    expect(names(whole)).toEqual([['meetings', [], ['crm', 'chat']]]);
    expect((await sb.text(['add', 'pack:sales', '--tool', 'claude', '--dry-run'])).out).toContain(
      'meetings: crm, chat',
    );
    const args = ['add', 'pack:sales', '--only', 'meetings,crm', '--tool', 'claude'];
    const chosen = await sb.json<ChangeData>([...args, '--yes']);
    expect(names(chosen)).toEqual([
      ['meetings', [], ['crm', 'chat']],
      ['crm', ['crm'], []],
    ]);
    expect(chosen.envelope.data!.examples).toEqual(['Ask meetings.', 'Ask crm.']);
    // Added by itself, a package connects what it brings; the pack does not take that away afterwards.
    const alone = await sb.json<ChangeData>(['add', 'acme/kit/meetings', '--tool', 'claude', '--yes']);
    expect(names(alone)[0]).toEqual(['meetings', ['crm', 'chat'], []]);
    const again = await sb.json<ChangeData>(['add', 'pack:sales', '--tool', 'claude', '--dry-run']);
    expect(names(again)[0]).toEqual(['meetings', ['crm', 'chat'], []]);
    const off = await sb.json<ChangeData>(['add', 'acme/kit/meetings', '--no-connections', '--dry-run']);
    expect(names(off)[0]).toEqual(['meetings', [], ['crm', 'chat']]);

    const unknown = await sb.json(['add', 'pack:sales', '--only', 'crm,other', '--dry-run']);
    expect(unknown.envelope.error).toMatchObject({
      code: 'NOT_FOUND',
      message: expect.stringContaining('other'),
    });
    const alonely = await sb.json(['add', 'acme/kit/crm', '--only', 'crm', '--dry-run']);
    expect(alonely.envelope.error?.code).toBe('USAGE');
  });
});
