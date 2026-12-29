// Small VMs whose input chooses more than the recording shows: two places of one list that can be the same one, a list,
// a function, or where a jump goes. Each entry has the source for given arguments, what is recorded, and inputs that
// choose otherwise. A decompiled program that has the one recorded choice in it is wrong for those.
//
// Two of them have a number that looks like something else: one in the memory of each function that is equal to the
// argument, and an instruction that asks, writes, and then jumps by a value.

/** `name:` stands for an address, and `name` puts it into the program. */
export function asm(text) {
  const at = {};
  const words = text.split(' ').filter(Boolean);
  let n = 0;
  for (const w of words) w.endsWith(':') ? (at[w.slice(0, -1)] = n) : n++;
  return words.filter((w) => !w.endsWith(':')).map((w) => at[w] ?? Number(w));
}

export const LIST = [3, 14, 15, 92, 65, 35, 89, 79, 32, 38, 46];
// `d` is a list of the VM, and two of its places are named by the input or by the program: they can be the same one.
// `y` is a number of the input in a variable of its own.
export const placing = (program, x) => `(function (x) {
  const y = x[2], c = ${JSON.stringify(asm(program))}, d = ${JSON.stringify(LIST)};
  let p = 0, h = 77, t = 0, a = 0, b = 0;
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

// Each function of the program begins with its argument and with 6. `f` gives argument * 6 + 3.
export const calling = (x) => `(function (x) {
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

// `x` chooses a list, a function, or how far a jump goes.
export const choosing = (program, x) => `(function (x) {
  const c = ${JSON.stringify(asm(program))}, A = [3, 14, 15], B = [92, 65, 35], L = [A, B];
  const F = [Math.abs, Math.sqrt, Math.cbrt], m = [0, 0];
  let p = 0, h = 77, list = A, f = null, r = 0, i = 0;
  while (true) switch (c[p++]) {
    case 0: list = L[x[0]]; break;
    case 1: h = h * 3 + list[c[p++]] | 0; break;
    case 2: f = F[x[0]]; break;
    case 3: h = f(h) | 0; break;
    case 4: p = c[p] + x[0] * 3; break;
    case 5: return h;
    case 6: h = h * c[p++] | 0; break;
    case 7: p = c[p]; break;
    case 8: list[c[p++]] = h; break;
    case 9: h = h + A[c[p++]] | 0; break;
    case 10: { const n = c[p++]; h = h + L[n][c[p++]] | 0; break; }
    case 11: r = p + 1; p = c[p] + x[0] * 3; break;
    case 12: p = r; break;
    case 13: i = i + 1; if (i < 4) p = c[p]; else p = p + 1; break;
    case 14: m[1] = m[1] + h | 0; if (h === 0) h = 1; p = c[p] + x[i] * 4; break;
    case 15: h = h + m[1] | 0; break;
  }
})(${JSON.stringify(x)})`;

const START = '6 7 9 0 6 3 9 1';
// Reads both lists, so that the recording holds all of them.
const ALL = '6 7 10 0 0 10 0 1 10 0 2 10 1 0 10 1 1 10 1 2';
/** Program, and inputs of which the first is recorded. */
export const CHOICES = {
  list: [`${ALL} 0 1 1 1 2 6 5 1 0 5`, [[0], [1]]],
  'list-written': [`${ALL} 0 8 1 6 5 9 1 5`, [[0], [1]]],
  'other-list-written': [`${ALL} 0 8 1 6 5 9 1 5`, [[1], [0]]],
  function: [`${START} 2 3 6 3 5`, [[0], [1], [2]]],
  jump: [`${START} 4 t t: 6 5 5 6 9 5 6 11 5`, [[0], [1], [2]]],
  'jump-last': [`${START} 4 t t: 6 5 5 6 9 5 6 11 5`, [[2], [1], [0]]],
  'jump-each-round': ['14 t t: 6 5 7 e 6 9 7 e 6 11 7 e e: 13 0 15 5', [[0, 1, 1, 0], [0, 0, 0, 0], [1, 2, 0, 2], [1, 1, 1, 1]]],
  subroutine: ['6 7 11 t 6 3 5 t: 6 5 12 6 9 12 6 11 12', [[0], [1], [2]]],
  'subroutine-twice': ['6 7 11 t 6 3 11 t 5 t: 6 5 12 6 9 12 6 11 12', [[1], [0], [2]]],
}; // prettier-ignore
