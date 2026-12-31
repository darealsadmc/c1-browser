// A small VM with one instruction that a test chooses, in both forms that interpreters have, and what its program gives
// for other inputs than the recorded ones.
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { peeled } from '../src/peel.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';

// 1: what a handler does with two registers, 2: both as one text, 3: the end. The first register holds a list, the two
// behind it hold numbers.
const CODE = [1, 3, 0, 1, 1, 4, 0, 2, 2, 5, 3, 4, 1, 6, 0, 2, 2, 5, 5, 6, 3, 5];
export const KINDS = {
  switch: (body, own) => `(function (a, b, d) {
  const c = [${CODE}], r = [a, b, d]; let p = 0; const plus = (n) => n + 1; ${own}
  for (;;) switch (c[p++]) {
    case 1: { const t = c[p++], x = r[c[p++]], y = r[c[p++]]; ${body} break; }
    case 2: { const t = c[p++], x = r[c[p++]], y = r[c[p++]]; r[t] = String(x) + '|' + String(y); break; }
    case 3: return r[c[p++]];
  }
})`,
  handlers: (body, own) => `(function (a, b, d) {
  const c = [${CODE}], r = [a, b, d]; let p = 0, out; const plus = (n) => n + 1; ${own}
  const H = [, function () { const t = c[p++], x = r[c[p++]], y = r[c[p++]]; ${body} },
    function () { const t = c[p++], x = r[c[p++]], y = r[c[p++]]; r[t] = String(x) + '|' + String(y); },
    function () { out = r[c[p++]]; }];
  while (out === undefined) H[c[p++]]();
  return out;
})`,
};
// The same with a machine that has a stack and asks for one instruction after the other.
const STACK = [1, 0, 1, 1, 2, 1, 2, 3, 1, 0, 1, 2, 2, 3, 4];
export const WITH_STACK = {
  ...KINDS,
  stack: (body, own) => `(function (a, b, d) {
  const c = [${STACK}], v = [a, b, d], r = []; let p = 0; ${own}
  while (true) {
    const o = c[p++];
    if (o === 1) r.push(v[c[p++]]);
    else if (o === 2) { const y = r.pop(), x = r.pop(), t = r.length; ${body} }
    else if (o === 3) { const y = r.pop(), x = r.pop(); r.push(String(x) + '|' + String(y)); }
    else return r.pop();
  }
})`,
};
const show = (inputs) => inputs.map((v) => JSON.stringify(v)).join(', ');
export const answer = (source, inputs) => vm.runInNewContext(`${source}(${show(inputs)})`);
// The program with other values for what it was given: these are the recorded ones, which are all different.
export function runs({ made, lifted }, inputs, recorded) {
  const values = recorded.slice(1);
  const params = made.params.map((p) => {
    const n = values.indexOf(p.value);
    if (n >= 0) return { ...p, value: inputs[n + 1] };
    return p;
  });
  const { lines, call } = peeled({ ...made, params }, lifted.globals);
  // The objects of the recording are o1, o2, … The list is one of them if it was read, and another one can hold all
  // three.
  const objects = [...new Set(lines.join('\n').match(/\bo\d+\b/g))].join(', ');
  const swap = `{
    const all = [${objects}], [old, now] = [${JSON.stringify(recorded)}, ${JSON.stringify(inputs)}];
    const list = all.find((o) => o.length === old[0].length && o.every((v, n) => v === undefined || v === old[0][n]));
    const holder = all.find((o) => o !== list && (list ? o[0] === list : o[1] === old[1] && o[2] === old[2]));
    for (const n of [1, 2]) if (holder?.[n] === old[n]) holder[n] = now[n];
    list?.splice(0, list.length, ...now[0]);
  }`;
  return vm.runInNewContext(`${lines.join('\n')}\n${swap}\n${call}`);
}
export async function read(source, recorded) {
  const [records] = await traceOf(`${source}(${show(recorded)})`);
  const choice = await chooseVm(records, resultOf);
  if (!choice.chosen) return { state: 'none' };
  const { lifted, explained } = choice.chosen;
  const { state, why } = readingOf(choice);
  return { state, why, lifted, made: decompile(lifted, explained) };
}
