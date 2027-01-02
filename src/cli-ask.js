// Commands that only ask a tool: what stands on the command line becomes the arguments of one verb, whose answer is
// printed. What a command does by itself is in cli-do.js. One entry each, so that two people can add one.
import fs from 'node:fs';

const numbered = (n) => (n === undefined ? undefined : Number(n));
const all = (o, names) => Object.fromEntries(names.map((name) => [name, numbered(o[name])]));

// A number is a saved session or one of its events. Anything else names a recording, and then the event comes after it.
const isSaved = (name) => /^\d+$/.test(name ?? '');
const session = ([name]) => (isSaved(name) ? { id: Number(name) } : { recording: name });
const single = ([name, event]) => {
  if (isSaved(name)) return { event: Number(name) };
  return { recording: name, event: numbered(event) };
};
const after = ([name, second, third]) => (isSaved(name) ? second : third);
const scriptOf = ([id, script]) => ({ id: Number(id), script: Number(script) });

// 1200ms is a time, 1200 an event.
const moment = (name, x) => (/^\d+ms$/.test(x) ? { [`${name}_ms`]: parseInt(x) } : { [name]: Number(x) });
const asking = ([recording, question, first, second]) => ({
  ...{ recording, question },
  ...(question === 'between' ? { ...moment('from', first), ...moment('to', second) } : { text: first }),
});

const field = ([recording, event, name], o) => ({
  ...{ recording, event: numbered(event), field: name },
  ...all(o, ['script', 'limit']),
});
const formula = (o) => ({ kinds: o.kinds, solver: o.solver, ...all(o, ['seconds']) });

// Command -> its arguments, from the words behind it and its options. The verb has the same name, except in RENAMED.
const ASK = {
  ask: (rest, o) => ({ ...asking(rest), exact: o.exact, ...all(o, ['page', 'limit']) }),
  blame: ([url], o) => ({ url: new URL(url).href, ...all(o, ['runs', 'seconds', 'timeout']), headless: o.headless }),
  'blind-spots': ([recording], o) => ({ recording, ...all(o, ['page']) }),
  console: ([recording, level], o) => ({ recording, level, ...all(o, ['text', 'script', 'page', 'after']) }),
  body: (rest) => ({ ...single(rest), part: after(rest) }),
  browser: (_, o) => all(o, ['limit']),
  bundle: ([recording], o) => ({ recording, ...all(o, ['script']) }),
  'check-program': ([recording, script]) => ({ recording, script: numbered(script) }),
  calls: ([id, api], o) => ({ id: Number(id), api, ...all(o, ['limit']) }),
  code: ([id, script, fn], o) => ({
    ...{ id: Number(id), script: numbered(script), function: numbered(fn), show: o.show },
    ...all(o, ['limit']),
  }),
  compare: ([a, b], o) => ({ a, b, ...all(o, ['limit']) }),
  events: (rest) => ({ ...session(rest), kind: rest[1], text: rest[2] }),
  find: ([recording, text], o) => ({ recording, text, kind: o.kind, exact: o.exact, ...all(o, ['page', 'limit']) }),
  follow: ([recording, event], o) => ({
    ...{ recording, event: numbered(event), against: o.against },
    ...all(o, ['page', 'limit']),
  }),
  identity: ([recording], o) => ({ recording, ...all(o, ['page', 'limit']) }),
  ghidra: ([program, request], o) => ({ program, request: numbered(request), ...all(o, ['after', 'limit']) }),
  news: ([recording], o) => ({ recording, ...all(o, ['since', 'page', 'limit']) }),
  overview: session,
  page: ([id, page]) => ({ id: Number(id), page: numbered(page) }),
  payload: field,
  rebuild: field,
  prove: ([first, second], o) => ({ first, second, ...formula(o) }),
  request: single,
  scripts: (rest) => ({ ...session(rest), kind: rest[1] }),
  search: ([text], o) => ({ text, exact: o.exact, ...all(o, ['limit']) }),
  sensors: session,
  simplify: ([text], o) => ({ formula: text, ...formula(o) }),
  source: (rest) => ({ ...single(rest), caller: numbered(after(rest)) }),
  taint: (rest, o) => ({
    ...{ ...scriptOf(rest), to: rest[2], start: numbered(o.from), end: numbered(o.to), everything: o.all },
    ...all(o, ['limit']),
  }),
  test: ([id, api, value, expect, where], o) => ({
    ...{ id: Number(id), api, value, expect, where, text: o.text },
    ...all(o, ['note', 'replays']),
  }),
  trace: (rest, o) => ({
    ...{ ...scriptOf(rest), level: rest[2], fetch: o.fetch, everything: o.all },
    ...all(o, ['from', 'to', 'limit']),
  }),
  'check-readable': ([script, file], o) => ({
    ...{ script, code: file && fs.readFileSync(file, 'utf8'), calls: o.call, only_script: o['only-script'] },
    ...all(o, ['seconds']),
  }),
  try: ([script, file]) => ({ script, code: file && fs.readFileSync(file, 'utf8') }),
  value: (rest) => ({ ...single(rest), argument: numbered(after(rest)) }),
  watch: ([url], o) => ({ url, seconds: Number(o.seconds ?? 15), headless: o.headless }),
  'what-if': ([id, api, value, call], o) => ({
    id: Number(id),
    api,
    value,
    call: numbered(call),
    ...all(o, ['replays']),
  }),
  why: (rest) => {
    // `why 3 12` would be answered for event 3.
    if (isSaved(rest[0]) && rest[1]) throw new Error(`Events of saved visits have one number: why ${rest[1]}`);
    return single(rest);
  },
};
const RENAMED = {
  'blind-spots': 'blind_spots',
  'check-program': 'check_program',
  'check-readable': 'check_readable',
  try: 'try_script',
  'what-if': 'what_if',
};

// Their answer has code in it, which `--out FILE` writes into a file instead.
const MOST = 100_000; // Lines
const MOST_OF_VM = 5000; // In one answer; writeOut() of cli-run.js asks for the next ones
const CODE = {
  compare_code: ([first, second], o) => ({ first, second, show: o.show ?? (o.out && 'code'), ...all(o, ['after']) }),
  deobfuscate: ([script], o) => {
    if (o.map && !o.out) throw new Error('--map needs --out, the file it is the map of');
    const asked = { map: o.map && true, place: o.place, places: o.places, only_script: o['only-script'] };
    return { script, ...asked, ...all(o, ['after']) };
  },
  extract: ([recording, event, field], o) => ({
    ...{ recording, event: numbered(event), field, show: o.show ?? (o.out ? 'file' : undefined), step: o.step },
    ...all(o, ['script', 'message']),
  }),
  vm: ([recording, show], o) => ({
    ...{ recording, show: show ?? (o.out && 'code'), against: o.against, fetch: o.fetch, slot: o.slot, as: o.as },
    ...{ more_ways: o['more-ways'] },
    ...all(o, ['step', 'run', 'opcode', 'dispatcher', 'layer', 'thread', 'after']),
  }),
  wasm: ([module, show, fn], o) => ({
    ...{
      module,
      show: show ?? (o.out && 'code'),
      function: fn,
      against: o.against,
      arguments: o.arg,
      memory: o.memory,
    },
    ...{ first: o.first, answers: o.answer, start: o.start },
    ...all(o, ['after', 'steps', 'pages', 'seconds']),
  }),
};

export const ASKING = [...Object.keys(ASK), ...Object.keys(CODE)];

/** { name, input, isCode } for a command that only asks, or undefined. */
export function askedBy(command, rest, o) {
  if (Object.hasOwn(ASK, command)) return { name: RENAMED[command] ?? command, input: ASK[command](rest, o) };
  if (!Object.hasOwn(CODE, command)) return undefined;
  const input = CODE[command](rest, o);
  // What `check` and `run` of a module may list has a limit of its own.
  const isShort = command === 'wasm' && /^(check|run)$/.test(input.show);
  let limit = numbered(o.limit);
  if (o.out && command === 'vm') limit ??= MOST_OF_VM;
  else if (o.out && !isShort) limit = MOST;
  return { name: command, input: { ...input, limit }, isCode: true };
}
