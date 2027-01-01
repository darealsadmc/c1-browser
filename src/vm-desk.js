// What the VM view asks of one recording with steps of V8: its threads, the VM in one of them, and one moment of
// that VM. The page runs it in a worker of its own. The VM itself is open in the core, see src/open-vm.js.
import { grantedRows } from './granted.js';
import { saysStopped, watched } from './limit.js';
import { OpenTrace, ROLES } from './open-vm.js';
import { Buffer } from './platform.js';
import { RecordingReader } from './recording.js';
import { Threads } from './step-threads.js';

const USES = 500; // Rows of one answer
const HISTORY = 1000;

const bytesOf = (records) => records.reduce((n, r) => n + (r.kind === 'Steps' ? r.fields.value.length : 0), 0);

// The interpreter as names are kept for it, see known-names.js: { script: SHA-256 of its text, start }.
async function placeOf(vm) {
  const found = vm.interpreter;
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

  // Lifts one VM. thread and dispatcher count from 1, and without a dispatcher the best one is taken. choices:
  // [[slot, role]], what a person says a value is.
  async open({ thread = 1, dispatcher: wanted = 0, choices = [] } = {}) {
    await this.threads();
    this.#vm = null;
    this.#tell({ stage: 'Lifting' });
    const records = this.#threads[thread - 1];
    this.#listen(records);
    const vm = await new OpenTrace(records).choose({
      which: wanted || (choices.length ? 1 : 0),
      choices: new Map(choices),
      orFirst: true,
    });
    this.#vm = vm;
    const { runs, score, dispatch, ended } = vm.about;
    return {
      ...vm.meta,
      kinds: ROLES,
      runs: runs.map(({ parent, steps, first }, k) => ({
        run: k + 1,
        parent: parent === null ? null : parent + 1,
        steps,
        first,
      })),
      dispatcher: dispatch.number,
      reading: readingOf(vm),
      isStopped: saysStopped(ended), // Somebody ended it, and it can be read again
      interpreter: await placeOf(vm),
      opcodes: score.opcodes,
      explained: score.explained,
    };
  }
  get #open() {
    if (!this.#vm) throw new Error('No VM is open');
    return this.#vm;
  }
  // The code of a run that another one started belongs to the code of that one.
  #topOf(run) {
    const { runs } = this.#open.about;
    let at = run - 1;
    while (runs[at].parent !== null) at = runs[at].parent;
    return at + 1;
  }

  program({ run }) {
    const top = this.#topOf(run);
    const { lines, algorithms, missing, leftOut, rests } = this.#open.code(top);
    const rows = this.#open.rows(top);
    const opcodesOf = (list) => new Set(list.map((r) => r.opcode));
    const notRead = opcodesOf(rows.filter((r) => !r.isRead));
    const opcodes = opcodesOf(rows).size;
    return {
      run: top,
      rows,
      read: rows.filter((r) => r.isRead).length,
      opcodes,
      opcodesRead: opcodes - notRead.size,
      code: lines,
      granted: grantedRows(rests, leftOut, rows), // What it takes for granted, because it was so each time
      leftOut, // Checks of the interpreter that the code does not show: [{ text, pcs }]
      algorithms: algorithms.map((a) => ({ name: a.name, sure: a.sure, address: a.pc })),
      missing: missing.length,
    };
  }
  // The blocks of the same rows
  graph({ run }) {
    const top = this.#topOf(run);
    return { run: top, ...this.#open.graph(top) };
  }
  // What each opcode does, and what its steps read and wrote where nothing explains it. Those come first, then the ones
  // that are only partly read.
  opcodes({ run }) {
    const rows = [...this.#open.opcodes(this.#topOf(run))];
    rows.sort((a, b) => a.explained - b.explained || a.isRead - b.isRead || b.count - a.count);
    return { rows: rows.map((r) => ({ ...r, opcode: String(r.opcode) })) };
  }
  // One moment. against: 'last', 'here' or a step. Also the steps before and after it at the same address.
  moment({ n, against = 'last', open = [] }) {
    const now = this.#open.ask('step', n, open);
    const { from, changes } = this.#open.ask('changes', n, against);
    const { top, before, after, to } = this.#open.ask('around', n);
    return { ...now, top, against: from, changes, before: before ?? -1, after: after ?? -1, to };
  }
  // The address over the steps, for a picture that is `wide` columns broad: the lowest and the highest of each column,
  // as the place of that address among all that ran.
  course({ from = 0, to = this.#open.about.score.steps, wide }) {
    return this.#open.ask('course', wide, from, to);
  }
  // When the values of a role were written: a row for each cell with its last value, and in which of `wide` equal
  // parts of the steps from `from` to `to` that was. The slot `*`: those of all roles that were ever written.
  cells({ slot, run, wide, from = 0, to = this.#open.about.score.steps }) {
    return this.#open.ask('cells', slot, run - 1, wide, from, to);
  }
  // The next step at an address after step n, from the beginning again when there is none.
  next({ address, n }) {
    return { n: this.#open.ask('next at', address, n) };
  }
  value({ slot, n, after = 0 }) {
    return this.#open.ask('value', slot, n, after, HISTORY);
  }
  origin({ slot, n }) {
    const { ends, made: all, isCut } = this.#open.ask('origin', slot, n);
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
    const { uses, isCut } = this.#open.ask('uses', slot, n);
    return { uses: uses.slice(0, USES), all: uses.length, isCut };
  }
  sent() {
    this.#tell({ stage: 'Following what was sent' });
    const { handed, ended } = this.#open.sent;
    return { ended, sent: handed };
  }
}

// How far the program can be believed: { state, why, candidates }. `open` means that nobody ran it against the result
// that was recorded. Every place that picks code by a number is a candidate; they count from 1 like `dispatcher`.
function readingOf(vm) {
  const { dispatch } = vm.about;
  const others = [...dispatch.others];
  others.splice(dispatch.number - 1, 0, dispatch);
  const candidates = others.map((place, k) => {
    const { kind, count: times, opcodes } = place;
    const { script, name, start: from, end: to } = vm.functionOf(place) ?? {};
    return { number: k + 1, kind, times, opcodes, script, name, from, to };
  });
  return { ...vm.reading, candidates };
}
