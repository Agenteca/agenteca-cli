// Talks to the published MCP server (`agenteca-mcp`, found on the PATH) over stdio:
// initialize, list the tools, then search the catalog. Used by scripts/smoke-published.sh.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const child = spawn('agenteca-mcp', [], {
  stdio: ['pipe', 'pipe', 'inherit'],
  shell: process.platform === 'win32', // agenteca-mcp is a .cmd shim on Windows
});
const pending = new Map();
createInterface({ input: child.stdout }).on('line', (line) => {
  const msg = JSON.parse(line);
  pending.get(msg.id)?.(msg);
});
let nextId = 1;
function request(method, params) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method}: no answer after 120 s`)), 120_000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error) reject(new Error(`${method}: ${JSON.stringify(msg.error)}`));
      else resolve(msg.result);
    });
  });
}

try {
  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'agenteca-smoke', version: '1' },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  console.log(`server: ${init.serverInfo.name} ${init.serverInfo.version}`);

  const { tools } = await request('tools/list', {});
  console.log(`tools (${tools.length}): ${tools.map((t) => t.name).join(', ')}`);
  if (tools.length < 9) throw new Error(`expected 9 tools, got ${tools.length}`);

  const search = await request('tools/call', { name: 'catalog_search', arguments: { query: 'pdf' } });
  const text = search.content.map((c) => c.text ?? '').join('\n');
  if (search.isError || !text.includes('pdf')) throw new Error(`catalog_search failed: ${text.slice(0, 500)}`);
  console.log('catalog_search "pdf": ok');
} finally {
  child.kill();
}
