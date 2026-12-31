// What a VM held at every step, for a view: `meta`, `step(n)`, `changes(n, against)`, `near(from, to)` and
// `value(slot, n)`. Nothing is made before it is asked for, and a list is only read as far as it is shown.
//
// Steps count from 0 through all runs. A slot is `#17.3` for a cell of object 17, `#17` for all of it, or the name of a
// variable of the interpreter, such as `s0.4`, as it was in the run of that step.
// All texts can hold what a page wrote.
import { evaluate, num, text, UNKNOWN } from './formula.js';
import { isCode, OTHER, Ref } from './shadow.js';
import { Follower } from './vm-follow.js';
import { WhoPut } from './who-put.js';
import { Moments } from './vm-moments.js';
import { rolesOf } from './vm-roles.js';

const CELLS = 64; // Of one list, if nothing else is asked for
const LONG = 80;
export const UNSEEN = '(not seen)';

export function show(v, most = LONG) {
  if (v === OTHER || typeof v === 'symbol') return '?';
  const isText = v instanceof Ref && v.what === 'text';
  if (v instanceof Ref && !isText) {
    const what = isCode(v) ? `${v.what} ${v.about || '(no name)'}` : (v.what === 'object' && v.about) || v.what;
    return `${what} #${v.id}`;
  }
  const plain = isText ? v.about : v;
  const s = typeof plain === 'string' ? JSON.stringify(plain) : Object.is(v, -0) ? '-0' : String(v);
  return s.length > most ? `${s.slice(0, most)}... (${s.length - 2})` : s;
}

export class VmView {
  constructor(lifted, explained, { choices = new Map(), records } = {}) {
    Object.assign(this, { lifted, records });
    this.states = lifted.states;
    this.moments = new Moments(lifted, explained);
    this.roles = rolesOf(lifted, explained, this.moments, choices);
    this.position = this.roles.find((r) => r.role === 'position' && r.slot !== 'position')?.slot;
    this.names = new Map(); // Text of the formula that finds a list, or name of a variable -> name of its role
    for (const r of this.roles) for (const f of r.formulas ?? [r.slot]) this.names.set(JSON.stringify(f), r.name);
    // Variables that only one step uses, for itself, are no part of what the VM holds.
    this.lasts = (name) => explained.state.has(name) || this.roles.some((r) => r.slot === name);
    const { length: steps } = this.states;
    this.meta = {
      steps,
      with_formulas: lifted.steps.length,
      runs: lifted.runs.length,
      changes: this.states.writes,
      bytes: this.states.bytes,
      roles: this.roles.map(({ role, name, slot, sure, why, uses }) => ({ role, name, slot, sure, why, uses })),
    };
  }

  // ---- Names
  // The object number of a list in the run of a step.
  #holder(role, run) {
    const v = role.objects.get(run);
    return v instanceof Ref ? v.id : null;
  }
  // { slot, name, role } of a place.
  describe(id) {
    const { key, name, run } = this.states.places[id];
    const cell = /^(\d+)\.(.*)$/s.exec(key);
    if (!cell) {
      const role = this.roles.find((r) => r.slot === name);
      return { slot: name, name: role?.name ?? name, role: role?.role ?? 'unknown' };
    }
    const holder = Number(cell[1]);
    const role = this.#roleOf(holder, run);
    return {
      slot: `#${key}`,
      name: `${role?.name ?? `#${holder}`}${/^\d+$/.test(cell[2]) ? `[${cell[2]}]` : `.${cell[2]}`}`,
      role: role?.role ?? 'object',
    };
  }
  #roleOf(holder, run) {
    this.byObject ??= new Map(this.roles.flatMap((r) => [...(r.objects ?? [])].map(([, v]) => [v.id, r])));
    return this.byObject.get(holder) ?? this.roles.find((r) => r.objects && this.#holder(r, run) === holder);
  }
  // The places a slot stands for at a step.
  placesOf(slot, n) {
    const run = this.lifted.runs[this.states.step(n).run];
    if (/^#\d+$/.test(slot)) return this.states.cellsOf(Number(slot.slice(1)));
    const named = this.roles.find((r) => r.name === slot || r.slot === slot);
    const [, list, cell] = /^([\w$]+)\[(.*)\]$/s.exec(slot) ?? [];
    const inList = list && this.roles.find((r) => r.name === list && r.objects);
    if (inList) return this.#idOf(`${this.#holder(inList, run.index)}.${cell}`);
    if (named?.objects) return this.states.cellsOf(this.#holder(named, run.index));
    if (slot.startsWith('#')) return this.#idOf(slot.slice(1));
    // The position can be an entry of a list, such as `o11[0]`.
    const place = named?.slot ?? slot;
    if (named?.role === 'position' && run.position) return this.#idOf(run.position.cell);
    const [, object, property] = /^([\w#]+)\[(.*)\]$/s.exec(place) ?? [];
    const holder = object && run.things.get(object);
    return this.#idOf(holder ? `${holder.id}.${property}` : this.moments.keyOf(place, run));
  }
  #idOf(key) {
    const id = this.states.id(key);
    return id === undefined ? [] : [id];
  }

  // ---- One step
  // Its address, what it did, and what every value held when it began. `open`: numbers of objects to show as well.
  step(n, { open = [], after = 0, cells = CELLS } = {}) {
    const about = this.states.step(n);
    const { run } = about;
    const values = [];
    for (const r of this.roles) {
      const { role, name, slot, sure } = r;
      if (role === 'position') values.push({ role, name, slot, sure, value: String(about.pc) });
      else if (!r.objects) {
        const [id] = this.placesOf(slot, n);
        const held = id === undefined ? null : this.states.value(id, n);
        if (held) values.push({ role, name, slot, sure, value: show(held.v), ...this.#since(id, n) });
      } else if (r.objects.has(run)) {
        // Of the program, only what comes next.
        const from = role === 'program' ? about.pc : 0;
        const of = { after, from, cells: role === 'handlers' ? 0 : cells };
        values.push({ role, name, slot, sure, ...this.#list(r.objects.get(run), n, of) });
      }
    }
    const opened = open.map((number) => ({ slot: `#${number}`, ...this.#list({ id: number }, n, { after, cells }) }));
    return { ...this.#row(about), values, opened, does: this.does(n), wrote: this.wrote(n) };
  }
  #row({ n, pc, kind, run, at }) {
    return { n, address: pc, opcode: kind, run: run + 1, v8_step: at };
  }
  #since(id, n) {
    const by = this.states.writer(id, n);
    return by ? { step: by.step, ...(by.how === 'outside' && { outside: true }) } : {};
  }
  // The cells of an object that were known at a step.
  #list(v, n, { after, cells, from = 0 }) {
    if (typeof v === 'string') return { text: show(v.slice(from)), size: v.length };
    const known = [];
    const length = this.#idOf(`${v.id}.length`).map((id) => this.states.value(id, n)?.v)[0];
    for (const id of this.states.cellsOf(v.id)) {
      const key = this.states.places[id].key.slice(`${v.id}.`.length);
      const isPast = typeof length === 'number' && /^\d+$/.test(key) && Number(key) >= length;
      if (key !== 'length' && !isPast && !(Number(key) < from)) known.push({ key, id });
    }
    known.sort((a, b) => Number(a.key) - Number(b.key) || (a.key < b.key ? -1 : 1));
    // Methods such as push are found in the list too, but nobody put them there.
    const isMethod = ({ id, value }) => isCode(value.v) && value.v.what === 'native' && !this.states.timesWritten(id);
    const held = known
      .map(({ key, id }) => ({ key, id, value: this.states.value(id, n) }))
      .filter((c) => c.value && !isMethod(c));
    const shown = held.slice(after, after + cells);
    return {
      object: v.id,
      ...(typeof length === 'number' && { length }),
      known: held.length,
      cells: shown.map(({ key, id, value }) => ({ key, value: show(value.v), ...this.#since(id, n) })),
    };
  }
  // A formula of a step as text. Operands stand in it as the values they had.
  #sayer(at) {
    const naming = this.#naming();
    const { operands } = this.moments.explained;
    const known = (f) => {
      const v = evaluate(f, at);
      return v === UNKNOWN || v instanceof Ref ? f : num(v);
    };
    return (f) => text(operands.replace(f, known), naming);
  }
  // What a step did: a line for each thing it wrote.
  does(n) {
    return (this.moments.parts(n) ?? []).flatMap(({ at, way, effects, calls, next, ends }) => {
      const say = this.#sayer(at);
      const place = (e) => (e.target ? say(['cell', ...e.target]) : text(['var', e.place], this.#naming()));
      return [
        ...calls.map((c, k) => `result${k} = ${say(c.f)}`),
        ...effects.filter((e) => e.target || this.lasts(e.place)).map((e) => `${place(e)} = ${say(e.f)}`),
        ...(next ? [`position = ${say(next)}`] : []),
        ...(ends?.returns ? [`return ${say(ends.returns)}`] : []),
        ...(way ? [] : ['not explained']),
      ];
    });
  }
  #naming() {
    const nameOf = (f) => this.names.get(JSON.stringify(f));
    return {
      variable: (name) => nameOf(name) ?? name.replace(/^s\d+\.(?=[A-Za-z_$])/, ''),
      object: (name) => nameOf(['object', name]) ?? name,
      cell: ([, holder, key]) => {
        const list = nameOf(holder);
        if (!list) return null;
        const isField = key[0] === 'num' && /^[A-Za-z_$][\w$]*$/.test(key[1]);
        return isField ? `${list}.${key[1]}` : `${list}[${text(key, this.#naming())}]`;
      },
    };
  }
  wrote(n) {
    return this.#ownWrites(n).map(({ id, v }) => ({ ...this.describe(id), value: show(v) }));
  }
  #ownWrites(n) {
    return this.states.ownWrites(n).filter(({ id }) => this.#isShown(id));
  }
  // The position is shown as the address of the step.
  #isShown(id) {
    const { key, name } = this.states.places[id];
    return /^(\d+|global)\./.test(key) || (this.lasts(name) && name !== this.position);
  }

  // ---- Two steps
  // `against`: 'last' for the step before, 'here' for the last time the same run was at this address, or a step.
  against(n, against = 'last') {
    if (against === 'last') return n - 1;
    if (against === 'here') return this.states.lastHere(n);
    this.states.step(against);
    return against;
  }
  // What differs when step `n` begins from when another one began.
  changes(n, against = 'last') {
    const other = this.against(n, against);
    const row = this.#row(this.states.step(n));
    if (other < 0) return { step: row, from: null, changes: [] };
    const [from, to] = other < n ? [other, n] : [n, other];
    const at = this.#row(this.states.step(other));
    const [mine, theirs] = [row, at].map((r) => this.lifted.runs[r.run - 1]);
    const out = [];
    if (at.address !== row.address)
      out.push({
        slot: this.position ?? 'position',
        name: 'position',
        role: 'position',
        before: String(at.address),
        after: String(row.address),
      });
    for (const id of this.states.written(from, to)) {
      if (!this.#isShown(id)) continue;
      const { key, name, run } = this.states.places[id];
      const isPrivate = key.startsWith(`${run}:`);
      if (isPrivate && run !== mine.index) continue;
      // A variable of its own in each run is held against the one with its name in the other run.
      const same = isPrivate && mine !== theirs ? this.states.id(this.moments.keyOf(name, theirs)) : id;
      const [a, b] = [same === undefined ? null : this.states.value(same, other), this.states.value(id, n)];
      if (a && b && Object.is(a.v, b.v)) continue;
      const { step } = this.states.writer(id, to) ?? {};
      const [before, after] = [a, b].map((x) => (x ? show(x.v) : UNSEEN));
      out.push({ ...this.describe(id), before, after, step });
    }
    const order = (c) => this.roles.findIndex((r) => r.role === c.role);
    out.sort((a, b) => order(a) - order(b) || (a.slot < b.slot ? -1 : 1));
    return { step: row, from: at, changes: out };
  }
  // Rows for a time line: how deep the runs are nested, and how many places each step wrote.
  near(from, to) {
    const out = [];
    for (let n = Math.max(0, from); n < Math.min(to, this.states.length); n++) {
      const about = this.states.step(n);
      out.push({ ...this.#row(about), depth: this.#depth(about.run), wrote: this.#ownWrites(n).length });
    }
    return out;
  }
  #depth(run) {
    let depth = 0;
    for (let { parent } = this.lifted.runs[run]; parent; { parent } = this.lifted.runs[parent.run]) depth++;
    return depth;
  }

  // The function that put a value into a cell before a step, if no instruction of the VM did, as WhoPut.of() gives it.
  // `code` is undefined if that is not known. The first question reads
  // the whole trace once more.
  putBy(slot, n) {
    const ids = this.placesOf(slot, n);
    const by = ids.length === 1 ? this.states.writer(ids[0], n) : null;
    const { key, first, seen } = this.states.places[ids[0]] ?? {};
    if (by?.by) return { code: by.by.code, isCertain: false, why: by.by.name };
    if (!this.records || ids.length !== 1 || (by && by.how !== 'outside') || (!by && first < 0)) return undefined;
    this.whoPut ??= new WhoPut(this.records, this.states);
    const found = this.whoPut.of(key, by ? by.step : seen, by ? by.v : this.states.beginning(ids[0]));
    return found ?? { code: undefined, isCertain: false };
  }
  // Something changed the place, or nobody looked at it before. A later value is never told as the one of now.
  #unseen(id, n) {
    const next = this.states.following(id, n);
    if (!next) return UNSEEN;
    return `(not seen here, next ${next.how === 'outside' ? 'read' : 'written'} at step ${next.step}: ${show(next.v, 200)})`;
  }
  // One value at one step: what it was, who wrote it, when it changes next, and all it was.
  value(slot, n, { after = 0, limit = 100 } = {}) {
    const ids = this.placesOf(slot, n);
    if (!ids.length) throw new Error(`Nothing was seen at ${slot}`);
    if (ids.length > 1 || /^#\d+$/.test(slot)) throw new Error(`${slot} is a list: say which cell, such as ${slot}.0`);
    const [id] = ids;
    const held = this.states.value(id, n);
    const all = [...this.states.history(id)];
    return {
      ...this.describe(id),
      step: this.#row(this.states.step(n)),
      value: held ? show(held.v, 2000) : this.#unseen(id, n),
      written_by: this.states.writer(id, n)?.step ?? null,
      next_change: this.states.nextWrite(id, n),
      times: all.length,
      history: all.slice(after, after + limit).map((w) => ({
        step: w.step,
        value: show(w.v),
        ...(w.how === 'outside' && { outside: true }),
        ...(w.by && { by: w.by.name }),
      })),
    };
  }

  // ---- Where a value came from, and what became of it
  get follower() {
    this.followed ??= new Follower(this.lifted, this.moments);
    return this.followed;
  }
  #nameOf(key) {
    const id = key === null ? undefined : this.states.id(key);
    return id === undefined ? null : this.describe(id).name;
  }
  #keyOf(slot, n) {
    const ids = this.placesOf(slot, n);
    if (ids.length !== 1 || /^#\d+$/.test(slot)) throw new Error(`${slot} is not one value that was seen at step ${n}`);
    return this.states.places[ids[0]].key;
  }
  // Back over the instructions that made a value. `slot` can also be `argument2`: what the call of this step was
  // given. { ends: [{ kind, name, value, step }], made: [{ step, address, name, formula, value, how, from }], isCut }.
  // `from` has the positions in `made` that went into it or picked something for it; the first one is the value itself.
  // `of`: { made, ends }, the positions of those that went into it.
  origin(slot, n) {
    const { follower } = this;
    const [, argument] = /^argument(\d+)$/.exec(slot) ?? [];
    let found;
    if (argument) {
      const parts = this.moments.parts(n) ?? [];
      const part = parts.findIndex((p) => p.calls.length);
      const f = part < 0 ? undefined : follower.argumentsOf(parts[part].calls[0])[Number(argument) - 1];
      if (!f) throw new Error(`Step ${n} called nothing with ${argument} arguments`);
      found = follower.backFrom(f, n, part);
    } else found = follower.back(this.#keyOf(slot, n), n);
    const { nodes, ends, isCut } = found;
    const placeOf = new Map(ends.map((end, k) => [end, k]));
    return {
      ends: ends.map(({ kind, how, name, key, v, step }) => ({
        kind,
        how,
        name: name ?? this.#nameOf(key ?? null),
        value: show(v),
        step,
      })),
      made: nodes.map((node) => ({
        step: node.step,
        address: this.states.step(node.step).pc,
        name: this.#nameOf(node.key) ?? node.call ?? '',
        formula: this.#sayer(node.at)(node.f),
        value: show(node.v),
        how: node.how,
        from: [...new Set(node.from.filter((x) => 'node' in x).map((x) => x.node))],
        of: intoIt(node.from, placeOf),
      })),
      isCut,
    };
  }
  // Forward to everything a value went into: [{ step, address, kind, how, name, formula, value }]. `kind`: made, call,
  // branch or returned. `how`: 'value' if it was calculated with, 'choice' if it only picked something.
  uses(slot, n) {
    const { uses, isCut } = this.follower.forward(this.#keyOf(slot, n), n);
    const shown = uses.filter((u) => u.kind !== 'made' || this.#isShown(this.states.id(u.key)));
    const nameOf = (u) => {
      if (u.kind === 'made') return this.#nameOf(u.key);
      const given = u.argument === undefined ? 'inside a list' : u.argument < 0 ? 'this' : `argument ${u.argument + 1}`;
      if (u.kind === 'call') return `${u.name}(${given})`;
      return '';
    };
    const uses_ = shown.map((u) => ({
      step: u.step,
      address: this.states.step(u.step).pc,
      kind: u.kind,
      how: u.how,
      name: nameOf(u),
      formula: this.#sayer(u.at)(u.f),
      value: show(u.kind === 'branch' ? u.answer : u.v),
      ...(u.kind === 'call' && { isOutside: u.isOutside }),
    }));
    return { uses: uses_, isCut };
  }
}
// The positions of what went into a value itself, each once.
function intoIt(links, placeOf) {
  const those = links.filter((x) => x.how === 'value');
  return {
    made: [...new Set(those.flatMap((x) => ('node' in x ? [x.node] : [])))],
    ends: [...new Set(those.flatMap((x) => (placeOf.has(x.end) ? [placeOf.get(x.end)] : [])))],
  };
}
