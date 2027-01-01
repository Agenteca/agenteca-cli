import type {
  AuditData,
  ConfigData,
  ChangeData,
  InfoData,
  ListData,
  OutdatedData,
  PacksData,
  PublishData,
  RegistryListData,
  ScanData,
  PackageChangesData,
  SearchData,
  SkillsData,
  SpaceData,
  SpaceLimitData,
  Warning,
} from './types.js';
import { NAMED_TARGETS, TARGET_LABELS } from '@agenteca/core';
import { msg, t } from './i18n.js';

/** Text rendering, for humans. The stable contract is the --json output, not this text. */

/** Columns a string takes in a terminal: CJK characters take two, combining marks none. */
/**
 * What a terminal shows, without the characters that give it orders: names and descriptions are written by
 * strangers, and one could otherwise erase a warning, or show something else than what is there.
 */
export const plain = (text: string): string =>
  text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');

function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (/\p{M}/u.test(ch)) continue;
    width +=
      /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch)
        ? 2
        : 1;
  }
  return width;
}

function table(rows: string[][]): string {
  if (rows.length === 0) return '';
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => displayWidth(r[i] ?? ''))));
  return rows
    .map((r) =>
      r
        .map((c, i) => (i === r.length - 1 ? c : c + ' '.repeat(widths[i]! - displayWidth(c))))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

const SIGN: Record<string, string> = {
  create: '+',
  update: '~',
  unchanged: '=',
  conflict: '!',
  remove: '-',
  delete: '-',
  missing: ' ',
};
const short = (sha?: string): string => (sha ? sha.slice(0, 7) : '');

/**
 * Remarks about how a package is written (a name, a front matter, a duplicate): useful to its
 * author, not to whoever installs it, who sees them counted on one line unless --verbose.
 */
const AUTHOR_NOTES = new Set([
  'SKILL_NAME_INVALID',
  'SKILL_NAME_MISMATCH',
  'SKILL_FRONTMATTER_INVALID',
  'SKILL_DESCRIPTION_INVALID',
  'FRONTMATTER_INVALID',
  'NAME_INVALID',
  'DUPLICATE_PRIMITIVE',
  'HOOK_EMPTY',
  'HOOK_JSON_INVALID',
  'SYMLINK_SKIPPED',
  'FILE_TOO_LARGE',
  'COMMAND_NAME_UNSUPPORTED',
  'VERSION_NOT_SEMVER',
]);

/** What `PARTS_NOT_INSTALLED_NOTICE` says for the whole package, in plain words. */
const SAID_PLAINLY = new Set([
  'HOOK_TARGET_UNSUPPORTED',
  'HOOK_SCRIPT_BUNDLE_UNSUPPORTED',
  'HOOK_EVENT_UNSUPPORTED',
  'HOOK_MATCHER_UNSUPPORTED',
  'MCP_TARGET_UNSUPPORTED',
]);

/** The tool of a remark, and the colon as each language writes it ("→ claude:", "→ claude :", "→ claude："). */
const ABOUT_TOOL = / → ([a-z-]+)(\s?[:：])/;

export function warnings(list: Warning[], verbose = false): string {
  const line = (w: Warning) =>
    // Notices inform, they do not warn.
    w.code.endsWith('_NOTICE')
      ? t('Note: {0}\n', [w.message])
      : t('Warning [{0}] {1}\n', [w.code, w.message]);
  if (verbose) return list.map(line).join('');
  const plainly = list.some((w) => w.code === 'PARTS_NOT_INSTALLED_NOTICE');
  const notes = list.filter((w) => AUTHOR_NOTES.has(w.code));
  // The same remark for several tools ("… → claude: …", "… → cursor: …") is said once, with the tools.
  const merged = new Map<string, Warning & { tools: string[] }>();
  for (const w of list) {
    if (AUTHOR_NOTES.has(w.code) || (plainly && SAID_PLAINLY.has(w.code))) continue;
    const m = ABOUT_TOOL.exec(w.message);
    const key = `${w.code}\u0000${m ? w.message.replace(m[0], ' → {tools}') : w.message}`;
    const seen = merged.get(key);
    if (seen && m) seen.tools.push(m[1]!);
    else if (!seen) merged.set(key, { ...w, tools: m ? [m[1]!] : [] });
  }
  const out = [...merged.values()].map((w) =>
    line(
      w.tools.length > 1 ? { ...w, message: w.message.replace(ABOUT_TOOL, ` → ${w.tools.join(', ')}$2`) } : w,
    ),
  );
  if (notes.length > 0)
    out.push(
      t(
        '{0} remark(s) for the authors of these extensions, about how their files are written: shown with --verbose.\n',
        [notes.length],
      ),
    );
  return out.join('');
}

function scanLines(scan: ScanData): string[] {
  const { critical, warning, info } = scan.summary;
  if (scan.findings.length === 0) return [t('Our security check found nothing suspicious.')];
  const lines = [
    t('Security check: {0} serious problem(s), {1} unusual thing(s), {2} remark(s)', [
      critical,
      warning,
      info,
    ]),
  ];
  const first = { critical: 0, warning: 1, info: 2 };
  for (const f of [...scan.findings].sort((x, y) => first[x.severity] - first[y.severity]))
    lines.push(`  [${f.severity}] ${f.ruleId} ${f.path}:${f.line}:${f.column} — ${f.message}`);
  return lines;
}

export function scan(data: ScanData & { target: string; filesScanned: number }): string {
  const lines = [t('{0} file(s) scanned in {1}', [data.filesScanned, data.target]), ...scanLines(data)];
  if (data.blocked)
    lines.push(t('Result: serious problems — ahub refuses to install a package in this state.'));
  return lines.join('\n');
}

/** What `ahub audit` has to say, one package after the other; those without a remark are only counted. */
export function audit(data: AuditData, verbose: boolean): string {
  if (data.packages.length === 0) return t('No package installed.');
  const g = data.scope === 'user' ? ' --global' : '';
  const some = (files: string[]): string => {
    const shown = verbose || files.length <= 4 ? files : files.slice(0, 3);
    const more = files.length - shown.length;
    return more > 0 ? t('{0} and {1} more', [shown.join(', '), more]) : shown.join(', ');
  };
  const lines: string[] = [];
  let unusual = 0;
  for (const p of data.packages) {
    const said: string[] = [];
    for (const f of p.findings) {
      if (f.severity === 'critical')
        said.push(t('Serious problem in {0}, line {1}: {2}', [f.path, f.line, f.message]));
      else if (verbose) said.push(`[${f.severity}] ${f.path}:${f.line} — ${f.message}`);
      else if (f.severity === 'warning') unusual += 1;
    }
    if (p.withdrawn)
      said.push(
        p.withdrawn.since
          ? t('Withdrawn by the catalog "{0}" on {1}, which advises you to remove it.', [
              p.withdrawn.registry,
              p.withdrawn.since.slice(0, 10),
            ])
          : t('Withdrawn by the catalog "{0}", which advises you to remove it.', [p.withdrawn.registry]),
      );
    if (p.direct && (p.blocked || p.withdrawn))
      said.push(t('To remove it: {0}', [`ahub remove ${p.name}${g}`]));
    if (p.edited.length > 0) said.push(t('Changed since it was installed: {0}', [some(p.edited)]));
    if (p.missing.length > 0)
      said.push(t('Missing: {0}. To put back: {1}', [some(p.missing), `ahub install${g}`]));
    if (p.elsewhere)
      said.push(t('Installed by apm as a plugin: its files are not in this project, they were not read.'));
    if (said.length === 0) continue;
    const version = p.resolvedTag ?? p.version;
    lines.push(
      '',
      `${p.direct ? p.name : t('{0} (dependency)', [p.name])}${version ? ` ${version}` : ''}`,
      ...said.map((s) => `  ${s}`),
    );
  }
  lines.unshift(t('{0} package(s) checked, {1} file(s) read.', [data.packages.length, data.filesChecked]));
  if (unusual > 0)
    lines.push('', t('{0} unusual thing(s), nothing serious: shown with --verbose.', [unusual]));
  lines.push(
    '',
    data.problems
      ? t('Result: serious problems. Do not use these packages before you have looked at them.')
      : t(
          'Result: no known problem. This check recognises known traps; it does not prove that a package is safe.',
        ),
  );
  return lines.join('\n');
}

const CHANGE_SIGN = { added: '+', changed: '~', removed: '-' } as const;

/** What an update changes in a package: what runs or connects first, then the files. */
function changes(c: PackageChangesData): string[] {
  const kind = {
    script: t('script'),
    hook: 'hook',
    mcp: t('MCP server'),
    skill: t('skill'),
    agent: t('agent'),
    command: t('command'),
    instruction: t('instruction'),
  };
  const lines = c.items.map((i) => {
    const from = i.previousDetail ? `${i.previousDetail} → ` : '';
    return `  ${CHANGE_SIGN[i.change]} ${kind[i.kind]} ${i.name}${i.detail ? `: ${from}${i.detail}` : ''}`;
  });
  const { added, changed, removed } = c.files;
  if (added.length + changed.length + removed.length === 0)
    return [`  = ${t('nothing in the package itself: only the rest of its repository changed')}`];
  lines.push(
    `  ${t('Files: {0} changed, {1} added, {2} removed', [changed.length, added.length, removed.length])}`,
  );
  if (c.compareUrl) lines.push(`  ${c.compareUrl}`);
  return lines;
}

export function plan(data: ChangeData): string {
  const lines: string[] = [];
  const scope = data.scope === 'user' ? t('user') : t('project');
  lines.push(t('Scope: {0} — tools: {1}', [scope, (data.appliesTo ?? data.targets).join(', ')]));

  if (data.packages.length > 0 || data.removedPackages.length > 0) {
    lines.push('', t('Packages'));
    const mark = { added: '+', updated: '~', unchanged: '=' };
    for (const p of data.packages) {
      const version = p.resolvedTag ?? p.version ?? short(p.commit) ?? '';
      const from =
        p.change === 'updated' && p.previousCommit ? t(' (from {0})', [short(p.previousCommit)]) : '';
      lines.push(
        `  ${mark[p.change]} ${p.name} ${version}${from}${p.direct ? '' : t(' (dependency)')}  ${p.identity}`,
      );
    }
    data.removedPackages.forEach((id, i) =>
      lines.push(`  - ${data.removedNames?.[i] ? `${data.removedNames[i]}  ${id}` : id}`),
    );
    const without = data.packages.filter((p) => p.leftOut?.length);
    if (without.length > 0) {
      lines.push('', t('Online services left out (add the package by itself to connect them)'));
      for (const p of without) lines.push(`  ${p.name}: ${p.leftOut!.join(', ')}`);
    }
    for (const p of data.packages)
      if (p.changes) lines.push('', t('What changes in {0}', [p.name]), ...changes(p.changes));
  }

  const files = data.files.filter((f) => f.action !== 'unchanged');
  if (files.length > 0) {
    lines.push('', t('Files to write ({0})', [files.length]));
    for (const f of files) {
      const note =
        f.action === 'conflict'
          ? f.reason === 'modified'
            ? t('  ← edited by hand')
            : t('  ← already exists, not managed by ahub')
          : f.action === 'update'
            ? t('  (update)')
            : '';
      lines.push(`  ${SIGN[f.action]} ${f.path}${note}`);
    }
  }
  const removals = data.removals.filter((r) => r.action !== 'missing');
  if (removals.length > 0) {
    lines.push('', t('Files to remove ({0})', [removals.length]));
    for (const r of removals)
      lines.push(
        `  ${r.action === 'conflict' ? '!' : '-'} ${r.path}${r.action === 'conflict' ? t('  ← edited by hand') : ''}`,
      );
  }
  const configs = data.configFiles.filter((c) => c.action !== 'unchanged' || c.conflicts.length > 0);
  if (configs.length > 0) {
    lines.push('', t('Configuration files modified (only these entries change)'));
    for (const c of configs)
      lines.push(`  ${SIGN[c.action]} ${c.path}: ${c.changes.join(', ') || t('no change')}`);
  }
  // Those the same version of a package already deployed were accepted before: only counted.
  const executables = data.executables.filter((e) => !e.alreadyInstalled);
  const accepted = data.executables.length - executables.length;
  if (executables.length > 0) {
    lines.push('', t('Programs and online services — read them before accepting'));
    lines.push(
      table(
        executables.map((e) => [
          `  ${e.kind === 'hook' ? 'hook' : t('MCP server')}`,
          e.target,
          e.kind === 'hook' ? `${e.name} (${e.detail})` : `${e.name} (${e.detail})`,
          e.command,
        ]),
      ),
    );
  }
  if (accepted > 0)
    lines.push(
      '',
      t('{0} program(s) or service(s) already installed, unchanged (listed with --json).', [accepted]),
    );
  lines.push('', ...scanLines(data.scan));
  return lines.join('\n');
}

export function applied(data: ChangeData): string {
  const r = data.result!;
  const parts = [t('{0} file(s) written', [r.written.length]), t('{0} removed', [r.removed.length])];
  if (r.skipped.length > 0) parts.push(t('{0} left untouched', [r.skipped.length]));
  const done = t('Done: {0}.', [parts.join(', ')]);
  if (!data.examples?.length) return done;
  const tools = data.appliesTo ?? data.targets;
  // Most assistants look at their extensions when a conversation starts.
  const who =
    tools.length === 1 && tools[0] !== 'agent-skills' ? TARGET_LABELS[tools[0]!] : t('your assistant');
  const how =
    data.scope === 'project'
      ? t('To try it, start a new conversation with {0} in this folder and ask, for example:', [who])
      : t('To try it, start a new conversation with {0} and ask, for example:', [who]);
  return [done, '', how, ...data.examples.map((e) => `  ${e}`)].join('\n');
}

export function list(data: ListData): string {
  if (data.packages.length === 0) return t('No package installed.');
  return table([
    [t('PACKAGE'), t('VERSION'), t('TOOLS'), t('FILES'), t('SOURCE')],
    ...data.packages.map((p) => [
      p.direct ? p.name : t('{0} (dependency)', [p.name]),
      p.resolvedTag ?? p.version ?? short(p.commit) ?? '—',
      p.targets.join(',') || '—',
      String(p.files.length + p.mergedFiles.length),
      p.identity,
    ]),
  ]);
}

export function skills(data: SkillsData): string {
  if (data.skills.length === 0) return t('No skill found.');
  const shown = (tools: string[]): string => {
    // The tools found here say more than the 16 that could read the folder.
    const here = tools.filter((x) => (data.detected as string[]).includes(x));
    return (here.length > 0 ? here : tools).join(',');
  };
  return table([
    [t('SKILL'), t('TOOLS'), t('SOURCE')],
    ...data.skills.map((s) => [
      s.name,
      shown(s.tools),
      [...new Set(s.copies.map((c) => c.package ?? t('yours ({0})', [c.path])))].join(', '),
    ]),
  ]);
}

export function outdated(data: OutdatedData): string {
  // Those that a private space of the person refuses stay as they are.
  const rows = data.packages.filter((p) => !p.refused && (p.outdated || p.latest !== p.current));
  const held = data.packages
    .filter((p) => p.refused && p.latest !== p.current)
    .map((p) =>
      t('{0}: not updated, your private space "{1}" does not accept it', [p.name, p.refused!.name]),
    );
  if (rows.length === 0) return [t('All packages are up to date.'), ...held].join('\n');
  return [
    table([
      [t('PACKAGE'), t('INSTALLED'), t('WANTED'), t('LATEST')],
      ...rows.map((p) => [p.name, p.current, p.wanted, p.latest]),
    ]),
    '',
    t('"Wanted" respects the range of the manifest; "ahub update" installs it.'),
    ...held,
  ].join('\n');
}

/**
 * Shortens a text to `max` characters on a word boundary, ending with "…". Catalog descriptions
 * can be a whole paragraph: the search list shows the start, `ahub info` the rest.
 */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

/** What the private spaces of the person leave out, on one line for each. */
function limits(list: SpaceLimitData[] | undefined, hidden = 0): string[] {
  return (list ?? []).map((l) =>
    l.rule === 'nothing'
      ? t('Your private space "{0}" lets you install only its own extensions.', [l.name])
      : t('Your private space "{0}" lets you install only the extensions it has accepted.', [l.name]) +
        (hidden > 0 ? ` ${t('Not shown: {0}.', [hidden])}` : ''),
  );
}

/** The private spaces of the person. */
export function spaces(list: SpaceData[]): string {
  if (list.length === 0) return t('You are in no private space.');
  const rule = {
    everything: t('everything'),
    accepted: t('only what the space has accepted'),
    nothing: t('nothing'),
  };
  return table([
    [t('SPACE'), t('NAME'), t('PUBLIC CATALOG'), t('SERVER')],
    ...list.map((s) => [s.slug, s.name, rule[s.publicCatalog], s.webUrl ?? s.url]),
  ]);
}

/** Said in place of an empty list when no catalog answered. */
export const CATALOG_DOWN = msg(
  'The catalog cannot be read right now. Check your internet connection, then try again.',
);

export function search(data: SearchData, width = 100, ahub = 'ahub'): string {
  const left = limits(data.limits, data.hidden);
  if (data.results.length === 0)
    return [
      // Nothing was found because nothing could be read: the warning below says why.
      data.failures.length > 0
        ? t(CATALOG_DOWN)
        : data.query
          ? t('No result for "{0}".', [data.query])
          : t('No package in the registries.'),
      ...left,
    ].join('\n');
  const lines: string[] = [];
  for (const r of data.results) {
    // Rating, GitHub stars and installs as symbols: the same in every language.
    const rating = r.rating ? `  ★ ${r.rating.average.toFixed(1)}/5 (${r.rating.count})` : '';
    const stars = r.stars ? `  GitHub ☆ ${r.stars}` : '';
    const installs = r.installs ? `  ↓ ${r.installs}` : '';
    // Most catalog packages suit every tool: their 16 names would fill the line.
    const tools = !r.tools?.length
      ? ''
      : NAMED_TARGETS.every((x) => r.tools!.includes(x))
        ? `  [${t('all {0} tools', [NAMED_TARGETS.length])}]`
        : `  [${r.tools.join(', ')}]`;
    const reference = r.reference ?? `${r.name}@${r.registry}`;
    const name = r.space ? `${r.name}  (${r.space.name})` : reference;
    lines.push(`${name}${r.version ? `  ${r.version}` : ''}${tools}${rating}${stars}${installs}`);
    if (r.title) lines.push(`  ${r.title}`);
    // Two lines of the terminal at most.
    if (r.description) lines.push(`  ${clip(r.description, Math.max(60, (width - 2) * 2))}`);
    lines.push(`  ${ahub} add ${reference}`);
    if (r.webUrl) lines.push(`  ${r.webUrl}`);
  }
  return [...lines, ...(left.length > 0 ? ['', ...left] : [])].join('\n');
}

/** What `ahub` answers when it is given nothing to do: three commands to try. `ahub` is what the person types. */
export function firstSteps(ahub = 'ahub'): string {
  return `${[
    t(
      'ahub finds and installs extensions for AI assistants: Claude Code, Codex, GitHub Copilot, Cursor and {0} more.',
      [NAMED_TARGETS.length - 4],
    ),
    '',
    t('Look for an extension:'),
    `  ${ahub} search contract review`,
    t('See the ready-made packs, one per profession:'),
    `  ${ahub} packs`,
    t('Install one. You see everything that will be written, and nothing is written before you say yes:'),
    `  ${ahub} add pdf@agenteca --tool claude`,
    '',
    t('Every command: {0}', [`${ahub} --help`]),
    ...(ahub === 'ahub' ? [] : [t('To type just "ahub": {0}', ['npm install -g @agenteca/cli'])]),
    t('The catalog: {0}', ['https://agenteca.org']),
  ].join('\n')}\n`;
}

/** The packs, or the packages of the one asked for. */
export function packs(data: PacksData, width = 100, ahub = 'ahub'): string {
  const left = limits(data.limits);
  if (data.packs.length === 0)
    return [data.failures.length > 0 ? t(CATALOG_DOWN) : t('No pack in the registries.'), ...left].join('\n');
  const lines: string[] = [];
  for (const p of data.packs) {
    const more = p.offeredCount ? t(', {0} more to choose from', [p.offeredCount]) : '';
    lines.push(`${p.title}  (${t('{0} packages', [p.count])}${more})`);
    if (p.description) lines.push(`  ${clip(p.description, Math.max(60, (width - 2) * 2))}`);
    for (const x of p.packages ?? [])
      lines.push(`  - ${x.title ? `${x.title} (${x.name})` : x.name}${x.version ? `  ${x.version}` : ''}`);
    if (p.count > 0 || !p.offered) lines.push(`  ${ahub} add pack:${p.name}`);
    if (p.offered) {
      lines.push(`  ${t('To add to it, or to choose:')}`);
      for (const x of p.offered)
        lines.push(
          `  - ${
            x.choice?.label
              ? `${[x.choice.brand, x.choice.label].filter(Boolean).join(' · ')} (${x.name})`
              : (x.title ?? x.name)
          }`,
        );
      const names = [...(p.packages ?? []), p.offered[0]!].map((x) => x.name).join(',');
      lines.push(`  ${ahub} add pack:${p.name} --only ${names}`);
    }
    if (p.webUrl) lines.push(`  ${p.webUrl}`);
  }
  return [...lines, ...(left.length > 0 ? ['', ...left] : [])].join('\n');
}

export function info(data: InfoData): string {
  const lines = [`${data.name}${data.version ? ` ${data.version}` : ''}  (${data.identity})`];
  if (data.title) lines.push(data.title);
  if (data.description) lines.push(data.description);
  if (data.webUrl) lines.push(data.webUrl);
  if (data.space) lines.push(t('Private space: {0}', [data.space.name]));
  if (data.refused) lines.push(...limits([data.refused]));
  if (data.license) lines.push(t('License: {0}', [data.license]));
  if (data.resolvedTag || data.commit)
    lines.push(t('Resolved version: {0} {1}', [data.resolvedTag ?? '', short(data.commit)]).trimEnd());
  const c = data.contents;
  const section = (title: string, items: string[]): void => {
    if (items.length > 0) lines.push(t('{0}: {1}', [title, items.join(', ')]));
  };
  if (data.examples?.length)
    lines.push('', t('What you can ask it:'), ...data.examples.map((e) => `  - ${e}`));
  lines.push('');
  section(t('Skills'), c.skills);
  section(t('Agents'), c.agents);
  section(t('Commands'), c.commands);
  section(t('Instructions'), c.instructions);
  section(t('Workflows (Claude Code only)'), c.workflows ?? []);
  section(t('Hooks'), c.hooks);
  section(t('Hooks that are not installed'), c.hooksNotInstalled ?? []);
  section(t('Scripts'), c.scripts ?? []);
  for (const m of data.mcpServers)
    lines.push(
      t('MCP server: {0} — {1}', [
        m.name,
        m.command ? [m.command, ...(m.args ?? [])].join(' ') : (m.url ?? ''),
      ]),
    );
  section(t('Dependencies'), data.dependencies);
  lines.push('', t('Files ({0})', [data.files.length]));
  for (const f of data.files) {
    lines.push(`  ${f.path}  (${t('{0} bytes', [f.size])})`);
    if (f.text !== undefined) lines.push(...f.text.split('\n').map((l) => `    | ${l}`));
  }
  lines.push('', ...scanLines(data.scan));
  return lines.join('\n');
}

export function config(data: ConfigData): string {
  return data.settings
    .map((s) => {
      const why =
        s.reason === 'do-not-track'
          ? t(' (turned off by DO_NOT_TRACK)')
          : s.reason === 'ci'
            ? t(' (turned off in continuous integration)')
            : '';
      return `${s.key}: ${s.effective === 'on' ? t('on') : t('off')}${why}`;
    })
    .join('\n');
}

export function registries(data: RegistryListData): string {
  if (data.registries.length === 0)
    return t('Every registry is turned off. Add one: ahub registry add <url>');
  return table([
    [t('NAME'), t('TYPE'), 'URL'],
    ...data.registries.map((r) => [r.builtIn ? t('{0} (official)', [r.name]) : r.name, r.kind, r.url]),
  ]);
}

/** A repository to publish, or just published. */
export function publish(data: PublishData): string {
  const lines = [`${data.name}${data.version ? ` ${data.version}` : ''}  (${data.source})`];
  if (data.description) lines.push(data.description);
  const facts = [
    data.tools.length > 0 ? t('works with: {0}', [data.tools.join(', ')]) : '',
    data.license ? t('License: {0}', [data.license]) : '',
  ].filter(Boolean);
  if (facts.length > 0) lines.push(facts.join(' · '));
  const c = data.contents;
  const parts = [
    [c.skills, t('skill(s)')],
    [c.agents, t('agent(s)')],
    [c.commands, t('command(s)')],
    [c.instructions, t('instruction(s)')],
    [c.hooks, t('hook(s)')],
    [c.mcpServers, t('MCP server(s)')],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, label]) => `${n} ${label}`);
  if (parts.length > 0) lines.push(t('Contents: {0}', [parts.join(', ')]));
  if (data.scan.blocked)
    lines.push(
      t(
        'Security scan: every version is blocked; the package would be visible only to you, with the findings.',
      ),
    );
  for (const f of data.scan.findings)
    lines.push(`  [${f.severity}] ${f.ruleId} ${f.path}:${f.line} — ${f.message}`);
  if (!data.published) {
    if (data.update) lines.push(t('Already in the catalog: publishing reads the repository again.'));
    else if (!data.nameAvailable)
      lines.push(t('The name "{0}" is taken in this catalog: choose another with --name.', [data.name]));
    return lines.join('\n');
  }
  lines.push(
    '',
    data.status === 'published'
      ? t('Published on {0}.', [data.registry])
      : data.status === 'blocked'
        ? t('Added to {0}, but blocked by the security scan: only you see it, with the findings.', [
            data.registry,
          ])
        : t('Added to {0}, waiting for a validation.', [data.registry]),
  );
  if (data.webUrl) lines.push(data.webUrl);
  return lines.join('\n');
}
