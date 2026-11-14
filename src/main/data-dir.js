'use strict';
// Moving the notes to another folder (for example one synced by OneDrive).
const fs = require('fs');
const path = require('path');

function hasNotes(dir) {
  try {
    return fs.readdirSync(path.join(dir, 'notes')).some((f) => f.endsWith('.json'));
  } catch {
    return false;
  }
}

/**
 * Makes `target` ready to be the data folder. If it already holds notes they
 * are used as they are; otherwise the current notes are copied in. The current
 * folder is never modified, so it remains as a backup.
 */
function migrate(current, target) {
  fs.mkdirSync(target, { recursive: true });
  const adopted = hasNotes(target);
  if (!adopted) {
    for (const name of ['notes', 'audio', 'folders.json']) {
      const from = path.join(current, name);
      if (fs.existsSync(from)) fs.cpSync(from, path.join(target, name), { recursive: true });
    }
  }
  return { adopted };
}

module.exports = { hasNotes, migrate };
