import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { type IO, run } from '../src/cli.js';
import { patientFetch } from '../src/trust.js';
import { cleanupTmp, sandbox } from './helpers.js';

const servers: Server[] = [];
const serve = async (answer: Parameters<typeof createServer>[1]): Promise<string> => {
  const server = createServer(answer!);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
  await cleanupTmp();
});

describe('a catalog that is down', () => {
  const ahub = async (registry: string, ...args: string[]) => {
    const sb = await sandbox();
    let stdout = '';
    let stderr = '';
    const io: IO = {
      cwd: sb.cwd,
      env: { ...sb.env, AHUB_DEFAULT_REGISTRY: registry, AHUB_LANG: 'en' },
      out: (s) => (stdout += s),
      err: (s) => (stderr += s),
      isTTY: false,
    };
    return { code: await run(args, io), stdout, stderr };
  };
  const overloaded = () =>
    serve((_, res) => {
      res.writeHead(503, { 'content-type': 'text/html' });
      res.end('<h1>503</h1>');
    });

  it.each([[['search', 'pdf']], [['packs']]])('%j does not say that nothing exists', async (args) => {
    const r = await ahub(await overloaded(), ...args);
    expect(r.stdout).toContain('The catalog cannot be read right now.');
    expect(r.stdout).not.toMatch(/^No /m);
    expect(r.stderr).toContain('503');
  });

  it.each([['pdf@agenteca'], ['pack:finance']])(
    'adding %s blames the catalog, not the package',
    async (what) => {
      const r = await ahub(await overloaded(), 'add', what, '--tool', 'claude', '--json');
      const { error } = JSON.parse(r.stdout) as { error: { code: string; message: string } };
      expect(error.code).toBe('REGISTRY_FAILED');
      expect(error.message).toMatch(/cannot be read right now[^]*503/);
      expect(error.message).not.toMatch(/no pack/);
    },
  );
});

describe('a server that says nothing', () => {
  it('is not waited for without end', async () => {
    const mute = await serve(() => undefined);
    const fetchFn = patientFetch(fetch, 200);
    await expect(fetchFn(mute)).rejects.toThrow('no complete answer after 1 seconds');
  });

  it('nor one that stops in the middle of its answer', async () => {
    const half = await serve((_, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"items":[');
    });
    const res = await patientFetch(fetch, 5_000, 200)(half);
    await expect(res.json()).rejects.toThrow('no complete answer');
  });

  it('a slow answer is still read', async () => {
    const slow = await serve((_, res) => void setTimeout(() => res.end('{"ok":true}'), 300));
    expect(await (await patientFetch(fetch, 5_000)(slow)).json()).toEqual({ ok: true });
  });

  it('a request that was given up by its caller says so at once', async () => {
    const mute = await serve(() => undefined);
    const signal = AbortSignal.timeout(50);
    await expect(patientFetch(fetch)(mute, { signal })).rejects.toThrow(/timeout/);
  });
});
