// The marks on events and scripts: a colour and a short text, from a person or an agent. The lines they come from are
// in name-lines.js. Runs in the C1 page as well.
import { isSameEvent, markedAs } from './name-lines.js';

const inTime = (a, b) => (`${a.created} ${a.id}` < `${b.created} ${b.id}` ? -1 : 1);
const put = (map, key, mark) => map.set(key, [...(map.get(key) ?? []), mark]);
const looksOf = ({ kind, name }) => `${kind} ${name}`;

// The newest of a person and the newest of an agent, the person's first. An empty one was taken away.
function counting(list = []) {
  const newest = (isPerson) => list.toSorted(inTime).findLast((m) => m.person === isPerson);
  return [newest(true), newest(false)].filter((m) => m && (m.color || m.text));
}

/** What a filter searches: colour and text of each mark. */
export const wordsOf = (marks) => marks.map(({ color, text }) => `${color} ${text}`.trim()).join('\n');

export class KnownMarks {
  #records = new Map(); // process, stream, sequence -> marks
  #looks = new Map(); // kind and name -> marks on events without a record
  #scripts = new Map(); // digest of the text -> marks
  #places = new Map(); // mark -> { id, far }: the event it stands on
  #events; // id -> marks
  constructor(marks = []) {
    for (const m of marks) {
      if (m.on.script) put(this.#scripts, m.on.script, m);
      else if (m.on.mark) put(this.#records, `${m.on.mark}`, m);
      else put(this.#looks, looksOf(m.on), m);
    }
  }
  get hasScripts() {
    return this.#scripts.size > 0;
  }

  /** Looks at more events of the recording, or at some of them again. Says whether a mark stands on one of them. */
  add(items) {
    if (!this.#records.size && !this.#looks.size) return false;
    let isFound = false;
    for (const item of items) {
      const near = item.mark
        ? this.#records.get(`${item.mark}`)
        : this.#looks.size && this.#looks.get(looksOf(markedAs(item)));
      for (const m of near || []) {
        const far = Math.abs(m.on.at - item.at);
        const now = this.#places.get(m);
        if (!isSameEvent(m.on, item) || (now && now.id !== item.id && now.far <= far)) continue;
        this.#places.set(m, { id: item.id, far });
        this.#events = undefined;
        isFound = true;
      }
    }
    return isFound;
  }

  #byEvent() {
    if (this.#events) return this.#events;
    const all = Map.groupBy(this.#places.keys(), (m) => this.#places.get(m).id);
    this.#events = new Map([...all].map(([id, list]) => [id, counting(list)]).filter(([, list]) => list.length));
    return this.#events;
  }
  /** The marks that count on the event with this number: at most one of a person and one of an agent. */
  of(id) {
    return this.#byEvent().get(id) ?? [];
  }
  ofScript(digest) {
    return counting(this.#scripts.get(digest));
  }
  /** [[number of the event, its marks]] */
  all() {
    return [...this.#byEvent()];
  }
}
