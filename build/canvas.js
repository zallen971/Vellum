'use strict';
// Bundles the canvas (src/canvas) into the folder the app loads it from.
// Runs after `npm install` for the desktop app, and from mobile/build.js.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

/** @param from the folder whose node_modules holds React and Excalidraw */
function buildCanvas(out, from) {
  const esbuild = require(require.resolve('esbuild', { paths: [from] }));
  const main = require.resolve('@excalidraw/excalidraw', { paths: [from] }); // .../dist/prod/index.js
  fs.rmSync(out, { recursive: true, force: true });
  // The app is in English only.
  const locales = fs.readdirSync(path.join(path.dirname(main), 'locales')).filter((f) => !f.startsWith('en-'));
  esbuild.buildSync({
    entryPoints: [path.join(root, 'src', 'canvas', 'canvas.js')],
    bundle: true,
    minify: true,
    format: 'esm',
    target: ['safari15.4', 'chrome100'],
    conditions: ['production'],
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    external: ['*.woff2', ...locales.map((f) => `./locales/${f}`)], // fonts are copied below
    legalComments: 'eof',
    // Fonts come from this folder, never from the internet. Excalidraw reads this as it loads.
    banner: { js: "window.EXCALIDRAW_ASSET_PATH = new URL('./', import.meta.url).href;" },
    // Left out to keep the app small: turning Mermaid text into diagrams (several MB).
    alias: { '@excalidraw/mermaid-to-excalidraw': path.join(__dirname, 'canvas-no-mermaid.js') },
    nodePaths: [path.join(from, 'node_modules')],
    outfile: path.join(out, 'canvas.js'),
  });
  const file = path.join(out, 'canvas.js');
  let code = fs.readFileSync(file, 'utf8');
  const change = (from, to) => {
    const next = code.replace(from, to);
    if (next === code) throw new Error(`canvas: expected to find ${from}`);
    code = next;
  };
  // Without this, Excalidraw also asks a public website for its fonts.
  change(/return (\w+)\.push\(new URL\(\w+,\w+\.ASSETS_FALLBACK_URL\)\),\1/, 'return $1');
  // Xiaolai is 13 MB of Chinese handwriting: the system font is used instead.
  change(/(["'`])\.\/fonts\/Xiaolai\/[^"'`]+\1/g, '"local:"');
  fs.writeFileSync(file, code);
  fs.copyFileSync(path.join(root, 'src', 'canvas', 'LICENSE-excalidraw.txt'), path.join(out, 'LICENSE-excalidraw.txt'));
  fs.copyFileSync(path.join(from, 'node_modules', 'react', 'LICENSE'), path.join(out, 'LICENSE-react.txt'));
  const fonts = path.join(path.dirname(main), 'fonts');
  for (const name of fs.readdirSync(fonts)) {
    if (name === 'Xiaolai') continue;
    fs.cpSync(path.join(fonts, name), path.join(out, 'fonts', name), { recursive: true });
  }
}

module.exports = { buildCanvas };
if (require.main === module) buildCanvas(path.join(root, 'src', 'renderer', 'vendor', 'canvas'), root);
