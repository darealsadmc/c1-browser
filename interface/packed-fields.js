// What is known about each field of a request that is not plain text: how it was packed, which calls made it, and the
// part that nobody was seen to make. src/flows.js and src/unwrap.js give it. Undecided is what is too short to tell, or
// as long as a digest.
import { bytes, count, el } from './format.js';

const WHOLE = 'whole body';
const rowName = ({ at, isName }) => (isName ? `name ${at}` : at || WHOLE); // The name can be packed and not its value
const STATES = { readable: 'Readable', packed: 'Packed', undecided: 'Undecided', unknown: 'Unknown' };
const ORDER = ['unknown', 'undecided', 'packed', 'readable'];
/** The words above the rows: the state of the whole body. */
export const headOf = ({ state }) => `Packed fields: ${(STATES[state] ?? STATES.unknown).toLowerCase()}`;

/** What was measured on a field, with the limits it is compared with. */
export function measured({ isBytes, length, bits, signs, unexplained, numbers, least, most, different, ...more }) {
  const { limit = {}, digits, as_long_as: like } = more;
  if (digits !== undefined) return `${count(digits)} hex digits, as long as ${like}`;
  if (numbers !== undefined)
    return `${count(numbers)} numbers from ${least} to ${most}, ${count(different)} different, limit ${limit.numbers}`;
  if (isBytes) return `${count(length)} bytes that are no text`;
  const at = more.from > 0 ? `from letter ${count(more.from + 1)}: ` : '';
  const letters = `${at}${count(length)} letters, ${signs} different, ${bits} bits each`;
  if (limit.unexplained === undefined) return `${letters}; told from ${count(limit.length)} letters on`;
  return [
    letters,
    `${count(unexplained)} not part of words, limit ${limit.unexplained} letters and ${limit.all_bits} bits in all`,
  ].join('; ');
}

/** What is missing in one stretch. nameOf(id) names the call with this number. */
export function gapOf({ from, to, of, given_to: call, made_by: chance, why }, nameOf) {
  const place = `${count(from)}–${count(to)} of ${count(of)}`;
  const where = call === undefined ? place : `${place} given to ${nameOf(call)}`;
  const origin = chance === undefined ? 'no call seen that made it' : `random, from ${nameOf(chance)}`;
  return [where, origin, ...(why ?? []).map(measured)].join(': ');
}

/**
 * One row for each field, the unknown ones first: { at, state, size, layers, steps, measured, missing }. A field stands
 * in up to three lists of `packed`: what was opened, what made it, and why it does not count as readable.
 */
export function fieldRows({ opened = [], fields = [], why = [], undecided = [] }) {
  const rows = new Map();
  const row = (one) => {
    const at = rowName(one);
    if (!rows.has(at)) rows.set(at, { at, layers: [], steps: [], measured: [], missing: [] });
    return rows.get(at);
  };
  for (const one of opened) row(one).layers.push(...one.how);
  for (const { at, isPacked, size, sure, steps, missing } of fields)
    Object.assign(row({ at }), { isPacked, size, sure, steps, missing });
  const add = (one) => {
    const { at: _, isName: __, ...numbers } = one;
    row(one).measured.push(numbers);
    return row(one);
  };
  why.forEach(add);
  for (const one of undecided) add(one).isOpen = true;
  const looks = new Set(why.map(rowName));
  const stateIn = ({ at, sure, isPacked, isOpen, layers, measured: numbers }) => {
    if (sure || (layers.length && !numbers.length)) return 'packed';
    if (isOpen && !looks.has(at)) return 'undecided';
    return numbers.length || isPacked ? 'unknown' : 'readable';
  };
  const all = [...rows.values()].map(({ sure, isPacked, isOpen, ...r }) => ({
    ...r,
    state: stateIn({ sure, isPacked, isOpen, ...r }),
  }));
  return all.sort((x, y) => ORDER.indexOf(x.state) - ORDER.indexOf(y.state));
}

/** The rows as nodes. nameOf(id) and open(id) are about the event with this number. */
export function packedFields(packed, { nameOf, open }) {
  const rows = fieldRows(packed);
  if (!rows.length) return [];
  const call = (id) => el('button', { type: 'button', class: 'plain', onclick: () => open(id) }, nameOf(id));
  const line = (r) => {
    const steps = r.steps.flatMap((id, n) => [n > 0 && ' → ', call(id)]);
    const gaps = r.missing.map((m) => gapOf(m, nameOf));
    return el(
      'li',
      { 'data-field': r.at, 'data-state': r.state },
      el('b', { class: 'mono' }, r.at),
      el('span', { class: r.state === 'unknown' ? 'bad' : 'soft' }, `  ${STATES[r.state]}`),
      r.size !== undefined && el('span', { class: 'soft' }, `  ${bytes(r.size)}`),
      r.layers.length > 0 && el('div', {}, r.layers.join(' → ')),
      r.steps.length > 0 && el('div', {}, ...steps),
      ...[...r.measured.map(measured), ...gaps].map((text) => el('div', { class: 'soft' }, text)),
    );
  };
  const left = packed.left > 0 && el('li', { class: 'soft' }, `${count(packed.left)} more fields`);
  return [el('ul', { class: 'plainlist packed-fields' }, ...rows.map(line), left)];
}
