'use strict';
// Notes as Markdown and back. Unlike the export (renderer/delta-md.js), what
// toMarkdown writes is read back by fromMarkdown as the same lines, so a note
// can be edited in another app. One line in the editor is one line in the file.

// ------------------------------------------------------------------- lines

/** Editor content as lines: [{ ops: [{ insert, attributes }], attrs }]. */
function toLines(delta) {
  const lines = [];
  let ops = [];
  for (const op of (delta && Array.isArray(delta.ops) && delta.ops) || []) {
    if (typeof op.insert !== 'string') {
      ops.push(op);
      continue;
    }
    op.insert.split('\n').forEach((part, i) => {
      if (i) {
        lines.push({ ops, attrs: op.attributes || {} });
        ops = [];
      }
      if (part) ops.push(op.attributes ? { insert: part, attributes: op.attributes } : { insert: part });
    });
  }
  if (ops.length) lines.push({ ops, attrs: {} });
  return lines;
}

function toDelta(lines) {
  const ops = [];
  const add = (op) => {
    const last = ops[ops.length - 1];
    if (last && !last.attributes && !op.attributes && typeof last.insert === 'string' && typeof op.insert === 'string') last.insert += op.insert;
    else ops.push({ ...op });
  };
  for (const { ops: parts, attrs } of lines) {
    parts.forEach(add);
    add(Object.keys(attrs).length ? { insert: '\n', attributes: attrs } : { insert: '\n' });
  }
  return { ops: ops.length ? ops : [{ insert: '\n' }] };
}

// ----------------------------------------------------------------- writing

const MARKS = ['link', 'underline', 'bold', 'strike', 'italic', 'code'];
const word = (c) => !!c && /[\p{L}\p{N}_]/u.test(c);
const letter = (c) => c !== '_' && word(c);

/** Puts a backslash before anything in plain text that would be read as formatting. */
function escape(text, prev, next, { inLink, beforeLink }) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const before = i ? text[i - 1] : prev;
    const after = i + 1 < text.length ? text[i + 1] : next;
    const last = i + 1 === text.length;
    const special =
      c === '*' || c === '`' ||
      (c === '\\' && (last || /[!-/:-@[-`{-~]/.test(after))) ||
      (c === '_' && !(i && !last && letter(before) && letter(after))) ||
      (c === '~' && (before === '~' || after === '~' || i === 0 || last)) ||
      (c === ']' && (inLink || after === '(')) ||
      (c === '[' && inLink) ||
      (c === '!' && last && beforeLink) ||
      (c === '<' && /^<(\/?(u|em|i|b|strong|s|del)>|!--)/i.test(text.slice(i)));
    out += special ? `\\${c}` : c;
  }
  return out;
}

function codeSpan(text) {
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) || []).map((m) => m.length)) + 1);
  const pad = /^`|`$|^ .*[^ ].* $/.test(text) ? ' ' : '';
  return fence + pad + text + pad + fence;
}

function inline(ops, image) {
  // Formatting may not begin or end with a space in Markdown, so spaces at the
  // edges only keep the formatting that both of their neighbors have.
  const segs = [];
  for (const { insert, attributes: a = {} } of ops) {
    const marks = new Map(MARKS.filter((m) => a[m]).map((m) => [m, a[m]]));
    if (typeof insert !== 'string') {
      if (insert && typeof insert.image === 'string') segs.push({ image: insert.image, marks: new Map() });
    } else if (marks.has('code')) {
      const last = segs[segs.length - 1];
      if (last && last.code && last.marks.size === marks.size && [...marks].every(([m, v]) => last.marks.get(m) === v)) last.text += insert;
      else segs.push({ text: insert, marks, code: true });
    }
    else {
      const [, lead, core, trail] = /^(\s*)([^]*?)(\s*)$/.exec(insert);
      if (lead) segs.push({ text: lead, space: true });
      if (core) segs.push({ text: core, marks });
      if (trail) segs.push({ text: trail, space: true });
    }
  }
  segs.forEach((s, i) => {
    if (!s.space) return;
    const before = (segs[i - 1] && segs[i - 1].marks) || new Map();
    let j = i + 1;
    while (segs[j] && segs[j].space) j++;
    const after = (segs[j] && segs[j].marks) || new Map();
    s.marks = new Map([...before].filter(([m, v]) => m !== 'code' && after.get(m) === v));
  });

  const out = []; // strings, and { italic } for marks whose sign depends on what is next to them
  const open = [];
  const italics = [];
  const sign = { bold: ['**', '**'], strike: ['~~', '~~'], underline: ['<u>', '</u>'] };
  const close = () => {
    const { mark, value, token } = open.pop();
    if (mark === 'link') out.push(`](${/[\s()<>]/.test(value) ? `<${value.replace(/[<>\n]/g, encodeURIComponent)}>` : value})`);
    else if (mark === 'italic') {
      token.end = out.length;
      out.push('');
    } else out.push(sign[mark][1]);
  };
  const sync = (marks, space) => {
    const keep = open.findIndex(({ mark, value }) => marks.get(mark) !== value);
    while (keep >= 0 && open.length > keep) close();
    if (space) return; // nothing may open just before a space
    for (const [mark, value] of marks) {
      if (mark === 'code' || open.some((o) => o.mark === mark)) continue;
      const entry = { mark, value };
      if (mark === 'link') out.push('[');
      else if (mark === 'italic') {
        entry.token = { start: out.length };
        italics.push(entry.token);
        out.push('');
      } else out.push(sign[mark][0]);
      open.push(entry);
    }
  };
  segs.forEach((s, i) => {
    sync(s.marks, s.space);
    const next = segs[i + 1];
    if (s.image) out.push(`![](${image(s.image)})`);
    else if (s.marks.has('code')) out.push(codeSpan(s.text));
    else {
      const prev = segs[i - 1];
      out.push(escape(s.text, prev && prev.text ? prev.text.slice(-1) : '', next && next.text ? next.text[0] : '', { inLink: s.marks.has('link'), beforeLink: !!next && next.marks.has('link') }));
    }
  });
  sync(new Map());
  for (const { start, end } of italics) {
    const before = out.slice(0, start).join('').slice(-1);
    const after = out.slice(end + 1).join('')[0];
    [out[start], out[end]] = word(before) || word(after) ? ['<em>', '</em>'] : ['_', '_'];
  }
  return out.join('');
}

/**
 * Lines as Markdown text. `image(dataUrl)` returns the address to write for a
 * picture. Formatting Markdown has no notation for (colors, for example) is
 * left out; `mergeEdit` keeps it on lines that were not edited elsewhere.
 */
function toMarkdown(lines, image = () => '') {
  const out = [];
  let counters = [];
  let code = null;
  const endCode = () => {
    if (!code) return;
    const fence = '`'.repeat(Math.max(2, ...code.map((l) => /^\s*(`*)/.exec(l)[1].length)) + 1);
    out.push(fence, ...code, fence);
    code = null;
  };
  for (const { ops, attrs } of lines) {
    if (attrs['code-block']) {
      code = code || [];
      code.push(ops.map((op) => (typeof op.insert === 'string' ? op.insert : '')).join(''));
      counters = [];
      continue;
    }
    endCode();
    const text = inline(ops, image);
    const indent = Math.max(0, Math.min(8, Number(attrs.indent) || 0));
    if (attrs.list) {
      counters.length = Math.min(counters.length, indent + 1);
      if (attrs.list === 'ordered') counters[indent] = (counters[indent] || 0) + 1;
      else counters[indent] = 0;
      const bullet = { ordered: `${counters[indent]}.`, checked: '- [x]', unchecked: '- [ ]' }[attrs.list] || '-';
      out.push(`${'\t'.repeat(indent)}${bullet} ${bullet === '-' ? text.replace(/^\[(?=[ xX]\]( |$))/, '\\[') : text}`);
      continue;
    }
    counters = [];
    if (attrs.header) out.push(`${'#'.repeat(Math.max(1, Math.min(6, Number(attrs.header) || 1)))} ${text}`);
    else if (attrs.blockquote) out.push(`> ${text}`);
    else out.push(text.replace(/^(\s*)(#{1,6}(?= |$)|[-+](?= |$)|>)/, '$1\\$2').replace(/^(\s*\d{1,9})(?=[.)]( |$))/, '$1\\'));
  }
  endCode();
  return out.join('\n');
}

// ----------------------------------------------------------------- reading

/** Position of `delim` after `from`, skipping escaped characters and code; -1 if there is none. */
function find(s, from, delim) {
  for (let i = from; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s.startsWith(delim, i)) {
      // "a***" closes bold with the last two stars when looking for "**".
      if (delim[0] !== '*' || s[i + delim.length] !== '*' || s[i + delim.length + 1] === '*') return i;
    } else if (s[i] === '`') {
      const run = /^`+/.exec(s.slice(i))[0];
      const end = closeCode(s, i + run.length, run.length);
      i = end < 0 ? i + run.length - 1 : end + run.length - 1;
    }
  }
  return -1;
}

function closeCode(s, from, length) {
  const runs = /`+/g;
  runs.lastIndex = from;
  for (let m = runs.exec(s); m; m = runs.exec(s)) if (m[0].length === length) return m.index;
  return -1;
}

const TAGS = { u: 'underline', em: 'italic', i: 'italic', strong: 'bold', b: 'bold', s: 'strike', del: 'strike' };
const SIGNS = [['***', ['bold', 'italic']], ['___', ['bold', 'italic']], ['**', ['bold']], ['__', ['bold']], ['~~', ['strike']], ['*', ['italic']], ['_', ['italic']]];

function address(s, from) {
  const m = /^(?:<([^<>\n]*)>|((?:[^\s()\\]|\([^\s()]*\))*))(?:\s+"[^"]*")?\)/.exec(s.slice(from));
  return m && { url: m[1] !== undefined ? m[1] : m[2], end: from + m[0].length };
}

function readInline(s, attributes = {}, out = [], depth = 0) {
  let text = '';
  const flush = () => {
    if (text) out.push(Object.keys(attributes).length ? { insert: text, attributes } : { insert: text });
    text = '';
  };
  const nested = (inner, extra) => {
    flush();
    readInline(inner, { ...attributes, ...extra }, out, depth + 1);
  };
  let i = 0;
  scan: while (i < s.length) {
    const c = s[i];
    if (c === '\\' && /[!-/:-@[-`{-~]/.test(s[i + 1] || '')) {
      text += s[i + 1];
      i += 2;
      continue;
    }
    if (c === '`') {
      const n = /^`+/.exec(s.slice(i))[0].length;
      const end = closeCode(s, i + n, n);
      if (end > 0) {
        let code = s.slice(i + n, end);
        if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);
        flush();
        out.push({ insert: code, attributes: { ...attributes, code: true } });
        i = end + n;
      } else {
        text += s.slice(i, i + n);
        i += n;
      }
      continue;
    }
    if (depth < 20) {
      if (c === '[' || (c === '!' && s[i + 1] === '[')) {
        const start = c === '!' ? i + 2 : i + 1;
        const end = find(s, start, ']');
        const inner = find(s, start, '[');
        const to = end >= 0 && s[end + 1] === '(' && !(inner >= 0 && inner < end) && address(s, end + 2);
        if (to && c === '!') {
          flush();
          out.push({ insert: { image: to.url }, alt: s.slice(start, end) });
          i = to.end;
          continue;
        }
        if (to && to.url && end > start && !attributes.link) {
          nested(s.slice(start, end), { link: to.url });
          i = to.end;
          continue;
        }
      }
      if (c === '<') {
        const tag = /^<(u|em|i|b|strong|s|del)>/i.exec(s.slice(i));
        const close = tag && `</${tag[1]}>`;
        const end = tag ? find(s, i + tag[0].length, close) : -1;
        if (end >= 0) {
          nested(s.slice(i + tag[0].length, end), { [TAGS[tag[1].toLowerCase()]]: true });
          i = end + close.length;
          continue;
        }
      }
      if (c === '*' || c === '_' || c === '~') {
        for (const [sign, marks] of SIGNS) {
          if (!s.startsWith(sign, i) || !/\S/.test(s[i + sign.length] || '')) continue;
          if (c === '_' && word(s[i - 1])) continue;
          let end = find(s, i + sign.length, sign);
          while (end >= 0 && (/\s/.test(s[end - 1]) || end === i + sign.length || (c === '_' && word(s[end + sign.length])))) end = find(s, end + 1, sign);
          if (end < 0) continue;
          nested(s.slice(i + sign.length, end), Object.fromEntries(marks.map((m) => [m, true])));
          i = end + sign.length;
          continue scan;
        }
      }
    }
    text += c;
    i += 1;
  }
  flush();
  return out;
}

/** Markdown text as lines. Pictures keep their address: { insert: { image: 'attachments/x.png' }, alt }. */
function fromMarkdown(text) {
  const lines = [];
  const src = String(text).split('\n');
  let widths = []; // the indentation of the lists we are in
  for (let n = 0; n < src.length; n++) {
    const s = src[n];
    const fence = /^\s*(`{3,}|~{3,})([^`]*)$/.exec(s);
    if (fence) {
      widths = [];
      const end = new RegExp(`^\\s*${fence[1][0]}{${fence[1].length},}\\s*$`);
      const first = n;
      for (n += 1; n < src.length && !end.test(src[n]); n++) lines.push({ ops: src[n] ? [{ insert: src[n] }] : [], attrs: { 'code-block': true } });
      if (n === first + 1) lines.push({ ops: [], attrs: { 'code-block': true } });
      continue;
    }
    const item = /^([ \t]*)(?:([-*+])|\d{1,9}[.)])(?: (.*)|$)/.exec(s);
    if (item) {
      let indent;
      if (!item[1].includes(' ')) {
        indent = Math.min(8, item[1].length);
        widths = Array.from({ length: indent + 1 }, (_, i) => i * 4);
      } else {
        const width = item[1].replace(/\t/g, '    ').length;
        while (widths.length && widths[widths.length - 1] > width) widths.pop();
        if (!widths.length || width >= widths[widths.length - 1] + 2) widths.push(width);
        indent = Math.min(8, widths.length - 1);
      }
      const task = item[2] && /^\[([ xX])\](?: (.*)|$)/.exec(item[3] || '');
      const list = task ? (task[1] === ' ' ? 'unchecked' : 'checked') : item[2] ? 'bullet' : 'ordered';
      lines.push({ ops: readInline((task ? task[2] : item[3]) || ''), attrs: indent ? { list, indent } : { list } });
      continue;
    }
    widths = [];
    const header = /^(#{1,6})(?: (.*)|$)/.exec(s);
    const quote = /^> ?(.*)$/.exec(s);
    if (header) lines.push({ ops: readInline(header[2] || ''), attrs: { header: header[1].length } });
    else if (quote) lines.push({ ops: readInline(quote[1]), attrs: { blockquote: true } });
    else lines.push({ ops: readInline(s), attrs: {} });
  }
  return lines;
}

/**
 * The note's lines after `before` (the Markdown made from them) was edited into
 * `after`. Lines that were not touched stay exactly as they are in the note.
 */
function mergeEdit(lines, before, after) {
  const a = fromMarkdown(before);
  const b = fromMarkdown(after);
  if (a.length !== lines.length) return b;
  const same = (i, j) => JSON.stringify(a[i]) === JSON.stringify(b[j]);
  let head = 0;
  while (head < a.length && head < b.length && same(head, head)) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && same(a.length - 1 - tail, b.length - 1 - tail)) tail++;
  return [...lines.slice(0, head), ...b.slice(head, b.length - tail), ...lines.slice(lines.length - tail)];
}

module.exports = { toLines, toDelta, toMarkdown, fromMarkdown, mergeEdit };
