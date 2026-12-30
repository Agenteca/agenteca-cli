import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nearest } from '../src/nearest.js';
import { cleanupTmp, sandbox, tmpDir } from './helpers.js';

let server: Server;
let url = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    const items = ['pdf', 'finance-operations'].map((name, i) => ({
      id: i + 1,
      name,
      source: `acme/${name}`,
      latestVersion: '1.0.0',
    }));
    if (req.url?.startsWith('/api/v1/packages?')) return void res.end(JSON.stringify({ items, total: 2 }));
    if (req.url === '/api/v1/collections')
      return void res.end(
        JSON.stringify({ items: [{ slug: 'writing', title: 'Writing', packageCount: 1 }] }),
      );
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await cleanupTmp();
});

describe('someone who has never used ahub', () => {
  it('is shown what to type when they give no command', async () => {
    const { code, out, err } = await (await sandbox()).text([]);
    expect(code).toBe(0);
    expect(err).toBe('');
    for (const line of [
      '  ahub search ',
      '  ahub packs\n',
      '  ahub add pdf@agenteca --tool claude\n',
      'ahub --help',
    ])
      expect(out).toContain(line);
    expect(out).not.toContain('npm install');
    expect((await (await sandbox()).text(['--lang', 'fr'])).out).toContain('Toutes les commandes');
  });

  it('is given commands that work in their terminal when npx started ahub', async () => {
    const env = { npm_command: 'exec', AHUB_DEFAULT_REGISTRY: url };
    const sb = await sandbox({}, env);
    const { out } = await sb.text([]);
    expect(out).toContain('  npx @agenteca/cli packs\n');
    expect(out).toContain('npm install -g @agenteca/cli');
    expect(out).not.toMatch(/^ +ahub /m);
    expect((await sb.text(['search', 'pdf'])).out).toContain('  npx @agenteca/cli add pdf@agenteca');
    expect((await sb.text(['packs'])).out).toContain('  npx @agenteca/cli add pack:writing');
  });

  it('sees the help of a group of commands named alone', async () => {
    for (const group of ['registry', 'config']) {
      const { code, out } = await (await sandbox()).text([group]);
      expect(code).toBe(0);
      expect(out).toContain(`Usage: ahub ${group}`);
    }
  });

  it('is told which name they probably meant', async () => {
    const sb = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url });
    const add = async (name: string) => (await sb.text(['add', name, '--tool', 'claude', '--dry-run'])).err;
    expect(await add('pdff@agenteca')).toContain('Did you mean "pdf"?');
    expect(await add('finance-opertaions')).toContain('Did you mean "finance-operations"?');
    expect(await add('spreadsheet')).toContain('To look for it: ahub search spreadsheet');
  });

  it('learns that Git is missing, with a code of its own', async () => {
    const sb = await sandbox({}, { AHUB_DEFAULT_REGISTRY: url });
    vi.stubEnv('PATH', await tmpDir());
    try {
      const { envelope } = await sb.json(['add', 'pdf@agenteca', '--tool', 'claude', '--dry-run']);
      expect(envelope.error!.code).toBe('GIT_MISSING');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('nearest', () => {
  it('forgives one mistake in a short name, two in a longer one', () => {
    const names = ['pdf', 'docx', 'marketing', 'xlsx'];
    expect(nearest('PDF', names)).toBe('pdf');
    expect(nearest('dcox', names)).toBe('docx');
    expect(nearest('marketting', names)).toBe('marketing');
    expect(nearest('abc', names)).toBeUndefined();
    expect(nearest('xls', names)).toBe('xlsx');
    expect(nearest('sales', names)).toBeUndefined();
  });
});
