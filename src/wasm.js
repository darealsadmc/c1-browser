// Calls between JavaScript and WASM, from the recorder's WasmCall records. See "WASM" in docs/RECORDING.md.
const INTO = 1;
const CUT = 1; // In `flags`: the call has more arguments or results than were kept.

// An f32 arrives as the double with the same value. What a person would have written is the shortest number that
// means the same f32.
function shortest(n) {
  for (let digits = 1; digits < 9; digits++)
    if (Math.fround(Number(n.toPrecision(digits))) === n) return Number(n.toPrecision(digits));
  return n;
}

// A number as text. An i64 has the n of a BigInt, which is what it is in JavaScript; other kinds only have a name.
export function numberOf({ value, kind }) {
  if (kind === 'i64') return `${BigInt.asIntN(64, BigInt(value))}n`;
  if (kind === 'f32' && Number.isFinite(value)) value = shortest(value);
  if (kind === 'i32' || kind === 'f32' || kind === 'f64') return Object.is(value, -0) ? '-0' : String(value);
  return kind === 'other' ? 'not a number' : kind;
}

// A call can say where a text lies by two numbers, address and length. Nothing in WASM marks them: it is a guess.
function memoryOf(f) {
  if (!f.memory?.length) return undefined;
  const size = f.arguments[f.offset + 1].value >>> 0;
  const out = { guess: true, argument: f.offset + 1, size };
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(f.memory, { stream: size > f.memory.length });
    if (!/[^\P{Cc}\t\n\r]/u.test(text)) return { ...out, text };
  } catch {
    /* Not text */
  }
  return { ...out, hex: f.memory.toString('hex') };
}

export function readCall(f) {
  const word = (bytes) => bytes?.toString('utf8') ?? '',
    into = f.type === INTO,
    from = word(f.api),
    name = word(f.name);
  const values = (f.arguments ?? []).map(numberOf),
    args = values.slice(0, f.end),
    results = values.slice(f.end),
    memory = memoryOf(f);
  const call = {
    how: into ? 'called into' : 'called out of',
    name: `${into ? '' : `${from}.`}${name || `function ${f.function}`}`,
    module: f.module.toString(16).padStart(8, '0'),
    function: f.function,
    total: f.total,
  };
  // Without a stack it only says how often the function was called so far.
  if (!f.stack) return { ...call, count: f.total };
  const threw = f.result === 0;
  return {
    ...call,
    count: f.count ?? 1,
    args,
    ...(threw ? { threw } : results.length && { value: results.join(', ') }),
    ...(f.flags & CUT && { cut: true }),
    ...(memory && { memory }),
  };
}

export const DID = { 'called into': 'a script called into WASM', 'called out of': 'WASM called out to JavaScript' };
// The one sentence with a name that the page chose; overview.js takes it apart again with `parted`.
export const didOf = (i) => `${DID[i.how]}: ${i.name}`;
export function parted(sentence) {
  const did = Object.values(DID).find((d) => sentence.startsWith(`${d}: `));
  return did && { did, name: sentence.slice(did.length + 2) };
}

const times = (n) => `${n} ${n === 1 ? 'time' : 'times'}`;
export function saidOf(i) {
  const what = i.how === 'called into' ? `called into WASM: ${i.name}` : `WASM called out to ${i.name}`;
  if (!i.args) return `${what}, ${times(i.total)} so far`;
  const { memory } = i,
    held =
      memory &&
      `; perhaps memory at argument ${memory.argument}: ${memory.text !== undefined ? JSON.stringify(memory.text) : memory.hex}`;
  return `${what}(${i.args.join(', ')}${i.cut ? ', ...' : ''})${i.threw ? ' threw' : i.value !== undefined ? ` -> ${i.value}` : ''}${i.count > 1 ? `, at least ${times(i.count)}` : ''}${held ?? ''}`;
}
