// Which event a reading in a payload is: of several calls of one API the one that gave the value the code used.
import assert from 'node:assert/strict';
import test from 'node:test';
import { eventOf } from '../src/payload-verbs.js';
import { Session } from '../src/session.js';
import { Site } from './shop.js';

const NONE = Buffer.alloc(0); // As the browser writes everything that is no text and no number
const ANSWERS = [['', 'string'], [NONE, 'null'], [0, 'boolean'], [0, undefined], [1, 'boolean'], ['x', 'string'], [NONE, 'undefined'], ['1', 'string'], ['true', 'string'], ['0', 'string'], ['null', 'string']]; // prettier-ignore
const VALUES = ['', null, false, 0, true, 'x', undefined, '1', 'true', '0', 'null'];

test('a flag, null and an empty text are told apart', () => {
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'function look(){return 1}');
  for (const [n, [value, kind]] of ANSWERS.entries())
    site.read(at(1), 'Storage', 'get', value, { kind, args: [{ value: `${n}`, kind: 'string' }] });
  const session = new Session();
  session.feed(site.end());
  session.end();
  const all = session.items.filter((i) => i.name === 'Storage.get');
  assert.equal(all.length, ANSWERS.length);
  const opened = { session, eventOf: (item) => all.indexOf(item) };
  const found = VALUES.map((v) => eventOf(opened, 'Storage.get', all[0], [], [v]));
  assert.deepEqual(found, [...VALUES.keys()]);
});
