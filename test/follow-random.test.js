// Random programs for a VM that keeps its registers, its stack and a table in one list, against an interpreter that
// notes for every value which steps made it and which only picked a cell on the way.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { VmView } from '../src/vm-view.js';
import { run, skip } from './hook.js';

const TEXT = 'Marmalade';
const INPUTS = [83, 1207];
const TABLE = 16; // Where the eight cells begin that are found by a number
const TOP = 40;
const SOURCE = (code) => `(function (u, w) {
  var code = ${JSON.stringify(code)}, m = new Array(${TOP}).fill(1), sp = ${TOP}, p = 0, a, b, c;
  for (;;) {
    a = code[p + 1]; b = code[p + 2]; c = code[p + 3];
    switch (code[p]) {
      case 20: m[a] = b; p += 4; break;
      case 21: m[a] = m[b] + m[c] | 0; p += 4; break;
      case 22: m[a] = m[b] ^ m[c]; p += 4; break;
      case 23: m[a] = m[${TABLE} + (m[b] & 7)]; p += 4; break;
      case 24: m[${TABLE} + (m[a] & 7)] = m[b]; p += 4; break;
      case 25: m[a] = '${TEXT}'.charCodeAt(m[b] & 7); p += 4; break;
      case 26: m[a] = Math.imul(m[b], m[c]); p += 4; break;
      case 27: m[--sp] = m[a]; p += 4; break;
      case 28: m[a] = m[sp++]; p += 4; break;
      case 29: m[a] = b ? w : u; p += 4; break;
      case 30: m[a] = m[a] - 1; p = m[a] > 0 ? b : p + 4; break;
      case 31: return m[a];
    }
  }
})(${INPUTS})`;

// The same numbers in every run.
function chance(name) {
  const bytes = crypto.createHash('shake256', { outputLength: 4000 }).update(name).digest();
  let at = 0;
  return (most) => bytes.readUInt32LE((at++ % 1000) * 4) % most;
}
const LAST = 7; // The register that counts the rounds
function programOf(name) {
  const next = chance(name);
  const one = (depth) => {
    const [a, b, c] = [next(LAST), next(LAST), next(LAST)];
    const op = [21, 21, 22, 23, 24, 25, 26, 27, 28, 20][next(10)];
    if (op === 28 && depth.now === 0) return [21, a, b, c];
    if (op === 27 && depth.now > 5) return [22, a, b, c];
    depth.now += { 27: 1, 28: -1 }[op] ?? 0;
    return op === 20 ? [20, a, next(500), 0] : [op, a, b, c];
  };
  const block = (length) => {
    const depth = { now: 0 };
    const out = Array.from({ length }, () => one(depth));
    for (; depth.now > 0; depth.now--) out.push([28, next(LAST), 0, 0]);
    return out;
  };
  const first = [[29, 0, 0, 0], [29, 1, 1, 0], ...block(8), [20, LAST, 3, 0]];
  return [...first, ...block(14), [30, LAST, first.length * 4, 0], ...block(5), [31, next(LAST), 0, 0]].flat();
}

// { writes: [{ step, cell, v, made, picked }] }: `made` are the steps that went into the value, `all` also those that
// picked a cell for it. The height of the stack is a value like any other, only that it is always one that picks.
const MOVED = 0.5; // Added to a step for what it did to the height of the stack
function truthOf(code) {
  const none = { made: new Set(), all: new Set() };
  const m = Array.from({ length: TOP }, () => ({ v: 1, ...none }));
  let sp = { v: TOP, ...none };
  const writes = [];
  const joined = (sets) => new Set(sets.flatMap((s) => [...s]));
  for (let p = 0, step = 0; ; step++) {
    const [op, a, b, c] = code.slice(p, p + 4);
    const made = (v, from, by = [], own = step) => ({
      v,
      made: joined([[own], ...from.map((x) => x.made)]),
      all: joined([[own], ...[...from, ...by].map((x) => x.all)]),
    });
    const put = (cell, x) => {
      m[cell] = x;
      writes.push({ step, cell, ...x });
    };
    const moved = (by) => (sp = made(sp.v + by, [sp], [], step + MOVED));
    p += 4;
    if (op === 20) put(a, made(b, []));
    else if (op === 21) put(a, made((m[b].v + m[c].v) | 0, [m[b], m[c]]));
    else if (op === 22) put(a, made(m[b].v ^ m[c].v, [m[b], m[c]]));
    else if (op === 23) put(a, made(m[TABLE + (m[b].v & 7)].v, [m[TABLE + (m[b].v & 7)]], [m[b]]));
    else if (op === 24) put(TABLE + (m[a].v & 7), made(m[b].v, [m[b]]));
    else if (op === 25) put(a, made(TEXT.charCodeAt(m[b].v & 7), [], [m[b]]));
    else if (op === 26) put(a, made(Math.imul(m[b].v, m[c].v), [m[b], m[c]]));
    else if (op === 27) {
      const x = m[a];
      put(moved(-1).v, made(x.v, [x]));
    } else if (op === 28) {
      const by = sp;
      moved(1);
      put(a, made(m[by.v].v, [m[by.v]], [by]));
    } else if (op === 29) put(a, made(INPUTS[b], []));
    else if (op === 30) {
      put(a, made(m[a].v - 1, [m[a]]));
      if (m[a].v > 0) p = b;
    } else return writes;
  }
}
const sorted = (steps) => [...new Set([...steps].map(Math.floor))].sort((a, b) => a - b);

for (let n = 0; n < 12; n++) {
  test(
    `every value of a random program leads to the steps that made it, and on to those it made: ${n}`,
    { skip },
    async () => {
      const code = programOf(`follow ${n}`);
      const { recording } = await run(SOURCE(code), true, null, ['--steps']);
      const lifted = lift(recording.records);
      const view = new VmView(lifted, explain(lifted));
      const writes = truthOf(code);
      // A cell has the same name wherever it stands.
      const nameOf = ({ step, cell, v }) => {
        const those = view.wrote(step).filter((w) => w.name.endsWith(`[${cell}]`) && w.value === String(v));
        assert.equal(those.length, 1, `step ${step} wrote ${v} to ${cell}: ${JSON.stringify(view.wrote(step))}`);
        return those[0].name;
      };
      for (const w of writes) {
        const name = nameOf(w);
        const { made } = view.origin(name, w.step + 1);
        const of = (how) => sorted(made.filter((x) => x.how === how).map((x) => x.step));
        assert.deepEqual(of('value'), sorted(w.made), `what made ${name} at step ${w.step}`);
        assert.deepEqual(sorted(made.map((x) => x.step)), sorted(w.all), `what picked for ${name} at step ${w.step}`);
        const { uses } = view.uses(name, w.step + 1);
        const into = (how) => sorted(uses.filter((u) => u.kind === 'made' && u.how === how).map((u) => u.step));
        const later = writes.filter((x) => x.step > w.step);
        assert.deepEqual(into('value'), sorted(later.filter((x) => x.made.has(w.step)).map((x) => x.step)), `made of ${name} of step ${w.step}`); // prettier-ignore
        const picked = later.filter((x) => x.all.has(w.step) && !x.made.has(w.step));
        assert.deepEqual(into('choice'), sorted(picked.map((x) => x.step)), `picked by ${name} of step ${w.step}`);
      }
    },
  );
}
