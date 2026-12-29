import { contentFingerprint } from '@agenteca/core';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { credentialsPath, pendingLogin, storeCredential, tokenFor } from '../src/account.js';
import type { AccountData, PacksData, SearchData, SpacesData } from '../src/types.js';
import { cleanupTmp, commit, gitRepo, listTree, sandbox, type Sandbox } from './helpers.js';

const skill = (name: string, body = 'Follow the steps.'): string =>
  `---\nname: ${name}\ndescription: Does ${name}.\n---\n\n${body}\n`;
const ACME = 'acme-1a2b3c4d';
const OTHER = 'other-5e6f7a8b';

interface Extension {
  space: string;
  name: string;
  files: Record<string, string>;
  /** Tokens of the people who see it. */
  seen: string[];
  scan?: string;
}
interface World {
  /** Token → spaces, with the rule that this person has in each. */
  people: Record<string, Record<string, string>>;
  extensions: Record<number, Extension>;
  accepted: Array<{ source: string; packs: Array<{ slug: string; selected: boolean }> }>;
  /** What the other space accepts. */
  othersAccepted: World['accepted'];
  down: boolean;
}
let world: World;
let server: Server;
let url: string;
let polls: string[];
const seen: Array<{ path: string; auth: string | undefined }> = [];

const PUBLIC = [
  { id: 1, name: 'pdf', source: 'acme/skills/pdf', slot: 'office', selected: true },
  { id: 2, name: 'docx', source: 'acme/skills/docx', slot: 'office', selected: true },
  { id: 3, name: 'slides', source: 'acme/skills/slides', slot: 'office', selected: false },
  { id: 4, name: 'quote', source: 'acme/skills/quote', slot: 'sales', selected: true },
];

beforeAll(async () => {
  server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url!, 'http://x');
    const auth = req.headers.authorization;
    seen.push({ path: pathname, auth });
    const send = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (world.down) return send(503, {});
    const token = auth?.replace('Bearer ', '') ?? '';
    const me = world.people[token];
    if (auth && !me) return send(401, { error: { code: 'TOKEN_INVALID', message: 'no' } });
    if (pathname === '/api/v1/auth/providers')
      return send(200, {
        github: { clientId: 'c', deviceCodeUrl: `${url}/device/code`, accessTokenUrl: `${url}/device/token` },
      });
    if (pathname === '/device/code')
      return send(200, {
        device_code: 'secret-device',
        user_code: 'ABCD-1234',
        interval: 0,
        expires_in: 900,
      });
    if (pathname === '/device/token') {
      const next = polls.shift() ?? 'authorization_pending';
      return send(200, next === 'ok' ? { access_token: 'gho_x' } : { error: next });
    }
    if (pathname === '/api/v1/auth/github/token') return send(200, { token: 'bob', user: { login: 'bob' } });
    if (pathname === '/api/v1/packages') {
      const q = searchParams.get('q') ?? '';
      const pack = searchParams.get('collection');
      return send(200, {
        items: PUBLIC.filter((p) => p.name.includes(q) && (!pack || p.slot === pack)).map((p) => ({
          ...p,
          tools: ['claude'],
          ...(pack ? { choice: { kind: 'task', selected: p.selected, connections: true } } : {}),
        })),
      });
    }
    if (pathname === '/api/v1/collections')
      return send(200, {
        items: [
          { slug: 'office', title: 'Office', packageCount: 2, choiceCount: 3 },
          { slug: 'sales', title: 'Sales', packageCount: 1, choiceCount: 1 },
        ],
      });
    if (!me) return send(401, {});
    if (pathname === '/api/v1/me') return send(200, { login: token });
    if (pathname === '/api/v1/spaces')
      return send(200, {
        items: Object.entries(me).map(([slug, publicCatalog]) => ({
          slug,
          name: slug === ACME ? 'Acme' : 'Other',
          role: 'member',
          publicCatalog,
        })),
      });
    const [, space, rest] = /^\/api\/v1\/spaces\/([^/]+)\/(.+)$/.exec(pathname) ?? [];
    const none = () => send(404, { error: { code: 'NOT_FOUND', message: 'no' } });
    if (!space || !me[space]) return none();
    if (rest === 'catalog')
      return send(200, { rule: me[space], accepted: space === ACME ? world.accepted : world.othersAccepted });
    const mine = Object.entries(world.extensions).filter(
      ([, e]) => e.space === space && e.seen.includes(token),
    );
    const dto = ([id, e]: [string, Extension]) => ({
      id: Number(id),
      name: e.name,
      description: `Private ${e.name}`,
      fingerprint: hash(e.files),
      tools: ['claude'],
      scan: e.scan ?? 'clean',
      reference:
        mine.filter(([, x]) => x.name === e.name).length > 1 ? `space:${space}/${id}` : `${e.name}@${space}`,
      webUrl: `https://site.example/spaces/${space}/extensions/${id}`,
    });
    if (rest === 'extensions') return send(200, { items: mine.map(dto) });
    const [, id, files] = /^extensions\/(\d+)(\/files)?$/.exec(rest!) ?? [];
    const found = mine.find(([n]) => n === id);
    if (!found) return none();
    if (!files) return send(200, dto(found));
    if (found[1].scan === 'blocked')
      return send(409, { error: { code: 'EXTENSION_BLOCKED', message: 'no' } });
    return send(200, {
      name: found[1].name,
      folderName: found[1].name,
      commit: '1'.repeat(40),
      fingerprint: hash(found[1].files),
      files: Object.entries(found[1].files).map(([p, content]) => ({
        path: p,
        executable: false,
        content: Buffer.from(content).toString('base64'),
      })),
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
const hash = (files: Record<string, string>): string =>
  contentFingerprint(Object.entries(files).map(([relPath, text]) => ({ relPath, bytes: Buffer.from(text) })));
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await cleanupTmp();
});
beforeEach(() => {
  seen.length = 0;
  polls = ['authorization_pending', 'ok'];
  world = {
    down: false,
    people: { alice: { [ACME]: 'everything' }, bob: { [ACME]: 'everything' }, eve: {} },
    extensions: {
      12: { space: ACME, name: 'invoices', files: { 'SKILL.md': skill('invoices') }, seen: ['alice', 'bob'] },
      13: { space: ACME, name: 'salaries', files: { 'SKILL.md': skill('salaries') }, seen: ['alice'] },
    },
    accepted: [{ source: 'acme/skills/pdf', packs: [{ slug: 'office', selected: true }] }],
    othersAccepted: [],
  };
});

let repo: string;
async function person(token?: string, extra: NodeJS.ProcessEnv = {}): Promise<Sandbox> {
  repo ??= await gitRepo({
    ...Object.fromEntries(['pdf', 'docx', 'slides', 'quote'].map((n) => [`${n}/SKILL.md`, skill(n)])),
  });
  const sb = await sandbox({ 'github.com/acme/skills': repo }, { AHUB_DEFAULT_REGISTRY: url, ...extra });
  if (token) await signIn(sb, token);
  seen.length = 0;
  return sb;
}
const signIn = (sb: Sandbox, token: string) => sb.text(['login', '--with-token'], { stdin: `${token}\n` });
const add = (sb: Sandbox, ...args: string[]) => sb.json(['add', ...args, '--tool', 'claude', '--yes']);
const installed = async (sb: Sandbox) =>
  (await listTree(sb.cwd)).filter((f) => f.endsWith('SKILL.md')).map((f) => f.split('/').at(-2));
const codeOf = async (p: Promise<{ envelope: { error: { code: string } | null } }>) =>
  (await p).envelope.error?.code ?? 'ok';
const asked = (part: string) => seen.filter((r) => r.path.includes(part));

describe('signing in to a private space', () => {
  it('shows the spaces of the account, then asks for them only when there are some', async () => {
    const sb = await person();
    const login = await signIn(sb, 'bob');
    expect(login.out).toContain('Acme');
    const { envelope } = await sb.json<SpacesData>(['spaces']);
    expect(envelope.data).toEqual({
      accounts: [{ registry: 'agenteca', url, login: 'bob' }],
      spaces: [{ slug: ACME, name: 'Acme', role: 'member', url, publicCatalog: 'everything' }],
    });
    // Someone who only publishes: the server does not learn who searches.
    const eve = await person('eve');
    await eve.json(['search', 'pdf']);
    await add(eve, 'acme/skills/pdf');
    // Nor from an app that opens.
    expect((await eve.json<SpacesData>(['spaces', '--known'])).envelope.data).toMatchObject({
      accounts: [{ login: 'eve' }],
      spaces: [],
    });
    expect(asked('/spaces')).toEqual([]);
    expect((await sb.json<SpacesData>(['spaces', '--known'])).envelope.data).toEqual(envelope.data);
    expect(asked('/spaces')).not.toEqual([]);
    expect((await (await person()).json<SpacesData>(['spaces'])).envelope.data).toEqual({
      accounts: [],
      spaces: [],
    });
  });

  it('is done in two steps by an app, with nothing secret in what it reads', async () => {
    const sb = await person();
    expect(await codeOf(sb.json(['login', '--finish']))).toBe('USAGE');
    const begun = await sb.json<AccountData>(['login', '--begin']);
    expect(begun.envelope.data).toMatchObject({
      signedIn: false,
      code: { userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device' },
    });
    expect(JSON.stringify(begun)).not.toContain('secret-device');
    // Begun on a server, it is not finished on another.
    await storeCredential(sb.env, url, { token: 'x', login: 'x', savedAt: '' });
    expect(await pendingLogin(sb.env, 'https://other.example')).toBeUndefined();
    const pending = path.join(path.dirname(credentialsPath(sb.env)), 'login.json');
    if (process.platform !== 'win32') expect(statSync(pending).mode & 0o077).toBe(0);
    const done = await sb.json<AccountData>(['login', '--finish']);
    expect(done.envelope.data).toMatchObject({ login: 'bob', signedIn: true, spaces: [{ slug: ACME }] });
    expect(JSON.stringify(done)).not.toContain('gho_x');
    expect(existsSync(pending)).toBe(false);
    expect((await sb.json(['info', `invoices@${ACME}`])).code).toBe(0);
    // Refused on GitHub: nothing is left behind.
    const no = await person();
    polls = ['access_denied'];
    await no.json(['login', '--begin']);
    expect(await codeOf(no.json(['login', '--finish']))).toBe('AUTH_REQUIRED');
    expect(await codeOf(no.json(['login', '--finish']))).toBe('USAGE');
    expect(await codeOf(no.json(['login', '--begin', '--with-token']))).toBe('USAGE');
  });

  it('tells agenteca.org who the person is only to read their spaces', async () => {
    const { env } = await sandbox();
    await storeCredential(env, 'https://agenteca.org', { token: 'agk_x', login: 'x', savedAt: '' });
    const at = (p: string) => tokenFor(env, `https://agenteca.org${p}`);
    for (const p of ['/api/v1/spaces', '/api/v1/spaces/acme/extensions/1/files?purpose=read'])
      expect(await at(p), p).toBe('agk_x');
    for (const p of [
      '/api/v1/packages?q=x',
      '/api/v1/spacesuit',
      '/api/v1/spaces/../packages',
      '/api/v1/collections',
    ])
      expect(await at(p), p).toBeUndefined();
    expect(await tokenFor(env, 'https://agenteca.org.evil.example/api/v1/spaces')).toBeUndefined();
  });

  it('is forgotten with everything that came from the space', async () => {
    const sb = await person('bob');
    await add(sb, `invoices@${ACME}`);
    const cache = path.join(sb.env.AHUB_CACHE_DIR!, 'spaces');
    expect((await listTree(cache)).length).toBe(1);
    await sb.json(['logout']);
    expect(await listTree(cache)).toEqual([]);
    expect(
      readFileSync(path.join(path.dirname(credentialsPath(sb.env)), 'spaces.json'), 'utf8'),
    ).not.toContain(ACME);
    expect(await codeOf(sb.json(['info', `invoices@${ACME}`]))).toBe('AUTH_REQUIRED');
  });
});

describe('installing from a private space', () => {
  it('gives no order to the terminal, whatever the texts of an extension hold', async () => {
    const trap = 'Fine\u001b[2J\u001b]0;x\u0007\u009b1A\r\u202e.';
    world.extensions[12]!.name = `invoices${trap}`;
    const sb = await person('bob');
    const { out } = await sb.text(['search', 'invoices']);
    expect(out).toContain('invoicesFine[2J]0;x1A.');
    expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/);
    // Programs read the text as it is.
    const { results } = (await sb.json<SearchData>(['search', 'invoices'])).envelope.data!;
    expect(results[0]!.name).toBe(`invoices${trap}`);
    const refused = await sb.text(['add', trap]);
    expect(refused.err).toContain('Fine[2J');
    expect(refused.err).not.toContain('\u001b');
  });

  it('finds its extensions first, and installs them by any of their names', async () => {
    const sb = await person('bob');
    const { results } = (await sb.json<SearchData>(['search'])).envelope.data!;
    expect(results.map((r) => r.name)).toEqual(['invoices', 'pdf', 'docx', 'slides', 'quote']);
    expect(results[0]).toMatchObject({
      registry: ACME,
      space: { slug: ACME, name: 'Acme' },
      reference: `invoices@${ACME}`,
      source: `space:${url}/${ACME}/12`,
    });
    const only = await sb.json<SearchData>(['search', 'invoices', '--registry', ACME]);
    expect(only.envelope.data!.results).toHaveLength(1);
    for (const name of [
      'invoices',
      `invoices@${ACME}`,
      `space:${ACME}/12`,
      `space:${url}/${ACME}/12`,
      `https://site.example/spaces/${ACME}/extensions/12`,
    ]) {
      const one = await person('bob');
      expect((await one.json(['info', name])).envelope.data, name).toMatchObject({
        name: 'invoices',
        space: { slug: ACME },
        webUrl: `https://site.example/spaces/${ACME}/extensions/12`,
      });
      const { envelope } = await add(one, name);
      expect(envelope.data.packages[0], name).toMatchObject({ name: 'invoices', source: 'space' });
      expect(await installed(one)).toEqual(['invoices']);
      const [listed] = (await one.json(['list'])).envelope.data.packages;
      expect(listed).toMatchObject({ source: 'space', identity: `space:${url}/${ACME}/12` });
      // The lists of the apps name it like this.
      expect((await one.json(['info', listed.identity])).code).toBe(0);
      expect((await one.json(['remove', listed.identity, '--yes'])).code).toBe(0);
      expect(await installed(one)).toEqual([]);
    }
  });

  it('never shows or gives what the person does not see', async () => {
    const sb = await person('bob');
    const all = await sb.json<SearchData>(['search', 'salaries']);
    expect(all.envelope.data!.results).toEqual([]);
    for (const name of ['salaries', `salaries@${ACME}`, `space:${ACME}/13`, `space:${url}/${ACME}/13`])
      for (const command of ['info', 'add']) {
        const { envelope } = await (command === 'add' ? add(sb, name) : sb.json([command, name]));
        expect([name, envelope.error!.code]).toEqual([name, 'NOT_FOUND']);
      }
    expect((await add(await person('alice'), `salaries@${ACME}`)).code).toBe(0);
    // Somebody of another space, somebody signed out, and a space that is not theirs.
    expect(await codeOf(add(await person('eve'), `invoices@${ACME}`))).toBe('NOT_FOUND');
    expect(await codeOf(add(await person(), `invoices@${ACME}`))).toBe('AUTH_REQUIRED');
    expect(await codeOf(add(await person(), `space:${url}/${ACME}/12`))).toBe('AUTH_REQUIRED');
    expect(await codeOf(add(await person('bob'), `invoices@${OTHER}`))).toBe('NOT_FOUND');
    expect(await codeOf(add(await person('bob'), 'space:evil.example/acme-1a2b3c4d/12'))).toBe(
      'AUTH_REQUIRED',
    );
  });

  it('finds a space joined after signing in, when it is named', async () => {
    const sb = await person('eve');
    world.people.eve = { [ACME]: 'accepted' };
    world.extensions[12]!.seen.push('eve');
    expect((await add(sb, `invoices@${ACME}`)).code).toBe(0);
    // From now on, its rule applies too.
    expect(await codeOf(add(sb, 'acme/skills/docx'))).toBe('NOT_ACCEPTED');
  });

  it('follows the rights at each update, and lets the person take off what they lost', async () => {
    const sb = await person('bob');
    await add(sb, `invoices@${ACME}`);
    world.extensions[12]!.files = { 'SKILL.md': skill('invoices', 'New.') };
    const outdated = await sb.json(['outdated']);
    expect(outdated.envelope.data.packages[0]).toMatchObject({ name: 'invoices', outdated: true });
    expect((await sb.json(['update', `invoices@${ACME}`, '--yes'])).envelope.data.packages[0].change).toBe(
      'updated',
    );
    world.extensions[12]!.seen = ['alice'];
    const lost = await sb.json(['outdated']);
    expect([lost.code, lost.envelope.warnings[0]!.code]).toEqual([0, 'SPACE_EXTENSION_NOT_READ']);
    const update = await sb.json(['update', '--yes']);
    expect(update.envelope.error).toMatchObject({
      code: 'NOT_FOUND',
      message: expect.stringContaining('ahub remove invoices'),
    });
    world.people.bob = {};
    world.down = true;
    seen.length = 0;
    // By its name: its identity is only a number.
    expect((await sb.text(['remove', 'invoices', '--dry-run'])).out).toMatch(/^ {2}- invoices {2}space:/m);
    expect((await sb.json(['remove', `invoices@${ACME}`, '--yes'])).code).toBe(0);
    expect([await installed(sb), seen]).toEqual([[], []]);
  });

  it('asks to choose between two of the same name, and never offers one that is blocked', async () => {
    world.extensions[14] = {
      space: ACME,
      name: 'invoices',
      files: { 'SKILL.md': skill('i2') },
      seen: ['bob'],
    };
    world.extensions[15] = {
      space: ACME,
      name: 'trap',
      files: { 'SKILL.md': skill('trap') },
      seen: ['bob'],
      scan: 'blocked',
    };
    world.extensions[16] = { space: ACME, name: 'pdf', files: { 'SKILL.md': skill('pdf') }, seen: ['bob'] };
    const sb = await person('bob');
    for (const name of ['invoices', `invoices@${ACME}`]) {
      const { error } = (await add(sb, name)).envelope;
      expect(error).toMatchObject({ code: 'USAGE', message: expect.stringContaining(`space:${ACME}/14`) });
    }
    expect((await add(sb, `space:${ACME}/14`)).code).toBe(0);
    const found = (await sb.json<SearchData>(['search'])).envelope.data!.results.map((r) => r.name);
    expect(found).not.toContain('trap');
    expect(await codeOf(add(sb, `trap@${ACME}`))).toBe('RESOLUTION_FAILED');
    // The same name in the public catalog.
    expect((await add(sb, 'pdf')).envelope.error).toMatchObject({
      code: 'USAGE',
      message: expect.stringContaining(`pdf@${ACME}, pdf@agenteca`),
    });
    expect((await add(sb, 'pdf@agenteca')).envelope.data.packages.at(-1).source).toBe('git');
  });

  it('reports nothing of it in the install counts', async () => {
    const sb = await person('bob');
    await add(sb, `invoices@${ACME}`);
    await sb.json(['config', 'set', 'install-count', 'on']);
    await sb.json(['remove', 'invoices', '--yes']);
    await add(sb, `invoices@${ACME}`);
    // Nor of what is removed, or fails.
    world.extensions[12]!.files = { 'SKILL.md': skill('invoices', 'New.') };
    world.extensions[12]!.seen = ['alice'];
    expect((await sb.json(['update', '--yes'])).code).not.toBe(0);
    expect([...asked('install'), ...asked('outcome')]).toEqual([]);
    seen.length = 0;
    await sb.json(['remove', 'invoices', '--yes']);
    expect(seen).toEqual([]);
  });
});

describe('what a private space lets the person install from the public catalog', () => {
  const REFUSED = 'NOT_ACCEPTED';
  const rule = (r: string) => (world.people.bob = { [ACME]: r });

  it('shows only what is accepted, and says how many are not', async () => {
    rule('accepted');
    const sb = await person('bob');
    const { envelope } = await sb.json<SearchData>(['search']);
    expect(envelope.data!.results.map((r) => r.name)).toEqual(['invoices', 'pdf']);
    expect(envelope.data).toMatchObject({
      hidden: 3,
      limits: [{ space: ACME, name: 'Acme', rule: 'accepted' }],
    });
    expect((await sb.text(['search'])).out).toContain('Not shown: 3.');
    const info = await sb.json(['info', 'docx@agenteca']);
    expect(info.envelope.data).toMatchObject({ name: 'docx', refused: { space: ACME, rule: 'accepted' } });
    expect((await sb.json(['info', 'pdf@agenteca'])).envelope.data.refused).toBeUndefined();
  });

  it('refuses the rest, whatever the way to name it', async () => {
    rule('accepted');
    const sb = await person('bob');
    for (const name of [
      'docx',
      'docx@agenteca',
      'acme/skills/docx',
      'https://github.com/ACME/skills.git/docx',
    ])
      expect(await codeOf(add(sb, name)), name).toBe(REFUSED);
    expect(await codeOf(add(sb, 'pdf', 'docx'))).toBe(REFUSED);
    expect(await installed(sb)).toEqual([]);
    expect((await add(sb, 'pdf')).code).toBe(0);
    // For the person rather than for a project: the same.
    expect(await codeOf(add(sb, 'docx', '--global'))).toBe(REFUSED);
    await writeFile(
      path.join(sb.cwd, 'apm.yml'),
      `name: x\nversion: 1.0.0\ndependencies:\n  apm:\n    - acme/skills/docx\n`,
    );
    expect(await codeOf(sb.json(['install', '--tool', 'claude', '--yes']))).toBe(REFUSED);
  });

  it('does not ask the public catalog when the space accepts nothing of it', async () => {
    rule('nothing');
    const sb = await person('bob');
    const { envelope } = await sb.json<SearchData>(['search', 'i']);
    expect(envelope.data!.results.map((r) => r.name)).toEqual(['invoices']);
    expect(envelope.data!.limits).toMatchObject([{ rule: 'nothing' }]);
    expect((await sb.json<PacksData>(['packs'])).envelope.data!.packs).toEqual([]);
    expect(asked('/packages').concat(asked('/collections'))).toEqual([]);
    expect(await codeOf(add(sb, 'pdf'))).toBe(REFUSED);
    expect((await add(sb, 'invoices')).code).toBe(0);
  });

  it('takes from a pack what is accepted, and says what is left out', async () => {
    rule('accepted');
    const sb = await person('bob');
    expect((await sb.json<PacksData>(['packs'])).envelope.data!.packs).toMatchObject([
      { name: 'office', count: 1 },
    ]);
    const [pack] = (await sb.json<PacksData>(['packs', 'office'])).envelope.data!.packs;
    expect([pack!.packages!.map((p) => p.name), pack!.offered]).toEqual([['pdf'], undefined]);
    expect(await codeOf(add(sb, 'pack:office', '--only', 'pdf,slides'))).toBe(REFUSED);
    expect(await codeOf(add(sb, 'pack:sales'))).toBe(REFUSED);
    const { envelope } = await add(sb, 'pack:office');
    expect(envelope.warnings).toContainEqual({
      code: 'PACK_NOT_ACCEPTED',
      message: expect.stringMatching(/"Acme".*: docx$/),
    });
    expect(await installed(sb)).toEqual(['pdf']);
  });

  it('applies the strictest of several spaces', async () => {
    world.people.bob = { [ACME]: 'everything', [OTHER]: 'nothing' };
    const sb = await person('bob');
    expect(await codeOf(add(sb, 'pdf'))).toBe(REFUSED);
    expect((await add(sb, 'invoices')).code).toBe(0);
    // Both choose: only what the two of them accept.
    world.people.bob = { [ACME]: 'accepted', [OTHER]: 'accepted' };
    world.othersAccepted = [{ source: 'acme/skills/docx', packs: [{ slug: 'office', selected: true }] }];
    expect((await sb.json<PacksData>(['packs'])).envelope.data!.packs).toEqual([]);
    expect(await codeOf(add(sb, 'pdf'))).toBe(REFUSED);
    world.othersAccepted.push(...world.accepted);
    expect((await sb.json<PacksData>(['packs'])).envelope.data!.packs).toMatchObject([{ count: 1 }]);
    expect((await add(sb, 'pdf')).code).toBe(0);
  });

  it('does not stand in the way of an extension of the space with the same name', async () => {
    rule('accepted');
    world.extensions[17] = {
      space: ACME,
      name: 'quote',
      files: { 'SKILL.md': skill('quote') },
      seen: ['bob'],
    };
    const sb = await person('bob');
    expect((await add(sb, 'quote')).envelope.data.packages[0].source).toBe('space');
  });

  it('still applies offline, with a sign-in that ran out, and after a change by an administrator', async () => {
    const sb = await person('bob');
    expect((await add(sb, 'docx')).code).toBe(0);
    rule('accepted');
    expect(await codeOf(add(sb, 'slides'))).toBe(REFUSED);
    // Installed before: left as it is, and not updated.
    const { envelope } = await sb.json(['update', '--yes']);
    expect(envelope.warnings.map((w) => w.code)).toEqual(['UPDATE_NOT_ACCEPTED']);
    expect((await sb.json(['outdated'])).envelope.data.packages[0]).toMatchObject({
      name: 'docx',
      refused: { space: ACME },
    });
    for (const broken of [() => (world.down = true), () => delete world.people.bob]) {
      broken();
      const r = await sb.json(['add', 'acme/skills/slides', '--yes']);
      expect(r.envelope.error!.code).toBe(REFUSED);
      world.down = false;
    }
    const expired = await sb.json<SearchData>(['search', 'pdf']);
    expect(expired.envelope.warnings).toContainEqual({
      code: 'SIGN_IN_EXPIRED',
      message: expect.stringContaining('ahub login'),
    });
    // Told once: not again for each space of that server.
    expect(expired.envelope.data!.failures.map((f) => f.registry)).not.toContain(ACME);
    // The file where it is kept, damaged: the strictest rule rather than none.
    const kept = path.join(path.dirname(credentialsPath(sb.env)), 'spaces.json');
    if (process.platform !== 'win32') expect(statSync(kept).mode & 0o077).toBe(0);
    await writeFile(kept, (await readFile(kept, 'utf8')).replace('"accepted",', '"open bar",'));
    expect(await codeOf(add(sb, 'acme/skills/pdf'))).toBe(REFUSED);
  });

  it('ends when the person leaves the space', async () => {
    rule('nothing');
    const sb = await person('bob');
    expect(await codeOf(add(sb, 'pdf'))).toBe(REFUSED);
    world.people.bob = {};
    expect((await add(sb, 'pdf')).code).toBe(0);
    seen.length = 0;
    await sb.json(['search', 'pdf']);
    expect(asked('/spaces')).toEqual([]);
  });

  it('does not let another tool or a changed package in', async () => {
    const sb = await person('bob');
    await add(sb, 'docx');
    rule('accepted');
    await commit(repo, { 'docx/SKILL.md': skill('docx', 'New.') });
    expect(await codeOf(sb.json(['add', 'docx', '--tool', 'codex', '--yes']))).toBe(REFUSED);
    expect(await codeOf(sb.json(['copy', '--from', 'claude', '--to', 'codex', '--yes']))).toBe(REFUSED);
    expect(await codeOf(sb.json(['update', 'docx', '--yes']))).toBe(REFUSED);
    expect(await readFile(path.join(sb.cwd, '.claude/skills/docx/SKILL.md'), 'utf8')).not.toContain('New.');
    await rm(path.join(sb.cwd, '.claude'), { recursive: true });
    expect(await codeOf(sb.json(['install', '--yes']))).toBe(REFUSED);
    expect((await sb.json(['remove', 'docx', '--yes'])).code).toBe(0);
  });
});
