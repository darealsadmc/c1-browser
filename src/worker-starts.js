// Who started a worker. A page asks for the address of a worker, and the worker, a thread of its own, only knows its
// own address and its place: `0/2/w3` is the third worker that the frame `0/2` started. Two workers can run the same
// file, so what does not fit is taken away until one start is left, or it is said that several are.

const PLACE = /^(.*)\/w(\d+)$/;
const MOST = 500; // Workers of one frame that are compared with each other
const PASSES = 8;

const isSame = (a, b) => a.at === b.at && a.cause === b.cause && isSameStack(a, b);
const isSameStack = (a, b) => JSON.stringify(a.stack) === JSON.stringify(b.stack);
const processOf = (at) => at.slice(0, at.indexOf(':'));

// Keeps those starts of `one` that go with `other`, whose start is known. `of(start)` is its place among the starts of
// its address in its realm.
function fitting(one, other) {
  const [known] = other.starts;
  const between = Math.abs(one.number - other.number);
  return one.starts.filter((start) => {
    if (start.realm !== known.realm) return true;
    // The same number is given once by each realm.
    if (!between) return false;
    const isLater = one.number > other.number;
    if (isLater ? start.order <= known.order : start.order >= known.order) return false;
    // Every start of the same address in between is a worker with a number in between.
    const [low, high] = isLater ? [known.order, start.order] : [start.order, known.order];
    const inside = start.mates.filter((s) => s.order > low && s.order < high).length;
    return inside < between;
  });
}

export class WorkerStarts {
  #starts = new Map(); // Address -> [{ at, cause, stack, realm, place, order, time, isFrame, mates }]
  #workers = new Map(); // Thread of the worker -> { url, process, maker, number, time }
  #count = 0;
  #known; // Thread -> starts that fit, until something new is heard

  /**
   * An address was asked for without a request: that of a worker, or of a frame when `isFrame`.
   * `realm` is who asked, unique in the recording, and `place` its place.
   */
  asked(url, { at, cause, stack, realm, place, time, isFrame }) {
    this.#known = undefined;
    const all = this.#starts.get(url) ?? [];
    this.#starts.set(url, all);
    const before = all.find((s) => s.realm === realm && !s.isFrame);
    const mates = before?.mates ?? []; // Workers of the same address and realm
    const start = { at, cause, stack, realm, place, order: this.#count++, time, isFrame, mates };
    all.push(start);
    if (!isFrame) mates.push(start);
  }

  /** A worker began, on the thread `at`. */
  began(at, { url, place, time }) {
    if (this.#workers.has(at)) return;
    this.#known = undefined;
    const [, maker, number] = PLACE.exec(place ?? '') ?? [];
    this.#workers.set(at, { url, process: processOf(at), maker, number: Number(number), time });
  }

  /**
   * What started the worker on the thread `at`, whose first script has this address: see #said. On any other thread,
   * what asked for this address.
   */
  of(at, url) {
    const worker = this.#workers.get(at);
    // A recording of an older browser has no places.
    if (!worker) return this.#said(this.#starts.get(url) ?? []);
    if (worker.maker === undefined || worker.url !== url) return this.#said(this.#before(url, worker.time));
    this.#known ??= this.#compared();
    return this.#said(this.#known.get(at) ?? []);
  }

  #before(url, time = Infinity) {
    return (this.#starts.get(url) ?? []).filter((s) => !s.isFrame && !(s.time > time));
  }

  // Nothing, { stack, at, cause }, { stack } when several starts by the same line had different reasons, or
  // { isUnsure: true }.
  #said([first, ...more]) {
    if (!first || more.every((s) => isSame(s, first))) return first;
    return more.every((s) => isSameStack(s, first)) ? { stack: first.stack } : { isUnsure: true };
  }

  #compared() {
    const all = [...this.#workers].filter(([, w]) => w.maker !== undefined);
    const known = new Map();
    for (const group of Map.groupBy(all, ([, w]) => `${w.process} ${w.maker}`).values()) {
      const ones = group.map(([at, w]) => ({ at, number: w.number, starts: this.#possible(w) }));
      if (ones.length <= MOST) compare(ones);
      for (const { at, starts } of ones) known.set(at, starts);
    }
    return known;
  }
  // Those of its address that a realm at the right place asked for before it began, no more of them than its number.
  #possible({ url, process, maker, number, time }) {
    const isHere = (s) => processOf(s.at) === process && s.place === maker;
    return this.#before(url, time).filter((s) => isHere(s) && s.mates.indexOf(s) < number);
  }
}

function compare(ones) {
  for (let pass = 0, isNew = true; isNew && pass < PASSES; pass++) {
    isNew = false;
    for (const known of ones) {
      if (known.starts.length !== 1) continue;
      for (const one of ones) {
        if (one === known || !one.starts.length) continue;
        const left = fitting(one, known);
        if (left.length === one.starts.length) continue;
        one.starts = left;
        isNew = true;
      }
    }
  }
}
