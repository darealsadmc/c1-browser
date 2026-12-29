// The verb that asks all kept recordings at once: which of them hold this text, and where. src/text-index.js keeps the
// texts; a recording that is new since the last question is added first.
import fs from 'node:fs';
import path from 'node:path';
import { DIGESTS } from './digests.js';
import { filesOf, openRecording, partsIn } from './opened.js';
import { LEAST, textsInStore, textsOf } from './recording-texts.js';
import { covers } from './sites.js';
import { TextIndex } from './text-index.js';
import { fromPage } from './untrusted.js';
import { OPENED } from './unwrap.js';
import { Wanted } from './wanted.js';

const PATIENCE = 10_000; // Milliseconds in which one question adds recordings to the index
const RECORDINGS = 20;
const PLACES = 5; // Of one recording
const ORDER = ['requests', 'readings', 'cookies', 'messages', 'code', 'wasm_calls'];

export function searchVerbs(store, { str, int, flag, open, hidden, secret }) {
  const index = new TextIndex(store);

  // What there is: name -> { stamp, started, instance, files }, the newest first.
  function recordings() {
    const stampOf = (files) => files.map((f) => fs.statSync(f)).map(({ size, mtimeMs }) => `${size}:${mtimeMs}`);
    const saved = store.all('SELECT id, url, started, ended FROM instances WHERE ended IS NOT NULL').map((row) => {
      const files = filesOf(store, row.id);
      return [String(row.id), { ...row, files, stamp: JSON.stringify([row.ended, ...stampOf(files)]) }];
    });
    const kept = [...partsIn(path.join(store.dir, 'recordings'))].map(([name, files]) => {
      const [, y, m, d, hour, minute, second] = /^(....)(..)(..)-(..)(..)(..)/.exec(name);
      const started = `${y}-${m}-${d}T${hour}:${minute}:${second}.000Z`;
      return [name, { started, files, stamp: JSON.stringify(stampOf(files)) }];
    });
    const all = [...saved, ...kept].sort(([, a], [, b]) => (a.started < b.started ? 1 : -1));
    return new Map(all);
  }
  const openName = () => {
    try {
      return open.running().name;
    } catch {
      return undefined; // The person has turned agents off there
    }
  };
  const textsIn = (name, { id, files }) =>
    id !== undefined && !files.length ? textsInStore(store, id) : textsOf(openRecording(store, name));

  // Adds what is missing, for a while. Gives how many are left.
  async function catchUp(all, step) {
    index.keepOnly(all);
    const known = index.known();
    const missing = [...all].filter(([name, { stamp }]) => known.get(name)?.stamp !== stamp);
    const end = Date.now() + PATIENCE;
    let done = 0;
    for (const [name, one] of missing) {
      if (done && Date.now() > end) break;
      step?.(done, missing.length, 'reading recordings that are new');
      try {
        index.add(name, one.stamp, await textsIn(name, one));
      } catch (e) {
        index.add(name, one.stamp, { failed: e.message });
      }
      done++;
    }
    return missing.length - done;
  }

  // One recording with the places that hold the text. Only a saved one shows what stands around it: the gate knows the
  // secrets of those, and would have to read a file whole for them.
  function rowOf(name, { id, url, started }, hits, limit) {
    const isSaved = id !== undefined;
    hits.sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || (a.event ?? 0) - (b.event ?? 0));
    const items = hits.slice(0, limit).map(({ isPrivate, near, how, times, ...place }) => ({
      ...place,
      ...(times > 1 && { times }),
      how,
      ...(isSaved && { near: fromPage('value', { text: isPrivate ? secret(near) : near }) }),
    }));
    return {
      recording: name,
      started,
      ...(isSaved && url && { data: fromPage('page', { url }) }),
      total: hits.reduce((n, h) => n + h.times, 0),
      items,
      ...(hits.length > limit && { more: `${hits.length - limit} more` }),
    };
  }

  async function search({ text, exact = false, limit = PLACES }, step) {
    const all = recordings();
    const live = openName();
    const isLive = all.delete(live);
    const left = await catchUp(all, step);
    const known = index.known();
    const names = new Map([...known].map(([name, { id }]) => [id, name]));
    const mayShow = ({ sites }) => !sites.some((site) => covers(hidden(), site));
    const held = [...known].filter(([, one]) => !mayShow(one));
    const failed = [...known.values()].filter((one) => one.failed);

    const wanted = await new Wanted(text, exact).prepare();
    const found = new Map();
    const test = (value, isBytes) => {
      if (!isBytes) return wanted.inValue(value);
      const [place] = wanted.placesInBytes(Buffer.from(value, 'latin1')).places;
      return place && { how: 'inside bytes', near: place.near };
    };
    index.search(wanted.spellings, test, ({ id, places, hit: { how, near } }) => {
      const name = names.get(id);
      if (!all.has(name) || !mayShow(known.get(name))) return;
      if (!found.has(name)) found.set(name, []);
      for (const place of places) found.get(name).push({ ...place, how, near });
    });

    const rows = [...all].filter(([name]) => found.has(name));
    const of = (n, what) => (n ? [`${n} ${what}`] : []);
    const missed = [
      ...of(left, 'recordings that are not read yet, so ask again'),
      ...of(held.length, 'recordings with a site the person has hidden, so use find'),
      ...of(failed.length, 'recordings that could not be read'),
      ...of(Number(isLive), 'recording that is being written, so use find with live'),
    ];
    return {
      total: rows.length,
      of: { recordings: all.size - left - held.length - failed.length },
      recordings: rows.slice(0, RECORDINGS).map(([name, one]) => rowOf(name, one, found.get(name), limit)),
      ...(rows.length > RECORDINGS && { more: `${rows.length - RECORDINGS} more` }),
      ...(missed.length && { not_searched: missed }),
      ...(!rows.length && {
        looked_for: `The text as it is and inside ${OPENED}; whole values also as ${DIGESTS}`,
      }),
    };
  }

  return {
    search: {
      about:
        'Which kept recordings hold a text: code, readings, requests, messages, cookies, also inside base64, JSON, gzip and the like, or as a digest. The first question after a new recording takes longer. find looks into one recording closely, and into the open browser.',
      args: ['text'],
      need: ['text'],
      props: {
        text: { ...str('What to look for'), minLength: LEAST },
        exact: flag('Tell upper and lower case apart'),
        limit: int(`Places of each recording, default ${PLACES}`, 1, 500),
      },
      async run(asked, step) {
        try {
          return await search(asked, step);
        } finally {
          index.close(); // Somebody may want to delete the file
        }
      },
    },
  };
}
