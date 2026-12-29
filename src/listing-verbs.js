// Code to read for an agent: laid out in lines, each with its place in the file, and beside it what was recorded there.
// The same lines and marks as the Code view. Part of the harness in verbs.js.
import { layoutOf, lineAt, piecesOf } from './code-layout.js';
import { marksOf, sameText } from './code-marks.js';
import { placed, scriptAt } from './execution-verbs.js';
import { itemLine } from './follow.js';
import { callersOf } from './overview.js';
import { choosePages } from './pages-of.js';
import { Places } from './places.js';
import { KIND } from './tokens.js';
import { fromPage } from './untrusted.js';

const LONGEST = 400; // Letters of one line
const BEFORE = 12; // Lines before a place, when its function begins further up
const MARKS = 60;
const COMMENTS = 20;

const limited = (list, most) => ({
  total: list.length,
  items: list.slice(0, most),
  ...(list.length > most && { left_out: list.length - most }),
});

// Where to begin: a line after the last page, a place in the file, or the code behind an event.
function wantedOf(opened, { script, event, caller = 1, line, column = 1 }) {
  if ((script === undefined) === (event === undefined)) throw new Error('Give a script or an event');
  if (event === undefined) {
    return { script: scriptAt(opened, script), who: line === undefined ? undefined : { line, column } };
  }
  const callers = callersOf(opened.itemOf(event));
  const who = callers[caller - 1];
  if (!who) throw new Error(`Event ${event} has ${callers.length} known callers`);
  const found = opened.session.scripts[who.script];
  if (!found) throw new Error('The code at this place was not recorded');
  return { script: found, who };
}

/** The smallest function around a character: { name, from, to }. */
export function innermost(tokens, at) {
  const f = tokens.functions.findLast((g) => g.at <= at && tokens.ends[g.close] > at);
  return f && { name: f.name, from: f.at, to: tokens.ends[f.close] };
}

// One line as text. Words of comments can be kept apart, as everywhere for a model.
function written(doc, line, apart) {
  const inset = ' '.repeat(doc.layout.pretty.indent[line] === 65535 ? 0 : doc.layout.pretty.indent[line] * 2);
  const pieces = piecesOf(doc.text, doc.layout, line, { asIs: false });
  const text = pieces.map((p) => (apart && p.kind === KIND.comment ? '/**/' : p.text)).join('');
  const cut = text.length > LONGEST ? `${text.slice(0, LONGEST)}… ${text.length - LONGEST} more characters` : text;
  return inset + cut;
}

// The lines to show: those after a page before, or from the function around a place, or a little above it.
function windowOf({ layout: { pretty, tokens } }, at, { lines = 60, after }) {
  const around = at === undefined ? undefined : innermost(tokens, at);
  let begin = after ?? 0;
  if (after === undefined && at !== undefined) {
    const here = lineAt(pretty, at);
    const start = around ? lineAt(pretty, around.from) : 0;
    begin = here - start < lines / 2 ? start : Math.max(0, here - Math.min(BEFORE, Math.floor(lines / 3)));
  }
  return { around, begin, end: Math.max(begin, Math.min(pretty.size, begin + lines)) };
}

// What was recorded at the characters from..to of a script, in the order of the code.
function marksIn(opened, script, [low, high], spot, { page, from_ms: from = 0, to_ms: to = Infinity, hide }) {
  const { items } = choosePages(opened, page);
  const chosen = items.filter((i) => i.at - opened.started >= from && i.at - opened.started < to);
  const copies = sameText(opened.session.scripts, script);
  const marks = marksOf(chosen, new Map(copies.map((s) => [s.id, new Places(s.source, s)])));
  const inside = (list) => list.filter((m) => m.at >= low && m.at < high);
  const recorded = inside(marks.sites).flatMap(({ at, events }) =>
    events.map((e) => ({ at: spot(at), events: e.n, at_least: e.calls, last: lastOf(opened, e.id, hide) })),
  );
  const calls = inside(marks.calls).flatMap(({ at, to: called }) =>
    called.map((c) => ({ at: spot(at), events: c.n, function: placed(opened, c.who) })),
  );
  const callers = inside(marks.functions).flatMap(({ at, from: list }) =>
    list.map((c) => ({ at: spot(at), events: c.n, caller: placed(opened, c.who) })),
  );
  return {
    ...(copies.length > 1 && { copies: copies.length }),
    ...(recorded.length && { recorded: limited(recorded, MARKS) }),
    ...(calls.length && { calls: limited(calls, MARKS) }),
    ...(callers.length && { callers: limited(callers, MARKS) }),
  };
}

export function listing(opened, o, apart = false, hide = (v) => v) {
  const { script, who } = wantedOf(opened, o);
  const { source: text, url } = script;
  if (typeof text !== 'string') throw new Error('This script has no recorded text');
  const doc = { text, layout: layoutOf(text), places: new Places(text, script) };
  const { pretty } = doc.layout;
  const at = who && doc.places.offsetOf(who);
  if (who && at === undefined) throw new Error(`The script has no line ${who.line}, column ${who.column}`);
  const { around, begin, end } = windowOf(doc, at, o);
  const spot = (offset) => Object.values(doc.places.placeOf(offset)).join(':');
  const range = [pretty.at[begin] ?? text.length + 1, end < pretty.size ? pretty.at[end] : text.length + 1];
  const rows = [];
  for (let n = begin; n < end; n++) rows.push(`${spot(pretty.at[n])}\t${written(doc, n, apart)}`);
  const comments = apart ? commentsIn(doc, ...range) : [];
  const named = around && { from: around.from, to: around.to, at: spot(around.from) };
  return {
    ...opened.scriptOf(script),
    size: text.length,
    total: pretty.size,
    ...(at !== undefined && { here: { at: spot(at), offset: at } }),
    ...(named && { function: { ...named, data: fromPage('script', { fn: around.name }) } }),
    code: fromPage('script', { url, text: rows.join('\n') }),
    ...marksIn(opened, script, range, spot, { ...o, hide }),
    ...(comments.length && { comments: limited(comments, COMMENTS) }),
    ...(end < pretty.size && { more: `after: ${end}` }),
  };
}
// The last event of a call, with its value.
function lastOf(opened, id, hide) {
  const item = opened.session.items[id - 1];
  const shown = (v) => (typeof v === 'string' ? hide(v) : v);
  const { who: _, ...rest } = item;
  return itemLine(opened, { ...rest, value: shown(item.value), args: item.args?.map(shown) });
}
function commentsIn({ text, layout: { tokens } }, low, high) {
  const out = [];
  for (let n = 0; n < tokens.size && tokens.starts[n] < high; n++) {
    const [offset, end] = [tokens.starts[n], tokens.ends[n]];
    if (tokens.kinds[n] !== KIND.comment || end <= low) continue;
    out.push(fromPage('comment', { offset, text: text.slice(offset, Math.min(end, offset + 1000)) }));
  }
  return out;
}

export function listingVerbs({ int, flag, open, recording, typed, hide }) {
  return {
    listing: {
      about:
        'Read code laid out in lines, also packed code, with what was recorded in it. Every line of the text begins with line:column in the file. recorded: browser calls made there, with the last event; calls: function called from there; callers: who called a function that begins there. events counts recorded events, at_least calls. Begin with a script, a place in it, or the event whose code you want.',
      args: ['recording', 'script'],
      need: ['recording'],
      props: {
        recording,
        script: int('Script, by its number from scripts'),
        event: int('Instead of a script: the code this event came from'),
        caller: int('With event: 1 is the calling function, 2 the one that called it, and so on', 1, 100),
        line: int('With script: begin at this line of the file'),
        column: int('With line: column, default 1'),
        page: int('Count only what this page did, by its number'),
        from_ms: int('Marks since this millisecond, included', 0),
        to_ms: int('Marks until this millisecond, not included', 0),
        lines: int('How many lines, default 60', 1, 1000),
        after: int('Leave out this many lines, to read on', 0),
        raw: flag('Leave the comments in the code'),
      },
      run: ({ recording: source, raw, ...o }) => listing(open(source), o, typed && !raw, hide),
    },
  };
}
