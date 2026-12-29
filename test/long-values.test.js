// Values that differ only behind the part an event shows. Nothing may take them for the same.
import assert from 'node:assert/strict';
import test from 'node:test';
import { probesOf } from '../src/probes.js';
import { Session } from '../src/session.js';
import { surfacesOf } from '../src/surfaces.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

const LONG = 'x'.repeat(5000);
const [ONE, TWO] = [`${LONG}1`, `${LONG}2`];
const text = (value) => [{ value, kind: 'string' }];

// Two answers and two arguments of one line, and a request with the second answer.
function recorded() {
  const site = new Site();
  const line = site.script('https://cdn.example/a.js', 'function look() {}\nfunction send() {}');
  for (const value of [ONE, TWO]) site.read(line(1), 'Navigator', 'get userAgent', value);
  for (const value of [ONE, TWO])
    site.read(line(1), 'CanvasRenderingContext2D', 'measureText', 5, { args: text(value) });
  site.request(line(2), 'https://a.example/in', { method: 'POST', body: JSON.stringify({ v: TWO }) });
  return site.end();
}
const opened = () => {
  const session = new Session();
  session.feed(recorded());
  session.end();
  return session;
};
const idsOf = (session, name) => session.items.filter((i) => i.name === name).map((i) => i.id);

test('follow finds the second of two long answers and not the first', async () => {
  const session = opened();
  const [one, two] = idsOf(session, 'Navigator.userAgent');
  const [send] = session.items.filter((i) => i.kind === 'send');
  assert.deepEqual([...new Set((await session.readingsIn(send.id)).map((r) => r.from))], [two]);
  assert.equal((await session.flows(one)).into.length, 0);
  assert.equal((await session.flows(two)).into.length, 1);
});

test('identity counts two long answers as two', async (t) => {
  const { call, file } = desk(t);
  const { values } = await call('identity', { recording: file('a.c1rec', recorded()) });
  assert.deepEqual(
    values.items.filter((v) => v.api === 'Navigator.userAgent').map((v) => v.times),
    [1, 1],
  );
});

test('ask readers counts two long answers as two', async (t) => {
  const { call, file } = desk(t);
  const recording = file('a.c1rec', recorded());
  const { functions } = await call('ask', { recording, question: 'readers', text: 'userAgent' });
  assert.equal(functions.items[0].different_values, 2);
});

test('the Fingerprint view has a row for each long answer and each long argument', async () => {
  const session = opened();
  const { surfaces } = await surfacesOf(session, session.items);
  const rows = surfaces.flatMap((s) => s.questions);
  const agents = rows.filter((q) => q.name === 'Navigator.userAgent');
  assert.deepEqual(
    agents.map((q) => [q.calls, q.into.length]),
    [
      [1, 0],
      [1, 1],
    ],
  );
  assert.equal(rows.filter((q) => /measureText/.test(q.name)).length, 2);
});

test('probes counts two long answers as two', async () => {
  const session = opened();
  const { probes } = await probesOf(session, session.items);
  assert.equal(probes.find((p) => p.api === 'Navigator.userAgent').different, 2);
  const [one] = idsOf(session, 'Navigator.userAgent');
  session.raws.delete(one);
  const { probes: rest } = await probesOf(session, session.items);
  assert.equal(rest.find((p) => p.api === 'Navigator.userAgent').different, 1, 'nobody knows that it was another one');
});
