// A small VM of ours that carries operations of the language as its instructions, one opcode for each. It does nothing
// else, so what fails in it is the operation. An operation is { of, code, inputs }: `code` is an expression with x, y
// and z, `inputs` are lists of what these are. The first is recorded, the second is the other recording, and the rest
// is what the decompiled program has to answer by itself.
import { Writable } from 'node:stream';
import { isDeepStrictEqual, types } from 'node:util';
import vm from 'node:vm';

const [END, LOAD, OUT, FIRST] = [0, 1, 2, 3];
const NAMES = ['x', 'y', 'z'];
const UNUSED = 'unused';
const EXPORTED = 'exported'; // An operation that uses this name is run in a module, which exports it

const at = (input, k) => (k in input ? input[k] : UNUSED);
const takes = (code, name) => new RegExp(`\\b${name}\\b`).test(code);

function instruction({ code }, opcode) {
  const names = NAMES.filter((name) => takes(code, name));
  const given = names.map((name) => `${name} = r[C[p + ${NAMES.indexOf(name) + 2}]]`).join(', ');
  return `if (o === ${opcode}) { ${given ? `const ${given}; ` : ''}r[C[p + 1]] = ${code}; p += 5; }`;
}

/**
 * The script that runs all operations with their input number `which`, and gives a list with their results. `given` is
 * all that it gets, one after the other. The same value must not be there twice, or nobody can tell which one was read.
 * `isModule`: it only runs as a module.
 */
export function hostOf(operations, which) {
  const program = operations.flatMap((_, n) => [
    ...NAMES.flatMap((_, k) => [LOAD, k, n * NAMES.length + k]),
    ...[FIRST + n, NAMES.length, 0, 1, 2],
    ...[OUT, NAMES.length],
  ]);
  const given = operations.flatMap(({ inputs }) => NAMES.map((_, k) => at(inputs[which], k)));
  const lines = [
    `if (o === ${END}) return out;`,
    `if (o === ${LOAD}) { r[C[p + 1]] = a[C[p + 2]]; p += 3; }`,
    `if (o === ${OUT}) { out.push(r[C[p + 1]]); p += 2; }`,
    ...operations.map((one, n) => instruction(one, FIRST + n)),
  ];
  const isModule = operations.some(({ code }) => takes(code, EXPORTED));
  const script = `${isModule ? `export let ${EXPORTED};\n` : ''}function host(C, a) {
  const r = [], out = [];
  let p = 0;
  for (;;) {
    const o = C[p];
    ${lines.join('\n    else ')}
  }
}
host([${[...program, END]}], ${JSON.stringify(given)});`;
  return { script, given, isModule };
}

const PATIENCE = 2000; // Milliseconds until a promise counts as one that never ends
const LATE = Symbol('late');

/** What a value is after all promise jobs: that of a promise, or { rejected }. Throws where a program had to stop. */
export async function settled(value) {
  if (!types.isPromise(value)) return value; // Also one of another realm
  let timer;
  const late = new Promise((ok) => (timer = setTimeout(ok, PATIENCE, LATE)));
  try {
    const said = await Promise.race([value, late]);
    return said === LATE ? { rejected: 'its promise never ended' } : said;
  } catch (error) {
    if (error?.isStop) throw error;
    return { rejected: String(error) };
  } finally {
    clearTimeout(timer);
  }
}

// The console itself stays, as it is what some examples are for.
/** Runs something while the console writes to nowhere. Not for two at once: the second would give back the first's. */
export async function quietly(run) {
  const { _stdout, _stderr } = console;
  console._stdout = console._stderr = new Writable({ write: (chunk, encoding, done) => done() });
  try {
    return await run();
  } finally {
    Object.assign(console, { _stdout, _stderr });
  }
}

/** What the operation gives for an input, without any VM. `run`: runs a script, here or in another realm. */
export async function answerOf({ code }, input, run = vm.runInThisContext) {
  const names = NAMES.map((_, k) => JSON.stringify(at(input, k))).join(', ');
  return settled(run(`((x, y, z, ${EXPORTED}) => (${code}))(${names})`));
}

/** Why an operation cannot show anything, or null. */
export async function faultOf(operation) {
  const [seen, , ...others] = operation.inputs;
  if (others.length < 2) return 'it needs a recorded input, a second one and two more';
  const answers = () => Promise.all([seen, ...others].map((input) => answerOf(operation, input)));
  const [first, ...rest] = await quietly(answers);
  if (rest.every((one) => isDeepStrictEqual(one, first))) return 'it gives the same for each input';
  // One that both recordings have in common looks like a constant of the program, and nobody could tell.
  const [one, other] = operation.inputs;
  const isSame = (name, k) => k in one && takes(operation.code, name) && isDeepStrictEqual(one[k], other[k]);
  const same = NAMES.filter(isSame);
  if (same.length) return `${same.join(' and ')} is the same in both recordings`;
  return null;
}
