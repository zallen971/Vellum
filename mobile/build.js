'use strict';
// Assembles the phone app's web content in ./www from the desktop app's
// interface files plus the phone back end.  `--dev` allows the test server.
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const { buildCanvas } = require('../build/canvas');

const dev = process.argv.includes('--dev');
const root = path.join(__dirname, '..');
const out = path.join(__dirname, 'www');
const renderer = path.join(root, 'src', 'renderer');
// The editor comes from this folder's own dependencies, so building the phone
// apps needs only `npm install` here, not the desktop app's dependencies.
const quill = path.dirname(require.resolve('quill/dist/quill.js', { paths: [__dirname, root] }));
const version = require(path.join(root, 'package.json')).version;

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const f of ['app.js', 'delta-md.js', 'graph.js', 'recorder.js', 'pcm-worklet.js', 'styles.css', 'mobile.css']) {
  fs.copyFileSync(path.join(renderer, f), path.join(out, f));
}
fs.cpSync(path.join(renderer, 'fonts'), path.join(out, 'fonts'), { recursive: true });
buildCanvas(path.join(out, 'vendor', 'canvas'), __dirname);
for (const f of ['quill.js', 'quill.snow.css']) fs.copyFileSync(path.join(quill, f), path.join(out, f));

esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'src', 'api.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['safari15', 'chrome100'],
  minify: !dev,
  define: { 'window.NOTEAPP_DEV': String(dev), 'window.NOTEAPP_VERSION': JSON.stringify(version) },
  outfile: path.join(out, 'api.js'),
  // Shared code outside mobile/ (src/shared) uses libraries installed here;
  // the desktop app's packages are not installed when building the phone apps.
  nodePaths: [path.join(__dirname, 'node_modules')],
});

const connect = `https://oauth2.googleapis.com https://www.googleapis.com https://api.anthropic.com${dev ? ' http://127.0.0.1:* http://localhost:*' : ''}`;
let html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
const swap = (from, to) => {
  if (!html.includes(from)) throw new Error(`build: expected to find ${from}`);
  html = html.replace(from, to);
};
swap("connect-src 'none'", `connect-src ${connect}`);
swap('../../node_modules/quill/dist/quill.snow.css', 'quill.snow.css');
swap('../../node_modules/quill/dist/quill.js', 'quill.js');
swap(
  '<title>Vellum</title>',
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<title>Vellum</title>',
);
swap('<link rel="stylesheet" href="styles.css">', '<link rel="stylesheet" href="styles.css">\n<link rel="stylesheet" href="mobile.css">');
swap('<script type="module" src="app.js"></script>', '<script src="api.js"></script>\n<script type="module" src="app.js"></script>');
swap('<body>', '<body class="mobile">');
fs.writeFileSync(path.join(out, 'index.html'), html);
console.log(`Built ${out}${dev ? ' (dev)' : ''}`);
