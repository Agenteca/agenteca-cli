/**
 * Types of the `ahub --json` contract (schema: schemas/cli-output.v1.schema.json).
 * This file depends on no other module: it is shared by the CLI and
 * by the client used in the extensions.
 */

export const SCHEMA_VERSION = '1.16';

export type ErrorCode =
  | 'USAGE'
  | 'MANIFEST_INVALID'
  | 'LOCK_INVALID'
  | 'LOCK_MISMATCH'
  | 'NOT_FOUND'
  | 'RESOLUTION_FAILED'
  | 'GIT_FAILED'
  /** Git is not installed on this computer (contract 1.11). */
  | 'GIT_MISSING'
  | 'PACKAGE_INVALID'
  | 'SCAN_BLOCKED'
  | 'FILE_MODIFIED'
  | 'CONFLICT'
  | 'CONFIRMATION_REQUIRED'
  | 'PLAN_CHANGED'
  | 'NO_TARGET'
  | 'UNSUPPORTED'
  | 'REGISTRY_FAILED'
  | 'AUTH_REQUIRED'
  /** A private space of the person does not let them install this package (contract 1.8). */
  | 'NOT_ACCEPTED'
  | 'PUBLISH_REFUSED'
  | 'INTERNAL';

/** Exit codes of the process. */
export const EXIT = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  SCAN_BLOCKED: 3,
  CONFIRMATION_REQUIRED: 4,
  FILE_MODIFIED: 5,
} as const;

export interface Warning {
  code: string;
  message: string;
  path?: string;
}

export interface ErrorInfo {
  code: ErrorCode;
  message: string;
  details?: unknown;
}

/** Enveloppe unique de toute sortie `--json`. */
export interface Envelope<T = unknown> {
  schemaVersion: string;
  command: string;
  ok: boolean;
  data: T | null;
  warnings: Warning[];
  error: ErrorInfo | null;
}

export type Tool =
  | 'claude'
  | 'codex'
  | 'copilot'
  | 'cursor'
  | 'opencode'
  | 'antigravity'
  | 'codebuddy'
  | 'deepseek'
  | 'gemini'
  | 'junie'
  | 'kimi'
  | 'mistral'
  | 'qoder'
  | 'qwen'
  | 'trae'
  | 'zcode'
  /** Any other assistant that reads `.agents/skills` (contract 1.14). */
  | 'agent-skills';
export type Severity = 'critical' | 'warning' | 'info';

export interface FindingData {
  ruleId: string;
  severity: Severity;
  path: string;
  line: number;
  column: number;
  message: string;
}

export interface ScanData {
  blocked: boolean;
  summary: { critical: number; warning: number; info: number };
  findings: FindingData[];
}

export interface PackageContents {
  skills: string[];
  agents: string[];
  commands: string[];
  instructions: string[];
  /** Those that are installed, at least in part. */
  hooks: string[];
  /** Hooks that are never installed: they start a script of the package by themselves (contract 1.12). */
  hooksNotInstalled?: string[];
  /** Workflows, for Claude Code only (contract 1.12). */
  workflows?: string[];
  mcpServers: string[];
  /** Scripts among the files, by path: the assistant may run them during a task (contract 1.3). */
  scripts?: string[];
}

/** Something a new version of a package adds, changes or removes (contract 1.3). */
export interface ContentChangeData {
  kind: 'skill' | 'agent' | 'command' | 'instruction' | 'hook' | 'mcp' | 'script';
  /** Name of the item; for a script, its path in the package. */
  name: string;
  change: 'added' | 'removed' | 'changed';
  /** Hook: the commands it runs. MCP server: its command, or the address it connects to. */
  detail?: string;
  previousDetail?: string;
  /** MCP server reached over the network: `detail` is its address. */
  online?: boolean;
}

/** What an update changes in a package (contract 1.3). */
export interface PackageChangesData {
  /** What runs or connects first, then what the assistant reads. */
  items: ContentChangeData[];
  /** All three are empty when only the rest of its repository changed. */
  files: { added: string[]; changed: string[]; removed: string[] };
  /** Page of the code host showing the difference. */
  compareUrl?: string;
}

/** A private space that limits what the person installs from the public catalog (contract 1.8). */
export interface SpaceLimitData {
  /** Short name of the space. */
  space: string;
  name: string;
  /** `accepted`: only what the space has accepted; `nothing`: only its own extensions. */
  rule: 'accepted' | 'nothing';
}

export interface PlannedPackage {
  identity: string;
  name: string;
  version?: string;
  /** `space`: an extension of a private space (contract 1.8). */
  source: 'git' | 'local' | 'space';
  ref?: string;
  commit?: string;
  resolvedTag?: string;
  direct: boolean;
  change: 'added' | 'updated' | 'unchanged';
  previousCommit?: string;
  targets: Tool[];
  contents: PackageContents;
  /** Online services the package would connect and that are left out, by name (contract 1.7). */
  leftOut?: string[];
  /** For an update, when the version installed can still be read (contract 1.3). */
  changes?: PackageChangesData;
}

export interface PlannedFileData {
  path: string;
  action: 'create' | 'update' | 'unchanged' | 'conflict';
  reason?: 'modified' | 'unmanaged';
  primitive: string;
  targets: Tool[];
}

export interface PlannedRemovalData {
  path: string;
  action: 'remove' | 'conflict' | 'missing';
}

export interface ConfigFileData {
  path: string;
  kind: 'mcp' | 'hooks' | 'instructions';
  action: 'create' | 'update' | 'unchanged' | 'delete';
  changes: string[];
  conflicts: string[];
}

export interface ExecutableData {
  kind: 'hook' | 'mcp';
  target: Tool;
  name: string;
  detail: string;
  command: string;
  /** Identity of the package that brings it (contract 1.2). */
  package?: string;
  /** The same version of the package already deployed it for this tool (contract 1.2). */
  alreadyInstalled?: boolean;
}

export interface ConflictData {
  path: string;
  reason: 'modified' | 'unmanaged' | 'merge';
  message: string;
}

/** Data of `add`, `install`, `update`, `remove` and `copy`: the plan, then its result. */
export interface ChangeData {
  applied: boolean;
  dryRun: boolean;
  /** To pass back with `--expect-plan` to apply exactly what was shown. */
  planHash: string;
  scope: 'project' | 'user';
  /** The tools of the project, after the change. */
  targets: Tool[];
  /**
   * The tools this change is for: what to show the user, and what `--tool` would name to get the
   * same plan (contract 1.6).
   */
  appliesTo?: Tool[];
  packages: PlannedPackage[];
  removedPackages: string[];
  /** Their names, in the same order (contract 1.8). */
  removedNames?: string[];
  files: PlannedFileData[];
  removals: PlannedRemovalData[];
  configFiles: ConfigFileData[];
  executables: ExecutableData[];
  scan: ScanData;
  conflicts: ConflictData[];
  result?: { written: string[]; removed: string[]; skipped: string[] };
  /**
   * After `add`: up to three things to ask the assistant, in the language of ahub, from the catalog
   * of the packages just installed (contract 1.13).
   */
  examples?: string[];
}

export interface InitData {
  manifestPath: string;
  name: string;
  targets: string[];
  created: boolean;
}

export interface InstalledPackageData {
  identity: string;
  name: string;
  version?: string;
  /** `space`: an extension of a private space (contract 1.8). */
  source: 'git' | 'local' | 'space';
  ref?: string;
  commit?: string;
  resolvedTag?: string;
  direct: boolean;
  targets: string[];
  files: string[];
  mergedFiles: string[];
}

export interface ListData {
  scope: 'project' | 'user';
  packages: InstalledPackageData[];
}

/** A skill found in the folders of the tools: installed by ahub, or the user's own (contract 1.3). */
export interface FoundSkillData {
  name: string;
  description?: string;
  /** Tools that have it, from any of its copies. */
  tools: Tool[];
  copies: Array<{
    /** Folder, relative to the project or to the home folder. */
    path: string;
    /** Tools that read this copy. */
    tools: Tool[];
    /** Identity of the package that brought it; absent for a skill of the user's own. */
    package?: string;
  }>;
}

/** `ahub skills` (contract 1.3). */
export interface SkillsData {
  scope: 'project' | 'user';
  /** Tools found in the project, or on the computer. */
  detected: Tool[];
  skills: FoundSkillData[];
}

export interface OutdatedPackageData {
  identity: string;
  name: string;
  current: string;
  wanted: string;
  latest: string;
  kind: 'semver' | 'literal' | 'none';
  outdated: boolean;
  /** It is not updated: a private space of the person does not accept it (contract 1.8). */
  refused?: SpaceLimitData;
}

export interface OutdatedData {
  packages: OutdatedPackageData[];
}

export interface SearchResultData {
  name: string;
  /** What it does in a few words, in the language of ahub when its catalog has it (contract 1.4). */
  title?: string;
  registry: string;
  source: string;
  description?: string;
  version?: string;
  license?: string;
  tags?: string[];
  tools?: string[];
  nativePlugin?: boolean;
  /** Page of the package on the web site of its catalog. */
  webUrl?: string;
  /** Stars of its GitHub repository, given by an Agenteca catalog. */
  stars?: number;
  /** Ratings left on an Agenteca catalog (only when there are some). */
  rating?: { average: number; count: number };
  /** Installs reported to an Agenteca catalog (only when there are some). */
  installs?: number;
  /** Its place in the pack that was asked for, when the catalog says it (contract 1.7). */
  choice?: PackChoiceData;
  /** An extension of a private space of the person: `registry` is then its short name (contract 1.8). */
  space?: { slug: string; name: string };
  /** What `ahub add` takes, when it is not `name@registry` for sure (contract 1.8). */
  reference?: string;
}

/** What a package is for in a pack (contract 1.7). */
export interface PackChoiceData {
  /** `task`: something to have done; `app`: the software to connect to. */
  kind: 'task' | 'app';
  /** The task in a few words, or what the software is for, in the language of ahub when known. */
  label?: string;
  /** Name of the software, for an `app`. */
  brand?: string;
  /** Taken with the pack; the others are only offered. */
  selected: boolean;
  /** `false`: the pack installs it without the online services it would connect by itself. */
  connections: boolean;
}

export interface SearchData {
  query: string;
  results: SearchResultData[];
  failures: Array<{ registry: string; message: string }>;
  /** The private spaces that limit the person: what they do not accept is not listed (contract 1.8). */
  limits?: SpaceLimitData[];
  /** How many packages answer the query and are not listed because of them (contract 1.8). */
  hidden?: number;
}

/** A ready-made set of packages that a catalog offers for a job (contract 1.5). */
export interface PackData {
  /** Its short name: `ahub add pack:<name>` installs it. */
  name: string;
  /** Title and description in the language of ahub, when the catalog has them. */
  title: string;
  description?: string;
  registry: string;
  /** How many packages it installs. */
  count: number;
  /** How many more it offers, to choose with `ahub add pack:<name> --only <names>` (contract 1.7). */
  offeredCount?: number;
  webUrl?: string;
  /** Its packages, when one pack was asked for (`ahub packs <name>`). */
  packages?: SearchResultData[];
  /** The packages it only offers, when one pack was asked for (contract 1.7). */
  offered?: SearchResultData[];
}

export interface PacksData {
  packs: PackData[];
  failures: Array<{ registry: string; message: string }>;
  /** The private spaces that limit the person: only what they accept is counted (contract 1.8). */
  limits?: SpaceLimitData[];
}

export interface InfoData {
  /** Page of the package on the web site of its catalog, when it comes from one. */
  webUrl?: string;
  dep: string;
  identity: string;
  name: string;
  /** What it does in a few words, in the language of ahub when its catalog has it (contract 1.4). */
  title?: string;
  version?: string;
  description?: string;
  /** Language of `description` when it is the catalog's translation into the language of ahub. */
  descriptionLanguage?: string;
  license?: string;
  layout: string;
  commit?: string;
  resolvedTag?: string;
  treeSha256?: string;
  contents: PackageContents;
  mcpServers: Array<{ name: string; transport?: string; command?: string; args?: string[]; url?: string }>;
  dependencies: string[];
  files: Array<{ path: string; size: number; text?: string }>;
  scan: ScanData;
  /** Examples of requests the package answers, in the language of ahub, from its catalog (contract 1.3). */
  examples?: string[];
  /** The private space it comes from (contract 1.8). */
  space?: { slug: string; name: string };
  /** `add` would refuse it: a private space of the person does not accept it (contract 1.8). */
  refused?: SpaceLimitData;
  /** Applications where a person adds its skills by hand, as files that its catalog makes (contract 1.16). */
  chatApps?: ChatAppData[];
}

export interface ChatAppData {
  app: 'claude-app' | 'gemini-app';
  skills: Array<{ name: string; href: string }>;
}

export interface ScanCommandData extends ScanData {
  target: string;
  filesScanned: number;
}

/** A package that is installed, as `ahub audit` finds it (contract 1.15). */
export interface AuditedPackageData {
  identity: string;
  name: string;
  version?: string;
  resolvedTag?: string;
  direct: boolean;
  targets: string[];
  filesChecked: number;
  /** What the security rules of this version of ahub find in the files as they are now. */
  findings: FindingData[];
  /** One of the findings is serious: installing it today would be refused. */
  blocked: boolean;
  /** Changed since they were installed. */
  edited: string[];
  missing: string[];
  /** The catalog took it down, and advises those who have it to remove it. */
  withdrawn?: { registry: string; since?: string };
  /** Installed by the apm tool as a plugin of the assistant: its files are not in the project. */
  elsewhere?: true;
}

export interface AuditData {
  scope: 'project' | 'user';
  /** A serious problem was found, or a package was withdrawn: the exit code is then 3. */
  problems: boolean;
  filesChecked: number;
  packages: AuditedPackageData[];
}

export interface RegistryData {
  name: string;
  url: string;
  kind: 'server' | 'git' | 'path';
  /** The official catalog, available with no configuration. */
  builtIn?: boolean;
}

export interface RegistryListData {
  registries: RegistryData[];
}

/** A setting of ahub (`ahub config`). */
export interface ConfigSetting {
  key: 'install-count';
  /** Value chosen by the user. */
  value: 'on' | 'off';
  /** Value in effect: `install-count` is also off under `DO_NOT_TRACK` and in continuous integration. */
  effective: 'on' | 'off';
  /** Why the effective value is `off`. */
  reason?: 'config' | 'do-not-track' | 'ci';
}

export interface ConfigData {
  settings: ConfigSetting[];
}

export interface RegistryExportData {
  format: Tool;
  path: string;
  written: boolean;
  entries: number;
  marketplace: Record<string, unknown>;
}

export interface VersionData {
  version: string;
  schemaVersion: string;
  coreVersion: string;
  node: string;
}

/** `ahub login`, `ahub whoami`, `ahub logout`: the account on an Agenteca server. No token is ever shown. */
export interface AccountData {
  registry: string;
  url: string;
  /** GitHub login of the account; null after `logout`. */
  login: string | null;
  signedIn: boolean;
  /** `login --begin`: what the person has to enter, and where, before `login --finish` (contract 1.8). */
  code?: {
    userCode: string;
    verificationUri: string;
    expiresAt: string;
    /** The server also signs in with a work account, Google or Microsoft: `login --begin --work` (contract 1.10). */
    workToo?: true;
  };
  /** After `login`: the private spaces of the account (contract 1.8). */
  spaces?: SpaceData[];
}

/** A private space of the person (contract 1.8). */
export interface SpaceData {
  /** Its short name: `ahub add <extension>@<slug>`. */
  slug: string;
  name: string;
  role: 'admin' | 'member';
  /** Address of its server. */
  url: string;
  webUrl?: string;
  /** What the person can install from the public catalog. */
  publicCatalog: 'everything' | 'accepted' | 'nothing';
}

/** `ahub spaces` (contract 1.8). */
export interface SpacesData {
  /** The servers the person is signed in to. `expired`: they have to sign in again there (contract 1.9). */
  accounts: Array<{ registry?: string; url: string; login: string; expired?: true }>;
  spaces: SpaceData[];
}

/** `ahub publish`: a repository added to an Agenteca server, or its preview. */
export interface PublishData {
  registry: string;
  url: string;
  /** False for a preview (`--dry-run`, or a publication the user declined). */
  published: boolean;
  name: string;
  /** The name is free in the catalog (or already belongs to this repository). */
  nameAvailable: boolean;
  /** The repository is already in the catalog: publishing reads it again. */
  update: boolean;
  source: string;
  description: string | null;
  license: string | null;
  tools: string[];
  version: string | null;
  contents: {
    skills: number;
    agents: number;
    commands: number;
    instructions: number;
    hooks: number;
    mcpServers: number;
  };
  scan: { blocked: boolean; findings: FindingData[] };
  /** After publishing: `published`, or `blocked` when every version fails the security scan. */
  status?: 'published' | 'pending' | 'blocked' | 'removed';
  /** Page of the package on the catalog site. */
  webUrl?: string;
}
