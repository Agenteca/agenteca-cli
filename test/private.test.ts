import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { credentialsPath, signedFetch, storeCredential, tokenFor } from '../src/account.js';
import type { AccountData } from '../src/types.js';
import { cleanupTmp, gitRepo, sandbox } from './helpers.js';

/** A server of a company: it shows its private catalog to Camille's token only, like the real one. */
const PACKAGE = {
  id: 7,
  name: 'house-style',
  source: 'https://gitlab.example.com/acme/ai/house-style.git',
  description: 'Writes in the style of the house',
  latestVersion: '1.0.0',
  tools: ['claude'],
  tags: [],
};
let server: Server;
let url: string;
let valid = true;
const seen: Array<{ method: string; path: string; auth: string | undefined }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const { pathname } = new URL(req.url!, 'http://x');
    const auth = req.headers.authorization;
    seen.push({ method: req.method!, path: pathname, auth });
    const send = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const member = auth === 'Bearer agk_camille' && valid;
    if (auth && !member)
      return send(401, { error: { code: 'TOKEN_INVALID', message: 'invalid or expired token' } });
    if (pathname === '/api/v1/me')
      return member ? send(200, { login: null, email: 'camille@example.com' }) : send(401, {});
    if (pathname === '/api/v1/packages')
      return send(200, { items: member ? [PACKAGE] : [], total: member ? 1 : 0, page: 1, pageSize: 100 });
    if (member && pathname === '/api/v1/packages/7/versions/1.0.0')
      return send(200, { commit: 'a'.repeat(40) });
    if (member && pathname === '/api/v1/packages/7/versions/1.0.0/files') {
      const files = {
        'apm.yml': 'name: house-style\nversion: 1.0.0\n',
        '.apm/skills/house/SKILL.md':
          '---\nname: house\ndescription: The style of the house.\n---\n\nBe brief.\n',
      };
      return send(200, {
        files: Object.entries(files).map(([path, content]) => ({ path, size: content.length, content })),
      });
    }
    return send(404, { error: { code: 'NOT_FOUND', message: pathname } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await cleanupTmp();
});
beforeEach(() => {
  valid = true;
  seen.length = 0;
});

async function member() {
  const sb = await sandbox();
  const added = await sb.text(['registry', 'add', url, '--name', 'acme']);
  const login = await sb.text(['login', '--registry', 'acme', '--with-token'], { stdin: 'agk_camille\n' });
  expect(login.err).toBe('');
  return { sb, added, login };
}

describe('private repositories', () => {
  it('reads an installed package where the project found it, whatever the lists call it', async () => {
    const repo = await gitRepo({
      'skills/pdf/SKILL.md': '---\nname: pdf\ndescription: Reads PDF files.\n---\n\nRead it.\n',
    });
    const sb = await sandbox({ 'git.example.com/acme/team/tools': repo });
    const address = 'ssh://git@git.example.com:7999/acme/team/tools.git/skills/pdf';
    expect((await sb.json(['add', address, '--tool', 'claude', '--yes'])).code).toBe(0);
    const [listed] = (await sb.json(['list'])).envelope.data.packages;
    expect(listed.identity).toBe('git.example.com/acme/team/tools/skills/pdf');
    expect((await sb.json(['info', listed.identity])).envelope.data.dep).toBe(address);
    expect((await sb.json(['add', listed.identity, '--tool', 'codex', '--yes'])).code).toBe(0);
    // Installed for the person rather than for a project.
    const own = await sandbox({ 'git.example.com/acme/team/tools': repo });
    expect((await own.json(['add', address, '--global', '--tool', 'claude', '--yes'])).code).toBe(0);
    expect((await own.json(['info', listed.identity])).envelope.data.dep).toBe(address);
    expect(readFileSync(join(sb.cwd, 'apm.yml'), 'utf8')).toContain(
      'git: ssh://git@git.example.com:7999/acme/team/tools.git',
    );
  });
});

describe('private catalogs', () => {
  it('shows nothing before signing in, and says how to', async () => {
    const { added, login } = await member();
    expect(added.out).toContain('(0 package(s))');
    expect(added.out).toContain('ahub login --registry acme');
    expect(login.out).toContain('camille@example.com');
    expect(login.out).not.toContain('agk_camille');
  });

  it('reads them with the account signed in: search and info', async () => {
    const { sb } = await member();
    const found = await sb.json(['search', 'style']);
    expect(found.envelope.data.results.map((e: { name: string }) => e.name)).toEqual(['house-style']);
    seen.length = 0;
    const info = await sb.json(['info', 'house-style@acme', '--files']);
    expect(info.envelope.error).toBeNull();
    expect(JSON.stringify(info.envelope.data)).toContain('The style of the house.');
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.every((r) => r.auth === 'Bearer agk_camille')).toBe(true);
  });

  it('says to sign in again when the server no longer accepts the token', async () => {
    const { sb } = await member();
    valid = false;
    const { out, err } = await sb.text(['search', 'style']);
    expect(out + err).toContain('ahub login --registry acme');
    expect(out + err).not.toContain('agk_camille');
  });

  it('refuses a wrong or an empty token, and keeps nothing', async () => {
    const sb = await sandbox();
    await sb.text(['registry', 'add', url, '--name', 'acme']);
    for (const stdin of ['agk_wrong', ' \n']) {
      const r = await sb.text(['login', '--registry', 'acme', '--with-token'], { stdin });
      expect(r.code).not.toBe(0);
      expect(r.err).not.toContain('agk_wrong');
    }
    expect((await sb.json(['whoami', '--registry', 'acme'])).envelope.error!.code).toBe('AUTH_REQUIRED');
  });

  it('forgets the token when signing out, without cancelling it for other uses', async () => {
    const { sb } = await member();
    const out = await sb.json<AccountData>(['logout', '--registry', 'acme']);
    expect(out.envelope.data).toMatchObject({ login: null, signedIn: false });
    expect(seen.some((r) => r.path === '/api/v1/auth/logout')).toBe(false);
    expect(readFileSync(credentialsPath(sb.env), 'utf8')).not.toContain('agk_camille');
  });

  it('only gives a token to its own server, and never to read the public catalog', async () => {
    const { env } = await sandbox();
    const cred = { token: 'agk_x', login: 'x', savedAt: '' };
    await storeCredential(env, 'https://agenteca.org', cred);
    await storeCredential(env, 'https://ai.example.com/catalog/', cred);
    const asked = async (u: string) => {
      let auth: string | null | undefined;
      await signedFetch(env, (async (_u: string, init?: RequestInit) => {
        auth = new Headers(init?.headers).get('authorization');
        return new Response();
      }) as typeof fetch)(u, { headers: { accept: 'application/json' } });
      return auth;
    };
    expect(await asked('https://ai.example.com/catalog/api/v1/packages?page=1')).toBe('Bearer agk_x');
    expect(await asked('https://ai.example.com/catalogue/api/v1/packages')).toBeNull();
    expect(await asked('https://ai.example.com.evil.example/catalog/api')).toBeNull();
    expect(await asked('https://agenteca.org/api/v1/packages')).toBeNull();
    expect(await tokenFor(env, 'https://agenteca.org')).toBeUndefined();
  });
});
