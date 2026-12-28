// Reads the recording while the browser writes it, and answers questions about it. The page stays quick, whatever a site does.
import { fromFiles } from './files.js';
import { unpackLater } from './platform.js';
import { Reader } from './reader.js';

let reader;
let session;
let told = '';
let pages = '';

// What an answer holds, in one word.
const WORDS = [[/javascript|ecmascript/, 'script'], [/css/, 'style'], [/^image/, 'image'], [/font/, 'font'], [/^(audio|video)/, 'media'], [/html/, 'page'], [/json/, 'JSON'], [/wasm/, 'WASM'], [/^text/, 'text']];
function kindOf(item) {
  const type = item.headers?.find(([k]) => k.toLowerCase() === 'content-type')?.[1];
  return type && (WORDS.find(([r]) => r.test(type))?.[1] ?? 'data');
}
// Only what a list needs. The reasons and callers of all events are twenty times as much as everything else together, so they are asked
// for when somebody looks at one item.
function brief({ sentHeaders, headers, why, stack, ...item }) {
  return item.kind === 'send' ? { ...item, holds: kindOf({ headers }) ?? item.type } : item;
}

let ended = false;
function tell({ state, items, more }) {
  // Nothing follows the last byte of a file, so what was waiting for more is decided now.
  if (state.file && !more && !ended) {
    ended = true;
    tell({ state, items: [...items, ...session.end()] });
    return;
  }
  for (let i = 0; i < items.length; i += 2000) postMessage({ items: items.slice(i, i + 2000).map(brief) });
  const list = [...session.pages.values()];
  const text = JSON.stringify(list);
  if (text !== pages) postMessage({ pages: list });
  pages = text;
  const { read, behind } = reader;
  const news = [read, behind, state.recording, state.temporary, state.front, state.rules, JSON.stringify([state.agents, state.claude])].join(' ');
  if (news !== told) postMessage({ state: { ...state, read, behind, problems: session.problems.slice(0, 50) } });
  told = news;
}

const text = bytes => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};
const SHOWN = 200_000;
const DUMPED = 16384; // Of what is not text
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const shown = bytes => ({ size: bytes.length, text: text(bytes.subarray(0, SHOWN)) ?? undefined, hex: hex(bytes.subarray(0, DUMPED)), cut: bytes.length > SHOWN });

const answers = {
  why: ({ id }) => ({ why: session.items[id - 1].why, stack: session.items[id - 1].stack }),
  // Everything the engine compiled for a page, without the texts. Brave's own scripts are not the site's.
  scripts: ({ page }) => session.scripts.filter(s => !s.world && !s.veiled && (!page || s.page === page)).map(({ id, url, kind, source, at, maker, failed }) => ({ id, url, kind: failed ? 'failed' : kind, size: source?.length, at, maker })),
  async script({ id }) {
    const { url, kind, source, line, column, at, maker, page } = session.scripts[id];
    const text = typeof source === 'string';
    const bytes = text ? new TextEncoder().encode(source) : source;
    const digest = bytes && globalThis.crypto?.subtle && new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return { url, kind, line, column, at, maker, page, size: source?.length, sha256: digest && hex(digest), ...(text ? { text: source.slice(0, SHOWN), cut: source.length > SHOWN } : bytes && { hex: hex(bytes.subarray(0, DUMPED)) }) };
  },
  mark: ({ id }) => ({ mark: session.raws.get(id)?.mark }),
  // The browser writes the answer into the recording, so it comes a moment after the question.
  async looked({ id }) {
    for (let tries = 0; tries < 50 && !session.looked.has(id); tries++) await new Promise(r => { setTimeout(r, 60); });
    return session.looked.get(id) ?? { error: 'no answer; the page goes on' };
  },
  code: ({ frame }) => session.code(frame),
  flows: ({ id }) => session.flows(id),
  left: ({ page }) => session.left(page),
  visit: ({ page }) => session.visit(page),
  async body({ id }) {
    const { sentHeaders, headers } = session.items[id - 1];
    const kept = session.bodies.get(id);
    if (!kept) return { sentHeaders, headers };
    const body = kept.packed ? await unpackLater(kept.packed, kept.body) : kept.body;
    return {
      sentHeaders, headers,
      ...(kept.upload.length && { upload: shown(kept.upload) }),
      ...(kept.body.length && { body: body ? shown(body) : { size: kept.body.length, packed: kept.packed } }),
      ...(kept.messages && { messages: kept.messages.slice(-200).map(m => ({ sent: m.sent, whole: m.whole, what: m.what, stream: m.stream, ...shown(m.bytes.subarray(0, 4000)), size: m.size ?? m.bytes.length })) }),
    };
  },
};
onmessage = async ({ data }) => {
  // The first message says what to read: files, or the session of this browser.
  if (data.begin) {
    reader = new Reader(data.files ? { ask: fromFiles(data.files) } : {});
    session = reader.session;
    // Not awaited: it goes on for as long as the page is open.
    reader.follow(tell, trouble => postMessage({ trouble }), data.files ? 5000 : 400);
    return;
  }
  let answer;
  try {
    answer = await answers[data.ask](data);
  } catch (e) {
    answer = { error: e.message };
  }
  postMessage({ answer, to: data.to });
};
