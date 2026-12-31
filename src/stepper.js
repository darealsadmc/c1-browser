// Stands at any recorded call of a page, in a replay: the variables there, the next call, the one before.
// docs/STEPPING.md is the contract with the engine. A replay computes the same every time, so going back is running
// again to an earlier place.
import fs from 'node:fs';
import { plainName, spokenName } from './answers.js';
import { capture } from './capture.js';
import { channel, readRights } from './channel.js';
import { importRecording } from './import.js';
import { filesOf } from './opened.js';
import { recordAt } from './record-at.js';
import { copyToReplay, readRun, tapeOf } from './replay.js';
import { Session } from './session.js';
import { Store } from './store.js';
import { readTapes } from './tape.js';

const LOOK = 30; // How often the growing recording is read, in ms
const WAIT = 20; // Seconds
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The tape of a session that holds every answer. Without that a place in it means nothing. `place` of each says whose
// it is, see hidden-places.js; sessions of earlier versions do not have it.
export function tapesOf(store, id) {
  const config = tapeOf(store, store.instance(id));
  if (!config.tape || !config.exact)
    throw new Error(`Session ${id} does not hold every answer its page was given. Record it with the C1 browser`);
  const { tape_places: places = [] } = config;
  return readTapes(store.get(config.tape)).map((tape, i) => ({ ...tape, place: places[i] }));
}

const callsOf = (runs) => Math.max(...runs.map((r) => r.first + r.count));

// The full place for what somebody asked: names may be written as events show them, and one page needs no number.
export function placeIn(tapes, { page, api, call = 1 }) {
  const having = tapes.flatMap((tape, i) => {
    const name = [...tape.apis.keys()].find((n) => plainName(n) === plainName(api));
    return name && (page === undefined || page === i + 1)
      ? [{ tape: i + 1, api: name, total: callsOf(tape.apis.get(name)) }]
      : [];
  });
  if (!having.length) throw new Error(`${page ? `Page ${page}` : 'The recording'} never asked ${api}; see calls`);
  const [found] = having;
  if (having.length > 1)
    throw new Error(`Pages ${having.map((h) => h.tape).join(', ')} asked ${found.api}: say which page`);
  if (call > found.total) throw new Error(`${found.api} was asked ${found.total} times there`);
  return { tape: found.tape, api: found.api, call: call - 1 };
}

// The place of a recorded call. `mark` is the process, stream and sequence of its record.
export function placeOfMark(store, id, tapes, mark) {
  const files = filesOf(store, id);
  const record = files.length ? recordAt(files, mark) : null;
  const { api, name, call } = record?.fields ?? {};
  if (record?.kind !== 'ApiCall' || call === undefined)
    throw new Error('This event has no numbered call; choose one from calls');
  const { realms = readRun(files).realms.map((r) => [r.process, r.stream, r.realm]) } = tapeOf(
    store,
    store.instance(id),
  );
  const page = realms.findIndex((r) => r.join() === [record.process, record.stream, record.realm].join()) + 1;
  if (!page) throw new Error('The page of this event asked for nothing that a replay can give back');
  return placeIn(tapes, { page, api: api && api !== name ? `${api}.${name}` : name, call: call + 1 });
}

// A recording that is not saved, such as the one of the open browser, in a store of its own: { store, id }.
export function borrow(files) {
  const store = Store.temporary();
  try {
    return { store, id: importRecording(store, files) };
  } catch (e) {
    store.remove();
    throw e;
  }
}

// One replay in a browser of its own, with a store of its own that is removed afterwards.
export async function replayRun(store, id, { stop, visible = false }) {
  const room = Store.temporary();
  const copy = copyToReplay(store, id, room);
  const files = {
    'C1 rules.json': JSON.stringify({ watch: [], stop }),
    'C1 agents.json': JSON.stringify({ level: 'act', sites: [], hidden: [] }),
  };
  let leave;
  let done;
  const begun = new Promise((ready, failed) => {
    const steer = (run) =>
      new Promise((left) => {
        leave = left;
        ready(run);
      });
    done = capture(room, copy.url, { headless: !visible, replay: copy, files, steer });
    done.catch(failed);
  });
  done.catch(() => {}).finally(() => room.remove());
  const { record, profile, closed, cdp } = await begun;
  if (visible) cdp.send('Target.createTarget', { url: 'chrome://c1/#Trace', background: true }).catch(() => {});
  const control = channel({ rights: () => readRights(profile) });
  let at = 0;
  return {
    order: async (name, what) => (await control()).order(name, what),
    // What was recorded since the last time.
    read() {
      const file = fs.openSync(record);
      try {
        const bytes = Buffer.alloc(fs.fstatSync(file).size - at);
        at += fs.readSync(file, bytes, 0, bytes.length, at);
        return bytes;
      } finally {
        fs.closeSync(file);
      }
    },
    closed,
    async close() {
      leave();
      await done.catch(() => {});
    },
  };
}

export class Stepper {
  #begin;
  #run = null;
  #session = null;
  #gone = false;
  #pause = null;
  #looks = 0;
  #visible = false;

  // `begin({ stop, visible })` starts a replay.
  constructor(begin) {
    this.#begin = begin;
  }

  // Where it stands, or null while it runs.
  get pause() {
    return this.#pause;
  }

  // When the browser of the replay is gone.
  get closed() {
    return this.#run?.closed ?? Promise.resolve();
  }

  async go(place, { seconds, visible = this.#visible } = {}) {
    await this.close();
    this.#visible = visible;
    this.#session = new Session();
    this.#gone = false;
    const run = await this.#begin({ stop: [{ name: spokenName(place.api), ...place }], visible });
    this.#run = run;
    run.closed.then(() => {
      if (this.#run === run) this.#gone = true;
    });
    return this.wait(seconds);
  }

  // Until it stands still. Null when it still runs after that time.
  async wait(seconds = WAIT) {
    this.#running();
    return this.#until(() => this.#pause, seconds);
  }
  async on(seconds) {
    return this.#leave('continue', seconds);
  }
  async next(seconds) {
    return this.#leave('next', seconds);
  }
  // To the call the same thread made before this one.
  async back(options) {
    const { before } = this.#still();
    if (!before) throw new Error('This is the first recorded call of this thread');
    return this.go(before, options);
  }

  // `fn` is the function counted from the innermost, `names` lead from one of its variables inwards.
  async look(fn, names) {
    const { pid } = this.#still();
    const id = ++this.#looks;
    await this.#run.order('look', JSON.stringify({ pid, id, path: [fn, ...names] }));
    const answer = await this.#until(() => this.#session.looked.get(id), 5);
    if (!answer) throw new Error('The browser did not say what is in it');
    return answer;
  }

  async close() {
    const run = this.#run;
    this.#run = null;
    this.#pause = null;
    if (run) await run.close();
  }

  #running() {
    if (!this.#run) throw new Error('No replay is open; go to a call first');
    if (this.#gone) throw new Error('The replay was closed; go to a call again');
  }
  #still() {
    this.#running();
    if (!this.#pause) throw new Error('The page is running and does not stand at a call');
    return this.#pause;
  }
  async #leave(order, seconds) {
    const { pid } = this.#still();
    this.#pause = null;
    await this.#run.order(order, pid);
    return this.wait(seconds);
  }
  async #until(found, seconds) {
    const end = Date.now() + seconds * 1000;
    for (;;) {
      this.#feed();
      const got = found();
      if (got) return got;
      if (Date.now() > end) return null;
      this.#running();
      await sleep(LOOK);
    }
  }
  #feed() {
    const bytes = this.#run.read();
    if (!bytes.length) return;
    for (const item of this.#session.feed(bytes)) {
      if (item.kind !== 'pause') continue;
      if (!item.over) this.#pause = item;
      else if (this.#pause?.id === item.id) this.#pause = null;
    }
  }
}
