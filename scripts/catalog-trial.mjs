// Installs every extension of the public catalog for all its assistants in a test folder, replays the
// installation, checks it, removes it, and reports whatever is left or changed. Nothing is counted.
// It runs on GitHub before each release (.github/workflows/catalog.yml), in parts that run together:
//   npm run build && node scripts/catalog-trial.mjs [--global] [--shard 1/9] [name…]
//   node scripts/catalog-trial.mjs --selection list.txt [name…]   (candidates: name|…|…|source, one per line)
// TRIAL_DIR: the test folder; TRIAL_FILES: how many at once (3); TRIAL_RESULT: name of the result file;
// TRIAL_TOOL: one assistant only; AHUB_BIN: another ahub; AHUB_CACHE_DIR: another cache.
// A whole pass takes about 25 minutes on a computer with four cores.
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import {
  mkdirSync,
  rmSync,
  writeFileSync,
  readdirSync,
  readFileSync,
  statSync,
  existsSync,
  lstatSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
const ROOT = process.env.TRIAL_DIR ?? join(tmpdir(), 'ahub-catalog-trial');
const BIN = process.env.AHUB_BIN ?? fileURLToPath(new URL('../bundle/ahub.cjs', import.meta.url));
const home = join(ROOT, 'home');
mkdirSync(home, { recursive: true });
const GLOBAL = process.argv.includes('--global');
const env = {
  AHUB_CACHE_DIR: process.env.AHUB_CACHE_DIR ?? join(ROOT, 'cache'),
  PATH: process.env.PATH,
  HOME: home,
  DO_NOT_TRACK: '1',
  AHUB_LANG: 'en',
  GIT_CONFIG_GLOBAL: '/dev/null',
};
const run = (cwd, ...args) =>
  new Promise((res) =>
    execFile(
      process.execPath,
      [BIN, ...args, ...(GLOBAL ? ['--global'] : []), '--json'],
      {
        cwd: GLOBAL ? ROOT : cwd,
        env: GLOBAL ? { ...env, HOME: cwd } : env,
        maxBuffer: 1 << 28,
        timeout: 240000,
      },
      (e, out, err) => {
        let j;
        try {
          j = JSON.parse(out);
        } catch {
          j = { ok: false, error: { code: 'NOJSON', message: (out + err).slice(0, 400) } };
        }
        j.exit = e ? (e.code ?? 'killed') : 0;
        res(j);
      },
    ),
  );
function tree(dir, base = dir, m = new Map()) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const s = lstatSync(p);
    if (s.isDirectory()) {
      m.set(relative(base, p) + '/', 'd');
      tree(p, base, m);
    } else m.set(relative(base, p), readFileSync(p).toString('base64'));
  }
  return m;
}
const all = [];
const sel = process.argv.indexOf('--selection');
if (sel > 0) {
  const tools = [
    'claude',
    'codex',
    'copilot',
    'cursor',
    'opencode',
    'antigravity',
    'codebuddy',
    'deepseek',
    'gemini',
    'junie',
    'kimi',
    'mistral',
    'qoder',
    'qwen',
    'trae',
    'zcode',
  ];
  for (const l of readFileSync(process.argv[sel + 1], 'utf8').split('\n'))
    if (l && !l.startsWith('#')) {
      const [name, , , source] = l.split('|');
      all.push({ name, source, tools });
    }
} else
  for (let p = 1; ; p++) {
    const d = await (await fetch(`https://agenteca.org/api/v1/packages?page=${p}`)).json();
    all.push(...d.items);
    if (all.length >= d.total || !d.items.length) break;
  }
// "Another assistant" gets what DeepSeek Harness gets, even when the catalog does not say it yet.
for (const x of all) {
  if (x.tools.includes('deepseek') && !x.tools.includes('agent-skills')) x.tools.push('agent-skills');
  if (process.env.TRIAL_TOOL) x.tools = x.tools.filter((t) => t === process.env.TRIAL_TOOL);
}
if (process.env.TRIAL_TOOL) all.splice(0, all.length, ...all.filter((x) => x.tools.length));
const part = process.argv.indexOf('--shard');
const [nth, parts] = part > 0 ? process.argv[part + 1].split('/').map(Number) : [1, 1];
const only = process.argv
  .slice(2)
  .filter(
    (a, i) => !a.startsWith('--') && (sel < 0 || i + 2 !== sel + 1) && (part < 0 || i + 2 !== part + 1),
  );
const todo = (only.length ? all.filter((x) => only.includes(x.name)) : all).filter(
  (_, i) => i % parts === nth - 1,
);
const out = [];
const seed = {
  'CLAUDE.md': '# Mine\n\nKeep me.\n',
  'AGENTS.md': '# Mine too\n',
  '.mcp.json': '{\n  "mcpServers": {\n    "mine": {\n      "command": "true"\n    }\n  }\n}\n',
  '.claude/settings.json': '{\n  "model": "opus"\n}\n',
  '.codex/config.toml': 'model = "x"\n',
  '.gemini/settings.json': '{\n  "theme": "a"\n}\n',
};
async function one(x, k) {
  const dir = join(ROOT, 'p' + k);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [f, c] of Object.entries(seed)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), c);
  }
  const r = { id: x.id, name: x.name, tools: x.tools.length, pb: [] };
  const before = tree(dir);
  const ref = x.source ?? `${x.name}@agenteca`;
  const t0 = Date.now();
  let a = await run(dir, 'add', ref, '--tool', x.tools.join(','), '--yes');
  r.ms = Date.now() - t0;
  if (!a.ok) {
    r.pb.push(`add: ${a.error?.code} ${a.error?.message}`.slice(0, 500));
    out.push(r);
    return;
  }
  r.warn = (a.warnings ?? []).map((w) => w.code);
  if (sel > 0)
    Object.assign(r, {
      source: x.source,
      packages: a.data.packages.map((p) => ({
        identity: p.identity,
        name: p.name,
        version: p.version,
        commit: p.commit,
        contents: p.contents,
      })),
      scan: a.data.scan.summary,
      services: [...new Set((a.data.executables ?? []).map((e) => `${e.kind} ${e.name} ${e.command ?? ''}`))],
      warnings: a.warnings,
    });
  const mid = tree(dir);
  r.files = mid.size - before.size;
  // Fingerprint of what was written, to compare two versions of ahub (the manifest, which has the name of the folder, and the lockfile apart).
  r.print = createHash('sha256')
    .update(JSON.stringify([...mid].filter(([f]) => !/(^|\/)apm\.(yml|lock\.yaml)$/.test(f)).sort()))
    .digest('hex');
  for (const [f, c] of mid) {
    if (c === 'd') continue;
    const s = Buffer.from(c, 'base64').toString();
    if (/\.json$/.test(f) && before.get(f) !== c)
      try {
        JSON.parse(s);
      } catch (e) {
        r.pb.push(`json ${f}: ${e.message}`);
      }
    if (/SKILL\.md$/.test(f) && !/^﻿?---\r?\n[\s\S]*?\bname:[\s\S]*?\r?\n---/.test(s))
      r.pb.push(`frontmatter ${f}`);
  }
  for (const [f, c] of before) if (c !== 'd' && !mid.has(f)) r.pb.push(`lost ${f}`);
  if (
    mid.get('CLAUDE.md') !== before.get('CLAUDE.md') &&
    !Buffer.from(mid.get('CLAUDE.md'), 'base64').toString().includes('Keep me.')
  )
    r.pb.push('CLAUDE.md overwritten');
  const again = await run(dir, 'install', '--yes');
  if (!again.ok) r.pb.push(`install: ${again.error?.code} ${again.error?.message}`.slice(0, 300));
  // Replayed, nothing starts that was not there; in a clone that has only the manifest and the lockfile, everything does.
  const items = (j) => (j.data?.executables ?? []).map((e) => `${e.target} ${e.kind} ${e.name}`);
  const fresh = (again.data?.executables ?? [])
    .filter((e) => !e.alreadyInstalled)
    .map((e) => `${e.target} ${e.kind} ${e.name}`);
  if (fresh.length) r.pb.push(`replay announces as new: ${fresh.slice(0, 5).join(', ')} (${fresh.length})`);
  r.runs = items(again).length;
  if (r.runs) {
    const cl = `${dir}-clone`;
    rmSync(cl, { recursive: true, force: true });
    mkdirSync(cl, { recursive: true });
    const sub = GLOBAL ? ['.apm/apm.yml', '.apm/apm.lock.yaml'] : ['apm.yml', 'apm.lock.yaml'];
    for (const f of sub)
      if (existsSync(join(dir, f))) {
        mkdirSync(join(cl, f, '..'), { recursive: true });
        writeFileSync(join(cl, f), readFileSync(join(dir, f)));
      }
    const c = await run(cl, 'install', '--dry-run');
    if (!c.ok) r.pb.push(`clone: ${c.error?.code} ${c.error?.message}`.slice(0, 300));
    const hidden = (c.data?.executables ?? []).filter((e) => e.alreadyInstalled);
    if (c.ok && (hidden.length || items(c).length !== r.runs))
      r.pb.push(`clone hides ${hidden.length} of ${r.runs}, lists ${items(c).length}`);
  }
  const m2 = tree(dir);
  for (const [f, c] of m2) if (mid.get(f) !== c) r.pb.push(`install changed ${f}`);
  for (const f of mid.keys()) if (!m2.has(f)) r.pb.push(`install removed ${f}`);
  const l = await run(dir, 'list');
  const names = (l.data?.packages ?? []).map((q) => q.name ?? q.id);
  if (!l.ok || names.length < 1) r.pb.push(`list: ${JSON.stringify(l).slice(0, 200)}`);
  // What was just installed must raise nothing in `ahub audit`.
  const v = await run(dir, 'audit');
  if (!v.ok) r.pb.push(`audit: ${v.error?.code} ${v.error?.message}`.slice(0, 300));
  for (const p of v.data?.packages ?? [])
    if (p.blocked || p.withdrawn || p.edited.length || p.missing.length || (r.tools && !p.filesChecked))
      r.pb.push(
        `audit: ${JSON.stringify({ n: p.name, blocked: p.blocked, edited: p.edited, missing: p.missing, files: p.filesChecked }).slice(0, 250)}`,
      );
  const u = await run(dir, 'update', '--dry-run');
  if (!u.ok) r.pb.push(`update: ${u.error?.code} ${u.error?.message}`.slice(0, 300));
  const d = await run(dir, 'remove', ref, '--yes');
  if (!d.ok) r.pb.push(`remove: ${d.error?.code} ${d.error?.message}`.slice(0, 300));
  const end = tree(dir);
  for (const [f, c] of end)
    if (!before.has(f)) {
      if (!/^(\.apm\/)?(apm\.(yml|lock\.yaml))?$|^\.config\/(ahub\/)?|^\.cache/.test(f))
        r.pb.push(`left ${f}`);
    } else if (before.get(f) !== c) r.pb.push(`changed ${f}`);
  for (const f of before.keys()) if (!end.has(f)) r.pb.push(`deleted ${f}`);
  out.push(r);
}
const q = [...todo];
await Promise.all(
  Array.from({ length: Number(process.env.TRIAL_FILES ?? 3) }, async (_, k) => {
    while (q.length) {
      await one(q.shift(), k);
      if (out.length % 50 === 0) console.error(`${out.length} / ${todo.length}`);
    }
  }),
);
writeFileSync(join(ROOT, process.env.TRIAL_RESULT ?? 'result.json'), JSON.stringify(out, null, 1));
for (const r of out)
  if (r.pb.length)
    console.log(
      r.name,
      r.tools,
      '\n   ' + r.pb.slice(0, 6).join('\n   ') + (r.pb.length > 6 ? `\n   … ${r.pb.length}` : ''),
    );
console.log('with programs or services', out.filter((r) => r.runs).length);
console.log(
  'done',
  out.length,
  'with problems',
  out.filter((r) => r.pb.length).length,
  'slowest',
  out
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5)
    .map((r) => `${r.name} ${r.ms}`)
    .join(', '),
);
process.exitCode = out.length !== todo.length || !todo.length || out.some((r) => r.pb.length) ? 1 : 0;
