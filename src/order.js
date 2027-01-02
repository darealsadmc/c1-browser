// In which order the browser started a page's code: timers, events, messages, answers. engine/turns.h writes it down,
// this reads it and finds where two runs part.
import { Packer, Unpacker } from './answers.js';
import { Buffer } from './platform.js';

// Names of CauseType in engine/causes.h.
const TYPES = {
  1: 'task',
  2: 'event',
  3: 'callback',
  4: 'answer',
  5: 'message',
  6: 'several answers',
  7: 'script',
  8: 'parser',
  9: 'network',
  10: 'answered',
};
const UNKNOWN = 'not known';
// Since the 53rd build: a promise of the browser was kept, and what waited for it ran. `answer` is another turn: a
// function that was called while that code ran.
const isAnswered = (what) => what.startsWith('answered ');

// The number in a blob's address and the query of any other differ from visit to visit.
export const withoutNonce = (url) =>
  url.startsWith('blob:') ? url.replace(/\/[^/]*$/, '') : url.replace(/[?#].*$/, '');

// In a replay the engine says how much white space stood before a script now and then. This is the place in the
// recorded text: the same rule as MadeScripts::Recorded() in engine/made_scripts.h.
function placeThen({ line, column }, match) {
  if (!match) return { line, column };
  const in_ = new Unpacker(match);
  const [, , lines, columns, linesThen, columnsThen] = Array.from({ length: 6 }, () => in_.varint());
  const inside = Math.max(0, line - lines);
  return { line: inside + linesThen, column: inside === 1 ? Math.max(0, column - columns) + columnsThen : column };
}

export class OrderBook {
  #threads = new Map();

  add(r) {
    const at = `${r.process}:${r.stream}`;
    const f = r.fields;
    const thread = () => {
      if (!this.#threads.has(at))
        this.#threads.set(at, {
          worker: false,
          scripts: new Map(),
          moved: new Map(),
          causes: new Map(),
          places: new Map(),
          turns: [],
        });
      return this.#threads.get(at);
    };
    if (r.kind === 'StreamBegin') thread().worker = f.type === 'worker';
    else if (r.kind === 'RealmBegin') {
      const t = thread();
      t.path ??= f.path;
      // A replay opens the page in a tab that is there already, so its thread begins with an empty document.
      if (!t.url || (t.url === 'about:blank' && t.path === f.path)) t.url = f.url;
      // Frames of one page can run the same script. This tells them apart; the outermost page goes without.
      if (f.path && f.path !== '0' && !thread().worker) thread().places.set(r.realm, ` in ${f.path}`);
    } else if (r.kind === 'ScriptCompiled' || r.kind === 'ScriptSeen')
      thread().scripts.set(f.script, f.url || f.name || '');
    else if (r.kind === 'ScriptMatch') thread().moved.set(f.script, f.value);
    else if (r.kind === 'Cause') {
      const { type, name, script, stack, path: of, cause: because } = f;
      thread().causes.set(f.task, { type, name, script, place: stack?.[0], of, because, realm: r.realm });
    } else if (r.kind === 'Turns' && f.value) this.#turns(thread().turns, f.value);
  }
  #turns(turns, bytes) {
    const in_ = new Unpacker(bytes);
    for (let at = 0; !in_.done;) {
      const turn = { cause: in_.varint(), count: in_.varint(), began: at + in_.varint() };
      at = turn.count > 1 ? turn.began + in_.varint() : turn.began;
      turns.push(turn);
    }
  }

  // [{ thread, url, path, worker, turns: [[what, how many times in a row], ...] }], one for each thread that ran
  // something. `until`: only what began by then, in microseconds of the recording's clock.
  threads(until = Infinity) {
    return [...this.#threads]
      .map(([at, t]) => [at, { ...t, turns: t.turns.filter((turn) => turn.began <= until) }])
      .filter(([, t]) => t.turns.length)
      .map(([thread, { url = '', path = '', worker, scripts, moved, causes, places, turns }]) => {
        const where = (place) => {
          const { line, column } = placeThen(place, moved.get(place.script));
          return `${withoutNonce(scripts.get(place.script) ?? '')}:${line}:${column}`;
        };
        const words = (number) => {
          const c = causes.get(number);
          if (!c) return UNKNOWN;
          // The event that hands over a message: the message says more, because it names its sender.
          if (TYPES[c.type] === 'event' && TYPES[causes.get(c.because)?.type] === 'message') return words(c.because);
          // The moment an answer let the code go on that waited for it. The answer says for whom.
          if (TYPES[c.type] === 'answered') {
            const answer = words(c.because);
            return answer.startsWith('answer ') ? answer.replace('answer', 'answered') : UNKNOWN;
          }
          const from = c.place
            ? ` from ${where(c.place)}`
            : c.script
              ? ` ${withoutNonce(scripts.get(c.script) ?? '')}`
              : c.of
                ? ` of ${c.of}`
                : '';
          return `${TYPES[c.type] ?? c.type} ${c.name ?? ''}`.trim() + from + (places.get(c.realm) ?? '');
        };
        const out = [];
        // Two reasons can read the same: the numbers also tell apart what brought them about.
        for (const { cause, count } of turns) {
          const what = words(cause);
          if (out.at(-1)?.[0] === what) out.at(-1)[1] += count;
          else out.push([what, count]);
        }
        return { thread, url, path, worker, turns: out };
      });
  }
}

// The turns of one thread as engine/turn_tape.h reads them: how many in a row, and the text, or nothing and the number
// of a text that came before. What has no known reason cannot be waited for. The engine makes the same texts; both have
// to change together. Nothing waits for the network either, since an answer that never comes would hold up all that is
// behind it. But no answer should be there before the code that ran before it: its place is written behind the turns.
// Nothing waits for `answered` for the same reason; the answer of the network that brings it has its place already.
// An XMLHttpRequest says `load` while its answer ends, and the end is written down after that. So events right before
// an answer are taken for its own: waiting for them would be waiting for itself.
export function packTurns(turns) {
  const out = new Packer();
  const texts = new Map();
  const arrivals = []; // [behind how many entries, text]
  let entries = 0;
  let own = 0; // So many of them are events since the last other turn or answer
  for (const [what, count] of turns) {
    if (what === UNKNOWN || isAnswered(what)) continue;
    if (what.startsWith('network ')) {
      for (let i = 0; i < count; i++) arrivals.push([entries - own, what]);
      own = 0;
      continue;
    }
    entries++;
    own = what.startsWith('event ') ? own + 1 : 0;
    out.varint(count);
    const known = texts.get(what);
    if (known === undefined) {
      const text = Buffer.from(what, 'latin1');
      texts.set(what, texts.size);
      out.text(text);
    } else {
      out.varint(0);
      out.varint(known);
    }
  }
  if (arrivals.length && entries) out.varint(0);
  let last = 0;
  for (const [behind, what] of entries ? arrivals : []) {
    const text = Buffer.from(what, 'latin1');
    out.varint(behind - last);
    out.text(text);
    last = behind;
  }
  return out.bytes();
}

// Turns that are no code of the page: where the parser of a document stopped and went on, and when an answer from the
// network had arrived. They are recorded since the 52nd build.
const isMoment = ([what]) => /^(parser|network) /.test(what);
// Without them, and what they stood between is one entry again when it is the same.
function codeOf(turns, knowsAnswers) {
  const out = [];
  for (const [what, count] of turns) {
    if (isMoment([what]) || (!knowsAnswers && isAnswered(what))) continue;
    if (out.at(-1)?.[0] === what) out.at(-1)[1] += count;
    else out.push([what, count]);
  }
  return out;
}
// Whether the recording says how far each document was read when other code ran. A worker has no document.
export const knowsParser = (threads) => threads.some((t) => t.turns.some(([what]) => what.startsWith('parser ')));

const total = (turns) => turns.reduce((n, [, count]) => n + count, 0);

// Where each thread of a replay leaves the recorded order of its code.
export function compareOrder(recorded, replayed) {
  const knowsAnswers = recorded.some((t) => t.turns.some(([what]) => isAnswered(what)));
  const left = recorded.map((t) => ({ ...t, turns: codeOf(t.turns, knowsAnswers) }));
  return replayed.map(({ url, path = '', worker, turns: all }) => {
    const turns = codeOf(all, knowsAnswers);
    const alike = (t) => t.worker === worker && withoutNonce(t.url) === withoutNonce(url);
    const there = path ? left.findIndex((t) => alike(t) && t.path === path) : -1;
    const i = there < 0 ? left.findIndex(alike) : there;
    if (i < 0) return { url, worker, turns: total(turns), same: 0, recorded: 0 };
    const [before] = left.splice(i, 1);
    const report = { url, worker, turns: total(turns), recorded: total(before.turns) };
    const n = turns.findIndex(([what, count], k) => what !== before.turns[k]?.[0] || count !== before.turns[k][1]);
    if (n < 0) {
      // The recording may go on where the replay ended.
      const next = before.turns[turns.length];
      return { ...report, same: report.turns, ...(next && { expected: next[0] }) };
    }
    const [what, count] = turns[n];
    const [expected, times] = before.turns[n] ?? [];
    // The same thing a different number of times: they part after the smaller number.
    const common = what === expected ? Math.min(count, times) : 0;
    const then = (list, k, own) => (what === expected && own <= common ? list[k + 1]?.[0] : list[k]?.[0]);
    return {
      ...report,
      same: total(turns.slice(0, n)) + common,
      expected: then(before.turns, n, times),
      got: then(turns, n, count),
    };
  });
}
