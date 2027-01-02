'use strict';
// Word export and the pieces of note formatting shared by the desktop app and
// the phone apps. Works in Node and in a browser.

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

function speakerName(s) {
  return s.speaker === 'me' ? 'Me' : s.speaker === 'others' ? 'Others' : '';
}

/** Splits a Delta into lines: [{ attrs, runs: [{text, attrs} | {image}] }]. */
function deltaLines(delta) {
  const lines = [];
  let runs = [];
  for (const op of (delta && delta.ops) || []) {
    if (op.insert && typeof op.insert === 'object') {
      if (typeof op.insert.image === 'string') runs.push({ image: op.insert.image });
      continue;
    }
    if (typeof op.insert !== 'string') continue;
    const parts = op.insert.split('\n');
    const blockOp = /^\n+$/.test(op.insert);
    parts.forEach((part, i) => {
      if (part) runs.push({ text: part, attrs: op.attributes || {} });
      if (i < parts.length - 1) {
        lines.push({ attrs: blockOp ? op.attributes || {} : {}, runs });
        runs = [];
      }
    });
  }
  if (runs.length) lines.push({ attrs: {}, runs });
  while (lines.length && !lines[lines.length - 1].runs.length) lines.pop();
  return lines;
}

function metaLine(note) {
  const m = note.meeting;
  const parts = [];
  if (m && m.startedAt) {
    parts.push(m.source || 'Meeting', new Date(m.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }));
    if (m.attendees && m.attendees.length) parts.push(`Attendees: ${m.attendees.join(', ')}`);
  }
  if (note.tags && note.tags.length) parts.push(note.tags.map((t) => `#${t}`).join(' '));
  return parts.join(' · ');
}

// ----------------------------------------------------------------- Word

function base64Bytes(b64) {
  if (typeof Buffer !== 'undefined') return Buffer.from(b64, 'base64');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Builds a Word document. `imageSize(dataUrl)` returns (or resolves to)
 * { width, height } for a picture. `output` is 'buffer' (Node) or 'base64'.
 */
async function toDocx(note, imageSize, { output = 'buffer' } = {}) {
  const docx = require('docx');
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, ImageRun, ExternalHyperlink } = docx;
  const HEAD = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 };

  const run = async (r, code) => {
    if (r.image) {
      const m = /^data:image\/(png|jpe?g|gif|bmp);base64,(.+)$/i.exec(r.image);
      if (!m) return null;
      const size = (await imageSize(r.image)) || { width: 400, height: 300 };
      const scale = Math.min(1, 600 / (size.width || 600));
      return new ImageRun({
        type: m[1].toLowerCase().replace('jpeg', 'jpg'),
        data: base64Bytes(m[2]),
        transformation: { width: Math.round(size.width * scale), height: Math.round(size.height * scale) },
      });
    }
    const a = r.attrs || {};
    const opts = {
      text: r.text,
      bold: !!a.bold,
      italics: !!a.italic,
      underline: a.underline ? {} : undefined,
      strike: !!a.strike,
      font: a.code || code ? 'Consolas' : undefined,
    };
    if (a.link) return new ExternalHyperlink({ link: a.link, children: [new TextRun({ ...opts, style: 'Hyperlink' })] });
    return new TextRun(opts);
  };

  const children = [new Paragraph({ text: note.title || 'Untitled', heading: HeadingLevel.TITLE })];
  const meta = metaLine(note);
  if (meta) children.push(new Paragraph({ children: [new TextRun({ text: meta, color: '666666', size: 20 })] }));

  for (const line of deltaLines(note.content)) {
    const a = line.attrs;
    const p = { children: (await Promise.all(line.runs.map((r) => run(r, !!a['code-block'])))).filter(Boolean) };
    if (a.header) p.heading = HEAD[a.header] || HeadingLevel.HEADING_3;
    else if (a.list === 'bullet') p.bullet = { level: a.indent || 0 };
    else if (a.list === 'ordered') p.numbering = { reference: 'ordered', level: a.indent || 0 };
    else if (a.list === 'checked' || a.list === 'unchecked') {
      p.children.unshift(new TextRun({ text: a.list === 'checked' ? '☑ ' : '☐ ' }));
      p.indent = { left: 360 };
    } else if (a.blockquote) p.indent = { left: 480 };
    children.push(new Paragraph(p));
  }

  if (note.transcript && note.transcript.length) {
    children.push(new Paragraph({ text: 'Transcript', heading: HeadingLevel.HEADING_1 }));
    for (const s of note.transcript) {
      const who = speakerName(s);
      children.push(
        new Paragraph({
          children: [
            new TextRun({ text: `[${fmtTime(s.start)}] `, color: '666666' }),
            ...(who ? [new TextRun({ text: `${who}: `, bold: true })] : []),
            new TextRun({ text: s.text }),
          ],
        }),
      );
    }
  }

  const levels = [0, 1, 2, 3].map((level) => ({
    level,
    format: 'decimal',
    text: `%${level + 1}.`,
    alignment: 'left',
    style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
  }));
  const doc = new Document({
    numbering: { config: [{ reference: 'ordered', levels }] },
    styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
    sections: [{ children }],
  });
  return output === 'base64' ? Packer.toBase64String(doc) : Packer.toBuffer(doc);
}

/** The note with its text replaced by a picture, which is how a canvas is exported. */
function withPicture(note, picture) {
  if (!note || !picture) return note;
  return { ...note, content: { ops: [{ insert: { image: picture } }, { insert: '\n' }] } };
}

module.exports = { withPicture, toDocx, deltaLines, metaLine, fmtTime, speakerName };
