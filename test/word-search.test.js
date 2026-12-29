// A word or a pattern in everything that a row says: the quick way has to give what looking at each whole text gives.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { fileOf, givenTo, opOf, setGiven, targetOf, valueOf } = await pageModule('format.js');
const { filterOf } = await pageModule('filter.js');
const { forgetEvents, knowEvents } = await pageModule('event-groups.js');

const textOf = (i) => {
  const names = [i.who?.fn, i.who?.range && givenTo(i.who.script, i.who.range[0])];
  const all = [
    opOf(i),
    targetOf(i),
    valueOf(i),
    ...names,
    i.who && fileOf(i.who),
    i.who?.url,
    i.url,
    i.group,
    i.domain,
  ];
  return all.filter(Boolean).join('\n').toLowerCase();
};
const who = (n) => [undefined, { url: 'https://a.example/Main.js', script: 1, fn: 'readAll', range: [n, 90], line: n }, { url: '', script: 2, line: 1 }][n % 3]; // prettier-ignore
const itemsOf = (count) =>
  Array.from({ length: count }, (_, n) => {
    const id = n + 1;
    if (n % 7 === 0)
      return { id, kind: 'send', method: 'POST', url: `https://b.example/In${n % 5}?Q=${n}`, who: who(n) };
    if (n % 11 === 0) return { id, kind: 'store', name: `sid${n % 4}`, domain: 'b.example', removes: n % 2 === 0 };
    const name = ['Navigator.userAgent', 'HTMLCanvasElement.toDataURL', 'listener for click'][n % 3];
    const value = [undefined, 'Canvas text', `"Word ${n}"`, '', 0][n % 5];
    return { id, kind: 'take', how: n % 3 === 2 ? 'added a' : 'read', name, value, group: 'Canvas', who: who(n) };
  });
const QUERIES = ['canvas', 'WORD', 'main.js', 'get', 'q=4', 'sid', 'renamed', '0', 'nothing-like-this', 'example'];
const PATTERNS = [
  'canvas|word',
  '^get',
  '\\d+"$',
  'word \\d+',
  'a.e',
  'click\\W',
  '[^a-z]main',
  '\\bword\\b',
  '(?<!s)id',
  'x\\s',
  'a$',
];

function compare(items) {
  for (const word of QUERIES) {
    const fits = filterOf(word);
    const wanted = items.filter((i) => textOf(i).includes(word.toLowerCase()));
    assert.deepEqual(items.filter((i) => fits(i)), wanted, word); // prettier-ignore
  }
  for (const pattern of PATTERNS) {
    const fits = filterOf(`/${pattern}/`);
    const wanted = items.filter((i) => new RegExp(pattern, 'i').test(textOf(i)));
    assert.deepEqual(items.filter((i) => fits(i)), wanted, pattern); // prettier-ignore
  }
}

for (const areReplaced of [true, false])
  test(`the same events fit, ${areReplaced ? 'in the page' : 'in the worker'}`, () => {
    forgetEvents({ areReplaced });
    const items = itemsOf(900);
    knowEvents(items);
    compare(items);
  });

test('an event that changed is looked at again', () => {
  const [item] = itemsOf(2).slice(1);
  forgetEvents({ areReplaced: true });
  const fits = filterOf('later');
  assert.equal(fits(item), false);
  assert.equal(fits({ ...item, name: 'Later.now' }), true, 'another object in the page');
  forgetEvents({ areReplaced: false });
  assert.equal(fits(item), false);
  item.name = 'Later.now';
  assert.equal(fits(item), true, 'the same object in the worker');
});

test('a name that somebody gives is found at once, also with a filter that was made before', (t) => {
  t.after(() => setGiven([]));
  const items = itemsOf(300);
  forgetEvents({ areReplaced: true });
  const fits = filterOf('renamed');
  assert.equal(items.filter((i) => fits(i)).length, 0);
  setGiven([{ script: 1, start: 1, name: 'renamedByMe' }]);
  assert.ok(items.filter((i) => fits(i)).length > 0);
  compare(items);
});

test('the search can ask with a word whether a script fits', () => {
  const script = {
    kind: 'code',
    url: 'https://a.example/canvas.js',
    who: { url: 'https://a.example/canvas.js', script: 4 },
  };
  assert.equal(filterOf('canvas')(script), true);
  assert.equal(filterOf('/webgl/')(script), false);
});
