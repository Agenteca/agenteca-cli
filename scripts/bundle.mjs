// Builds `bundle/ahub.cjs`: the whole `ahub` command (with @agenteca/core and every dependency)
// in one CommonJS file, for the editor extensions. They run it with the Node.js they already have
// (VS Code's own, or the machine's for JetBrains), so their users install nothing else.
// Run after `tsc`: the input is `dist/bin.js`.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

await build({
  entryPoints: [path.join(root, 'dist', 'bin.js')],
  outfile: path.join(root, 'bundle', 'ahub.cjs'),
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  // ES builds first: some dependencies (jsonc-parser) ship a UMD `main` that cannot be bundled.
  mainFields: ['module', 'main'],
  minify: true,
  legalComments: 'linked',
  // The sources are ES modules: in one CommonJS file, `import.meta.url` is that file's address.
  define: { 'import.meta.url': '__ahub_bundle_url' },
  banner: {
    // (esbuild keeps the `#!` line of dist/bin.js above this banner.)
    js: `const __ahub_bundle_url = require('node:url').pathToFileURL(__filename).href;`,
  },
  plugins: [
    {
      // The CLI reads its version from its package.json, which is not next to the bundle.
      name: 'inline-version',
      setup(b) {
        b.onLoad(
          { filter: /agenteca-cli[\\/]dist[\\/]cli\.js$|@agenteca[\\/]cli[\\/]dist[\\/]cli\.js$/ },
          async (args) => {
            const source = await readFile(args.path, 'utf8');
            const pattern = "require('../package.json').version";
            if (!source.includes(pattern)) throw new Error(`bundle: "${pattern}" not found in ${args.path}`);
            return { contents: source.replace(pattern, JSON.stringify(version)), loader: 'js' };
          },
        );
      },
    },
  ],
  logLevel: 'warning',
});
console.log(`bundle/ahub.cjs (ahub ${version})`);
