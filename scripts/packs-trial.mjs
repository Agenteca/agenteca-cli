// Looks for what keeps a pack from being installed: two of its extensions that write the same file with
// different contents. Nothing is installed (--dry-run). Reads the public catalog, or the one of AHUB_DEFAULT_REGISTRY.
//   npm run build && node scripts/packs-trial.mjs [assistant]
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const bin = process.env.AHUB_BIN ?? fileURLToPath(new URL('../bundle/ahub.cjs', import.meta.url));
const tool = process.argv[2] ?? 'claude';
const base = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), 'packs-'));
const cwd = path.join(base, 'project');
mkdirSync(path.join(cwd, '.claude'), { recursive: true });
const env = {
  PATH: process.env.PATH,
  HOME: base,
  AHUB_HOME: base,
  AHUB_CACHE_DIR: `${base}/cache`,
  DO_NOT_TRACK: '1',
  AHUB_LANG: 'en',
  ...(process.env.AHUB_DEFAULT_REGISTRY ? { AHUB_DEFAULT_REGISTRY: process.env.AHUB_DEFAULT_REGISTRY } : {}),
};
const ahub = (...args) =>
  new Promise((ok) =>
    execFile('node', [bin, ...args, '--json'], { cwd, env, maxBuffer: 1e9 }, (e, out) => {
      try {
        ok(JSON.parse(out));
      } catch {
        ok({ ok: false, error: { code: 'UNREADABLE', message: String(e) } });
      }
    }),
  );
const packs = [];
for (const { name } of (await ahub('packs')).data.packs)
  packs.push((await ahub('packs', name)).data.packs[0]);
const itemsOf = (p) => [
  ...(p.items ?? p.packages ?? []).map((x) => ({ name: x.name, own: true })),
  ...(p.offered ?? p.choices ?? []).map((x) => ({ name: x.name, own: false })),
];
if (itemsOf(packs[0]).length === 0) {
  console.log('unknown form:', Object.keys(packs[0]));
  process.exit(2);
}
const names = [...new Set(packs.flatMap((p) => itemsOf(p).map((x) => x.name)))];
const files = new Map(),
  failed = [];
let at = 0;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (at < names.length) {
      const n = names[at++];
      const r = await ahub('add', `${n}@agenteca`, '--tool', tool, '--dry-run');
      if (r.ok)
        files.set(
          n,
          new Set(
            r.data.files.map((f) => f.path).filter((f) => /\/(SKILL\.md|[^/]+\.(md|toml|json))$/.test(f)),
          ),
        );
      else failed.push(`${n}: ${r.error.code} ${r.error.message}`);
    }
  }),
);
console.log(`${packs.length} packs, ${names.length} extensions, ${failed.length} unreadable`);
for (const f of failed) console.log('  -', f);
let blocked = 0,
  pairs = 0;
for (const p of packs) {
  const items = itemsOf(p).filter((x) => files.has(x.name));
  const lines = [];
  for (let i = 0; i < items.length; i++)
    for (let k = i + 1; k < items.length; k++) {
      const [a, b] = [items[i], items[k]];
      const same = [...files.get(a.name)].filter((f) => files.get(b.name).has(f));
      if (same.length === 0) continue;
      const r = await ahub(
        'add',
        `pack:${p.name}`,
        '--only',
        `${a.name},${b.name}`,
        '--tool',
        tool,
        '--dry-run',
      );
      if (r.ok) continue;
      pairs++;
      lines.push(
        `  ${a.own && b.own ? 'by default' : 'on demand'}  ${a.name} + ${b.name}: ${[...new Set(same.map((f) => f.split('/').slice(0, 3).join('/')))].slice(0, 4).join(', ')}`,
      );
    }
  const whole = items.some((x) => x.own)
    ? await ahub('add', `pack:${p.name}`, '--tool', tool, '--dry-run')
    : { ok: true };
  if (!whole.ok) blocked++;
  if (!whole.ok || lines.length) {
    console.log(`${p.name}: ${whole.ok ? 'installs' : `DOES NOT INSTALL (${whole.error.code})`}`);
    for (const l of lines) console.log(l);
  }
}
console.log(`${blocked} pack(s) blocked, ${pairs} incompatible pair(s)`);
process.exitCode = blocked || failed.length ? 1 : 0;
