// The box that goes everywhere, with real keys: from any place, to everything it names.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { openRecording, the } from './hands.js';
import { AGENT, Site } from './shop.js';

const HOME = 'https://shop.example/';
const CODE = 'function _0x3c(q){ return fetch(q) }\nfunction other(){ return navigator.userAgent }\n';

function recording() {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}pack.js`, CODE);
  site.read(at(2), 'Navigator', 'get userAgent', AGENT);
  site.request(at(1), `${HOME}event`, { method: 'POST', body: '{"a":1}', answer: 'x' });
  site.cookie(at(1), 'visitor=abc; path=/');
  return site.end();
}

test('everything with a name is a few keys away, from every place', { skip, timeout: 120000 }, async (t) => {
  const { c1, click, menu, key, type, write } = await openRecording(t, recording(), 'Network');
  const text = (selector) => c1(`${the(selector)}?.innerText ?? ''`);
  const shows = (selector, pattern) => until(`${selector} ${pattern}`, () => text(selector), (s) => pattern.test(s)); // prettier-ignore
  const isOpen = () => c1(`document.getElementById('palette').open`);
  const chosen = () =>
    c1(`document.querySelector('#found [aria-selected="true"]')?.innerText.replace(/\\s+/g, ' ') ?? ''`);
  const goTo = async (words, row) => {
    await key('ctrl+k');
    await type(words);
    await until(`${words}: ${row}`, chosen, (s) => row.test(s));
    await key('Enter');
    assert.equal(await isOpen(), false);
  };
  await shows('#view', /event/);

  // From the filter field, where other keys only write.
  await click(the('#find'));
  await goTo('visitor', /^visitor .*shop\.example/);
  await shows('#detail h2', /visitor/);
  assert.equal(await c1(`document.getElementById('find').value`), '');

  // From the field of an open body to a script and its details.
  await click(the('#view .row', 'event'));
  await click(the('.code-find'));
  await goTo('pack.js', /^pack\.js/);
  await shows('#detail h2', /pack\.js/);
  await shows('#detail', /sha-256/);

  // To an API, and with the arrow to the second row and back.
  await goTo('useragent', /^Navigator\.userAgent/);
  await shows('#detail h2', /Navigator\.userAgent/);
  await key('ctrl+k');
  const first = await chosen();
  await key('ArrowDown');
  assert.notEqual(await chosen(), first);
  await key('ArrowUp');
  assert.equal(await chosen(), first);
  await key('Escape');
  assert.equal(await isOpen(), false);

  // Actions: what they do is done.
  await write(the('#find'), 'method:POST');
  await until('one row', () => c1(`document.querySelectorAll('#view .row').length`), (n) => n === 1); // prettier-ignore
  await goTo('clear filter', /^Clear filter and time/);
  await until('two rows', () => c1(`document.querySelectorAll('#view .row').length`), (n) => n === 2); // prettier-ignore
  const hasNavigator = () => c1(`!document.getElementById('nav').hidden`);
  const before = await hasNavigator();
  await goTo('navigator b', /^Navigator b/);
  assert.equal(await hasNavigator(), !before);

  // A name somebody gives is found, also in a view that knows nothing of the code.
  await goTo('_0x3c', /^_0x3c pack\.js/);
  await shows('#view .lines', /_0x3c/);
  await menu(the('#view .line', '_0x3c'), { word: '_0x3c' });
  await write(the('.name-menu .name'), 'sendEvent');
  await key('Enter');
  await shows('#view .lines', /function sendEvent/);
  await key('Escape');
  await goTo('Agents', /^Agents/);
  await until('the view', () => c1('location.hash'), (h) => h === '#Agents'); // prettier-ignore
  await goTo('sendevent', /^sendEvent _0x3c pack\.js/);
  await until('the code', () => c1('location.hash'), (h) => h === '#Code'); // prettier-ignore
  await shows('#view .line[aria-selected="true"]', /function sendEvent/);
});
