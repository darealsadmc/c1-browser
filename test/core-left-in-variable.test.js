// The loop of an interpreter can stand in a function that gives nothing back and leaves the result in a variable around
// it. It is the same program as with a loop that gives its result back. The JavaScript finds a part of it or nothing,
// so this is only asked of the core.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { givenBy, programIn } from './open-program.js';

const skip = noHook || noCore;
const CODE = [0, 2, 1, 1, 1, 0, 2, 2, 1, 3, 2, 0, 4, 0, 0, 5, 0, 3, 6, 2, 0];
const bodies = (end) => [
  'R[a] = b;',
  'R[a] = Math.imul(R[a], R[b] | 1);',
  'R[a] = R[a] + R[b] | 0;',
  'R[a] = R[a] ^ R[b];',
  'R[a] = R[a] - 1;',
  'if (R[a] > 0) p = b;',
  end,
];
const READ = 'const a = c[p++], b = c[p++];';
// What picks a handler: [in front of the loop, in the loop]
const KINDS = {
  'a list of functions': (all) => [`const H = [${all.map((b) => `() => { ${READ} ${b} }`)}];`, 'H[c[p++]]();'],
  'a switch': (all) => [
    '',
    `const op = c[p++]; ${READ} switch (op) { ${all.map((b, n) => `case ${n}: ${b} break;`).join(' ')} }`,
  ],
  questions: (all) => [
    '',
    `const op = c[p++]; ${READ} ${all.map((b, n) => `if (op === ${n}) { ${b} }`).join(' else ')}`,
  ],
};
// [variables, what the last instruction does, the loop and what is behind it]
const LOOPS = {
  'a variable': [
    'let out;',
    'out = R[a];',
    (s) => `const go = () => { while (out === undefined) { ${s} } }; go(); return out;`,
  ],
  'a variable, and a flag ends it': [
    'let out, on = true;',
    'out = R[a]; on = false;',
    (s) => `function go() { while (on) { ${s} } } go(); return out;`,
  ],
  'a variable, and it returns before its end': [
    'let out;',
    'out = R[a];',
    (s) => `const go = () => { for (;;) { ${s} if (out !== undefined) return; } }; go(); return out;`,
  ],
  'a variable, and it calls itself': [
    'let out;',
    'out = R[a];',
    (s) => `const go = () => { ${s} if (out === undefined) go(); }; go(); return out;`,
  ],
  'two functions further out': [
    'let out;',
    'out = R[a];',
    (s) => `const go = () => { while (out === undefined) { ${s} } }; const run = () => { go(); }; run(); return out;`,
  ],
};
const sourceOf = (kind, [made, end, all]) => {
  const [before, step] = KINDS[kind](bodies(end));
  return `function f(x, y) { const c = [${CODE}], R = [x, y, 0]; let p = 0; ${made} ${before} ${all(step)} }`;
};

const read = (source) => programIn(`${source}\nf(4, 5);`);
const INPUTS = [[4, 5], [1, 1], [2, -7], [6, 0], [3, 1e9], [0, 3]]; // prettier-ignore
const own = (source) => INPUTS.map(([x, y]) => vm.runInNewContext(`${source} f(${x}, ${y})`));
const isSame = (source, code) => assert.deepEqual(givenBy(code, INPUTS), own(source), code);
// The same loops, but the function around them gives the result back.
const GIVES = [
  'let out;',
  'out = R[a];',
  (s) => `const go = () => { while (out === undefined) { ${s} } return out; }; return go();`,
];
const FLAG = [
  'let out, on = true;',
  'out = R[a]; on = false;',
  (s) => `function go() { while (on) { ${s} } return out; } return go();`,
];
const twinOf = (where) => (/flag/.test(where) ? FLAG : GIVES);

for (const kind of Object.keys(KINDS)) {
  for (const [where, loop] of Object.entries(LOOPS))
    test(`a loop leaves its result in ${where}, ${kind}`, { skip }, async () => {
      const source = sourceOf(kind, loop);
      const [{ reading, code }, twin] = [await read(source), await read(sourceOf(kind, twinOf(where)))];
      assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
      assert.equal(code.split('\n').length, twin.code.split('\n').length, `${code}\n${twin.code}`);
      isSame(source, code);
    });
  // What the script makes of the variable behind the loop is no part of the program, which gives what the loop left.
  const [made, end] = GIVES;
  const behind = (then) => [
    made,
    end,
    (s) => `const go = () => { while (out === undefined) { ${s} } }; go(); ${then} return out;`,
  ];
  test(`the script reads the variable and changes it, ${kind}`, { skip }, async () => {
    const { reading, code } = await read(sourceOf(kind, behind('out = out * 2 + x;')));
    assert.match(reading.state, /^(checked|fits)$/, `${reading.why}\n${code}`);
    isSame(sourceOf(kind, GIVES), code);
  });
  test(`the script writes over the variable before anybody read it, ${kind}`, { skip }, async () => {
    const { reading, code } = await read(sourceOf(kind, behind('out = x * 100;')));
    assert.equal(reading.state, 'none', `${reading.why}\n${code}`);
  });
  // `return out;`, and the script does not take it from there but out of the variable: it is the same result.
  const calledBack = (gives) => [
    made,
    end,
    (s) => `const go = () => { while (out === undefined) { ${s} } return ${gives}; }; [0].forEach(go); return out;`,
  ];
  test(`a built-in function calls a loop that gives its result and leaves it, ${kind}`, { skip }, async () => {
    const source = sourceOf(kind, calledBack('out'));
    const { reading, code } = await read(source);
    assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
    isSame(source, code);
  });
  test(`a loop gives something else than it leaves, ${kind}`, { skip }, async () => {
    const { reading } = await read(sourceOf(kind, calledBack('true')));
    assert.equal(reading.state, 'open', `${reading.why}`);
    assert.match(reading.detail, /what it left behind for the script was not compared/);
  });
}
