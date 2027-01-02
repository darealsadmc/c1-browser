// A made-up shop that reads its visitor and reports it, as a recording. `words` go wherever a page can put text.
import crypto from 'node:crypto';
import { Recording } from './write-recording.js';

const NETWORK = { process: 4294967295, stream: 1, realm: 0 };
const BROWSER = { stream: 0, realm: 0 };
export const STARTED = 1_800_000_000_000;
export const AGENT = 'Mozilla/5.0 (Windows NT 10.0) Example/1.0';
export const PICTURE = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAA'.repeat(40)}`;
export const HOME = 'https://shop.example/start';
const text = (value) => ({ value, kind: 'string' });
const i32 = (value) => ({ value, kind: 'i32' });

// One page of one process, with a word for everything it can do.
export class Site {
  #recording = new Recording();
  #scripts = 0;
  #requests = 0;
  #edges = 0;
  constructor(url = HOME, { frame = 'FRAME1', started = STARTED, flags } = {}) {
    this.frame = frame;
    this.add('PartBegin', { value: started }, BROWSER);
    this.add('StreamBegin', { type: 'page', flags });
    this.add('RealmBegin', { url, frame, top: frame });
  }
  add(kind, fields, where) {
    this.#recording.add(kind, fields, where);
    return this;
  }
  wait(ms) {
    this.#recording.wait(ms);
    return this;
  }
  // Returns a way to say "on this line of the script". Every line is a function of its own.
  script(url, source, fields = {}) {
    const script = ++this.#scripts;
    this.add('ScriptCompiled', { script, type: 0, url, source, line: 0, column: 0, ...fields });
    const lines = typeof source === 'string' ? source.split('\n') : [];
    let offset = 0;
    lines.forEach((line, n) => {
      const name = /function ([\w$]+)/.exec(line)?.[1] ?? '';
      this.add('FunctionSeen', { script, line: n + 1, column: 1, name, offset, end: offset + line.length });
      offset += line.length + 1;
    });
    return (line) => [{ script, line, column: 1 }];
  }
  read(stack, api, name, value, { kind = typeof value, args, ...more } = {}) {
    return this.add('ApiCall', {
      api,
      name,
      value,
      valueKind: kind,
      count: 1,
      total: 1,
      stack,
      arguments: args,
      ...more,
    });
  }
  request(
    stack,
    url,
    { method = 'GET', body = '', answer = '', headers = '', got = '', status = 200, error = 0, frame, packed } = {},
  ) {
    const task = ++this.#requests;
    const [sent, received] = [Buffer.from(body), Buffer.from(answer)];
    if (stack) this.add('RequestStart', { name: `R.${task}`, url, frame: frame ?? this.frame, stack });
    this.add('NetworkRequest', { task, request: `R.${task}`, process: 7, url, method }, NETWORK);
    this.add('NetworkRequest', { task, method, headers }, NETWORK);
    if (sent.length) this.add('NetworkData', { task, flags: 1, offset: 0, value: sent }, NETWORK);
    if (status) this.add('NetworkResponse', { task, result: status, headers: got }, NETWORK);
    if (packed) this.add('NetworkResponse', { task, encoding: packed }, NETWORK);
    if (received.length) this.add('NetworkData', { task, offset: 0, value: received }, NETWORK);
    return this.add('NetworkEnd', { task, result: error, total: received.length, count: sent.length }, NETWORK);
  }
  cookie(stack, line) {
    const [name, value] = line.split(';')[0].split('=');
    this.add('CookieWrite', { api: 'document.cookie', value: line, result: 1, count: stack.length, stack });
    return this.add('CookieOutcome', { name, value, result: 1 }, BROWSER);
  }
  message(stack, value) {
    const edge = ++this.#edges;
    this.add('MessageSend', { api: 'Window.postMessage', edge, value, valueKind: 'string', stack });
    return this.add('MessageReceive', { api: 'Window', edge });
  }
  wasm(stack, name, args, { results = [], memory, offset = 0, api, ...more } = {}) {
    const fields = { type: api === undefined ? 1 : 2, module: 0xab, script: 90, function: 2, total: 1, count: 1 };
    if (api !== undefined) fields.api = Buffer.from(api);
    if (memory !== undefined) Object.assign(fields, { memory, offset });
    const values = { end: args.length, arguments: [...args, ...results] };
    return this.add('WasmCall', { ...fields, name: Buffer.from(name), ...values, stack, ...more });
  }
  /** A line of the console. `values`: plain ones, or previews as { k: … }. */
  log(stack, name, values, more = {}) {
    const given = values.map((value) =>
      value && typeof value === 'object'
        ? { value: JSON.stringify(value), kind: 'preview' }
        : { value, kind: value === null ? 'null' : typeof value },
    );
    return this.add('Console', { type: 1, name, stack, total: values.length, arguments: given, ...more });
  }
  /** The number of the last record of the page. */
  get last() {
    return this.#recording.last();
  }
  // What a browser that is still open would have written by now.
  get written() {
    return this.#recording.bytes;
  }
  end() {
    this.add('StreamEnd', {});
    if (this.#requests) this.add('StreamEnd', {}, NETWORK);
    return this.#recording.bytes;
  }
}

const sourceOf = (words) =>
  [
    `function look(){ return navigator.userAgent + screen.width } // ${words}`,
    'function draw(){ return canvas.toDataURL() }',
    'function pack(all){ return JSON.stringify(all) }',
    'function report(body){ fetch("/collect", { method: "POST", body }) }',
    'function never(){ return navigator.webdriver }',
  ].join('\n');

export function shop({ words = 'nothing special', width = 1920, extra } = {}) {
  const site = new Site();
  site.request(null, HOME, { answer: `<title>${words}</title>`, got: 'content-type: text/html\n' });
  const at = site.script(`https://cdn.example/collect.js?${encodeURIComponent(words)}`, sourceOf(words));
  site.read(at(1), 'Navigator', 'get userAgent', AGENT);
  site.read(at(1), 'Screen', 'get width', width);
  site.read(at(2), 'HTMLCanvasElement', 'toDataURL', PICTURE, { args: [text('image/png')] });
  const session = 'q8c1-77aa-visitor';
  site.request(at(4), 'https://shop.example/session', {
    answer: JSON.stringify({ session }),
  });
  const picture = crypto.createHash('md5').update(PICTURE).digest('hex');
  const body = JSON.stringify({ ua: AGENT, w: width, img: picture, session, words });
  site.read(at(3), 'JSON', 'stringify', body, { args: [{ value: Buffer.alloc(0), kind: 'object Object' }] });
  site.request(at(4), `https://collect.example/in?res=${width}x1080`, {
    method: 'POST',
    body: JSON.stringify({ d: Buffer.from(body).toString('base64') }),
    answer: 'ok',
    headers: `content-type: text/plain\ncookie: sid=${session}\nx-note: ${words}\n`,
  });
  site.cookie(at(4), `sid=${session}; path=/`);
  site.message(at(4), `ready ${words}`);
  site.wasm(at(2), 'hash', [i32(4096), i32(PICTURE.length)], {
    results: [i32(77)],
    memory: Buffer.from(PICTURE).subarray(0, 256),
  });
  extra?.(site, at);
  return site.end();
}
