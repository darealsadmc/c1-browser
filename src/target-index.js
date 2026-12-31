// Knows code again in all saved recordings: every function of every script by the digests of src/code-signs.js, and
// every VM that was looked at by what its handlers do. Digests, sizes and places only, no text of a page.
import { likeness, signsOf, sketchOf } from './code-signs.js';
import { matchHandlers } from './same-handlers.js';

const VERSION = 1; // Of the digests. Another one makes the index again
const LARGEST = 12 << 20;
const MOST = 20;
const TELLING = 5; // Different readings
const ALIKE = 0.6; // Share of readings that two scripts have in common
const DOES = {
  send: (r) => [`request ${r.method}`],
  store: () => ['cookie'],
  message: () => ['message'],
};
const LOOKED_AT = 12; // Functions that are compared part by part

const SCHEMA = `
CREATE TABLE IF NOT EXISTS doings(instance INTEGER, hash TEXT, reads TEXT, does TEXT, PRIMARY KEY(instance, hash));
CREATE TABLE IF NOT EXISTS signed_texts(id INTEGER PRIMARY KEY, hash TEXT UNIQUE, version INTEGER, functions INTEGER, failed TEXT);
CREATE TABLE IF NOT EXISTS signs(id INTEGER PRIMARY KEY, text INTEGER, start INTEGER, stop INTEGER, size INTEGER, exact TEXT, form TEXT);
CREATE TABLE IF NOT EXISTS sign_parts(part TEXT, sign INTEGER, PRIMARY KEY(part, sign)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS signs_text ON signs(text); CREATE INDEX IF NOT EXISTS signs_exact ON signs(exact);
CREATE INDEX IF NOT EXISTS signs_form ON signs(form); CREATE INDEX IF NOT EXISTS main.scripts_hash ON scripts(hash);`;

export class TargetIndex {
  #store;
  #isReady = false;
  constructor(store) {
    this.#store = store;
  }
  #db() {
    if (!this.#isReady) this.#store.db.exec(SCHEMA);
    this.#isReady = true;
    return this.#store.db;
  }

  #given = new Map(); // Texts of a recording that is not saved, so that they are kept nowhere
  text(hash) {
    return this.#given.get(hash) ?? this.#store.get(hash).toString();
  }
  /** Makes a text known by its digest without keeping it. */
  give(hash, text) {
    this.#given.set(hash, text);
  }

  // The digests are of all scripts, whoever asks: places() says which may be told.
  /** Adds one script. Gives its number in the index. */
  add(hash) {
    return this.#store.whole(() => this.#add(hash));
  }
  #add(hash) {
    const db = this.#db();
    const [old] = this.#store.all('SELECT * FROM signed_texts WHERE hash=?', hash);
    if (old?.version === VERSION) return old.id;
    const text = this.text(hash);
    let [functions, failed] = [[], null];
    try {
      if (text.length > LARGEST) throw new Error('too large');
      functions = signsOf(text);
    } catch (e) {
      failed = e instanceof RangeError ? 'nested too deeply' : text.length > LARGEST ? 'too large' : 'no script';
    }
    db.exec('BEGIN');
    try {
      if (old) this.#forget(old.id);
      const id = this.#store.insert('signed_texts', { hash, version: VERSION, functions: functions.length, failed });
      const sign = db.prepare('INSERT INTO signs(text,start,stop,size,exact,form) VALUES(?,?,?,?,?,?)');
      const part = db.prepare('INSERT OR IGNORE INTO sign_parts VALUES(?,?)');
      for (const f of functions) {
        const { lastInsertRowid } = sign.run(id, f.start, f.end, f.size, f.exact, f.form);
        for (const p of sketchOf(f)) part.run(p, lastInsertRowid);
      }
      db.exec('COMMIT');
      return id;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  #forget(id) {
    const db = this.#db();
    db.prepare('DELETE FROM sign_parts WHERE sign IN (SELECT id FROM signs WHERE text=?)').run(id);
    db.prepare('DELETE FROM signs WHERE text=?').run(id);
    db.prepare('DELETE FROM signed_texts WHERE id=?').run(id);
  }

  /** Adds scripts of saved recordings that are not in it yet, the newest first, for `ms`. Gives how many are left. */
  catchUp(ms) {
    this.#db();
    const sql = `SELECT hash, max(id) last FROM scripts WHERE world IS NULL AND kind<>'wasm' AND failed IS NULL
      AND hash NOT IN (SELECT hash FROM signed_texts WHERE version=?) GROUP BY hash ORDER BY last DESC`;
    const missing = this.#store.whole(() => this.#store.all(sql, VERSION));
    const end = Date.now() + ms;
    let done = 0;
    for (const { hash } of missing) {
      if (done && Date.now() > end) break;
      this.add(hash);
      done++;
    }
    return missing.length - done;
  }

  /** Where a text stands: [{ recording, script, url, page, started }], the newest first. */
  places(hash) {
    const sql = `SELECT s.instance recording, min(s.id) script, s.url, i.url page, i.started
      FROM scripts s JOIN instances i ON i.id=s.instance
      WHERE s.hash=? AND s.world IS NULL GROUP BY s.instance ORDER BY s.instance DESC`;
    return this.#store.all(sql, hash);
  }

  /**
   * Other texts with functions of this one, the most alike first: [{ hash, exact, form, share }]. `exact` and `form`
   * are how many functions of this text are there, `share` is how much of it that is by size.
   */
  like(hash) {
    const id = this.add(hash);
    const [{ total }] = this.#store.all('SELECT coalesce(sum(size), 0) total FROM signs WHERE text=?', id);
    const sql = `SELECT text, count(*) form, sum(isExact) exact, sum(size) size FROM (
        SELECT b.text, a.id, a.size, max(a.exact = b.exact) isExact FROM signs a JOIN signs b ON b.form=a.form
        WHERE a.text=? AND b.text<>a.text GROUP BY b.text, a.id)
      GROUP BY text ORDER BY size DESC LIMIT ?`;
    return this.#store.all(sql, id, MOST).map(({ text, size, ...n }) => {
      const [{ hash: other, functions }] = this.#store.all('SELECT hash, functions FROM signed_texts WHERE id=?', text);
      return { hash: other, functions, ...n, share: size / total };
    });
  }

  /** The functions of a text: [{ start, end, size, exact, form }] */
  functions(hash) {
    const id = this.add(hash);
    return this.#store.all('SELECT id, start, stop end, size, exact, form FROM signs WHERE text=? ORDER BY start', id);
  }
  failed(hash) {
    return this.#store.all('SELECT failed FROM signed_texts WHERE id=?', this.add(hash))[0].failed ?? undefined;
  }

  /** Functions of `hash` whose form is not in the text `before`: the largest first. */
  newSince(hash, before) {
    const sql = `SELECT id, start, stop end, size FROM signs WHERE text=? AND form NOT IN (SELECT form FROM signs WHERE text=?)
      ORDER BY size DESC`;
    return this.#store.all(sql, this.add(hash), this.add(before));
  }

  /** The function of the text `before` most like this one of newSince(): { start, ...likeness } or null. */
  nearest(hash, { id, start }, before) {
    const other = this.add(before);
    const sql = `SELECT s.start, count(*) n
      FROM sign_parts p JOIN sign_parts q ON q.part=p.part JOIN signs s ON s.id=q.sign
      WHERE p.sign=? AND s.text=? GROUP BY s.id ORDER BY n DESC LIMIT ?`;
    const near = this.#store.all(sql, id, other, LOOKED_AT);
    if (!near.length) return null;
    const mine = this.#signs(hash).get(start);
    const all = near.map((n) => ({ start: n.start, ...likeness(mine, this.#signs(before).get(n.start)) }));
    return all.sort((a, b) => b.share - a.share)[0];
  }
  #read = new Map(); // hash -> functions with all their parts, of the last two texts
  #signs(hash) {
    if (!this.#read.has(hash)) {
      const functions = signsOf(this.text(hash), { isShown: true });
      this.#read.set(hash, new Map(functions.map((f) => [f.start, f])));
      if (this.#read.size > 2) this.#read.delete(this.#read.keys().next().value);
    }
    return this.#read.get(hash);
  }

  // What each script of a saved recording read from the browser and did with it: names of the browser, no values.
  #readDoings(instance) {
    const [{ n }] = this.#store.all('SELECT count(*) n FROM doings WHERE instance=?', instance);
    if (n) return;
    const field = (name) => `json_extract(data, '$.${name}')`;
    const sql = `SELECT s.hash, e.kind, e.name, e.method FROM (
        SELECT ${field('who.script')} script, ${field('kind')} kind, ${field('name')} name, ${field('method')} method,
          ${field('group')} part, ${field('world')} world FROM events WHERE instance=?) e
      JOIN scripts s ON s.id=e.script WHERE e.world IS NULL AND ifnull(e.part, '') NOT IN ('Page events', 'Page building')
      GROUP BY s.hash, e.kind, e.name, e.method`;
    const byHash = Map.groupBy(
      this.#store.whole(() => this.#store.all(sql, instance)),
      (r) => r.hash,
    );
    const put = this.#db().prepare('INSERT OR IGNORE INTO doings VALUES(?,?,?,?)');
    const listed = (list) => JSON.stringify([...new Set(list)].sort());
    for (const [hash, rows] of byHash) {
      const reads = rows.filter((r) => r.kind === 'take').map((r) => r.name);
      const does = rows.flatMap((r) => DOES[r.kind]?.(r) ?? []);
      put.run(instance, hash, listed(reads), listed(does));
    }
    if (!byHash.size) put.run(instance, '', '[]', '[]');
  }
  /**
   * Scripts that ask the browser for the same things: [{ hash, share, same, onlyHere, onlyThere, does }], the most
   * alike first. Finds one again whose code was written anew.
   */
  sameDoings(hash) {
    this.#db();
    const saved = this.#store.all('SELECT id FROM instances WHERE ended IS NOT NULL ORDER BY id DESC');
    for (const { id } of saved) this.#readDoings(id);
    const all = this.#store.all("SELECT hash, reads, does FROM doings WHERE hash<>''");
    const union = (rows, key) => new Set(rows.flatMap((r) => JSON.parse(r[key])));
    const byHash = Map.groupBy(all, (r) => r.hash);
    const mine = union(byHash.get(hash) ?? [], 'reads');
    if (mine.size < TELLING) return [];
    const rows = [...byHash].filter(([other]) => other !== hash);
    const compared = rows.map(([other, list]) => {
      const reads = union(list, 'reads');
      const same = [...mine.intersection(reads)];
      const [onlyHere, onlyThere] = [[...mine.difference(reads)], [...reads.difference(mine)]];
      return { hash: other, share: same.length / mine.union(reads).size, same, onlyHere, onlyThere, does: [...union(list, 'does')] }; // prettier-ignore
    });
    const alike = compared.filter((c) => c.share >= ALIKE && c.same.length >= TELLING);
    return alike.sort((a, b) => b.share - a.share).slice(0, MOST);
  }

  /** Other VMs whose handlers do the same: [{ script, start, common, of }], `script` being the digest of a text. */
  sameVms({ script, start }) {
    const shapesOf = (id) => JSON.parse(this.#store.all('SELECT shapes FROM vm_shapes WHERE id=?', id)[0].shapes);
    const all = this.#store.all('SELECT script, start, max(id) id FROM vm_shapes GROUP BY script, start');
    const isIt = (r) => r.script === script && r.start === start;
    const shapes = shapesOf(all.find(isIt).id);
    return all
      .filter((r) => !isIt(r))
      .map((r) => {
        const { isSame, common } = matchHandlers(shapesOf(r.id), shapes);
        return { script: r.script, start: r.start, isSame, common, of: Object.keys(shapes).length };
      })
      .filter((r) => r.isSame)
      .sort((a, b) => b.common - a.common);
  }
}
