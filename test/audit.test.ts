import { rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditData } from '../src/types.js';
import { cleanupTmp, demoPackage, gitRepo, sandbox } from './helpers.js';

const asked: string[] = [];
let server: Server;
let url = '';
let answer: { status: number; items: unknown[] } = { status: 200, items: [] };

beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(answer.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ items: answer.items }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await cleanupTmp();
});

const ID = 'github.com/acme/demo-pack';

async function installed(scope: string[] = []) {
  const sb = await sandbox(
    { [ID]: await gitRepo(demoPackage('1.0.0'), 'v1.0.0') },
    { AHUB_DEFAULT_REGISTRY: url },
  );
  const add = await sb.json(['add', 'acme/demo-pack@v1.0.0', '--tool', 'claude,cursor', '--yes', ...scope]);
  expect(add.envelope.ok).toBe(true);
  asked.length = 0;
  return sb;
}

describe('ahub audit', () => {
  it('reads again what is installed, and only asks the catalog for the list of everybody', async () => {
    answer = { status: 200, items: [{ source: 'acme/other', since: '2027-01-02' }] };
    const sb = await installed();
    const { code, envelope } = await sb.json<AuditData>(['audit']);
    expect(code).toBe(0);
    expect(envelope.warnings).toEqual([]);
    expect(envelope.data).toMatchObject({
      scope: 'project',
      problems: false,
      packages: [
        { identity: ID, name: 'demo-pack', version: '1.0.0', blocked: false, edited: [], missing: [] },
      ],
    });
    expect(asked).toEqual(['GET /api/v1/withdrawn']);
    const { out } = await sb.text(['audit', '--lang', 'en']);
    expect(out).toMatch(/^1 package\(s\) checked, \d+ file\(s\) read\.\n/);
    expect(out).toContain('it does not prove that a package is safe');
  });

  it('asks nothing when nothing is installed', async () => {
    asked.length = 0;
    const sb = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url });
    const { code, envelope } = await sb.json<AuditData>(['audit']);
    expect([code, envelope.data]).toEqual([
      0,
      { scope: 'project', problems: false, packages: [], filesChecked: 0 },
    ]);
    expect(asked).toEqual([]);
  });

  it('fails on a package that the catalog withdrew, and says how to remove it', async () => {
    answer = { status: 200, items: [{ source: 'acme/demo-pack', since: '2027-01-02T10:00:00.000Z' }] };
    const sb = await installed(['--global']);
    const { code, envelope } = await sb.json<AuditData>(['audit', '--global']);
    expect(code).toBe(3);
    expect(envelope.ok).toBe(true);
    expect(envelope.data).toMatchObject({
      scope: 'user',
      problems: true,
      packages: [{ withdrawn: { registry: 'agenteca', since: '2027-01-02T10:00:00.000Z' } }],
    });
    const { out } = await sb.text(['audit', '--global', '--lang', 'en']);
    expect(out).toContain('Withdrawn by the catalog "agenteca" on 2027-01-02');
    expect(out).toContain('To remove it: ahub remove demo-pack --global');
  });

  it('fails on a trap found in an installed file, and goes on without the catalog', async () => {
    answer = { status: 503, items: [] };
    const sb = await installed();
    await writeFile(
      path.join(sb.cwd, '.claude/skills/hello-skill/SKILL.md'),
      'Hello\u{E0041}\u{E0042} there.\n',
    );
    await rm(path.join(sb.cwd, '.claude/agents/reviewer.md'));
    const { code, envelope } = await sb.json<AuditData>(['audit']);
    expect(code).toBe(3);
    expect(envelope.warnings.map((w) => w.code)).toEqual(['WITHDRAWN_NOT_READ']);
    expect(envelope.data!.packages[0]).toMatchObject({
      blocked: true,
      edited: ['.claude/skills/hello-skill/SKILL.md'],
      missing: ['.claude/agents/reviewer.md'],
    });
    const { out } = await sb.text(['audit', '--lang', 'en']);
    expect(out).toContain('Serious problem in .claude/skills/hello-skill/SKILL.md, line 1:');
    expect(out).toContain('Changed since it was installed: .claude/skills/hello-skill/SKILL.md');
    expect(out).toContain('Missing: .claude/agents/reviewer.md. To put back: ahub install');
  });

  it('is not the only one to say it: install, update and outdated do, before anything is written', async () => {
    answer = { status: 200, items: [] };
    const sb = await installed();
    answer = { status: 200, items: [{ source: 'acme/demo-pack', since: '2027-01-02' }] };
    const said = {
      code: 'PACKAGE_WITHDRAWN',
      message:
        'The catalog "agenteca" withdrew "demo-pack", and advises you not to use it. To remove it: ahub remove demo-pack',
    };
    for (const args of [['install', '--dry-run'], ['install', '--yes'], ['update', '--yes'], ['outdated']]) {
      const { code, envelope } = await sb.json([...args, '--lang', 'en']);
      expect([args, code, envelope.ok]).toEqual([args, 0, true]);
      expect([args, envelope.warnings.filter((w) => w.code === said.code)]).toEqual([args, [said]]);
    }
    expect(new Set(asked)).toEqual(new Set(['GET /api/v1/withdrawn']));
    asked.length = 0;
    const removed = await sb.json(['remove', 'demo-pack', '--yes']);
    expect(removed.envelope.warnings).toEqual([]);
    expect(asked).not.toContain('GET /api/v1/withdrawn');
  });

  it('says it before the question, once', async () => {
    answer = { status: 200, items: [{ source: 'acme/demo-pack' }] };
    const sb = await sandbox(
      { [ID]: await gitRepo(demoPackage('1.0.0'), 'v1.0.0') },
      { AHUB_DEFAULT_REGISTRY: url },
    );
    const { err, before } = await sb.text(
      ['add', 'acme/demo-pack@v1.0.0', '--tool', 'claude', '--lang', 'en'],
      { isTTY: true, answers: ['n'] },
    );
    expect(before).toHaveLength(1);
    expect(before[0]).toContain('withdrew "demo-pack"');
    expect(err.split('withdrew "demo-pack"')).toHaveLength(2);
  });

  it('installs without the catalog, and says nothing of it', async () => {
    answer = { status: 503, items: [] };
    const sb = await installed();
    const { code, envelope } = await sb.json(['install', '--yes']);
    expect([code, envelope.warnings]).toEqual([0, []]);
  });
});
