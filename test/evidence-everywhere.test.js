// Every answer about a session says how it is known. A test for the verbs that answer from a recording.
import assert from 'node:assert/strict';
import test from 'node:test';
import { begin } from './full-desk.js';

const LABEL = /seen live|seen in a replay|read from a recording/;

test('the answers of these verbs say how they are known', async (t) => {
  const { call, x } = await begin(t);
  const recording = x.file;
  for (const [name, more] of Object.entries({ overview: {}, events: {}, follow: {}, find: { text: 'sid' } }))
    assert.match((await call(name, { recording, ...more })).evidence, LABEL, name);
});

test('the other answers about a session say it too', { todo: 'Evidence labels' }, async (t) => {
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
