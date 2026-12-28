// Two recordings side by side: only what one has and the other does not.
import { VIEWS } from './chat.js';
import { bytes, count, el, shortFile, textOf } from './parts.js';

const label = (r) => r.api ?? shortFile(textOf(r.data));
const names = (list) => (list.total ? [...list.items.map((r) => el('div', { class: 'cut', title: label(r) }, label(r))), list.total > list.items.length && el('div', { class: 'soft' }, `and ${list.total - list.items.length} more`)] : el('span', { class: 'soft' }, 'nothing'));
const part = (title, { only_in_a: a, only_in_b: b, in_both: both }) => a.total + b.total > 0 && el('section', { class: 'lines' }, el('h2', {}, title, el('span', { class: 'soft' }, ` · ${count(both)} in both`)), el('div', { class: 'two' }, el('div', {}, names(a)), el('div', {}, names(b))));
const side = (name, x) => el('div', { class: 'cut' }, el('b', {}, name), ` ${shortFile(textOf(x.sites[0]))}`, el('br'), el('span', { class: 'soft' }, `${count(x.totals.reads)} readings, ${count(x.totals.requests)} requests, ${bytes(x.totals.sent)} sent`));

const differ = (x) => x.only_in_a.total + x.only_in_b.total > 0;

VIEWS.compare = ({ a, b, reads, requests, stores, scripts }) => {
  const values = reads.other_values;
  return [
    el('div', { class: 'two' }, side('A', a), side('B', b)),
    ![reads, requests, stores, scripts].some(differ) && !values.total && !scripts.changed.total && el('p', { class: 'soft' }, 'Nothing that is only in one of them.'),
    part('Only one of them reads', reads),
    values.total > 0 && el('section', { class: 'lines' }, el('h2', {}, 'Both read, with another value'), values.items.map((r) => el('div', { class: 'three' }, el('span', { class: 'cut', title: r.api }, r.api), ...r.data.values.map((v) => el('code', { class: 'cut', title: v }, v))))),
    part('Only one of them asks', requests),
    part('Only one of them stores', stores),
    part('Only one of them runs', scripts),
    scripts.changed.total > 0 && el('section', { class: 'lines' }, el('h2', {}, 'Scripts that changed'), scripts.changed.items.map((r) => el('div', { class: 'three' }, el('span', { class: 'cut' }, label(r)), ...r.sizes.map((n) => el('span', { class: 'num' }, bytes(n)))))),
  ];
};
