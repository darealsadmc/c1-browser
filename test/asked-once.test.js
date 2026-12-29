// What was the same each time it was recorded does not have to be the same for another input. A program that is called
// `checked` gives the right result for it, or stops and says that nobody recorded this way.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { findDispatch } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const LIST = [3, 14, 15, 92, 65, 35, 89, 79, 32, 38, 46];
// `x` is the input. `k` moves up and down and finds entries of a list, and `s` is a
// stack with `q` as its height.
const script = (code, x, begin) => `(function (x) {
  const c = ${JSON.stringify(code)}, d = ${JSON.stringify(LIST)}, s = [];
  let p = 0, k = ${begin}, h = 77, q = -1, t = 0;
  while (true) switch (c[p++]) {
    case 0: h = Math.imul(h, 31) + d[k] | 0; break;
    case 1: k += 1; break;
    case 2: k += -1; break;
    case 3: h = h ^ x[0]; break;
    case 4: t = c[p++]; if (x[1] > c[p++]) p = t; break;
    case 5: return h;
    case 6: s[++q] = c[p++]; break;
    case 7: p = c[p]; break;
    case 8: h = Math.imul(h, 31) + s[q--] | 0; break;
  }
})(${JSON.stringify(x)})`;
// Words that end with a colon are places.
function asm(text) {
  const words = text.split(' ');
  const at = new Map();
  let n = 0;
  for (const word of words) if (word.endsWith(':')) at.set(word.slice(0, -1), n);
    else n++; // prettier-ignore
  return words.filter((w) => !w.endsWith(':')).map((w) => at.get(w) ?? Number(w));
}
// The question of handler 4 goes both ways in here, so that what it does is known.
const BOTH = '4 one 0 one: 4 two 200 7 two two:';
const PROGRAMS = {
  'a question about the input': ['4', '0 1 0 2 3 4 a 5 7 b a: 1 b: 0 3 5'],
  'a cursor that begins with an input': ['x[2]', `${BOTH} 0 1 0 2 0 3 5`],
  'a cursor that is moved on one side': ['4', `${BOTH} 0 1 0 2 0 3 4 a 5 7 b a: 1 b: 0 3 5`],
  'a stack that is higher on one side': ['4', `${BOTH} 6 3 6 4 6 8 8 3 4 a 5 7 b a: 6 9 b: 8 3 5`],
};
// A program that puts handlers into other places: 9 a b is H[a] = H[b]. The entry `x[k]` answers two questions.
const swapping = (code, x) => `(function (x) {
  const c = ${JSON.stringify(code)}, n = x.length; let p = 0, k = 0, h = 77, t = 0, on = true;
  const H = [
    () => { h = Math.imul(h, 31) + c[p++] | 0; }, () => { h = h ^ c[p++]; }, () => { p = c[p]; },
    () => { h = h + x[k] | 0; }, () => { t = c[p++]; if (x[k] & 1) p = t; }, () => { on = false; },
    () => { t = c[p++]; k++; if (k < n) p = t; }, () => { h = h + c[p++] | 0; }, () => { h = h - c[p++] | 0; },
    () => { const a = c[p++]; H[a] = H[c[p++]]; }, () => { t = c[p++]; if (x[k] & 2) p = t; }, () => { h = h * 3 | 0; }];
  while (on) H[c[p++]]();
  return h;
})(${JSON.stringify(x)})`;
const SWAPS = {
  'chosen in each round': '9 11 7 loop: 4 one 9 11 0 2 use one: 9 11 1 use: 11 5 3 6 loop 5',
  'replaced on one side': '9 11 7 loop: 4 use 9 11 0 use: 11 5 3 6 loop 5',
  'on a way that never ran':
    '9 11 7 loop: 4 one 9 11 0 2 use one: 9 11 1 10 use 9 11 7 2 on use: 11 5 9 11 7 on: 10 x 3 x: 6 loop 5',
};
const ENTRIES = [[2, 5, 4, 1, 6, 9, 4], [4, 5, 2, 9, 2]]; // prettier-ignore
const OTHER_ENTRIES = [[3, 1], [4, 4, 2], [7, 2, 4], [3], [11, 8, 9], [5, 1, 6], [1, 3, 5, 7, 9, 2]]; // prettier-ignore
const RECORDED = [[101, 2, 3], [101, 8, 3]]; // prettier-ignore
const OTHERS = [[55, 2, 3], [55, 9, 3], [55, 2, 6], [55, 9, 2], [55, 120, 3], [101, 201, 3]]; // prettier-ignore
const result = (source) => (0, eval)(source); // Our own code, see above

for (const [name, [begin, text]] of Object.entries(PROGRAMS)) {
  test(`what was the same each time is not taken for proven: ${name}`, { skip }, async () => {
    const code = asm(text);
    for (const recorded of RECORDED) {
      const source = script(code, recorded, begin);
      const [first] = await traceOf(source);
      // The second trace has a copy of the program, which shows what no step reached.
      const [records] = await traceOf(source, findDispatch(first).fetch);
      const choice = await chooseVm(records, resultOf);
      assert.equal(readingOf(choice).state, 'checked');
      const { lifted, explained } = choice.chosen;
      const made = decompile(lifted, explained);
      const stop = (why) => {
        throw Object.assign(new Error(why), { isStop: true });
      };
      const program = new Function('stopped', 'unexplained', `return ${made.code}`)(stop, stop);
      const valueFor = (x) => ({ name: q, value: v }) => {
        if (v?.what === 'Array') return /^s/.test(q) ? [] : [...LIST];
        const n = recorded.indexOf(v);
        return n === 2 && begin !== 'x[2]' ? v : n < 0 ? v : x[n];
      }; // prettier-ignore
      let right = 0;
      for (const x of [recorded, ...OTHERS]) {
        const expected = result(script(code, x, begin));
        try {
          const said = program(...made.params.map(valueFor(x)));
          assert.equal(said, expected, `recorded with ${recorded}, tried with ${x}\n${made.code}`);
          right++;
        } catch (error) {
          if (!error.isStop) throw error;
        }
      }
      assert.ok(right > 1, made.code);
    }
  });
}

for (const [name, text] of Object.entries(SWAPS)) {
  test(`a number whose handler is replaced means what it leads to: ${name}`, { skip }, async () => {
    const code = asm(text);
    for (const recorded of ENTRIES) {
      const [records] = await traceOf(swapping(code, recorded));
      const choice = await chooseVm(records, resultOf);
      assert.equal(readingOf(choice).state, 'checked');
      const made = decompile(choice.chosen.lifted, choice.chosen.explained);
      const stop = (why) => {
        throw Object.assign(new Error(why), { isStop: true });
      };
      const program = new Function('stopped', 'unexplained', `return ${made.code}`)(stop, stop);
      const valueFor = (x) => (v) => (v?.what === 'Array' ? [...x] : v === recorded.length ? x.length : v);
      let right = 0;
      for (const x of [recorded, ...OTHER_ENTRIES]) {
        try {
          const said = program(...made.params.map((p) => valueFor(x)(p.value)));
          assert.equal(said, result(swapping(code, x)), `recorded with ${recorded}, tried with ${x}\n${made.code}`);
          right++;
        } catch (error) {
          if (!error.isStop) throw error;
        }
      }
      assert.ok(right > 1, made.code);
    }
  });
}

// `d` is a list of the VM, and two of its places are named by the input or by the program: they can be the same one.
// `y` is a number of the input in a variable of its own.
const placing = (code, x) => `(function (x) {
  const y = x[2], c = ${JSON.stringify(code)}, d = ${JSON.stringify(LIST)}; let p = 0, h = 77, t = 0, a = 0, b = 0;
  while (true) switch (c[p++]) {
    case 0: d[x[0]] = c[p++]; h = Math.imul(h, 31) + d[x[1]] | 0; break;
    case 1: h = h ^ x[2]; break;
    case 2: a = c[p++]; b = c[p++]; d[a] = c[p++]; h = Math.imul(h, 31) + d[b] | 0; break;
    case 3: h = h * 3 | 0; break;
    case 4: t = c[p++]; if (y > c[p++]) p = t; break;
    case 5: return h;
    case 7: p = c[p]; break;
  }
})(${JSON.stringify(x)})`;
const PLACES = {
  'two places that the input names': ['0 50 1 0 51 3 1 5', [1, 2, 9]],
  'one place that the input names twice': ['0 50 1 0 51 3 1 5', [2, 2, 9]],
  'two places that the program names': [`${BOTH} 2 1 2 40 1 2 3 4 41 4 a 5 2 2 2 42 7 b a: 3 b: 1 5`, [1, 2, 9]],
  'a number of the input in a variable': ['1 0 50 4 a 5 7 b a: 3 b: 1 5', [1, 2, 9]],
};
const OTHER_PLACES = [[1, 2, 7], [1, 1, 9], [2, 2, 3], [3, 4, 3], [0, 0, 120], [4, 5, 201]]; // prettier-ignore

for (const [name, [text, recorded]] of Object.entries(PLACES)) {
  test(`an answer that was the same each time is asked for: ${name}`, { skip }, async () => {
    const source = placing(asm(text), recorded);
    const [first] = await traceOf(source);
    const [records] = await traceOf(source, findDispatch(first).fetch);
    const choice = await chooseVm(records, resultOf);
    assert.equal(readingOf(choice).state, 'checked');
    const made = decompile(choice.chosen.lifted, choice.chosen.explained);
    const stop = (why) => {
      throw Object.assign(new Error(why), { isStop: true });
    };
    const program = new Function('stopped', 'unexplained', `return ${made.code}`)(stop, stop);
    // By what it held, or by its name, `r1`, if two entries of the input are the same.
    const valueFor = (x) => (param) => {
      if (param.value?.what === 'Array') return [...LIST];
      const n = recorded.indexOf(param.value);
      if (n < 0) return param.value;
      return x[n === recorded.lastIndexOf(param.value) ? n : param.name.slice(1)];
    };
    let right = 0;
    for (const x of [recorded, ...OTHER_PLACES]) {
      try {
        const said = program(...made.params.map(valueFor(x)));
        assert.equal(said, result(placing(asm(text), x)), `recorded with ${recorded}, tried with ${x}\n${made.code}`);
        right++;
      } catch (error) {
        if (!error.isStop) throw error;
      }
    }
    assert.ok(right > 1, made.code);
  });
}

// Each function of the program begins with its argument and with 6. `f` gives argument * 6 + 3.
const calling = (x) => `(function (x) {
  const c = ${JSON.stringify(asm('6 1 f 2 6 4 0 2 3 5 f: 6 7 3 0 3 4 5'))};
  function run(p, a, isFirst) { const s = [a, isFirst ? 0 : 6];
    while (true) switch (c[p++]) {
      case 0: s.push(c[p++]); break;
      case 1: { const n = c[p++]; s.push((v) => run(n, v, false)); break; }
      case 2: { const f = s.pop(), v = s.pop(); s.push(f(v)); break; }
      case 3: { const y = s.pop(); s.push(s.pop() * y); break; }
      case 4: { const y = s.pop(); s.push(s.pop() + y); break; }
      case 5: return s.pop();
      case 6: s.push(s[0]); break;
      case 7: s.push(s[1]); break;
    } }
  return run(0, x, true);
})(${x})`;
test('a constant that was the same as the argument is not called checked', { skip }, async () => {
  assert.equal(result(calling(6)), 90);
  const [records] = await traceOf(calling(6));
  const reading = readingOf(await chooseVm(records, resultOf));
  assert.equal(reading.state, 'assumed');
  assert.match(reading.assumed.join(), /being what it was called with/);
});
