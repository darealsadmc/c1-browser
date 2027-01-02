// Arguments for every verb of the harness, so that a test can call them all. A verb that is added without a line here
// fails test/every-verb.test.js, which starts nothing: whoever adds one says how it is reached.
//
// `x` is what the test has ready: a saved session `id`, a recording `file`, the numbers of events `cookie`, `stored`,
// `login`, `packed` and `saved` (of the login in the session), `request`, `hashes`, `script`, `note` and `address`.

import { fileURLToPath } from 'node:url';

/** Answered from recordings alone. */
export const FROM_FILES = {
  start: () => [{}],
  recipe: () => [{ name: 'explain-request' }],
  instances: () => [{}],
  recordings: () => [{}],
  import: (x) => [{ recording: x.file }],
  overview: (x) => [{ id: x.id }, { recording: x.file }, { recording: 'live' }],
  events: (x) => [
    { id: x.id, limit: 500 },
    { recording: x.file, limit: 500 },
    ...['take', 'send', 'store', 'message', 'wasm'].map((kind) => ({ recording: 'live', kind })),
  ],
  why: (x) => [
    ...x.events.map((event) => ({ recording: x.file, event })),
    ...x.savedEvents.map((event) => ({ event })),
  ],
  value: (x) => [
    ...x.events.map((event) => ({ recording: x.file, event })),
    ...x.savedEvents.map((event) => ({ event })),
    ...x.reads.flatMap((event) => [1, 2].map((argument) => ({ recording: x.file, event, argument }))),
    ...x.reads.map((event) => ({ recording: x.file, event, offset: 7, length: 40 })),
  ],
  source: (x) => [{ event: x.savedLogin }, { recording: x.file, event: x.login, around: 5000 }],
  scripts: (x) => [{ id: x.id }, { recording: x.file }],
  page: (x) => [{ id: x.id }],
  sensors: (x) => [{ id: x.id }, { recording: x.file }],
  identity: (x) => [{ recording: x.file, limit: 5000 }],
  slice: (x) => x.views.map((view) => ({ recording: x.file, view, limit: 500 })),
  execution: (x) => x.ways.map((how) => ({ recording: x.file, how })),
  variants: (x) => [{ recording: x.file }],
  probe_map: (x) => [{ recording: x.file, limit: 100 }],
  trace_diff: (x) => [{ recording: x.file, against: x.other, all: true }],
  listing: (x) => [
    ...x.scripts.map((script) => ({ recording: x.file, script })),
    { recording: x.file, event: x.login },
  ],
  wasm: () => {
    const module = fileURLToPath(new URL('data/hashes-Os.wasm', import.meta.url));
    const run = { module, show: 'run', function: 'fnv', arguments: ['0', '1'] };
    return [...['summary', 'functions', 'code', 'calls'].map((show) => ({ module, show })), run];
  },
  browser: () => [{}],
  news: () => [{ recording: 'live', since: 0, limit: 200 }],
  follow: (x) => [{ recording: x.file }, ...x.events.map((event) => ({ recording: x.file, event }))],
  find: (x) => ['ada', 'sid', 'password', 'for the frame', ...x.guesses].map((text) => ({ recording: x.file, text })),
  console: (x) => [{ recording: x.file, limit: 500 }, ...x.guesses.map((text) => ({ recording: x.file, text }))],
  blind_spots: (x) => [{ recording: x.file }, { recording: String(x.id), page: 1 }],
  ask: (x) => [
    ...x.guesses.map((text) => ({ recording: x.file, question: 'first', text })),
    { recording: x.file, question: 'readers', text: 'Storage.getItem' },
    { recording: x.file, question: 'readers', text: 'cookie' },
    { recording: x.file, question: 'between', from: 1, to: x.events.at(-1), limit: 500 },
  ],
  show: (x) => [{ id: x.id }],
  request: (x) => [...x.requests.map((id) => ({ id })), ...x.sends.map((event) => ({ recording: x.file, event }))],
  body: (x) => [
    ...x.hashes.flatMap((hash) => [{ hash }, { hash, offset: 9, length: 60 }]),
    ...x.sends.flatMap((event) => ['answer', 'sent'].map((part) => ({ recording: x.file, event, part }))),
    ...x.scripts.map((script) => ({ recording: x.file, script })),
  ],
  search: (x) => ['cookie', 'ada', ...x.guesses].map((text) => ({ text })),
  diff: ({ captures: [a, b] }) => [
    { a: `${a},${b}`, all: true },
    { a: String(a), b: String(b), all: true, save: 'shop' },
  ],
  note: (x) => [{ target: 'shop', text: `The cookie is ${x.guesses[0]}`, refs: [`event:${x.savedLogin}`] }],
  revise: (x) => [{ id: x.note, text: `It really is ${x.guesses[1]}` }],
  notebook: () => [{}, { target: 'shop' }],
  confirm: (x) => [{ id: x.note }],
  name: (x) => [{ recording: x.file, script: 1, functions: [`1:1=shop: keeps ${x.guesses[0]}`], by: 'ann' }],
  mark: (x) => [{ recording: x.file, event: 1, text: 'look here', color: 'red', by: 'a test' }],
  marks: (x) => [{}, { recording: x.file }],
  names: (x) => [{}, { recording: x.file }],
  check_name: (x) => [{ ids: ['1'], agrees: true, why: `It keeps ${x.guesses[1]}`, by: 'bob' }],
  check_code: (x) => {
    const back = 'const decode = (x) => [...x].reverse().join(""); const encode = (x) => decode(x) + "";';
    const wrong = 'const decode = (x) => x.slice(3); const check = (x) => x;';
    const ways = ['body', 'address', 'answer'].map((part) => ({ recording: x.file, part }));
    const all = x.sends.flatMap((event) => ways.map((way) => ({ ...way, event })));
    const kept = { recording: x.file, event: x.sends.at(-1), part: 'address', code: back, keep: 'turned', by: 'ann' };
    return [kept, { kept: 1 }, ...all.flatMap((way) => [back, wrong].map((code) => ({ ...way, code })))];
  },
  bundle: (x) => [{ recording: x.file }],
  ghidra: (x) => {
    const program = fileURLToPath(new URL('data/hashes-Os.wasm', import.meta.url));
    return [{ program: x.file }, { program: String(x.id) }, { program }];
  },
  check_program: (x) => [{ recording: x.id === undefined ? x.file : String(x.id) }],
  codes: () => [{}, { id: 1 }],
  seen_before: (x) => [{ recording: x.file }, ...x.scripts.map((script) => ({ recording: x.file, script }))],
  compare: (x) => [{ a: x.file, b: x.other }],
  calls: (x) => [{ id: x.id }, { id: x.id, api: 'Document.cookie' }, { id: x.id, api: 'Storage.getItem' }],
  stop_reading: () => [{}, { again: true }],
  show_site: () => [{}, { row: 'reads', name: 'Storage' }, { row: 'host', name: 'shop.example' }],
  show_request: (x) => x.sends.map((event) => ({ recording: x.file, event })),
  show_compare: (x) => [{ a: x.file, b: x.other }],
};

/** These need a browser: test/secrets-browser.test.js calls them in this order, on a page and a profile of its own. */
export const WITH_BROWSER = {
  capture: (x) => [{ url: x.address, headless: true, functions: true }],
  watch: (x) => [{ url: x.address, seconds: 3, headless: true }],
  blame: (x) => [{ url: x.address, headless: true, seconds: 1 }],
  replay: (x) => [{ id: x.id, headless: true }],
  code: (x) => [{ id: x.id }, { id: x.id, script: x.script, show: 'all' }, { id: x.id, script: x.script, function: 1 }],
  calls: (x) => [
    { id: x.id, api: 'Document.cookie' },
    { id: x.id, api: 'Storage.getItem' },
  ],
  what_if: (x) => [{ id: x.id, api: 'Screen.width', value: '777' }],
  test: (x) => [{ id: x.id, api: 'Screen.width', value: '777', expect: 'changes' }],
  taint: (x) => [{ id: x.id, script: x.script }],
  trace: (x) => [{ id: x.id, script: x.script }],
  vm: (x) => [
    ...['summary', 'listing', 'code', 'values', 'sent'].map((show) => ({ recording: `${x.id}:${x.vm}`, show })),
    ...[20, 90, 400].map((step) => ({ recording: `${x.id}:${x.vm}`, show: 'state', step })),
  ],
  payload: (x) => [
    { recording: x.saved, event: x.login },
    { recording: x.saved, event: x.sent },
  ],
  rebuild: (x) => [
    { recording: x.saved, event: x.login },
    { recording: x.saved, event: x.sent },
  ],
  extract: (x) => [
    { recording: x.saved, event: x.login },
    ...['code', 'file', 'steps'].map((show) => ({ recording: x.saved, event: x.sent, show })),
  ],
  prove: () => [
    { first: 'x | y', second: 'x + y' },
    { first: 'x & x', second: 'x', kinds: 'x=u8' },
  ],
  simplify: () => [{ formula: '(x ^ y) + 2 * (x & y)', kinds: 'x=u8, y=u8' }],
  compare_code: (x) =>
    ['changes', 'all', 'code'].map((show) => ({ first: `${x.id}:${x.script}`, second: `${x.id}:${x.script}`, show })),
  deobfuscate: (x) => [
    { script: `${x.id}:${x.script}` },
    { script: `${x.id}:${x.script}`, place: '1:1', places: true, map: true },
  ],
  check_readable: (x) => [
    { script: `${x.id}:${x.script}`, calls: ['1 + 1'] },
    // It begins alike and then stores something else, so the answer shows what the script stores.
    { script: `${x.id}:${x.script}`, code: "localStorage.setItem('sid', 'x');" },
  ],
  try_script: (x) => [{ script: `${x.id}:${x.script}`, code: ';' }],
  go_to_call: (x) => [{ id: x.id, api: 'Screen.width' }],
  open_variable: () => [{ path: ['kept'] }, { path: ['kept', 'bytes'] }],
  step: () => [{ how: 'back' }, { how: 'back' }, { how: 'next' }],
  end_replay: () => [{}],
  go: (x) => [{ url: x.address }],
  tabs: () => [{}],
  look: () => [{ all: true }],
  picture: () => [{}],
  show_aim: (x) => [{ element: x.field }],
  type: (x) => [{ element: x.field, text: 'word' }],
  press: () => [{ key: 'Tab' }],
  scroll: () => [{ by: 10 }],
  wait: () => [{ text: 'ready', seconds: 5 }],
  run: () =>
    ['document.cookie', 'JSON.stringify(localStorage)', 'document.body.innerText', 'kept'].map((code) => ({ code })),
  click: (x) => [{ element: x.button }],
  answer: () => [{ accept: true }],
  move: () => [{ how: 'reload' }],
  rules: () => [{}],
  tell: () => [{ on: 'take', what: 'canvas' }],
  tell_no_more: () => [{ number: 1 }],
  stop_at: () => [{ name: 'Navigator.webdriver' }],
  stop_no_more: () => [{ number: 1 }],
  continue: () => [{ process: 1 }],
  keep: () => [{}],
};
