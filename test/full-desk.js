// A store with everything in it that a verb can be asked about: a visit as a file, saved twice and in the open browser,
// two captures, the text of a page, and a note. For tests that call every verb of test/every-verb.js.
import assert from 'node:assert/strict';
import path from 'node:path';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { planted, SECRETS } from './planted.js';
import { HOME, shop } from './shop.js';

// The text of the page, read by the browser.
const pageText = (store) => {
  const visible = [{ text: `Signed in with ${SECRETS.stored}` }];
  const hidden = [{ at: 'p', why: 'hidden', text: SECRETS.set }];
  const attributes = [{ on: 'input', name: 'value', text: SECRETS.password }];
  const text = {
    frames: [{ url: HOME }],
    visible,
    hidden,
    comments: [{ text: SECRETS.cookie }],
    attributes,
    invisible_characters: 0,
  };
  return store.put(Buffer.from(JSON.stringify(text)));
};
// A session made with capture, which diff can compare.
const captured = (store, n) => {
  const place = JSON.stringify([new URL(HOME).host]);
  const made = { label: 'made', url: HOME, started: '', ended: '2027', config: '{}', places: place };
  const id = store.insert('instances', made);
  const headers = JSON.stringify({
    cookie: `sid=${SECRETS.cookie}`,
    'x-auth-token': SECRETS.token_header,
    'x-n': String(n),
  });
  const body = store.put(Buffer.from(JSON.stringify({ password: SECRETS.password, n, note: SECRETS.stored })));
  const url = `${HOME}?t=${SECRETS.set}${n}`;
  store.insert('requests', {
    instance: id,
    place,
    url,
    method: 'POST',
    req_headers: headers,
    resp_headers: '{}',
    req_body: body,
  });
  return id;
};
// A program that came with a bundle, for the first script of a session.
function keepProgram(store, instance) {
  const [{ hash }] = store.all('SELECT hash FROM scripts WHERE instance=? ORDER BY id LIMIT 1', instance);
  const program = { script: hash, start: 0, runs: [[['0', 'push', SECRETS.cookie, `push ${SECRETS.cookie}`]]] };
  const kept = store.put(Buffer.from(JSON.stringify(program)));
  store.insert('programs', { instance, script: hash, start: 0, program: kept });
}
const numbers = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** `bytes` is the recording; the other one is an ordinary visit. */
export async function begin(t, options, bytes = planted()) {
  const all = desk(t, options);
  const { store, dir, save, file } = all;
  const [first, other] = [file('visit.c1rec', bytes), file('other.c1rec', shop())];
  const [id, second] = [save(first), save(first)];
  new OpenBrowser(path.join(dir, 'data/profile')).write(bytes);
  store.insert('texts', {
    instance: id,
    place: JSON.stringify([new URL(HOME).host]),
    target: 'FRAME1',
    url: HOME,
    title: 'Shop',
    moment: 'at the end',
    taken: '',
    hash: pageText(store),
  });
  keepProgram(store, id);
  const { call, verbs } = harness(store, { mask: false });
  const { events } = await call('events', { recording: first, limit: 500 });
  const numbersOf = async (kind) =>
    (await call('events', { recording: first, kind, limit: 500 })).events.map((e) => e.event);
  const saved = (await call('events', { id, limit: 500 })).events;
  const { requests, scripts } = await call('show', { id });
  const x = {
    id,
    second,
    file: first,
    other,
    events: events.map((e) => e.event),
    savedEvents: saved.map((e) => e.event),
    sends: await numbersOf('send'),
    reads: await numbersOf('take'),
    captures: [captured(store, 1), captured(store, 2)],
    login: events.find((e) => JSON.stringify(e).includes('/login')).event,
    savedLogin: saved.find((e) => JSON.stringify(e).includes('/login')).event,
    requests: requests.map((r) => r.id),
    hashes: [
      ...new Set(
        [...requests.flatMap((r) => [r.req_body, r.resp_body]), ...scripts.map((s) => s.hash)].filter(Boolean),
      ),
    ],
    scripts: numbers(1, scripts.length),
    guesses: Object.values(SECRETS),
    note: (await call('note', { target: 'shop', text: 'a beginning' })).id,
    views: verbs.slice.props.view.enum,
    ways: verbs.execution.props.how.enum,
  };
  return { ...all, x, verbs };
}

// What a call gives whoever asked: the answer, or the words of the error.
export const saidBy = async (call, name, input) => {
  const steps = [];
  const told = await call(name, input, (...step) => steps.push(step)).catch((e) => {
    assert.equal(e.constructor, Error, `${name} ${JSON.stringify(input)}: ${e.stack}`); // Anything else is a mistake of ours.
    return { error: e.message };
  });
  return { told, text: JSON.stringify([told, steps]) };
};
