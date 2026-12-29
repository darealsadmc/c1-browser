// Which scripts a recording has, so that a replay finds each of them again although its number is another one, and for
// code that a page makes itself often its text too. engine/made_scripts.h reads this and says how they are matched.
import { withoutNonce } from './order.js';
import { Buffer } from './platform.js';

const varint = (out, n) => {
  for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) + 128);
  out.push(n);
};

/** The length of a text or of a WASM module, and FNV-1a over its 16-bit units or bytes. */
export function textKey(source, from = 0, to = source.length) {
  let hash = 2166136261;
  if (typeof source === 'string')
    for (let i = from; i < to; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  else for (let i = from; i < to; i++) hash = Math.imul(hash ^ source[i], 16777619);
  return { length: to - from, hash: hash >>> 0 };
}

/**
 * The key of a text, that of its `core` without white space at both ends, and what stands before the core: how many
 * units in all (`before`), ends of lines, and units on its own first line. Measure() of the engine gives the same.
 */
export function measure(source) {
  const whole = textKey(source);
  if (typeof source !== 'string') return { whole, core: whole, before: 0, lines: 0, columns: 0 };
  const before = source.length - source.trimStart().length;
  const end = before + source.trim().length;
  if (!before && end === source.length) return { whole, core: whole, before: 0, lines: 0, columns: 0 };
  const rows = source.slice(0, before).split(/\r\n|[\n\r\u2028\u2029]/);
  return { whole, core: textKey(source, before, end), before, lines: rows.length - 1, columns: rows.at(-1).length };
}

/** Feed it the records of a recording. */
export class ScriptBook {
  #threads = new Map();
  #realms = new Map();
  #numbers = new Map();

  add(r) {
    const thread = `${r.process}:${r.stream}`;
    const f = r.fields;
    if (r.kind === 'StreamBegin') this.#thread(thread).worker = f.type === 'worker';
    else if (r.kind === 'RealmBegin') {
      if (f.world === undefined) this.#realm(thread, r.realm, f);
    } else if (r.kind === 'Answers' && f.url !== undefined) this.#realm(thread, r.realm, f);
    else if (r.kind === 'Cause')
      this.#thread(thread).causes.set(f.task, f.stack?.[0] ?? this.#thread(thread).causes.get(f.cause));
    else if (r.kind === 'ScriptCompiled' && f.source !== undefined) this.#script(thread, r.realm, f);
  }
  #thread(name) {
    if (!this.#threads.has(name)) this.#threads.set(name, { worker: false, causes: new Map() });
    return this.#threads.get(name);
  }
  #realm(thread, number, { url = '', path = '' }) {
    const at = `${thread}:${number}`;
    if (this.#realms.has(at)) Object.assign(this.#realms.get(at), { url });
    else this.#realms.set(at, { url, path, worker: this.#thread(thread).worker, scripts: [] });
  }
  #script(thread, number, { script, url, name, source, stack, cause }) {
    const address = url || name || '';
    // One with an address of its own was loaded. Who asked for it does not say which one it is.
    const place = stack?.[0] ?? (address ? undefined : this.#thread(thread).causes.get(cause));
    const call = place && { ...place, script: this.number(thread, place.script) };
    const row = { script: this.number(thread, script), call, address, ...measure(source) };
    this.#realms.get(`${thread}:${number}`)?.scripts.push(row);
  }

  /** A number for a script that no other script of the recording has. Two threads can use the same one. */
  number(thread, script) {
    const key = `${thread}:${script}`;
    if (!this.#numbers.has(key)) this.#numbers.set(key, this.#numbers.size + 1);
    return this.#numbers.get(key);
  }

  /** [{ url, path, worker, scripts }], one for each page, frame and worker that ran a script. */
  tables() {
    return [...this.#realms.values()].filter((realm) => realm.scripts.length);
  }
}

/** The rows as the engine reads them. */
export function packScripts(scripts) {
  const out = [];
  for (const { script, call, address, whole, core, before, lines, columns } of scripts) {
    varint(out, script);
    for (const n of call ? [call.script, call.line, call.column] : [0, 0, 0]) varint(out, n);
    varint(out, address ? textKey(withoutNonce(address)).hash : 0);
    for (const n of [whole.length, whole.hash, core.length, core.hash, before, lines, columns]) varint(out, n);
  }
  return Buffer.from(out);
}
