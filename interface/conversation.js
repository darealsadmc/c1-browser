// What the agent inside has said so far, from its lines (docs/AGENTS.md, "The agent inside"). The browser keeps them,
// so a page that is opened again reads the same conversation from the beginning.
import { request } from './platform.js';

const ENDS = ['done', 'limit', 'stopped', 'failed'];

export class Conversation {
  /** { is: asked | thinks | said | step | waits | end, … } in their order. Entries change, but never move. */
  entries = [];
  /** The answer that is being written: { thinks, text } */
  live = null;
  isBusy = false;
  mayAct = false;
  models = null;
  providers = [];
  refused = '';
  spent = { read: 0, cached: 0, written: 0, cost: 0 };
  #steps = new Map(); // Number of a call -> its entry

  get model() {
    return this.models?.find((model) => model.is_used);
  }
  clear() {
    Object.assign(this, { entries: [], live: null, isBusy: false, refused: '' });
    this.spent = { read: 0, cached: 0, written: 0, cost: 0 };
    this.#steps.clear();
  }
  // What was thought stays as an entry once something else follows.
  #thought() {
    if (this.live?.thinks) this.entries.push({ is: 'thinks', text: this.live.thinks });
    if (this.live) this.live.thinks = '';
  }
  take(line) {
    const { is } = line;
    if (is !== 'refused') this.refused = '';
    if (is === 'asked') {
      this.entries.push({ is, text: line.text });
      this.isBusy = true;
    } else if (is === 'began') {
      this.mayAct = line.act;
      this.isBusy = false;
      if (this.entries.length) this.entries.push({ is: 'end', how: 'began' });
    } else if (is === 'new') {
      this.clear();
      this.mayAct = line.act;
    } else if (is === 'thinks' || is === 'part') {
      this.live ??= { thinks: '', text: '' };
      this.live[is === 'part' ? 'text' : 'thinks'] += line.text;
    } else if (is === 'said') {
      this.#thought();
      if (this.live) this.live.text = '';
      this.entries.push({ is, pieces: line.pieces });
    } else if (is === 'asks') {
      this.#thought();
      const step = { is: 'step', tool: line.tool, about: line.about };
      this.#steps.set(line.id, step);
      this.entries.push(step);
    } else if (is === 'got') {
      Object.assign(this.#steps.get(line.id) ?? {}, { ok: line.ok, letters: line.letters, ms: line.ms, why: line.why });
      this.#steps.delete(line.id);
    } else if (is === 'waits') {
      this.live = null; // It is asked again, and what was written so far does not count.
      this.entries.push({ is, why: line.why, seconds: line.seconds });
    } else if (ENDS.includes(is)) {
      this.#thought();
      this.live = null;
      this.isBusy = false;
      for (const name of Object.keys(this.spent)) this.spent[name] += line[name] ?? 0;
      this.entries.push({ ...line, is: 'end', how: is });
    } else if (is === 'models') {
      this.models = line.models;
      this.providers = line.providers;
    } else if (is === 'refused') this.refused = line.why;
  }
}

// A program that cannot start says why in words.
function lineOf(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { is: 'refused', why: text };
  }
}

/** One line for the agent. It can hold a key, so it does not go as an address. */
export function tell(line) {
  const text = JSON.stringify(line);
  if (globalThis.chrome?.send) globalThis.chrome.send('talk', [text]);
  else navigator.sendBeacon('talk', text); // The page without our browser, in the tests
}

const AGAIN = 3000; // Milliseconds until the browser is asked again after it gave no answer
/**
 * Hears what the agent says, for as long as the page is open. `heard(lines, isNew)` gets the lines, with isNew when
 * they begin from the start; `lost()` is called when the browser knows no agent.
 */
export async function listen({ heard, lost, ended }) {
  let next = 0;
  for (;;) {
    try {
      const answer = await request(`talk/${next}`);
      const lines = answer.lines.map(lineOf);
      heard(lines, answer.from !== next || next === 0);
      if (!answer.runs && answer.why) ended(answer.why);
      next = answer.next;
    } catch {
      lost();
      await new Promise((done) => setTimeout(done, AGAIN));
    }
  }
}
