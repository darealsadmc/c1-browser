// What C1 shows of a VM stays as it was stored: each step, what changed between two, the history of a value, what it
// was made of and what became of it. It was the same as in the old view in JavaScript then.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { sameAsStored } from './stored.js';
import { scripts } from './vm-scripts.js';
import { handlersOf } from './walk-programs.js';
import { viewOf } from './view-of-core.js';
import { caseNamed } from '../bench/benchmark/cases.js';
import { browserVms, page } from '../bench/browser-vms.js';
import { compile } from '../bench/compile.js';
import { functionVms } from '../bench/function-vms.js';
import { hard } from '../bench/hard-vm.js';
import { traceOf } from '../src/step-traces.js';

const skip = noCore || noHook;

/** Keeps what is said of these programs: [[name, script, how the core is asked]]. Each has a VM unless `isMaybe`. */
async function keep(name, programs, isMaybe = false) {
  const [questions, answers] = [[], []];
  for (const [about, script, how] of programs) {
    const view = viewOf((await traceOf(script))[0], how);
    assert.ok(view || isMaybe, `${about}: no VM`);
    const byKind = Map.groupBy((view?.asked ?? []).keys(), (n) => view.asked[n][0]);
    for (const [kind, all] of byKind) {
      questions.push(`${about} ${kind}, ${all.length} times: ${script}`);
      answers.push(all.map((n) => `${JSON.stringify(view.asked[n])} ${view.answers[n]}`).join('\n'));
    }
  }
  assert.ok(answers.length > 0);
  sameAsStored(`views-${name}`, questions, answers);
  return answers;
}

test('random programs', { skip }, async () => {
  const all = [...scripts(1, 3)].filter(([, , script]) => script);
  await keep('random', all.map(([, name, script], n) => [name, script, n % 2 ? { formulas: 12 } : {}]), true); // prettier-ignore
});

test('handlers that change lists', { skip }, async () => {
  const how = (n) => (n % 3 ? {} : { formulas: 7 + (n % 7) });
  const all = Array.from({ length: 12 }, (_, n) => [`handlers ${n + 1}`, handlersOf(n + 1), how(n + 1)]);
  assert.ok((await keep('handlers', all)).some((said) => said.includes('[a symbol]"')));
});

test('functions of a program, a key and two stacks, and what a person says', { skip }, async () => {
  const names = [
    'functions/closures',
    'functions/direct',
    'functions/captured',
    'chosen/subroutine',
    'chosen/function',
  ];
  const all = names
    .map((name) => [name, caseNamed(name).load()])
    .map(([name, { script, seen }]) => [name, script(seen)]);
  all.push(['hard', hard(3).source({ name: 'chrome', list: [5, 9, 1000] })]);
  const choicesOf = ({ roles }) => [[roles.find((one) => one.role === 'stack').slot, 'registers']];
  all.push(['chosen roles', functionVms.stack.source([3, 4]), { choicesOf }]);
  await keep('functions', all);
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
test('programs that read the browser', { skip }, async () => {
  const all = Object.entries(PROGRAMS).flatMap(([name, body]) => {
    const code = body.startsWith('function') ? body : `function f(n) { ${body} }`;
    const { args = [7] } = browserVms[name] ?? {};
    return (LONG.has(name) ? [1] : [1, 2]).flatMap((seed) => {
      const script = page + compile(code, { seed, junk: seed % 2 === 0 }).source(args);
      return [
        [`${name} ${seed}`, script],
        [`${name} ${seed}, with few formulas`, script, { formulas: 30 }],
      ];
    });
  });
  await keep('browser', all);
});
