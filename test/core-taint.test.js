// core/src/taint says the same of where a value came from as src/taint.js. `C1_SEED` and `C1_COUNT` choose other random
// programs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { OTHER, Ref } from '../src/shadow.js';
import { Taint } from '../src/taint.js';
import { programOf as built, skip } from './core.js';

const COUNT = Number(process.env.C1_COUNT ?? 400);
const SEED = Number(process.env.C1_SEED ?? 1);
const HOW = ['', 'choice', 'maybe', 'value'];
const str = JSON.stringify;

/** What the core answers to each of these lines */
function fromCore(lines) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-taint-'));
  try {
    const file = path.join(folder, 'lines');
    writeFileSync(file, lines.map((line) => str(line)).join('\n'));
    const out = execFileSync(built('c1-compare'), ['taint', file], { encoding: 'utf8', maxBuffer: 1 << 29 });
    return out.trimEnd().split('\n').map((line) => JSON.parse(line)); // prettier-ignore
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// ---- The sources of a graph of nodes
const mapOf = (list) => new Map(list.map(([name, how]) => [name, HOW[how]]));
/** The nodes of src/taint.js, which has nothing to do for a sweep: its tables forget by themselves. */
const NODES = {
  source: (name) => ({ op: 'source', args: [], name }),
  fixed: (args, from) => ({ op: 'fixed', args, from: mapOf(from) }),
  maybe: (args, sure) => ({ op: 'maybe', args, sure: new Set(sure.map(([name]) => name)) }),
  made: (args) => ({ op: 'made', name: '', args }),
  together: (args) => ({ op: 'together', args }),
  picked: (args) => ({ op: 'picked', args }),
  char: (args) => ({ op: 'cell', as: 'char', args }),
  told: (args) => ({ op: 'cell', args }), // Its name is made of its object
  object: (args, about) => ({ op: 'picked', args, v: new Ref(1, 'object', about) }),
  code: (args, name) => ({ op: 'const', args, v: new Ref(2, 'native', name) }),
  called: ([callee, ...args], name) => ({ op: 'call', name, args, callee }),
  from: ([object, key, from]) => ({ op: 'cell', args: [object, key], from }),
};
function fromJavaScript({ most, do: all }) {
  const taint = new Taint([], undefined, most);
  const nodes = new Map();
  const of = (list) => list.map((id) => nodes.get(id));
  const out = [];
  for (const [what, id, given, more] of all) {
    if (what === 'ask') out.push([...taint.sources(nodes.get(id))].map(([name, how]) => [name, HOW.indexOf(how)]));
    else if (what === 'add') nodes.get(id).args.push(nodes.get(given));
    else if (what !== 'sweep') {
      const node = { v: OTHER, ...NODES[what](Array.isArray(given) ? of(given) : given, more) };
      nodes.set(id, node);
    }
  }
  return [out, [...taint.read.keys()], !!taint.stopped];
}
const inOrder = (set) => set.map((one) => str(one)).sort();
const inAnyOrder = ([asked, read, isStopped]) => [asked.map(inOrder), inOrder(read), isStopped];

/** A graph that grows while it is asked about. Now and then what nobody needs is thrown away. */
function randomGraph(seed) {
  const { below, pick } = randomFrom(seed);
  const names = Array.from({ length: 1 + below(6) }, (_, n) => `Source${n}.a`);
  const set = () => names.filter(() => !below(3)).map((name) => [name, 1 + below(3)]);
  const all = [];
  let live = new Map(); // Node -> { what, args }
  const some = (fits) => [...live.keys()].filter((id) => fits(live.get(id)));
  const add = (what, args, more) => {
    const id = all.length;
    live.set(id, { what, args });
    all.push([what, id, [...args], more]);
    return id;
  };
  const isObject = ({ what }) => what === 'object' || what === 'code';
  // Most of the time one of the last, so that long chains come to be.
  const value = () => {
    const ids = some((one) => !isObject(one));
    return ids.length ? (below(3) ? ids.at(-1 - below(Math.min(3, ids.length))) : pick(ids)) : add('fixed', [], set());
  };
  const object = () => {
    const ids = some(({ what }) => what === 'object');
    return ids.length && below(3) ? pick(ids) : add('object', [value()], pick(['Navigator', 'Screen', 'Event']));
  };
  const parts = (most) => Array.from({ length: below(most + 1) }, () => value());
  const make = {
    source: () => {
      const id = add('source', []);
      all[id][2] = pick(names);
    },
    fixed: () => add('fixed', [], set()),
    maybe: () => add('maybe', [value()], set()),
    made: () => add('made', parts(4)),
    together: () => add('together', [...parts(2), ...(below(2) ? [object()] : [])]),
    picked: () => add('picked', [value(), value()]),
    object: () => void object(),
    char: () => add('char', [value(), value()]),
    told: () => {
      const [place, key] = [object(), value()];
      add('told', [place, key], `${all[place][3]}.a symbol`);
    },
    called: () => {
      const name = pick(names);
      add('called', [add('code', [], name), value(), ...parts(1)], name);
    },
    from: () => add('from', [object(), value(), value()]),
    // What came later goes into what was there before.
    circle: () => {
      const ids = some(({ what }) => /^(made|together)$/.test(what));
      if (!ids.length) return;
      const [id, arg] = [pick(ids), value()];
      live.get(id).args.push(arg);
      all.push(['add', id, arg]);
    },
    ask: () => all.push(['ask', pick([...live.keys(), value()])]),
    sweep: () => {
      const kept = [...live.keys()].filter(() => !below(4));
      const stays = new Set(kept);
      for (const id of stays) if (live.get(id).what !== 'source') for (const arg of live.get(id).args) stays.add(arg);
      live = new Map([...live].filter(([id]) => stays.has(id)));
      all.push(['sweep', kept]);
    },
  };
  const often = ['circle', 'circle', 'ask', 'made', 'maybe', 'told', 'source'];
  const steps = 10 + below(70);
  for (let n = 0; n < steps; n++) {
    const what = pick([...Object.keys(make), ...often]);
    if (what !== 'sweep' || !below(2)) make[what]();
  }
  for (const id of live.keys()) if (!below(3)) all.push(['ask', id]);
  return { most: below(5) ? 1e6 : 1 + below(8), do: all };
}
/** Compares the answers to these graphs. Gives those of JavaScript. */
function compare(all) {
  const mine = fromCore(all.map(({ line }) => line)).map(inAnyOrder);
  const says = all.map(({ line }) => inAnyOrder(fromJavaScript(line)));
  assert.equal(mine.length, all.length);
  const both = all.map((one, n) => ({ ...one, says: str(says[n]), mine: str(mine[n]) }));
  const wrong = both.filter((one) => one.says !== one.mine);
  const shown = wrong
    .sort((a, b) => a.line.do.length - b.line.do.length)
    .slice(0, 2)
    .map((one) => `=${one.about}\nJavaScript ${one.says}\nRust       ${one.mine}\n${str(one.line).slice(0, 2000)}`);
  assert.equal(wrong.length, 0, `${wrong.length} of ${all.length} differ\n${shown.join('\n\n')}`);
  return says;
}

test('the sources of random graphs are the same in Rust, also in circles and after a sweep', { skip }, () => {
  const all = Array.from({ length: COUNT }, (_, n) => ({ about: `graph ${SEED + n}`, line: randomGraph(SEED + n) }));
  const says = compare(all);
  const share = (fits) => says.filter(fits).length / says.length;
  assert.ok(share(([, , isStopped]) => isStopped) > 0.02, 'some are stopped');
  assert.ok(share(([asked]) => new Set(asked.flat(2)).size > 3) > 0.3, 'many have several sources');
});

test('a chain as long as a loop of a program needs no room of its own in Rust', { skip }, () => {
  const LONG = 60_000;
  const chain = [['source', 0, 'Navigator.a']];
  for (let id = 1; id < LONG; id++) chain.push(['made', id, [id - 1]]);
  // A circle is gone round once for each step that a source takes in it, so that one is shorter.
  const circle = [...chain.slice(0, 1000), ['add', 1, 999], ['ask', 999]];
  const says = compare([
    { about: 'chain', line: { most: 1e6, do: [...chain, ['ask', LONG - 1]] } },
    { about: 'circle', line: { most: 1e6, do: circle } },
    { about: 'too long', line: { most: 1000, do: [...chain, ['ask', LONG - 1]] } },
  ]);
  const found = says.map(([[sources], , isStopped]) => [sources.length, isStopped]);
  assert.deepEqual(found, [[1, false], [1, false], [1, true]]); // prettier-ignore
});
