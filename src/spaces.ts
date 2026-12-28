/**
 * Private spaces of the person: which ones they are in, and what each lets them install from the
 * public catalog. A server learns who is asking only when the person has a space there: the list is
 * read after `ahub login` or `ahub spaces`, then again at each command that depends on it, and never
 * for someone who has none. What was read last is kept in `spaces.json`, next to the sign-ins: it
 * still applies when the server cannot be reached.
 */
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AhubError,
  type CatalogRule,
  configPath,
  fetchWithDeadline,
  forgetSpaces,
  loadSpaces,
  type PersonSpace,
  type ProjectContext,
  type RegistryEntry,
  limitsOf,
  matchesQuery,
  parseDepString,
  rankEntries,
  refusedBy,
  serverAddress,
  SPACE_RE,
  SpaceClient,
  type SpaceExtension,
  spaceRef,
  canonicalDepString,
  type SpaceLimit,
} from '@agenteca/core';
import { loginCommand, serversSignedIn, signedFetch } from './account.js';
import { t } from './i18n.js';
import type { Warning } from './types.js';

type Stored = Omit<PersonSpace, 'server'>;
interface SpacesFile {
  servers: Record<string, { spaces: Stored[] }>;
}

const spacesPath = (env: NodeJS.ProcessEnv): string =>
  path.join(path.dirname(configPath(env)), 'spaces.json');
const addressOf = (url: string): string => serverAddress(url) ?? url.replace(/\/+$/, '');
const keyOf = (url: string): string => addressOf(url).toLowerCase();

async function readStored(env: NodeJS.ProcessEnv): Promise<SpacesFile> {
  try {
    const data = JSON.parse(await readFile(spacesPath(env), 'utf8')) as Partial<SpacesFile>;
    return { servers: typeof data.servers === 'object' && data.servers ? data.servers : {} };
  } catch {
    return { servers: {} };
  }
}

async function store(env: NodeJS.ProcessEnv, server: string, spaces: PersonSpace[] | undefined) {
  const data = await readStored(env);
  const before = JSON.stringify(data.servers[keyOf(server)]);
  if (spaces) data.servers[keyOf(server)] = { spaces: spaces.map(({ server: _server, ...s }) => s) };
  else delete data.servers[keyOf(server)];
  if (JSON.stringify(data.servers[keyOf(server)]) === before) return;
  const file = spacesPath(env);
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  await chmod(temporary, 0o600).catch(() => undefined);
  await rename(temporary, file);
}

const RULES: readonly string[] = ['everything', 'accepted', 'nothing'] satisfies CatalogRule[];

/** What was read last. A line of the file that says nothing sure is the strictest rule, not the widest. */
const lastKnown = (data: SpacesFile, server: string): PersonSpace[] =>
  (data.servers[keyOf(server)]?.spaces ?? []).map((s) => ({
    ...s,
    server,
    rule: RULES.includes(s.rule) ? s.rule : 'nothing',
    accepted: Array.isArray(s.accepted) ? s.accepted : [],
  }));

export interface Spaces {
  /** Every space of the person, on every server they are signed in to. */
  all: PersonSpace[];
  /** Those that limit what the person installs from elsewhere. */
  limits: SpaceLimit[];
  client: SpaceClient;
  /** Servers whose answer could not be read: what was known before still applies. */
  failures: Array<{ server: string; error: AhubError }>;
}

/**
 * The spaces of the person. `ask`: `known`, the servers where the person had a space; `all`, every
 * server they are signed in to; `none`, only what was read last. Never fails because of a server.
 */
export async function readSpaces(
  env: NodeJS.ProcessEnv,
  cacheDir: string,
  ask: 'known' | 'all' | 'none',
  only?: string,
): Promise<Spaces> {
  const servers = [...new Set((await serversSignedIn(env)).map(addressOf))];
  const data = await readStored(env);
  const failures: Spaces['failures'] = [];
  const all: PersonSpace[] = [];
  for (const spaces of await Promise.all(
    servers.map(async (server) => {
      const known = lastKnown(data, server);
      const asked =
        ask === 'all'
          ? only === undefined || keyOf(only) === keyOf(server)
          : ask === 'known' && known.length > 0;
      if (!asked) return known;
      try {
        return await loadSpaces(server, signedFetch(env, fetchWithDeadline(10_000)));
      } catch (e) {
        failures.push({
          server,
          error: e instanceof AhubError ? e : new AhubError('REGISTRY_FAILED', String(e)),
        });
        return known;
      }
    }),
  ))
    all.push(...spaces);
  // One after the other: they share a file.
  if (ask !== 'none')
    for (const server of servers) {
      const mine = all.filter((s) => s.server === server);
      if (failures.some((f) => f.server === server) || (ask === 'known' && !data.servers[keyOf(server)]))
        continue;
      if (ask === 'all' && only !== undefined && keyOf(only) !== keyOf(server)) continue;
      await store(env, server, mine);
    }
  return {
    all,
    limits: limitsOf(all),
    client: new SpaceClient({ fetch: signedFetch(env), servers, cacheDir }),
    failures,
  };
}

/** Forgets the spaces of a server, and erases the copies of their extensions, when signing out. */
export async function leaveSpaces(env: NodeJS.ProcessEnv, cacheDir: string, server: string): Promise<void> {
  await store(env, server, undefined);
  await forgetSpaces(cacheDir, server);
}

/** Gives a project what it needs to install from the spaces, and their rules. */
export const useSpaces = (ctx: ProjectContext, spaces: Spaces): ProjectContext => {
  ctx.spaces = spaces.client;
  ctx.limits = spaces.limits;
  return ctx;
};

/** A sign-in that ran out: the person sees nothing of their spaces any more, and has to know it. */
export const spaceWarnings = (spaces: Spaces): Warning[] =>
  spaces.failures.map(({ server, error }) =>
    error.code === 'AUTH_REQUIRED'
      ? {
          code: 'SIGN_IN_EXPIRED',
          message: t('the sign-in to {0} is no longer valid: run "{1}"', [server, loginCommand(server)]),
        }
      : { code: 'SPACE_NOT_READ', message: error.message },
  );

/** Whether a name can be the short name of a space: words, then eight characters drawn at random. */
export const looksLikeSpace = (name: string): boolean => SPACE_RE.test(name) && /-[0-9a-f]{8}$/.test(name);

/** An extension of a space, as the lists show a package. */
export interface SpaceEntry extends RegistryEntry {
  space: { slug: string; name: string };
  /** What `ahub add` takes. */
  reference: string;
  blocked: boolean;
}

const entryOf = (space: PersonSpace, e: SpaceExtension): SpaceEntry => ({
  name: e.name,
  registry: space.space,
  source: canonicalDepString(spaceRef(space.server, space.space, e.id)!),
  ...(e.description ? { description: e.description } : {}),
  ...(e.version ? { version: e.version } : {}),
  ...(e.license ? { license: e.license } : {}),
  ...(e.tools.length > 0 ? { tools: e.tools } : {}),
  ...(e.nativePlugin ? { nativePlugin: true } : {}),
  ...(e.webUrl ? { webUrl: e.webUrl } : {}),
  space: { slug: space.space, name: space.name },
  reference: e.reference,
  blocked: e.blocked,
});

/**
 * The extensions that the person sees in these spaces; a space that does not answer is reported, unless
 * `spaceWarnings` already tells about its server.
 */
export async function spaceEntries(
  spaces: Spaces,
  only?: string,
  wanted: { query?: string; tool?: string } = {},
): Promise<{ entries: SpaceEntry[]; failures: Array<{ registry: string; message: string }> }> {
  const failures: Array<{ registry: string; message: string }> = [];
  const found = await Promise.all(
    spaces.all
      .filter((s) =>
        only === undefined ? !spaces.failures.some((f) => f.server === s.server) : s.space === only,
      )
      .map(async (s) => {
        try {
          const all = (await spaces.client.extensions(s.server, s.space)).map((e) => entryOf(s, e));
          if (wanted.query === undefined) return all;
          // To choose among them: not those that nobody can install.
          return rankEntries(
            all.filter(
              (e) =>
                !e.blocked &&
                matchesQuery(e, wanted.query!) &&
                (!wanted.tool || !e.tools || e.tools.includes(wanted.tool)),
            ),
            wanted.query,
          );
        } catch (e) {
          failures.push({ registry: s.space, message: e instanceof Error ? e.message : String(e) });
          return [];
        }
      }),
  );
  return { entries: found.flat(), failures };
}

/** The space that does not let the person install what a catalog lists, if there is one. */
export const refusedEntry = (e: { source: string }, limits: SpaceLimit[]): SpaceLimit | undefined => {
  try {
    return refusedBy(parseDepString(e.source), limits);
  } catch {
    // An address that cannot be read cannot be installed either: `add` says why.
    return undefined;
  }
};

/** What the person can still take of each pack, by its name; `undefined` when no space limits them. */
export function packsAccepted(
  spaces: Spaces,
): Map<string, { server: string; selected: number; offered: number }> | undefined {
  const limiting = spaces.all.filter((s) => s.rule !== 'everything');
  if (limiting.length === 0) return undefined;
  const counts = new Map<string, { server: string; selected: number; offered: number }>();
  // Every space must accept it: those of the first one are enough to look at.
  for (const a of limiting[0]!.accepted) {
    if (refusedEntry(a, spaces.limits)) continue;
    for (const p of a.packs) {
      const c = counts.get(p.name) ?? { server: limiting[0]!.server, selected: 0, offered: 0 };
      c[p.selected ? 'selected' : 'offered'] += 1;
      counts.set(p.name, c);
    }
  }
  return counts;
}
