// The verb that runs a recorded session again with V8's hook on and tells what a script did inside (src/trace-run.js).
import { callEvents, callGraph, endsEarly, leavesOutBound, programsOf, wasmEvents } from './call-trace.js';
import { leftNote } from './replay.js';
import { doubts, follow, threadsOf } from './taint.js';
import { madeNotes, traceRun } from './trace-run.js';
import { fromPage } from './untrusted.js';

const LEVELS = ['calls', 'calls+natives', 'program', 'wasm'];
const MOST = 200;
const MODULE = 'wasm';
const BOUND =
  'this engine does not count calls of a built-in function that is bound, as in Math.imul.bind(null), or behind a Proxy';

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

// Why there is nothing to tell about a script.
const missed = (replay) =>
  `The replay did not run this script${replay?.exact === false ? ': the recording is from an older browser and does not hold every answer, so the page went another way. Record it again' : ''}`;

// What a script handed out, with the readings in each part of it.
function taint({ records }, { to = '', limit }) {
  const runs = threadsOf(records).map((thread) => ({ thread, ...follow(records, thread) }));
  const all = runs.flatMap(({ thread, handed }) => handed.map((h) => ({ thread, ...h })));
  const wanted = all.filter((h) => h.to.toLowerCase().includes(to.toLowerCase()));
  const missing = doubts(records, runs);
  return {
    total: wanted.length,
    handed_over: runs.reduce((sum, { calls }) => sum + calls, 0), // Also what holds no reading
    ...(missing.length && { missing }),
    handed: wanted.slice(0, limit).map((h) => ({
      went_to: h.to,
      argument: h.argument + 1,
      ...(h.path.length && { field: h.path.join('.') }),
      parts: h.pieces.map(({ text, from }) => ({
        data: fromPage('value', { data: text }),
        made_of: [...from].filter(([, how]) => how === 'value').map(([name]) => name),
        chosen_by: [...from].filter(([, how]) => how === 'choice').map(([name]) => name),
        maybe_made_of: [...from].filter(([, how]) => how === 'maybe').map(([name]) => name),
      })),
    })),
  };
}

// Which scripts are watched: the chosen one with all that it made, or some of its functions, or everything.
function partsFor(source, script, { start = 0, end, everything }) {
  if (everything) return {};
  if (end !== undefined) return { parts: [{ source, start, end }] };
  return { parts: [{ source }], follow: script };
}
const about = (replay, made) => {
  const left = leftNote(replay);
  const notes = [...(left ? [left] : []), ...(made ? madeNotes(made) : [])];
  return notes.length ? { notes } : {};
};

export function traceVerbs(store, { str, int, flag, alone, sessionOf }) {
  const sourceOf = (id, script) => {
    const { id: instance } = sessionOf(id);
    const [row] = store.all('SELECT hash, kind FROM scripts WHERE id=? AND instance=?', script, instance);
    if (!row) throw new Error(`Session ${id} has no script ${script}`);
    const bytes = store.get(row.hash);
    return { instance, source: row.kind === MODULE ? bytes : bytes.toString() };
  };
  return {
    taint: {
      about:
        'Which readings are in what a script hands to the browser, part by part: runs a recorded session again offline with every bytecode of one script, and of what it made with eval and the like, watched and follows each value through calculations, joined texts, JSON and base64. made_of went into the part, chosen_by only picked it from a table. maybe_made_of is in the same list or object, and the trace does not tell whether it is in this part. A decision such as "if webdriver" is not followed; what_if shows those. Slow for large scripts: choose functions with start and end.',
      args: ['id', 'script', 'to'],
      need: ['id', 'script'],
      props: {
        id: int('Instance id of a capture made with C1'),
        script: int('Script number, from show or scripts'),
        to: str('Only what went to functions or properties with this in their name, such as fetch or cookie'),
        start: int('Only functions that begin here or later in the script', 0),
        end: int('Only functions that begin before this position', 0),
        everything: flag(
          'Watch every script of the page and not only this one with what it made. For code that is made with another text each time. Slow, and a long trace is cut',
        ),
        limit: int('Maximum rows, default 25', 1, MOST),
      },
      run: ({ id, script, to, start = 0, end, everything, limit = 25 }) =>
        alone(async () => {
          const { instance, source } = sourceOf(id, script);
          const want = { level: 'steps', ...partsFor(source, script, { start, end, everything }) };
          const { recording, traced, replay, made } = await traceRun(store, instance, want);
          if (!traced.length) throw new Error(missed(replay));
          return {
            ...taint(recording, { to, limit }),
            ...(endsEarly(recording.records) && {
              cut: 'the trace became too long and ends early; the rest is missing',
            }),
            ...about(replay, made),
          };
        }),
    },
    trace: {
      about:
        'Run a recorded session again offline with the interpreter of V8 watched, for one script and what it made with eval and the like, and count exactly which functions called which and how often. calls+natives adds built-in functions such as Math.imul, program copies the program of a VM each time its code changed, wasm counts calls and memory accesses inside a module. The page cannot notice it, because no page is live. Take from and to out of a first answer to watch a single function.',
      args: ['id', 'script', 'level'],
      need: ['id', 'script'],
      props: {
        id: int('Instance id of a capture made with C1'),
        script: int('Script number, from show or scripts'),
        level: { type: 'string', enum: LEVELS, description: 'What to write down, default calls' },
        from: int('Only functions that begin here or later in the script; for wasm the first function', 0),
        to: int('Only functions that begin before this position', 0),
        fetch: str('For program: function start and bytecode offset where the VM reads its program, such as 120.34'),
        everything: flag(
          'Watch every script of the page and not only this one with what it made. For code that is made with another text each time. Slow, and a long trace is cut',
        ),
        limit: int(`Maximum rows of each list, default 25`, 1, MOST),
      },
      run: ({ id, script, level = 'calls', from = 0, to, fetch, everything, limit = 25 }) =>
        alone(async () => {
          const { instance, source } = sourceOf(id, script);
          if ((level === 'program') !== (fetch !== undefined)) throw new Error('fetch goes with level program');
          const [start, offset] = (fetch ?? '').split('.').map(Number);
          const want = {
            level,
            ...partsFor(source, script, { start: from, end: to, everything }),
            ...(fetch && { fetch: { start, offset } }),
          };
          const { recording, traced, replay, made } = await traceRun(store, instance, want);
          if (!traced.length) throw new Error(missed(replay));
          const read = { program, wasm }[level] ?? calls;
          return {
            level,
            ...read(recording, limit),
            ...(endsEarly(recording.records) && {
              cut: 'the trace became too long and ends early; these are lower bounds',
            }),
            ...(level === 'calls+natives' && leavesOutBound(recording.records) && { not_counted: BOUND }),
            ...about(replay, made),
          };
        }),
    },
  };
}
