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
    for (const name of ['notes', 'audio', 'folders.json', 'Markdown']) {
      const from = path.join(current, name);
      if (fs.existsSync(from)) fs.cpSync(from, path.join(target, name), { recursive: true });
    }
  }
  return { adopted };
}

/**
 * The app was called "Note App" before it became Vellum, and its data folder
 * (notes, settings, speech models, sign-ins) is named after the app. Moves
 * whatever the new folder does not have yet out of the old one. Returns the
 * names of the items moved.
 */
function adoptLegacyFolder(legacyDir, currentDir) {
  if (!legacyDir || path.resolve(legacyDir) === path.resolve(currentDir) || !fs.existsSync(legacyDir)) return [];
  fs.mkdirSync(currentDir, { recursive: true });
  if (fs.existsSync(path.join(currentDir, 'settings.json')) || hasNotes(currentDir)) return []; // already set up
  const moved = [];
  for (const name of fs.readdirSync(legacyDir)) {
    const from = path.join(legacyDir, name);
    const to = path.join(currentDir, name);
    if (fs.existsSync(to)) continue;
    try {
      fs.renameSync(from, to);
    } catch {
      fs.cpSync(from, to, { recursive: true }); // a different drive: copy, leave the original
    }
    moved.push(name);
  }
  if (moved.length) {
    fs.writeFileSync(
      path.join(legacyDir, 'MOVED TO VELLUM.txt'),
      `Note App is now called Vellum. Its notes and settings were moved to:\n${currentDir}\n`,
    );
  }
  return moved;
}

module.exports = { hasNotes, migrate, adoptLegacyFolder };
