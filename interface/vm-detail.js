// One value of a VM at one step: what made it, what became of it, and all it was.
import { count, el, plural } from './format.js';
import { does } from './syntax.js';
import { treeOf } from './value-tree.js';

const SHOWN = 200;
const INDENT = 14; // Pixels for each branch, as in style.css
const button = (text, onclick, more = {}) => el('button', { class: 'plain', type: 'button', onclick, ...more }, text);
const section = (title, note, ...rows) =>
  rows.length ? [el('h3', {}, title, note && el('span', { class: 'soft' }, ` ${note}`)), el('ol', { class: 'plainlist vm-list' }, ...rows)] : []; // prettier-ignore
const least = (all, isCut) => `${isCut ? '≥' : ''}${count(all)}`;

const KINDS = {
  reading: 'Readings of the browser',
  input: 'There from the beginning',
  constant: 'Constants of the program',
  outside: 'Changed outside of the VM',
  unknown: 'Not known',
};

export async function vmValueDetail(box, slot, { n, tracer, app, close }) {
  const name = `value ${slot}`;
  const step = (at, ...text) =>
    el(
      'li',
      {},
      button(`@${at}`, () => tracer.go(at), { title: `Go to step ${count(at)}` }),
      ' ',
      ...text,
    );
  const fill = (...parts) => {
    if (app.state.chosen === name) box.replaceChildren(head, ...parts.filter(Boolean));
  };
  const title = el('h2', {}, slot);
  const head = el('div', { class: 'detail-head' }, button('Close', close), title);
  fill(el('p', { class: 'soft' }, 'Following the value…'));

  const isArgument = slot.startsWith('argument');
  const [value, origin, uses] = await Promise.all([
    isArgument ? {} : tracer.ask('value', { slot, n }),
    tracer.ask('origin', { slot, n }),
    isArgument ? {} : tracer.ask('uses', { slot, n }),
  ]);
  const facts = el('dl', {});
  const fact = (key, ...text) => facts.append(el('dt', {}, key), el('dd', {}, ...text));
  const go = (at) => button(`step ${count(at)}`, () => tracer.go(at));
  if (value.error) fact('Value', value.error);
  if (value.name) {
    title.textContent = value.name;
    fact('At step', go(n));
    fact('Value', ...does(value.value));
    fact('Slot', `${value.slot}  ${value.role}`);
    fact('Written by', value.written_by === null ? 'there from the beginning' : go(value.written_by));
    fact('Next change', value.next_change < 0 ? 'none' : go(value.next_change));
  } else fact('Given at', go(n));

  const { ends = [], made = [], all = { made: 0 } } = origin;
  const endRows = (kind) => {
    const those = ends.filter((e) => e.kind === kind && !(kind === 'constant' && e.how === 'choice'));
    const groups = Map.groupBy(those, (e) => `${e.name ? `${e.name} = ` : ''}${e.value}`);
    return [...groups].map(
      ([text, list]) =>
      step(Math.min(...list.map((e) => e.step)), ...does(text),
        list.length > 1 && el('span', { class: 'soft' }, ` ×${count(list.length)}`),
        list.every((e) => e.how === 'choice') && el('span', { class: 'soft', title: 'It chose a cell or a function and was not calculated with' }, ' only picked it')), // prettier-ignore
    );
  };
  // What went into an instruction stands below it. Constants stand in its formula.
  const madeRow = ({ made: n, end, depth, also = [] }) => {
    const { step: at, name: into, formula, value: v } = made[n] ?? ends[end];
    const is = formula === undefined ? into || KINDS[ends[end].kind] : `${into || 'it'} = ${formula}`;
    const again = also.flatMap((k) => [' ', go(made[k].step)]);
    const row = step(
      at,
      ...does(is),
      el('span', { class: 'soft' }, `  ${v}`, again.length > 0 && '  also of', ...again),
    );
    row.style.marginLeft = `${depth * INDENT}px`;
    if (depth) row.dataset.depth = depth;
    return row;
  };
  const madeRows = treeOf(made, ends).slice(0, SHOWN).map(madeRow);
  const { uses: into = [], all: most = 0 } = uses;
  const say = { made: (u) => `${u.name} = ${u.formula}`, call: (u) => `${u.name} = ${u.formula}`, branch: (u) => `branch on ${u.formula}`, returned: (u) => `return ${u.formula}` }; // prettier-ignore
  const useRows = into
    .toSorted((a, b) => !!b.isOutside - !!a.isOutside)
    .slice(0, SHOWN)
    .map((u) => step(u.step, ...does(say[u.kind](u)), el('span', { class: 'soft' }, `  ${u.value}${u.how === 'choice' ? '  only picked it' : ''}`))); // prettier-ignore
  const { history = [], times = 0 } = value;
  fill(
    facts,
    origin.error && el('p', { class: 'soft' }, origin.error),
    ...Object.entries(KINDS).flatMap(([kind, words]) => {
      const rows = endRows(kind);
      return section(words, count(rows.length), ...rows.slice(0, SHOWN));
    }),
    ...section(
      'Made by',
      all.made === 1 ? '1 instruction' : `${least(all.made, origin.isCut)} instructions, what went into each below it`,
      ...madeRows,
    ),
    ...section('Went into', `${least(most, uses.isCut)}, calls that leave the VM first`, ...useRows),
    ...section('All it was', plural(times, 'write'), ...history.slice(0, SHOWN).map((h) => step(h.step, ...does(h.value), (h.outside || h.by) && el('span', { class: 'soft' }, h.by ? ` by ${h.by}()` : ' from outside')))), // prettier-ignore
  );
}
