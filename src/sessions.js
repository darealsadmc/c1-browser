// Saved sessions can run again offline. A recording that is only a file, or the browser that is open now, gets a saved
// session of its own in a store of its own, which is removed at the end. So every tool can be asked about any recording.
import fs from 'node:fs';
import { borrow } from './stepper.js';

const SCRIPT_IN = /^(.+):(\d+)(:all)?$/;
export const isSaved = (recording) => /^\d+$/.test(String(recording));

export class Sessions {
  #store;
  #open;
  #held;
  #borrowed = null; // { key, store, id } of the last one. They can be large.
  /** `held` is a HeldBack: a replay does everything the page did, so it cannot leave a site out. */
  constructor(store, open, held) {
    this.#store = store;
    this.#held = held;
    this.#open = open;
  }

  /** { store, id } of a session that can be replayed. `recording` is whatever tools take under that name. */
  of(recording) {
    if (isSaved(recording)) return { store: this.#store, id: this.#held.session(Number(recording)).id };
    const { session, files } = this.#open(recording);
    if (session.items.some((i) => i.veiled)) {
      throw new Error('This recording holds sites the person has hidden from agents, so it cannot be replayed');
    }
    const key = JSON.stringify(files.map((f) => [f, fs.statSync(f).size]));
    if (this.#borrowed?.key !== key) {
      this.end();
      this.#borrowed = { key, ...borrow(files) };
    }
    return this.#borrowed;
  }

  /** The same with the script that has this number in the recording, as `row` of that store. */
  script(recording, number) {
    const { store, id } = this.of(recording);
    if (isSaved(recording)) return { store, id, row: number };
    const rows = store.all('SELECT id FROM scripts WHERE instance=? ORDER BY id', id);
    const row = rows[number - 1]?.id;
    if (row === undefined) throw new Error(`This recording has ${rows.length} scripts, and no script ${number}`);
    return { store, id, row };
  }

  /** For src/vm-recording.js: "RECORDING:SCRIPT" as { store, name }, the name being one that store knows. */
  resolve = (name) => {
    const [, recording, script, all = ''] = SCRIPT_IN.exec(name) ?? [];
    if (script === undefined) return { store: this.#store, name };
    if (isSaved(recording)) return { store: this.of(recording).store, name };
    const { store, id, row } = this.script(recording, Number(script));
    return { store, name: `${id}:${row}${all}` };
  };

  end() {
    this.#borrowed?.store.remove();
    this.#borrowed = null;
  }
}
