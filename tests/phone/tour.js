// Runs inside the real phone app on a simulator or emulator (never shipped:
// .github/workflows/phones.yml adds it to a test build). It makes a few notes,
// shows the main screens and prints what the phone reports.
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);
  const say = (...a) => console.log('TOUR', ...a);
  window.addEventListener('error', (e) => say('ERROR', e.message));
  window.addEventListener('unhandledrejection', (e) => say('ERROR', String(e.reason)));
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(','); };
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
  document.body.append(probe);
  const report = async (when) => {
    const d = window.Capacitor?.Plugins?.NoteDisplay;
    const r = d ? await d.getRegions() : null;
    say(when, JSON.stringify({
      size: `${innerWidth}x${innerHeight}`, insets: getComputedStyle(probe).padding, pane: document.body.dataset.pane,
      body: document.body.className, regions: r,
      shown: [...document.querySelectorAll('.topbar, #list-pane, #editor-pane, #transcript, .actions')].filter((e) => e.offsetParent).map((e) => `${e.id || e.className}:${box(e)}`),
      wide: document.documentElement.scrollWidth - innerWidth,
    }));
  };
  while (!document.body.dataset.pane || !window.api) await wait(200);
  await wait(1500);
  if (!(await window.api.notes.list({ query: '', filter: 'all' })).length) {
    const add = async (title, lines, extra = {}) => {
      const n = await window.api.notes.create({ title });
      await window.api.notes.update(n.id, { content: { ops: lines.flatMap(([t, a]) => [{ insert: t }, { insert: '\n', attributes: a }]) }, text: lines.map((l) => l[0]).join('\n'), ...extra });
    };
    await add('Lisbon in May', [['Four nights, stay near Graca.'], ['Renew passport', { list: 'unchecked' }], ['Book the tile museum', { list: 'checked' }]], { color: 'sky', tags: ['planning'] });
    await add('Habit app idea', [['One screen that answers a single question: did I do the thing today?']], { color: 'mint' });
    await add('Hardware store', [['Painter\'s tape', { list: 'checked' }], ['Deck screws', { list: 'unchecked' }]], { color: 'butter', pinned: true });
    await add('Kitchen remodel', [['Move the sink under the window. See [[Hardware store]].'], ['Decided', { header: 2 }], ['White oak fronts, quartz counters.']], { color: 'lilac', pinned: true });
    location.reload();
    return;
  }
  window.addEventListener('resize', () => setTimeout(() => report('resized'), 700));
  const step = async (name) => { await wait(900); await report(name); say('SHOT', name); await wait(3500); };
  await step('list');
  $('btn-menu').click(); await step('menu');
  if (document.body.dataset.pane === 'menu') $('btn-close-menu').click();
  await wait(300);
  [...document.querySelectorAll('#note-list .name')].find((e) => e.textContent === 'Kitchen remodel').click();
  await step('note');
  say('READY');
  new MutationObserver(() => say(`went to ${document.body.dataset.pane}`)).observe(document.body, { attributeFilter: ['data-pane'] });
})();
