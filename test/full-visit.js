// A recording that fills every window of C1 with more rows than fit into it, and that can go on growing while the page
// reads it, as a site that never rests. What is in it is written down in COUNTS, for tests that compare numbers.
import fs from 'node:fs';
import { png } from './files.js';
import { HOME, Site } from './shop.js';

const BROWSER = { stream: 0, realm: 0 };
const text = (value) => ({ value, kind: 'string' });
const i32 = (value) => ({ value, kind: 'i32' });
const list = (count, make) => Array.from({ length: count }, (_, n) => make(n));
const pad = (n) => String(n).padStart(3, '0');

export const COUNTS = { requests: 121, hosts: 21, scripts: 71, cookies: 40, wasm: 60, deeds: 80, functions: 500 };
const codeOf = (name, count) => list(count, (n) => `function ${name}${n}(a) {\n  return a + ${n};\n}`).join('\n');
const LINES = 90; // Of the console
export const CODE = codeOf('step', COUNTS.functions);

const METHODS = ['log', 'warn', 'error', 'info', 'debug'];

// Two or three real names of each kind, so that every surface has questions.
const ASKED = [
  ['Navigator', 'get userAgent', 'Mozilla/5.0 (Windows NT 10.0) Example/1.0'],
  ['Navigator', 'get language', 'en-GB'],
  ['Navigator', 'get hardwareConcurrency', 6],
  ['Screen', 'get width', 1920],
  ['Screen', 'get height', 1080],
  ['Intl.DateTimeFormat', 'resolvedOptions', 'UTC'],
  ['BaseAudioContext', 'createOscillator', ''],
];

function firstVisit(site) {
  const at = site.script('https://cdn.example/first.js', 'function look(){return screen.width}');
  for (let n = 0; n < 70; n++) site.read(at(1), 'Screen', `get first${pad(n)}`, n);
  site.read(at(1), 'Screen', 'get width', 1280);
  site.wait(500);
}

function secondVisit(site) {
  site.add('RealmBegin', { url: HOME, frame: 'FRAME1', top: 'FRAME1' });
  site.request(null, HOME, { answer: '<title>Full</title>', got: 'content-type: text/html\nserver: nginx\n' });
  const at = site.script('https://cdn.example/long.js', CODE);
  const line = (n) => at(3 * n + 1);
  // Every caller stands on a stack of its own, so the tree, the stacks and the functions are long lists.
  const from = (n) => [...line(n), ...line(400 + (n % 3))];
  for (const [n, [api, name, value]] of ASKED.entries()) site.read(from(n), api, name, value);
  for (let n = 0; n < 70; n++) {
    site.read(from(n), 'WebGLRenderingContext', 'getParameter', `value ${pad(n)}`, { args: [i32(7936 + n)] });
    site.read(from(n), 'Element', `get part${pad(n)}`, n);
  }
  site.read(from(1), 'CanvasRenderingContext2D', 'fillText', '', { args: [text('Cwm fjord'), i32(2), i32(9)] });
  site.read(from(1), 'HTMLCanvasElement', 'toDataURL', `data:image/png;base64,${png(12, 6).toString('base64')}`);
  for (let n = 0; n < COUNTS.requests - 1; n++) {
    const host = `h${pad(n % 20)}.example`;
    const body = n % 4 ? '' : JSON.stringify({ n, width: 1920, agent: ASKED[0][2] });
    site.request(from(n % 90), `https://${host}/api/part${pad(n)}/list?n=${n}`, {
      method: body ? 'POST' : 'GET',
      body,
      answer: list(60, (k) => `line ${k} of answer ${n}`).join('\n'),
      got: `content-type: text/plain\nx-powered-by: Thing${n % 30}\n`,
    });
  }
  for (let n = 0; n < COUNTS.scripts - 2; n++) {
    const own = site.script(`https://s${n % 9}.example/lib/file${pad(n)}.js`, `function lib${n}(){ return ${n} + navigator.language.length${';'.repeat(n)} }`); // prettier-ignore
    site.read(own(1), 'Navigator', 'get language', 'en-GB');
  }
  for (let n = 0; n < COUNTS.cookies; n++) site.cookie(from(n), `name${pad(n)}=value${n}; path=/`);
  for (let n = 0; n < 6; n++) site.message(from(n), `message ${n}`);
  for (let n = 0; n < COUNTS.wasm; n++)
    site.wasm(from(n % 9), `mix${pad(n)}`, [i32(n), i32(2)], { results: [i32(n + 2)], function: n + 1 });
  for (let n = 0; n < COUNTS.deeds; n++)
    site.add('AgentDid', { name: 'step', value: JSON.stringify({ tool: 'events', note: `looked at ${pad(n)}` }), frame: 'FRAME1' }, BROWSER); // prettier-ignore
  for (let n = 0; n < LINES; n++)
    site.log(from(n % 90), METHODS[n % METHODS.length], [`line ${pad(n)} of the page`, { k: 'object', c: 'Object', p: [['n', n]] }]); // prettier-ignore
  return from;
}

/** { bytes, grow(): the same recording with a little more at its end }. */
export function fullVisit() {
  const site = new Site();
  firstVisit(site);
  const from = secondVisit(site);
  let more = 0;
  const grow = () => {
    const n = more++;
    site.read(from(n % 90), 'Storage', `get late${pad(n)}`, n);
    site.read(from(n % 90), 'WebGLRenderingContext', 'getParameter', `late ${n}`, { args: [i32(9000 + n)] });
    site.request(from(n % 90), `https://late.example/more${pad(n)}`, { answer: 'ok' });
    site.cookie(from(n % 90), `late${pad(n)}=x; path=/`);
    site.log(from(n % 90), 'log', [`late line ${pad(n)}`]);
    site.wasm(from(1), `late${pad(n)}`, [i32(n)], { function: 900 + n });
    site.add(
      'AgentDid',
      { name: 'step', value: JSON.stringify({ tool: 'events', note: `late ${n}` }), frame: 'FRAME1' },
      BROWSER,
    );
    return site.written;
  };
  return { bytes: site.written, grow };
}

/** Writes such a recording into a file, and with every() more of it every so many milliseconds. */
export function growingFile(t, file) {
  const { bytes, grow } = fullVisit();
  fs.writeFileSync(file, bytes);
  let size = bytes.length;
  let timer;
  const stop = () => clearInterval(timer);
  t.after(stop);
  return {
    stop,
    every(ms) {
      stop();
      timer = setInterval(() => {
        const all = grow();
        fs.appendFileSync(file, all.subarray(size));
        size = all.length;
      }, ms);
    },
  };
}
