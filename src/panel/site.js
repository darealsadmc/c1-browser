// What one site does: numbers, activity, and lists whose rows open.
import { again, explain, shown, VIEWS } from './chat.js';
import { bytes, count, el, millis, more, NAMES, shortFile, textOf, tile } from './parts.js';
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
    const height = Math.max(2, (n / most) * 19);
    for (const [k, v] of Object.entries({ x: i * 10 + 1, y: 20 - height, width: 8, height, fill: `var(--${kind})` }))
      bar.setAttribute(k, v);
    const title = document.createElementNS(svg.namespaceURI, 'title');
    title.textContent = `${kind === 'run' ? millis(n) : count(n)} at ${((i / counts.length) * shown.seconds).toFixed(1)} s`;
    bar.append(title);
    svg.append(bar);
  });
  return el('div', { class: 'lane' }, el('span', { class: 'soft' }, NAMES[kind]), svg);
}

function list(title, color, rows, total) {
  const most = Math.max(...rows.map((r) => r.weight), 1);
  return el(
    'section',
    {},
    el('h2', {}, title),
    rows.length
      ? rows.map(({ name, label, value, weight, row }) =>
          el(
            'button',
            {
              class: 'row',
              type: 'button',
              title: name,
              'aria-expanded': String(shown.row === row && textOf(shown.name) === name),
              onclick: () => again({ row, name }),
            },
            el('span', { class: 'cut' }, label ?? name),
            el('span', { class: 'soft num' }, value),
            el('i', { style: `width:${Math.max(1, (weight / most) * 60)}%;background:var(--${color})` }),
          ),
        )
      : el('p', { class: 'soft' }, 'none'),
    more(total, rows.length),
  );
}

function opened() {
  if (!shown.lines) return undefined;
  const { events, lines } = shown;
  const isPart = events > lines.length;
  return el(
    'section',
    { class: 'lines' },
    el(
      'header',
      {},
      el('b', { class: 'cut' }, shortFile(textOf(shown.name))),
      isPart && el('span', { class: 'soft num' }, `last ${count(lines.length)} of ${count(events)}`),
      el('button', { class: 'plain', type: 'button', onclick: () => again({}) }, 'Close'),
    ),
    lines.map(({ event, seconds, data, who }) =>
      el(
        'div',
        { class: 'line' },
        el('span', { class: 'soft num' }, `${seconds} s`),
        el(
          'div',
          { class: 'cut' },
          el(
            'code',
            { title: textOf(data.value) },
            `${textOf(data.name)}${data.value ? ` = ${textOf(data.value)}` : ''}`,
          ),
          el('br'),
          el('span', { class: 'soft' }, textOf(who)),
        ),
        el('button', { class: 'plain', type: 'button', onclick: () => explain(event) }, 'Explain'),
      ),
    ),
  );
}

VIEWS.site = () => {
  const { totals: t, total, pages, activity, reads, hosts, scripts, live, seconds } = shown;
  return [
    el(
      'header',
      {},
      pages.length > 1
        ? el(
            'select',
            { 'aria-label': 'Page', onchange: (e) => again({ page: Number(e.target.value) }) },
            pages.map((p) =>
              el('option', { value: p.page, ...(p.page === shown.page && { selected: '' }) }, textOf(p.site)),
            ),
          )
        : el('b', { class: 'cut' }, textOf(shown.site)),
      live && el('button', { class: 'plain', type: 'button', onclick: () => again({}) }, 'Refresh'),
    ),
    el(
      'dl',
      { class: 'tiles' },
      tile('api calls', count(t.reads)),
      tile('req', count(t.requests)),
      tile('hosts', count(t.hosts)),
      tile('up', bytes(t.sent)),
      tile('cookies', count(t.stores)),
      tile('cpu', millis(t.ms)),
    ),
    el('section', {}, el('h2', {}, `Activity, ${seconds} s`), activity.map(lane)),
    el(
      'div',
      { class: 'lists' },
      list(
        'API surface',
        'take',
        reads.map((r) => ({ name: r.group, value: count(r.count), weight: r.count, row: 'reads' })),
        total.reads,
      ),
      list(
        'Hosts by upload',
        'send',
        hosts.map((h) => ({
          name: textOf(h.host),
          value: h.sent ? `${bytes(h.sent)} up` : `${count(h.count)} req`,
          weight: h.sent,
          row: 'host',
        })),
        total.hosts,
      ),
      list(
        'Scripts by CPU',
        'run',
        scripts.map((s) => ({
          name: textOf(s.script),
          label: shortFile(textOf(s.script)),
          value: millis(s.ms),
          weight: s.ms,
          row: 'script',
        })),
        total.scripts,
      ),
    ),
    opened(),
  ];
};
