// The names of functions and VM handlers in the store, and where they belong in what an agent is shown. See
// known-names.js for what counts when several gave a name.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { KnownNames, marked, NAME_STATES } from './known-names.js';
import { MarkBook } from './mark-book.js';
import { readNameLines } from './name-lines.js';
import { opcodeTable } from './operands.js';
import { Places } from './places.js';
import { profileOf } from './running.js';
import { SameFunctions } from './same-function.js';
import { interpreterOf, matchHandlers, shapesOf } from './same-handlers.js';
import { fromPage } from './untrusted.js';

const SAID = 'C1 names.jsonl'; // What the person said in the C1 page. The browser adds lines, nobody changes them.
const COPY = 'C1 names.json'; // All names, for the page to read
const LONGEST = 100_000; // Letters of a function that is kept, to know it again
const SHORTEST = 40; // Letters. A shorter function is the same as another one by accident

export const digestOf = (text) => createHash('sha256').update(text).digest('hex');

// Where a text stands in another one, if that is a single place.
function onlyPlace(text, part) {
  const at = text.indexOf(part);
  return at >= 0 && text.indexOf(part, at + 1) < 0 ? at : undefined;
}

// What is known about a name that was given somewhere else. The same code can still call something else there.
// What somebody agreed to is the name of the old code, so its state stays `there`.
const carriedTo = (entry) => ({ ...entry, carried: true, state: 'carried', there: entry.state });

function carriedNote(kind, { script, outside, there }) {
  const state = there ? `, where it is ${there}` : '';
  const from = `carried over from ${script ? `script ${script.slice(0, 8)}` : 'another version'}${state}, not proven here`;
  if (kind === 'handler') return `${from}: the handler looks the same`;
  const names = outside?.length ? `. ${outside.length} names it takes from outside were not compared` : '';
  return `${from}: the code is the same${outside ? names || ', and it takes nothing from outside' : ''}`;
}

// The copy has the same entries as the lines, sorted into names, checks and marks. An older one has no marks.
function copiedIn(text) {
  try {
    const { names, checks, marks = [] } = JSON.parse(text);
    const lineOf = (what) => (x) => `${JSON.stringify({ ...x, do: what })}\n`;
    const lines = [...names.map(lineOf('name')), ...checks.map(lineOf('check')), ...marks.map(lineOf('mark'))];
    return { ...readNameLines(lines.join('')), size: lines.length };
  } catch {
    return { names: [], checks: [], marks: [], size: 0 };
  }
}

export class NameBook {
  #store;
  #held;
  #entries; // { stamp, names, checks }: all lines of the store
  #known; // { key, names }: those that may be told
  #digests = new WeakMap(); // script -> digest of its text
  #read = new Map(); // file -> size and time when it was read
  #copied = 0; // Entries in the copy
  #placed = new WeakMap(); // session -> { stamp, functions }
  #same = new SameFunctions();
  /** `held` is the HeldBack of who asks. */
  constructor(store, held) {
    this.#store = store;
    this.#held = held;
    this.marks = new MarkBook(store, held);
  }

  #profile() {
    const profile = profileOf(this.#store);
    return fs.existsSync(profile) ? profile : undefined;
  }
  // Takes in what is new in the files of the profile, and writes the copy when it lacks something. Another store can
  // use the same profile and write its own names there, so the copy is read as well.
  #exchange() {
    const profile = this.#profile();
    if (!profile) return;
    const said = this.#fresh(path.join(profile, SAID), readNameLines);
    const copy = this.#fresh(path.join(profile, COPY), copiedIn);
    for (const { names, checks, marks } of [said, copy].filter(Boolean)) {
      names.forEach((n) => this.#insertName(n, n.place && JSON.stringify(n.place)));
      checks.forEach((c) => this.#insertCheck(c));
      marks.forEach((m) => this.marks.insert(m, m.place));
    }
    const [{ n }] = this.#store.all('SELECT (SELECT count(*) FROM names) + (SELECT count(*) FROM name_checks) n');
    if (copy) this.#copied = copy.size;
    if (n + this.marks.count > this.#copied) this.#writeCopy(path.join(profile, COPY));
  }
  // What a file holds, if it has changed since it was read.
  #fresh(file, read) {
    const { size, mtimeMs } = fs.statSync(file, { throwIfNoEntry: false }) ?? {};
    const stamp = `${size} ${mtimeMs}`;
    if (size === undefined || this.#read.get(file) === stamp) return undefined;
    this.#read.set(file, stamp);
    return read(fs.readFileSync(file, 'utf8'));
  }
  // The places go with it, because another store does not have the sessions that an entry was made from.
  // The page never sees half of it, because the file is written beside and then takes the place of the old one.
  #writeCopy(file) {
    const { names, checks } = this.#all();
    const marks = this.marks.all({ places: true });
    const beside = `${file}.${process.pid}`;
    const plain = names.map(({ number: _, code: _code, place, ...n }) => ({
      ...n,
      ...(place && { place: JSON.parse(place) }),
    }));
    fs.writeFileSync(beside, JSON.stringify({ names: plain, checks, marks }));
    try {
      fs.renameSync(beside, file);
      this.#copied = names.length + checks.length + marks.length;
    } catch {
      fs.rmSync(beside, { force: true }); // Somebody is reading it. The next answer tries again.
    }
  }
  // Each field by its name: whatever else stands in a line must not get near the table.
  #insertName({ id, kind, script, start, end, opcode, name, note, refs, by, person, created, text }, place) {
    if (this.#store.all('SELECT 1 FROM names WHERE uid=?', id).length) return undefined;
    const isCode = typeof text === 'string' && text.length <= LONGEST;
    const code = isCode ? this.#store.put(Buffer.from(text)) : undefined;
    const row = { uid: id, kind, script, start, stop: end, opcode, name, note, by, created, code, place };
    return this.#store.insert('names', { ...row, refs: JSON.stringify(refs), person: person ? 1 : 0 });
  }
  #insertCheck({ id, of, by, person, agrees, why, created }) {
    if (this.#store.all('SELECT 1 FROM name_checks WHERE uid=?', id).length) return undefined;
    const row = { uid: id, named: of, by, why, created, person: person ? 1 : 0, agrees: agrees ? 1 : 0 };
    return this.#store.insert('name_checks', row);
  }
  #all() {
    const names = this.#store.all('SELECT * FROM names ORDER BY id').map(({ id, uid, stop, person, refs, ...n }) => ({
      ...n,
      ...{ id: uid, number: id, person: !!person, refs: JSON.parse(refs) },
      ...(stop !== null && { end: stop }),
    }));
    const checks = this.#store
      .all('SELECT * FROM name_checks ORDER BY id')
      .map(({ id: _, uid, named, person, agrees, ...c }) => ({
        ...c,
        ...{ id: uid, of: named, person: !!person, agrees: !!agrees },
      }));
    return { names, checks };
  }
  // Another agent can write at any time, so every look asks whether something is new.
  #stamp() {
    this.#exchange();
    const [last] = this.#store.all('SELECT (SELECT max(id) FROM names) a, (SELECT max(id) FROM name_checks) b');
    return `${last.a} ${last.b}`;
  }
  // `here`: digests of scripts that may be told anyway, because they are in the recording an answer is about. A name
  // from the C1 page does not say where it was given, so it is known by its script.
  #mayTell({ place, script }, here) {
    return this.#held.mayTellMade(place, () => here?.has(script) || this.#held.mayTellScript(script));
  }
  #knownWith(here) {
    const stamp = this.#stamp();
    if (this.#entries?.stamp !== stamp) this.#entries = { stamp, ...this.#all() };
    const { names, checks } = this.#entries;
    const told = names.filter((n) => this.#mayTell(n, here));
    const key = `${stamp} ${told.map((n) => n.number).join()}`;
    if (this.#known?.key !== key) this.#known = { key, names: new KnownNames({ names: told, checks }) };
    return this.#known.names;
  }
  /** The names that may be told. One given on a hidden site plays no part in any answer, also not for the same code. */
  get known() {
    return this.#knownWith();
  }
  /** Whether any function has a name at all, told or not. */
  get namesFunctions() {
    this.#knownWith();
    return this.#entries.names.some((n) => n.kind === 'function');
  }
  /** The same with those in scripts of an open recording that nobody saved. */
  knownIn({ session }) {
    return this.#knownWith(new Set(session.scripts.map((s) => this.digest(s))));
  }
  /** The other ones, only to count them. */
  heldBack() {
    this.#knownWith();
    return this.#entries.names.filter((n) => !this.#mayTell(n));
  }

  // Later than all that is known: two entries of one millisecond would be sorted by their random ids.
  #now() {
    const [{ last }] = this.#store.all(
      'SELECT max(created) last FROM (SELECT created FROM names UNION ALL SELECT created FROM name_checks UNION ALL SELECT created FROM marks)',
    );
    const time = Math.max(Date.now(), last === null ? 0 : Date.parse(last) + 1);
    return new Date(time).toISOString();
  }

  /**
   * Keeps a name for a function or a handler, and gives its number. `text` is the code of a function, `place` is of
   * what it was made, see HeldBack.madeFrom().
   */
  add({ thing, place, ...n }) {
    const number = this.#insertName({ refs: [], ...thing, ...n, id: randomUUID(), created: this.#now() }, place);
    this.#exchange();
    return number;
  }
  check(c) {
    this.#insertCheck({ ...c, id: randomUUID(), created: this.#now() });
    this.#exchange();
  }

  /** Keeps a mark: { on, color, text, about, by, person }, see name-lines.js. */
  mark({ place, ...m }) {
    this.refresh();
    this.marks.insert({ ...m, created: this.#now() }, place);
    this.#exchange();
  }
  /** Takes in what others wrote since the last look. */
  refresh() {
    this.#exchange();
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
    const own = this.interpreter(vm);
    const all = this.known.all().filter((n) => n.kind === 'handler');
    const names = new Map();
    const unsure = [];
    const isOwn = (n) => n.script === own.script && n.start === own.start;
    if (!own) return { names, unsure };
    const table = opcodeTable(vm.explained);
    const shapes = shapesOf(table);
    this.keepShapes(own, shapes); // To know this VM again, and because a name from the page comes without them.
    const ran = new Set(table.map((o) => String(o.opcode)));
    for (const n of all.filter(isOwn)) if (ran.has(n.opcode)) names.set(n.opcode, n);
    const others = Map.groupBy(all.filter((n) => !isOwn(n)), (n) => `${n.script} ${n.start}`); // prettier-ignore
    // The names given last count first.
    for (const list of [...others.values()].sort(
      (a, b) => Math.max(...b.map((n) => n.number)) - Math.max(...a.map((n) => n.number)),
    )) {
      const old = this.#shapesFor(list[0].script, list[0].start);
      const match = old && matchHandlers(old, shapes);
      if (!match?.isSame) continue;
      for (const entry of list) {
        const { opcode, why = 'it was not explained when it was named' } = match.handlers.get(entry.opcode) ?? {};
        if (opcode === undefined) unsure.push({ entry, why });
        else if (!names.has(opcode)) names.set(opcode, carriedTo(entry));
      }
    }
    return { names, unsure };
  }

  /** { script, start }: the digest of the script an interpreter is in, and where it begins there. */
  interpreter(vm) {
    const found = interpreterOf(vm);
    return found && { script: digestOf(found.text), start: found.start };
  }

  digest(script) {
    if (typeof script.source !== 'string') return undefined;
    if (!this.#digests.has(script)) this.#digests.set(script, digestOf(script.source));
    return this.#digests.get(script);
  }

  /** The named functions of an open recording: [{ script, places, from, to, entry }]. */
  functions({ session }) {
    const all = this.knownIn({ session })
      .all()
      .filter((n) => n.kind === 'function');
    const stamp = `${session.scripts.length} ${this.#known.key}`;
    const kept = this.#placed.get(session);
    if (kept?.stamp === stamp) return kept.functions;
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
        if (text.length < SHORTEST) continue;
        const at = onlyPlace(script.source, text);
        // Another run of a minifier gives all variables other names, and the function is still the same.
        const range = at === undefined ? this.#same.find(text, script) : { from: at, to: at + text.length };
        if (!range) continue;
        if (functions.some((f) => f.script === script && f.from === range.from && f.to === range.to)) continue;
        const outside = this.#same.outsideOf(text);
        functions.push({ script, places, ...range, entry: { ...carriedTo(entry), outside } });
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
  told({ number, kind, opcode, state, created, by, person, name, note, refs, checks, earlier = [], carried, ...more }) {
    return {
      id: number,
      kind,
      ...(opcode !== undefined &&
        kind === 'handler' && { opcode: Number.isNaN(Number(opcode)) ? opcode : Number(opcode) }),
      state,
      means: NAME_STATES[state],
      created,
      ...(carried && { note: carriedNote(kind, more) }),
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
