/**
 * Sign-in to an Agenteca server and publication of a repository (`ahub login`, `logout`, `whoami`,
 * `publish`). The command line signs in with a code that the user enters on GitHub, for the GitHub
 * app of the server, or on the site of a company that has its own server: no password goes through
 * ahub. The Agenteca token and the GitHub token are kept in `credentials.json`, next to the settings
 * of ahub, readable by the user only.
 */
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { configPath, DEFAULT_REGISTRY_URL, git, registryNameFromUrl, serverAddress } from '@agenteca/core';
import { t } from './i18n.js';
import { unknownAuthority, unknownName, whyFailed } from './trust.js';
import type { ErrorCode, FindingData, PublishData } from './types.js';

/** An error of the command line itself, with a code of the JSON contract. */
export class CliError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

// --- Stored sign-ins -----------------------------------------------------------

export interface Credential {
  /** API token of the Agenteca server (named `ahub` in the account). */
  token: string;
  /**
   * GitHub token from the device flow: proves, at each publication, that the user maintains the
   * repository. Absent when the user gave an API token of the server instead (`--with-token`).
   */
  githubToken?: string;
  /** Signed in with a code of the server itself, without GitHub: it is revoked when signing out. */
  own?: true;
  /** Signed in with a work account, Google or Microsoft: `ahub login` goes back to it. */
  work?: true;
  login: string;
  savedAt: string;
  /** Address of the server as it is written, when it has capital letters: the key has none. */
  url?: string;
}

interface CredentialsFile {
  registries: Record<string, Credential>;
}

export function credentialsPath(env: NodeJS.ProcessEnv): string {
  return path.join(path.dirname(configPath(env)), 'credentials.json');
}

const key = (url: string): string => url.replace(/\/+$/, '').toLowerCase();

async function loadCredentials(env: NodeJS.ProcessEnv): Promise<CredentialsFile> {
  try {
    const data = JSON.parse(await readFile(credentialsPath(env), 'utf8')) as Partial<CredentialsFile>;
    return { registries: typeof data.registries === 'object' && data.registries ? data.registries : {} };
  } catch {
    return { registries: {} };
  }
}

async function saveCredentials(env: NodeJS.ProcessEnv, data: CredentialsFile): Promise<void> {
  await writeOwn(credentialsPath(env), data);
}

/** A file that only the person can read. */
async function writeOwn(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  // writeFile keeps the mode of a file that already exists.
  await chmod(file, 0o600).catch(() => undefined);
}

export async function credentialFor(env: NodeJS.ProcessEnv, url: string): Promise<Credential | undefined> {
  return (await loadCredentials(env)).registries[key(url)];
}

export async function storeCredential(env: NodeJS.ProcessEnv, url: string, c: Credential): Promise<void> {
  const data = await loadCredentials(env);
  const written = url.replace(/\/+$/, '');
  data.registries[key(url)] = { ...c, ...(written === key(url) ? {} : { url: written }) };
  await saveCredentials(env, data);
}

export async function forgetCredential(env: NodeJS.ProcessEnv, url: string): Promise<boolean> {
  const data = await loadCredentials(env);
  if (!data.registries[key(url)]) return false;
  delete data.registries[key(url)];
  await saveCredentials(env, data);
  return true;
}

/** What to type to sign in to a server. */
export const loginCommand = (url: string): string =>
  key(url) === key(DEFAULT_REGISTRY_URL) ? 'ahub login' : `ahub login ${url.replace(/\/+$/, '')}`;

/** Addresses of the servers the person is signed in to. */
export async function serversSignedIn(env: NodeJS.ProcessEnv): Promise<string[]> {
  return Object.entries((await loadCredentials(env)).registries).map(([k, c]) => c.url ?? k);
}

const within = (url: string, base: string): boolean => {
  const asked = key(url);
  return asked === base || ['/', '?'].some((c) => asked.startsWith(base + c));
};

/**
 * The token to read a catalog as the account signed in to it: a server only shows its private
 * catalogs to their members. Never for the public catalog, which everyone reads without saying who
 * they are: the same server only learns it from someone who reads their private spaces.
 */
export async function tokenFor(env: NodeJS.ProcessEnv, url: string): Promise<string | undefined> {
  // As it will be sent: `/spaces/../packages` is not a page of the spaces.
  const sent = URL.canParse(url) ? new URL(url).href : url;
  if (within(sent, DEFAULT_REGISTRY_URL) && !within(sent, `${DEFAULT_REGISTRY_URL}/api/v1/spaces`))
    return undefined;
  const { registries } = await loadCredentials(env);
  const base = Object.keys(registries)
    .filter((b) => within(sent, b))
    .sort((a, b) => b.length - a.length)[0];
  return base === undefined ? undefined : registries[base]!.token;
}

/** `fetch` that adds the account of the person to the requests for a server they signed in to. */
export function signedFetch(env: NodeJS.ProcessEnv, base: typeof fetch = fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const token = await tokenFor(env, input instanceof Request ? input.url : String(input));
    if (!token) return base(input, init);
    const headers = new Headers(init?.headers);
    headers.set('authorization', `Bearer ${token}`);
    return base(input, { ...init, headers });
  }) as typeof fetch;
}

// --- Requests to the server ----------------------------------------------------------

interface Answer<T> {
  status: number;
  body: T & { error?: { code?: string; message?: string } };
}

async function call<T>(
  fetchFn: typeof fetch,
  url: string,
  init: { method?: string; token?: string; json?: unknown; form?: Record<string, string> } = {},
): Promise<Answer<T>> {
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'ahub' };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  let body: string | undefined;
  if (init.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.json);
  } else if (init.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(init.form).toString();
  }
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: init.method ?? (body ? 'POST' : 'GET'),
      headers,
      ...(body ? { body } : {}),
    });
  } catch (e) {
    throw new CliError(
      'REGISTRY_FAILED',
      unknownAuthority(e)
        ? t(
            'The certificate of {0} comes from an authority that this computer does not know: ask your company to add it, or set NODE_EXTRA_CA_CERTS to its file.',
            [new URL(url).host],
          )
        : unknownName(e)
          ? t(
              '{0} cannot be found: check the address, your Internet connection, or that you are on the network of your company.',
              [new URL(url).host],
            )
          : t('{0} unreachable: {1}', [new URL(url).host, whyFailed(e)]),
    );
  }
  const parsed = (await res.json().catch(() => ({}))) as Answer<T>['body'];
  return { status: res.status, body: parsed };
}

const serverMessage = (a: Answer<unknown>): string =>
  a.body.error?.message ?? t('HTTP response {0}', [a.status]);

// --- Sign-in with a code -------------------------------------------------------------

/** Where a sign-in with a code is asked for, and then waited for. */
interface CodePlaces {
  clientId: string;
  deviceCodeUrl?: string;
  accessTokenUrl?: string;
}

interface Providers {
  /** On the server of a company, the addresses of its own sign-in with a code. */
  github: CodePlaces | null;
  company?: { name?: string } | null;
  /** People also sign in on its site with their work account (Google, Microsoft), then enter the code there. */
  work?: CodePlaces | null;
}

export interface DeviceCode {
  userCode: string;
  verificationUri: string;
}

/** A server that a person signs in to; `added` once they have, when it is not in their list yet. */
export interface SignInServer {
  name: string;
  url: string;
  add?: true;
}

/** Where the person agrees, in words: GitHub, or the address of a site. */
export const placeOf = (verificationUri: string): string => {
  const host = URL.canParse(verificationUri) ? new URL(verificationUri).host : verificationUri;
  return host === 'github.com' ? 'GitHub' : host;
};

const LOCAL = /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/** The address of a server as a person writes it: `agenteca.acme.com`, or one of its pages. */
export function typedServer(given: string): string {
  const written = given.trim();
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(written) ? written : `https://${written}`;
  const url = URL.canParse(full) ? new URL(full) : undefined;
  if (url) url.search = url.hash = '';
  const server = url && /^[^\s]+$/.test(written) ? serverAddress(url.href) : undefined;
  if (!url || !server)
    throw new CliError('USAGE', t('"{0}" is not the address of an Agenteca server', [written]));
  // What the person signs in with would go through the network in the clear.
  if (url.protocol === 'http:' && !LOCAL.test(url.hostname))
    throw new CliError('USAGE', t('the address of the server has to begin with https://: {0}', [written]));
  return server;
}

/**
 * The server that a person named by its address only, once it has answered. It has to sign people in
 * itself, as the server of a company does: one that sends to GitHub could be anybody, asking for the
 * agreement in the name of an application that the person already trusts there.
 */
export async function meetServer(given: string, fetchFn: typeof fetch, work = false): Promise<SignInServer> {
  const typed = typedServer(given);
  const { origin } = new URL(typed);
  // The address of a page, copied from the browser, also leads to the server.
  for (const url of new Set([typed, origin])) {
    const { status, body } = await call<Partial<Providers>>(fetchFn, `${url}/api/v1/auth/providers`);
    if (status !== 200 || typeof body.github !== 'object') continue;
    const { deviceCodeUrl, accessTokenUrl } = (work ? body.work : body.github) ?? {};
    const own = [deviceCodeUrl, accessTokenUrl].every(
      (u) => u !== undefined && URL.canParse(u) && new URL(u).origin === origin,
    );
    if (!own)
      throw new CliError(
        'UNSUPPORTED',
        t(
          '{0} is not the server of a company, with its own sign-in. If you trust it, add it first: ahub registry add {1}',
          [new URL(url).host, url],
        ),
      );
    const company = body.company?.name;
    const name = typeof company === 'string' ? shortName(company) : '';
    return { name: name || registryNameFromUrl(url), url, add: true };
  }
  throw new CliError('NOT_FOUND', t('no Agenteca server at {0}: check the address', [typed]));
}

const shortName = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '');

/** A sign-in that was begun: what is needed to finish it, once the person has entered the code. */
export interface PendingLogin extends DeviceCode {
  url: string;
  /** Name under which the server is added, once the person is signed in. */
  name?: string;
  /** The server signs people in itself: it gives no GitHub token. */
  own?: true;
  /** With a work account. */
  work?: true;
  /** The server also signs in with a work account, and this sign-in is not one. */
  workToo?: true;
  clientId: string;
  accessTokenUrl: string;
  deviceCode: string;
  /** Seconds between two questions to GitHub. */
  interval: number;
  /** When the code stops working, in milliseconds. */
  expiresAt: number;
}

/**
 * Asks for a code: for the GitHub app of the server, or for the server itself when it has none. With
 * `work`, for the site of the server, where the person signs in with the account of their company;
 * `before`: they did so the last time, and do it again if the server still offers it.
 */
export async function beginLogin(
  base: string,
  fetchFn: typeof fetch,
  asked: boolean | 'before' = false,
): Promise<PendingLogin> {
  const { status, body } = await call<Partial<Providers>>(fetchFn, `${base}/api/v1/auth/providers`);
  const offers = status === 200 ? body : {};
  const work = asked === 'before' ? Boolean(offers.work) : asked;
  if (work && !offers.work)
    throw new CliError(
      'UNSUPPORTED',
      offers.company
        ? t('{0} is the server of a company: sign in without --work', [base])
        : t('{0} does not offer sign-in with a work account', [base]),
    );
  const own = work || Boolean(offers.company);
  const gh = work ? offers.work : offers.github;
  if (!gh?.deviceCodeUrl || !gh.accessTokenUrl)
    throw new CliError(
      'UNSUPPORTED',
      offers.work
        ? t('{0} only signs in with a work account: add --work', [base])
        : t('{0} does not offer sign-in with a code', [base]),
    );
  const start = await call<{
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    expires_in?: number;
    interval?: number;
    error?: string;
  }>(fetchFn, gh.deviceCodeUrl, { form: { client_id: gh.clientId, scope: '' } });
  const s = start.body as Record<string, unknown>;
  if (start.status !== 200 || typeof s.device_code !== 'string' || typeof s.user_code !== 'string')
    throw new CliError(
      'UNSUPPORTED',
      s.error === 'device_flow_disabled'
        ? t('sign-in with a code is not turned on for the GitHub app of {0}', [base])
        : t('{0} did not give a sign-in code ({1})', [
            placeOf(gh.deviceCodeUrl),
            String(s.error ?? start.status),
          ]),
    );
  return {
    url: base,
    ...(own ? { own: true as const } : {}),
    ...(work ? { work: true as const } : {}),
    ...(!own && offers.work ? { workToo: true as const } : {}),
    clientId: gh.clientId,
    accessTokenUrl: gh.accessTokenUrl,
    deviceCode: s.device_code,
    userCode: s.user_code,
    verificationUri: String(s.verification_uri ?? 'https://github.com/login/device'),
    interval: typeof s.interval === 'number' ? s.interval : 5,
    expiresAt: Date.now() + (typeof s.expires_in === 'number' ? s.expires_in : 900) * 1000,
  };
}

/** Waits for the agreement of the person, then exchanges what it gave for an Agenteca token. */
export async function finishLogin(
  pending: PendingLogin,
  fetchFn: typeof fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<Credential> {
  const base = pending.url;
  const place = placeOf(pending.verificationUri);
  let { interval } = pending;
  let githubToken: string | undefined;
  while (!githubToken) {
    if (Date.now() > pending.expiresAt)
      throw new CliError('AUTH_REQUIRED', t('the code expired: run "ahub login" again'));
    await sleep(interval * 1000);
    const poll = await call<Record<string, unknown>>(fetchFn, pending.accessTokenUrl, {
      form: {
        client_id: pending.clientId,
        device_code: pending.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      },
    });
    const p = poll.body as Record<string, unknown>;
    if (typeof p.access_token === 'string') githubToken = p.access_token;
    else if (p.error === 'authorization_pending') continue;
    else if (p.error === 'slow_down') interval = typeof p.interval === 'number' ? p.interval : interval + 5;
    else if (p.error === 'expired_token')
      throw new CliError('AUTH_REQUIRED', t('the code expired: run "ahub login" again'));
    else if (p.error === 'access_denied')
      throw new CliError('AUTH_REQUIRED', t('sign-in cancelled on {0}', [place]));
    else
      throw new CliError(
        'AUTH_REQUIRED',
        t('{0} refused the sign-in ({1})', [place, String(p.error ?? poll.status)]),
      );
  }
  const session = await call<{ token?: string; user?: { login?: string | null } }>(
    fetchFn,
    `${base}/api/v1/auth/github/token`,
    { json: { accessToken: githubToken } },
  );
  if (session.status !== 200 || typeof session.body.token !== 'string')
    throw new CliError('AUTH_REQUIRED', t('{0} refused the sign-in: {1}', [base, serverMessage(session)]));
  return {
    token: session.body.token,
    ...(pending.own ? { own: true as const } : { githubToken }),
    ...(pending.work ? { work: true as const } : {}),
    login: session.body.user?.login ?? '',
    savedAt: new Date().toISOString(),
  };
}

const pendingPath = (env: NodeJS.ProcessEnv): string =>
  path.join(path.dirname(configPath(env)), 'login.json');

/** Keeps a sign-in between the two commands of an app: whoever reads it could finish it. */
export async function keepPending(env: NodeJS.ProcessEnv, pending: PendingLogin): Promise<void> {
  await writeOwn(pendingPath(env), pending);
}

export async function pendingLogin(env: NodeJS.ProcessEnv, url: string): Promise<PendingLogin | undefined> {
  try {
    const p = JSON.parse(await readFile(pendingPath(env), 'utf8')) as PendingLogin;
    return p.url === url && typeof p.deviceCode === 'string' ? p : undefined;
  } catch {
    return undefined;
  }
}

export const forgetPending = (env: NodeJS.ProcessEnv): Promise<void> => rm(pendingPath(env), { force: true });

/** Signs in with an API token that the user created on the server: for one without GitHub, or for a CI. */
export async function tokenLogin(base: string, given: string, fetchFn: typeof fetch): Promise<Credential> {
  const token = given.trim();
  if (!/^[\x21-\x7e]+$/.test(token)) throw new CliError('USAGE', t('no API token received'));
  const cred: Credential = { token, login: '', savedAt: new Date().toISOString() };
  const me = await call<{ login?: string | null; email?: string }>(fetchFn, `${base}/api/v1/me`, { token });
  if (me.status !== 200)
    throw new CliError('AUTH_REQUIRED', t('{0} refused the sign-in: {1}', [base, serverMessage(me)]));
  return { ...cred, login: me.body.login ?? me.body.email ?? '' };
}

/** The account of a stored sign-in, as the server sees it now. */
export async function whoami(base: string, cred: Credential, fetchFn: typeof fetch): Promise<string> {
  const me = await call<{ login?: string | null; email?: string }>(fetchFn, `${base}/api/v1/me`, {
    token: cred.token,
  });
  if (me.status === 401)
    throw new CliError(
      'AUTH_REQUIRED',
      t('the sign-in to {0} is no longer valid: run "{1}"', [base, loginCommand(base)]),
    );
  if (me.status !== 200) throw new CliError('REGISTRY_FAILED', serverMessage(me));
  return me.body.login ?? me.body.email ?? cred.login;
}

/** Closes the session on the server (the token is revoked); the local copy is removed by the caller. */
export async function revoke(base: string, cred: Credential, fetchFn: typeof fetch): Promise<void> {
  await call(fetchFn, `${base}/api/v1/auth/logout`, { method: 'POST', token: cred.token }).catch(
    () => undefined,
  );
}

// --- Publication ------------------------------------------------------------------------

/** owner/repo of the `origin` remote of a folder on GitHub, or its URL for another host. */
export async function originSource(cwd: string): Promise<string | undefined> {
  let url: string;
  try {
    url = (await git(['-C', cwd, 'remote', 'get-url', 'origin'])).trim();
  } catch {
    return undefined;
  }
  const gh =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(
      url,
    );
  if (gh) return `${gh[1]}/${gh[2]}`;
  return /^https:\/\//.test(url) ? url : undefined;
}

export interface PublishRequest {
  source: string;
  name?: string;
  tools?: string[];
  tags?: string[];
}

type Contents = Record<string, unknown[] | number>;
const count = (v: unknown[] | number | undefined): number => (Array.isArray(v) ? v.length : (v ?? 0));
const counts = (c: Contents | undefined) => ({
  skills: count(c?.skills),
  agents: count(c?.agents),
  commands: count(c?.commands),
  instructions: count(c?.instructions),
  hooks: count(c?.hooks),
  mcpServers: count(c?.mcpServers),
});

interface Preview {
  name: string;
  nameAvailable: boolean;
  listedAs: { id: number; name: string } | null;
  source: string;
  description: string | null;
  license: string | null;
  tools: string[];
  latestVersion: string;
  scanBlocked: boolean;
  findings: FindingData[];
  contents: Contents;
}

interface Published {
  package: {
    name: string;
    source: string;
    description: string | null;
    license: string | null;
    tools: string[];
    latestVersion: string | null;
    status: 'published' | 'pending' | 'blocked' | 'removed';
    scan: 'clean' | 'warnings' | 'blocked';
    contents: Contents;
    webUrl?: string;
  };
}

/**
 * Sends the repository to the server: first the GitHub token again (the server keeps it an hour to
 * check that the user maintains the repository), then the package, as a preview or for real.
 */
export async function publishRequest(
  base: string,
  registry: string,
  cred: Credential,
  req: PublishRequest,
  dryRun: boolean,
  fetchFn: typeof fetch,
): Promise<PublishData> {
  // Signed in with an API token: the server decides on the rights of the account alone.
  if (cred.githubToken) {
    const access = await call(fetchFn, `${base}/api/v1/auth/github/token`, {
      method: 'PUT',
      token: cred.token,
      json: { accessToken: cred.githubToken },
    });
    if (access.status === 401 || access.status === 403)
      throw new CliError(
        'AUTH_REQUIRED',
        t('sign in to {0} again: "ahub login" ({1})', [base, serverMessage(access)]),
      );
    if (access.status !== 200) throw new CliError('REGISTRY_FAILED', serverMessage(access));
  }
  const res = await call<Preview & Published>(fetchFn, `${base}/api/v1/packages`, {
    token: cred.token,
    json: {
      source: req.source,
      ...(req.name ? { name: req.name } : {}),
      ...(req.tools?.length ? { tools: req.tools } : {}),
      ...(req.tags?.length ? { tags: req.tags } : {}),
      ...(dryRun ? { dryRun: true } : {}),
    },
  });
  if (res.status === 401)
    throw new CliError(
      'AUTH_REQUIRED',
      t('sign in to {0} again: "ahub login" ({1})', [base, serverMessage(res)]),
    );
  if (res.status !== 200 && res.status !== 201)
    throw new CliError('PUBLISH_REFUSED', serverMessage(res), {
      status: res.status,
      code: res.body.error?.code,
    });
  const common = { registry, url: base };
  if (dryRun) {
    const p = res.body as Preview;
    return {
      ...common,
      published: false,
      name: p.name,
      nameAvailable: p.nameAvailable,
      update: p.listedAs !== null,
      source: p.source,
      description: p.description,
      license: p.license,
      tools: p.tools,
      version: p.latestVersion,
      contents: counts(p.contents),
      scan: { blocked: p.scanBlocked, findings: p.findings ?? [] },
    };
  }
  const pkg = (res.body as Published).package;
  return {
    ...common,
    published: true,
    name: pkg.name,
    nameAvailable: true,
    // The server answers the same for a new package and for one read again: the preview tells.
    update: false,
    source: pkg.source,
    description: pkg.description,
    license: pkg.license,
    tools: pkg.tools,
    version: pkg.latestVersion,
    contents: counts(pkg.contents),
    scan: { blocked: pkg.scan === 'blocked', findings: [] },
    status: pkg.status,
    ...(pkg.webUrl ? { webUrl: pkg.webUrl } : {}),
  };
}
