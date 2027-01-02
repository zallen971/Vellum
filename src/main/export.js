'use strict';
// PDF and Word export. Both work from the note's editor content (Quill Delta).
const fs = require('fs');
const os = require('os');
const path = require('path');

const { withPicture, toDocx, deltaLines, metaLine, fmtTime, speakerName } = require('../shared/doc-export');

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
p{margin:0 0 6pt} img{max-width:100%;max-height:8.5in} a{color:#1a5fb4}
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
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vellum-pdf-')), 'note.html');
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

module.exports = { withPicture, toDocx, toPdf, toHtml, deltaLines };
