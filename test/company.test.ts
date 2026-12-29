import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { credentialsPath, typedServer } from '../src/account.js';
import { trustingFetch, whyFailed } from '../src/trust.js';
import type { AccountData, SearchData, SpacesData } from '../src/types.js';
import { cleanupTmp, sandbox } from './helpers.js';

/** The server that a company installed for itself: people sign in on its own site, not on GitHub. */
let server: Server;
let url = '';
let company: { name: string } | null;
let codeFrom = '';
/** The site also signs in with a work account, and enters the code itself. */
let work = false;
let github = true;
let signedIn = true;
const seen: string[] = [];

const places = (from: string) => ({
  clientId: 'ahub',
  deviceCodeUrl: `${from}/api/v1/auth/device/code`,
  accessTokenUrl: `${from}/api/v1/auth/device/token`,
});

beforeAll(async () => {
  server = createServer((req, res) => {
    const at = req.url ?? '/';
    seen.push(`${req.method} ${at}`);
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (at === '/api/v1/auth/providers')
      return send(200, {
        company,
        github: github ? places(codeFrom || url) : null,
        ...(work ? { work: { google: true, microsoft: false, ...places(url) } } : {}),
      });
    if (at === '/api/v1/auth/device/code')
      return send(200, {
        device_code: 'dev-1',
        user_code: 'BCDF-GHJK',
        verification_uri: `${url}/activate`,
        expires_in: 60,
        interval: 0,
      });
    if (at === '/api/v1/auth/device/token') return send(200, { access_token: 'once' });
    if (at === '/api/v1/auth/github/token')
      return send(200, { token: 'agk_lea', user: { login: 'lea@acme.example' } });
    if (at === '/api/v1/auth/logout') return send(200, { ok: true });
    if (req.headers.authorization !== 'Bearer agk_lea' || !signedIn)
      return send(401, { error: { code: 'UNAUTHORIZED', message: 'sign in' } });
    if (at === '/api/v1/spaces')
      return send(200, {
        items: [{ slug: 'acme-1a2b3c4d', name: 'Acme', role: 'member', publicCatalog: 'everything' }],
      });
    return send(404, { error: { code: 'NOT_FOUND', message: at } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await cleanupTmp();
});
beforeEach(() => {
  company = { name: 'Acmé Industries' };
  codeFrom = '';
  work = false;
  github = true;
  signedIn = true;
  seen.length = 0;
});

const alone = () => sandbox({}, { AHUB_DEFAULT_REGISTRY: '' });
const registries = async (sb: Awaited<ReturnType<typeof alone>>) =>
  (await sb.json(['registry', 'list'])).envelope.data.registries as Array<{ name: string; url: string }>;

describe('sign-in with a work account', () => {
  beforeEach(() => {
    company = null;
    work = true;
    codeFrom = 'https://github.invalid';
  });

  it('asks the site for the code, and keeps no GitHub token', async () => {
    const sb = await alone();
    const { code, out, err } = await sb.text(['login', url, '--work']);
    expect(code).toBe(0);
    expect(err).toContain(`open ${url}/activate and enter the code BCDF-GHJK`);
    expect(err).not.toContain('--work');
    expect(out).toContain('Signed in to');
    const stored = JSON.parse(readFileSync(credentialsPath(sb.env), 'utf8'));
    expect(stored.registries[url]).toMatchObject({ token: 'agk_lea', own: true });
    expect(stored.registries[url]).not.toHaveProperty('githubToken');
    // Signing in again goes back to the same account, as long as the server offers it.
    const again = await sb.text(['login', url]);
    expect(again.err).toContain(`open ${url}/activate`);
    expect(again.err).not.toContain('--work');
    work = false;
    codeFrom = '';
    expect((await sb.text(['login', url])).code).toBe(0);
    const now = JSON.parse(readFileSync(credentialsPath(sb.env), 'utf8'));
    expect(now.registries[url]).toMatchObject({ githubToken: 'once' });
    expect(now.registries[url]).not.toHaveProperty('work');
    // The token was made for this computer: signing out withdraws it.
    await sb.text(['logout', '--registry', (await registries(sb))[0]!.name]);
    expect(seen).toContain('POST /api/v1/auth/logout');
  });

  it('is told to an app that begins with GitHub, which then asks for the other code', async () => {
    const sb = await alone();
    codeFrom = '';
    const first = await sb.json<AccountData>(['login', '--begin', url]);
    expect(first.envelope.data!.code!.workToo).toBe(true);
    expect((await sb.text(['login', '--begin', url])).out).toContain('--begin --work');
    const other = await sb.json<AccountData>(['login', '--begin', '--work', url]);
    expect(other.envelope.data!.code).toMatchObject({ verificationUri: `${url}/activate` });
    expect(other.envelope.data!.code).not.toHaveProperty('workToo');
    expect((await sb.json<AccountData>(['login', '--finish', url])).envelope.data!.signedIn).toBe(true);
  });

  it('says how to sign in when the server does it otherwise', async () => {
    const sb = await alone();
    await sb.text(['login', url, '--work']);
    const why = async (...more: string[]) =>
      (await sb.json(['login', '--begin', url, ...more])).envelope.error!.message;
    await sb.text(['logout', '--registry', (await registries(sb))[0]!.name]);
    github = false;
    expect(await why()).toContain('add --work');
    work = false;
    expect(await why()).toContain('does not offer sign-in with a code');
    expect(await why('--work')).toContain('does not offer sign-in with a work account');
    company = { name: 'Acmé' };
    expect(await why('--work')).toContain('without --work');
    expect((await sb.text(['login', '--work', '--with-token'])).err).toContain('do not go together');
  });
});

describe('the server of a company', () => {
  it('signs in with its address alone, and adds it to the registries', async () => {
    const sb = await alone();
    // The address of a page, as copied from the browser.
    const { code, out, err } = await sb.text(['login', `${url}/spaces/acme-1a2b3c4d?tab=all`]);
    expect(code).toBe(0);
    expect(err).toContain(`${url}/activate`);
    expect(err).toContain(`Waiting for your agreement on ${new URL(url).host}`);
    expect(err + out).not.toContain('GitHub');
    expect(out).toContain('lea@acme.example');
    expect(await registries(sb)).toEqual([{ name: 'acme-industries', url, kind: 'server' }]);
    const stored = JSON.parse(readFileSync(credentialsPath(sb.env), 'utf8'));
    expect(stored.registries[url]).toMatchObject({ token: 'agk_lea', own: true });
    expect(JSON.stringify(stored)).not.toContain('once');

    // Again, by its address or by its name: the same registry.
    expect((await sb.text(['login', `${new URL(url).origin}/`])).code).toBe(0);
    expect((await sb.text(['login', 'acme-industries'])).code).toBe(0);
    expect(await registries(sb)).toHaveLength(1);

    const gone = await sb.text(['logout', '--registry', 'acme-industries']);
    expect(gone.out).not.toContain('GitHub');
    expect(gone.out).not.toContain('token');
    expect(seen).toContain('POST /api/v1/auth/logout');
  });

  it('says that an address leads nowhere, in words that anyone understands', async () => {
    const { code, err } = await (await alone()).text(['login', 'agenteca.acme.invalid']);
    expect(code).not.toBe(0);
    expect(err).toContain('agenteca.acme.invalid cannot be found: check the address');
    expect(err).not.toContain('getaddrinfo');
  });

  it('is signed in to by an app in two steps, and added only at the end', async () => {
    const sb = await alone();
    const begun = await sb.json<AccountData>(['login', '--begin', `${url}/activate`]);
    expect(begun.envelope.data).toMatchObject({ url, signedIn: false, code: { userCode: 'BCDF-GHJK' } });
    expect(await registries(sb)).toEqual([]);
    const done = await sb.json<AccountData>(['login', '--finish', url]);
    expect(done.envelope.data).toMatchObject({ registry: 'acme-industries', url, signedIn: true });
    expect(await registries(sb)).toHaveLength(1);
  });

  it('takes a free name when another registry has the one of the company', async () => {
    const sb = await alone();
    const config = path.join(path.dirname(credentialsPath(sb.env)), 'config.json');
    expect((await sb.text(['login', url])).code).toBe(0);
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      config,
      JSON.stringify({
        registries: [{ name: 'acme-industries', url: 'https://other.example', kind: 'server' }],
      }),
    );
    expect((await sb.text(['login', url])).code).toBe(0);
    expect((await registries(sb)).map((r) => r.name)).toEqual(['acme-industries', 'acme-industries-2']);
    // Signing out of the wrong one says where the person is signed in.
    const { out } = await sb.text(['logout', '--registry', 'acme-industries']);
    expect(out).toContain('Not signed in to https://other.example');
    expect(out).toContain('ahub logout --registry acme-industries-2');
  });

  it('refuses a server that asks for the agreement of the person somewhere else', async () => {
    const sb = await alone();
    codeFrom = 'https://github.com';
    const { envelope } = await sb.json(['login', '--begin', url]);
    expect(envelope.error!.code).toBe('UNSUPPORTED');
    expect(envelope.error!.message).toContain(`ahub registry add ${url}`);
    expect(seen).toEqual(['GET /api/v1/auth/providers']);
    expect(await registries(sb)).toEqual([]);
  });

  it('says which server to sign in to again', async () => {
    const sb = await alone();
    await sb.text(['login', url]);
    expect((await sb.json<SpacesData>(['spaces'])).envelope.data!.accounts[0]).not.toHaveProperty('expired');
    signedIn = false;
    const { envelope } = await sb.json<SpacesData>(['spaces', '--known']);
    expect(envelope.data!.accounts).toEqual([
      { registry: 'acme-industries', url, login: 'lea@acme.example', expired: true },
    ]);
    expect(envelope.warnings).toMatchObject([
      { code: 'SIGN_IN_EXPIRED', message: expect.stringContaining(`ahub login ${url}`) },
    ]);
    // Once, and not as a catalog that is down too.
    for (const command of ['search', 'packs']) {
      const listed = await sb.json<SearchData>([command]);
      expect(
        listed.envelope.warnings.map((w) => w.code),
        command,
      ).toEqual(['SIGN_IN_EXPIRED']);
      expect(listed.envelope.data!.failures, command).toEqual([]);
    }
  });

  it('reads an address as people write it', () => {
    for (const [typed, read] of [
      ['agenteca.acme.com', 'https://agenteca.acme.com'],
      [' https://Agenteca.Acme.com/ ', 'https://agenteca.acme.com'],
      ['agenteca.acme.com:8443/activate?x=1#y', 'https://agenteca.acme.com:8443/activate'],
      ['http://agenteca.localhost:8080', 'http://agenteca.localhost:8080'],
    ])
      expect(typedServer(typed!)).toBe(read);
    for (const wrong of ['', 'two words', 'ftp://acme.com', 'https://me:secret@acme.com', '--registry x'])
      expect(() => typedServer(wrong), wrong).toThrow('is not the address');
    expect(() => typedServer('http://agenteca.acme.com')).toThrow('https://');
  });
});

describe('the certificates of the computer', () => {
  const refused = (code: string) =>
    Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code }),
    });

  it('are added once, when the authority of a server is unknown', async () => {
    let trusted = 0;
    let known = false;
    const fetchFn = trustingFetch(
      (async () => {
        if (!known) throw refused('SELF_SIGNED_CERT_IN_CHAIN');
        return new Response('ok');
      }) as typeof fetch,
      () => {
        trusted++;
        return (known = true);
      },
    );
    expect(await (await fetchFn(url)).text()).toBe('ok');
    known = false;
    await expect(fetchFn(url)).rejects.toThrow('self-signed certificate');
    expect(trusted).toBe(1);
  });

  it('are not a way around another defect of a certificate', async () => {
    for (const code of ['CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'ECONNREFUSED']) {
      const fetchFn = trustingFetch((async () => Promise.reject(refused(code))) as typeof fetch, () => {
        throw new Error('not asked');
      });
      // The failure says why, and keeps its code.
      await expect(fetchFn(url)).rejects.toMatchObject({
        message: 'self-signed certificate in certificate chain',
        cause: { code },
      });
    }
    expect(whyFailed(refused('SELF_SIGNED_CERT_IN_CHAIN'))).toContain('self-signed');
  });
});
