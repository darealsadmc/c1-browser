// Programs whose loops and branches were cut into blocks, with a state that says which block is next. Each part of the
// trick comes in several kinds, and `flattened` puts any of them together, so that every kind has a sample with a known
// answer: the program that it was made of.

// A block is [statements, end]. An end is the name of the next block, [condition, yes, no], or { back: expression }.
export const PROGRAMS = {
  // Loops inside of a loop, with a way out of both of them.
  primes: {
    params: 'limit',
    locals: 'found = [], n = 2, d = 0',
    entry: 'outer',
    blocks: {
      outer: ['', ['n <= limit', 'begin', 'done']],
      begin: ['d = 2;', 'inner'],
      inner: ['', ['d * d <= n', 'check', 'prime']],
      check: ['', ['n % d === 0', 'next', 'more']],
      more: ['d++;', 'inner'],
      prime: ['found.push(n);', ['found.length > 8', 'done', 'next']],
      next: ['n++;', 'outer'],
      done: ['', { back: 'found.join()' }],
    },
    source: `function run(limit) {
      const found = [];
      for (let n = 2; n <= limit; n++) {
        let d = 2;
        while (d * d <= n && n % d !== 0) d++;
        if (d * d > n) { found.push(n); if (found.length > 8) break; }
      }
      return found.join();
    }`,
    inputs: [0, 2, 9, 20, 100],
  },
  // Branches that meet again, and one that ends early.
  sort: {
    params: 'x',
    locals: 'out = "", i = 0',
    entry: 'start',
    blocks: {
      start: ['out += "a";', ['x < 0', 'negative', 'positive']],
      negative: ['out += "b"; x = -x;', ['x > 50', 'far', 'meet']],
      far: ['', { back: 'out + "far"' }],
      positive: ['out += "c";', ['x % 2', 'odd', 'meet']],
      odd: ['out += "d";', 'meet'],
      meet: ['out += x; i++;', ['i < 3', 'again', 'done']],
      again: ['x = x - 4;', 'start'],
      done: ['', { back: 'out' }],
    },
    source: `function run(x) {
      let out = "";
      for (let i = 0; ; x = x - 4) {
        out += "a";
        if (x < 0) { out += "b"; x = -x; if (x > 50) return out + "far"; }
        else { out += "c"; if (x % 2) out += "d"; }
        out += x; i++;
        if (!(i < 3)) return out;
      }
    }`,
    inputs: [-60, -3, 0, 1, 5, 8, 90],
  },
};

const indented = (lines) => lines.filter(Boolean).join('\n');

/** How a block is chosen. `state` is how the state is read, `blocks` a list of { value, text }. */
export const CHOOSE = {
  switch: (state, blocks) =>
    `switch (${state}) {\n${indented(blocks.map(({ value, text }) => `case ${value}: ${text} break;`))}\n}`,
  // One comparison after the other.
  chain: (state, blocks) => blocks.map(({ value, text }) => `if (${state} === ${value}) { ${text} }`).join(' else '),
  // Half of what is left with every comparison, and `==` at the end.
  halves: (state, blocks) => {
    const sorted = blocks.toSorted((a, b) => a.value - b.value);
    const among = (list) => {
      if (list.length === 1) return `if (${state} == ${list[0].value}) { ${list[0].text} }`;
      const middle = list.length >> 1;
      return `if (${state} < ${list[middle].value}) { ${among(list.slice(0, middle))} } else { ${among(list.slice(middle))} }`;
    };
    return among(sorted);
  },
  // Each block is a condition of its own, and the state is read before the first of them.
  copies: (state, blocks) =>
    `const now = ${state};\n${indented(blocks.map(({ value, text }) => `if (now === ${value}) { ${text} continue; }`))}`,
};

/** Where the state is: how it is made, read and written. */
export const HOLD = {
  variable: { make: (v) => `let s = ${v};`, read: 's', write: (v) => `s = ${v};`, add: (d) => `s += ${d};`, mix: (d) => `s ^= ${d};` }, // prettier-ignore
  sum: { make: (v) => `let s = ${v - 7}, t = 7;`, read: 's + t', write: (v) => `s = ${v} - 3; t = 3;`, add: (d) => `t += ${d};` }, // prettier-ignore
  entry: { make: (v) => `const s = [5, ${v}, 9];`, read: 's[1]', write: (v) => `s[1] = ${v};`, add: (d) => `s[1] += ${d};`, mix: (d) => `s[1] ^= ${d};` }, // prettier-ignore
  property: { make: (v) => `const s = { at: ${v}, rest: x0 };`, read: 's.at', write: (v) => `s.at = ${v};`, add: (d) => `s["at"] += ${d};`, mix: (d) => `s.at ^= ${d};` }, // prettier-ignore
};

/** How the next state is written: gives statements for a step from one state to the next, or to one of two. */
export const WRITE = {
  constant: {
    one: (hold, from, to) => hold.write(to),
    two: (hold, from, test, yes, no) => `if (${test}) ${wrapped(hold.write(yes))} else ${wrapped(hold.write(no))}`,
  },
  added: {
    one: (hold, from, to) => hold.add(to - from),
    two: (hold, from, test, yes, no) => `if (${test}) ${wrapped(hold.add(yes - from))} else ${wrapped(hold.add(no - from))}`, // prettier-ignore
  },
  mixed: {
    one: (hold, from, to) => hold.mix(to ^ from),
    two: (hold, from, test, yes, no) => `if (${test}) ${wrapped(hold.mix(yes ^ from))} else ${wrapped(hold.mix(no ^ from))}`, // prettier-ignore
  },
  choice: {
    one: (hold, from, to) => hold.write(to),
    two: (hold, from, test, yes, no) => hold.write(`(${test} ? ${yes} : ${no})`),
  },
  // From a list of all states, whose places are calculated.
  list: {
    one: (hold, from, to, places) => hold.write(`next[${places.indexOf(to) + 3} - 3]`),
    two: (hold, from, test, yes, no, places) => hold.write(`next[${test} ? ${places.indexOf(yes)} : ${places.indexOf(no)}]`), // prettier-ignore
  },
};
const wrapped = (text) => `{ ${text} }`;

/** The function `run` of a program, flattened in one kind each. `isGuarded`: the loop stands in a try. */
export function flattened(program, { choose, hold, write, isGuarded = false }) {
  const { params, locals, entry, blocks } = program;
  const names = Object.keys(blocks);
  const values = new Map(names.map((name, n) => [name, ((n * 37 + 11) % 97) + 100]));
  const places = [...values.values()];
  const held = HOLD[hold];
  const next = WRITE[write];
  const list = names.map((name) => {
    const [text, end] = blocks[name];
    const from = values.get(name);
    let last;
    if (typeof end === 'string') last = next.one(held, from, values.get(end), places);
    else if (Array.isArray(end)) last = next.two(held, from, end[0], values.get(end[1]), values.get(end[2]), places);
    else last = `return ${end.back};`;
    return { value: from, text: `${text} ${last}` };
  });
  // Another order than that of the program.
  list.sort((a, b) => ((a.value * 31) % 17) - ((b.value * 31) % 17) || a.value - b.value);
  const loop = `while (true) {\n${CHOOSE[choose](held.read, list)}\n}`;
  return indented([
    `function run(${params}) {`,
    `var ${locals}, x0 = ${params};`,
    write === 'list' && `const next = [${places}];`,
    held.make(values.get(entry)),
    isGuarded ? `try {\n${loop}\n} catch (e) { return 'error ' + e.message; }` : loop,
    '}',
  ]);
}

/** The same program as a list of functions, each of which gives the number of the next one. */
export function asFunctions({ params, locals, entry, blocks }) {
  const names = Object.keys(blocks);
  const at = (name) => names.indexOf(name);
  const list = names.map((name) => {
    const [text, end] = blocks[name];
    if (typeof end === 'string') return `() => { ${text} return ${at(end)}; }`;
    if (Array.isArray(end)) return `() => { ${text} return ${end[0]} ? ${at(end[1])} : ${at(end[2])}; }`;
    return `() => { ${text} result = ${end.back}; return -1; }`;
  });
  return indented([
    `function run(${params}) {`,
    `var ${locals}, result;`,
    `const parts = [${list.join(',\n')}];`,
    `let s = ${at(entry)};`,
    'while (s !== -1) s = parts[s]();',
    'return result;',
    '}',
  ]);
}
