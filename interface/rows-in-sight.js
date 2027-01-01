// The rows of a long list that are in sight, for every table and every view of code. A row has an element of its own
// for as long as it is there: what somebody marked stays that text while they scroll, and copying takes it from the
// list, so rows that are not drawn are in it too.
import { morph } from './morph.js';
import { CUT } from './short-names.js';

const lists = new WeakMap(); // Box -> { list, count, textsOf, partsOf, nameOf }
const numbers = new WeakMap(); // Element of a row -> its place in the list
let isDown = false; // Whether a button of the mouse is down

const rowIn = (box, node) => {
  let row = node;
  while (row && row.parentNode !== box) row = row.parentNode;
  return row;
};
const boxOf = (node) => {
  let box = node;
  while (box && !lists.has(box)) box = box.parentNode;
  return box;
};
// A click leaves a cursor that marks nothing. It moves to the box when the row it was in is taken out.
const isAll = (box, { anchorNode, focusNode, isCollapsed }) => !isCollapsed && anchorNode === box && focusNode === box;
const selectAll = (box) => getSelection().selectAllChildren(box);

/** Whether text is marked. What a site does may not change the page as long as it is. */
export const isMarked = () => !getSelection().isCollapsed;

// Where a thing of the list before stands in the new one, or -1. Many lists make their things anew each time.
function placeOf(thing, list, nameOf) {
  const at = list.indexOf(thing);
  if (at >= 0 || !nameOf) return at;
  const name = nameOf(thing);
  return name === undefined ? -1 : list.findIndex((other) => nameOf(other) === name);
}

// The row that was clicked last goes to the place its thing has now, as a site can add rows in front of it. Gives that
// place, or -1.
function moveClicked(box, had, list, nameOf) {
  const { isCollapsed, anchorNode } = getSelection();
  const row = isCollapsed && box.contains(anchorNode) ? rowIn(box, anchorNode) : undefined;
  if (!numbers.has(row)) return -1;
  const was = numbers.get(row);
  const before = lists.get(box).list;
  const at = before === list ? was : placeOf(before[was], list, nameOf);
  if (at < 0 || at === was) return at;
  had.get(at)?.remove();
  had.delete(was);
  had.set(at, row);
  numbers.set(row, at);
  return at;
}

// list: what the rows come from; while it is the same one, a number means the same row. from, to: those in sight.
// make(n): the element of a row. textsOf(n): its texts as they are copied. partsOf(element): the elements that show
// them. nameOf(thing): what tells it from the others, for a list whose things are made anew. isStill: a row of the same
// list never looks different, so those that are there need no second look while somebody scrolls.
export function fillRows(box, { list, count, from, to, make, textsOf, partsOf, nameOf, isStill }) {
  const isSame = lists.get(box)?.list === list;
  const marked = getSelection();
  const { anchorNode, anchorOffset } = marked;
  const all = isSame && isAll(box, marked);
  const isKept = (row) => isSame && !all && !marked.isCollapsed && marked.containsNode(row, true);
  const had = new Map([...box.children].map((row) => [numbers.get(row), row]));
  const at = lists.has(box) ? moveClicked(box, had, list, nameOf) : -1;
  lists.set(box, { list, count, textsOf, partsOf, nameOf });
  const rows = new Map();
  // Both ends of what is marked, and what the keyboard is at, stay although they are out of sight.
  for (const node of isSame ? [marked.anchorNode, marked.focusNode, document.activeElement] : []) {
    const row = box.contains(node) && rowIn(box, node);
    if (row && (node === document.activeElement || !marked.isCollapsed)) rows.set(numbers.get(row), row);
  }
  // So does the row that was clicked last, also when a site adds rows: Shift and a click mark from there.
  if (at >= 0 && at < count && (at < from || at >= to)) {
    const clicked = had.get(at);
    if (!isSame) morph(clicked, make(at));
    rows.set(at, clicked);
  }
  for (let n = from; n < to; n++) {
    const old = had.get(n);
    if (old && ((isSame && isStill) || isKept(old))) rows.set(n, old);
    else if (old) {
      morph(old, make(n));
      rows.set(n, old);
    } else {
      const row = make(n);
      numbers.set(row, n);
      rows.set(n, row);
    }
  }
  for (const [n, row] of had) if (rows.get(n) !== row) row.remove();
  // An element that is taken out and put back loses its mark, so those that stay are not moved.
  let next = box.firstChild;
  for (const n of [...rows.keys()].sort((a, b) => a - b)) {
    if (rows.get(n) === next) next = next.nextSibling;
    else box.insertBefore(rows.get(n), next);
  }
  if (all) selectAll(box);
  // A row that was moved lost the cursor in it. While a button is down the mark belongs to the mouse.
  if (at >= 0 && !isDown && marked.anchorNode !== anchorNode && box.contains(anchorNode))
    marked.collapse(anchorNode, anchorOffset);
}

// Where an end of the mark is: the row, the part of it and the letter.
function pointIn(box, node, offset, isEnd) {
  if (!box.contains(node) || node === box) {
    const row = isEnd ? box.lastElementChild : box.firstElementChild;
    return { row, n: numbers.get(row), part: isEnd ? Infinity : 0, letter: isEnd ? Infinity : 0 };
  }
  const row = rowIn(box, node);
  const parts = lists.get(box).partsOf(row);
  const n = numbers.get(row);
  const part = parts.findIndex((p) => p.contains(node));
  const range = document.createRange();
  if (part >= 0) {
    range.setStart(parts[part], 0);
    range.setEnd(node, offset);
    return { row, n, part, letter: range.toString().length };
  }
  range.setStart(node, offset);
  const next = parts.findIndex((p) => range.comparePoint(p, 0) >= 0);
  return { row, n, part: next < 0 ? Infinity : next, letter: next < 0 ? Infinity : 0 };
}

// A name that is shown shorter than it is: a piece of what is shown is no piece of the name.
const isShort = (box, { row, part }, texts) =>
  part < texts.length && lists.get(box).partsOf(row)[part].textContent !== texts[part];
const cutTo = (texts, { part, letter }) => [...texts.slice(0, part), texts[part].slice(0, letter)];
// A first cell that is cut keeps its place, so the letters of the end are taken off before.
const cutFrom = (texts, { part, letter }) => [texts[part].slice(letter), ...texts.slice(part + 1)];

// A row of a table is one line, whatever its cells hold. A line of code stays as it is.
const lineOf = (cells, of = cells.length) =>
  (of > 1 ? cells.map((c) => c.replace(/[\t\r\n]/g, ' ')) : cells).join('\t');

function textOf(box, range) {
  const { textsOf } = lists.get(box);
  const start = pointIn(box, range.startContainer, range.startOffset, false);
  const end = pointIn(box, range.endContainer, range.endOffset, true);
  const isOneCell = start.n === end.n && start.part === end.part;
  if (isOneCell && isShort(box, start, textsOf(start.n))) {
    // With the place where letters are left out in it, the name is meant and not what is drawn of it.
    return String(range).includes(CUT) ? lineOf([textsOf(start.n)[start.part]], 2) : undefined;
  }
  const lines = [];
  for (let n = start.n; n <= end.n; n++) {
    const texts = textsOf(n);
    let cells = texts;
    if (n === end.n && end.part < texts.length) {
      const letter = end.letter && isShort(box, end, texts) ? Infinity : end.letter;
      cells = cutTo(cells, { part: end.part, letter });
    }
    if (n === start.n) {
      const { part } = start;
      const letter = isShort(box, start, texts) ? 0 : start.letter;
      cells = part < cells.length ? cutFrom(cells, { part, letter }) : [];
    }
    lines.push(lineOf(cells, texts.length));
  }
  // Three clicks mark a line up to the beginning of the next one.
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines.join('\n');
}

/** What is marked, with the rows that are not drawn. */
export function markedText() {
  const marked = getSelection();
  if (marked.isCollapsed) return '';
  const box = boxOf(marked.anchorNode) ?? boxOf(marked.focusNode);
  if (!box) return String(marked);
  if (isAll(box, marked)) {
    const { count, textsOf } = lists.get(box);
    return Array.from({ length: count }, (_, n) => lineOf(textsOf(n))).join('\n');
  }
  return textOf(box, marked.getRangeAt(0)) || String(marked);
}

let downAt = [0, 0]; // Where the button of the mouse went down
/** Whether the press that just ended marked text. One that did not move opens what it is on, also in marked text. */
export const hasMarked = (e) =>
  isMarked() && (e.detail > 1 || e.shiftKey || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 3);

let pressed; // The list that was pressed last
// After a click into what is marked the browser has no cursor at all, so Shift and the next click would mark nothing.
function keepCursor({ target, clientX, clientY, shiftKey }) {
  const box = boxOf(target);
  const at = box && !shiftKey && document.caretPositionFromPoint(clientX, clientY);
  if (!box?.contains(at?.offsetNode)) return;
  setTimeout(() => {
    const marked = getSelection();
    if (!marked.rangeCount && at.offsetNode.isConnected) marked.collapse(at.offsetNode, at.offset);
  });
}
const isField = (node) => /^(INPUT|SELECT|TEXTAREA)$/.test(node?.tagName) || node?.isContentEditable;

/** Copying and Ctrl+A for all lists of the page. */
export function listenForMarks() {
  addEventListener(
    'pointerdown',
    (e) => {
      pressed = boxOf(e.target) ?? undefined;
      downAt = [e.clientX, e.clientY];
      isDown = true;
    },
    true,
  );
  for (const end of ['pointerup', 'pointercancel']) addEventListener(end, () => (isDown = false), true);
  addEventListener('click', keepCursor);
  addEventListener('copy', (e) => {
    if (isField(document.activeElement) || !isMarked()) return;
    e.clipboardData.setData('text/plain', markedText());
    e.preventDefault();
  });
  addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'a') return;
    if (isField(document.activeElement) || !pressed?.isConnected) return;
    e.preventDefault();
    selectAll(pressed);
  });
}
