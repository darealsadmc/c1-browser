// Choosing the columns of a table: the list of all, and the edge of a head that is dragged for its width.
import { LEAST, tracksOf } from './columns.js';
import { el } from './format.js';

// The tables that can be written as exact rows, see src/slice.js.
const SLICES = {
  api: 'apis',
  network: 'requests',
  scripts: 'scripts',
  compiled: 'scripts',
  functions: 'functions',
  trace: 'events',
  tree: 'events',
  stacks: 'stacks',
};

// The edge of a head that can be dragged. The page does not draw while a button is down, so the table is moved from
// here.
export function grip(app, table, columns, k) {
  const { key } = columns[k];
  const node = el('i', { class: 'grip', title: 'Drag: width. Double-click: as it was' });
  node.onclick = (e) => e.stopPropagation(); // Not a click on the head
  node.ondblclick = (e) => {
    e.stopPropagation();
    app.columns.resize(table, key);
    app.set({});
  };
  // Not `node`: this handler can end up on the edge that was there before, see morph.js.
  node.onpointerdown = (down) => {
    const edge = down.currentTarget;
    const lines = edge.closest('.grid').querySelectorAll('.head, .row');
    const before = edge.parentNode.getBoundingClientRect().width;
    let width = before;
    edge.setPointerCapture(down.pointerId);
    edge.onpointermove = (e) => {
      width = Math.max(LEAST, before + e.clientX - down.clientX);
      const tracks = tracksOf(columns.map((c, n) => (n === k ? { ...c, width: `${width}px` } : c)));
      for (const line of lines) line.style.gridTemplateColumns = tracks;
    };
    edge.onpointerup = () => {
      edge.onpointermove = edge.onpointerup = null;
      if (width === before) return;
      app.columns.resize(table, key, width);
      app.set({});
    };
  };
  return node;
}

// A field from inside of the requests becomes a column. `again` draws the menu after the table has it.
function fieldForm(app, again) {
  const made = app.requestColumns;
  const change = () => {
    app.set({});
    again();
  };
  const input = el('input', { type: 'text', placeholder: 'sent:$.event.type', 'aria-label': 'Field as a column', spellcheck: 'false', title: 'query:id  header:x-kind  cookie:sid  sent:$.path  got:$.path  got-header:server' }); // prettier-ignore
  const onsubmit = (e) => {
    e.preventDefault();
    if (made.add(input.value)) change();
    else input.setAttribute('aria-invalid', 'true');
  };
  const remove = (name) => () => {
    made.remove(name);
    change();
  };
  const own = made.names.map((name) => el('button', { type: 'button', class: 'plain', onclick: remove(name) }, `× ${name}`)); // prettier-ignore
  return el('form', { class: 'field-form', onsubmit }, input, el('button', { class: 'plain' }, 'Add'), ...own);
}

// The list of all columns of a table, to switch them on and off.
export function columnMenu(app, table, columns, { x, y }) {
  const box = document.getElementById('menu');
  const room = app.room;
  const draw = () => {
    columns = app.grids.get(table)?.every ?? columns; // A field that became a column meanwhile is one of them
    const shown = new Set(app.columns.shown(table, columns, room).map((c) => c.key));
    const line = (c) =>
      el('label', { title: c.about ?? '' },
        el('input', { type: 'checkbox', checked: shown.has(c.key), onchange: () => {
          app.columns.toggle(table, c, shown.has(c.key));
          app.set({});
          draw();
        } }), c.title); // prettier-ignore
    const reset = () => {
      app.columns.reset(table);
      app.set({});
      draw();
    };
    const copy = (words, about, text) =>
      el('button', { type: 'button', class: 'plain', title: about, onclick: async (e) => app.copy(await text(), e.target) }, words); // prettier-ignore
    const copies = [
      SLICES[table] &&
        copy(
          'Copy JSONL',
          'The rows of the chosen time as JSON Lines: fixed order and fields, units in the first line',
          () => app.slice(SLICES[table]),
        ),
      copy('Copy TSV', 'All rows with the chosen columns', () => app.tsv(table)),
    ].filter(Boolean);
    box.replaceChildren(...copies, el('hr'), ...columns.map(line), ...(table === 'network' ? [fieldForm(app, draw)] : []), el('button', { type: 'button', class: 'plain', disabled: !app.columns.isChanged(table), onclick: reset }, 'Reset columns')); // prettier-ignore
  };
  draw();
  placeMenu(x, y);
  box.querySelector('input')?.focus();
}
function placeMenu(x, y) {
  const box = document.getElementById('menu');
  box.hidden = false;
  const { width, height } = box.getBoundingClientRect();
  box.style.left = `${Math.max(4, Math.min(innerWidth - width - 4, x))}px`;
  box.style.top = `${Math.max(4, Math.min(innerHeight - height - 4, y))}px`;
}
/** Where the menu of a press belongs: at the pointer, or below what was pressed with the keyboard. */
export function placeOf({ clientX: x, clientY: y, target }) {
  if (x || y) return { x, y };
  const { left, bottom } = target.getBoundingClientRect();
  return { x: left, y: bottom + 2 };
}
export function showMenu(x, y, ...nodes) {
  document.getElementById('menu').replaceChildren(...nodes);
  placeMenu(x, y);
}
export const hideMenu = () => (document.getElementById('menu').hidden = true);
export function menuCloses() {
  const box = document.getElementById('menu');
  let opener; // The button that has opened it, with the pointer or a key
  let isShut = false; // This press has closed the menu of its own button, so its click does not open it again
  addEventListener('pointerdown', (e) => {
    isShut = false;
    if (box.contains(e.target)) return;
    const pressed = e.target.closest?.('[aria-haspopup="menu"]');
    isShut = !box.hidden && e.button === 0 && Boolean(pressed) && pressed === opener;
    opener = undefined;
    box.hidden = true;
  });
  addEventListener('click', (e) => {
    if (isShut) e.stopImmediatePropagation();
    else if (!box.contains(e.target)) opener = e.target.closest?.('[aria-haspopup="menu"]');
    isShut = false;
  }, { capture: true }); // prettier-ignore
  // It stands where the pointer was, which is another place now.
  addEventListener('resize', () => (box.hidden = true));
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || box.hidden) return;
    box.hidden = true;
    e.stopImmediatePropagation();
  }, { capture: true }); // prettier-ignore
}
