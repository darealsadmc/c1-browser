// The names of functions and VM handlers in the store, and where they belong in what an agent is shown. See
// known-names.js for what counts when several gave a name.
import { createHash } from 'node:crypto';
import { KnownNames, marked, NAME_STATES } from './known-names.js';
import { opcodeTable } from './operands.js';
import { Places } from './places.js';
import { matchHandlers, shapesOf } from './same-handlers.js';
import { fromPage } from './untrusted.js';

const SHORTEST = 40; // Letters. A shorter function is the same as another one by accident

export const digestOf = (text) => createHash('sha256').update(text).digest('hex');

/** The interpreter a trace shows: { script, start }, or undefined when the trace does not hold its text. */
export function interpreterOf({ records, lifted }) {
  const code = [...lifted.codes.values()].find((c) => c.number === lifted.dispatch.code);
  const compiled = records.find(
    (r) => r.kind === 'ScriptCompiled' && (r.fields.script ?? code?.script) === code?.script,
  );
  const source = compiled?.fields.source;
  return code && typeof source === 'string' ? { script: digestOf(source), start: code.start } : undefined;
}

// Where a text stands in another one, if that is a single place.
function onlyPlace(text, part) {
  const at = text.indexOf(part);
  return at >= 0 && text.indexOf(part, at + 1) < 0 ? at : undefined;
}

export class NameBook {
  #store;
  #known; // { stamp, names }
  #digests = new WeakMap(); // script -> digest of its text
  #placed = new WeakMap(); // session -> { stamp, byUrl }
  constructor(store) {
    this.#store = store;
  }

  // Another agent can write at any time, so every look asks whether something is new.
  #stamp() {
    const [last] = this.#store.all('SELECT (SELECT max(id) FROM names) a, (SELECT max(id) FROM name_checks) b');
    return `${last.a} ${last.b}`;
  }
  get known() {
    const stamp = this.#stamp();
    if (this.#known?.stamp !== stamp) {
      const names = this.#store.all('SELECT * FROM names ORDER BY id').map(({ stop, person, refs, ...n }) => ({
        ...n,
        end: stop,
        person: !!person,
        refs: JSON.parse(refs),
      }));
      const checks = this.#store
        .all('SELECT * FROM name_checks ORDER BY id')
        .map((c) => ({ ...c, person: !!c.person, agrees: !!c.agrees }));
      this.#known = { stamp, names: new KnownNames({ names, checks }) };
    }
    return this.#known.names;
  }

  /** Keeps a name for a function or a handler, and gives its number. `text` is the code of a function. */
  add({ thing, name, note, refs = [], by, person, text }) {
    const { end, ...rest } = thing;
    const row = { ...rest, stop: end, name, note, refs: JSON.stringify(refs), by, person: person ? 1 : 0 };
    const code = text === undefined ? undefined : this.#store.put(Buffer.from(text));
    return this.#store.insert('names', { ...row, code, created: new Date().toISOString() });
  }
  check({ of, by, person, agrees, why }) {
    const row = { of, by, person: person ? 1 : 0, agrees: agrees ? 1 : 0, why };
    return this.#store.insert('name_checks', { ...row, created: new Date().toISOString() });
  }

  // What each handler of an interpreter does, to know them again in another version. The most complete list is kept.
  keepShapes({ script, start }, shapes) {
    const old = this.#shapesFor(script, start);
    if (old && Object.keys(old).length >= Object.keys(shapes).length) return;
    const created = new Date().toISOString();
    this.#store.insert('vm_shapes', { script, start, shapes: JSON.stringify(shapes), created });
  }
  #shapesFor(script, start) {
    const sql = 'SELECT shapes FROM vm_shapes WHERE script=? AND start=? ORDER BY id DESC LIMIT 1';
    const [row] = this.#store.all(sql, script, start);
    return row && JSON.parse(row.shapes);
  }

  /**
   * The names of the handlers of this VM: { names: opcode -> entry, unsure: [{ entry, why }] }. An entry with
   * `carried` was given to another version of the VM.
   */
  handlers(vm) {
    const own = interpreterOf(vm);
    const all = this.known.all().filter((n) => n.kind === 'handler');
    const names = new Map();
    const unsure = [];
    if (!own || !all.length) return { names, unsure };
    const isOwn = (n) => n.script === own.script && n.start === own.start;
    const table = opcodeTable(vm.explained);
    const shapes = shapesOf(table);
    const ran = new Set(table.map((o) => String(o.opcode)));
    for (const n of all.filter(isOwn)) if (ran.has(n.opcode)) names.set(n.opcode, n);
    const others = Map.groupBy(all.filter((n) => !isOwn(n)), (n) => `${n.script} ${n.start}`); // prettier-ignore
    // The names given last count first.
    for (const list of [...others.values()].sort((a, b) => b.at(-1).id - a.at(-1).id)) {
      const old = this.#shapesFor(list[0].script, list[0].start);
      const match = old && matchHandlers(old, shapes);
      if (!match?.isSame) continue;
      for (const entry of list) {
        const { opcode, why = 'it was not explained when it was named' } = match.handlers.get(entry.opcode) ?? {};
        if (opcode === undefined) unsure.push({ entry, why });
        else if (!names.has(opcode)) names.set(opcode, { ...entry, carried: true });
      }
    }
    return { names, unsure };
  }

  digest(script) {
    if (typeof script.source !== 'string') return undefined;
    if (!this.#digests.has(script)) this.#digests.set(script, digestOf(script.source));
    return this.#digests.get(script);
  }

  /** The named functions of an open recording: [{ script, places, from, to, entry }]. */
  functions({ session }) {
    const stamp = `${this.#stamp()} ${session.scripts.length}`;
    const kept = this.#placed.get(session);
    if (kept?.stamp === stamp) return kept.functions;
    const all = this.known.all().filter((n) => n.kind === 'function');
    const functions = [];
    for (const script of all.length ? session.scripts : []) {
      const digest = this.digest(script);
      if (digest === undefined) continue;
      const places = new Places(script.source, script);
      for (const entry of all) {
        if (entry.script === digest) {
          functions.push({ script, places, from: entry.start, to: entry.end, entry });
          continue;
        }
        const text = this.#store.get(entry.code).toString();
        const at = text.length < SHORTEST ? undefined : onlyPlace(script.source, text);
        if (at === undefined) continue;
        if (functions.some((f) => f.script === script && f.from === at && f.to === at + text.length)) continue;
        functions.push({ script, places, from: at, to: at + text.length, entry: { ...entry, carried: true } });
      }
    }
    this.#placed.set(session, { stamp, functions });
    return functions;
  }

  // The name of the function at a place in an answer. An address can have several scripts; then all of them have to
  // agree, because the answer does not say which one it was.
  #nameAt(opened, functions, { url, line, column }) {
    const address = url === '(no address)' ? '' : url;
    const same = opened.session.scripts.filter((s) => (s.url ?? '') === address && typeof s.source === 'string');
    const found = new Set();
    for (const script of same) {
      const own = functions.filter((f) => f.script === script);
      const at = (own[0]?.places ?? new Places(script.source, script)).offsetOf({ line, column });
      if (at === undefined) continue;
      const inside = own.filter((f) => f.from <= at && at < f.to).sort((a, b) => b.from - a.from);
      found.add(inside[0]?.entry);
    }
    return found.size === 1 ? [...found][0] : undefined;
  }

  /** Puts the name of a function wherever an answer names a place in code. `answer` is already marked for a model. */
  annotated(opened, answer) {
    const functions = this.functions(opened);
    if (!functions.length) return answer;
    const known = new Map();
    const nameOf = (x) => {
      const key = `${x.url} ${x.line}:${x.column}`;
      if (!known.has(key)) known.set(key, this.#nameAt(opened, functions, x));
      return known.get(key);
    };
    const walk = (x) => {
      if (Array.isArray(x)) return x.map(walk);
      if (!x || typeof x !== 'object') return x;
      const out = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]));
      const isPlace = x.source === 'untrusted_script' && x.url !== undefined && x.line > 0 && x.column > 0;
      const entry = isPlace ? nameOf(x) : undefined;
      return entry ? { ...out, known_as: marked(entry) } : out;
    };
    return walk(answer);
  }

  /** An entry as an agent reads it. What agents wrote may have been put into their mouth by a page. */
  told({ id, kind, opcode, state, created, by, person, name, note, refs, checks, earlier = [], carried }) {
    return {
      id,
      kind,
      ...(opcode !== undefined &&
        kind === 'handler' && { opcode: Number.isNaN(Number(opcode)) ? opcode : Number(opcode) }),
      state,
      means: NAME_STATES[state],
      created,
      ...(carried && { note: 'given to another version of this code, where it does the same' }),
      data: fromPage('note', {
        name,
        does: note ?? undefined,
        by: person ? `${by} (a person)` : by,
        refs: refs.length ? refs : undefined,
        checks: checks.length
          ? checks.map((c) => `${c.by} ${c.agrees ? 'agrees' : 'does not agree'}: ${c.why}`)
          : undefined,
        earlier: earlier.length ? earlier.map((e) => `${e.name}, by ${e.by}`) : undefined,
      }),
    };
  }
}
