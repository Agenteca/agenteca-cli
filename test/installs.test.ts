import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChangeData, ConfigData } from '../src/types.js';
import { cleanupTmp, demoPackage, gitRepo, sandbox } from './helpers.js';

let server: Server;
let url = '';
/** Bodies of the install reports the catalog received. */
let reports: unknown[] = [];
beforeAll(async () => {
  // An Agenteca catalog that lists acme/demo-pack under another name, and records install reports.
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.method === 'POST' && req.url === '/api/v1/installs') {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        reports.push(JSON.parse(body));
        res.statusCode = 202;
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
    expect(config).toEqual({ registries: [], installCountNotice: true });

    // Removing reports nothing; installing again reports the catalog name, version and tools only.
    expect((await sb.json(REMOVE)).envelope.ok).toBe(true);
    expect(reports).toEqual([]);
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

  it('can be turned off, and are off under DO_NOT_TRACK and in continuous integration', async () => {
    const sb = await setup();
    const set = await sb.json<ConfigData>(['config', 'set', 'install-count', 'off']);
    expect(set.envelope.data).toEqual({
      settings: [{ key: 'install-count', value: 'off', effective: 'off', reason: 'config' }],
    });
    const added = await sb.json<ChangeData>(ADD);
    expect(added.envelope.warnings.map((w) => w.code)).not.toContain('INSTALL_COUNT_NOTICE');
    expect(reports).toEqual([]);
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
