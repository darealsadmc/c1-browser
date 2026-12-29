// Requests without a script behind them: which file asked, and where in it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { addressesIn } from '../src/addresses.js';
import { askedBy } from '../src/asked-by.js';
import { Session } from '../src/session.js';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { HOME, Site } from './shop.js';

const HTML = [
  '<!doctype html><base href="/deep/">',
  '<script src="app.js?a=1&amp;b=2"></script>',
  '<img srcset="small.png 1x, big.png 2x">',
  '<link rel=stylesheet href=/main.css>',
].join('\n');
const CSS = '.a { color: red }\n.b { background: url("../dot.png") }';
const TO = 'https://shop.example';
const from = (dest, referrer = HOME) => `sec-fetch-dest: ${dest}\nsec-fetch-site: same-origin\nreferer: ${referrer}\n`;
const typed = (type, more = '') => `content-type: text/${type}\n${more}`;

function page({ words = '' } = {}) {
  const site = new Site();
  const outside = { headers: 'sec-fetch-dest: document\nsec-fetch-site: none\n' };
  const link = 'link: </early.js>; rel=preload\n';
  site.request(null, HOME, { answer: HTML + words, got: typed('html', link), ...outside });
  site.request(null, `${TO}/deep/app.js?a=1&b=2`, { headers: from('script') });
  site.request(null, `${TO}/deep/big.png`, { headers: from('image') });
  site.request(null, `${TO}/main.css`, { headers: from('style'), answer: CSS, got: typed('css') });
  site.request(null, `${TO}/dot.png`, { headers: from('image', `${TO}/main.css`) });
  site.request(null, `${TO}/early.js`, { headers: from('script') });
  site.request(null, `${TO}/nobody.png`, { headers: from('image') });
  const at = site.script(`${TO}/deep/app.js`, 'function post(){ fetch("https://api.example/in") }');
  const ask = 'access-control-request-method: POST\n';
  site.request(null, 'https://api.example/in', { method: 'OPTIONS', headers: ask });
  site.request(at(1), 'https://api.example/in', { method: 'POST' });
  return site.end();
}

test('each request names the file, the line and the column that asked for it', async () => {
  const session = new Session();
  session.feed(page());
  session.end();
  const steps = async (end) => {
    const item = session.items.find((i) => i.kind === 'send' && i.url.endsWith(end));
    const told = await askedBy(session, item);
    return told?.map((s) => [s.what, s.who?.line, s.who?.column].filter(Boolean).join(' '));
  };
  const start = 'no page asked for it: address bar, bookmark or another program';
  assert.deepEqual(await steps('/start'), [start]);
  assert.deepEqual(await steps('b=2'), ['the HTML asked for it 2 14', start]);
  assert.deepEqual(await steps('big.png'), ['the HTML asked for it 3 28', start]);
  assert.deepEqual(await steps('main.css'), ['the HTML asked for it 4 27', start]);
  const sheet = ['a style sheet asked for it 2 23', 'the HTML asked for it 4 27', start];
  assert.deepEqual(await steps('dot.png'), sheet);
  assert.deepEqual(await steps('early.js'), ['a header of the page asked for it', start]);
  assert.equal(await steps('nobody.png'), undefined, 'nothing is guessed');
  const [first, second] = await steps('/in');
  assert.equal(first, 'the browser asked first whether a request is allowed');
  assert.match(second, /^a script asked for it 1/);
});

test('addresses are found the way a browser reads them', () => {
  const list = (text, isStyle) => [...addressesIn(text, HOME, isStyle).keys()];
  assert.deepEqual(list('<p title="src=x"><img src=\'a b.png\'>'), [`${TO}/a%20b.png`]);
  assert.deepEqual(list('<a href=next>on</a><!-- <img src=no.png> --><IMG SRC=yes.png>'), [`${TO}/yes.png`]);
  assert.deepEqual(list('<script>"<img src=no.png>"</script><style>a{b:url(in.png)}</style>'), [`${TO}/in.png`]);
  assert.deepEqual(list('@import "one.css"; a{b:url(two.png)}', true), [`${TO}/one.css`, `${TO}/two.png`]);
  assert.deepEqual(list('<p>nothing here</p>'), []);
});

test('a page made to be slow is read in one go', () => {
  const start = performance.now();
  for (const part of ['<base ', '<img src="', '<!--', '<style>url(', "<a b='", '<script>', '&#x1']) {
    addressesIn(part.repeat(300000), HOME);
  }
  assert.ok(performance.now() - start < 5000, `${performance.now() - start} ms`);
});

test('an agent gets the same from why, with every word of the page marked', async (t) => {
  const { call, file } = desk(t, { typed: true, mask: true });
  const recording = file('page.c1rec', page({ words: `<img src="/${CANARY}.png">` }));
  const { requests } = await call('find', { recording, text: 'dot.png' });
  const event = requests.items.find((r) => /\/dot\.png"/.test(JSON.stringify(r))).event;
  const told = await call('why', { recording, event });
  assert.deepEqual(
    told.because.map((s) => s.what),
    [
      'a style sheet asked for it',
      'the HTML asked for it',
      'no page asked for it: address bar, bookmark or another program',
    ],
  );
  assert.deepEqual(outside(told).filter((s) => s.includes(CANARY)), []); // prettier-ignore
  assert.deepEqual(unknownFields(told), []);
});
