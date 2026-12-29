// The verb that runs a recorded session again with V8's hook on and tells what a script did inside (src/trace-run.js).
import { callEvents, callGraph, endsEarly, programsOf, wasmEvents } from './call-trace.js';
import { traceRun } from './trace-run.js';
import { fromPage } from './untrusted.js';

const LEVELS = ['calls', 'calls+natives', 'program', 'wasm'];
const MOST = 200;
const MODULE = 'wasm';

// Addresses of the scripts of a replay, by thread and number, to name what the hook only knows by number.
function scriptsOf(records) {
  const names = new Map();
  for (const { kind, process, stream, fields: f } of records)
    if (kind === 'ScriptCompiled' || kind === 'ScriptSeen')
      names.set(`${process}:${stream}:${f.script}`, f.url || f.name || '');
  return names;
}
function realmsOf(records) {
  const realms = new Map();
  for (const { kind, process, stream, realm, fields: f } of records)
    if (kind === 'RealmBegin') realms.set(`${process}:${stream}:${realm}`, f.url ?? '');
  return realms;
}

function calls({ records }, limit) {
  const names = scriptsOf(records);
  const realms = realmsOf(records);
  const events = [...callEvents(records)];
  const { functions, edges } = callGraph(events);
  const about = (fn) =>
    fromPage('script', {
      name: fn.name,
      url: names.get(`${fn.thread}:${fn.script}`),
      from: fn.start,
      to: fn.end,
      page: realms.get(`${fn.thread}:${fn.realm}`),
    });
  const natives = new Map();
  for (const e of events) if (e.do === 'native') natives.set(e.name, (natives.get(e.name) ?? 0) + 1);
  const most = (list, by) => list.sort((a, b) => by(b) - by(a)).slice(0, limit);
  return {
    total: functions.reduce((sum, f) => sum + f.calls, 0),
    functions: most(functions, (f) => f.calls).map(({ fn, calls: count, returns, fails, open }) => ({
      function: about(fn),
      calls: count,
      returned: returns,
      threw: fails,
      still_open: open,
    })),
    callers: most(edges, (e) => e.calls).map(({ from, to, at, calls: count }) => ({
      ...(from && { caller: about(from) }),
      function: about(to),
      ...(at !== null && { position: at }),
      calls: count,
    })),
    ...(natives.size && {
      built_in: most([...natives], ([, n]) => n).map(([name, n]) => ({ name, calls: n })),
    }),
  };
}

function wasm({ records }, limit) {
  const counts = new Map();
  const memory = { read: 0, write: 0 };
  for (const e of wasmEvents(records)) {
    if (e.do === 'call') counts.set(e.fn.index, (counts.get(e.fn.index) ?? 0) + 1);
    if (Object.hasOwn(memory, e.do)) memory[e.do]++;
  }
  const functions = [...counts].sort((a, b) => b[1] - a[1]);
  return {
    total: functions.reduce((sum, [, n]) => sum + n, 0),
    functions: functions.slice(0, limit).map(([number, n]) => ({ number, calls: n })),
    memory_reads: memory.read,
    memory_writes: memory.write,
  };
}

const program = ({ records }, limit) => ({
  copies: programsOf(records)
    .slice(0, limit)
    .map((p) => ({
      copy: p.copy,
      ...(p.fresh !== null && { changed_at: p.fresh }),
      elements: p.length,
      data: fromPage('value', { data: p.elements.join() }),
    })),
});

export function traceVerbs(store, { str, int, alone, sessionOf }) {
  return {
    trace: {
      about:
        'Run a recorded session again offline with the interpreter of V8 watched, for one script, and count exactly which functions called which and how often. calls+natives adds built-in functions such as Math.imul, program copies the program of a VM each time its code changed, wasm counts calls and memory accesses inside a module. The page cannot notice it, because no page is live. Take from and to out of a first answer to watch a single function.',
      args: ['id', 'script', 'level'],
      need: ['id', 'script'],
      props: {
        id: int('Instance id of a capture made with C1'),
        script: int('Script number, from show or scripts'),
        level: { type: 'string', enum: LEVELS, description: 'What to write down, default calls' },
        from: int('Only functions that begin here or later in the script; for wasm the first function', 0),
        to: int('Only functions that begin before this position', 0),
        fetch: str('For program: function start and bytecode offset where the VM reads its program, such as 120.34'),
        limit: int(`Maximum rows of each list, default 25`, 1, MOST),
      },
      run: ({ id, script, level = 'calls', from = 0, to, fetch, limit = 25 }) =>
        alone(async () => {
          const { id: instance } = sessionOf(id);
          const [row] = store.all('SELECT hash, kind FROM scripts WHERE id=? AND instance=?', script, instance);
          if (!row) throw new Error(`Session ${id} has no script ${script}`);
          if ((level === 'program') !== (fetch !== undefined)) throw new Error('fetch goes with level program');
          const bytes = store.get(row.hash);
          const source = row.kind === MODULE ? bytes : bytes.toString();
          const [start, offset] = (fetch ?? '').split('.').map(Number);
          const want = {
            level,
            parts: [{ source, ...(to !== undefined && { start: from, end: to }) }],
            ...(fetch && { fetch: { start, offset } }),
          };
          const { recording, traced, replay } = await traceRun(store, instance, want);
          if (!traced.length) throw new Error('The replay did not reach this script');
          const read = { program, wasm }[level] ?? calls;
          return {
            level,
            ...read(recording, limit),
            ...(endsEarly(recording.records) && {
              cut: 'the trace became too long and ends early; these are lower bounds',
            }),
            ...(replay &&
              !replay.same && { note: 'the replay left the recorded way, so this may not be what ran then' }),
          };
        }),
    },
  };
}
