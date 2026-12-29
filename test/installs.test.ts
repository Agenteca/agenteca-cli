import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChangeData, ConfigData } from '../src/types.js';
import { cleanupTmp, demoPackage, gitRepo, sandbox, writeTree } from './helpers.js';

let server: Server;
let url = '';
/** Bodies of the install reports the catalog received, then of the failures and removals. */
let reports: unknown[] = [];
let outcomes: unknown[] = [];
beforeAll(async () => {
  // An Agenteca catalog that lists acme/demo-pack under another name, and records install reports.
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.method === 'POST') {
      const kept = { '/api/v1/installs': reports, '/api/v1/outcomes': outcomes }[req.url!];
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        kept?.push(JSON.parse(body));
        res.statusCode = kept ? 202 : 404;
        res.end('{"counted":1}');
      });
      return;
    }
    if (req.url?.startsWith('/api/v1/packages')) {
      res.end(JSON.stringify({ items: [{ name: 'Demo Pack', source: 'acme/demo-pack#v1.0.0' }] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  reports = [];
  outcomes = [];
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await cleanupTmp();
});

const ADD = ['add', 'acme/demo-pack@v1.0.0', '--tool', 'claude,cursor', '--yes'];
const REMOVE = ['remove', 'demo-pack', '--yes'];

async function setup(env: NodeJS.ProcessEnv = {}) {
  const repo = await gitRepo(demoPackage('1.0.0'), 'v1.0.0');
  return sandbox({ 'github.com/acme/demo-pack': repo }, { AHUB_DEFAULT_REGISTRY: url, ...env });
}

describe('install counts', () => {
  it('explain themselves once without sending anything, then report to the catalog that lists the package', async () => {
    const sb = await setup();
    const first = await sb.json<ChangeData>(ADD);
    expect(first.envelope.ok).toBe(true);
    expect(first.envelope.warnings.map((w) => w.code)).toContain('INSTALL_COUNT_NOTICE');
    expect(reports).toEqual([]);
    const config = JSON.parse(await readFile(path.join(sb.home, '.config', 'ahub', 'config.json'), 'utf8'));
    expect(config).toEqual({ registries: [], installCountNotice: true, installOutcomeNotice: true });

    // Removing reports the name and the tools; installing again the name, version and tools only.
    expect((await sb.json(REMOVE)).envelope.ok).toBe(true);
    expect(reports).toEqual([]);
    expect(outcomes).toEqual([
      {
        outcomes: [
          { name: 'Demo Pack', tool: 'claude' },
          { name: 'Demo Pack', tool: 'cursor' },
        ],
      },
    ]);
    const again = await sb.json<ChangeData>(ADD);
    expect(again.envelope.warnings.map((w) => w.code)).not.toContain('INSTALL_COUNT_NOTICE');
    expect(reports).toEqual([
      {
        installs: [
          { name: 'Demo Pack', version: '1.0.0', tool: 'claude' },
          { name: 'Demo Pack', version: '1.0.0', tool: 'cursor' },
        ],
      },
    ]);

    // Nothing changed: nothing reported.
    reports = [];
    expect((await sb.json(ADD)).envelope.ok).toBe(true);
    expect(reports).toEqual([]);
  });

  it('explain themselves again to those who had only read about installs', async () => {
    const sb = await setup();
    const file = path.join(sb.home, '.config', 'ahub', 'config.json');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ registries: [], installCountNotice: true }));
    const first = await sb.json<ChangeData>(ADD);
    expect(first.envelope.warnings.map((w) => w.code)).toContain('INSTALL_COUNT_NOTICE');
    expect([...reports, ...outcomes]).toEqual([]);
    const next = await sb.json<ChangeData>(REMOVE);
    expect(next.envelope.warnings.map((w) => w.code)).not.toContain('INSTALL_COUNT_NOTICE');
    expect(outcomes).toHaveLength(1);
  });

  it('say why an installation failed, never with the message of the error', async () => {
    const sb = await setup();
    const LATE = ['add', 'acme/demo-pack@v9.9.9', '--tool', 'claude', '--yes'];
    // The first time, the notice comes with the error, and nothing is sent.
    const first = await sb.json<ChangeData>(LATE);
    expect(first.envelope.ok).toBe(false);
    expect(first.envelope.warnings.map((w) => w.code)).toEqual(['INSTALL_COUNT_NOTICE']);
    expect(outcomes).toEqual([]);

    // As the app and the editors do: they ask for the plan first, and stop at its error.
    const plan = await sb.json<ChangeData>([...LATE.slice(0, -1), '--dry-run']);
    expect(plan.envelope.warnings).toEqual([]);
    expect(plan.envelope.error!.code).toMatch(/^(RESOLUTION_FAILED|GIT_FAILED)$/);
    const reason = plan.envelope.error!.code === 'GIT_FAILED' ? 'unreachable' : 'not-found';
    expect(outcomes).toEqual([{ outcomes: [{ name: 'Demo Pack', tool: 'claude', reason }] }]);
    expect(reports).toEqual([]);
  });

  it('count a file in the way, but not someone who says no, nor a command mistyped', async () => {
    const sb = await setup();
    await sb.json(['config', 'set', 'install-count', 'on']);
    await writeTree(sb.cwd, { '.claude/agents/reviewer.md': 'Mine.' });
    const one = ['add', 'acme/demo-pack@v1.0.0', '--tool', 'claude'];

    // Asked in the terminal, the person keeps the file: that is a choice.
    const kept = await sb.text(one, { isTTY: true, answers: ['n'] });
    expect(kept.questions).toHaveLength(1);
    // No agreement, no tool, no such package.
    expect((await sb.json(['add', 'nothing-like-it', '--tool', 'claude', '--yes'])).envelope.ok).toBe(false);
    expect((await sb.json(['add', 'acme/demo-pack', '--tool', 'nowhere', '--yes'])).envelope.ok).toBe(false);
    expect((await sb.json(['remove', 'demo-pack', '--yes'])).envelope.ok).toBe(false);
    expect((await sb.json([...one, '--dry-run'])).envelope.ok).toBe(true);
    expect(outcomes).toEqual([]);

    expect((await sb.json([...one, '--yes'])).envelope.error!.code).toBe('FILE_MODIFIED');
    expect(outcomes).toEqual([
      { outcomes: [{ name: 'Demo Pack', version: '1.0.0', tool: 'claude', reason: 'conflict' }] },
    ]);
  });

  it('tell nobody about a package that no catalog lists', async () => {
    const repo = await gitRepo(demoPackage('1.0.0'), 'v1.0.0');
    const sb = await sandbox({ 'github.com/acme/secret': repo }, { AHUB_DEFAULT_REGISTRY: url });
    await sb.json(['config', 'set', 'install-count', 'on']);
    const add = ['add', 'acme/secret@v1.0.0', '--tool', 'claude', '--yes'];
    expect((await sb.json(add)).envelope.ok).toBe(true);
    expect((await sb.json(['remove', 'demo-pack', '--yes'])).envelope.ok).toBe(true);
    expect((await sb.json(['add', 'acme/secret@v8.0.0', '--tool', 'claude', '--yes'])).envelope.ok).toBe(
      false,
    );
    expect([...reports, ...outcomes]).toEqual([]);
  });

  it('can be turned off, and are off under DO_NOT_TRACK and in continuous integration', async () => {
    const sb = await setup();
    const set = await sb.json<ConfigData>(['config', 'set', 'install-count', 'off']);
    expect(set.envelope.data).toEqual({
      settings: [{ key: 'install-count', value: 'off', effective: 'off', reason: 'config' }],
    });
    const added = await sb.json<ChangeData>(ADD);
    expect(added.envelope.warnings.map((w) => w.code)).not.toContain('INSTALL_COUNT_NOTICE');
    expect((await sb.json(REMOVE)).envelope.ok).toBe(true);
    expect(
      (await sb.json(['add', 'acme/demo-pack@v7.0.0', '--tool', 'claude', '--yes'])).envelope.warnings,
    ).toEqual([]);
    expect([...reports, ...outcomes]).toEqual([]);
    expect((await sb.text(['config', 'get', 'install-count'])).out).toBe('install-count: off\n');
    await sb.json(['config', 'set', 'install-count', 'on']);
    expect((await sb.json<ConfigData>(['config', 'get'])).envelope.data!.settings[0]).toEqual({
      key: 'install-count',
      value: 'on',
      effective: 'on',
    });

    for (const [env, reason] of [
      [{ DO_NOT_TRACK: '1' }, 'do-not-track'],
      [{ CI: 'true' }, 'ci'],
    ] as const) {
      const other = await setup(env);
      expect((await other.json<ChangeData>(ADD)).envelope.warnings.map((w) => w.code)).not.toContain(
        'INSTALL_COUNT_NOTICE',
      );
      expect(reports).toEqual([]);
      expect((await other.json<ConfigData>(['config', 'get'])).envelope.data!.settings[0]).toEqual({
        key: 'install-count',
        value: 'on',
        effective: 'off',
        reason,
      });
    }
  });

  it('reject unknown settings and values', async () => {
    const sb = await setup();
    expect((await sb.json(['config', 'set', 'telemetry', 'off'])).envelope.error!.code).toBe('USAGE');
    expect((await sb.json(['config', 'set', 'install-count', 'maybe'])).envelope.error!.code).toBe('USAGE');
    expect((await sb.json(['config', 'get', 'telemetry'])).envelope.error!.code).toBe('USAGE');
  });
});
