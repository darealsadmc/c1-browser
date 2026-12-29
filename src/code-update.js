// Kept code failed on a newer recording. What is different there: the form of the payload, and the scripts that sent
// it. Reads only what a saved session has, so it takes no replay.
import { callersOf } from './overview.js';
import { shapeOf } from './variants.js';

const LETTERS = {
  hex: /^[\da-f]*$/i,
  digits: /^\d*$/,
  base64: /^[A-Za-z\d+/]*={0,2}$/,
  base64url: /^[\w-]*={0,2}$/,
  json: /^\s*[[{][^]*[\]}]\s*$/,
};
const LONGEST_START = 40;
const MOST = 10;

const textOf = (input) => (typeof input === 'string' ? input : input['\0bytes']);
function commonStart(texts) {
  let [start] = texts;
  for (const text of texts) while (!text.startsWith(start)) start = start.slice(0, -1);
  return start.slice(0, LONGEST_START);
}

/** What these payloads have in common: { letters, shortest, longest, begins }. */
export function formOf(inputs) {
  const texts = inputs.map(textOf);
  const isText = inputs.every((x) => typeof x === 'string');
  const letters = Object.keys(LETTERS).find((name) => texts.every((text) => LETTERS[name].test(text)));
  const sizes = texts.map((t) => t.length);
  return {
    letters: isText ? (letters ?? 'other') : 'bytes',
    shortest: Math.min(...sizes),
    longest: Math.max(...sizes),
    begins: commonStart(texts),
  };
}

const nameOf = (url) => {
  const { host, pathname } = URL.parse(url ?? '') ?? {};
  return host ? `${host}${pathname}` : '';
};
// The scripts that asked for a request, the one that called the browser first: [{ id, url, hash }]
function scriptsBehind(store, { recording, request }) {
  const sql = "SELECT data FROM events WHERE instance=? AND json_extract(data, '$.request')=? LIMIT 1";
  const [row] = store.all(sql, Number(recording), request);
  const ids = row ? callersOf(JSON.parse(row.data)).map((w) => w.script) : [];
  return [...new Set(ids)].flatMap((id) => store.all('SELECT id, url, hash FROM scripts WHERE id=?', id ?? -1));
}

/**
 * `good` and `bad` are { recording, request } of saved sessions.
 * Gives [{ was, now, change }]: the scripts behind both requests, `change` being same, text (only names, numbers or
 * texts differ), code, new or gone.
 */
export function scriptChanges(store, good, bad) {
  const [before, after] = [good, bad].map((c) => scriptsBehind(store, c));
  const left = [...before];
  const take = (isIt) => {
    const at = left.findIndex(isIt);
    return at < 0 ? undefined : left.splice(at, 1)[0];
  };
  const shape = (s) => shapeOf(store.get(s.hash).toString());
  const pairs = after.map((now) => ({
    now,
    was: take((s) => s.hash === now.hash) ?? take((s) => nameOf(s.url) === nameOf(now.url)),
  }));
  for (const pair of pairs) pair.was ??= take((s) => shape(s) === shape(pair.now));
  const changeOf = ({ was, now }) => {
    if (!was) return 'new';
    if (was.hash === now.hash) return 'same';
    return shape(was) === shape(now) ? 'text' : 'code';
  };
  const all = [...pairs.map((p) => ({ ...p, change: changeOf(p) })), ...left.map((was) => ({ was, change: 'gone' }))];
  return all.slice(0, MOST);
}
