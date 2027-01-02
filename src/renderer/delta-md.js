// Converts editor content (Quill Delta) to Markdown, and AI summaries to Delta.

function inline(text, a = {}) {
  if (!text) return '';
  let t = text;
  if (a.code) return `\`${t}\``;
  if (a.bold) t = `**${t}**`;
  if (a.italic) t = `*${t}*`;
  if (a.strike) t = `~~${t}~~`;
  if (a.link) t = `[${t}](${a.link})`;
  return t;
}

/**
 * Ticks or unticks the checklist item on line `index` (counted as in
 * NoteCore.preview). Returns the new content, or null if that line is not a
 * checklist item.
 */
export function setChecked(delta, index, checked) {
  const ops = [];
  let line = 0;
  let found = false;
  for (const op of (delta && delta.ops) || []) {
    const list = op.attributes && op.attributes.list;
    const breaks = typeof op.insert === 'string' ? op.insert.split('\n').length - 1 : 0;
    if (index >= line && index < line + breaks && (list === 'checked' || list === 'unchecked')) {
      // One op can end several lines; only the wanted one changes.
      const parts = op.insert.split('\n');
      const k = index - line;
      const before = parts.slice(0, k).map((t) => `${t}\n`).join('');
      const after = parts.slice(k + 1).join('\n');
      if (before) ops.push({ ...op, insert: before });
      ops.push({ ...op, insert: `${parts[k]}\n`, attributes: { ...op.attributes, list: checked ? 'checked' : 'unchecked' } });
      if (after) ops.push({ ...op, insert: after });
      found = true;
    } else ops.push(op);
    line += breaks;
  }
  return found ? { ...delta, ops } : null;
}

export function deltaToMarkdown(delta) {
  const out = [];
  let line = '';
  let ordered = 0;
  let inCode = false;
  const endLine = (attrs = {}) => {
    if (attrs['code-block']) {
      if (!inCode) out.push('```');
      inCode = true;
      out.push(line);
    } else {
      if (inCode) out.push('```');
      inCode = false;
      const indent = '  '.repeat(attrs.indent || 0);
      if (attrs.list === 'ordered') ordered += 1;
      else ordered = 0;
      if (attrs.header) out.push(`${'#'.repeat(attrs.header)} ${line}`);
      else if (attrs.list === 'bullet') out.push(`${indent}- ${line}`);
      else if (attrs.list === 'ordered') out.push(`${indent}${ordered}. ${line}`);
      else if (attrs.list === 'checked') out.push(`${indent}- [x] ${line}`);
      else if (attrs.list === 'unchecked') out.push(`${indent}- [ ] ${line}`);
      else if (attrs.blockquote) out.push(`> ${line}`);
      else out.push(line);
    }
    line = '';
  };
  for (const op of (delta && delta.ops) || []) {
    if (op.insert && typeof op.insert === 'object' && op.insert.image) line += '![image](embedded image)';
    if (typeof op.insert !== 'string') continue;
    const parts = op.insert.split('\n');
    parts.forEach((part, i) => {
      line += op.insert === '\n' || !op.attributes ? part : inline(part, op.attributes);
      if (i < parts.length - 1) endLine(op.insert.replace(/[^\n]/g, '') === op.insert ? op.attributes : {});
    });
  }
  if (line) endLine();
  if (inCode) out.push('```');
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

export function speakerName(s) {
  return s.speaker === 'me' ? 'Me' : s.speaker === 'others' ? 'Others' : '';
}

export function transcriptToText(segments) {
  return (segments || [])
    .map((s) => `[${formatTime(s.start)}] ${speakerName(s) ? `${speakerName(s)}: ` : ''}${s.text}`)
    .join('\n');
}

export function noteToMarkdown(note) {
  let md = `# ${note.title || 'Untitled'}\n\n`;
  if (note.meeting && note.meeting.startedAt) {
    md += `*${note.meeting.source || 'Meeting'} · ${new Date(note.meeting.startedAt).toLocaleString()}*\n\n`;
    if (note.meeting.attendees && note.meeting.attendees.length) md += `Attendees: ${note.meeting.attendees.join(', ')}\n\n`;
  }
  if (note.tags && note.tags.length) md += `${note.tags.map((t) => `#${t}`).join(' ')}\n\n`;
  const body = deltaToMarkdown(note.content);
  if (body) md += `${body}\n\n`;
  if (note.transcript && note.transcript.length) {
    md += `## Transcript\n\n${transcriptToText(note.transcript).replace(/\n/g, '\n\n')}\n`;
  }
  return md;
}

/** The note as plain text: title, details, body, transcript. */
export function noteToText(note, bodyText) {
  const parts = [note.title || 'Untitled'];
  if (note.meeting && note.meeting.startedAt) {
    parts.push(`${note.meeting.source || 'Meeting'} · ${new Date(note.meeting.startedAt).toLocaleString()}`);
  }
  if (note.tags && note.tags.length) parts.push(note.tags.map((t) => `#${t}`).join(' '));
  if (bodyText && bodyText.trim()) parts.push(bodyText.trim());
  if (note.transcript && note.transcript.length) parts.push(`Transcript\n\n${transcriptToText(note.transcript)}`);
  return `${parts.join('\n\n')}\n`;
}

/** Builds editor content for an AI summary. */
export function summaryToDelta(s) {
  const ops = [];
  const heading = (t) => ops.push({ insert: t }, { insert: '\n', attributes: { header: 2 } });
  const items = (list, type) => {
    for (const item of list) ops.push({ insert: item }, { insert: '\n', attributes: { list: type } });
  };
  heading('Summary');
  ops.push({ insert: `${String(s.summary || '').trim()}\n` });
  if (s.key_points && s.key_points.length) {
    heading('Key points');
    items(s.key_points, 'bullet');
  }
  if (s.decisions && s.decisions.length) {
    heading('Decisions');
    items(s.decisions, 'bullet');
  }
  if (s.action_items && s.action_items.length) {
    heading('Action items');
    items(
      s.action_items.map((a) => (a.owner ? `${a.owner}: ${a.task}` : a.task)),
      'unchecked',
    );
  }
  ops.push({ insert: '\n' });
  return { ops };
}
