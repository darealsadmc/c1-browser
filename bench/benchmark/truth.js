// The known answers of a test VM as something that can be run. One layer of a VM is
//   instructions   Map address -> { number, name }, every instruction of the program, also those that never run
//   begin(args)    the registers at the beginning
//   step(at, r)    carries out one instruction on the registers: { next } or { returns }, or { inner } for a call into
// the
//                  program itself, which is { at, r, to(value) }
//   walk(args)     instead of begin and step, where only the order of the instructions is known
//   hidden         registers that belong to the machine and not to the program
// Nothing here uses the analysis. That the answers are right is shown by running them: walk() must give what the
// protected function gives without a VM.
import vm from 'node:vm';

const GUARD = 120_000; // Milliseconds, only for a sample that never ends
const MOST_STEPS = 400_000;
const KEPT = 3; // States kept for each address and input

/** Copies lists and plain objects. Functions and objects of the platform stay what they are. */
export function copyOf(value, seen = new Map()) {
  if (typeof value !== 'object' || value === null) return value;
  if (seen.has(value)) return seen.get(value);
  const kind = Object.prototype.toString.call(value);
  const isPlain = kind === '[object Array]' || (kind === '[object Object]' && !value.isPlatform);
  if (!isPlain) return value;
  const copy = Array.isArray(value) ? [] : {};
  seen.set(value, copy);
  for (const key of Object.keys(value)) copy[key] = copyOf(value[key], seen);
  if (Array.isArray(value)) copy.length = value.length;
  return copy;
}

/**
 * Runs the known answers. Gives { returns, states, ways }: `states` are the registers before each instruction by its
 * address, `ways` every step from one address to the next as 'FROM>TO'.
 */
export function walk(layer, args) {
  if (layer.walk) return layer.walk(args);
  const states = new Map();
  const ways = new Set();
  let left = MOST_STEPS;
  const run = (at, r) => {
    for (;;) {
      if (!left--) throw new Error('The known answers did not come to an end');
      layer.note?.(at);
      if (!layer.note && !layer.instructions.has(at)) throw new Error(`The known answers have no instruction at ${at}`);
      if (!states.has(at)) states.set(at, []);
      if (states.get(at).length < KEPT) states.get(at).push(copyOf(r));
      const done = layer.step(at, r);
      if (done.inner) done.inner.to(run(done.inner.at, done.inner.r));
      ways.add(`${at}>${'returns' in done ? 'end' : done.next}`);
      if ('returns' in done) return done.returns;
      at = done.next;
    }
  };
  return { returns: run(layer.start ?? 0, layer.begin(copyOf(args))), states, ways };
}

// ---- bench/compile.js

export function compiledLayers({ layers }) {
  return layers.map(({ instructions, registersFor }) => {
    const made = new Map();
    const functionFor = (at) => {
      const { length, operands, does, goes } = instructions.get(at);
      const constant = (_, n) =>
        operands[n - 1].value === undefined ? 'undefined' : JSON.stringify(operands[n - 1].value);
      const text = [does ?? '', goes ?? `p = p + ${length};`]
        .join('\n')
        .replace(/#(\d)/g, constant)
        .replace(/\$(\d)/g, (_, n) => operands[n - 1])
        .replace(/return (.*?);/g, 'return { returns: $1 };');
      return new Function('r', `let p = ${at};\n${text}\nreturn { next: p };`);
    };
    return {
      instructions,
      begin: registersFor,
      step(at, r) {
        if (!made.has(at)) made.set(at, functionFor(at));
        return made.get(at)(r);
      },
    };
  });
}

// ---- bench/blind

/** The outer machine: its registers hold the handlers too, so what an exchange does can be compared like all else. */
export function blindOuter({ listing, start, handlers, special }, ways) {
  const rows = new Map(listing.map((row) => [row.at, row]));
  const instructions = new Map(listing.map(({ at, number, op }) => [at, { number, name: op }]));
  const registers = (args) => {
    const r = {};
    for (const { id, number } of handlers) r[number] = `handler ${id}`;
    r[special.ARGUMENTS] = args;
    return r;
  };
  const direct = {
    global: (r, { operands, constant }) => (r[operands.d] = globalThis[constant]),
    argument: (r, { operands, constant }) => (r[operands.d] = r[special.ARGUMENTS][constant]),
  };
  for (const op of ['text', 'number', 'small', 'word']) {
    direct[op] = (r, { operands, constant }) => (r[operands.d] = constant);
  }
  const made = new Map();
  const wayOf = ({ op, operands }) => {
    const text = ways[op][0].replace(/(?<![$\w])[abcd](?!\w)/g, (letter) => operands[letter]);
    return new Function('r', text);
  };
  return {
    instructions,
    start: start.place,
    hidden: [special.PLACE, special.KEY],
    result: special.RESULT,
    begin: registers,
    step(at, r) {
      const row = rows.get(at);
      const { op, operands, length, to } = row;
      const next = at + length;
      if (op === 'return') return { returns: r[operands.a] };
      if (op === 'jump') return { next: to };
      if (op === 'jumpfalse') return { next: r[operands.a] ? next : to };
      if (op === 'jumptrue') return { next: r[operands.a] ? to : next };
      if (op === 'local') {
        const back = (value) => (r[operands.d] = value);
        return { next, inner: { at: to, r: registers(r[operands.b]), to: back } };
      }
      if (direct[op]) direct[op](r, row);
      else {
        if (!made.has(at)) made.set(at, wayOf(row));
        made.get(at)(r);
      }
      return { next };
    },
  };
}

/** The inner machine. `does` are the statements of its interpreter, with the names of its variables. */
export function blindInner({ listing, pool }, does) {
  const instructions = new Map(listing.map(({ at, number, op }) => [at, { number, name: op }]));
  const made = new Map();
  const functionFor = (row) => {
    const text = does[row.op]
      .replace(/return (.*?);/g, 'return { returns: $1 };')
      .replace(/r\[a\] = inner\(.*/, 'return { next: pc, inner: { at: w, r: begin(r[0]), to: (v) => (r[a] = v) } };')
      .replace(/salt = .*/, '')
      .replace(/given\[w\]/, 'r.given[w]');
    const names = ['a', 'b', 'c', 'w', 'pool', 'begin'];
    const run = new Function('r', 'pc', ...names, `${text}\nreturn { next: pc };`);
    return (r) => run(r, row.at + 1, row.a, row.b, row.c, row.wide, pool, begin);
  };
  const begin = (given) => Object.assign([], { given });
  return {
    instructions,
    begin,
    step(at, r) {
      if (!made.has(at)) made.set(at, functionFor(listing[at]));
      return made.get(at)(r);
    },
  };
}

// ---- bench/hard-vm.js

const SIZES = {
  NUM: 6,
  CHAR: 3,
  MOVE: 3,
  MATH: 4,
  TEST: 4,
  JUMP: 3,
  IF: 4,
  CALL: 3,
  RET: 1,
  GET: 4,
  SET: 4,
  INVOKE: 4,
  TRY: 3,
  THROW: 2,
  NEW: 3,
  END: 2,
};
const MATH = [
  (a, b) => (a + b) | 0,
  (a, b) => a ^ b,
  Math.imul,
  (a, b) => a >>> b,
  (a, b) => a << b,
  (a, b) => a | b,
  (a, b) => a & b,
];

/** `other` says that an instruction works on return addresses or caught errors, which are no registers. */
export function hardLayer({ code, opcode }) {
  const names = new Map(Object.entries(opcode).map(([name, number]) => [number, name]));
  const instructions = new Map();
  for (let at = 0; at < code.length; at += SIZES[names.get(code[at])]) {
    instructions.set(at, { number: code[at], name: names.get(code[at]) });
  }
  let back = [];
  let caught = [];
  const does = {
    NUM: (r, [a, ...bytes]) => (r[a] = bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)),
    CHAR: (r, [a, b]) => (r[a] += String.fromCharCode(b ^ 85)),
    MOVE: (r, [a, b]) => (r[a] = r[b]),
    MATH: (r, [f, a, b]) => (r[a] = MATH[f](r[a], r[b])),
    TEST: (r, [a, b, c]) => (r[a] = r[b] < r[c]),
    GET: (r, [a, b, c]) => (r[a] = r[b][r[c]]),
    SET: (r, [a, b, c]) => (r[a][r[b]] = r[c]),
    NEW: (r, [a, b]) => (r[a] = b ? [] : ''),
    INVOKE: (r, [a, b, c]) => (r[a] = r[b][r[c]](r[11])),
  };
  const word = ([low, high]) => low | (high << 8);
  return {
    instructions,
    result: 1,
    begin(args) {
      [back, caught] = [[], []];
      return { 0: args[0] };
    },
    step(at, r) {
      const { name } = instructions.get(at);
      const next = at + SIZES[name];
      const operands = code.slice(at + 1, next);
      if (name === 'JUMP') return { next: word(operands) };
      if (name === 'IF') return { next: r[operands[0]] ? word(operands.slice(1)) : next };
      if (name === 'END') return { returns: r[1] };
      if (name === 'CALL') back.push(next);
      if (name === 'CALL') return { next: word(operands), other: true };
      if (name === 'RET') return { next: back.pop(), other: true };
      if (name === 'TRY') caught.push(word(operands));
      if (name === 'TRY') return { next, other: true };
      try {
        does[name](r, operands);
      } catch (error) {
        if (!caught.length) throw error;
        return { next: caught.pop(), other: true };
      }
      return { next };
    },
  };
}

// ---- js-virtualizer: the tool's own handlers are the answer, tried one at a time outside of any trace

export function virtualizerLayer(source) {
  const { JSVM, opNames, bytes, call } = vm.runInThisContext(
    `(() => { ${source}\nreturn { JSVM, opNames, bytes: Buffer.from(''), call: f.toString() }; })()`,
  );
  const POINTER = 0;
  const [, given] = /loadDependencies\(\{([^}]*)\}\)/.exec(call);
  const parameters = /^function \w+\(([^)]*)\)/.exec(call)[1].split(',').map((name) => name.trim()); // prettier-ignore
  const takes = [...given.matchAll(/(\d+): ([\w$.]+)/g)].map(([, register, name]) => [Number(register), name]);
  const result = Number(/return VM\.registers\[(\d+)\]/.exec(call)[1]);
  const machine = (r) => {
    const made = new JSVM();
    made.loadFromString(bytes);
    for (const register of Object.keys(r)) made.registers[register] = r[register];
    return made;
  };
  const step = (at, r) => {
    const number = bytes[at];
    if (opNames[number] === 'END') return { returns: r[result] };
    r[POINTER] = at + 1;
    const made = machine(r);
    if (made.opcodes[number]) made.opcodes[number]();
    for (const register of Object.keys(made.registers)) r[register] = made.registers[register];
    // Behind the last instruction there is nothing, and that is the end too.
    return bytes[r[POINTER]] === undefined ? { returns: r[result] } : { next: r[POINTER] };
  };
  const instructions = new Map();
  const layer = {
    instructions,
    hidden: [POINTER],
    result,
    begin(args) {
      const r = { ...new JSVM().registers };
      for (const [register, name] of takes) {
        const at = parameters.indexOf(name);
        r[register] = at < 0 ? globalThis[name] : args[at];
      }
      return r;
    },
    step,
  };
  // The tool does not say where its instructions begin. They are what runs, on all inputs that are tried.
  layer.note = (at) => instructions.set(at, { number: bytes[at], name: opNames[bytes[at]] });
  return layer;
}

// ---- Other people's tools: they say themselves where their instructions are, and a watched copy says which run

// How a copy of a sample is made to write down its steps as [address, opcode] in $ran.
const WATCHED = {
  'js-confuser-vm': (code) => placed(code, /var op = this\.\w+\[pc\];/, '$ran.push([pc, op]);'),
  // Each function has a list of its own. The first one that runs is the program.
  'js-vm-guard': (code) =>
    placed(code, /var _=b\[i\],o=_\[0\][^;]*;/, '$ran.of ??= b; if ($ran.of === b) $ran.push([i, o]);'),
  // The VM is packed itself, so what it reads from its program is watched instead. It adds up the whole program once
  // before and once after it runs, and an instruction is never read as an operand of another one.
  threads: (code) => code,
  krakvm: (code) => `const Uint8Array = function (size) {
      return new Proxy(new globalThis.Uint8Array(size), { get(list, key) {
        if (typeof key === 'string' && key !== 'length') $ran.push([Number(key)]);
        return Reflect.get(list, key);
      } });
    };\n${code}\n$ran.splice(0, $ran.size), $ran.splice(-$ran.size);`,
};
function placed(code, place, more) {
  if (!place.test(code)) throw new Error('The place where the sample reads an instruction was not found');
  return code.replace(place, (found) => found + more);
}

/**
 * What the single instructions do is not compared for these tools: their registers lie in a list that belongs to all
 * functions, on a stack or in names, so there is no register number to compare. Where the instructions are and which of
 * them run is. `script` gives the sample with its input; the result is in the global name OUTPUT.
 */
export function watchedLayer(tool, about, script) {
  const instructions = new Map(about.instructions.map(({ at, number, name }) => [at, { number, name }]));
  const last = about.instructions.at(-1);
  // Code that changes itself is another instruction afterwards. What ran is what counts then.
  const note = (at, number) => {
    if (instructions.get(at).number !== number) instructions.set(at, { number, name: 'changed while it ran' });
  };
  return {
    instructions,
    walk(args) {
      globalThis.$ran = Object.assign([], { size: about.size ?? last.at + 1 });
      // In a function, because the sample gets a platform of its own.
      vm.runInThisContext(`(() => { ${WATCHED[tool](script(args))} })()`, { timeout: GUARD });
      delete globalThis.window;
      const ran = globalThis.$ran.filter(([at]) => instructions.has(at));
      for (const [at, number] of ran) if (number !== undefined) note(at, number);
      return {
        returns: globalThis.OUTPUT,
        states: new Map(ran.map(([at]) => [at, [{}]])),
        ways: new Set(ran.map(([at], n) => `${at}>${ran[n + 1]?.[0] ?? 'end'}`)),
      };
    },
  };
}
