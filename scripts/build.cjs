const { build } = require('esbuild');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const manifest = require('../manifest.json');

build({
  entryPoints: [path.join(root, 'src/main.mjs')],
  outfile: path.join(root, 'main.js'),
  bundle: true,
  minify: true,
  platform: 'browser',
  format: 'cjs',
  target: 'es2020',
  charset: 'utf8',
  external: ['obsidian', '@codemirror/view', '@codemirror/state', '@codemirror/language'],
  banner: { js: `/* ${manifest.name} v${manifest.version} | MIT | No bundled third-party code */` },
  logLevel: 'info',
}).catch(() => process.exit(1));
