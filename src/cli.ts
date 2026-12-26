import {
  AHUB_VERSION,
  AhubError,
  applyInstall,
  canonicalDepString,
  createContext,
  type DepRef,
  detectLocale,
  detectTargets,
  discardInstall,
  exportMarketplace,
  hasBlocking,
  inferRegistryKind,
  inspectPackage,
  inspectServedPackage,
  type InstallRequest,
  listInstalled,
  listOutdated,
  listSkills,
  loadCatalog,
  DEFAULT_REGISTRY_NAME,
  depIdentity,
  effectiveRegistries,
  fetchWithDeadline,
  getLocale,
  installCountOff,
  matchInstalls,
  type PackageReport,
  planCopy,
  sendInstalls,
  isDefaultRegistryUrl,
  loadConfig,
  loadLock,
  loadManifest,
  loadPack,
  loadPacks,
  type Locale,
  LOCALES,
  ManifestFile,
  type Pack,
  type MarketplaceFormat,
  parseCliPackageArg,
  parseDepString,
  parseLocale,
  type PreparedInstall,
  prepareInstall,
  type ProjectContext,
  type RegistryConfig,
  registryNameFromUrl,
  saveConfig,
  scanFiles,
  searchRegistries,
  setLocale,
  settleRepository,
  summarizeFindings,
  sha256Hex,
  SUPPORTED_TARGETS,
  TARGET_LABELS,
  type Target,
  toSarif,
} from '@agenteca/core';
import { Command, CommanderError, Option } from 'commander';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  CliError,
  credentialFor,
  deviceLogin,
  forgetCredential,
  signedFetch,
  tokenFor,
  tokenLogin,
  originSource,
  publishRequest,
  revoke,
  storeCredential,
  whoami,
} from './account.js';
import * as render from './render.js';
import {
  type AccountData,
  type PublishData,
  type ChangeData,
  type ConfigData,
  type Envelope,
  type ErrorCode,
  type ErrorInfo,
  EXIT,
  type InfoData,
  type InitData,
  type ListData,
  type OutdatedData,
  type PacksData,
  type RegistryData,
  type RegistryExportData,
  type RegistryListData,
  type ScanCommandData,
  SCHEMA_VERSION,
  type SearchData,
  type SkillsData,
  type Tool,
  type VersionData,
  type Warning,
} from './types.js';
import { t } from './i18n.js';

/** Injectable input and output: the CLI is tested without starting a process. */
export interface IO {
  cwd: string;
  env: NodeJS.ProcessEnv;
  out(text: string): void;
  err(text: string): void;
  isTTY: boolean;
  /** Asks a question and returns the answer; absent outside a terminal. */
  ask?(question: string): Promise<string>;
  /** Reads a secret: typed without being shown in a terminal, otherwise the whole standard input. */
  secret?(question: string): Promise<string>;
}

interface Outcome<T> {
  data: T | null;
  warnings?: Warning[];
  human?: string;
  error?: ErrorInfo;
  /** Raw output instead of the envelope (SARIF report). */
  raw?: string;
  exit?: number;
}

const require = createRequire(import.meta.url);
const CLI_VERSION = (require('../package.json') as { version: string }).version;

export function exitCodeFor(code: ErrorCode): number {
  switch (code) {
    case 'USAGE':
    case 'NO_TARGET':
      return EXIT.USAGE;
    case 'SCAN_BLOCKED':
      return EXIT.SCAN_BLOCKED;
    case 'CONFIRMATION_REQUIRED':
    case 'PLAN_CHANGED':
      return EXIT.CONFIRMATION_REQUIRED;
    case 'FILE_MODIFIED':
      return EXIT.FILE_MODIFIED;
    default:
      return EXIT.ERROR;
  }
}

function parseTools(value: string | undefined): Target[] | undefined {
  if (!value) return undefined;
  const out: Target[] = [];
  for (const raw of value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const name = raw === 'vscode' ? 'copilot' : raw;
    if (name === 'all') return [...SUPPORTED_TARGETS];
    if (!(SUPPORTED_TARGETS as readonly string[]).includes(name)) {
      throw new AhubError(
        'USAGE',
        t('unknown tool "{0}". Values: {1}, all.', [raw, SUPPORTED_TARGETS.join(', ')]),
      );
    }
    if (!out.includes(name as Target)) out.push(name as Target);
  }
  return out;
}

interface CommonOpts {
  json?: boolean;
  verbose?: boolean;
  cwd?: string;
  global?: boolean;
  tool?: string;
}

interface ChangeOpts extends CommonOpts {
  yes?: boolean;
  dryRun?: boolean;
  allowUnsafe?: boolean;
  expectPlan?: string;
  overwrite?: string[];
  force?: boolean;
  frozen?: boolean;
  legacySkillPaths?: boolean;
}

/** What a command asks to change; `notices` are remarks to show with the plan. */
type ChangeRequest = InstallRequest & { notices?: Warning[] };

/** The plan of a command that has nothing to do. */
function nothingToChange(ctx: ProjectContext, targets: Target[], dryRun: boolean): ChangeData {
  return {
    applied: !dryRun,
    dryRun,
    planHash: sha256Hex('nothing'),
    scope: ctx.scope,
    targets,
    appliesTo: targets,
    packages: [],
    removedPackages: [],
    files: [],
    removals: [],
    configFiles: [],
    executables: [],
    scan: { blocked: false, summary: { critical: 0, warning: 0, info: 0 }, findings: [] },
    conflicts: [],
    ...(dryRun ? {} : { result: { written: [], removed: [], skipped: [] } }),
  };
}

function toChangeData(p: PreparedInstall, dryRun: boolean): ChangeData {
  return {
    applied: false,
    dryRun,
    planHash: p.planHash,
    scope: p.ctx.scope,
    targets: p.targets,
    appliesTo: p.appliesTo,
    packages: p.packages.map((pkg) => {
      const { summary, depth: _depth, ...rest } = pkg;
      return {
        ...rest,
        contents: {
          skills: summary.skills.map((s) => s.name),
          agents: summary.agents,
          commands: summary.commands,
          instructions: summary.instructions,
          hooks: summary.hooks.map((h) => h.name),
          mcpServers: summary.mcpServers.map((m) => m.name),
          scripts: summary.scripts,
        },
      };
    }),
    removedPackages: p.removedPackages,
    files: p.plan.files.map((f) => ({
      path: f.path,
      action: f.action,
      ...(f.reason ? { reason: f.reason } : {}),
      primitive: f.primitive,
      targets: f.targets,
    })),
    removals: p.plan.removals.map((r) => ({ path: r.path, action: r.action })),
    configFiles: p.plan.merges.map((m) => ({
      path: m.path,
      kind: m.kind,
      action: m.action,
      changes: m.changes,
      conflicts: m.conflicts,
    })),
    executables: p.executables,
    scan: { blocked: p.blocked, summary: summarizeFindings(p.findings), findings: p.findings },
    conflicts: p.plan.conflicts,
  };
}

function hasChanges(p: PreparedInstall): boolean {
  return (
    p.manifestChanged ||
    p.removedPackages.length > 0 ||
    p.packages.some((x) => x.change !== 'unchanged') ||
    p.plan.files.some((f) => f.action !== 'unchanged') ||
    p.plan.removals.some((r) => r.action !== 'missing') ||
    p.plan.merges.some((m) => m.action !== 'unchanged')
  );
}

/** Walks a folder for the scan, without following symbolic links. */
async function collectFiles(
  root: string,
  rel = '',
  out: Array<{ path: string; bytes: Buffer }> = [],
): Promise<Array<{ path: string; bytes: Buffer }>> {
  const abs = rel ? path.join(root, rel) : root;
  for (const entry of (await readdir(abs, { withFileTypes: true })).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  )) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    const st = await lstat(path.join(root, childRel));
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) await collectFiles(root, childRel, out);
    else if (st.isFile() && st.size <= 5 * 1024 * 1024)
      out.push({ path: childRel, bytes: await readFile(path.join(root, childRel)) });
  }
  return out;
}

/**
 * Language of the messages: `--lang <code>` first, then AHUB_LANG and the usual locale variables.
 * Read before the commands are declared, because their help texts are translated too.
 */
function requestedLocale(argv: string[], env: NodeJS.ProcessEnv): Locale {
  const i = argv.findIndex((a) => a === '--lang' || a.startsWith('--lang='));
  if (i >= 0) {
    const value = argv[i]!.includes('=') ? argv[i]!.slice('--lang='.length) : argv[i + 1];
    const locale = parseLocale(value);
    if (locale) return locale;
  }
  return detectLocale(env);
}

/** Entry point of the CLI. Returns the exit code. */
/** The names of a comma-separated option. */
const listOf = (value: string): string[] =>
  value
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** `pack:marketing` or `pack:marketing@agenteca`: every package of a pack. */
const PACK_ARG = /^pack:([a-z0-9][a-z0-9-]{0,62})(?:@(.+))?$/i;

export async function run(argv: string[], io: IO): Promise<number> {
  setLocale(requestedLocale(argv, io.env));
  let exitCode: number = EXIT.OK;
  const wantsJson = argv.includes('--json');
  const verbose = argv.includes('--verbose');
  let usageOutput = '';

  const emit = <T>(command: string, json: boolean, o: Outcome<T>): void => {
    const warnings = o.warnings ?? [];
    if (o.raw !== undefined) {
      io.out(o.raw.endsWith('\n') ? o.raw : `${o.raw}\n`);
    } else if (json) {
      const envelope: Envelope<T> = {
        schemaVersion: SCHEMA_VERSION,
        command,
        ok: !o.error,
        data: o.data,
        warnings,
        error: o.error ?? null,
      };
      io.out(JSON.stringify(envelope, null, 2) + '\n');
    } else {
      if (o.human) io.out(o.human.endsWith('\n') ? o.human : `${o.human}\n`);
      if (warnings.length > 0) io.err(render.warnings(warnings, verbose));
      if (o.error) io.err(t('Error: {0}\n', [o.error.message]));
    }
    exitCode = o.exit ?? (o.error ? exitCodeFor(o.error.code) : EXIT.OK);
  };

  const exec = async <T>(command: string, opts: CommonOpts, fn: () => Promise<Outcome<T>>): Promise<void> => {
    try {
      emit(command, opts.json === true, await fn());
    } catch (e) {
      const error: ErrorInfo =
        e instanceof AhubError || e instanceof CliError
          ? {
              code: e.code as ErrorCode,
              message: e.message,
              ...(e.details !== undefined ? { details: e.details } : {}),
            }
          : { code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) };
      emit(command, opts.json === true, { data: null, error });
    }
  };

  const contextFor = (opts: CommonOpts): ProjectContext =>
    createContext({
      cwd: opts.cwd ? path.resolve(io.cwd, opts.cwd) : io.cwd,
      env: io.env,
      ...(opts.global ? { global: true } : {}),
    });

  const registryContext = (ctx: ProjectContext) => ({
    git: ctx.git,
    home: ctx.home,
    cwd: ctx.scope === 'user' ? io.cwd : ctx.root,
    fetch: signedFetch(io.env),
  });

  const interactive = (opts: CommonOpts): boolean => io.isTTY && !opts.json && typeof io.ask === 'function';
  const yes = async (question: string): Promise<boolean> =>
    /^(y|yes|o|oui|s|si|sí|是|हाँ)$/i.test((await io.ask!(t('{0} [y/N] ', [question]))).trim());

  /** Registries in use: the configured ones and the official catalog. */
  const registriesInUse = async () => effectiveRegistries(await loadConfig(io.env), io.env);

  /** The packs of every registry, or of a single one; a registry that fails is reported, not fatal. */
  const listPacks = async (registry: string | undefined, ctx: ProjectContext) => {
    const registries = await registriesInUse();
    const selected = registry ? registries.filter((r) => r.name === registry) : registries;
    if (registry && selected.length === 0)
      throw new AhubError('NOT_FOUND', t('unknown registry "{0}"', [registry]));
    const packs: Pack[] = [];
    const failures: PacksData['failures'] = [];
    for (const reg of selected) {
      try {
        packs.push(...(await loadPacks(reg, registryContext(ctx))));
      } catch (e) {
        failures.push({ registry: reg.name, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return { registries, packs, failures };
  };

  /** One pack with its packages: `marketing`, from the first registry that has it. */
  const findPack = async (name: string, registry: string | undefined, ctx: ProjectContext) => {
    const { registries, packs, failures } = await listPacks(registry, ctx);
    const pack = packs.find((p) => p.name === name.toLowerCase());
    if (!pack) {
      const failed = failures.map((f) => `${f.registry}: ${f.message}`).join('; ');
      throw new AhubError(
        'NOT_FOUND',
        t('no pack "{0}". The packs: {1}', [name, packs.map((p) => p.name).join(', ') || '—']) +
          (failed ? t(' (failed registries: {0})', [failed]) : ''),
      );
    }
    const reg = registries.find((r) => r.name === pack.registry)!;
    const all = await loadPack(reg, pack.name, registryContext(ctx));
    const offered = all.filter((e) => e.choice?.selected === false);
    return {
      ...pack,
      packages: all.filter((e) => !offered.includes(e)),
      ...(offered.length > 0 ? { offered } : {}),
    };
  };

  /** Turns an argument of `add` into a dependency, going through the registries if needed. */
  const resolvePackageArg = async (arg: string, ctx: ProjectContext): Promise<DepRef> =>
    (await resolveCatalogArg(arg, ctx)).ref;
  /**
   * What `update` and `remove` name, as the manifest knows it. A catalog name (`pdf@agenteca`) stands
   * for the package `add` installed under that name; anything else is left as typed.
   */
  const directDependencies = async (args: string[], ctx: ProjectContext): Promise<string[]> => {
    const manifest = await loadManifest(ctx);
    return Promise.all(
      args.map(async (arg) => {
        if (!manifest || manifest.findDependency(arg)) return arg;
        try {
          if (parseCliPackageArg(arg).type === 'dep') return arg;
          const identity = depIdentity(await resolvePackageArg(arg, ctx));
          return manifest.findDependency(identity) ? identity : arg;
        } catch {
          // Unknown to the catalogs, or no catalog can be reached: the error names what was typed.
          return arg;
        }
      }),
    );
  };
  /**
   * A package named as the lists name it (`git.example.com/acme/skills`) is read where the project
   * found it: that name does not say the port, SSH, nor where the repository ends.
   */
  const asInstalled = async (ref: DepRef, ctx: ProjectContext): Promise<DepRef> => {
    if (ref.kind !== 'git' || ref.form !== 'shorthand') return ref;
    let known: DepRef | undefined;
    // `info` is not asked for a project or for the person: the package may be of either.
    for (const at of [ctx, createContext({ cwd: io.cwd, env: io.env, global: true })]) {
      const manifest = await loadManifest(at).catch(() => undefined);
      known ??= manifest?.manifest.apm.find((d) => depIdentity(d) === depIdentity(ref));
    }
    if (!known) return ref;
    const { alias: _alias, skills: _skills, targets: _targets, connections: _connections, ...place } = known;
    delete place.ref;
    return { ...place, ...(ref.ref ? { ref: ref.ref } : {}) };
  };
  const resolveCatalogArg = async (
    arg: string,
    ctx: ProjectContext,
  ): Promise<{
    ref: DepRef;
    webUrl?: string;
    apiUrl?: string;
    version?: string;
    title?: string;
    /** The catalog's description, when it is translated into the language of ahub. */
    translated?: { description: string; language: string };
  }> => {
    const parsed = parseCliPackageArg(arg);
    if (parsed.type === 'dep') return { ref: await asInstalled(parseDepString(parsed.dep), ctx) };
    const registries = await registriesInUse();
    if (registries.length === 0) {
      throw new AhubError(
        'NOT_FOUND',
        t(
          '"{0}" looks like a catalog name, but every registry is turned off. Use owner/repo, or "ahub registry add <url>".',
          [arg],
        ),
      );
    }
    const found = await searchRegistries(
      registries,
      '',
      registryContext(ctx),
      parsed.registry ? { registry: parsed.registry } : {},
    );
    const matches = found.entries.filter((e) => e.name === parsed.name);
    if (matches.length === 0) {
      const failed = found.failures.map((f) => `${f.registry}: ${f.message}`).join('; ');
      throw new AhubError(
        'NOT_FOUND',
        (parsed.registry
          ? t('no package "{0}" in registry "{1}"', [parsed.name, parsed.registry])
          : t('no package "{0}" in the configured registries', [parsed.name])) +
          (failed ? t(' (failed registries: {0})', [failed]) : ''),
      );
    }
    if (matches.length > 1) {
      throw new AhubError(
        'USAGE',
        t('"{0}" exists in several registries: {1}. Specify name@registry.', [
          parsed.name,
          matches.map((m) => `${m.name}@${m.registry}`).join(', '),
        ]),
      );
    }
    const entry = matches[0]!;
    return {
      ref: parseDepString(entry.source),
      ...(entry.webUrl ? { webUrl: entry.webUrl } : {}),
      ...(entry.apiUrl ? { apiUrl: entry.apiUrl } : {}),
      ...(entry.version ? { version: entry.version } : {}),
      ...(entry.title ? { title: entry.title } : {}),
      ...(entry.description && entry.descriptionLanguage
        ? { translated: { description: entry.description, language: entry.descriptionLanguage } }
        : {}),
    };
  };

  /**
   * A package of an Agenteca server, read from the files that the server indexed for its version:
   * no clone, so it shows at once, with the same analysis and the same local scan as with git.
   * Undefined on any problem (an older server, the network): the caller then reads it with git.
   */
  const readServed = async (
    apiUrl: string,
    version: string,
    dep: string,
    includeText: boolean,
  ): Promise<Awaited<ReturnType<typeof inspectPackage>> | undefined> => {
    try {
      const get = fetchWithDeadline(15_000, signedFetch(io.env));
      const base = `${apiUrl}/versions/${encodeURIComponent(version)}`;
      const headers = { accept: 'application/json' };
      const [detail, listing] = await Promise.all([
        get(base, { headers }),
        get(`${base}/files`, { headers }),
      ]);
      if (!detail.ok || !listing.ok) return undefined;
      const d = (await detail.json()) as { commit?: unknown; treeSha256?: unknown };
      const body = (await listing.json()) as { files?: unknown };
      if (!Array.isArray(body.files) || body.files.length === 0) return undefined;
      const files = body.files as Array<{ path?: unknown; size?: unknown; content?: unknown }>;
      if (
        !files.every(
          (f) =>
            typeof f.path === 'string' &&
            typeof f.size === 'number' &&
            (f.content === null || typeof f.content === 'string'),
        )
      )
        return undefined;
      return await inspectServedPackage(
        dep,
        files as Array<{ path: string; size: number; content: string | null }>,
        {
          ...(typeof d.commit === 'string' ? { commit: d.commit } : {}),
          ...(typeof d.treeSha256 === 'string' ? { treeSha256: d.treeSha256 } : {}),
        },
        { includeText },
      );
    } catch {
      return undefined;
    }
  };

  /** Examples of requests a catalog gives for a package, in the language of ahub; none on any problem. */
  const readExamples = async (apiUrl: string): Promise<string[]> => {
    try {
      const res = await fetchWithDeadline(5000, signedFetch(io.env))(`${apiUrl}?lang=${getLocale()}`, {
        headers: { accept: 'application/json' },
      });
      const { examples } = (res.ok ? await res.json() : {}) as { examples?: unknown };
      return Array.isArray(examples)
        ? examples.filter((e): e is string => typeof e === 'string' && e.length <= 500).slice(0, 5)
        : [];
    } catch {
      return [];
    }
  };

  /**
   * Anonymous install counts: tells the Agenteca catalog that lists each newly installed or updated
   * package its name, version and tool. The first time, only explains it and sends nothing, so that
   * the user can turn it off first. Never fails the install, and gives up after a few seconds.
   */
  const countInstalls = async (ctx: ProjectContext, packages: PackageReport[]): Promise<Warning[]> => {
    const fresh = packages.filter((p) => p.change !== 'unchanged' && p.source === 'git');
    if (fresh.length === 0) return [];
    try {
      const config = await loadConfig(io.env);
      if (installCountOff(config, io.env)) return [];
      const catalogs = effectiveRegistries(config, io.env).filter((r) => r.kind === 'server');
      if (catalogs.length === 0) return [];
      const doFetch = fetchWithDeadline(4000);
      const reports = await matchInstalls(
        catalogs,
        fresh.map((p) => ({
          identity: p.identity,
          ...(p.version ? { version: p.version } : {}),
          targets: p.targets,
        })),
        { ...registryContext(ctx), fetch: signedFetch(io.env, doFetch) },
      );
      if (reports.length === 0) return [];
      if (!config.installCountNotice) {
        await saveConfig({ ...config, installCountNotice: true }, io.env);
        return [
          {
            code: 'INSTALL_COUNT_NOTICE',
            message: t(
              'Agenteca counts installs anonymously. From your next install or update of a package listed on an Agenteca catalog, ahub will send that catalog the package name, its version and the target tool: no identifier, no IP address kept, nothing about your project. Nothing was sent this time. To turn it off: ahub config set install-count off (or DO_NOT_TRACK=1).',
            ),
          },
        ];
      }
      await sendInstalls(catalogs, reports, { fetch: doFetch });
    } catch {
      // The count is optional: an unreadable configuration or an offline catalog changes nothing.
    }
    return [];
  };

  /** Flow shared by add, install, update, remove and copy: plan, safeguards, confirmation, application. */
  const change = async (
    command: string,
    opts: ChangeOpts,
    build: (ctx: ProjectContext) => Promise<ChangeRequest>,
  ): Promise<void> =>
    exec<ChangeData>(command, opts, async () => {
      const ctx = contextFor(opts);
      const { notices = [], ...req } = await build(ctx);
      if (req.give?.length === 0)
        return {
          data: nothingToChange(ctx, [], opts.dryRun === true),
          warnings: notices,
          human: t('Everything is up to date: nothing to do.'),
        };
      const tools = parseTools(opts.tool);
      if (tools) req.targets = tools;
      if (opts.legacySkillPaths) req.legacySkillPaths = true;
      const prepared = await prepareInstall(ctx, req);
      const data = toChangeData(prepared, opts.dryRun === true);
      const warnings: Warning[] = [
        ...notices,
        ...prepared.diagnostics,
        ...prepared.plan.conflicts
          .filter((c) => c.reason === 'merge')
          .map((c) => ({ code: 'CONFIG_ENTRY_SKIPPED', message: c.message, path: c.path })),
      ];
      const stop = async (error: ErrorInfo, human = render.plan(data)): Promise<Outcome<ChangeData>> => {
        await discardInstall(prepared);
        return { data, warnings, human, error };
      };

      if (opts.dryRun) {
        await discardInstall(prepared);
        return { data, warnings, human: t('{0}\nDry run: nothing was written.', [render.plan(data)]) };
      }
      if (opts.expectPlan && opts.expectPlan !== prepared.planHash) {
        return stop({
          code: 'PLAN_CHANGED',
          message: t(
            'the content changed since the approved plan: run again with --dry-run to see the new plan',
          ),
        });
      }
      if (prepared.blocked && !opts.allowUnsafe) {
        return stop({
          code: 'SCAN_BLOCKED',
          message: t(
            'our security check found {0} serious problem(s): nothing was installed. To install anyway, at your own risk: --allow-unsafe',
            [data.scan.summary.critical],
          ),
        });
      }

      const overwrite = new Set<string>(opts.overwrite ?? []);
      const fileConflicts = prepared.plan.conflicts.filter((c) => c.reason !== 'merge');
      const uncovered = (): typeof fileConflicts =>
        opts.force ? [] : fileConflicts.filter((c) => !overwrite.has(c.path));
      const changed = hasChanges(prepared);

      if (!opts.json && changed) io.out(`${render.plan(data)}\n`);
      if (uncovered().length > 0) {
        if (interactive(opts)) {
          for (const c of uncovered()) {
            if (await yes(t('{0}. Overwrite or delete it?', [c.message]))) overwrite.add(c.path);
          }
        }
        if (uncovered().length > 0) {
          return stop(
            {
              code: 'FILE_MODIFIED',
              message: t(
                '{0} file(s) edited by hand or unmanaged: nothing was written. Explicit agreement: --overwrite <path> (or --force for all)',
                [uncovered().length],
              ),
              details: { conflicts: uncovered() },
            },
            '',
          );
        }
      }
      if (changed && !opts.yes) {
        if (!interactive(opts)) {
          return stop(
            {
              code: 'CONFIRMATION_REQUIRED',
              message: t('confirmation required: run again with --yes (after a --dry-run to read the plan)'),
            },
            '',
          );
        }
        if (!(await yes(t('Apply these changes?')))) {
          return stop({ code: 'CONFIRMATION_REQUIRED', message: t('cancelled: nothing was written') }, '');
        }
      }

      const result = await applyInstall(prepared, {
        overwrite: opts.force ? 'all' : overwrite,
        ...(opts.allowUnsafe ? { allowUnsafe: true } : {}),
      });
      data.applied = true;
      data.result = { written: result.written, removed: result.removed, skipped: result.skipped };
      if (command !== 'remove') warnings.push(...(await countInstalls(ctx, prepared.packages)));
      return {
        data,
        warnings,
        human: changed ? render.applied(data) : t('Everything is up to date: nothing to do.'),
      };
    });

  const program = new Command('ahub')
    .description(
      t('Catalog and manager of AI agents for coding assistants: {0}', [
        Object.values(TARGET_LABELS).join(', '),
      ]),
    )
    .version(CLI_VERSION, '-V, --version', t('show the version'))
    .helpOption('-h, --help', t('show help'))
    .helpCommand('help [command]', t('show help for a command'))
    .addOption(
      new Option('--lang <code>', t('language of the messages (default: from the environment)')).choices([
        ...LOCALES,
      ]),
    )
    .exitOverride()
    .configureOutput({ writeOut: (s) => io.out(s), writeErr: (s) => (usageOutput += s) });

  const common = (cmd: Command): Command =>
    cmd
      .option('--json', t('stable JSON output (contract schemas/cli-output.v1.schema.json)'))
      .addOption(
        new Option('--lang <code>', t('language of the messages (default: from the environment)')).choices([
          ...LOCALES,
        ]),
      )
      .option('--cwd <folder>', t('project folder (default: current folder)'))
      .option('--verbose', t('show every warning, including the remarks meant for the authors of packages'))
      .helpOption('-h, --help', t('show help'));
  const scoped = (cmd: Command): Command =>
    common(cmd).option('-g, --global', t('user scope (~/.apm) instead of the project'));
  const changing = (cmd: Command): Command =>
    scoped(cmd)
      .addOption(
        new Option(
          '--tool <liste>',
          t('target tools, comma-separated: {0}, all', [SUPPORTED_TARGETS.join(', ')]),
        ),
      )
      .addOption(new Option('--target <liste>', t('alias of --tool')).hideHelp())
      .option('-y, --yes', t('apply without asking for confirmation'))
      .option('--dry-run', t('compute and show the plan without writing anything'))
      .option('--expect-plan <hash>', t('apply only if the plan has this hash (planHash from a --dry-run)'))
      .option('--allow-unsafe', t('install despite serious security problems, at your own risk'))
      .option(
        '--overwrite <path>',
        t('agree to overwrite or delete this edited file (repeatable)'),
        (v: string, acc: string[]) => [...acc, v],
        [] as string[],
      )
      .option('--force', t('agree to overwrite or delete every edited file'))
      .option(
        '--legacy-skill-paths',
        t(
          'write skills to the folder of each tool (.github/skills, .cursor/skills, .qwen/skills…) instead of .agents/skills',
        ),
      );
  const withTool = <T extends ChangeOpts & { target?: string }>(o: T): T => {
    if (!o.tool && o.target) o.tool = o.target;
    return o;
  };

  common(
    program.command('version').description(t('show the versions of the CLI and of the JSON contract')),
  ).action((opts: CommonOpts) =>
    exec<VersionData>('version', opts, async () => {
      const data: VersionData = {
        version: CLI_VERSION,
        schemaVersion: SCHEMA_VERSION,
        coreVersion: AHUB_VERSION,
        node: process.version,
      };
      return {
        data,
        human: t('ahub {0} (JSON contract {1}, core {2}, Node {3})', [
          data.version,
          data.schemaVersion,
          data.coreVersion,
          data.node,
        ]),
      };
    }),
  );

  scoped(program.command('init').description(t('create the apm.yml manifest')))
    .option('--name <name>', t('project name (default: folder name)'))
    .option('--tool <liste>', t('target tools to declare in the manifest'))
    .action((opts: CommonOpts & { name?: string }) =>
      exec<InitData>('init', opts, async () => {
        const ctx = contextFor(opts);
        const existing = await loadManifest(ctx);
        if (existing) {
          const data: InitData = {
            manifestPath: ctx.manifestPath,
            name: existing.manifest.name,
            targets: existing.manifest.targets ?? [],
            created: false,
          };
          return { data, human: t('{0} already exists: unchanged.', [ctx.manifestPath]) };
        }
        const targets = parseTools(opts.tool) ?? detectTargets(ctx.root, ctx.scope);
        const name = opts.name ?? (ctx.scope === 'user' ? 'global' : path.basename(ctx.root));
        const mf = ManifestFile.create({ name, ...(targets.length > 0 ? { targets } : {}) });
        await mkdir(path.dirname(ctx.manifestPath), { recursive: true });
        await writeFile(ctx.manifestPath, mf.toString());
        const data: InitData = { manifestPath: ctx.manifestPath, name, targets, created: true };
        return {
          data,
          human: t('Created: {0}\nTarget tools: {1}', [
            ctx.manifestPath,
            targets.length > 0 ? targets.join(', ') : t('none detected — name --tool when installing'),
          ]),
        };
      }),
    );

  changing(
    program
      .command('add')
      .description(t('add one or more packages and install them'))
      .argument(
        '<package...>',
        t('owner/repo[@tag|#ref], git URL, local path, name[@registry], or pack:<name> for a whole pack'),
      )
      .option('--only <list>', t('with pack:<name>: these packages of the pack, comma-separated'))
      .option(
        '--no-connections',
        t(
          'leave out the online services the packages would connect; a package that is only a connection keeps it',
        ),
      ),
  ).action((pkgs: string[], opts: ChangeOpts & { only?: string; connections?: boolean }) =>
    change('add', withTool(opts), async (ctx) => {
      const add: DepRef[] = [];
      const only = opts.only ? new Set(listOf(opts.only)) : undefined;
      if (only && !pkgs.some((p) => PACK_ARG.test(p)))
        throw new AhubError('USAGE', t('--only goes with a pack: ahub add pack:<name> --only <packages>'));
      const known = (await loadManifest(ctx))?.manifest.apm ?? [];
      for (const p of pkgs) {
        const pack = PACK_ARG.exec(p);
        if (!pack) {
          const ref = await resolvePackageArg(p, ctx);
          add.push(opts.connections === false ? { ...ref, connections: false } : ref);
          continue;
        }
        const { packages, offered = [] } = await findPack(pack[1]!, pack[2], ctx);
        const chosen = only ? [...packages, ...offered].filter((e) => only.has(e.name)) : packages;
        chosen.forEach((e) => only?.delete(e.name));
        if (chosen.length === 0 && !only)
          throw new AhubError(
            'USAGE',
            t(
              'the pack "{0}" takes nothing by itself: choose among its packages with --only. They are: {1}',
              [pack[1]!, offered.map((e) => e.name).join(', ')],
            ),
          );
        for (const e of chosen) {
          const ref = parseDepString(e.source);
          // A package that is there with its online services keeps them.
          const own = known.find((d) => depIdentity(d) === depIdentity(ref));
          const without =
            opts.connections === false ||
            (e.choice?.connections === false && (!own || own.connections === false));
          add.push(without ? { ...ref, connections: false } : ref);
        }
      }
      if (only?.size) throw new AhubError('NOT_FOUND', t('not in the pack: {0}', [[...only].join(', ')]));
      return { add, initName: ctx.scope === 'user' ? 'global' : path.basename(ctx.root) };
    }),
  );

  changing(
    program.command('install').description(t('install what the manifest describes, replaying the lockfile')),
  )
    .option('--frozen', t('fail if the lockfile does not cover the manifest exactly (for CI)'))
    .action((opts: ChangeOpts) =>
      change('install', withTool(opts), async () => (opts.frozen ? { frozen: true } : {})),
    );

  changing(
    program
      .command('update')
      .description(t('update every package, or the ones named'))
      .argument('[package...]', t('packages to update')),
  ).action((pkgs: string[], opts: ChangeOpts) =>
    change('update', withTool(opts), async (ctx) => ({
      update: pkgs.length > 0 ? await directDependencies(pkgs, ctx) : 'all',
    })),
  );

  changing(
    program
      .command('remove')
      .alias('rm')
      .description(t('remove packages and all their files'))
      .argument('<package...>', t('packages to remove')),
  ).action((pkgs: string[], opts: ChangeOpts) =>
    change('remove', withTool(opts), async (ctx) => ({ remove: await directDependencies(pkgs, ctx) })),
  );

  const oneTool = (value: string | undefined, option: string): Target => {
    const tools = parseTools(value) ?? [];
    if (tools.length !== 1) throw new AhubError('USAGE', t('{0}: name exactly one tool', [option]));
    return tools[0]!;
  };
  changing(
    program
      .command('copy')
      .description(
        t('copy skills from one tool to another: the ones ahub installed, and the ones you wrote yourself'),
      )
      .argument('[skill...]', t('names of the skills (default: every skill of the first tool)')),
  )
    .requiredOption('--from <tool>', t('tool that has the skills'))
    .requiredOption('--to <list>', t('tools to copy them to, comma-separated'))
    .action((skills: string[], opts: ChangeOpts & { from: string; to: string }) =>
      change('copy', { ...opts, tool: undefined } as ChangeOpts, async (ctx) => {
        const { request, notices } = await planCopy(ctx, {
          from: oneTool(opts.from, '--from'),
          to: parseTools(opts.to) ?? [],
          ...(skills.length > 0 ? { skills } : {}),
        });
        return { ...request, notices };
      }),
    );

  scoped(
    program
      .command('skills')
      .description(t('list the skills each tool has, the ones you wrote yourself included')),
  )
    .option('--tool <tool>', t('keep only the skills of this tool'))
    .action((opts: CommonOpts) =>
      exec<SkillsData>('skills', opts, async () => {
        const ctx = contextFor(opts);
        const only = opts.tool ? oneTool(opts.tool, '--tool') : undefined;
        const skills = (await listSkills(ctx)).filter((s) => !only || s.targets.includes(only));
        const data: SkillsData = {
          scope: ctx.scope,
          detected: detectTargets(ctx.root, ctx.scope),
          skills: skills.map((s) => ({
            name: s.name,
            ...(s.description ? { description: s.description } : {}),
            tools: s.targets as Tool[],
            copies: s.copies.map(({ targets, ...c }) => ({ ...c, tools: targets as Tool[] })),
          })),
        };
        return { data, human: render.skills(data) };
      }),
    );

  scoped(program.command('list').alias('ls').description(t('list installed packages'))).action(
    (opts: CommonOpts) =>
      exec<ListData>('list', opts, async () => {
        const ctx = contextFor(opts);
        const data: ListData = { scope: ctx.scope, packages: listInstalled(await loadLock(ctx)) };
        return { data, human: render.list(data) };
      }),
  );

  scoped(program.command('outdated').description(t('list available updates'))).action((opts: CommonOpts) =>
    exec<OutdatedData>('outdated', opts, async () => {
      const data: OutdatedData = { packages: await listOutdated(contextFor(opts)) };
      return { data, human: render.outdated(data) };
    }),
  );

  common(
    program
      .command('search')
      .description(t('search the configured registries'))
      .argument('[terms...]', t('words to search for')),
  )
    .option('--registry <name>', t('limit the search to one registry'))
    .option('--tool <outil>', t('keep only the packages compatible with this tool'))
    .action((terms: string[], opts: CommonOpts & { registry?: string }) =>
      exec<SearchData>('search', opts, async () => {
        const ctx = contextFor(opts);
        const registries = await registriesInUse();
        const query = terms.join(' ');
        const tool = parseTools(opts.tool)?.[0];
        const found = await searchRegistries(registries, query, registryContext(ctx), {
          ...(opts.registry ? { registry: opts.registry } : {}),
          ...(tool ? { tool } : {}),
        });
        const data: SearchData = { query, results: found.entries, failures: found.failures };
        const warnings: Warning[] = found.failures.map((f) => ({
          code: 'REGISTRY_FAILED',
          message: `${f.registry} : ${f.message}`,
        }));
        if (registries.length === 0)
          warnings.push({
            code: 'NO_REGISTRY',
            message: t('every registry is turned off: "ahub registry add <url>"'),
          });
        return { data, warnings, human: render.search(data, process.stdout.columns || 100) };
      }),
    );

  common(
    program
      .command('packs')
      .description(t('list the packs, ready-made sets of packages for a job, or show one'))
      .argument('[name]', t('pack to show, for example marketing')),
  )
    .option('--registry <name>', t('limit the search to one registry'))
    .action((name: string | undefined, opts: CommonOpts & { registry?: string }) =>
      exec<PacksData>('packs', opts, async () => {
        const ctx = contextFor(opts);
        const { packs, failures } = name
          ? { packs: [await findPack(name.replace(/^pack:/, ''), opts.registry, ctx)], failures: [] }
          : await listPacks(opts.registry, ctx);
        const data: PacksData = { packs, failures };
        const warnings: Warning[] = failures.map((f) => ({
          code: 'REGISTRY_FAILED',
          message: `${f.registry} : ${f.message}`,
        }));
        return { data, warnings, human: render.packs(data, process.stdout.columns || 100) };
      }),
    );

  common(
    program
      .command('info')
      .description(t('show the content of a package without installing it'))
      .argument('<package>', t('owner/repo[@tag|#ref], URL, path or name[@registry]')),
  )
    .option('--files', t('include the text of the files'))
    .action((pkg: string, opts: CommonOpts & { files?: boolean }) =>
      exec<InfoData>('info', opts, async () => {
        const ctx = contextFor(opts);
        const { ref, webUrl, apiUrl, version, title, translated } = await resolveCatalogArg(pkg, ctx);
        const dep = canonicalDepString(ref);
        const includeText = opts.files === true;
        const [served, examples] = await Promise.all([
          apiUrl && version ? readServed(apiUrl, version, dep, includeText) : undefined,
          apiUrl ? readExamples(apiUrl) : [],
        ]);
        const i = served ?? (await inspectPackage(ctx, dep, { includeText }));
        const s = i.summary;
        const data: InfoData = {
          dep: i.dep,
          identity: i.identity,
          name: s.name,
          layout: s.layout,
          contents: {
            skills: s.skills.map((x) => x.name),
            agents: s.agents,
            commands: s.commands,
            instructions: s.instructions,
            hooks: s.hooks.map((h) => h.name),
            mcpServers: s.mcpServers.map((m) => m.name),
            scripts: s.scripts,
          },
          mcpServers: s.mcpServers,
          dependencies: i.dependencies,
          files: i.files,
          scan: { blocked: i.blocked, summary: summarizeFindings(i.findings), findings: i.findings },
        };
        if (title) data.title = title;
        if (s.version) data.version = s.version;
        if (s.description) data.description = s.description;
        if (translated) {
          data.description = translated.description;
          data.descriptionLanguage = translated.language;
        }
        if (s.license) data.license = s.license;
        if (i.commit) data.commit = i.commit;
        if (i.resolvedTag) data.resolvedTag = i.resolvedTag;
        if (i.treeSha256) data.treeSha256 = i.treeSha256;
        if (webUrl) data.webUrl = webUrl;
        if (examples.length > 0) data.examples = examples;
        return { data, warnings: i.diagnostics, human: render.info(data) };
      }),
    );

  common(
    program
      .command('scan')
      .description(t('scan a folder or a package (hidden Unicode, suspicious patterns)'))
      .argument('[target]', t('folder, file or remote package'), '.'),
  )
    .addOption(new Option('--format <format>', t('output format')).choices(['text', 'json', 'sarif']))
    .option('--output <file>', t('write the report to a file'))
    .action((target: string, opts: CommonOpts & { format?: string; output?: string }) =>
      exec<ScanCommandData>(
        'scan',
        { ...opts, json: opts.json === true || opts.format === 'json' },
        async () => {
          const ctx = contextFor(opts);
          const local = path.resolve(ctx.scope === 'user' ? io.cwd : ctx.root, target);
          let inputs: Array<{ path: string; bytes: Buffer }>;
          if (existsSync(local)) {
            const st = await lstat(local);
            inputs = st.isDirectory()
              ? await collectFiles(local)
              : [{ path: path.basename(local), bytes: await readFile(local) }];
          } else {
            const ref = await resolvePackageArg(target, ctx);
            const i = await inspectPackage(ctx, canonicalDepString(ref), { includeText: true });
            inputs = i.files
              .filter((f) => f.text !== undefined)
              .map((f) => ({ path: f.path, bytes: Buffer.from(f.text!, 'utf8') }));
          }
          const findings = scanFiles(inputs);
          const data: ScanCommandData = {
            target,
            filesScanned: inputs.length,
            blocked: hasBlocking(findings),
            summary: summarizeFindings(findings),
            findings,
          };
          const exit = data.blocked ? EXIT.SCAN_BLOCKED : EXIT.OK;
          if (opts.format === 'sarif') {
            const sarif = JSON.stringify(toSarif(findings, CLI_VERSION), null, 2);
            if (opts.output) {
              await writeFile(path.resolve(io.cwd, opts.output), sarif + '\n');
              return { data, human: t('SARIF report written: {0}', [opts.output]), exit };
            }
            return { data, raw: sarif, exit };
          }
          return { data, human: render.scan(data), exit };
        },
      ),
    );

  const registry = program
    .command('registry')
    .description(t('manage the registries (catalogs) used by search and add'));

  common(
    registry
      .command('add')
      .description(t('add a registry'))
      .argument(
        '<url>',
        t('URL of an Agenteca server, git repository publishing a marketplace.json, or local folder'),
      ),
  )
    .option('--name <name>', t('registry name'))
    .addOption(
      new Option('--kind <type>', t('registry type (inferred from the URL by default)')).choices([
        'server',
        'git',
        'path',
      ]),
    )
    .action((url: string, opts: CommonOpts & { name?: string; kind?: RegistryConfig['kind'] }) =>
      exec<RegistryData>('registry add', opts, async () => {
        const ctx = contextFor(opts);
        const config = await loadConfig(io.env);
        // The official catalog, turned off earlier: turned back on rather than added a second time.
        if (
          isDefaultRegistryUrl(url, io.env) &&
          !opts.name &&
          config.disabledDefaults?.includes(DEFAULT_REGISTRY_NAME)
        ) {
          config.disabledDefaults = config.disabledDefaults.filter((n) => n !== DEFAULT_REGISTRY_NAME);
          await saveConfig(config, io.env);
          const reg = effectiveRegistries(config, io.env).find((r) => r.builtIn)!;
          return { data: reg, human: t('The official catalog "{0}" is on again.', [reg.name]) };
        }
        const kind = opts.kind ?? inferRegistryKind(url);
        const reg: RegistryConfig = {
          name: opts.name ?? registryNameFromUrl(url),
          url: kind === 'path' ? path.resolve(io.cwd, url.replace(/^~\//, `${ctx.home}/`)) : url,
          kind,
        };
        if (effectiveRegistries(config, io.env).some((r) => r.name === reg.name))
          throw new AhubError(
            'USAGE',
            t('a registry "{0}" already exists (choose another --name)', [reg.name]),
          );
        // Checked before being recorded: an unreadable registry is not added.
        const { catalog } = await loadCatalog(reg, registryContext(ctx));
        config.registries.push(reg);
        await saveConfig(config, io.env);
        return {
          data: reg,
          human:
            t('Registry "{0}" added ({1} package(s)).', [reg.name, catalog.entries.length]) +
            // A server does not say that it has private catalogs: it shows an empty one.
            (reg.kind === 'server' && !(await tokenFor(io.env, reg.url))
              ? `\n${t('To also see its private catalogs, sign in: ahub login --registry {0}', [reg.name])}`
              : ''),
        };
      }),
    );

  common(registry.command('list').alias('ls').description(t('list the configured registries'))).action(
    (opts: CommonOpts) =>
      exec<RegistryListData>('registry list', opts, async () => {
        const data: RegistryListData = { registries: await registriesInUse() };
        return { data, human: render.registries(data) };
      }),
  );

  common(
    registry.command('remove').alias('rm').description(t('remove a registry')).argument('<name>'),
  ).action((name: string, opts: CommonOpts) =>
    exec<RegistryData>('registry remove', opts, async () => {
      const config = await loadConfig(io.env);
      const reg = effectiveRegistries(config, io.env).find((r) => r.name === name);
      if (!reg) throw new AhubError('NOT_FOUND', t('unknown registry "{0}"', [name]));
      if (reg.builtIn) {
        config.disabledDefaults = [...(config.disabledDefaults ?? []), name];
        await saveConfig(config, io.env);
        return {
          data: reg,
          human: t('The official catalog "{0}" is off. To turn it back on: ahub registry add {1}', [
            name,
            reg.url,
          ]),
        };
      }
      config.registries = config.registries.filter((r) => r.name !== name);
      await saveConfig(config, io.env);
      return { data: reg, human: t('Registry "{0}" removed.', [name]) };
    }),
  );

  common(
    registry
      .command('export')
      .description(t('export a catalog in the native marketplace format of a tool'))
      .argument('<source>', t('name of a configured registry, local folder or git repository')),
  )
    .addOption(
      new Option('--format <outil>', t('target format'))
        .choices(['claude', 'codex', 'copilot', 'cursor'])
        .makeOptionMandatory(),
    )
    .option('--out <folder>', t('write the file in this folder, where the tool expects it'))
    .option('--all', t('also include the packages that are not native plugins'))
    .action((source: string, opts: CommonOpts & { format: MarketplaceFormat; out?: string; all?: boolean }) =>
      exec<RegistryExportData>('registry export', opts, async () => {
        const ctx = contextFor(opts);
        const reg: RegistryConfig = (await registriesInUse()).find((r) => r.name === source) ?? {
          name: registryNameFromUrl(source),
          url: inferRegistryKind(source) === 'path' ? path.resolve(io.cwd, source) : source,
          kind: inferRegistryKind(source),
        };
        const { catalog, diagnostics } = await loadCatalog(reg, registryContext(ctx));
        // The other tools need the address of the repository alone, and the folder apart.
        for (const e of catalog.entries) {
          const ref = parseDepString(e.source);
          if (!ref.unsure) continue;
          await settleRepository(ref, ctx.git);
          e.source = canonicalDepString(ref);
        }
        const out = exportMarketplace(catalog, opts.format, { includeAll: opts.all === true });
        const data: RegistryExportData = {
          format: opts.format,
          path: out.path,
          written: false,
          entries: (out.json.plugins as unknown[]).length,
          marketplace: out.json,
        };
        if (opts.out) {
          const file = path.join(path.resolve(io.cwd, opts.out), ...out.path.split('/'));
          await mkdir(path.dirname(file), { recursive: true });
          await writeFile(file, JSON.stringify(out.json, null, 2) + '\n');
          data.written = true;
        }
        return {
          data,
          warnings: [...diagnostics, ...out.diagnostics],
          human: opts.out
            ? t('Written: {0} ({1} entries)', [path.join(opts.out, out.path), data.entries])
            : JSON.stringify(out.json, null, 2),
        };
      }),
    );

  // --- Account and publication ------------------------------------------------------

  /** An Agenteca server among the registries in use: the one named, or the official catalog. */
  const serverRegistry = async (name: string | undefined): Promise<{ name: string; url: string }> => {
    const servers = (await registriesInUse()).filter((r) => r.kind === 'server');
    const found = name
      ? servers.find((r) => r.name === name)
      : (servers.find((r) => r.name === DEFAULT_REGISTRY_NAME) ?? servers[0]);
    if (!found)
      throw new CliError(
        'USAGE',
        name
          ? t('no Agenteca server among the registries named "{0}"', [name])
          : t('no Agenteca server among the registries: "ahub registry add <url>"'),
      );
    return { name: found.name, url: found.url.replace(/\/+$/, '') };
  };
  const signedInTo = async (reg: { url: string }) => {
    const cred = await credentialFor(io.env, reg.url);
    if (!cred) throw new CliError('AUTH_REQUIRED', t('not signed in to {0}: run "ahub login"', [reg.url]));
    return cred;
  };
  /** `@login` of GitHub, or the email address of an account that has none. */
  const account = (login: string): string => (login.includes('@') ? login : `@${login}`);
  const registryOption = (cmd: Command): Command =>
    cmd.option('--registry <name>', t('Agenteca server to use (default: the official catalog)'));
  const list = (value: string | undefined): string[] =>
    (value ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);

  registryOption(
    common(
      program
        .command('login')
        .description(t('sign in to an Agenteca server, to publish packages or to read its private catalogs'))
        .option('--with-token', t('read an API token of the server on the standard input, without GitHub')),
    ),
  ).action((opts: CommonOpts & { registry?: string; withToken?: boolean }) =>
    exec<AccountData>('login', opts, async () => {
      if (opts.withToken) {
        const reg = await serverRegistry(opts.registry);
        const given = await io.secret?.(t('API token of {0}: ', [reg.url]));
        const cred = await tokenLogin(reg.url, given ?? '', fetchWithDeadline(15_000));
        await storeCredential(io.env, reg.url, cred);
        return {
          data: { registry: reg.name, url: reg.url, login: cred.login, signedIn: true },
          human: t('Signed in to {0} as {1}.', [reg.url, account(cred.login)]),
        };
      }
      // The code to enter on GitHub has to be read before the command ends: not for --json.
      if (opts.json)
        throw new CliError(
          'USAGE',
          t('"ahub login" shows a code to enter on GitHub: run it in a terminal, without --json'),
        );
      const reg = await serverRegistry(opts.registry);
      // The device flow can take minutes: no deadline here.
      const cred = await deviceLogin(reg.url, fetch, ({ userCode, verificationUri }) =>
        io.err(
          `${t('To sign in, open {0} and enter the code {1}', [verificationUri, userCode])}\n${t('Waiting for your agreement on GitHub…')}\n`,
        ),
      );
      await storeCredential(io.env, reg.url, cred);
      return {
        data: { registry: reg.name, url: reg.url, login: cred.login, signedIn: true },
        human: t('Signed in to {0} as {1}.', [reg.url, account(cred.login)]),
      };
    }),
  );

  registryOption(
    common(program.command('whoami').description(t('show the account ahub is signed in with'))),
  ).action((opts: CommonOpts & { registry?: string }) =>
    exec<AccountData>('whoami', opts, async () => {
      const reg = await serverRegistry(opts.registry);
      const login = await whoami(reg.url, await signedInTo(reg), fetchWithDeadline(15_000));
      return {
        data: { registry: reg.name, url: reg.url, login, signedIn: true },
        human: t('Signed in to {0} as {1}.', [reg.url, account(login)]),
      };
    }),
  );

  registryOption(
    common(program.command('logout').description(t('sign out of an Agenteca server and forget its token'))),
  ).action((opts: CommonOpts & { registry?: string }) =>
    exec<AccountData>('logout', opts, async () => {
      const reg = await serverRegistry(opts.registry);
      const cred = await credentialFor(io.env, reg.url);
      // An API token that the user created may be in use elsewhere: only the copy of ahub goes.
      if (cred?.githubToken) await revoke(reg.url, cred, fetchWithDeadline(15_000));
      await forgetCredential(io.env, reg.url);
      return {
        data: { registry: reg.name, url: reg.url, login: null, signedIn: false },
        human: cred
          ? !cred.githubToken
            ? t(
                'Signed out of {0}. Your API token still works: delete it on that server if you no longer use it.',
                [reg.url],
              )
            : t('Signed out of {0}. To also withdraw the access of Agenteca to your GitHub account: {1}', [
                reg.url,
                'https://github.com/settings/applications',
              ])
          : t('Not signed in to {0}.', [reg.url]),
      };
    }),
  );

  registryOption(
    common(
      program
        .command('publish')
        .description(t('add a repository you maintain to an Agenteca catalog, or read it again'))
        .argument('[source]', t('owner/repo or URL (default: the GitHub origin of the current folder)')),
    ),
  )
    .option('--name <name>', t('name in the catalog (default: the name the package declares)'))
    .option(
      '--tool <list>',
      t('tools it works with, for a package that does not declare them (comma-separated)'),
    )
    .option('--tag <list>', t('uses in the catalog (comma-separated)'))
    .option('--dry-run', t('show what would be published, without publishing'))
    .option('-y, --yes', t('publish without asking'))
    .action(
      (
        source: string | undefined,
        opts: CommonOpts & {
          registry?: string;
          name?: string;
          tag?: string;
          dryRun?: boolean;
          yes?: boolean;
        },
      ) =>
        exec<PublishData>('publish', opts, async () => {
          const reg = await serverRegistry(opts.registry);
          const cred = await signedInTo(reg);
          const cwd = opts.cwd ? path.resolve(io.cwd, opts.cwd) : io.cwd;
          const src = source ?? (await originSource(cwd));
          if (!src)
            throw new CliError(
              'USAGE',
              t('no repository given, and no GitHub "origin" in {0}: ahub publish <owner/repo>', [cwd]),
            );
          const req = {
            source: src,
            ...(opts.name ? { name: opts.name } : {}),
            tools: list(opts.tool),
            tags: list(opts.tag),
          };
          // Reading a repository and scanning every version can take a while.
          const preview = await publishRequest(
            reg.url,
            reg.name,
            cred,
            req,
            true,
            fetchWithDeadline(300_000),
          );
          if (opts.dryRun) return { data: preview, human: render.publish(preview) };
          if (!preview.nameAvailable && !preview.update)
            throw new CliError(
              'PUBLISH_REFUSED',
              t('the name "{0}" is taken in this catalog: choose another with --name', [preview.name]),
              preview,
            );
          if (!opts.yes) {
            if (!interactive(opts))
              throw new CliError(
                'CONFIRMATION_REQUIRED',
                t('add --yes to publish, or --dry-run to only see what would be published'),
                preview,
              );
            io.out(render.publish(preview) + '\n\n');
            if (!(await yes(t('Publish {0} on {1}?', [preview.name, reg.name]))))
              return { data: preview, human: t('Nothing published.') };
          }
          const done = await publishRequest(reg.url, reg.name, cred, req, false, fetchWithDeadline(300_000));
          done.update = preview.update;
          return { data: done, human: render.publish(done) };
        }),
    );

  const config = program
    .command('config')
    .description(t('show or change the settings of ahub'))
    .helpOption('-h, --help', t('show help'));
  /** Current settings, as the user chose them and as they apply. */
  const settings = async (): Promise<ConfigData> => {
    const cfg = await loadConfig(io.env);
    const off = installCountOff(cfg, io.env);
    return {
      settings: [
        {
          key: 'install-count',
          value: cfg.installCount === false ? 'off' : 'on',
          effective: off ? 'off' : 'on',
          ...(off ? { reason: off } : {}),
        },
      ],
    };
  };
  const KEYS = ['install-count'];
  common(
    config
      .command('get')
      .description(t('show the settings, or one of them'))
      .argument('[key]', t('setting: {0}', [KEYS.join(', ')])),
  ).action((key: string | undefined, opts: CommonOpts) =>
    exec<ConfigData>('config get', opts, async () => {
      if (key !== undefined && !KEYS.includes(key))
        throw new AhubError('USAGE', t('unknown setting "{0}". Settings: {1}', [key, KEYS.join(', ')]));
      const data = await settings();
      if (key) data.settings = data.settings.filter((s) => s.key === key);
      return { data, human: render.config(data) };
    }),
  );
  common(
    config
      .command('set')
      .description(t('change a setting'))
      .argument('<key>', t('setting: {0}', [KEYS.join(', ')]))
      .argument('<value>', 'on, off'),
  ).action((key: string, value: string, opts: CommonOpts) =>
    exec<ConfigData>('config set', opts, async () => {
      if (!KEYS.includes(key))
        throw new AhubError('USAGE', t('unknown setting "{0}". Settings: {1}', [key, KEYS.join(', ')]));
      if (!/^(on|off)$/.test(value))
        throw new AhubError('USAGE', t('invalid value "{0}" for {1}: on or off', [value, key]));
      const cfg = await loadConfig(io.env);
      if (value === 'off') cfg.installCount = false;
      else delete cfg.installCount;
      // Choosing either way is an informed choice: the first-install notice is no longer needed.
      cfg.installCountNotice = true;
      await saveConfig(cfg, io.env);
      const data = await settings();
      return { data, human: render.config(data) };
    }),
  );

  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (e) {
    if (e instanceof CommanderError) {
      if (
        e.code === 'commander.helpDisplayed' ||
        e.code === 'commander.version' ||
        e.code === 'commander.help'
      )
        return EXIT.OK;
      const message = e.message.replace(/^error: /, '');
      if (wantsJson) {
        const envelope: Envelope = {
          schemaVersion: SCHEMA_VERSION,
          command: argv.find((a) => !a.startsWith('-')) ?? '',
          ok: false,
          data: null,
          warnings: [],
          error: { code: 'USAGE', message },
        };
        io.out(JSON.stringify(envelope, null, 2) + '\n');
      } else {
        io.err(usageOutput || `${message}\n`);
      }
      return EXIT.USAGE;
    }
    throw e;
  }
  return exitCode;
}
