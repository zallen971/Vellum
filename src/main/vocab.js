'use strict';
// Custom vocabulary: one entry per line.
//   "Kubernetes"            -> fixes the capitalisation whenever the word is heard
//   "cooper netties = Kubernetes" -> replaces a misheard phrase
function esc(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseVocabulary(text) {
  const rules = [];
  const terms = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || /^=|=>?$/.test(line)) continue; // half-typed entry
    const m = line.match(/^(.+?)\s*(?:=>|=)\s*(.+)$/);
    const from = (m ? m[1] : line).trim();
    const to = (m ? m[2] : line).trim();
    if (!from || !to) continue;
    terms.push(to);
    rules.push({
      re: new RegExp(`(?<![\\p{L}\\p{N}])${esc(from).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'giu'),
      to,
    });
  }
  return { rules, terms: [...new Set(terms)] };
}

function applyVocabulary(text, vocab) {
  let out = text;
  for (const r of vocab.rules) out = out.replace(r.re, () => r.to);
  return out;
}

module.exports = { parseVocabulary, applyVocabulary };
