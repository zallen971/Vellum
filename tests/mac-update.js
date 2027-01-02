'use strict';
// Signed Mac builds only: version 0.0.1 in ~/Applications updates itself to the
// build in dist/, with the button, from a local server. Started by build.yml.
//   node tests/mac-update.js config   writes old.json, the settings to build 0.0.1 with
//   node tests/mac-update.js          runs the update
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const PORT = 8123;
const root = path.join(__dirname, '..');
const { version, build } = require('../package.json');

if (process.argv[2] === 'config') {
  build.extraMetadata = { version: '0.0.1' };
  build.directories.output = 'dist-old';
  build.publish = [{ provider: 'generic', url: `http://127.0.0.1:${PORT}` }];
  Object.assign(build.mac, { identity: process.env.APPLE_TEAM_ID, target: ['zip'], notarize: false });
  fs.writeFileSync(path.join(root, 'old.json'), JSON.stringify(build));
  return;
}

const { _electron: electron } = require('playwright');
const app = path.join(os.homedir(), 'Applications', 'Vellum.app');
const executable = path.join(app, 'Contents/MacOS/Vellum');
const installed = () => execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleShortVersionString', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
const running = () => spawnSync('pgrep', ['-f', executable]).status === 0;
const until = async (what, seconds, fn) => {
  for (let i = 0; i < seconds; i++) {
    try {
      if (fn()) return;
    } catch {
      // the app is being replaced
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timed out: ${what}`);
};

(async () => {
  fs.mkdirSync(path.dirname(app), { recursive: true });
  execFileSync('ditto', [path.join(root, 'dist-old/mac-arm64/Vellum.app'), app]);
  http
    .createServer((req, res) => {
      const file = path.join(root, 'dist', path.basename(new URL(req.url, 'http://x').pathname));
      if (!fs.existsSync(file)) return res.writeHead(404).end();
      res.writeHead(200, { 'content-length': fs.statSync(file).size });
      return fs.createReadStream(file).pipe(res);
    })
    .listen(PORT, '127.0.0.1');

  const old = await electron.launch({ executablePath: executable });
  const page = await old.firstWindow();
  await page.waitForSelector('#btn-settings');
  console.log('Started', installed());
  await page.evaluate(() => api.update.check());
  await page.waitForSelector('#btn-update:not([disabled]):not([hidden])', { timeout: 120000 });
  const label = await page.textContent('#btn-update');
  console.log('Button:', label);
  if (label !== 'Restart to update') throw new Error('The app does not think it is signed.');
  // macOS checks the signature after the download; a refusal arrives as an error.
  await page.waitForTimeout(15000);
  const state = await page.evaluate(() => api.update.status());
  if (state.error) throw new Error(state.error);
  const closed = new Promise((resolve) => old.process().once('exit', resolve));
  await page.click('#btn-update').catch(() => {});
  await Promise.race([closed, new Promise((_, fail) => setTimeout(() => fail(new Error('The app did not close.')), 60000))]);
  await until('the new version is in place', 90, () => installed() === version);
  await until('it opened again', 60, running);
  execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
  console.log('MAC UPDATE OK', installed());
  spawnSync('pkill', ['-f', executable]);
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
