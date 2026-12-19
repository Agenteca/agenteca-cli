import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { credentialsPath } from '../src/account.js';
import type { AccountData, PublishData } from '../src/types.js';
import { cleanupTmp, sandbox } from './helpers.js';

/** A minimal Agenteca server and the device flow of its GitHub app, on one local port. */
let server: Server;
let url = '';
let deviceFlow = true;
let polls = 0;
const seen: Array<{ method: string; path: string; auth?: string; body?: unknown }> = [];

const PREVIEW = {
  name: 'demo-pack',
  nameAvailable: true,
  listedAs: null,
  source: 'acme/demo-pack',
  description: 'Reviews a diff',
  license: 'MIT',
  tools: ['claude', 'codex'],
  nativePlugin: false,
  latestVersion: '1.0.0',
  versions: [{ version: '1.0.0', ref: 'v1.0.0', scanBlocked: false, findingCount: 0 }],
  scanBlocked: false,
  findings: [],
  contents: {
    skills: [{ name: 'review', files: [] }],
    agents: ['reviewer'],
    commands: [],
    instructions: [],
    hooks: [],
    mcpServers: [],
  },
  skipped: [],
};

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const p = req.url ?? '/';
      const body = raw
        ? req.headers['content-type']?.includes('json')
          ? JSON.parse(raw)
          : Object.fromEntries(new URLSearchParams(raw))
        : undefined;
      const auth = req.headers.authorization;
      seen.push({
        method: req.method ?? 'GET',
        path: p,
        ...(auth ? { auth } : {}),
        ...(body ? { body } : {}),
      });
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const signedIn = auth === 'Bearer agk_test';
      if (p === '/api/v1/auth/providers')
        return send(200, {
          github: {
            clientId: 'client-id',
            authorizeUrl: `${url}/login/oauth/authorize`,
            deviceCodeUrl: `${url}/login/device/code`,
            accessTokenUrl: `${url}/login/oauth/access_token`,
          },
          password: true,
        });
      if (p === '/login/device/code')
        return deviceFlow
          ? send(200, {
              device_code: 'dev-1',
              user_code: 'ABCD-1234',
              verification_uri: 'https://github.com/login/device',
              expires_in: 60,
              interval: 0,
            })
          : send(400, { error: 'device_flow_disabled' });
      if (p === '/login/oauth/access_token')
        return ++polls < 2
          ? send(200, { error: 'authorization_pending' })
          : send(200, { access_token: 'gho_test' });
      if (p === '/api/v1/auth/github/token' && req.method === 'POST')
        return (body as { accessToken: string }).accessToken === 'gho_test'
          ? send(200, { token: 'agk_test', expiresAt: null, user: { login: 'alice' } })
          : send(401, { error: { code: 'GITHUB_OAUTH_FAILED', message: 'refused' } });
      if (!signedIn) return send(401, { error: { code: 'UNAUTHORIZED', message: 'sign in' } });
      if (p === '/api/v1/auth/github/token' && req.method === 'PUT')
        return send(200, { ok: true, expiresAt: '2026-12-19T00:00:00Z' });
      if (p === '/api/v1/me') return send(200, { login: 'alice' });
      if (p === '/api/v1/auth/logout') return send(200, { ok: true });
      if (p === '/api/v1/packages' && req.method === 'POST') {
        const b = body as { source: string; dryRun?: boolean };
        if (b.source !== 'acme/demo-pack')
          return send(403, {
            error: { code: 'NOT_MAINTAINER', message: `you need write access to ${b.source} to add it` },
          });
        if (b.dryRun) return send(200, PREVIEW);
        return send(201, {
          package: {
            name: 'demo-pack',
            source: 'acme/demo-pack',
            description: 'Reviews a diff',
            license: 'MIT',
            tools: ['claude', 'codex'],
            latestVersion: '1.0.0',
            status: 'published',
            scan: 'clean',
            contents: { skills: 1, agents: 1, commands: 0, instructions: 0, hooks: 0, mcpServers: 0 },
            webUrl: 'https://agenteca.example/packages/7',
          },
          versions: ['1.0.0'],
          skipped: [],
        });
      }
      return send(404, { error: { code: 'NOT_FOUND', message: p } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await cleanupTmp();
});
beforeEach(() => {
  deviceFlow = true;
  polls = 0;
  seen.length = 0;
});

async function signedIn() {
  const sb = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url });
  const login = await sb.text(['login']);
  expect(login.code).toBe(0);
  return { sb, login };
}

describe('signing in', () => {
  it('signs in with a code entered on GitHub, and keeps the tokens for the user only', async () => {
    const { sb, login } = await signedIn();
    expect(login.err).toContain('https://github.com/login/device');
    expect(login.err).toContain('ABCD-1234');
    expect(login.out).toContain('@alice');
    expect(polls).toBe(2);
    const file = credentialsPath(sb.env);
    expect(file.startsWith(sb.home)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    expect(stored.registries[url.toLowerCase()]).toMatchObject({
      token: 'agk_test',
      githubToken: 'gho_test',
      login: 'alice',
    });
    // The tokens never appear in the output.
    expect(login.out + login.err).not.toContain('agk_test');
    const who = await sb.json<AccountData>(['whoami']);
    expect(who.envelope.data).toEqual({ registry: 'agenteca', url, login: 'alice', signedIn: true });
  });

  it('is interactive only, and says when the server cannot sign in with a code', async () => {
    const sb = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url });
    const json = await sb.json(['login']);
    expect(json.envelope.error!.code).toBe('USAGE');
    deviceFlow = false;
    const off = await sb.text(['login']);
    expect(off.code).not.toBe(0);
    expect(off.err).toContain('not turned on');
    expect((await sb.json(['whoami'])).envelope.error!.code).toBe('AUTH_REQUIRED');
  });

  it('signs out: the token is revoked and forgotten', async () => {
    const { sb } = await signedIn();
    const out = await sb.json<AccountData>(['logout']);
    expect(out.envelope.data).toMatchObject({ login: null, signedIn: false });
    expect(seen.some((s) => s.path === '/api/v1/auth/logout' && s.auth === 'Bearer agk_test')).toBe(true);
    expect((await sb.json(['whoami'])).envelope.error!.code).toBe('AUTH_REQUIRED');
  });
});

describe('publishing', () => {
  it('previews first, confirming the GitHub access before', async () => {
    const { sb } = await signedIn();
    seen.length = 0;
    const r = await sb.json<PublishData>(['publish', 'acme/demo-pack', '--dry-run']);
    expect(r.code).toBe(0);
    expect(r.envelope.data).toMatchObject({
      published: false,
      name: 'demo-pack',
      version: '1.0.0',
      update: false,
      contents: { skills: 1, agents: 1, commands: 0, instructions: 0, hooks: 0, mcpServers: 0 },
      scan: { blocked: false, findings: [] },
    });
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
      'PUT /api/v1/auth/github/token',
      'POST /api/v1/packages',
    ]);
    expect(seen[0]!.body).toEqual({ accessToken: 'gho_test' });
    expect(seen[1]!.body).toEqual({ source: 'acme/demo-pack', dryRun: true });
  });

  it('asks before publishing, or needs --yes outside a terminal', async () => {
    const { sb } = await signedIn();
    const refused = await sb.json(['publish', 'acme/demo-pack']);
    expect([refused.code, refused.envelope.error!.code]).toEqual([4, 'CONFIRMATION_REQUIRED']);
    const no = await sb.text(['publish', 'acme/demo-pack'], { isTTY: true, answers: ['n'] });
    expect(no.questions).toHaveLength(1);
    expect(no.out).toContain('Nothing published.');
    expect(
      seen.filter((s) => s.path === '/api/v1/packages' && !(s.body as { dryRun?: boolean }).dryRun),
    ).toHaveLength(0);
    const yes = await sb.text(
      ['publish', 'acme/demo-pack', '--tool', 'claude,codex', '--tag', 'code-review'],
      {
        isTTY: true,
        answers: ['y'],
      },
    );
    expect(yes.code).toBe(0);
    expect(yes.out).toContain('https://agenteca.example/packages/7');
    expect(seen.at(-1)!.body).toEqual({
      source: 'acme/demo-pack',
      tools: ['claude', 'codex'],
      tags: ['code-review'],
    });
    const done = await sb.json<PublishData>(['publish', 'acme/demo-pack', '--yes']);
    expect(done.envelope.data).toMatchObject({
      published: true,
      status: 'published',
      webUrl: 'https://agenteca.example/packages/7',
    });
  });

  it('takes the GitHub origin of the current folder, and passes on a refusal of the server', async () => {
    const { sb } = await signedIn();
    execFileSync('git', ['init', '-q', sb.cwd]);
    execFileSync('git', ['-C', sb.cwd, 'remote', 'add', 'origin', 'git@github.com:acme/demo-pack.git']);
    const r = await sb.json<PublishData>(['publish', '--dry-run']);
    expect(r.envelope.data!.source).toBe('acme/demo-pack');
    const other = await sb.json(['publish', 'acme/other', '--dry-run']);
    expect(other.envelope.error).toMatchObject({
      code: 'PUBLISH_REFUSED',
      details: { status: 403, code: 'NOT_MAINTAINER' },
    });
    const empty = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url });
    expect((await empty.json(['publish', '--dry-run'])).envelope.error!.code).toBe('AUTH_REQUIRED');
    expect(path.isAbsolute(credentialsPath(empty.env))).toBe(true);
  });
});
