// What C1 shows of a VM is the same in Rust as in src/vm-view.js: each step, what changed between two, the history of a
// value, what it was made of and what became of it. `C1_SEED` and `C1_COUNT` choose other random programs, `C1_CASES`
// other VMs of the benchmark, by name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './built-core.js';
import { scripts } from './random-lifts.js';
import { handlersOf } from './walk-programs.js';
import { bothViews, firstDifference } from './whole-views.js';
import { caseNamed } from '../bench/benchmark/cases.js';
import { browserVms, page } from '../bench/browser-vms.js';
import { compile } from '../bench/compile.js';
import { functionVms } from '../bench/function-vms.js';
import { hard } from '../bench/hard-vm.js';
import { traceOf } from '../src/step-traces.js';

const NAMED = process.env.C1_CASES?.split(' ');
const [COUNT, SEED] = [Number(process.env.C1_COUNT ?? 12), Number(process.env.C1_SEED ?? 1)];

/** How many answers were compared. 0: there is no VM in it */
async function compare(script, name, how) {
  const [records] = await traceOf(script);
  const found = bothViews(records, how);
  const [first] = found?.differs ?? [];
  assert.equal(first && `${name}, ${found.differs.length} differ: ${firstDifference(first)}`, undefined);
  for (const other of found?.bySymbol ?? []) assert.match(other, /"name":"[^"]+\[a symbol\]"/, name);
  symbols += found?.bySymbol.length ?? 0;
  return found?.same ?? 0;
}
let symbols = 0;

test('random programs', { skip }, async () => {
  let count = 0;
  for (const [, name, script] of scripts())
    if (script) count += await compare(script, name, count % 2 ? { formulas: 12 } : {});
  assert.ok(count > 0, 'no program was a VM');
});

test('handlers that change lists', { skip }, async () => {
  for (let n = SEED; n < SEED + COUNT; n++)
    assert.ok(await compare(handlersOf(n), `handlers ${n}`, n % 3 ? {} : { formulas: 7 + (n % 7) }), `handlers ${n}`);
  assert.ok(symbols > 0, 'nothing was stored under a symbol');
});

const OTHERS = ['functions/closures', 'functions/direct', 'functions/captured', 'chosen/subroutine', 'chosen/function'];
for (const name of NAMED ?? OTHERS)
  test(`the VM ${name}`, { skip }, async () => {
    const { script, seen } = caseNamed(name).load();
    assert.ok(await compare(script(seen), name));
  });

test('a VM with a key and two stacks', { skip }, async () => {
  assert.ok(await compare(hard(3).source({ name: 'chrome', list: [5, 9, 1000] }), 'hard'));
});

test('what a person says that a list is', { skip }, async () => {
  const choicesOf = (view) => [[view.roles.find((one) => one.role === 'stack').slot, 'registers']];
  assert.ok(await compare(functionVms.stack.source([3, 4]), 'chosen roles', { choicesOf }));
});

// What programs read of the browser, and where that goes
const PROGRAMS = {
  ...Object.fromEntries(Object.entries(browserVms).map(([name, { code }]) => [name, code])),
  'lists in lists': `const list = [navigator.userAgent, screen.width]; const inner = [list, n, [screen.height]];
    navigator.sendBeacon('/v', JSON.stringify(inner)); list[0] = n; const s = JSON.stringify(inner);
    navigator.sendBeacon('/w', list); return s.length;`,
  'functions that call others': `const all = [n, screen.width, 7]; const most = Math.max.apply(null, all);
    const s = String.fromCharCode.call(null, 65 + n); all.push(most); all.unshift(s); const last = all.pop();
    return all.join('-') + last + s.charCodeAt(0);`,
  'a choice by a reading': `let a = n; if (navigator.webdriver) { a = 1; } else { a = a + 2; }
    const list = [a, screen.width, 5]; const which = list[screen.width > 1000 ? 1 : 2]; return which + list[n % 3];`,
  'a text that grows': `let s = ''; const t = navigator.platform; for (let i = 0; i < t.length; i++) { s += t[i] + i; }
    return s.length + s + performance.now();`,
};
const LONG = new Set(['protection', 'game']);
for (const [name, body] of Object.entries(PROGRAMS))
  test(`a program that reads the browser: ${name}`, { skip }, async () => {
    const code = body.startsWith('function') ? body : `function f(n) { ${body} }`;
    const { args = [7] } = browserVms[name] ?? {};
    for (const seed of LONG.has(name) ? [SEED] : [SEED, SEED + 1]) {
      const script = page + compile(code, { seed, junk: seed % 2 === 0 }).source(args);
      assert.ok(await compare(script, name), name);
      assert.ok(await compare(script, `${name}, with few formulas`, { formulas: 30 }), name);
    }
  });
