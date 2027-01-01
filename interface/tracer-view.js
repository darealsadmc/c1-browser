// The VM of a recording with every step of V8: its program, and what it held at one step. A picture of the address over
// the steps stands above all parts.
import { colour, hideTip, showTip } from './charts.js';
import { coloured, does as doing } from './syntax.js';
import { comparedText } from './compared-text.js';
import { fitFlow } from './flow-graph.js';
import { bytes, count, el, plural } from './format.js';
import { barred, grid } from './grid.js';
import { marked } from './known-names.js';
import { nameForm } from './name-form.js';
import { EVERY_SLOT, faultTitle } from './tracer.js';
import { viewBar } from './views.js';
import { watchSize } from './watch-size.js';

const PARTS = {
  steps: 'Steps',
  program: 'Program',
  graph: 'Graph',
  opcodes: 'Opcodes',
  values: 'Values',
  sent: 'Sent',
  leftOut: 'Left out',
  granted: 'Taken for granted',
  reading: 'Reading',
};
const LISTS = ['leftOut', 'granted']; // Only there if something stands in them
// How sure it is that this is the program of the page, see readingOf in src/vm-desk.js.
const STATES = {
  checked: [
    'Checked',
    'It gives the recorded result, and the same as the script for other inputs that stayed on the recorded ways',
  ],
  differs: [
    'Wrong for new inputs',
    'It gives the recorded result, and for another input something else than the script',
  ],
  fits: ['Fits the recording', 'It gives the recorded result. Too few other inputs say anything about it'],
  fixed: [
    'Takes nothing',
    'It gives the recorded result, and nothing from outside goes into it, so it gives the same each time',
  ],
  assumed: [
    'Assumed',
    'It gives the recorded result, but rests on something that was the same each time and that nothing proves',
  ],
  open: [
    'Not compared',
    'Its result was not compared with the recorded one. Another loop than the VM can look like this too',
  ],
  wrong: ['Not the program', 'What the recording shows speaks against this place. Signs says what'],
  none: ['No program found', 'No candidate explains the work of the script'],
};
/** What a place in this view is called in the list of the last ones. */
export function placeSaid({ part, n, opcode }) {
  const more = part === 'opcodes' ? opcode && `opcode ${opcode}` : ['steps', 'program', 'graph'].includes(part) && `step ${count(n)}`; // prettier-ignore
  return [PARTS[part], more].filter(Boolean).join('  ');
}
const COMMAND = 'c1 vm <session>:<script> --keep trace.c1rec';
const CHECK = 'c1 vm <session>:<script>';
const LEAST = 0.04; // A smaller share would be a dot
const AGAINST = { last: 'step before', here: 'same address', pin: 'pinned step' };
const isIn = (address) => (typeof address === 'number' && !Number.isNaN(address) ? String(address) : '');
const button = (text, onclick, more = {}) => el('button', { class: 'plain', type: 'button', onclick, ...more }, text);
const pick = (value, options, onchange, more) =>
  el(
    'select',
    { ...more, onchange: (e) => onchange(e.target.value) },
    ...options.map(([v, text]) => el('option', { value: v, selected: v === value }, text)),
  );

// ---- Before there is a VM
function empty(tracer) {
  const { threads, error, stage, now } = tracer;
  const say = (title, ...more) => el('div', { class: 'empty' }, el('h2', {}, title), ...more);
  if (error.startsWith('Stopped'))
    return say(
      'Stopped',
      error !== 'Stopped' && el('p', {}, error),
      el('button', { type: 'button', class: 'plain', onclick: () => tracer.again() }, 'Read again'),
    );
  if (error) return say(faultTitle(threads), el('p', {}, error), threads?.length > 1 && threadPick(tracer));
  if (threads && !threads.length)
    return say(
      'No steps of V8 in this recording',
      el('p', {}, 'A script of a session with every step written down:'),
      el('code', {}, COMMAND),
    );
  const share = stage?.all ? stage.done / stage.all : 0;
  const size = stage?.all ? `${bytes(stage.done)} / ${bytes(stage.all)}` : threads && `${bytes(threads[now.thread - 1].bytes)} of steps`; // prettier-ignore
  const seconds = Math.round((Date.now() - tracer.since) / 1000);
  const about = [size, seconds > 1 && `${seconds} s`].filter(Boolean).join('  ');
  const progress = stage?.all && el('div', { class: 'progress' }, el('i', { width: `${share * 100}%` }));
  return say(stage?.stage ?? 'Reading', el('p', {}, about), progress);
}
const threadPick = (tracer) =>
  pick(String(tracer.now.thread), tracer.threads.map((t, k) => [String(k + 1), `thread ${t.name}  ${bytes(t.bytes)}`]), (v) => tracer.set({ thread: Number(v), dispatcher: 0, choices: {}, n: 0 }), { 'aria-label': 'Thread' }); // prettier-ignore

// ---- Tables
// What was not worked out. Where nothing is open the column would only take room.
const openColumn = (rows) =>
  rows.some((r) => !r.isRead)
    ? [{ key: 'open', title: 'Open', about: 'What was not worked out: a read of the program, or an object without a name', width: '112px', from: 1000, bad: () => true, value: (r) => (r.explained ? r.open.join(', ') : 'all of it') }]
    : []; // prettier-ignore
// What somebody called the handler. The same once there is a name.
const nameColumn = (app, tracer, rows) => {
  const nameOf = (r) => app.names.of(tracer.handler(r.opcode));
  if (!tracer.meta.interpreter || !rows.some(nameOf)) return [];
  const text = (r) => (nameOf(r) ? marked(nameOf(r)) : '');
  return [{ key: 'name', title: 'Name', about: 'What a person or an agent called the handler. ? = nobody else has agreed', width: '110px', from: 600, value: text }];
}; // prettier-ignore
// What was not worked out is red as a whole. A cell with the same text is left as it is, so that a redraw does not
// compare each of its parts. It gets its colours once it is in the page.
function doneCell(r, whole) {
  const text = whole.slice(0, 400).replace(/[\t\r\n]/g, ' ');
  if (r.explained === false) return text;
  const node = el('span', { 'data-own': true, 'data-key': text }, text);
  queueMicrotask(() => {
    if (node.isConnected) node.replaceChildren(...doing(text));
  });
  return node;
}
const opcodeCell = (r, text) => el('span', { class: 'is-keyword' }, text);
// Two panes stand beside each other, except in a narrow window: there one is above the other.
const paneRoom = (app) => (innerWidth < 900 ? app.room : app.room / 2.1);
function program(app, tracer) {
  const { rows = [], code: lines = [] } = tracer.program.data ?? {};
  const { address } = tracer.moment.data ?? {};
  const together = new Set(lines[lineOf(lines, address)]?.pcs); // What stands in the same line of the code
  const most = rows.reduce((n, r) => Math.max(n, r.count), 1);
  return grid(app, 'vm-program', {
    room: paneRoom(app),
    rows, fixed: true, empty: 'Lifting the program…',
    attributes: (r) => ({ 'data-address': r.pc, chosen: r.pc === address, 'data-together': together.has(r.pc) || undefined, 'data-off': r.count ? undefined : true }),
    columns: [
      { key: 'id', title: 'Address', about: "Place in the program of the VM. 88'1 is the second version of address 88, whose code had changed", width: '64px', num: true, value: (r) => r.pc, text: (r) => r.id },
      { key: 'opcode', title: 'Op', about: 'Opcode', width: '44px', num: true, value: (r) => r.opcode, cell: opcodeCell },
      ...nameColumn(app, tracer, rows),
      { key: 'operands', title: 'Operands', about: 'Registers, constants and addresses. A number in brackets is a place in a list that has no short name', width: 'minmax(0, 0.8fr)', from: 1000, value: (r) => r.given.join(', '), cell: doneCell },
      { key: 'does', title: 'Effect', about: 'What it did in every step that was seen', width: 'minmax(0, 1.6fr)', bad: (r) => !r.explained, value: (r) => r.does, cell: doneCell },
      ...openColumn(rows),
      { key: 'count', title: '×', about: 'How often it ran', width: '64px', num: true, value: (r) => r.count, text: (r) => count(r.count), cell: (r) => barred('take', r.count / most < LEAST ? 0 : r.count / most, count(r.count)) },
    ],
  }); // prettier-ignore
}
// The line an instruction went into: the one that is its own, or the first it is a part of. -1 when it is in none, such
// as a jump.
function lineOf(lines, address) {
  const own = lines.findIndex((l) => l.pc === address);
  return own >= 0 ? own : lines.findIndex((l) => l.pcs?.includes(address));
}
const addressesOf = (r) => r.pcs ?? (r.pc === undefined ? [] : [r.pc]);
function code(app, tracer) {
  const { code: lines = [] } = tracer.program.data ?? {};
  const { address } = tracer.moment.data ?? {};
  const line = lineOf(lines, address);
  return grid(app, 'vm-code', {
    room: paneRoom(app),
    rows: lines.map((l, k) => ({ ...l, k })), fixed: true, empty: 'Lifting the program…',
    attributes: (r) => ({ 'data-address': r.pc ?? r.pcs?.at(-1), 'data-vm-part': r.about, chosen: r.k === line, 'data-together': addressesOf(r).includes(address) || undefined }),
    columns: [
      { key: 'k', title: 'Line', width: '40px', num: true, soft: true, value: (r) => r.k + 1 },
      { key: 'pc', title: 'Address', about: 'The instructions the line was made of: the first, and how many more', width: '78px', num: true, soft: true, from: 700, value: (r) => addressesOf(r)[0] ?? null, text: (r) => shortList(addressesOf(r)) },
      { key: 'text', title: 'Decompiled', about: 'The program of the VM as JavaScript. Ways that never ran are marked', width: 'minmax(0, 1fr)', value: (r) => r.text, cell: (r) => shallow(r.text) },
    ],
  }); // prettier-ignore
}
const shortList = ([first, ...more]) => (more.length ? `${first} +${more.length}` : String(first ?? ''));
// What the interpreter checked and the code does not show, because it came out the same in every step.
function leftOut(app, tracer) {
  const { leftOut: rows = [] } = tracer.program.data ?? {};
  const { address } = tracer.moment.data ?? {};
  return grid(app, 'vm-left-out', {
    rows, fixed: true, empty: 'Nothing was left out',
    attributes: (r) => ({ 'data-address': r.pcs[0], 'data-together': r.pcs.includes(address) || undefined }),
    columns: [
      { key: 'text', title: 'Check', about: 'It held in every step that was seen. The other way is not known', width: 'minmax(0, 1.4fr)', value: (r) => r.text },
      { key: 'n', title: '×', about: 'Addresses it stands at', width: '52px', num: true, value: (r) => r.pcs.length, text: (r) => count(r.pcs.length) },
      { key: 'pcs', title: 'Addresses', width: 'minmax(0, 1fr)', soft: true, value: (r) => r.pcs.join(', ') },
    ],
  }); // prettier-ignore
}
// Code of a VM that is only partly read can be a hundred levels deep. From here on the depth is a number.
const DEEPEST = 10;
function shallow(text) {
  const depth = /^ */.exec(text)[0].length / 2;
  if (depth <= DEEPEST) return el('span', {}, ...coloured(text));
  const number = el('span', { class: 'soft', title: `${depth} levels deep` }, `${depth}: `);
  return el('span', {}, ' '.repeat(2 * DEEPEST), number, ...coloured(text.trimStart()));
}
// What the code is worth as long as a part of the program is not read.
function caution(tracer) {
  const { rows, read } = tracer.program.data ?? {};
  if (!rows || read === rows.length) return null;
  const left = `${count(rows.length - read)} of ${count(rows.length)} instructions are not read. This is not the program yet`;
  return el('p', { class: 'caution bad' }, left);
}
// How sure the program is, before the program itself.
const fitsOnly = ({ state, differs }) =>
  /^(fits|differs)$/.test(state) &&
  el('p', { class: 'caution' }, [...STATES[state], ...(differs ? [differs] : [])].join('. '));
// Its result depends on them, so their number is always in sight. The list is a part of its own.
const grantedCount = ({ granted = [] } = {}) => granted.reduce((sum, { alike }) => sum + alike, 0);
function grantedLine(tracer) {
  const all = grantedCount(tracer.program.data);
  if (!all) return null;
  const open = () => tracer.set({ part: 'granted' });
  const title = 'What was the same each time and what nothing proves. Opens the list';
  return el('p', { class: 'caution' }, button(`Taken for granted: ${plural(all, 'condition')}`, open, { title }));
}
function granted(app, tracer) {
  const { granted: rows = [] } = tracer.program.data ?? {};
  const { address } = tracer.moment.data ?? {};
  return grid(app, 'vm-granted', {
    rows, fixed: true, empty: tracer.program.data ? 'Nothing is taken for granted' : 'Lifting the program…',
    attributes: (r) => ({ 'data-address': r.pcs[0], 'data-together': r.pcs.includes(address) || undefined }),
    columns: [
      { key: 'text', title: 'Condition', about: 'It held each time, and nothing proves that it always does. Conditions that differ only in the register are one row', width: 'minmax(0, 1.4fr)', value: (r) => r.text },
      { key: 'alike', title: '×', about: 'Conditions in this row', width: '52px', num: true, value: (r) => r.alike, text: (r) => count(r.alike) },
      { key: 'names', title: 'Registers', about: 'Of each condition in this row', width: 'minmax(0, 0.8fr)', soft: true, from: 700, value: (r) => r.names.join(', ') },
      { key: 'pcs', title: 'Addresses', about: 'Where the interpreter checks it. Nothing: it is no check of the interpreter', width: 'minmax(0, 0.8fr)', soft: true, value: (r) => r.pcs.join(', ') },
      { key: 'seen', title: 'Seen', about: 'Steps at these addresses. It held in all of them', width: '72px', num: true, value: (r) => r.seen ?? null, text: (r) => (r.seen === undefined ? '' : count(r.seen)) },
    ],
  }); // prettier-ignore
}
// Every value at this step, with what it was in the step it is held against.
function stateRows({ values = [], changes = [] }, isShort) {
  const before = new Map(changes.map((c) => [c.slot, c.before]));
  const rows = [];
  for (const v of values) {
    if (v.role === 'program' || v.role === 'handlers') continue;
    if (!v.cells) {
      rows.push({ ...v, value: v.value ?? v.text });
      continue;
    }
    // A cell that is missing in a list is looked for in what the list came from, and is not there either.
    const isThere = (c) => v.role !== 'unknown' || c.value !== 'undefined' || c.step !== undefined;
    for (const c of v.cells.filter(isThere)) rows.push({ role: v.role, name: `${v.name}${/^\d+$/.test(c.key) ? `[${c.key}]` : `.${c.key}`}`, slot: `#${v.object}.${c.key}`, value: c.value, step: c.step, outside: c.outside }); // prettier-ignore
  }
  const known = new Set(rows.map((r) => r.slot));
  // Objects that no role stands for show only what changed in them.
  for (const c of changes) if (!known.has(c.slot) && c.role !== 'program') rows.push({ role: c.role, name: c.name, slot: c.slot, value: c.after, step: c.step }); // prettier-ignore
  const all = rows.map((r) => ({ ...r, isChanged: before.has(r.slot), before: before.get(r.slot) }));
  return isShort ? all.filter((r) => r.isChanged) : all;
}
function held(app, tracer) {
  const now = tracer.moment.data ?? {};
  const rows = stateRows(now, tracer.now.changed);
  return grid(app, 'vm-state', {
    room: paneRoom(app),
    rows, fixed: true, empty: tracer.moment.error || (now.n === undefined ? 'Reading the step…' : 'Nothing changed'),
    attributes: (r) => ({ 'data-slot': r.slot, 'data-changed': r.isChanged || undefined, chosen: app.state.chosen === `value ${r.slot}` }),
    columns: [
      { key: 'name', title: 'Value of', about: 'Registers, stack and variables as the lifting names them; the role is worked out from their use', width: app.room < 500 ? 'minmax(96px, 1fr)' : 'minmax(96px, 0.8fr)', value: (r) => r.name, apart: (r) => r.name },
      { key: 'value', title: 'Held', about: 'When this step began', width: 'minmax(0, 1.5fr)', value: (r) => r.value ?? '', cell: doneCell },
      { key: 'before', title: 'Before', about: 'In the step it is held against', width: 'minmax(0, 1fr)', soft: true, from: 760, value: (r) => r.before ?? '' },
      { key: 'step', title: 'By step', about: 'The step that wrote it. Nothing: it was there from the beginning. * = changed by code outside of the VM', width: '64px', num: true, soft: true, value: (r) => r.step ?? null, text: (r) => (r.step === undefined ? '' : `${r.step}${r.outside ? '*' : ''}`) },
    ],
  }); // prettier-ignore
}
function roles(app, tracer) {
  const { roles: rows, kinds } = tracer.meta;
  const { choices, role } = tracer.now;
  const chosen = role || tracer.cells.data?.slot;
  return grid(app, 'vm-roles', {
    room: paneRoom(app),
    rows, fixed: true,
    attributes: (r) => ({ 'data-role': r.slot, chosen: r.slot === chosen }),
    columns: [
      { key: 'role', title: 'Role', about: 'Choose another one and everything is lifted again with it', width: '112px', value: (r) => r.role, cell: (r) => pick(r.role, kinds.map((k) => [k, k]), (v) => tracer.say(r.slot, v), { 'aria-label': `Role of ${r.name}` }) },
      { key: 'name', title: 'Name', width: 'minmax(96px, 0.8fr)', value: (r) => r.name, apart: (r) => r.name },
      { key: 'slot', title: 'Slot', about: '#17 is object 17, s0.4 a variable of the interpreter', width: '64px', soft: true, from: 700, value: (r) => r.slot },
      { key: 'sure', title: 'Sure', about: 'strong: 95% of at least 8 uses fit the role; likely: 60%', width: '64px', soft: true, value: (r) => (choices[r.slot] ? 'chosen' : r.sure) },
      { key: 'uses', title: 'Uses', width: '58px', num: true, value: (r) => r.uses ?? null, text: (r) => (r.uses === undefined ? '' : count(r.uses)) },
      { key: 'why', title: 'Because', width: 'minmax(0, 1.6fr)', soft: true, from: 900, value: (r) => r.why ?? '' },
    ],
  }); // prettier-ignore
}
const SVG = 'http://www.w3.org/2000/svg';
// When a value was written, over the steps in the picture above. The second line is the step that is open.
function ticks({ parts }, { wide, from, to }, tracer) {
  const svg = document.createElementNS(SVG, 'svg');
  const path = document.createElementNS(SVG, 'path');
  svg.setAttribute('viewBox', `0 0 ${wide} 12`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'ticks');
  path.setAttribute('d', parts.map((x) => `M${x} 1h1v10h-1z`).join(''));
  const now = document.createElementNS(SVG, 'path');
  const { n } = tracer.now;
  now.setAttribute('class', 'now');
  if (n >= from && n < to) now.setAttribute('d', `M${((n - from) * wide) / (to - from)} 0v12`);
  svg.append(path, now);
  svg.onclick = (e) => {
    e.stopPropagation();
    const { left, width } = e.currentTarget.getBoundingClientRect();
    tracer.go(Math.min(to - 1, from + Math.floor(((e.clientX - left) / width) * (to - from))));
  };
  return svg;
}
function cells(app, tracer) {
  const { rows = [], slot, ...picture } = tracer.cells.data ?? {};
  return grid(app, 'vm-cells', {
    room: paneRoom(app),
    rows, empty: tracer.cells.error || (tracer.cells.data ? 'Nothing was seen in it' : 'Reading…'),
    attributes: (r) => ({ 'data-slot': r.slot, chosen: app.state.chosen === `value ${r.slot}` }),
    columns: [
      { key: 'name', title: 'Value of', width: app.room < 500 ? 'minmax(96px, 1.2fr)' : 'minmax(96px, 0.8fr)', value: (r) => r.name, apart: (r) => r.name },
      { key: 'parts', title: 'Written', about: 'When it was written, over the steps in the picture above. A click goes to that step', width: 'minmax(0, 1.4fr)', value: (r) => r.begin, cell: (r) => ticks(r, picture, tracer), text: (r) => (r.begin === null ? '' : `${r.begin}-${r.end}`) },
      { key: 'writes', title: '×', about: 'How often it was written', width: '56px', num: true, value: (r) => r.writes, text: (r) => count(r.writes) },
      { key: 'value', title: 'Last value', width: 'minmax(0, 1.2fr)', value: (r) => r.value, cell: doneCell },
    ],
  }); // prettier-ignore
}
const readings = (pieces, how) => [...new Set(pieces.flatMap((p) => p.from.filter((f) => f.how === how).map((f) => f.name)))].join(', '); // prettier-ignore
function sent(app, tracer) {
  const { sent: rows } = tracer.sent.data ?? {};
  return grid(app, 'vm-sent', {
    rows: rows ?? [], empty: tracer.sent.error || (rows ? 'Nothing the VM handed to the browser left the page' : 'Following what was sent…'),
    attributes: (r) => ({ 'data-sent': rows.indexOf(r) }),
    columns: [
      { key: 'step', title: 'Step', about: 'The step of the VM that was going on. Nothing: other code of the page', width: '64px', num: true, value: (r) => r.step, text: (r) => r.step ?? '' },
      { key: 'address', title: 'Address', width: '64px', num: true, soft: true, from: 600, value: (r) => r.address, text: (r) => isIn(r.address) },
      { key: 'to', title: 'Went to', width: 'minmax(0, 0.8fr)', value: (r) => r.to },
      { key: 'field', title: 'Field', width: 'minmax(0, 0.5fr)', soft: true, from: 760, value: (r) => r.path.join('.') || `argument ${r.argument + 1}` },
      { key: 'text', title: 'Text', width: 'minmax(0, 1.4fr)', value: (r) => r.pieces.map((p) => p.text).join('') },
      { key: 'from', title: 'Made of', about: 'Readings of the browser that went into it', width: 'minmax(0, 1.4fr)', from: 500, value: (r) => readings(r.pieces, 'value') },
      { key: 'by', title: 'Chosen by', about: 'Readings that only decided which value it became', width: 'minmax(0, 0.7fr)', soft: true, from: 1100, value: (r) => readings(r.pieces, 'choice') },
    ],
  }); // prettier-ignore
}

/** The opcodes of the open VM for Ctrl+K, with the names somebody gave them. Only what the view has read already. */
export function opcodesByName(app, tracer) {
  const nameOf = ({ opcode }) => tracer.meta?.interpreter && app.names.of(tracer.handler(opcode));
  return (tracer.opcodes.data?.rows ?? []).map((r) => ({
    name: ['Opcode', r.opcode, nameOf(r) && marked(nameOf(r))].filter(Boolean).join(' '),
    about: r.explained ? r.does : 'not explained',
    opcode: r.opcode,
  }));
}

function opcodes(app, tracer) {
  const { rows = [] } = tracer.opcodes.data ?? {};
  const chosen = shownOpcode(tracer);
  return grid(app, 'vm-opcodes', {
    room: paneRoom(app),
    rows, fixed: true, empty: tracer.opcodes.error || 'Reading the opcodes…',
    attributes: (r) => ({ 'data-opcode': r.opcode, chosen: r === chosen }),
    columns: [
      { key: 'opcode', title: 'Op', about: "Opcode. 12'1 is another handler for the same number", width: '64px', num: true, value: (r) => r.opcode, cell: opcodeCell },
      ...nameColumn(app, tracer, rows),
      { key: 'count', title: '×', about: 'How often it ran', width: '64px', num: true, value: (r) => r.count, text: (r) => count(r.count) },
      { key: 'operands', title: 'Operands', about: 'How many numbers after the opcode belong to it', width: '72px', num: true, soft: true, from: 700, value: (r) => r.operands },
      { key: 'ways', title: 'Ways', about: 'Ways through its handler that were seen', width: '54px', num: true, soft: true, from: 700, value: (r) => r.ways.length },
      ...openColumn(rows),
      { key: 'does', title: 'Effect', width: 'minmax(0, 1fr)', bad: (r) => !r.explained, value: (r) => (r.explained ? r.does : `not explained: ${r.seen?.[0] ?? ''}`), cell: doneCell },
    ],
  }); // prettier-ignore
}
// The one a person chose, or that of the step.
function shownOpcode(tracer) {
  const { rows = [] } = tracer.opcodes.data ?? {};
  const wanted = tracer.now.opcode || String(tracer.moment.data?.opcode ?? '');
  return rows.find((r) => r.opcode === wanted) ?? rows[0];
}
function opcodeText(app, tracer) {
  const row = shownOpcode(tracer);
  if (!row) return el('div', { class: 'texts' });
  const part = (title, texts) => texts?.length > 0 && [el('h3', {}, title), ...texts.map((t) => el('p', {}, t))];
  return el(
    'div',
    { class: 'texts' },
    el('h3', {}, `Opcode ${row.opcode}`),
    tracer.meta.interpreter
      ? nameForm(app.names, tracer.handler(row.opcode))
      : el('p', { class: 'soft' }, 'No name can be kept: the source of the interpreter is not in this recording'),
    ...[
      part('Ways through the handler', row.explained ? row.ways : []),
      part('Partly read: not worked out', row.explained ? row.open : []),
      part('Not explained: what its first steps read and wrote', row.seen),
      part('Its handler was made while the VM ran', row.made),
    ].flatMap((p) => p || []),
  );
}
// Every place that picks code by a number, and why the open one may be the VM.
function candidates(app, reading, now) {
  return grid(app, 'vm-candidates', {
    room: paneRoom(app),
    rows: reading.candidates, fixed: true, empty: 'No code is picked by a number',
    attributes: (r) => ({ 'data-dispatcher': r.number, chosen: r.number === now.dispatcher }),
    columns: [
      { key: 'number', title: '#', width: '36px', num: true, soft: true, value: (r) => r.number },
      { key: 'kind', title: 'Picked by', width: '110px', value: (r) => r.kind },
      { key: 'times', title: '×', about: 'How often it picked', width: '74px', num: true, value: (r) => r.times, text: (r) => count(r.times) },
      { key: 'opcodes', title: 'Opcodes', about: 'Different numbers it picked with', width: '70px', num: true, value: (r) => r.opcodes },
      { key: 'name', title: 'Function', width: 'minmax(0, 0.7fr)', from: 500, value: (r) => r.name || '(no name)' },
      { key: 'from', title: 'Place', about: 'Script and offsets in its source', width: 'minmax(0, 0.7fr)', soft: true, from: 700, value: (r) => (r.script === undefined ? '' : `${r.script}:${r.from}-${r.to}`) },
      { key: 'dropped', title: 'Not this one because', width: 'minmax(0, 1.4fr)', soft: true, from: 500, value: (r) => r.dropped ?? '' },
    ],
  }); // prettier-ignore
}
function readingText({ state, why, detail, compared, differs, unchanged = [], searched = {} }, taken) {
  const [title, about] = STATES[state];
  const part = (name, ...lines) => [el('h3', {}, name), ...lines.map((l) => el('p', {}, l))];
  return el(
    'div',
    { class: 'texts' },
    ...part(title, about),
    ...(differs ? part('Wrong for this input', differs) : []),
    taken,
    ...(unchanged.length ? part('Not changed in the trial', ...unchanged) : []),
    ...(detail ? part('Recorded, and given by the program', ...detail) : []),
    ...part('Compared', comparedText(compared)),
    ...part('Command', el('code', {}, CHECK)),
    ...part('Signs', ...why),
    ...part(
      'Searched in',
      ...Object.entries({ Decoders: searched.decoders, Dispatcher: searched.dispatcher })
        .filter(([, by]) => by)
        .map(([what, by]) => `${what}: ${by}`),
    ),
  );
}
// Whether what was lifted may be shown as the program.
const isShown = ({ state }) => ['checked', 'fits', 'fixed', 'assumed', 'differs', 'open'].includes(state);

// ---- The whole view
function stepBar(tracer) {
  const { meta, now } = tracer;
  const { address, opcode, run, before = -1, after = -1, does = [], changes = [] } = tracer.moment.data ?? {};
  const isKnown = !tracer.moment.data || does.length > 0;
  const go = (n) => () => tracer.go(n, true);
  const input = el('input', {
    type: 'number',
    class: 'step',
    min: 0,
    max: meta.steps - 1,
    onchange: (e) => tracer.go(Number(e.target.value)),
    value: now.n,
    'data-key': 'step',
    'aria-label': 'Step',
    title: `Step, 0 to ${count(meta.steps - 1)}`,
  });
  const what = isKnown ? does.join('; ') : 'not explained';
  return el('div', { class: 'toolbar step-bar', 'data-key': 'step-bar' },
    button('‹', go(now.n - 1), { title: 'Step before (,)', disabled: now.n === 0 || undefined, 'aria-label': 'Step before' }), input,
    button('›', go(now.n + 1), { title: 'Next step (.)', disabled: now.n >= meta.steps - 1 || undefined, 'aria-label': 'Next step' }),
    el('span', { class: 'soft', title: 'Address and opcode' }, `${isIn(address)}  op ${opcode ?? ''}${meta.runs.length > 1 ? `  run ${run ?? ''}` : ''}`),
    el('span', { class: `cut what${isKnown ? '' : ' bad'}`, title: what }, ...(isKnown ? doing(what.slice(0, 400)) : [what])),
    button('‹ same', () => tracer.goSame(-1), { title: 'The last time this run was at this address (<)', disabled: before < 0 || undefined }),
    button('same ›', () => tracer.goSame(1), { title: 'The next time this run is at this address (>)', disabled: after < 0 || undefined }),
    now.part === 'steps' && el('button', { type: 'button', class: 'plain', 'aria-pressed': String(now.changed), title: 'Only what changed', onclick: () => tracer.set({ changed: !now.changed }) }, `${count(changes.length)} changed`),
    now.part === 'steps' && pick(now.against, Object.entries(AGAINST).filter(([k]) => k !== 'pin' || now.pin !== null).map(([k, text]) => [k, k === 'pin' ? `step ${now.pin}` : text]), (against) => tracer.set({ against }), { title: 'What the values are held against', 'aria-label': 'Held against' }),
    now.part === 'steps' && button('Pin', () => tracer.set({ pin: now.n, against: 'pin' }), { title: 'Hold the values of other steps against this one' })); // prettier-ignore
}
const blocksSaid = ({ blocks }) => {
  const never = blocks.filter((b) => !b.count).length;
  return `${plural(blocks.length, 'block')}${never ? `, ${count(never)} never ran` : ''}`;
};
export function tracerView(app, tracer) {
  const { meta, now } = tracer;
  if (!meta) return el('div', { class: 'whole' }, empty(tracer));
  const has = (key) => !LISTS.includes(key) || tracer.program.data?.[key].length > 0 || now.part === key;
  const numberOf = (key) => (key === 'granted' && grantedCount(tracer.program.data)) || undefined;
  const shown = Object.entries(PARTS).filter(([key]) => has(key));
  const chips = shown.map(([key, title]) => [title, now.part === key, () => tracer.set({ part: key }), numberOf(key)]);
  const { algorithms = [], missing, rows, read, opcodes: all, opcodesRead } = tracer.program.data ?? {};
  const written = tracer.cells.data;
  const facts = [
    plural(meta.steps, 'step'),
    rows &&
      `read: ${count(read)} of ${count(rows.length)} instructions, ${count(opcodesRead)} of ${count(all)} opcodes`,
    meta.runs.length > 1 && plural(meta.runs.length, 'run'),
    meta.with_formulas < meta.steps && `formulas for the first ${count(meta.with_formulas)}`,
    algorithms.length > 0 && [...new Set(algorithms.map((a) => a.name))].join(', '),
    missing > 0 && `${plural(missing, 'way')} never ran`,
    now.part === 'graph' && tracer.graph.data && blocksSaid(tracer.graph.data),
    now.part === 'values' &&
      written?.all > written?.rows.length &&
      `the first ${count(written.rows.length)} of ${count(written.all)} values`,
  ];
  const table = {
    steps: 'vm-state',
    program: 'vm-code',
    values: 'vm-cells',
    opcodes: 'vm-opcodes',
    sent: 'vm-sent',
    leftOut: 'vm-left-out',
    granted: 'vm-granted',
    reading: 'vm-candidates',
  }[now.part];
  const [sure, about] = STATES[meta.reading.state];
  const known = facts.filter(Boolean).join('  ');
  const isNarrow = app.room < 900; // Then the facts have a line of their own
  const isEvery = now.role === EVERY_SLOT;
  const bar = viewBar(app, table, chips, isNarrow ? '' : known,
    tracer.threads.length > 1 && threadPick(tracer),
    meta.isStopped && button('Read whole', () => tracer.again(), { title: 'The reading was stopped. Read the trace from its beginning' }),
    now.part === 'graph' && button('Fit', fitFlow, { title: 'The whole graph. Drag to move, wheel to zoom' }),
    now.part === 'values' && button('Every slot', () => tracer.set({ role: isEvery ? '' : EVERY_SLOT }), { class: 'plain', 'aria-pressed': String(isEvery), title: 'All values that were ever written, below each other' }),
    button(sure, () => tracer.set({ part: 'reading' }), { class: 'plain sure', 'data-state': meta.reading.state, title: about })); // prettier-ignore
  const pane = (name, ...nodes) => el('div', { class: 'pane', 'data-key': `pane ${name}` }, ...nodes);
  const panes = {
    steps: () => [pane('program', program(app, tracer)), pane('state', held(app, tracer))],
    program: () => [
      pane('program', program(app, tracer)),
      pane(
        'code',
        ...(isShown(meta.reading)
          ? [caution(tracer), fitsOnly(meta.reading), grantedLine(tracer), code(app, tracer)]
          : [readingText(meta.reading)]),
      ),
    ],
    graph: () => [el('div', { class: 'pane flow-box', 'data-own': true, 'data-key': 'pane graph' })],
    opcodes: () => [pane('opcodes', opcodes(app, tracer)), pane('ways', opcodeText(app, tracer))],
    values: () => [pane('roles', roles(app, tracer)), pane('cells', cells(app, tracer))],
    sent: () => {
      const { ended } = tracer.sent.data ?? {};
      return [pane('sent', ...(ended ? [el('p', { class: 'soft' }, ended)] : []), sent(app, tracer))];
    },
    leftOut: () => [pane('left-out', leftOut(app, tracer))],
    granted: () => [pane('granted', granted(app, tracer))],
    reading: () => [
      pane('candidates', candidates(app, meta.reading, now)),
      pane('why', readingText(meta.reading, grantedLine(tracer))),
    ],
  }[now.part]();
  return el('div', { class: 'whole tracer', 'data-key': 'tracer' }, bar,
    isNarrow && el('div', { class: 'known soft', 'data-key': 'known' }, known),
    el('div', { class: 'course', 'data-own': true, 'data-key': 'course' }),
    stepBar(tracer),
    el('div', { class: `panes${panes.length > 1 ? ' two' : ''}`, 'data-key': `panes ${now.part}` }, ...panes)); // prettier-ignore
}

// The address over the steps. A click goes to a step, the wheel comes nearer, a double click shows all.
export class Course {
  node = el('canvas', { role: 'img', 'aria-label': 'Address over the steps' });
  #tracer;
  constructor(tracer) {
    this.#tracer = tracer;
    const { node } = this;
    const stepAt = (e) => {
      const { from, to } = this.#data;
      return Math.min(to - 1, from + Math.floor((Math.max(0, e.offsetX) / node.clientWidth) * (to - from)));
    };
    const go = (e, isDrag) => tracer.go(stepAt(e), isDrag);
    node.onpointerdown = (e) => {
      node.setPointerCapture(e.pointerId);
      go(e);
    };
    node.onpointermove = (e) => {
      if (!this.#data) return;
      if (e.buttons & 1) go(e, true);
      showTip(e, `step ${count(stepAt(e))}`);
    };
    node.onpointerleave = hideTip;
    node.ondblclick = () => this.#show(null);
    node.addEventListener('wheel', (e) => {
      if (!this.#data) return;
      e.preventDefault();
      const { from, to } = this.#data;
      const middle = stepAt(e);
      const factor = e.deltaY < 0 ? 0.7 : 1 / 0.7;
      const least = Math.min(20, tracer.meta.steps);
      const size = Math.max(least, Math.round((to - from) * factor));
      const start = Math.max(0, Math.round(middle - ((middle - from) / (to - from)) * size));
      const first = Math.min(start, tracer.meta.steps - size);
      this.#show(size >= tracer.meta.steps ? null : [first, first + size]);
    });
    watchSize(node, () => this.draw());
  }
  get #data() {
    return this.#tracer.course.data;
  }
  #show(range) {
    this.#tracer.range = range;
    this.#tracer.set({});
  }
  draw() {
    const { node } = this;
    const data = this.#data;
    const [width, height] = [node.clientWidth, node.clientHeight];
    if (!data || !width) return;
    const ratio = devicePixelRatio;
    node.width = Math.round(width * ratio);
    node.height = Math.round(height * ratio);
    const g = node.getContext('2d');
    g.scale(ratio, ratio);
    const y = (rank) => 2 + (rank / Math.max(1, data.size - 1)) * (height - 5);
    const wide = width / data.low.length;
    g.fillStyle = colour('soft');
    for (let x = 0; x < data.low.length; x++) {
      if (data.low[x] > data.high[x]) continue;
      g.fillRect(x * wide, y(data.low[x]), Math.max(1, wide), Math.max(1.5, y(data.high[x]) - y(data.low[x])));
    }
    const { n, pin, against } = this.#tracer.now;
    const mark = (step, name) => {
      if (step < data.from || step >= data.to) return;
      g.fillStyle = colour(name);
      g.fillRect(Math.round(((step + 0.5 - data.from) / (data.to - data.from)) * width) - 1, 0, 2, height);
    };
    if (pin !== null && against === 'pin') mark(pin, 'axis');
    mark(n, 'accent');
  }
}
