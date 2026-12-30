// Benchmark VM with known answers. generate() returns page code that behaves like a protected script, plus the truth about
// it, so a tracer can be scored instead of trusted. It imitates general techniques and copies no real product.
import { pathToFileURL } from 'node:url';

export const OPS = [
  'LOADK',
  'INPUT',
  'LEN',
  'ADD',
  'XOR',
  'MUL',
  'ROTL',
  'SHR',
  'SUBI',
  'LT',
  'JNZ',
  'OUT',
  'UNLOCK',
  'HALT',
];
// Operand bytes: r = register, k = 32-bit constant, b = byte, a = 16-bit address.
const SHAPE = {
  LOADK: 'rk',
  INPUT: 'rr',
  LEN: 'r',
  ADD: 'rr',
  XOR: 'rr',
  MUL: 'rr',
  ROTL: 'rb',
  SHR: 'rrb',
  SUBI: 'rb',
  LT: 'rrr',
  JNZ: 'ra',
  OUT: 'r',
  UNLOCK: 'aab',
  HALT: '',
};
const WIDTH = { r: 1, k: 4, b: 1, a: 2 };

function rng(seed) {
  let s = seed >>> 0 || 1;
  return (n) => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) % n;
  };
}
function assemble(source, code) {
  const labels = {},
    bytes = [],
    fix = [];
  for (const line of source) {
    if (typeof line === 'string') {
      labels[line] = bytes.length;
      continue;
    }
    const [op, ...args] = line;
    bytes.push(code[op]);
    [...SHAPE[op]].forEach((t, i) => {
      if (typeof args[i] === 'string') fix.push([bytes.length, args[i]]);
      for (let j = 0; j < WIDTH[t]; j++) bytes.push(typeof args[i] === 'string' ? 0 : (args[i] >>> (8 * j)) & 255);
    });
  }
  for (const [at, l] of fix) {
    bytes[at] = labels[l] & 255;
    bytes[at + 1] = labels[l] >> 8;
  }
  return { bytes, labels };
}
// Stage 1 folds the input bytes into one word. Stage 2 finishes it, from code that is locked until the VM unlocks it.
const STAGE1 = [
  ['LOADK', 0, 0x811c9dc5],
  ['LOADK', 1, 0x01000193],
  ['LOADK', 2, 0],
  ['LOADK', 5, 1],
  ['LEN', 3],
  'loop',
  ['INPUT', 4, 2],
  ['XOR', 0, 4],
  ['MUL', 0, 1],
  ['ROTL', 0, 5],
  ['ADD', 2, 5],
  ['LT', 6, 2, 3],
  ['JNZ', 6, 'loop'],
  ['OUT', 0],
  ['HALT'],
];
const stage2 = (key) => [
  ['LOADK', 2, 0],
  ['LOADK', 5, 1],
  ['LOADK', 0, 0],
  ['LOADK', 7, 4],
  'gather',
  ['ROTL', 0, 8],
  ['INPUT', 4, 2],
  ['XOR', 0, 4],
  ['ADD', 2, 5],
  ['LT', 6, 2, 7],
  ['JNZ', 6, 'gather'],
  ['UNLOCK', 'secret', 'end', key],
  'secret',
  ['SHR', 3, 0, 13],
  ['XOR', 0, 3],
  ['LOADK', 1, 0x5bd1e995],
  ['MUL', 0, 1],
  ['SHR', 3, 0, 15],
  ['XOR', 0, 3],
  ['OUT', 0],
  ['HALT'],
  'end',
];
const wordBytes = (w) => [w >>> 24, (w >>> 16) & 255, (w >>> 8) & 255, w & 255];

// The answer, computed without any VM.
export function answer(input) {
  let s = 0x811c9dc5;
  for (const b of input) {
    s = Math.imul(s ^ b, 0x01000193);
    s = (s << 5) | (s >>> 27);
  }
  s ^= s >>> 13;
  s = Math.imul(s, 0x5bd1e995);
  s ^= s >>> 15;
  return s >>> 0;
}

// What a perfect tracer would report for one stage: every step with its address, opcode and operands.
export function referenceTrace(stage, truth, input) {
  const m = Uint8Array.from(stage.bytes),
    r = new Uint32Array(8),
    out = [],
    steps = [],
    names = truth.opcodes;
  for (let pc = 0; ;) {
    const at = pc,
      op = names[m[pc++]],
      a = [];
    for (const t of SHAPE[op]) {
      let v = 0;
      for (let j = 0; j < WIDTH[t]; j++) v |= m[pc++] << (8 * j);
      a.push(v >>> 0);
    }
    steps.push({ pc: at, op, args: a });
    const [x, y, z] = a;
    if (op === 'LOADK') r[x] = y;
    else if (op === 'INPUT') r[x] = input[r[y]];
    else if (op === 'LEN') r[x] = input.length;
    else if (op === 'ADD') r[x] += r[y];
    else if (op === 'XOR') r[x] ^= r[y];
    else if (op === 'MUL') r[x] = Math.imul(r[x], r[y]);
    else if (op === 'ROTL') r[x] = (r[x] << y) | (r[x] >>> (32 - y));
    else if (op === 'SHR') r[x] = r[y] >>> z;
    else if (op === 'SUBI') r[x] -= y;
    else if (op === 'LT') r[x] = r[y] < r[z] ? 1 : 0;
    else if (op === 'JNZ') {
      if (r[x]) pc = y;
    } else if (op === 'OUT') out.push(r[x]);
    else if (op === 'UNLOCK') for (let i = x; i < y; i++) m[i] ^= z;
    else return { steps, out: out[0] };
  }
}

// `hideFetch` moves the opcode read behind a helper and signals "keep going" with a negative number, so no switch or
// indexed call sits in the loop. The handlers' order and numbers change with every seed.
function interpreter(code, rand, hideFetch, dispatch) {
  const k = '(f()|f()<<8|f()<<16|f()<<24)>>>0',
    a = 'f()|f()<<8';
  const body = {
    LOADK: `x=f();r[x]=${k}`,
    INPUT: 'x=f();r[x]=d[r[f()]]',
    LEN: 'r[f()]=d.length',
    ADD: 'x=f();r[x]+=r[f()]',
    XOR: 'x=f();r[x]^=r[f()]',
    MUL: 'x=f();r[x]=Math.imul(r[x],r[f()])',
    ROTL: 'x=f();y=f();r[x]=r[x]<<y|r[x]>>>32-y',
    SHR: 'x=f();y=f();r[x]=r[y]>>>f()',
    SUBI: 'x=f();r[x]-=f()',
    LT: 'x=f();y=f();r[x]=r[y]<r[f()]?1:0',
    JNZ: `x=f();y=${a};if(r[x])p=y`,
    OUT: 'o.push(r[f()])',
    UNLOCK: `x=${a};y=${a};z=f();for(;x<y;x++)m[x]^=z`,
    HALT: 'h=1',
  };
  const order = Object.keys(body);
  for (let i = order.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (dispatch !== 'table')
    return `function V(m,d){m=Uint8Array.from(m);var r=new Uint32Array(8),p=0,o=[],h=0,x,y,z,f=function(){return m[p++]};while(!h)switch(f()){${order.map((n) => `case ${code[n]}:${body[n]};break;`).join('')}}return o[0]>>>0}`;
  const table = order.map((n) => `H[${code[n]}]=function(){${body[n]}}`).join(';');
  const loop = hideFetch
    ? 'var g=function(t,q){return Reflect.apply(t[q],null,[]),h?1:~q};var n=function(){return g(H,f())};while(n()<0);'
    : 'while(!h)H[f()]();';
  return `function V(m,d){m=Uint8Array.from(m);var r=new Uint32Array(8),p=0,o=[],h=0,x,y,z,H=[],f=function(){return m[p++]};${table};${loop}return o[0]>>>0}`;
}

// `dispatch`: 'table' of functions, 'switch' with scattered opcodes (V8 compares one by one), or 'jump' with dense ones (V8 uses a
// jump table). `hideFetch` applies to 'table'.
export function generate({ seed = 1, hideFetch = true, worker = true, dispatch = 'table' } = {}) {
  const rand = rng(seed),
    numbers = Array.from({ length: dispatch === 'jump' ? OPS.length : 256 }, (_, i) => i);
  for (let i = numbers.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [numbers[i], numbers[j]] = [numbers[j], numbers[i]];
  }
  const code = Object.fromEntries(OPS.map((n, i) => [n, numbers[i]])),
    key = 1 + rand(255);
  const one = assemble(STAGE1, code),
    two = assemble(stage2(key), code);
  const plain = [...two.bytes];
  for (let i = two.labels.secret; i < two.labels.end; i++) two.bytes[i] ^= key;
  const V = interpreter(code, rand, hideFetch, dispatch),
    split = 'function W(w){return[w>>>24,w>>>16&255,w>>>8&255,w&255]}';
  const second = worker
    ? `new Promise(function(k){var u=URL.createObjectURL(new Blob([${JSON.stringify(`${V};onmessage=function(e){postMessage(V(e.data[0],e.data[1]))}`)}])),w=new Worker(u);w.onmessage=function(e){w.terminate();URL.revokeObjectURL(u);k(e.data)};w.postMessage([B,W(s)])})`
    : 'Promise.resolve(V(B,W(s)))';
  const script = `${V};${split};function solve(d){var A=[${one.bytes}],B=[${two.bytes}],s=V(A,d);return ${second}}`;
  return {
    script,
    truth: {
      seed,
      hideFetch,
      worker,
      dispatch,
      opcodes: Object.fromEntries(OPS.map((n) => [code[n], n])),
      stages: [
        { realm: 'page', bytes: one.bytes },
        {
          realm: worker ? 'worker' : 'page',
          bytes: two.bytes,
          unlocked: plain,
          fresh: [two.labels.secret, two.labels.end],
        },
      ],
    },
  };
}
export const stage2Input = (word) => wordBytes(word);

// A page that feeds the VM real browser values and posts the result, for capture and replay tests.
export const page = (
  script,
) => `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title>VM benchmark</title><script>${script}
;(async function(){var t=[navigator.language,Date.now(),Math.random(),performance.now()].join('|');var v=await solve(new TextEncoder().encode(t));
await fetch('/submit',{method:'POST',body:JSON.stringify({input:t,token:v})})})()</script>`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.stdout.write(page(generate({ seed: Number(process.argv[2] ?? 1) }).script));
