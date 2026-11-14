'use strict';
// Detects meeting apps by looking at running processes. Zoom starts a helper
// process ("CptHost") only while a meeting is in progress; Teams has no such
// marker, so for Teams we can only tell that the app is open.
const { execFile } = require('child_process');

function processNames() {
  return new Promise((resolve) => {
    const done = (err, stdout) => resolve(err ? '' : String(stdout).toLowerCase());
    if (process.platform === 'win32') {
      execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, timeout: 8000 }, done);
    } else {
      execFile('ps', ['-axo', 'comm='], { timeout: 8000 }, done);
    }
  });
}

function parse(list) {
  return {
    zoomMeeting: /(^|[\\/"\n])cpthost(\.exe)?("|$|\n)/m.test(list),
    zoomRunning: /zoom\.us|zoom\.exe/.test(list),
    teamsRunning: /ms-teams\.exe|[\\/"\n]teams\.exe|msteams|microsoft teams/.test(list),
  };
}

async function detect() {
  return parse(await processNames());
}

module.exports = { detect, parse };
