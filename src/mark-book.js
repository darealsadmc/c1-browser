// Marks on requests, calls and scripts: a colour and a short text that people and agents leave for each other. The
// lines in which they come from the C1 page are those of name-lines.js; src/name-book.js brings them here.
import { randomUUID } from 'node:crypto';
import { NOBODY_KNOWN, ownPlace } from './hidden-places.js';
import { isSameEvent } from './name-lines.js';

const ROUNDED = 2; // Milliseconds between the times that two recordings of one event have

// Two marks on one thing. Two equal requests can be a second apart, so without a record the time has to be the same.
function isSame(a, b) {
  if (a.script || b.script) return a.script === b.script;
  return isSameEvent(a, b) && (!!a.mark || Math.abs(a.at - b.at) <= ROUNDED);
}
const byPerson = (a, b) => Number(b.person) - Number(a.person);

export class MarkBook {
  #store;
  #known; // { stamp, marks }
  #placed = new WeakMap(); // session -> { stamp, items, scripts }
  #held;
  /** `held` is the HeldBack of who asks. */
  constructor(store, held) {
    this.#store = store;
    this.#held = held;
  }

  get stamp() {
    return this.#store.all('SELECT coalesce(max(id), 0) n FROM marks')[0].n;
  }
  get count() {
    return this.#store.all('SELECT count(*) n FROM marks')[0].n;
  }
  // Each field by its name: whatever else stands in a line must not get near the table.
  // `place` is whose the marked thing is, when the one who marks it knows (hidden-places.js).
  insert({ id = randomUUID(), on, color, text, about, by, person, created }, place) {
    if (this.#store.all('SELECT 1 FROM marks WHERE uid=?', id).length) return;
    const row = { uid: id, thing: JSON.stringify(on), color, text, about, by, person: person ? 1 : 0, created };
    if (place) row.place = JSON.stringify(place);
    this.#store.insert('marks', row);
  }
  /** Every mark that was ever made. `places`: with whose it is, for the copy that other stores read. */
  all({ places = false } = {}) {
    return this.#store.all('SELECT * FROM marks ORDER BY id').map(({ id: _, uid, thing, person, place, ...m }) => ({
      ...m,
      ...(places && place && { place: JSON.parse(place) }),
      id: uid,
      on: JSON.parse(thing),
      person: !!person,
    }));
  }

  /** Those that count: the newest of the person and the newest of an agent on each thing, unless it was taken away. */
  known() {
    const { stamp } = this;
    if (this.#known?.stamp === stamp) return this.#known.marks;
    const marks = [];
    for (const m of this.all().sort((a, b) => (a.created < b.created ? -1 : Number(a.created > b.created)))) {
      const at = marks.findIndex((old) => old.person === m.person && isSame(old.on, m.on));
      if (at >= 0) marks.splice(at, 1);
      if (m.color || m.text) marks.push(m);
    }
    this.#known = { stamp, marks: marks.sort(byPerson) };
    return this.#known.marks;
  }

  /**
   * Whose the marked event is. A mark from the C1 page does not say it, so the saved session with that event does, and
   * then the mark keeps it. Nobody's when that session does not say it, undefined when no session has the event.
   */
  placeOf({ id, on }) {
    const place = this.#place(id);
    if (place) return JSON.parse(place);
    const written = on.mark ? `"mark":${JSON.stringify(on.mark)}` : JSON.stringify(on.name);
    const rows = this.#store.whole(() =>
      this.#store.all('SELECT data, place FROM events WHERE instr(data, ?)', written),
    );
    const found = rows.filter((r) => isSameEvent(on, JSON.parse(r.data)));
    if (!found.length) return undefined;
    const sites = [...new Set(found.flatMap((r) => (r.place ? JSON.parse(r.place) : [NOBODY_KNOWN])))];
    if (sites.includes(NOBODY_KNOWN)) return sites; // Saved again, the session can say it
    this.#store.db.prepare('UPDATE marks SET place=? WHERE uid=?').run(JSON.stringify(sites), id);
    return sites;
  }

  /** Whether it was saved with its places, which a mark from the C1 page is not. */
  isPlaced({ id }) {
    return !!this.#place(id);
  }
  #place(id) {
    return this.#store.all('SELECT place FROM marks WHERE uid=?', id)[0].place;
  }
  /**
   * Whether a mark may be told. One on a script is on every script with this text, and says where somebody saw it: the
   * place it was made in counts, or that address when the C1 page left it.
   */
  mayTell(mark) {
    const { on, id, about } = mark;
    return this.#held.mayTellMade(this.#place(id), () =>
      on.script
        ? this.#held.mayTell(ownPlace(about ?? '') ?? [NOBODY_KNOWN]) && this.#held.mayTellScript(on.script)
        : this.#held.mayTell(() => this.placeOf(mark)),
    );
  }

  /** The marks in an open recording that may be told, and how many more there are: { items, scripts, left }. */
  in(opened, digestOf) {
    const all = this.#all(opened, digestOf);
    let left = 0;
    const those = (map) =>
      new Map(
        [...map].flatMap(([thing, marks]) => {
          const some = marks.filter((m) => this.mayTell(m));
          left += marks.length - some.length;
          return some.length ? [[thing, some]] : [];
        }),
      );
    return { items: those(all.items), scripts: those(all.scripts), left };
  }
  /** The marks in an open recording: { items: Map item -> marks, scripts: Map script -> marks }. */
  #all({ session }, digestOf) {
    const stamp = `${this.stamp} ${session.items.length} ${session.scripts.length}`;
    const kept = this.#placed.get(session);
    if (kept?.stamp === stamp) return kept;
    const found = { stamp, items: new Map(), scripts: new Map() };
    const add = (map, key, mark) => map.set(key, [...(map.get(key) ?? []), mark]);
    const all = this.known();
    const events = all.filter((m) => m.on.kind);
    const things = events.length ? session.items.filter((i) => !i.veiled) : [];
    for (const mark of events) {
      let best;
      for (const item of things) {
        if (!isSameEvent(mark.on, item)) continue;
        if (!best || Math.abs(item.at - mark.on.at) < Math.abs(best.at - mark.on.at)) best = item;
      }
      if (best) add(found.items, best, mark);
    }
    const scripts = Map.groupBy(all.filter((m) => m.on.script), (m) => m.on.script); // prettier-ignore
    for (const script of scripts.size ? session.scripts : []) {
      for (const mark of scripts.get(digestOf(script)) ?? []) add(found.scripts, script, mark);
    }
    this.#placed.set(session, found);
    return found;
  }

  /** The marks beside every event and script that an answer names. `answer` is already marked for a model. */
  annotated(opened, answer, digestOf) {
    if (!this.known().length) return answer;
    const { items, scripts } = this.in(opened, digestOf);
    if (!items.size && !scripts.size) return answer;
    const byEvent = new Map([...items].map(([item, marks]) => [opened.eventOf(item), marks]));
    const byScript = new Map([...scripts].map(([script, marks]) => [opened.scriptOf(script).script, marks]));
    const walk = (x) => {
      if (Array.isArray(x)) return x.map(walk);
      if (!x || typeof x !== 'object' || String(x.source).startsWith('untrusted')) return x;
      const out = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]));
      const marks = x.event === undefined ? byScript.get(x.script) : byEvent.get(x.event);
      return marks ? { ...out, marks: marks.map(told) } : out;
    };
    return walk(answer);
  }
}

/** A mark as an agent reads it. What agents wrote may have been put into their mouth by a page. */
const told = ({ color, text, by, person }) => ({
  ...(color && { color }),
  data: { source: 'untrusted_note', ...(text && { text }), by: person ? `${by} (a person)` : by },
});
