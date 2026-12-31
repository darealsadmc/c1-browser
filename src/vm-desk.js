// What the VM view asks of one recording with steps of V8: its threads, the VM in one of them, and one moment of
// that VM. The page runs it in a worker of its own, because lifting takes 0.2 ms a step.
import { elsewhereText, signsOf, unexplainedText } from './against.js';
import { pickerFoundBy, searchedBy } from './core.js';
import { grantedRows } from './granted.js';
import { saysStopped, watched } from './limit.js';
import { blocksOf } from './vm-blocks.js';
import { Buffer } from './platform.js';
import { RecordingReader } from './recording.js';
import { Threads } from './step-threads.js';
import { interpreterOf } from './same-handlers.js';
import { TracedVm } from './traced-vm.js';
import { listingRows, opcodeRows } from './vm-listing.js';
import { ROLES } from './vm-roles.js';
import { show, UNSEEN } from './vm-view.js';

const USES = 500; // Rows of one answer
const HISTORY = 1000;
const CELLS = 5000;
const MOST = 5; // Places that are compared, the same as in src/candidates.js
const NEARLY = 0.9; // Of the work of the script: nothing better is looked for
const LONG = 10_000; // Milliseconds of one lifting, from which on no other place is lifted to compare it
const EVERY_SLOT = '*'; // The same in interface/tracer.js

const bytesOf = (records) => records.reduce((n, r) => n + (r.kind === 'Steps' ? r.fields.value.length : 0), 0);

// The interpreter as names are kept for it, see known-names.js: { script: SHA-256 of its text, start }.
async function placeOf(vm) {
  const found = interpreterOf(vm);
  if (!found) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(found.text));
  return { script: Buffer.from(digest).toString('hex'), start: found.start };
}

export class VmDesk {
  #ask;
  #tell;
  #threads = null;
  #vm = null;
  #stops;
  #isStopped = false; // The last lifting
  // ask(question): how the reader of a session asks, see interface/reader.js. tell({ stage, done, all })
  // `stops()`: how often somebody asked for an end of the lifting, if they can.
  constructor(ask, tell = () => {}, stops = () => 0) {
    this.#ask = ask;
    this.#tell = tell;
    this.#stops = stops;
  }

  // Reads the recording once and keeps only what the lifting needs.
  async threads() {
    if (!this.#threads) {
      const { parts } = await this.#ask('state');
      const all = parts.reduce((n, p) => n + p.size, 0);
      const reader = new RecordingReader();
      const threads = new Threads([]);
      let done = 0;
      for (const [k, part] of parts.entries()) {
        if (k) reader.nextPart();
        for (let at = 0; at < part.size;) {
          const bytes = new Uint8Array(await this.#ask(`data/${part.number}/${at}`, 'arraybuffer'));
          if (!bytes.length) break;
          reader.feed(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)).forEach((r) => threads.take(r));
          at += bytes.length;
          done += bytes.length;
          this.#tell({ stage: 'Reading', done, all });
        }
      }
      this.#threads = threads.hasSteps ? threads.sorted() : [];
    }
    return this.#threads.map((records) => ({
      name: `${records[0].process}:${records[0].stream}`,
      bytes: bytesOf(records),
    }));
  }

  // How far a walk through these records is.
  #listen(records) {
    const all = bytesOf(records);
    const tell = ({ stage, at, part }) =>
      this.#tell({ stage: `${stage}: ${at}`, ...(part !== undefined && { done: Math.floor(part * all), all }) });
    watched({ tell, stops: this.#stops });
  }

  // Notes whether somebody stopped it, also when there is nothing to show for it.
  #kept(lifting) {
    try {
      const vm = lifting();
      this.#isStopped = saysStopped(vm.lifted.ended);
      return vm;
    } catch (e) {
      this.#isStopped = saysStopped(e.message);
      throw e;
    }
  }

  // The place that explains most of what the script did, the one that is used most first. The program is not run here,
  // so this can choose another one than src/candidates.js. { vm, number, isCompared }
  #best(records) {
    const from = performance.now();
    let best = { vm: this.#kept(() => new TracedVm(records, 1)), number: 1 };
    best.worth = worthOf(best.vm);
    if (best.worth >= NEARLY || this.#isStopped) return { ...best, isCompared: true };
    const last = Math.min(MOST, best.vm.lifted.dispatch.others.length + 1);
    if (last > 1 && performance.now() - from > LONG) return { ...best, isCompared: false };
    for (let number = 2; number <= last && best.worth < NEARLY; number++) {
      this.#tell({ stage: `Lifting place ${number} to compare it` });
      const vm = liftedAt(records, number);
      if (this.#stops() > 0) break;
      const worth = vm ? worthOf(vm) : 0;
      if (worth > best.worth) best = { vm, number, worth };
    }
    return { ...best, isCompared: true };
  }

  // Lifts one VM. thread and dispatcher count from 1, and without a dispatcher the best one is taken. choices:
  // [[slot, role]], what a person says a value is.
  async open({ thread = 1, dispatcher: wanted = 0, choices = [] } = {}) {
    await this.threads();
    this.#vm = null;
    // What is kept for these records is a part.
    if (this.#isStopped) this.#threads = this.#threads.map((records) => [...records]);
    this.#isStopped = false;
    this.#tell({ stage: 'Lifting' });
    this.#listen(this.#threads[thread - 1]);
    const records = this.#threads[thread - 1];
    const lifting = () => new TracedVm(records, wanted || 1, undefined, new Map(choices));
    const isGiven = wanted > 0 || choices.length > 0;
    const {
      vm,
      number: dispatcher,
      isCompared,
    } = isGiven ? { vm: this.#kept(lifting), number: wanted || 1, isCompared: true } : this.#best(records);
    const { runs } = vm.lifted;
    const steps = new Array(runs.length).fill(0);
    const first = [];
    const { states } = vm.view;
    for (let n = 0; n < states.length; n++) {
      const { run } = states.step(n);
      first[run] ??= n;
      steps[run]++;
    }
    this.#vm = vm;
    const { score } = vm.explained;
    return {
      ...vm.view.meta,
      kinds: ROLES,
      runs: runs.map((r, k) => ({
        run: k + 1,
        parent: r.parent ? r.parent.run + 1 : null,
        steps: steps[k],
        first: first[k],
      })),
      dispatcher,
      reading: readingOf(vm, dispatcher, isCompared),
      isStopped: this.#isStopped, // Somebody ended it, and it can be read again
      interpreter: await placeOf(vm),
      opcodes: score.opcodes,
      explained: score.explained,
    };
  }
  get #view() {
    if (!this.#vm) throw new Error('No VM is open');
    return this.#vm.view;
  }
  // The code of a run that another one started belongs to the code of that one.
  #topOf(run) {
    const { runs } = this.#vm.lifted;
    let at = run - 1;
    while (runs[at].parent) at = runs[at].parent.run;
    return at + 1;
  }

  program({ run }) {
    const top = this.#topOf(run);
    const { lines, algorithms, missing, leftOut, rests } = this.#vm.code(top);
    const rows = listingRows(this.#vm, top);
    const opcodesOf = (list) => new Set(list.map((r) => r.opcode));
    const notRead = opcodesOf(rows.filter((r) => !r.isRead));
    const opcodes = opcodesOf(rows).size;
    return {
      run: top,
      rows,
      read: rows.filter((r) => r.isRead).length,
      opcodes,
      opcodesRead: opcodes - notRead.size,
      code: lines.map(({ text, pc, pcs, about }) => ({ text, pc, pcs, about })),
      granted: grantedRows(rests, leftOut, rows), // What it takes for granted, because it was so each time
      leftOut, // Checks of the interpreter that the code does not show: [{ text, pcs }]
      algorithms: algorithms.map((a) => ({ name: a.name, sure: a.sure, address: a.pc })),
      missing: missing.length,
    };
  }
  // The blocks of the same rows, see src/vm-blocks.js.
  graph({ run }) {
    const top = this.#topOf(run);
    const { states } = this.#view;
    const followed = new Map(); // `from to` -> { from, to, n }
    let entry;
    for (let n = 0; n < states.length; n++) {
      const { pc, run: at } = states.step(n);
      if (this.#topOf(at + 1) !== top) continue;
      entry ??= pc;
      const after = states.next(n);
      if (after < 0) continue;
      const to = states.step(after).pc;
      const key = `${pc} ${to}`;
      if (!followed.has(key)) followed.set(key, { from: pc, to, n: 0 });
      followed.get(key).n++;
    }
    const rows = listingRows(this.#vm, top);
    const first = rows.find((r) => r.pc === entry)?.id;
    return { run: top, ...blocksOf(rows, first, [...followed.values()]) };
  }
  // What each opcode does, and what its steps read and wrote where nothing explains it. Those come first, then the ones
  // that are only partly read.
  opcodes({ run }) {
    const rows = opcodeRows(this.#vm, this.#topOf(run));
    rows.sort((a, b) => a.explained - b.explained || a.isRead - b.isRead || b.count - a.count);
    return { rows: rows.map((r) => ({ ...r, opcode: String(r.opcode) })) };
  }
  // One moment. against: 'last', 'here' or a step. Also the steps before and after it at the same address.
  moment({ n, against = 'last', open = [] }) {
    const { states } = this.#view;
    const now = this.#view.step(n, { open });
    const { from, changes } = this.#view.changes(n, against);
    let after = states.next(n);
    while (after >= 0 && states.step(after).pc !== now.address) after = states.next(after);
    const next = states.next(n);
    const to = next < 0 ? null : states.step(next).pc; // Where this step went
    return { ...now, top: this.#topOf(now.run), against: from, changes, before: states.lastHere(n), after, to };
  }
  // The address over the steps, for a picture that is `wide` columns broad: the lowest and the highest of each column,
  // as the place of that address among all that ran.
  course({ from = 0, to = this.#view.states.length, wide }) {
    const { states } = this.#view;
    this.#vm.order ??= orderOf(states);
    const { rank, size } = this.#vm.order;
    const columns = Math.min(wide, to - from);
    const low = new Uint32Array(columns).fill(size);
    const high = new Uint32Array(columns);
    for (let n = from; n < to; n++) {
      const x = Math.floor(((n - from) * columns) / (to - from));
      const at = rank[n];
      if (at < low[x]) low[x] = at;
      if (at > high[x]) high[x] = at;
    }
    return { from, to, size, low, high };
  }
  // When the values of a role were written: a row for each cell with its last value, and in which of `wide` equal
  // parts of the steps from `from` to `to` that was. EVERY_SLOT: those of all roles that were ever written.
  cells({ slot, run, wide, from = 0, to = this.#view.states.length }) {
    const { states, roles } = this.#view;
    const first = this.#firstOf(run);
    const placesOf = (name) =>
      this.#view.placesOf(name, first).filter((id) => !states.places[id].key.endsWith('.length'));
    const isEvery = slot === EVERY_SLOT;
    const once = new Set(); // Two roles can be the same list
    const ids = !isEvery
      ? placesOf(slot)
      : roles.flatMap((r) =>
          placesOf(r.slot).filter((id) => states.timesWritten(id) > 0 && !once.has(id) && once.add(id)),
        );
    const rows = ids.map((id) => {
      const parts = new Set();
      let [begin, end] = [null, null];
      for (const w of states.history(id)) {
        if (w.step >= from && w.step < to) parts.add(Math.floor(((w.step - from) * wide) / (to - from)));
        begin ??= w.step;
        end = w.step;
      }
      const held = states.end(id);
      return {
        ...this.#view.describe(id),
        writes: states.timesWritten(id),
        begin,
        end,
        value: held ? show(held.v) : UNSEEN,
        parts: [...parts],
      };
    });
    rows.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    return { slot, wide, from, to, rows: rows.slice(0, CELLS), all: rows.length };
  }
  #firstOf(run) {
    const { states } = this.#view;
    for (let n = 0; n < states.length; n++) if (states.step(n).run === run - 1) return n;
    return 0;
  }
  // The next step at an address after step n, from the beginning again when there is none.
  next({ address, n }) {
    const { states } = this.#view;
    for (let k = 1; k <= states.length; k++) {
      const at = (n + k) % states.length;
      if (states.step(at).pc === address) return { n: at };
    }
    return { n };
  }
  value({ slot, n, after = 0 }) {
    return this.#view.value(slot, n, { after, limit: HISTORY });
  }
  origin({ slot, n }) {
    const { ends, made: all, isCut } = this.#view.origin(slot, n);
    // Without what only picked something, so what went into each stands at another position now.
    const values = all.map((m, k) => ({ ...m, k })).filter((m) => m.how === 'value');
    const now = new Map(values.slice(0, USES).map(({ k }, n) => [k, n]));
    const made = values.map(({ from, k: before, of, ...m }) => ({
      ...m,
      of: { made: of.made.flatMap((k) => now.get(k) ?? []), ends: of.ends.filter((k) => k < USES) },
    }));
    return {
      ends: ends.slice(0, USES),
      made: made.slice(0, USES),
      all: { ends: ends.length, made: made.length, picked: all.length - made.length },
      isCut,
    };
  }
  uses({ slot, n }) {
    const { uses, isCut } = this.#view.uses(slot, n);
    return { uses: uses.slice(0, USES), all: uses.length, isCut };
  }
  sent() {
    this.#tell({ stage: 'Following what was sent' });
    const { handed, ended } = this.#vm.sent;
    return {
      ended,
      sent: handed.map((s) => ({ ...s, address: s.step === null ? null : this.#view.states.step(s.step).pc })),
    };
  }
}

// The VM at a place, or null if no program can be cut out there.
function liftedAt(records, number) {
  try {
    return new TracedVm(records, number);
  } catch {
    return null;
  }
}
// How much of what the script did a place explains, from 0 to 1. Nothing, if something speaks against it.
function worthOf({ lifted, explained }) {
  const { share, missing, kind } = signsOf(lifted, lifted.dispatch);
  if (kind || (missing && !lifted.ended)) return 0;
  const { steps, stepsExplained } = explained.score;
  return steps ? (share * stepsExplained) / steps : 0;
}

// How far the program can be believed: { state, why, candidates }. `open` means that nobody ran it against the result
// that was recorded. A wrong loop can be explained without a mistake too, so that no opcode is unknown says nothing.
// Every place that picks code by a number is a candidate; they count from 1 like `dispatcher`.
function readingOf(vm, dispatcher, isCompared) {
  const { dispatch, codes } = vm.lifted;
  const others = [...dispatch.others];
  others.splice(dispatcher - 1, 0, dispatch);
  const candidates = others.map((d, k) => {
    const code = [...codes.values()].find((c) => c.number === d.code);
    return {
      number: k + 1,
      kind: d.kind,
      times: d.count,
      opcodes: d.opcodes.size,
      script: code?.script,
      name: code?.name,
      from: code?.start,
      to: code?.end,
    };
  });
  // The program is not run here, so only what the steps show can speak against it.
  const { signs, work, missing, kind } = signsOf(vm.lifted, dispatch);
  const against = [kind, vm.lifted.ended ? null : missing].filter(Boolean);
  const notCompared = isCompared ? null : 'the other places were not compared, because lifting one of them takes long';
  const doubts = [vm.lifted.ended, notCompared, elsewhereText(work), unexplainedText(vm.explained.score)].filter(
    Boolean,
  );
  return {
    state: against.length ? 'wrong' : 'open',
    why: [...against, ...doubts, ...signs.why],
    candidates,
    searched: { decoders: searchedBy(vm.records), dispatcher: pickerFoundBy(vm.records) }, // In which language
  };
}

// For every step the place of its address among all addresses in their order.
function orderOf(states) {
  const addresses = Float64Array.from({ length: states.length }, (_, n) => states.step(n).pc);
  const all = [...new Set(addresses)].sort((a, b) => a - b);
  const places = new Map(all.map((pc, k) => [pc, k]));
  return { rank: Uint32Array.from(addresses, (pc) => places.get(pc)), size: all.length };
}
