// The graph view: every note as a dot, every [[link]] as a line.

const SVG = 'http://www.w3.org/2000/svg';
const make = (name, attrs = {}) => {
  const el = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

/**
 * Places the notes: neighbors push each other away, links pull together, and
 * everything is drawn gently to the middle. Returns [{ x, y }] in node order.
 * shortcut: compares every pair of notes, fine for a few thousand; use a
 * quadtree if graphs get larger than that.
 */
export function layout(count, links) {
  // Start on a spiral, so the same notes always give the same picture.
  const p = Array.from({ length: count }, (_, i) => {
    const r = 30 * Math.sqrt(i + 0.5);
    return { x: r * Math.cos(i * 2.4), y: r * Math.sin(i * 2.4), vx: 0, vy: 0 };
  });
  const rounds = Math.max(30, Math.min(300, Math.round(6e7 / (count * count + 1))));
  for (let round = 0; round < rounds; round++) {
    const heat = 1 - round / rounds;
    for (let i = 0; i < count; i++) {
      const a = p[i];
      for (let j = i + 1; j < count; j++) {
        const b = p[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const apart = dx * dx + dy * dy;
        if (apart > 40000) continue; // only neighbors push, or large graphs fly apart
        const push = (900 * heat) / (apart + 50);
        a.vx += dx * push;
        a.vy += dy * push;
        b.vx -= dx * push;
        b.vy -= dy * push;
      }
      a.vx -= a.x * 0.03 * heat;
      a.vy -= a.y * 0.03 * heat;
    }
    for (const [i, j] of links) {
      const a = p[i];
      const b = p[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = Math.hypot(dx, dy) || 1;
      const pull = ((length - 80) / length) * 0.15 * heat;
      a.vx += dx * pull;
      a.vy += dy * pull;
      b.vx -= dx * pull;
      b.vy -= dy * pull;
    }
    for (const n of p) {
      const speed = Math.hypot(n.vx, n.vy);
      const limit = speed > 40 ? 40 / speed : 1;
      n.x += n.vx * limit;
      n.y += n.vy * limit;
      n.vx *= 0.6;
      n.vy *= 0.6;
    }
  }
  return p.map(({ x, y }) => ({ x, y }));
}

/** Draws the graph in `svg`. `current` is the open note's id, `onOpen(id)` runs when a dot is chosen. */
export function drawGraph(svg, { nodes, links }, { current, onOpen }) {
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const pairs = links.filter((l) => index.has(l.from) && index.has(l.to)).map((l) => [index.get(l.from), index.get(l.to)]);
  const at = layout(nodes.length, pairs);
  const near = nodes.map((_, i) => new Set([i]));
  for (const [a, b] of pairs) {
    near[a].add(b);
    near[b].add(a);
  }

  const world = make('g');
  const lines = pairs.map(([a, b]) => make('line', { x1: at[a].x, y1: at[a].y, x2: at[b].x, y2: at[b].y }));
  const dots = nodes.map((n, i) => {
    const title = n.title || 'Untitled';
    const count = near[i].size - 1;
    const r = 6 + Math.min(10, count * 1.5);
    const g = make('g', {
      class: `node${n.color ? ` c-${n.color}` : ''}${n.id === current ? ' current' : ''}${count ? '' : ' alone'}`,
      transform: `translate(${at[i].x} ${at[i].y})`,
      tabindex: 0,
      role: 'button',
      'aria-label': `${title}, ${count} linked note${count === 1 ? '' : 's'}`,
    });
    const text = make('text', { y: r + 14 });
    text.textContent = title.length > 28 ? `${title.slice(0, 27)}…` : title;
    g.append(make('circle', { r: r + 8, class: 'hit' }), make('circle', { r }), text);
    const focus = (on) => {
      svg.classList.toggle('focused', on);
      dots.forEach((d, j) => d.classList.toggle('near', on && near[i].has(j)));
      lines.forEach((l, k) => l.classList.toggle('near', on && pairs[k].includes(i)));
    };
    g.addEventListener('pointerenter', () => focus(true));
    g.addEventListener('pointerleave', () => focus(false));
    g.addEventListener('focus', () => focus(true));
    g.addEventListener('blur', () => focus(false));
    g.addEventListener('keydown', (e) => e.key === 'Enter' && onOpen(n.id));
    g.addEventListener('click', () => !moved && onOpen(n.id));
    return g;
  });
  world.append(...lines, ...dots);
  svg.replaceChildren(world);
  svg.classList.toggle('crowded', nodes.length > 80);

  // ---- moving around: drag, wheel, two fingers
  const box = svg.getBoundingClientRect();
  const xs = at.map((n) => n.x);
  const ys = at.map((n) => n.y);
  const [x0, x1, y0, y1] = nodes.length ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [0, 0, 0, 0];
  let zoom = Math.min(1.5, (box.width - 120) / (x1 - x0 + 1), (box.height - 120) / (y1 - y0 + 1));
  let x = box.width / 2 - ((x0 + x1) / 2) * zoom;
  let y = box.height / 2 - ((y0 + y1) / 2) * zoom;
  const show = () => {
    world.setAttribute('transform', `translate(${x} ${y}) scale(${zoom})`);
    svg.classList.toggle('far', zoom < 0.6);
  };
  const zoomAt = (px, py, factor) => {
    const next = Math.max(0.05, Math.min(5, zoom * factor));
    x = px - ((px - x) * next) / zoom;
    y = py - ((py - y) * next) / zoom;
    zoom = next;
    show();
  };
  show();

  const fingers = new Map();
  let moved = false;
  let start = null;
  const local = (e) => {
    const now = svg.getBoundingClientRect(); // the window may have changed size since
    return [e.clientX - now.left, e.clientY - now.top];
  };
  svg.onwheel = (e) => {
    e.preventDefault();
    zoomAt(...local(e), Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
  };
  svg.onpointerdown = (e) => {
    if (!fingers.size) {
      moved = false;
      start = local(e);
    }
    fingers.set(e.pointerId, local(e));
  };
  svg.onpointermove = (e) => {
    const before = fingers.get(e.pointerId);
    if (!before) return;
    const now = local(e);
    if (!moved && fingers.size === 1 && Math.hypot(now[0] - start[0], now[1] - start[1]) < 5) return; // still a tap
    if (!moved) svg.setPointerCapture(e.pointerId); // keep following outside the window
    moved = true;
    const other = [...fingers].find(([id]) => id !== e.pointerId);
    if (other) {
      const [ox, oy] = other[1];
      zoomAt(ox, oy, Math.hypot(now[0] - ox, now[1] - oy) / (Math.hypot(before[0] - ox, before[1] - oy) || 1));
    } else {
      x += now[0] - before[0];
      y += now[1] - before[1];
      show();
    }
    fingers.set(e.pointerId, now);
  };
  svg.onpointerup = svg.onpointercancel = (e) => fingers.delete(e.pointerId);
}
