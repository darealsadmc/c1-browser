// One line of code as elements: its place in the file, the tokens in their colours, and what was recorded there.
import { CONTINUED, INDENT, piecesOf } from './code-layout.js';
import { count, el, fnOf, plural } from './format.js';
import { addressesAt, drawn, roleOf } from './syntax.js';
import { KIND } from './tokens.js';

const MOST = 3000; // Characters of a line that are drawn
const NOTES = 3; // Notes behind a line
const VALUE = 60; // Letters of a value in a note

// The marks of a sorted list that begin in from..to.
export function within(list, from, to) {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle].at < from) low = middle + 1;
    else high = middle;
  }
  const out = [];
  for (let n = low; n < list.length && list[n].at < to; n++) out.push(list[n]);
  return out;
}

// Parts a piece at the ends of the ranges that touch it: { at, end, as: classes, data, text }. A range with a `text` is
// shown as that, a name somebody gave; when another range parts it, all of it stands in the first part.
function parted(piece, ranges) {
  const end = piece.at + piece.text.length;
  const mine = piece.added ? [] : ranges.filter((r) => r.at < end && r.end > piece.at);
  if (!mine.length) return [{ text: piece.text, ranges: [] }];
  const cuts = [...new Set([piece.at, end, ...mine.flatMap((r) => [r.at, r.end])])]
    .filter((c) => c >= piece.at && c <= end)
    .sort((a, b) => a - b);
  return cuts.slice(0, -1).map((from, n) => {
    const on = mine.filter((r) => r.at <= from && r.end > from);
    const other = on.find((r) => r.text !== undefined);
    const own = piece.text.slice(from - piece.at, cuts[n + 1] - piece.at);
    return { text: other ? (other.at === from ? other.text : '') : own, ranges: on };
  });
}

// The addresses in texts and comments, of which a line can show the middle, and in what is no code at all.
const TEXTS = new Set([KIND.string, KIND.template, KIND.comment]);
const linksIn = ({ text, layout }, pieces) =>
  pieces
    .filter((p) => TEXTS.has(p.kind) || !layout.tokens.size)
    .flatMap(({ n, at, text: own }) => {
      const { size, starts, ends } = layout.tokens;
      if (!size) return addressesAt(text, Math.max(0, at - MOST), at + Math.min(own.length, MOST) + MOST);
      return addressesAt(text, Math.max(starts[n], at - MOST), Math.min(ends[n], at + MOST));
    });

// The spaces a line of the file itself begins with.
const isInset = (piece) => piece.kind < 0 && !piece.added && !piece.text.trim();

// Brackets stay plain in a packed script as it is: they are half of its elements, and a screen of it would be drawn
// slower for colours that are of use where the nesting can be seen.
function tokensOf(doc, pieces, ranges, asIs) {
  const isPlain = asIs && doc.layout.packed;
  const parts = [];
  let room = MOST;
  for (const piece of pieces) {
    if (room <= 0) break;
    const role = piece.kind < 0 ? undefined : roleOf(doc.text, doc.layout.tokens, piece.n, isPlain);
    const shown = { ...piece, text: piece.text.slice(0, room) };
    for (const { text, ranges: on } of parted(shown, ranges))
      parts.push({
        text,
        as: [piece === pieces[0] && isInset(piece) ? 'inset' : role && `is-${role}`, ...on.map((r) => r.as)],
        data: on.length ? Object.assign({}, ...on.map((r) => r.data)) : undefined,
      });
    room -= piece.text.length;
  }
  const out = drawn(parts);
  const left = pieces.reduce((n, p) => n + p.text.length, 0) - MOST;
  if (left > 0) out.push(el('span', { class: 'more' }, `… ${count(left)} more characters`));
  return out;
}

const times = (n) => (n > 1 ? ` ×≥${count(n)}` : '');
const cut = (text) => (text.length > VALUE ? `${text.slice(0, VALUE)}…` : text);
// What stands behind the line. The texts of a page are only ever text; the boxes say that this is not code.
function notesOf({ sites, calls, functions }, { resultOf }) {
  const notes = [
    ...functions
      .filter((f) => f.from.length || f.ms)
      .map((f) => ({
        data: { 'data-function': f.key },
        kind: 'xref',
        text: f.from.length
          ? `← ${f.from.length > 1 ? `${count(f.from.length)} call sites` : fnOf(f.from[0].who)}`
          : '← browser',
        title: [
          ...f.from.slice(0, 20).map((c) => `${fnOf(c.who)} ${c.who.line}:${c.who.column}  ${count(c.n)} events`),
          f.runs && `entered by the browser ${count(f.runs)} times`,
        ]
          .filter(Boolean)
          .join('\n'),
      })),
    // A value of a body has one note for all its readings.
    ...sites.filter((s) => s.note).map((s) => ({ data: { 'data-at': s.at }, kind: s.events[0].kind, ...s.note })),
    ...sites
      .filter((s) => !s.note)
      .flatMap((s) =>
        s.events.map((e) => {
          const result = resultOf(e.id);
          return {
            data: { 'data-id': e.id },
            kind: e.kind,
            isWay: e.op === 'get' && result.startsWith('object '),
            text: `${e.target}${result ? ` ${cut(result)}` : ''}${times(e.calls)}`,
            title: `${e.op} ${e.target}\n${result.slice(0, 1000)}\n${count(e.n)} events, at least ${count(e.calls)} calls`,
          };
        }),
      ),
    ...calls.flatMap((s) =>
      s.to.map((c) => ({
        data: { 'data-call': c.key, 'data-at': s.at },
        kind: 'xref',
        text: `→ ${fnOf(c.who)}`,
        title: `${fnOf(c.who)}  ${count(c.n)} events behind this call`,
      })),
    ),
  ];
  // An object that was read on the way to a value says the least, so it comes last.
  notes.sort((a, b) => !!a.isWay - !!b.isWay);
  const shown = notes
    .slice(0, NOTES)
    .map((n) =>
      el('button', { type: 'button', class: 'note', 'data-kind': n.kind, title: n.title, ...n.data }, n.text),
    );
  if (notes.length > NOTES)
    shown.push(
      el(
        'span',
        {
          class: 'note soft',
          title: notes
            .slice(NOTES, 40)
            .map((n) => n.text)
            .join('\n'),
        },
        `+${count(notes.length - NOTES)}`,
      ),
    );
  return shown;
}

// The word at a place, to mark it.
export const wordAt = (text, at) => /^(?:[\w$]+|[^\s\w])/.exec(text.slice(at, at + 200))?.[0].length ?? 1;

// What a line is moved in, with a mark at each step.
const inset = (text) => text && el('span', { class: 'inset' }, text);
const insetOf = (lines, line) => inset(' '.repeat(lines.indent[line] === CONTINUED ? 0 : lines.indent[line] * INDENT));
// doc: { text, layout, places }, line: its number, state: { asIs, closed, chosen, here: [at, end], hits }, marks: of
// code-marks.js, in which a site can have a `note` { text, title } for all of it.
export function lineOf(doc, line, state, marks, about) {
  const lines = state.asIs ? doc.layout.raw : doc.layout.pretty;
  const [from, to] = [lines.at[line], lines.at[line + 1] ?? doc.text.length + 1];
  const here = {
    sites: within(marks.sites, from, to),
    calls: within(marks.calls, from, to),
    functions: within(marks.functions, from, to),
  };
  const pieces = piecesOf(doc.text, doc.layout, line, state);
  const ranges = [
    ...linksIn(doc, pieces),
    ...here.calls.map((s) => ({
      at: s.at,
      end: s.at + wordAt(doc.text, s.at),
      as: 'link',
      data: { 'data-call': s.to.length === 1 ? s.to[0].key : '', 'data-at': s.at },
    })),
    ...here.sites.map((s) => ({
      at: s.at,
      end: s.end ?? s.at + wordAt(doc.text, s.at),
      as: 'site',
      data: {
        'data-kind': s.events[0].kind,
        ...(s.events.length === 1 && !s.note ? { 'data-id': s.events[0].id } : { 'data-at': s.at }),
      },
    })),
    ...within(state.given ?? [], from, to).map((g) => ({
      at: g.at,
      end: g.end,
      as: 'given',
      text: g.isShort ? `${doc.text.slice(g.at, g.end)}: ${g.name}` : g.name,
      data: { title: g.title },
    })),
    ...(state.here ? [{ at: state.here[0], end: state.here[1], as: 'here' }] : []),
    ...within(state.hits, from - state.hitSize, to).map((h) => ({
      at: h.at,
      end: h.end,
      as: h.at === state.hit ? 'hit now' : 'hit',
    })),
  ];
  // A body has numbers for its lines, a script the place in its file.
  const place = lines.number ? { said: lines.number[line] || '' } : doc.places.placeOf(from);
  const said = place.said ?? `${place.line}:${place.column}`;
  const closed = state.closed.has(line);
  const kind = here.sites[0]?.events[0].kind ?? (here.calls.length ? 'call' : undefined);
  const code = el('span', { class: 'text' }, insetOf(lines, line), ...tokensOf(doc, pieces, ranges, state.asIs));
  if (closed) {
    const inner = lines.at[lines.fold[line]];
    const marked = within(marks.sites, to, inner).length;
    code.append(
      el(
        'button',
        { type: 'button', class: 'note', 'data-turn': line, title: 'Open' },
        `… ${plural(lines.fold[line] - line - 1, 'line')}${marked ? `, ${count(marked)} marked` : ''}`,
      ),
    );
  }
  return el(
    'div',
    { class: 'line', 'data-line': line, 'aria-selected': line === state.chosen ? 'true' : undefined },
    el(
      'span',
      { class: 'gutter' },
      el('span', { class: 'dot', 'data-kind': kind, title: kind && 'Recorded' }),
      el('span', { class: 'place', title: `offset ${from}` }, said),
      lines.fold[line]
        ? el('button', {
            type: 'button',
            class: 'turn',
            'data-turn': line,
            'aria-expanded': String(!closed),
            'aria-label': closed ? 'Open' : 'Close',
          })
        : el('span', { class: 'turn' }),
    ),
    code,
    ...notesOf(here, about),
  );
}
