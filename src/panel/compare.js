// Two recordings side by side: only what one has and the other does not.
import { VIEWS } from './chat.js';
import { bytes, count, el, more, shortFile, textOf } from './parts.js';

const COMPARED =
  'names of APIs, their arguments and values, addresses of requests, names of cookies, scripts with an address';

const label = (r) => r.api ?? shortFile(textOf(r.data));
const soft = (text) => text && el('p', { class: 'soft' }, text);
const section = (title, ...rows) => el('section', { class: 'lines' }, el('h2', {}, title), ...rows);

function names({ total, items }, nameOf) {
  if (!total) return el('span', { class: 'soft' }, 'nothing');
  return [...items.map((r) => el('div', { class: 'cut', title: nameOf(r) }, nameOf(r))), more(total, items.length)];
}
const differ = (x) => x.only_in_a.total + x.only_in_b.total > 0;
function part(title, x, nameOf = label) {
  if (!differ(x)) return undefined;
  const both = x.in_both !== undefined && el('span', { class: 'soft' }, ` · ${count(x.in_both)} in both`);
  const sides = [x.only_in_a, x.only_in_b].map((only) => el('div', {}, names(only, nameOf)));
  return section([title, both], el('div', { class: 'two' }, sides));
}

function side(name, x) {
  const { reads, requests, sent } = x.totals;
  const totals = `${count(reads)} API calls, ${count(requests)} requests, ${bytes(sent)} sent`;
  const site = ` ${shortFile(textOf(x.sites[0]))}`;
  return el('div', { class: 'cut' }, el('b', {}, name), site, el('br'), el('span', { class: 'soft' }, totals));
}

// The arguments come as the text of a list, which is cut when it is long.
function argumentsOf({ asked }) {
  try {
    return JSON.parse(asked.value).join(', ');
  } catch {
    return asked?.value.replace(/^\[/, '') ?? '';
  }
}
// What storage was asked for is not told, so the event says where to look.
const question = (r) => (r.asked ? `${r.api}(${argumentsOf(r)})` : `${r.api}, event ${r.event}`);
const nameOfValue = (r) => (r.asked ? question(r) : r.api);
const cell = (tag, text) => el(tag, { class: 'cut', title: text }, text);
const valueRow = (r) =>
  el('div', { class: 'three' }, cell('span', nameOfValue(r)), ...r.data.values.map((v) => cell('code', v)));
const sizeRow = (r) =>
  el(
    'div',
    { class: 'three' },
    cell('span', label(r)),
    ...r.sizes.map((n) => el('span', { class: 'num' }, n === null ? 'nothing' : bytes(n))),
  );

// What was left out of the comparison: without it nobody can tell "the same" from "not looked at".
function limits({ a, b, reads, other_browser: browser, note }) {
  const { left_out: left, left_out_are: which, note: about } = reads.other_values;
  return [
    ...[a, b].map((x, n) => x.left_out && `${'AB'[n]}: ${count(x.left_out)} left out, ${x.left_out_are}`),
    left && `Values left out: ${count(left)} ${which}`,
    about,
    textOf(browser),
    note,
  ].map(soft);
}

VIEWS.compare = (shown) => {
  const { a, b, reads, requests, stores, scripts } = shown;
  const { other_values: values, other_questions: questions } = reads;
  const { changed } = scripts;
  const isAlike = ![reads, questions, requests, stores, scripts].some(differ) && !values.total && !changed.total;
  return [
    el('div', { class: 'two' }, side('A', a), side('B', b)),
    isAlike && soft(`No difference in what was compared: ${COMPARED}`),
    part('API', reads),
    part('Same API, other arguments', questions, question),
    values.total > 0 &&
      section('Same API, different value', values.items.map(valueRow), more(values.total, values.items.length)),
    part('Requests', requests),
    part('Cookies', stores),
    part('Scripts', scripts),
    changed.total > 0 &&
      section('Changed scripts', changed.items.map(sizeRow), more(changed.total, changed.items.length)),
    ...limits(shown),
  ];
};
