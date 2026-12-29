// Reads what the V8 hook wrote about calls (engine/v8/calls.h): every call and return of the chosen functions, exactly.
import { ANSWER, Unpacker } from './answers.js';

const HOW = ['returns', 'suspends'];
const signed = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

function textOf(at) {
  const length = at.varint();
  const units = Array.from({ length: at.varint() }, () => at.varint());
  const text = String.fromCharCode(...units);
  return { text, length };
}

function double(at) {
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setUint32(0, at.varint());
  bytes.setUint32(4, at.varint());
  return bytes.getFloat64(0);
}

// A plain value stands for itself. Everything else is { what, ... }, and a text that was cut says how long it is.
function valueOf(at) {
  const kind = at.varint();
  if (kind < 4) return [undefined, null, false, true][kind];
  if (kind === 4) return signed(at.varint());
  if (kind === 5) return double(at);
  if (kind === 6) {
    const { text, length } = textOf(at);
    return length > text.length ? { what: 'text', text, length } : text;
  }
  if (kind === 7) {
    const script = at.varint();
    return script
      ? { what: 'function', script: script - 1, start: at.varint() }
      : { what: 'built-in', name: textOf(at).text };
  }
  if (kind === 8) return { what: 'array', length: at.varint() };
  return { what: kind === 9 ? 'object' : 'other' };
}
const values = (at) => Array.from({ length: at.varint() }, () => valueOf(at));
const place = (n) => (n ? n - 1 : null);

// Whether a trace reached the length it may have. What came later is missing, so its numbers are lower bounds.
export const endsEarly = (records) =>
  records.some((r) => ['Calls', 'Steps', 'WasmSteps'].includes(r.kind) && r.fields.flags === 1);

// Whether calls of built-in functions that are bound or behind a Proxy are missing (finding 164). The first engine that
// counts them is also the first that writes which V8 it is.
export const leavesOutBound = (records) => !records.some((r) => r.kind === 'Build');

// Everything that happened, thread by thread and in its order. `thread` is "process:stream", `after` the number of
// the record in that thread that came right before, so a call can be put between the calls of browser APIs.
//   { do: 'call', fn, at, direct, resumed, constructs, given, self, args }   `at`: position of the caller in its script
//   { do: 'returns' | 'suspends', value }      { do: 'fails', count }        so many functions were left by an error
//   { do: 'native', name, at, given, self, args }   { do: 'gives', value }   { do: 'native fails', count }
export function* callEvents(records) {
  const functions = new Map();
  for (const { kind, process, stream, fields: f } of records) {
    if (kind !== 'Calls' || !f.value) continue;
    const thread = `${process}:${stream}`;
    if (!functions.has(thread)) functions.set(thread, new Map());
    const known = functions.get(thread);
    const at = new Unpacker(f.value);
    while (!at.done) {
      const head = at.varint();
      const sort = head % 4;
      const more = Math.floor(head / 4);
      const event = { thread, after: f.before ?? null };
      if (sort === 2) {
        const [script, start, end, realm] = [at.varint(), at.varint(), at.varint(), at.varint()];
        known.set(more, { thread, script, start, end, realm, name: textOf(at).text });
      } else if (sort === 0) {
        const flags = at.varint();
        const from = place(at.varint());
        const given = at.varint();
        const [self, ...args] = values(at);
        const how = { direct: !!(flags & 1), resumed: !!(flags & 2), constructs: !!(flags & 4) };
        yield { ...event, do: 'call', fn: known.get(more), at: from, ...how, given, self, args };
      } else if (more === 2) {
        yield { ...event, do: sort === 1 ? 'fails' : 'native fails', count: at.varint() };
      } else if (sort === 1) {
        yield { ...event, do: HOW[more], value: valueOf(at) };
      } else if (more === 1) {
        yield { ...event, do: 'gives', value: valueOf(at) };
      } else {
        const from = place(at.varint());
        const { text: name } = textOf(at);
        const given = at.varint();
        const [self, ...args] = values(at);
        yield { ...event, do: 'native', name, at: from, given, self, args };
      }
    }
  }
}

// How often each function was called and by whom. All numbers are exact for what was chosen, as long as the trace has
// no gap.
//   functions: [{ fn, calls, returns, suspends, fails, open }]    `open`: still running when the trace ended
//   edges: [{ from, to, at, direct, calls }]                      `from` is null for a call that came from outside
export function callGraph(events) {
  const functions = new Map();
  const edges = new Map();
  const stacks = new Map();
  const about = (fn) => {
    if (!functions.has(fn)) functions.set(fn, { fn, calls: 0, returns: 0, suspends: 0, fails: 0, open: 0 });
    return functions.get(fn);
  };
  for (const e of events) {
    if (!stacks.has(e.thread)) stacks.set(e.thread, []);
    const stack = stacks.get(e.thread);
    if (e.do === 'call') {
      const from = stack.at(-1) ?? null;
      const key = [
        from && [from.script, from.start, from.realm],
        e.fn.script,
        e.fn.start,
        e.fn.realm,
        e.at,
        e.direct,
        e.thread,
      ];
      const name = JSON.stringify(key);
      if (!edges.has(name)) edges.set(name, { from, to: e.fn, at: e.at, direct: e.direct, calls: 0 });
      if (!e.resumed) {
        about(e.fn).calls++;
        edges.get(name).calls++;
      }
      stack.push(e.fn);
    } else if (e.do === 'returns' || e.do === 'suspends') {
      about(stack.pop())[e.do]++;
    } else if (e.do === 'fails') {
      for (let n = 0; n < e.count; n++) about(stack.pop()).fails++;
    }
  }
  for (const stack of stacks.values()) for (const fn of stack) about(fn).open++;
  return { functions: [...functions.values()], edges: [...edges.values()].filter((e) => e.calls) };
}

// The copies the hook made of a VM's program, oldest first. `fresh` is the element that was not what the copy before
// it said; the first copy has none. With `unread` no code
// has read that element: it is what was found between two tasks. NaN stands for what is no number.
export function programsOf(records) {
  return records
    .filter((r) => r.kind === 'Program')
    .map(({ process, stream, sequence, fields: f }) => {
      const at = new Unpacker(f.value);
      const elements = [];
      while (!at.done) {
        if (at.byte() === ANSWER.integer) elements.push(signed(at.varint()));
        else elements.push(at.take(8).readDoubleLE(0));
      }
      return {
        thread: `${process}:${stream}`,
        sequence,
        object: f.object,
        copy: f.count,
        fresh: f.count ? f.offset : null,
        unread: !!f.flags,
        type: f.type,
        length: f.total,
        by: { script: f.script, start: f.function, offset: f.site },
        elements,
      };
    });
}

// What happened inside chosen WebAssembly modules (engine/v8/wasm_trace.h), in order.
//   { do: 'call', fn: { script, index, realm } }   { do: 'returns', type, value }   { do: 'fails', count }
//   { do: 'read' | 'write', position, address, bytes }   `position`: of the instruction in the module
//                                                        `bytes`: what is there afterwards
export function* wasmEvents(records) {
  const functions = new Map();
  for (const { kind, process, stream, fields: f } of records) {
    if (kind !== 'WasmSteps') continue;
    const thread = `${process}:${stream}`;
    if (!functions.has(thread)) functions.set(thread, new Map());
    const known = functions.get(thread);
    const at = new Unpacker(f.value);
    while (!at.done) {
      const head = at.varint();
      const more = Math.floor(head / 8);
      const event = { thread, after: f.before ?? null };
      switch (head % 8) {
        case 0:
          yield { ...event, do: 'call', fn: known.get(more) };
          break;
        case 1:
          yield { ...event, do: 'returns', ...(more === 1 && wasmValue(at)) };
          break;
        case 2:
          yield { ...event, do: 'fails', count: more };
          break;
        case 3:
          known.set(more, { script: at.varint(), index: at.varint(), realm: at.varint() });
          break;
        default: {
          const access = { do: head % 8 === 4 ? 'read' : 'write', position: at.varint(), address: at.varint() };
          yield { ...event, ...access, bytes: at.take(more) };
        }
      }
    }
  }
}
function wasmValue(at) {
  const type = [null, 'i32', 'i64', 'f32', 'f64'][at.varint()];
  if (!type) return {};
  if (type === 'i32') return { type, value: signed(at.varint()) };
  if (type === 'i64') return { type, value: wide(at) };
  return { type, value: double(at) };
}
// All 64 bits. varint() is only exact up to 53.
function wide(at) {
  let bits = 0n;
  for (let shift = 0n; ; shift += 7n) {
    const b = at.byte();
    bits |= BigInt(b & 127) << shift;
    if (b < 128) return bits & 1n ? -(bits >> 1n) - 1n : bits >> 1n;
  }
}
