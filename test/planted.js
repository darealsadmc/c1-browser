// A visit in which the person's secrets of every kind are used, and turn up again in every place and spelling a page
// can put them. Everything here is made up.
import { AnswerWriter, ANSWER } from '../src/answers.js';
import { shop } from './shop.js';

export const SECRETS = {
  cookie: 'ck7-Vq7Zr2LmX9pTaa4',
  other_cookie: 'GA1.2.3355771199.1766000111',
  server_cookie: 's%3A5Nd8KqWe71RtYu.b/x+Q9',
  bearer: 'eyJhbGciOi.J9tok8842Kd0sQ.sigZz81',
  token_header: 'xat_93kfLs02PqBv',
  basic: 'b4sic&Pw!77 z',
  stored: 'sto7Hq2Lm0Zx4Wd',
  stored_field: 'jsn44Tg8Yp1QaXk',
  set: 'set1Bn6Vc3Xz9Hj',
  password: 'Tr0ub4dor&3 "x"/y',
  packed_password: 'pck8Uj2Mn5Bg',
  card: '4929 1184 7730 5521',
};
export const SHORT = { stored: 'Zq7!', cookie: 'Kx3~' }; // Only hidden where they stand
const JAR = `sid=${SECRETS.cookie}; _ga=${SECRETS.other_cookie}; pin=${SHORT.cookie}`;
const STATE = JSON.stringify({ version: 12, user: { id: SECRETS.stored_field }, theme: 'dark' });
const all = Object.values(SECRETS);
const text = (value) => ({ value, kind: 'string' });
const b64 = (value) => Buffer.from(value).toString('base64');

const APP = `function begin(){ return document.cookie + localStorage.getItem('sid') }
function sent(){ var embedded = ${JSON.stringify(SECRETS.cookie)}; return embedded + "${encodeURIComponent(SECRETS.password)}" }
function socket(){ return new WebSocket('wss://shop.example/live') }`;

/** `before` and `after` are what a page does before and after it uses them: (site, at) => {...} */
export function planted({ before, after } = {}) {
  return shop({
    extra(site) {
      const at = site.script('https://shop.example/app.js', APP);
      before?.(site, at);
      const jar = `cookie: ${JAR}; srv=${SECRETS.server_cookie}\n`;
      const open = `authorization: Bearer ${SECRETS.bearer}\nx-auth-token: ${SECRETS.token_header}\n`;
      site.read(at(1), 'Document', 'get cookie', JAR);
      site.read(at(1), 'Storage', 'getItem', SECRETS.stored, { args: [text('sid')] });
      site.read(at(1), 'Storage', 'getItem', SHORT.stored, { args: [text('pin')] });
      site.read(at(1), 'Storage', 'getItem', STATE, { args: [text('state')] });
      site.read(at(1), 'Storage', 'setItem', '', { kind: 'undefined', args: [text('next'), text(SECRETS.set)] });
      site.cookie(at(1), `sid=${SECRETS.cookie}; path=/; secure`);
      site.request(at(2), `https://shop.example/login?next=%2F&t=${encodeURIComponent(SECRETS.stored)}`, {
        method: 'POST',
        body: JSON.stringify({
          user: 'ada',
          password: SECRETS.password,
          card_number: SECRETS.card,
          keep: 'visible-word',
        }),
        headers: `content-type: application/json\n${jar}${open}`,
        got: `content-type: application/json\nset-cookie: srv=${SECRETS.server_cookie}; Path=/; HttpOnly\n`,
        answer: JSON.stringify({ hello: 'ada', again: JSON.stringify({ all }) }),
      });
      site.request(at(2), 'https://shop.example/basic', {
        headers: `authorization: Basic ${b64(`ada:${SECRETS.basic}`)}\n`,
      });
      const inner = JSON.stringify({ login: { password: SECRETS.packed_password }, all });
      site.request(at(2), 'https://collect.example/packed', {
        method: 'POST',
        body: JSON.stringify({ d: b64(inner), h: Buffer.from(inner).toString('hex'), u: encodeURIComponent(inner) }),
        answer: Buffer.concat([Buffer.from([0, 1, 2, 255]), Buffer.from(all.join('\0'))]),
      });
      for (const secret of all) {
        site.read(at(2), 'Window', 'btoa', b64(`x${secret}`), { args: [text(`x${secret}`)] });
        site.message(at(2), `for the frame: ${secret}`);
      }
      site.read(at(2), 'JSON', 'stringify', inner, { args: [{ value: Buffer.alloc(0), kind: 'object Object' }] });
      site.wasm(
        at(2),
        'mix',
        [
          { value: 64, kind: 'i32' },
          { value: inner.length, kind: 'i32' },
        ],
        {
          results: [{ value: 1, kind: 'i32' }],
          memory: Buffer.from(inner).subarray(0, 256),
        },
      );
      after?.(site, at);
      const answers = new AnswerWriter();
      const say = (api, value) => {
        const isWide = /[^\0-\xff]/.test(value);
        const kind = isWide ? ANSWER.utf16 : ANSWER.latin1;
        answers.add({ api, first: 0, count: 1, kind, text: Buffer.from(value, isWide ? 'utf16le' : 'latin1') });
      };
      say('Navigator.get userAgent', 'Mozilla/5.0 (Windows NT 10.0) Example/1.0');
      say('Document.get cookie', JAR);
      say('Storage.getItem', SECRETS.stored);
      say('Storage.getItem', STATE);
      say('Window.btoa', b64(`x${SECRETS.stored}`));
      site.add('Answers', { url: 'https://shop.example/start', task: 1, value: answers.bytes() });
    },
  });
}

// Every spelling is made here again, so that a mistake in the code that hides them cannot hide itself.
function* spellings(secret) {
  const bytes = Buffer.from(secret);
  yield ['plain', secret];
  for (let at = 0; at + 10 <= secret.length; at++) yield [`characters ${at} to ${at + 10}`, secret.slice(at, at + 10)];
  yield ['address', encodeURIComponent(secret)];
  yield ['JSON', JSON.stringify(secret).slice(1, -1)];
  yield ['hex', bytes.toString('hex')];
  yield ['codes', bytes.join()];
  for (const pad of ['', 'a', 'bc']) {
    const packed = Buffer.from(`${pad}${secret}`).toString('base64');
    yield [`base64 after ${pad.length}`, packed.slice([0, 2, 3][pad.length], -4)];
  }
}
/** Where a text holds a secret, as words for a person. */
export function leaksIn(text, secrets = SECRETS) {
  const flat = text.replaceAll('\\\\', '\\').replaceAll('\\"', '"');
  return Object.entries(secrets).flatMap(([name, secret]) =>
    [...spellings(secret)]
      .filter(([, form]) => text.includes(form) || flat.includes(form))
      .slice(0, 1)
      .map(
        ([how, form]) =>
          `${name} as ${how}: ${text.slice(Math.max(0, text.indexOf(form) - 60), text.indexOf(form) + 40)}`,
      ),
  );
}
