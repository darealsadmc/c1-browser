// One text, and every place of the recording that holds it. The work is in src/search.js, here are field and table.
import { fileOf, count, el, fnOf, opOf, plural, since, spot, targetOf } from './format.js';
import { grid } from './grid.js';
import { viewBar } from './views.js';

const GROUPS = {
  code: 'Code',
  readings: 'API',
  requests: 'Network',
  messages: 'Messages',
  cookies: 'Cookies',
  wasm_calls: 'WASM',
};
const KIND = { readings: 'take', requests: 'send', messages: 'message', cookies: 'store', wasm_calls: 'wasm' };
const WAYS = {
  read: 'A browser API gave it to the page',
  packed: 'A browser function made it out of what the page gave it',
  server: 'Came with the answer of a server',
  message: 'Came with a message from another window, frame, worker or connection',
  module: 'Came out of a WASM module',
  used: 'The page had it already',
};
const HOW = { 'as it is': 'whole', 'inside a longer text': 'part', 'inside bytes': 'bytes' };
const HINT = 'text  /pattern/  hex:0061736d';
const MANY = 1000; // Beyond that src/wanted.js stops counting in one text

/** Where the search stopped before the end, in a few words, or ''. */
export function limitsOf({ rows, total }) {
  const listed = Map.groupBy(rows.filter((r) => r.group === 'code'), (r) => r.who.script); // prettier-ignore
  const cut = [...listed.values()].filter((own) => own[0].count > own.length);
  const all = Object.values(total).reduce((n, x) => n + x, 0);
  return [
    all > rows.length && `the first ${count(rows.length)} of ${count(all)} rows`,
    cut.length > 0 && `${plural(cut.length, 'script')} with only the first ${count(Math.max(...cut.map((own) => own.length)))} places listed`,
    cut.some(([r]) => r.count >= MANY) && `at most ${count(MANY)} counted in one text`,
  ].filter(Boolean).join('  '); // prettier-ignore
}

// The found part of what is around it. A pattern is not looked for again: the text around it says enough.
function marked(text = '', { asked, exact, before }) {
  const inLine = (words) => words.replace(/[\t\r\n]/g, ' '); // Every letter keeps its place
  const near = inLine(text);
  const wanted = inLine(asked.replace(/^hex:/, ''));
  const at = exact ? near.indexOf(wanted) : near.toLowerCase().indexOf(wanted.toLowerCase());
  if (!wanted || at < 0) return near;
  const lead = near.slice(Math.max(0, at - before), at);
  return el(
    'span',
    {},
    `${at > before ? '…' : ''}${lead}`,
    el('mark', {}, near.slice(at, at + wanted.length)),
    near.slice(at + wanted.length),
  );
}

const targetIn = (r, item) => (r.group === 'code' ? fileOf(r.who) : targetOf(item));
const whereIn = (r) => [r.where, r.field].filter(Boolean).join(' ');
const callerOf = (r, item) => (r.group === 'code' ? r.who : item?.who);

function columnsOf(app, { asked, exact }) {
  const item = (r) => app.item(r.id);
  const isNarrow = app.room < 500;
  return [
    {
      key: 't',
      title: 't (s)',
      width: isNarrow ? '52px' : '76px',
      num: true,
      soft: true,
      value: (r) => r.at,
      text: (r) => since(r.at, app.start, isNarrow ? 2 : 4),
    },
    {
      key: 'way',
      title: 'Way in',
      about: 'How the page got it there. "first" is the earliest place that had it as a value',
      width: '92px',
      from: 640,
      value: (r) => r.way ?? '',
      text: (r) => `${r.way ?? ''}${r.isFirst ? ' first' : ''}`,
      cell: (r) =>
        el(
          'span',
          { title: WAYS[r.way], class: r.isFirst ? 'first' : r.way === 'used' && 'soft' },
          `${r.way ?? ''}${r.isFirst ? '  first' : ''}`,
        ),
    },
    {
      key: 'op',
      title: 'Op',
      width: '78px',
      value: (r) => (r.group === 'code' ? 'source' : opOf(item(r))),
      cell: (r) => el('span', {}, el('span', { class: 'dot' }), r.group === 'code' ? 'source' : opOf(item(r))),
    },
    { key: 'target', title: 'Target', width: 'minmax(0, 1fr)', value: (r) => targetIn(r, item(r)) },
    {
      key: 'where',
      title: 'Where',
      about: 'Part of the call or request, and the way through what it was packed in',
      width: 'minmax(0, 150px)',
      from: 560,
      soft: true,
      value: whereIn,
      text: (r) => `${whereIn(r)}${r.places > 1 ? ` +${r.places - 1}` : ''}`,
    },
    {
      key: 'how',
      title: 'As',
      about: 'whole: nothing else in it. part: inside something longer. Or the digest or packing it stands there as',
      width: '70px',
      from: 900,
      soft: true,
      value: (r) => HOW[r.how] ?? r.how ?? '',
    },
    {
      key: 'near',
      title: 'Around it',
      width: 'minmax(0, 2fr)',
      value: (r) => r.near ?? '',
      cell: (r) => marked(r.near, { asked, exact, before: app.room < 1000 ? 6 : 40 }),
    },
    {
      key: 'times',
      title: '×',
      about: 'The same line of code with the same thing, or other scripts with the same text',
      width: '40px',
      num: true,
      from: 640,
      value: (r) => (r.times ?? 1) + (r.copies ?? 0),
      text: (r) => (r.times > 1 || r.copies ? count((r.times ?? 1) + (r.copies ?? 0)) : ''),
    },
    {
      key: 'src',
      title: 'Location',
      width: 'minmax(0, 200px)',
      from: 760,
      soft: true,
      value: (r) => (callerOf(r, item(r)) ? spot(callerOf(r, item(r))) : ''),
    },
    {
      key: 'fn',
      title: 'Function',
      width: 'minmax(0, 110px)',
      soft: true,
      extra: true,
      value: (r) => (r.id && item(r)?.who ? fnOf(item(r).who) : ''),
    },
  ];
}

// question: { text, exact, group }, found: the last answer or null, state: { isAsking, done, error }
// Gives the elements of the view.
export function searchView(app, question, found, { isAsking, done, error }) {
  const { text, exact, group } = question;
  const set = (more) => app.search({ ...question, ...more });
  const total = found?.total ?? {};
  const rows = (found?.rows ?? []).filter((r) => !group || r.group === group);
  const choices = found && [
    ['All', !group, () => set({ group: '' }), Object.values(total).reduce((n, x) => n + x, 0)],
    ...Object.entries(GROUPS)
      .filter(([key]) => total[key])
      .map(([key, title]) => [title, group === key, () => set({ group: key }), total[key]]),
  ];
  const isLate = isAsking && `searching ${Math.round((done ?? 0) * 100)} %`;
  const facts = error || isLate || (found ? limitsOf(found) : '');
  const field = el('input', {
    type: 'search',
    id: 'everywhere',
    placeholder: HINT,
    title: 'Ctrl+Shift+F. Sees through base64, percent signs, JSON, gzip and digests in what was sent',
    'aria-label': 'Search the recording',
    spellcheck: 'false',
    autocomplete: 'off',
    oninput: (e) => set({ text: e.target.value, group: '' }),
  });
  const letters = el(
    'button',
    {
      type: 'button',
      class: 'plain',
      title: 'Tell upper and lower case apart',
      'aria-pressed': String(!!exact),
      onclick: () => set({ exact: !exact }),
    },
    'Aa',
  );
  return [
    el('div', { class: 'everywhere', 'data-key': 'field' }, field, letters),
    viewBar(app, 'search', choices || null, facts),
    text
      ? grid(app, 'search', {
          rows,
          empty: isAsking ? '' : error || (found ? 'Nowhere in what was recorded' : ''),
          sort: ['t', false],
          attributes: (r) => ({
            'data-kind': KIND[r.group],
            ...(r.id
              ? { 'data-id': r.id, chosen: app.state.chosen === r.id }
              : { 'data-code': `${r.who.script}:${r.offset}` }),
          }),
          columns: columnsOf(app, { asked: text, exact }),
        })
      : el('div', { class: 'empty', 'data-key': 'empty' }),
  ];
}
