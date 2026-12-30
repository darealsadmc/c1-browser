// Not a test: a small site on this computer that is visited and then replayed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ANSWER } from '../src/answers.js';
import { capture } from '../src/capture.js';
import { knowsParser } from '../src/order.js';
import { tell } from '../src/replay.js';
import { Store } from '../src/store.js';
import { makeTapes, readTapes } from '../src/tape.js';

const SEND = `const out = {}; const send = (to = '') => fetch(to + '/result', { method: 'POST', mode: 'no-cors', body: JSON.stringify(out) });`;
export const page = (code, body = '') =>
  `<!doctype html><title>parser</title><body><script>${SEND}
${code}</script>${body}`;

// `answers`: path -> (request, response) => ... Gives a function that visits the page, or replays such a visit.
export async function site(t, body, answers = {}) {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/plain');
    const answer = answers[q.url.replace(/[\d?].*$/, '')];
    if (answer) answer(q, r);
    else r.end(q.url === '/' ? body : 'ok');
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const store = new Store(dir);
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return async (replay, take = capture) => {
    const began = Date.now();
    const options = { headless: true, idle: 1500, timeout: 25000, replay };
    const id = await take(store, `http://127.0.0.1:${server.address().port}/`, options);
    const took = Date.now() - began;
    const [r] = store.all("SELECT req_body FROM requests WHERE instance=? AND method='POST'", id);
    assert.ok(r, 'the page sent its result');
    const config = JSON.parse(store.instance(id).config);
    const threads = config.order ? JSON.parse(store.get(config.order)) : [];
    const turns = threads.flatMap((thread) => thread.turns.map(([what]) => what));
    return { id, took, store, config, threads, turns, given: JSON.parse(store.get(r.req_body)) };
  };
}
export const old = (t, { threads }) => {
  if (knowsParser(threads)) return false;
  t.skip('this browser does not write down where the parser stops');
  return true;
};
export const isWhole = ({ config }) =>
  assert.ok(
    config.replay.order.every((o) => !o.expected && !o.got),
    tell(config.replay).join('\n'),
  );

// The page of `first` is told another number of processors in its next replay.
export function tellOther({ id, store, config }, cores) {
  let changed = 0;
  const tape = makeTapes(readTapes(store.get(config.tape)), (run) => {
    if (run.api !== 'Navigator.get hardwareConcurrency') return run;
    changed++;
    return { ...run, kind: ANSWER.number, number: cores, text: undefined };
  });
  assert.ok(changed, 'the page asked');
  store.update('instances', id, { config: JSON.stringify({ ...config, tape: store.put(tape) }) });
  return store.instance(id);
}
