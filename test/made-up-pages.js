// Recordings of pages that never were: several tabs, frames, workers and private windows that do whatever a browser
// writes down, in an order nobody planned. Some records are lost or come late, as in real ones.
import zlib from 'node:zlib';
import { ANSWER, AnswerWriter } from '../src/answers.js';
import { randomFrom } from '../bench/blind/random.js';
import { Recording } from './write-recording.js';

const NETWORK = { process: 4294967295, stream: 1, realm: 0 };
const varint = (n) => (n < 128 ? [n] : [(n & 127) | 128, ...varint(Math.floor(n / 128))]);
const packed = (pairs) => Buffer.from(pairs.flat().flatMap(varint));
const SITES = ['shop.example', 'vault.example', 'sub.vault.example', 'ads.example', 'mail.example.co.uk'];
const APIS = [
  ['Navigator', 'get userAgent'],
  ['Screen', 'get width'],
  ['Storage', 'getItem'],
  ['Storage', 'setItem'],
  ['Storage', 'removeItem'],
  ['HTMLCanvasElement', 'toDataURL'],
  ['MouseEvent', 'get clientX'],
  ['Element', 'set onclick'],
  ['Element', 'appendChild'],
  ['EventTarget', 'addEventListener'],
  ['IntersectionObserver', 'IntersectionObserver'],
  ['JSON', 'stringify'],
  ['ReadableStreamDefaultReader', 'read'],
  ['Date', 'now'],
];
const SOURCE = [
  'function look(){ return localStorage.id + localStorage["name"] + localStorage[key] }',
  'function draw(){ a.style.width = "1px"; b.appendChild(c); d.getBoundingClientRect() }',
  'été = "🦀"; x.innerText = y; insertAdjacentHTML("beforeend", z)',
].join('\n');
const VALUES = [
  ['string', 'plain'],
  ['string', `é🦀${'long '.repeat(60)}`],
  ['string, first part of 90000 characters', 'x'.repeat(300)],
  ['json', '{"a":[1,2]}'],
  ['number', 0.1],
  ['number', -0],
  ['number', 42],
  ['boolean', 1],
  ['undefined', undefined],
  ['null', undefined],
  ['function', undefined],
  ['ArrayBuffer of 40 bytes', Buffer.alloc(40, 7)],
  ['object Object', Buffer.alloc(0)],
];
const TASKS = ['setTimeout', 'setInterval', 'PendingScript', 'ModuleTreeLinker', 'XMLHttpRequest.send', 'click', 'odd'];
const DEEDS = [
  ['step', { tool: 'events', note: '{"recording":"live","event":4,"text":"\\"event\\":9"}' }],
  ['Page.navigate', { url: 'https://vault.example/in' }],
  ['Page.navigate', { url: 'https://shop.example/in' }],
  ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 10.5, y: 3 }],
  ['Input.dispatchMouseEvent', { type: 'mouseReleased' }],
  ['Input.insertText', { text: 'né' }],
  ['Runtime.evaluate', { expression: 'a'.repeat(400) }],
  ['Page.handleJavaScriptDialog', { accept: true, promptText: 5 }],
  ['Something.else', null],
];

export function pages(seed, { length = 250 } = {}) {
  const { below, pick } = randomFrom(seed);
  const all = new Recording();
  const perhaps = (n) => below(n) === 0;
  let ms = 1;
  const threads = [];
  const workers = [];
  let [frames, tasks, edges] = [0, 0, 0];
  const add = (kind, fields, where = {}) => {
    ms += perhaps(40) ? below(4000) : below(8) / 4;
    const at = perhaps(12) ? Math.max(1, ms - below(60)) : ms;
    all.add(kind, fields, { at, ...where });
  };
  const addressOf = (site = pick(SITES)) =>
    `${pick(['https', 'https', 'http'])}://${site}/${pick(['', 'a', 'b?c=1', 'd#e'])}`;
  const tabs = Array.from({ length: 1 + below(4) }, (_, n) => ({ top: `TAB${n}`, process: 7 + below(3) }));

  const begin = (process, type) => {
    const mine = threads.filter((one) => one.process === process);
    const isPrivate = mine.length ? mine[0].isPrivate : perhaps(5);
    const counts = !perhaps(4);
    const stream = mine.length + 1;
    const flags = (counts ? 1 : 0) | (isPrivate ? 2 : 0);
    const one = {
      process,
      stream,
      type,
      isPrivate,
      counts,
      realms: [],
      causes: [],
      scripts: [],
      calls: new Map(),
      sequence: 0,
      written: [],
    };
    threads.push(one);
    write(one, 0, 'StreamBegin', { type, ...(flags || perhaps(2) ? { flags } : {}) });
    return one;
  };
  function write(one, realm, kind, fields) {
    const sequence = one.sequence++;
    if (kind !== 'StreamBegin' && perhaps(150))
      all.add('empty', {}, { process: one.process, stream: one.stream, realm, at: ms });
    add(kind, fields, { process: one.process, stream: one.stream, realm });
    return sequence;
  }
  const open = (tab, isFrame) => {
    const process = isFrame && perhaps(2) ? 7 + below(3) : tab.process;
    const one = threads.find((t) => t.process === process && t.type === 'page') ?? begin(process, 'page');
    const url = pick([
      addressOf(),
      addressOf(),
      addressOf(),
      'about:blank',
      'chrome://settings/',
      'blob:https://ads.example/1',
      '',
    ]);
    const frame = isFrame ? `FRAME${++frames}` : tab.top;
    const realm = one.realms.length + 1;
    const fields = { url, frame, top: tab.top, path: isFrame ? `0/${frames}` : '0' };
    if (perhaps(3)) fields.origin = /^https?:/.test(url) ? new URL(url).origin : `https://${pick(SITES)}`;
    if (one.isPrivate || perhaps(40)) fields.flags = 1;
    if (perhaps(6)) Object.assign(fields, { world: pick([0, 3, 12]), ...(perhaps(2) && { name: 'an extension' }) });
    one.realms.push({ number: realm, ...fields });
    if (!perhaps(30)) write(one, realm, 'RealmBegin', fields);
  };
  const work = (maker, realm) => {
    const url = addressOf();
    write(maker, realm.number, 'RequestStart', { url, ...why(maker), ...(perhaps(5) && { frame: `FRAME${frames}` }) });
    workers.push({ url, process: maker.process, path: perhaps(4) ? undefined : `${realm.path}/w${1 + below(3)}` });
  };
  const beginWorker = () => {
    const { url, process, path } = workers.splice(below(workers.length), 1)[0];
    const one = begin(process, 'worker');
    one.realms.push({ number: 1, url, path });
    write(one, 1, 'RealmBegin', { url, path, ...(one.isPrivate && { flags: 1 }) });
    write(one, 1, 'Cause', { task: 1, type: 7, script: 1 });
    one.causes.push(1);
  };
  const stackOf = (one) =>
    one.scripts.length || perhaps(4)
      ? Array.from({ length: 1 + below(3) }, () => ({
          script: one.scripts.length ? pick(one.scripts) : 9,
          line: 1 + below(3),
          column: 1 + below(70),
        }))
      : undefined;
  const why = (one) => ({
    ...(one.causes.length && !perhaps(5) ? { cause: perhaps(20) ? 999 : pick(one.causes) } : {}),
    stack: perhaps(5) ? undefined : stackOf(one),
  });

  const script = (one, realm) => {
    const number = one.scripts.length + 1;
    one.scripts.push(number);
    if (perhaps(6))
      write(one, realm.number, 'ScriptSeen', { script: number, url: perhaps(3) ? undefined : addressOf() });
    else
      write(one, realm.number, 'ScriptCompiled', {
        script: number,
        url: pick([addressOf(), addressOf(), undefined, 'blob:https://ads.example/2', 'data:text/javascript,1']),
        name: perhaps(4) ? 'named.js' : undefined,
        type: pick([0, 0, 0, 1, 2]),
        line: pick([undefined, 0, 0, 4]),
        column: pick([0, 0, 12]),
        source: pick([SOURCE, SOURCE, undefined, Buffer.from([0, 97, 115, 109])]),
        result: perhaps(9) ? 0 : 1,
        parentRealm: perhaps(5) ? 1 + below(one.realms.length) : undefined,
        native: perhaps(9) ? 1 : undefined,
        ...why(one),
      });
    for (let left = below(4); left; left--)
      write(one, realm.number, 'FunctionSeen', {
        script: number,
        line: 1 + below(3),
        column: 1 + below(70),
        name: pick(['look', '', undefined]),
        ...(perhaps(2) && { offset: 3, end: 60 }),
      });
  };
  const cause = (one, realm) => {
    const task = one.causes.length + 1;
    one.causes.push(task);
    const type = 1 + below(7);
    write(one, realm.number, 'Cause', {
      task,
      type,
      name: pick(TASKS),
      edge: type === 5 ? below(edges + 2) : undefined,
      script: type === 7 ? 1 + below(4) : undefined,
      value: perhaps(4) ? pick([0, 250, 10.6]) : undefined,
      ...why(one),
    });
  };
  const valueOf = () => {
    const [valueKind, value] = pick(VALUES);
    return { value, valueKind };
  };
  const call = (one, realm) => {
    const [api, name] = pick(APIS);
    const key = `${api}.${name}`;
    const known = one.calls.get(key) ?? { total: 0, lines: 0 };
    one.calls.set(key, known);
    known.total += 1 + (perhaps(4) ? below(9) : 0);
    const isTold = !perhaps(6);
    const args = ['click', 'mousemove', 'id'].slice(0, below(3)).map((value) => ({ value, kind: 'string' }));
    if (name === 'addEventListener' && perhaps(2)) args[1] = { value: undefined, kind: 'null' };
    const edge = name === 'read' || perhaps(9) ? ++edges : undefined;
    const sequence = write(one, realm.number, 'ApiCall', {
      api: perhaps(40) ? undefined : api,
      name,
      total: known.total,
      count: isTold ? pick([1, 2, 4, 64]) : undefined,
      before: perhaps(2) ? 0 : 1,
      flags: pick([undefined, undefined, undefined, 0, 1, 2]),
      edge,
      arguments: args.filter(Boolean).map((a) => ({ value: a.value ?? Buffer.alloc(0), kind: a.kind })),
      parentRealm: perhaps(15) ? 1 + below(one.realms.length) : undefined,
      native: perhaps(25) ? 1 : undefined,
      ...valueOf(),
      ...why(one),
    });
    one.written.push([sequence, known.total]);
    if (edge && !perhaps(4)) {
      const parts = name === 'read' ? 1 + below(3) : 1;
      for (let left = parts; left; left--) {
        const more =
          parts > 1 ? { flags: left > 1 ? 1 : 0, value: Buffer.from(`part ${left}`), valueKind: 'bytes' } : valueOf();
        write(one, realm.number, 'ApiAnswer', { edge, result: perhaps(5) ? 0 : 1, ...more });
      }
    }
  };
  const counts = (one, realm) => {
    const some = one.written.filter(() => perhaps(3)).map(([sequence, n]) => [sequence, n + below(6)]);
    write(one, realm.number, 'Counts', { offset: below(1e9), total: packed(some), count: packed(some) });
  };
  const answers = (one, realm) => {
    const writer = new AnswerWriter();
    for (let left = 1 + below(5); left; left--) {
      const isText = !perhaps(4);
      writer.add({
        api: perhaps(5) ? 'Navigator.get userAgent' : 'Storage.getItem',
        first: below(500),
        count: 1 + below(4),
        place: perhaps(5) ? undefined : { script: 1 + below(3), line: 1, column: pick([39, 55, 75]) },
        ...(isText ? { kind: ANSWER.latin1, text: Buffer.from(`value ${below(4)}`) } : { kind: ANSWER.null }),
      });
    }
    write(one, realm.number, 'Answers', { value: writer.bytes() });
  };

  const message = (one, realm) => {
    const edge = ++edges;
    const fields = { api: pick(['Window.postMessage', 'Worker.postMessage']), edge, ...valueOf(), ...why(one) };
    const receivers = threads.filter(() => perhaps(2)).filter(({ realms }) => realms.length);
    const arrive = (to) => {
      const other = pick(to.realms);
      const task = to.causes.length + 1;
      write(to, other.number, 'Cause', { task, type: 5, edge });
      to.causes.push(task);
      write(to, other.number, 'MessageReceive', { api: 'Window', edge, cause: task });
    };
    const isLate = perhaps(3);
    if (isLate) receivers.forEach(arrive);
    if (!perhaps(8)) write(one, realm.number, 'MessageSend', fields);
    if (!isLate) receivers.forEach(arrive);
  };
  const cookie = (one, realm) => {
    const name = pick(['sid', 'seen', 'theme']);
    const value = `v${below(5)}`;
    const line = `${name}=${value}${pick(['', '; path=/', '; Domain=.shop.example; Max-Age=0', '; expires=Thu, 01 Jan 1970 00:00:00 GMT; secure'])}`;
    const stack = stackOf(one) ?? [{ script: 1, line: 1, column: 1 }];
    const isSet = perhaps(3);
    const fields = isSet
      ? { api: 'cookieStore.set', name, value, path: '/x' }
      : { api: 'document.cookie', value: line };
    if (!perhaps(6))
      write(one, realm.number, 'CookieWrite', {
        ...fields,
        result: perhaps(9) ? 0 : 1,
        ...why(one),
        count: stack.length + below(2),
        stack,
      });
    if (perhaps(5)) return;
    const from = pick([{}, {}, { task: 1 + below(tasks + 1) }, { request: `R.${1 + below(tasks + 1)}` }]);
    add(
      'CookieOutcome',
      {
        ...(perhaps(3)
          ? { source: line }
          : {
              name,
              value,
              domain: perhaps(2) ? undefined : '.ads.example',
              path: '/',
              expires: pick([undefined, 5, 4e12]),
            }),
        url: addressOf(),
        ...from,
        ...(perhaps(3)
          ? { result: 0, reason: 'EXCLUDE_SECURE_ONLY, EXCLUDE_HTTP_ONLY, WARN_X, EXCLUDE_ODD' }
          : { result: 1 }),
        flags: pick([undefined, 2, one.isPrivate ? 8 : 0]),
      },
      { process: perhaps(4) ? 7 + below(3) : one.process, stream: 0, realm: 0 },
    );
  };

  const request = (one, realm) => {
    const task = ++tasks;
    const isSocket = perhaps(6);
    const isTransport = isSocket && perhaps(3);
    const url = isSocket ? `wss://${pick(SITES)}/s` : addressOf();
    const name = isTransport ? `webtransport ${task}` : `R.${perhaps(12) ? 1 + below(tasks) : task}`;
    const style = perhaps(4) ? { flags: below(5), count: below(4) } : {};
    const ask = () =>
      write(one, realm.number, 'RequestStart', {
        name: perhaps(9) ? undefined : name,
        url,
        frame: perhaps(3) ? realm.frame : undefined,
        ...style,
        ...why(one),
      });
    const order = below(5);
    if (order > 1) ask();
    const net = (kind, fields) => perhaps(60) || add(kind, { task, ...fields }, NETWORK);
    const isNamed = !isSocket || perhaps(2);
    const flags = one.isPrivate && !perhaps(6) ? 1 : undefined;
    const method = pick(['GET', 'POST']);
    const process = perhaps(5) ? undefined : one.process;
    const begun = {
      request: isNamed ? name : undefined,
      process,
      method: isTransport ? 'WebTransport' : method,
      flags,
    };
    net('NetworkRequest', { url, ...begun });
    const hops = perhaps(4) ? 1 + below(2) : 0;
    const type = pick(['document', 'image', 'font', 'script', 'empty', 'odd']);
    const headers = `referer: ${addressOf()}\nSec-Fetch-Dest: ${type}\nx: é\n`;
    const sent = Buffer.from('a=1&b=2');
    for (let hop = 0; hop <= hops; hop++) {
      net('NetworkRequest', { method, headers });
      if (!hop && method === 'POST') net('NetworkData', { flags: 1, offset: perhaps(9) ? 2 : 0, value: sent });
      const next = addressOf();
      const got = `content-type: text/html\n${perhaps(2) ? 'set-cookie: sid=v1; path=/\nSet-Cookie: seen\n' : ''}`;
      const isLast = hop === hops;
      net('NetworkResponse', {
        result: isLast ? pick([200, 404, 101]) : 302,
        flags: perhaps(5) ? 1 : 0,
        headers: isLast ? got : `${got}location: ${next}\n`,
      });
      if (!isLast) net('NetworkRequest', { url: next, ...begun, method: perhaps(3) ? 'GET' : method });
      if (!hop && order === 1) ask();
    }
    if (isSocket) {
      const at = [0, 0];
      for (let left = below(5); left; left--) {
        const isSent = below(2);
        const value = Buffer.from(perhaps(7) ? '' : `frame ${left}`);
        net('SocketData', {
          flags: isSent | (perhaps(4) ? 0 : 2),
          type: below(3),
          offset: at[isSent] + (perhaps(9) ? 5 : 0),
          value,
          channel: isTransport ? below(3) : undefined,
        });
        at[isSent] += value.length;
      }
      if (!perhaps(4))
        net('NetworkEnd', {
          flags: 1000,
          total: at[0],
          count: at[1],
          result: perhaps(3) ? 104 : 0,
          reason: Buffer.from(pick(['', 'bye', 'Unexpected response code: 403'])),
        });
    } else {
      const text = Buffer.from('<title>an answer that is long enough to be packed, packed, packed</title>');
      const encoding = pick([undefined, undefined, 'gzip', 'deflate', 'gzip,deflate']);
      const pack = { gzip: zlib.gzipSync, deflate: zlib.deflateSync };
      const body = (encoding?.split(',').reverse() ?? []).reduce((bytes, by) => pack[by](bytes), text);
      if (encoding) net('NetworkResponse', { encoding });
      const half = body.length >> 1;
      net('NetworkData', { flags: perhaps(2) ? 0 : undefined, offset: 0, value: body.subarray(0, half) });
      net('NetworkData', { offset: half, value: body.subarray(half) });
      if (!perhaps(5))
        net('NetworkEnd', {
          total: body.length + (perhaps(9) ? 3 : 0),
          count: method === 'POST' ? sent.length : 0,
          result: pick([0, 0, 0, 3, 21, 99999]),
        });
    }
    if (order === 0) ask();
  };

  const wasm = (one, realm) => {
    const values = [
      { value: 2 ** 32 - 1, kind: 'i32' },
      { value: 0.5, kind: 'f64' },
      { value: Math.fround(0.1), kind: 'f32' },
      { value: 2 ** 40, kind: 'i64' },
      { value: 5, kind: 'externref' },
    ].slice(below(3));
    const isTold = !perhaps(4);
    const isInto = below(2);
    write(one, realm.number, 'WasmCall', {
      type: isInto ? 1 : 2,
      module: 0xab,
      script: 1 + below(3),
      function: below(4),
      total: 1 + below(50),
      api: isInto ? undefined : Buffer.from('env'),
      name: perhaps(3) ? undefined : Buffer.from('hash é'),
      ...(isTold && {
        ...why(one),
        stack: stackOf(one) ?? [],
        count: pick([undefined, 1, 8]),
        arguments: values,
        end: values.length - below(2),
        flags: below(2),
        result: perhaps(5) ? 0 : undefined,
        ...(perhaps(2) && {
          memory: pick([Buffer.from('text é'), Buffer.from([255, 0]), Buffer.from('é').subarray(0, 1)]),
          offset: 0,
        }),
      }),
    });
  };
  const run = (one, realm) =>
    write(one, realm.number, 'Run', {
      cause: why(one).cause,
      script: 1 + below(3),
      line: 1 + below(3),
      column: 1 + below(4),
      type: below(2),
      count: 1 + below(5),
      total: below(3e6),
      name: perhaps(2) ? Buffer.from('work é') : undefined,
    });
  const pause = (one, realm) => {
    const task = ++edges;
    write(one, realm.number, 'Pause', {
      task,
      type: 1,
      api: perhaps(3) ? undefined : 'Screen',
      name: pick(['get width', 'Worker']),
      locals: Buffer.from('[{"name":"é","value":1}]'),
      reason: perhaps(2) ? '{"name":"x"}' : undefined,
      ...(perhaps(2) && { offset: 5, count: 1 }),
      ...why(one),
    });
    if (!perhaps(3)) write(one, realm.number, 'Pause', { task, type: 2 });
  };
  const peer = (one, realm) => {
    const type = 1 + below(4);
    const text = pick(['hello', 'candidate:842163049 1 udp 1677729535 203.0.113.7 46154 typ srflx raddr 0']);
    const value = Buffer.from(text);
    write(one, realm.number, 'PeerData', {
      channel: type > 2 ? undefined : below(2),
      name: pick(['chat', undefined]),
      type,
      flags: below(2),
      total: value.length + (perhaps(5) ? 9 : 0),
      value,
      ...why(one),
    });
  };
  const agent = () => {
    const [name, value] = pick(DEEDS);
    add(
      'AgentDid',
      { name, value: JSON.stringify(value).slice(0, 300), frame: perhaps(3) ? undefined : pick(tabs).top },
      { process: 1, stream: 0, realm: 0 },
    );
  };
  const end = () => {
    const where = { stream: 0, realm: 0 };
    const { process } = pick(threads);
    if (perhaps(3)) {
      add(
        'ProcessGone',
        { result: pick([1, 2, 3, 8, 77]), value: pick([0x80000003, 0xc0000005, 7]) },
        { process, ...where },
      );
      if (perhaps(2)) open(pick(tabs));
      if (perhaps(2)) add('RingEnd', { total: below(2), count: 0 }, { process, ...where });
    } else if (perhaps(2)) add('PageClosed', { frame: pick(tabs).top }, { process: 1, ...where });
    else {
      const one = pick(threads);
      write(one, 0, 'StreamEnd', {});
      threads.splice(threads.indexOf(one), 1);
      if (!threads.length) open(pick(tabs));
    }
  };

  const clock = () => add('PartBegin', { value: 1_800_000_000_000.25 }, { process: 0, stream: 0, realm: 0 });
  if (!perhaps(8)) clock();
  for (const tab of tabs) if (!perhaps(4)) open(tab);
  if (!threads.length) open(tabs[0]);
  const DOINGS = [
    script,
    script,
    cause,
    cause,
    cause,
    call,
    call,
    call,
    call,
    call,
    call,
    counts,
    answers,
    message,
    cookie,
    cookie,
    request,
    request,
    request,
    request,
    wasm,
    run,
    pause,
    peer,
    work,
  ];
  for (let left = length; left; left--) {
    if (perhaps(20)) open(pick(tabs), perhaps(2));
    else if (perhaps(30)) agent();
    else if (perhaps(60)) end();
    else if (workers.length && perhaps(6)) beginWorker();
    else {
      const one = pick(threads);
      if (one.realms.length) pick(DOINGS)(one, pick(one.realms));
    }
  }
  return all.bytes;
}
