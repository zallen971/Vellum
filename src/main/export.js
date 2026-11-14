'use strict';
// PDF and Word export. Both work from the note's editor content (Quill Delta).
const fs = require('fs');
const os = require('os');
const path = require('path');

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

async function toDocx(note, imageSize) {
  const docx = require('docx');
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, ImageRun, ExternalHyperlink } = docx;
  const HEAD = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 };

  const run = (r, code) => {
    if (r.image) {
      const m = /^data:image\/(png|jpe?g|gif|bmp);base64,(.+)$/i.exec(r.image);
      if (!m) return null;
      const size = imageSize(r.image) || { width: 400, height: 300 };
      const scale = Math.min(1, 600 / (size.width || 600));
      return new ImageRun({
        type: m[1].toLowerCase().replace('jpeg', 'jpg'),
        data: Buffer.from(m[2], 'base64'),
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
    const p = { children: line.runs.map((r) => run(r, !!a['code-block'])).filter(Boolean) };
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
  return Packer.toBuffer(doc);
}

// ------------------------------------------------------------------ PDF

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

function toHtml(note, bodyHtml) {
  const meta = metaLine(note);
  const transcript = (note.transcript || [])
    .map((s) => {
      const who = speakerName(s);
      return `<p class="seg"><span class="t">${fmtTime(s.start)}</span>${who ? `<b>${who}:</b> ` : ''}${esc(s.text)}</p>`;
    })
    .join('\n');
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
body{font:11pt/1.5 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif;color:#111;margin:0}
h1.title{font-size:20pt;margin:0 0 4pt} .meta{color:#666;font-size:9.5pt;margin:0 0 14pt}
h1{font-size:16pt} h2{font-size:13.5pt} h3{font-size:12pt} h1,h2,h3{margin:14pt 0 4pt;page-break-after:avoid}
p{margin:0 0 6pt} img{max-width:100%} a{color:#1a5fb4}
blockquote{border-left:3px solid #ccc;margin:6pt 0;padding-left:10pt;color:#555}
pre{background:#f3f3f3;padding:8pt;border-radius:4pt;white-space:pre-wrap;font:9.5pt Consolas,Menlo,monospace}
ul,ol{margin:0 0 6pt;padding-left:20pt}
li[data-list=checked],li[data-list=unchecked]{list-style:none} li[data-list=checked]::before{content:"☑ ";margin-left:-16pt} li[data-list=unchecked]::before{content:"☐ ";margin-left:-16pt}
.seg{margin:0 0 4pt} .t{color:#666;font-size:9pt;display:inline-block;width:42pt}
</style></head><body>
<h1 class="title">${esc(note.title || 'Untitled')}</h1>
${meta ? `<p class="meta">${esc(meta)}</p>` : ''}
${bodyHtml || ''}
${transcript ? `<h1>Transcript</h1>\n${transcript}` : ''}
</body></html>`;
}

/** Renders the note to PDF in a hidden window with scripting disabled. */
async function toPdf(note, bodyHtml, BrowserWindow) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-pdf-')), 'note.html');
  fs.writeFileSync(tmp, toHtml(note, bodyHtml));
  const win = new BrowserWindow({
    show: false,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true },
  });
  try {
    await win.loadFile(tmp);
    return await win.webContents.printToPDF({
      pageSize: 'Letter',
      printBackground: true,
      margins: { top: 0.8, bottom: 0.8, left: 0.85, right: 0.85 },
    });
  } finally {
    win.destroy();
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

module.exports = { toDocx, toPdf, toHtml, deltaLines };
