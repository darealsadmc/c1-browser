// Two stores of the lift in Rust answer every question as those in JavaScript do: the states of a VM, src/vm-states.js,
// and what variables hold before a run, src/values-before.js. `C1_SEED` and `C1_COUNT` choose other random recordings.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomFrom } from '../src/chosen-inputs.js';
import { OTHER, Ref } from '../src/shadow.js';
import { ValuesBefore } from '../src/values-before.js';
import { LOST, States } from '../src/vm-states.js';
import { answersOf, skip } from './core.js';

const [SEED, COUNT] = [Number(process.env.C1_SEED ?? 1), Number(process.env.C1_COUNT ?? 300)];
const refs = Array.from({ length: 9 }, (_, n) => new Ref(n, 'object', ''));
// A value as it stands in a line, and what it is here
const VALUES = [0, 1, 2, 7, 1.5, 'a', 'ab', '', true, false, null].map((v) => [v, v]);
VALUES.push([{ n: '-0' }, -0], [{ n: 'NaN' }, NaN], [{ u: 0 }, undefined], [{ x: 0 }, OTHER]);
for (const n of [1, 3, 4]) VALUES.push([{ o: n }, refs[n]]);
const ANY = [...VALUES, ['lost', LOST]];

/** What the lift tells of a run, in a random order. `isLong`: with lists of more than a thousand entries */
export function recordingOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const spot = () => (below(3) ? [1 + below(3), below(5)] : [below(2), 1 + below(2), below(3)]);
  const by = () => [below(3), ...(below(4) ? [below(3)] : [])];
  const [lines, runs] = [[], 1 + below(3)];
  let [steps, at] = [0, 0];
  const begin = () => {
    at += below(3);
    lines.push(['begin', any([0, 1, 2, 3, 4, { n: '-0' }, 'text']), below(4), below(runs), at]);
    steps++;
  };
  begin();
  const step = () => (below(3) ? steps - 1 : below(steps));
  const happens = [
    begin,
    begin,
    begin,
    () => lines.push(['kind', below(steps), below(4)]),
    ...Array(4).fill(() => lines.push(['read', spot(), below(runs), any(VALUES)])),
    ...Array(4).fill(() => lines.push(['write', spot(), below(runs), any(ANY), step()])),
    () =>
      lines.push([
        'shorten',
        1 + below(3),
        below(4),
        below(5),
        below(runs),
        step(),
        ...by().concat(0).slice(0, 2),
        [below(5)],
      ]),
    () => lines.push(['change', [1 + below(3), below(5)], any(ANY), steps - 1 - (steps > 1 ? below(2) : 0), ...by()]),
    () => below(3) || lines.push(['lose', 1 + below(3), steps - 1, ...by()]),
    () => below(6) || lines.push(['shorten', 1 + below(3), below(3), below(2) ? 1002 : 1000, 0, steps - 1, 0, 1, []]),
  ];
  for (let n = 0; n < 20 + below(60); n++) any(happens)();
  return lines;
}
/** Two places of functions of the language are told apart up to 252 of them. */
function manyCalls() {
  const lines = [['begin', 1, 0, 0, 0]];
  for (let n = 0; n < 300; n++) lines.push(['change', [1, n % 5], [n, n], 0, n, n % 7]);
  return [...lines, ['begin', 2, 0, 0, 1]];
}

const keyOf = (spot) => (spot.length === 2 ? spot.join('.') : `${spot[0]}:f${spot[1]}.r${spot[2]}`);
const callOf = (name, code) => ({ name, code: { number: code } });
const HAPPENS = {
  begin: (states, pc, kind, run, at) => states.begin({ pc: pc?.n ? -0 : pc, kind, run, at }),
  kind: (states, step, kind) => states.isKind(step, kind),
  read: (states, spot, run, [, v]) => states.read(keyOf(spot), keyOf(spot), run, v),
  write: (states, spot, run, [, v], step) => states.write(keyOf(spot), keyOf(spot), run, v, step),
  shorten: (states, holder, from, to, run, step, _name, _code, kept) =>
    states.shorten(holder, { from, to }, run, step, (_, n) => kept.includes(n)),
  change: (states, spot, [, v], step, name, code) => states.change(keyOf(spot), v, step, callOf(name, code)),
  lose: (states, holder, step, name, code) => states.lose(holder, step, callOf(name, code)),
};
const told = (v) => {
  if (v === LOST) return '?';
  if (v === OTHER) return 'Other';
  if (v instanceof Ref) return `object ${v.id}`;
  if (typeof v === 'string') return JSON.stringify(v);
  return Object.is(v, -0) ? '-0' : String(v);
};
const known = (held) => (held ? told(held.v) : '?');
const write = (one) => {
  if (!one) return '-';
  // Nobody asks which function it was when a list got too short to say what is gone; in Rust it has a number.
  const { name, code } = one.by ?? {};
  const how = one.by ? `${name === 'length' ? 0 : name} of ${name === 'length' ? 1 : (code.number ?? -1)}` : one.how;
  return `${one.id}=${told(one.v)} by ${one.step} ${how}`;
};
function fromJavaScript(lines) {
  const states = new States();
  for (const [what, ...given] of lines) HAPPENS[what](states, ...given);
  states.done();
  const out = states.places.map(({ key, run, seen = -1, holder }, id) => {
    const isFound = states.id(key) === id && states.cellsOf(holder).includes(id);
    const begun = states.places[id].first >= 0 ? told(states.beginning(id)) : '?';
    const [end, times] = [known(states.end(id)), states.timesWritten(id)];
    return `place ${id} ${run} ${seen} ${isFound} ${begun} ${end} ${times} ${[...states.history(id)].map(write).join(', ')}`;
  });
  for (let n = 0; n < states.length; n++) {
    const { pc, kind, run, at } = states.step(n);
    const own = states.ownWrites(n).map(({ id, v }) => `${id}=${told(v)}`);
    const [next, here, now] = [states.next(n), states.lastHere(n), states.stepAt(at)];
    out.push(`step ${n} ${told(pc)} ${kind} ${run} ${next} ${here} ${now} ${own.join(', ')}`);
    const all = [...states.written(n, n + 1 + (n % 4))].sort((a, b) => a - b);
    out.push(`written {${all.join(', ')}}`);
    for (let id = 0; id < states.places.length; id++) {
      const [v, writer, following] = [states.value(id, n), states.writer(id, n), states.following(id, n)];
      out.push(`${known(v)} | ${write(writer)} | ${write(following)}`);
    }
  }
  return out;
}
/** What the core answers to each of these recordings */
function fromCore(recordings) {
  const plain = (part) => (Array.isArray(part) && VALUES_IN.has(part) ? part[0] : part);
  return answersOf('states', recordings.map((lines) => lines.map((line) => line.map(plain)))); // prettier-ignore
}
const VALUES_IN = new Set(ANY);

test('the core answers the same about the states of a VM', { skip }, () => {
  const recordings = Array.from({ length: COUNT }, (_, n) => recordingOf(SEED + n));
  const told = fromCore(recordings);
  assert.equal(told.length, COUNT);
  for (const [n, lines] of recordings.entries()) {
    const mine = fromJavaScript(lines);
    const at = mine.findIndex((one, k) => one !== told[n][k]);
    if (at >= 0) assert.fail(`recording ${SEED + n}, answer ${at}: "${told[n][at]}" is "${mine[at]}" in JavaScript`);
    assert.equal(told[n].length, mine.length);
  }
});
test('so many functions of the language that some are not told apart', { skip }, () => {
  const lines = manyCalls();
  for (const line of lines) if (line[0] === 'change') VALUES_IN.add(line[2]);
  assert.deepEqual(fromCore([lines])[0], fromJavaScript(lines));
});

// ---- What variables hold before a run
/** What functions outside of any run do, with calls inside of each other and objects that only a later run uses */
function beforeRuns(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const [lines, open] = [[], []];
  let [calls, nodes, run] = [0, 0, 0];
  const enter = () => {
    open.push([++calls, 1 + below(3)]);
    lines.push(['enter', ...open.at(-1)]);
  };
  const happens = [
    enter,
    () => open.length && lines.push(['leave', ...open.splice(below(4) ? -1 : below(open.length), 1)[0]]),
    ...Array(3).fill(() => open.length && lines.push(['put', ...open.at(-1), below(3), ++nodes])),
    () => lines.push(['put', 100 + below(3), 1 + below(4), below(3), ++nodes]),
    () => lines.push(['set', below(8), below(40), ++nodes]),
    () => lines.push(['delete', below(8), below(40)]),
    () => lines.push(['uses', below(8), run + below(3)]),
    ...Array(3).fill(() => lines.push(['write', below(8), below(3), ++nodes, run])),
    () => lines.push(['begin', (run += below(2))]),
  ];
  for (let n = 0; n < 20 + below(200); n++) happens[below(happens.length)]();
  return lines;
}
function valuesInJavaScript(lines) {
  const all = new ValuesBefore();
  const runs = Array.from({ length: 8 }, () => new Set());
  const frame = (id, number) => ({ id, code: { number } });
  const HAPPENS = {
    enter: (id, code) => all.enter(frame(id, code)),
    leave: (id, code) => all.leave(frame(id, code)),
    put: (id, code, register, node) => all.put(frame(id, code), `f${code}.r${register}`, node),
    set: (object, key, node) => all.set(`${object}.${key}`, node),
    delete: (object, key) => all.delete(`${object}.${key}`),
    uses: (object, run) => runs[object].add(run),
    write: (object, key, node, run) =>
      all.write(`${object}.${key}`, `n${Math.floor(object / 2)}.${key}`, node, runs[object], run),
    begin: (run) => all.begin(run),
  };
  return lines.map(([what, ...given]) => {
    HAPPENS[what](...given);
    return [...all].map((one) => one.join(' ')).join(', ');
  });
}
test('the core knows what variables hold before a run', { skip }, () => {
  const all = Array.from({ length: COUNT }, (_, n) => beforeRuns(SEED + n));
  for (const [n, answers] of answersOf('before', all).entries())
    assert.deepEqual(answers.map((one) => one.slice(0, one.indexOf(' | '))), valuesInJavaScript(all[n]), `${SEED + n}`); // prettier-ignore
});
