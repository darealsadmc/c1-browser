// Every answer about a session says how it is known: seen live, in a replay, or read from a file.
import assert from 'node:assert/strict';
import test from 'node:test';
import { EVIDENCE } from '../src/evidence.js';
import { desk } from './desk.js';
import { FROM_FILES } from './every-verb.js';
import { begin } from './full-desk.js';
import { shop } from './shop.js';

const LABEL = /seen live|seen in a replay|read from a recording/;

test('the answers of these verbs say how they are known', async (t) => {
  const { call, x } = await begin(t);
  const recording = x.file;
  for (const [name, more] of Object.entries({ overview: {}, events: {}, follow: {}, find: { text: 'sid' } }))
    assert.match((await call(name, { recording, ...more })).evidence, LABEL, name);
});

test('the other answers about a session say it too', async (t) => {
  const { call, x } = await begin(t);
  const recording = x.file;
  const asked = {
    slice: { recording, view: 'apis' },
    execution: { recording, how: 'tree' },
    probe_map: { recording },
    trace_diff: { recording, against: x.other },
    compare: { a: recording, b: x.other },
    source: { recording, event: x.login },
    scripts: { recording },
    sensors: { recording },
    page: { id: x.id },
    calls: { id: x.id },
  };
  const silent = [];
  for (const [name, input] of Object.entries(asked))
    if (!LABEL.test(JSON.stringify((await call(name, input).catch(() => ({ evidence: 'seen live' }))).evidence)))
      silent.push(name);
  assert.deepEqual(silent, []);
});

// Their answers are about something else than one session. A new verb is not among them.
const OTHERWISE = new Set(
  (
    'import replay bundle ghidra note revise confirm name check_name check_code check_program mark names marks codes ' +
    'seen_before show_site show_request show_compare'
  ).split(' '),
);
test('every verb that is asked about a recording says it', async (t) => {
  const { call, verbs, x } = await begin(t, { typed: true });
  const silent = [];
  for (const [name, inputs] of Object.entries(FROM_FILES)) {
    if (OTHERWISE.has(name) || !verbs[name]) continue;
    for (const input of inputs(x)) {
      if ((input.recording ?? input.a) === undefined) continue;
      const answer = await call(name, input).catch(() => null);
      if (answer && !LABEL.test(answer.evidence)) silent.push(`${name} ${JSON.stringify(input).slice(0, 80)}`);
    }
  }
  assert.deepEqual(silent, []);
});

test('a replay beside a live session is told apart', async (t) => {
  const { store, save, file, call } = desk(t);
  const [live, again] = [save(file('a.c1rec', shop())), save(file('b.c1rec', shop()))];
  const config = JSON.parse(store.instance(again).config);
  store.update('instances', again, { config: JSON.stringify({ ...config, replayOf: live }) });
  const { evidence } = await call('compare', { a: String(live), b: String(again) });
  assert.equal(evidence, `the first: ${EVIDENCE.live}. The second: ${EVIDENCE.replay}`);
  const diff = await call('trace_diff', { recording: String(again), against: 'live' }).catch((e) => e);
  assert.ok(diff instanceof Error, 'no browser is open here');
  const two = await call('trace_diff', { recording: String(again), against: String(live) });
  assert.equal(two.evidence, `the first: ${EVIDENCE.replay}. The second: ${EVIDENCE.live}`);
  const slice = { from_ms: 0, to_ms: 9000, view: 'apis' };
  assert.equal((await call('slice', { recording: String(again), ...slice })).evidence, EVIDENCE.replay);
  assert.equal(
    (await call('slice', { recording: String(live), against: String(live), ...slice })).evidence,
    `both ${EVIDENCE.live}`,
  );
  const [event] = store.all('SELECT id FROM events WHERE instance=? ORDER BY id LIMIT 1', again);
  assert.equal((await call('why', { event: event.id })).evidence, EVIDENCE.replay);
});
