// Two stretches of time side by side: mark one as A, drag over another, and see what differs. The rows are those of
// src/slice.js.
import { count, el, since } from './format.js';
import { back } from './detail.js';

const VIEWS = {
  apis: 'APIs',
  hosts: 'Hosts',
  requests: 'Requests',
  scripts: 'Scripts',
  functions: 'Functions',
  stacks: 'Stacks',
  cookies: 'Cookies',
};
const NAMES = {
  apis: (r) => r.api,
  hosts: (r) => r.host,
  requests: (r) => `${r.method} ${r.url}`,
  scripts: (r) => `${r.url || 'VM'} (${r.script})`,
  functions: (r) => `${r.function} ${r.url}:${r.offsets}`,
  stacks: (r) => r.stack.join(' ← '),
  cookies: (r) => `${r.name} ${r.domain}`,
};
const SIGNS = { added: '+', gone: '−', changed: '~' };

const says = ([from, to], start) => `${since(from, start, 2)}–${since(to, start, 2)}`;
const same = (a, b) => a && b && a[0] === b[0] && a[1] === b[1];
const button = (text, title, onclick) => el('button', { type: 'button', class: 'plain', title, onclick }, text);

// Beside the timeline, once a time was dragged.
export function stretchBar(app, start) {
  const { span, range, a } = app.state;
  const now = span === 'drag' ? range : null;
  return el('span', {}, ...[
    now && !same(a, now) && button('Set A', 'Remember this stretch of time, to compare another one with it', () => app.set({ a: now })),
    a && button(`A ${says(a, start)} ×`, 'Forget A', () => app.set({ a: null })),
    a && now && !same(a, now) && button('Diff A → selection', 'What the selected time has that A has not, and the other way round', () => app.compare('apis')),
  ].filter(Boolean)); // prettier-ignore
}

const text = (v) => (Array.isArray(v) ? v.join(', ') : String(v ?? ''));
function line(view, row) {
  const changed =
    row.is === 'changed'
      ? Object.keys(row.after)
          .map((k) => `${k} ${text(row.before[k])} → ${text(row.after[k])}`)
          .join('   ')
      : '';
  const name = NAMES[view](row);
  return el(
    'tr',
    {},
    el('td', { class: `is-${row.is}` }, SIGNS[row.is]),
    el('td', { class: 'cut', title: name }, name),
    el('td', { class: 'cut', title: changed }, changed),
  );
}

const MOST = 500;
export async function stretchDiff(box, view, { app, close }) {
  const { a, range: b } = app.state;
  const chips = el(
    'div',
    { class: 'chips' },
    ...Object.entries(VIEWS).map(([k, name]) =>
      el('button', { type: 'button', 'aria-pressed': String(k === view), onclick: () => app.compare(k) }, name),
    ),
  );
  const top = [back(close), el('h2', {}, `A ${says(a, app.start)} s → B ${says(b, app.start)} s`), chips];
  let lines;
  try {
    lines = await app.slice(view, [a, b]);
  } catch (e) {
    box.replaceChildren(...top, el('p', { class: 'bad' }, e.message));
    return;
  }
  if (app.state.chosen !== 'diff') return;
  const [head, ...rows] = lines
    .trimEnd()
    .split('\n')
    .map((l) => JSON.parse(l));
  box.replaceChildren(
    ...top,
    el(
      'div',
      { class: 'orders' },
      el('button', { class: 'plain', type: 'button', onclick: (e) => app.copy(lines, e.target) }, 'Copy JSONL'),
    ),
    el(
      'p',
      { class: 'soft' },
      `${count(head.added)} added  ${count(head.gone)} gone  ${count(head.changed)} changed  ${count(head.same)} the same`,
    ),
    el(
      'table',
      { class: 'stretch' },
      el('thead', {}, el('tr', {}, ...['±', 'Name', 'Fields that differ'].map((h) => el('th', {}, h)))),
      el('tbody', {}, ...rows.slice(0, MOST).map((r) => line(view, r))),
    ),
    ...(rows.length > MOST ? [el('p', { class: 'soft' }, `${count(rows.length - MOST)} more in the JSONL`)] : []),
  );
  box.scrollTop = 0;
}
