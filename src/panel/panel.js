// The panel in a chat. It talks to the chat by messages, as the MCP Apps extension describes, and loads nothing from anywhere.
//
// Everything a site wrote is shown as text and never becomes markup. What the panel says to the model on somebody's behalf holds only
// numbers: a site must not be able to put words into the mouth of the person.
const $ = (id) => document.getElementById(id);
const NAMES = { run: 'Script time', take: 'Readings', send: 'Requests', store: 'Cookies', message: 'Messages' };
const textOf = (x) => (typeof x === 'string' ? x : x?.text ?? x?.url ?? x?.name ?? '');
const count = (n) => (n < 10000 ? n.toLocaleString('en') : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n));
const bytes = (n) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1e3).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`);
const millis = (n) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, v] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), v);
    else if (v !== undefined) node.setAttribute(key, v);
  }
  node.append(...children.flat().filter((c) => c !== undefined && c !== null && c !== false));
  return node;
}

// ---- The chat ----
let asked = 0;
const waiting = new Map();
const say = (message) => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
const ask = (method, params) => new Promise((yes, no) => {
  waiting.set(++asked, { yes, no });
  say({ id: asked, method, params });
});
let shown = null;
let given = {};

function dress({ theme, styles } = {}) {
  if (theme) document.documentElement.style.colorScheme = theme;
  for (const [name, v] of Object.entries(styles?.variables ?? {})) if (name.startsWith('--') && v) document.documentElement.style.setProperty(name, v);
}
const heard = {
  'ui/notifications/tool-input': (p) => { given = p.arguments ?? {}; },
  'ui/notifications/tool-result': (p) => take(p),
  'ui/notifications/tool-cancelled': () => tell('This was cancelled.'),
  'ui/notifications/host-context-changed': dress,
};
addEventListener('message', ({ source, data: m }) => {
  if (source !== parent || m?.jsonrpc !== '2.0') return;
  if (m.method) {
    heard[m.method]?.(m.params ?? {});
    if (m.id !== undefined) say({ id: m.id, result: {} });
    return;
  }
  const call = waiting.get(m.id);
  waiting.delete(m.id);
  if (m.error) call?.no(new Error(m.error.message));
  else call?.yes(m.result);
});

function tell(text) {
  $('note').textContent = text;
  $('note').hidden = !text;
}
function take({ structuredContent, isError, content }) {
  if (isError || !structuredContent) {
    tell(isError ? 'C1 could not answer. The chat says why.' : textOf(content?.[0]) || 'There is nothing to show.');
    return;
  }
  shown = structuredContent;
  tell('');
  draw();
}
async function again(more) {
  document.body.setAttribute('aria-busy', 'true');
  try {
    take(await ask('tools/call', { name: 'show_site', arguments: { recording: given.recording ?? 'live', page: shown?.page, ...more } }));
  } catch (e) {
    tell(e.message);
  }
  document.body.removeAttribute('aria-busy');
}
// Numbers only, see above.
const explain = (event) => ask('ui/message', {
  role: 'user', content: { type: 'text', text: `Explain event ${Number(event)} of this recording: who did it, why, and what it is for.` },
}).catch(() => tell('This chat does not take questions from a panel. Ask about the event number instead.'));

// ---- What is shown ----
const tile = (name, value) => el('div', {}, el('dt', {}, name), el('dd', { class: 'num' }, value));

function lane({ kind, counts }) {
  const most = Math.max(...counts, 1);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${counts.length * 10} 20`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${NAMES[kind]} over ${shown.seconds} seconds, most ${most} at once`);
  counts.forEach((n, i) => {
    if (!n) return;
    const bar = document.createElementNS(svg.namespaceURI, 'rect');
    const height = Math.max(2, n / most * 19);
    for (const [k, v] of Object.entries({ x: i * 10 + 1, y: 20 - height, width: 8, height, fill: `var(--${kind})` })) bar.setAttribute(k, v);
    const title = document.createElementNS(svg.namespaceURI, 'title');
    title.textContent = `${kind === 'run' ? millis(n) : count(n)} at ${(i / counts.length * shown.seconds).toFixed(1)} s`;
    bar.append(title);
    svg.append(bar);
  });
  return el('div', { class: 'lane' }, el('span', { class: 'soft' }, NAMES[kind]), svg);
}

function list(title, color, rows) {
  const most = Math.max(...rows.map((r) => r.weight), 1);
  return el('section', {}, el('h2', {}, title), rows.length ? rows.map(({ name, label, value, weight, row }) => el('button', {
    class: 'row', type: 'button', title: name, 'aria-expanded': String(shown.row === row && textOf(shown.name) === name), onclick: () => again({ row, name }),
  }, el('span', { class: 'cut' }, label ?? name), el('span', { class: 'soft num' }, value),
  el('i', { style: `width:${Math.max(1, weight / most * 60)}%;background:var(--${color})` }))) : el('p', { class: 'soft' }, 'Nothing yet'));
}

const shortFile = (url) => {
  if (!URL.canParse(url)) return url;
  const { host, pathname } = new URL(url);
  return `${pathname.split('/').at(-1) || '/'} · ${host || 'made while running'}`;
};

function opened() {
  if (!shown.lines) return undefined;
  return el('section', { class: 'lines' },
    el('header', {}, el('b', { class: 'cut' }, shortFile(textOf(shown.name))), el('button', { class: 'plain', type: 'button', onclick: () => again({}) }, 'Close')),
    shown.lines.map(({ event, seconds, data, who }) => el('div', { class: 'line' }, el('span', { class: 'soft num' }, `${seconds} s`),
      el('div', { class: 'cut' }, el('code', { title: textOf(data.value) }, `${textOf(data.name)}${data.value ? ` = ${textOf(data.value)}` : ''}`), el('br'), el('span', { class: 'soft' }, textOf(who))),
      el('button', { class: 'plain', type: 'button', onclick: () => explain(event) }, 'Ask why'))));
}

function draw() {
  const { totals: t, pages, activity, reads, hosts, scripts, live, seconds } = shown;
  $('view').replaceChildren(
    el('header', {},
      pages.length > 1
        ? el('select', { 'aria-label': 'Page', onchange: (e) => again({ page: Number(e.target.value) }) }, pages.map((p) => el('option', { value: p.page, ...(p.page === shown.page && { selected: '' }) }, textOf(p.site))))
        : el('b', { class: 'cut' }, textOf(shown.site)),
      live && el('button', { class: 'plain', type: 'button', onclick: () => again({}) }, 'Refresh')),
    el('dl', { class: 'tiles' }, tile('Readings', count(t.reads)), tile('Requests', count(t.requests)), tile('Hosts', count(t.hosts)), tile('Data sent', bytes(t.sent)), tile('Cookies', count(t.stores)), tile('Script time', millis(t.ms))),
    el('section', {}, el('h2', {}, `Activity over ${seconds} s`), activity.map(lane)),
    el('div', { class: 'lists' },
      list('What it reads about you', 'take', reads.map((r) => ({ name: r.group, value: count(r.count), weight: r.count, row: 'reads' }))),
      list('Where data goes', 'send', hosts.map((h) => ({ name: textOf(h.host), value: h.sent ? `${bytes(h.sent)} sent` : `${count(h.count)} asked`, weight: h.sent, row: 'host' }))),
      list('Which scripts work most', 'run', scripts.map((s) => ({ name: textOf(s.script), label: shortFile(textOf(s.script)), value: millis(s.ms), weight: s.ms, row: 'script' })))),
    ...[opened()].filter(Boolean),
  );
}

new ResizeObserver(() => say({ method: 'ui/notifications/size-changed', params: { width: innerWidth, height: Math.ceil(document.body.getBoundingClientRect().height) } })).observe(document.body);
const ME = { name: 'c1-browser', version: '0.1.0' };
// The extension's text calls this clientInfo, its own library appInfo.
ask('ui/initialize', { protocolVersion: '2026-01-26', appInfo: ME, clientInfo: ME, appCapabilities: { availableDisplayModes: ['inline'] } }).then(({ hostContext }) => {
  dress(hostContext);
  say({ method: 'ui/notifications/initialized' });
});
