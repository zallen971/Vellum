'use strict';
// Writes ios/App/Signing.local.xcconfig: your own app ID and (optionally) your
// Apple team, used when Xcode signs Note App for your iPhone.
//
//   node scripts/ios-signing.js             create it if missing (npm run ios does this)
//   node scripts/ios-signing.js --team ABCDE12345
//   node scripts/ios-signing.js --new        pick a new app ID (if Apple says yours is taken)
//   node scripts/ios-signing.js --bundle-id com.example.notes
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(__dirname, '..', 'ios', 'App', 'Signing.local.xcconfig');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}

function read() {
  const out = {};
  try {
    for (const line of fs.readFileSync(FILE, 'utf8').split('\n')) {
      const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) out[m[1]] = m[2];
    }
  } catch {
    // not created yet
  }
  return out;
}

function newBundleId() {
  // App IDs are global across all Apple accounts, so add a random part.
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const rest = crypto.randomBytes(6).toString('hex');
  return `com.noteapp.mobile.${letters[crypto.randomInt(26)]}${rest}`;
}

function main() {
  const current = read();
  const team = arg('--team');
  const bundle = arg('--bundle-id');
  if (team !== undefined && !/^[A-Z0-9]{10}$/.test(team)) {
    throw new Error(`"${team}" does not look like an Apple Team ID (10 letters and digits, for example ABCDE12345).`);
  }
  if (bundle !== undefined && !/^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/.test(bundle)) {
    throw new Error(`"${bundle}" is not a valid app ID. Use reverse-domain form, for example com.yourname.notes.`);
  }
  const next = {
    PRODUCT_BUNDLE_IDENTIFIER: bundle || (process.argv.includes('--new') ? '' : current.PRODUCT_BUNDLE_IDENTIFIER) || newBundleId(),
    DEVELOPMENT_TEAM: team !== undefined ? team : current.DEVELOPMENT_TEAM || '',
  };
  const unchanged = next.PRODUCT_BUNDLE_IDENTIFIER === current.PRODUCT_BUNDLE_IDENTIFIER && next.DEVELOPMENT_TEAM === (current.DEVELOPMENT_TEAM || '');
  if (!unchanged) {
    fs.writeFileSync(
      FILE,
      '// Your own signing settings for Note App. Not committed to git.\n' +
        '// Change them with: npm run ios:signing -- --team <Team ID> | --new | --bundle-id <id>\n' +
        `PRODUCT_BUNDLE_IDENTIFIER = ${next.PRODUCT_BUNDLE_IDENTIFIER}\n` +
        (next.DEVELOPMENT_TEAM ? `DEVELOPMENT_TEAM = ${next.DEVELOPMENT_TEAM}\n` : ''),
    );
  }
  console.log(`iOS app ID: ${next.PRODUCT_BUNDLE_IDENTIFIER}`);
  console.log(next.DEVELOPMENT_TEAM ? `Apple team: ${next.DEVELOPMENT_TEAM}` : 'Apple team: choose it in Xcode under Signing & Capabilities');
}

try {
  main();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
