import { execFile } from 'node:child_process';
import type {
  AccountData,
  ConfigData,
  ChangeData,
  Envelope,
  InfoData,
  ListData,
  AuditData,
  OutdatedData,
  PacksData,
  PublishData,
  RegistryListData,
  ScanCommandData,
  SearchData,
  SkillsData,
  SpacesData,
  Tool,
  VersionData,
} from './types.js';
import { SCHEMA_VERSION } from './types.js';

export * from './types.js';

export interface AhubClientOptions {
  /** Path or name of the binary (default: `ahub`, looked up in the PATH). */
  bin?: string;
  /** Prefix arguments, for example `['/path/to/bin.js']` when `bin` is `node`. */
  binArgs?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface ChangeOptions {
  tools?: Tool[];
  global?: boolean;
  allowUnsafe?: boolean;
  /** Conflicting paths that the user agrees to overwrite. */
  overwrite?: string[];
  /** With `pack:<name>`: these packages of the pack, by name, rather than those it takes by itself. */
  only?: string[];
  /** `false`: without the online services the packages would connect (`add` only). */
  connections?: false;
}

/** Transport error: the binary cannot be found or its output is not a valid envelope. */
export class AhubClientError extends Error {
  constructor(
    message: string,
    readonly stdout?: string,
    readonly stderr?: string,
  ) {
    super(message);
    this.name = 'AhubClientError';
  }
}

/**
 * Minimal client of `ahub --json`, with no dependency but Node.
 * The extensions (MCP, VS Code…) all go through it: the logic stays in the CLI.
 *
 * An `ok: false` envelope is not an exception: it is returned as
 * is, so that the caller reads `error.code` (for example `CONFIRMATION_REQUIRED`).
 */
export class AhubClient {
  constructor(private readonly options: AhubClientOptions = {}) {}

  /** Runs `ahub <args> --json` and returns the envelope. */
  run<T>(
    args: string[],
    opts: { cwd?: string; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<Envelope<T>> {
    const bin = this.options.bin ?? 'ahub';
    const fullArgs = [...(this.options.binArgs ?? []), ...args, '--json'];
    return new Promise((resolve, reject) => {
      execFile(
        bin,
        fullArgs,
        {
          cwd: opts.cwd ?? this.options.cwd,
          env: this.options.env ?? process.env,
          timeout: opts.timeoutMs ?? this.options.timeoutMs ?? 120_000,
          ...(opts.signal ? { signal: opts.signal } : {}),
          maxBuffer: 64 * 1024 * 1024,
          encoding: 'utf8',
        },
        (err, stdout, stderr) => {
          if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
            return reject(
              new AhubClientError(`"${bin}" binary not found. Install the CLI: npm install -g @agenteca/cli`),
            );
          }
          let envelope: Envelope<T>;
          try {
            envelope = JSON.parse(stdout) as Envelope<T>;
          } catch {
            return reject(
              new AhubClientError(`unreadable ahub output${err ? ` (${err.message})` : ''}`, stdout, stderr),
            );
          }
          if (typeof envelope !== 'object' || envelope === null || typeof envelope.ok !== 'boolean') {
            return reject(new AhubClientError('unexpected ahub output: no envelope', stdout, stderr));
          }
          if (String(envelope.schemaVersion).split('.')[0] !== SCHEMA_VERSION.split('.')[0]) {
            return reject(
              new AhubClientError(
                `incompatible contract version: ahub speaks ${envelope.schemaVersion}, this client ${SCHEMA_VERSION}`,
              ),
            );
          }
          resolve(envelope);
        },
      );
    });
  }

  private changeArgs(o: ChangeOptions = {}): string[] {
    const a: string[] = [];
    if (o.tools && o.tools.length > 0) a.push('--tool', o.tools.join(','));
    if (o.global) a.push('--global');
    if (o.allowUnsafe) a.push('--allow-unsafe');
    for (const p of o.overwrite ?? []) a.push('--overwrite', p);
    if (o.only && o.only.length > 0) a.push('--only', o.only.join(','));
    if (o.connections === false) a.push('--no-connections');
    return a;
  }

  version(): Promise<Envelope<VersionData>> {
    return this.run(['version']);
  }

  search(query: string, o: { registry?: string; tool?: Tool } = {}): Promise<Envelope<SearchData>> {
    const a = ['search', query];
    if (o.registry) a.push('--registry', o.registry);
    if (o.tool) a.push('--tool', o.tool);
    return this.run(a);
  }

  /** The packs of the catalogs, or one of them with its packages. `plan('add', ['pack:<name>'])` installs one. */
  packs(name?: string, o: { registry?: string } = {}): Promise<Envelope<PacksData>> {
    const a = ['packs', ...(name ? [name] : [])];
    if (o.registry) a.push('--registry', o.registry);
    return this.run(a);
  }

  info(pkg: string, o: { files?: boolean } = {}): Promise<Envelope<InfoData>> {
    return this.run(o.files ? ['info', pkg, '--files'] : ['info', pkg]);
  }

  list(o: { global?: boolean } = {}): Promise<Envelope<ListData>> {
    return this.run(o.global ? ['list', '--global'] : ['list']);
  }

  /** The skills in the folders of each tool: installed by ahub, or written by the user. */
  skills(o: { global?: boolean } = {}): Promise<Envelope<SkillsData>> {
    return this.run(o.global ? ['skills', '--global'] : ['skills']);
  }

  private copyArgs(c: { from: Tool; to: Tool[]; skills?: string[] }): string[] {
    return ['copy', ...(c.skills ?? []), '--from', c.from, '--to', c.to.join(',')];
  }

  /** Plan of a copy of skills from one tool to others; every skill of `from` when none is named. */
  planCopy(
    c: { from: Tool; to: Tool[]; skills?: string[] },
    o: Omit<ChangeOptions, 'tools'> = {},
  ): Promise<Envelope<ChangeData>> {
    return this.run([...this.copyArgs(c), '--dry-run', ...this.changeArgs(o)]);
  }

  /** Applies the plan of a copy already shown to the user. */
  applyCopy(
    c: { from: Tool; to: Tool[]; skills?: string[] },
    planHash: string,
    o: Omit<ChangeOptions, 'tools'> = {},
  ): Promise<Envelope<ChangeData>> {
    return this.run([...this.copyArgs(c), '--yes', '--expect-plan', planHash, ...this.changeArgs(o)]);
  }

  outdated(o: { global?: boolean } = {}): Promise<Envelope<OutdatedData>> {
    return this.run(o.global ? ['outdated', '--global'] : ['outdated']);
  }

  /** Looks again at what is installed: known traps, files changed or missing, packages withdrawn. */
  audit(o: { global?: boolean } = {}): Promise<Envelope<AuditData>> {
    return this.run(o.global ? ['audit', '--global'] : ['audit']);
  }

  registries(): Promise<Envelope<RegistryListData>> {
    return this.run(['registry', 'list']);
  }

  scan(target: string): Promise<Envelope<ScanCommandData>> {
    return this.run(['scan', target]);
  }

  /** Settings of ahub, or one of them. */
  config(key?: 'install-count'): Promise<Envelope<ConfigData>> {
    return this.run(key ? ['config', 'get', key] : ['config', 'get']);
  }

  /** Changes a setting, for example `setConfig('install-count', 'off')`. */
  setConfig(key: 'install-count', value: 'on' | 'off'): Promise<Envelope<ConfigData>> {
    return this.run(['config', 'set', key, value]);
  }

  /** Computes the plan without writing anything. The returned `planHash` is then used by `apply`. */
  plan(
    kind: 'add' | 'install' | 'update' | 'remove',
    packages: string[] = [],
    o: ChangeOptions = {},
  ): Promise<Envelope<ChangeData>> {
    return this.run([kind, ...packages, '--dry-run', ...this.changeArgs(o)]);
  }

  /** Applies a plan already shown to the user; refused (`PLAN_CHANGED`) if the content changed in between. */
  apply(
    kind: 'add' | 'install' | 'update' | 'remove',
    packages: string[],
    planHash: string,
    o: ChangeOptions = {},
  ): Promise<Envelope<ChangeData>> {
    return this.run([kind, ...packages, '--yes', '--expect-plan', planHash, ...this.changeArgs(o)]);
  }

  /** What a person typed is an address, even when it looks like an option. */
  private static where({ registry, server }: { registry?: string; server?: string }): string[] {
    if (server !== undefined) return [server.startsWith('-') ? `https://${server}` : server];
    return registry ? ['--registry', registry] : [];
  }

  /** The account `ahub login` signed in with, on an Agenteca server (`AUTH_REQUIRED` if none). */
  whoami(o: { registry?: string } = {}): Promise<Envelope<AccountData>> {
    return this.run(o.registry ? ['whoami', '--registry', o.registry] : ['whoami']);
  }

  /**
   * Asks for a code that the user enters on GitHub, or on the site of their company (`data.code`), to
   * sign in to an Agenteca server. `finishLogin` then waits for their agreement. `server`: the address
   * of a server that is not among the registries yet, as the user wrote it; it is added once they are
   * signed in, and `data.url` is what `finishLogin` takes. `work`: with the Google or Microsoft account
   * of their company, where the server offers it (`data.code.workToo`).
   */
  beginLogin(o: { registry?: string; server?: string; work?: boolean } = {}): Promise<Envelope<AccountData>> {
    return this.run(['login', '--begin', ...(o.work ? ['--work'] : []), ...AhubClient.where(o)]);
  }

  /** Waits for the user to enter the code, at most as long as the code works; `signal` gives it up. */
  finishLogin(
    o: { registry?: string; server?: string; signal?: AbortSignal } = {},
  ): Promise<Envelope<AccountData>> {
    return this.run(['login', '--finish', ...AhubClient.where(o)], {
      timeoutMs: 16 * 60_000,
      ...(o.signal ? { signal: o.signal } : {}),
    });
  }

  /** Signs out: ahub forgets the account, its private spaces, and what it kept of their extensions. */
  logout(o: { registry?: string } = {}): Promise<Envelope<AccountData>> {
    return this.run(o.registry ? ['logout', '--registry', o.registry] : ['logout']);
  }

  /**
   * The private spaces of the user, and the servers they are signed in to. With `known`, only the servers
   * where they already had one are asked: what an app does by itself, so that no other learns who it is for.
   */
  spaces(o: { known?: boolean } = {}): Promise<Envelope<SpacesData>> {
    return this.run(o.known ? ['spaces', '--known'] : ['spaces']);
  }

  /**
   * Adds a repository the user maintains to an Agenteca catalog: with `dryRun`, only what would be
   * published; otherwise publishes it (`--yes`: the caller has shown the preview and has the user's
   * agreement). With no source, the GitHub origin of the working folder.
   */
  publish(
    source: string | undefined,
    o: { registry?: string; name?: string; tools?: Tool[]; tags?: string[]; dryRun?: boolean } = {},
  ): Promise<Envelope<PublishData>> {
    const a = ['publish'];
    if (source) a.push(source);
    if (o.registry) a.push('--registry', o.registry);
    if (o.name) a.push('--name', o.name);
    if (o.tools?.length) a.push('--tool', o.tools.join(','));
    if (o.tags?.length) a.push('--tag', o.tags.join(','));
    a.push(o.dryRun ? '--dry-run' : '--yes');
    return this.run(a);
  }
}
