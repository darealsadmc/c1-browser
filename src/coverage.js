// Which functions of a page ran, how often, and which never did. The counts come from V8 itself, which has to be asked
// before the page starts: `capture` and `replay` do it with `functions`. In a replay it costs the recorded visit
// nothing.
import { fromPage } from './untrusted.js';
import { readable } from './readable.js';

export const START = [['Profiler.enable'], ['Profiler.startPreciseCoverage', { callCount: true, detailed: true }]];

// `hashOf(scriptId)` is the stored text. Coverage counts characters, like the text.
export function packCoverage(result, hashOf) {
  return result
    .map(({ scriptId, url, functions }) => ({
      url,
      hash: hashOf(scriptId),
      functions: functions.map(({ functionName, ranges: [whole, ...parts] }) => [
        functionName,
        whole.startOffset,
        whole.endOffset,
        whole.count,
        parts.map((r) => [r.startOffset, r.endOffset, r.count]),
      ]),
    }))
    .filter((s) => s.hash);
}

// The stretches that never ran, in order and apart from each other. V8 tells parts inside of parts, the outer one
// first, and the innermost says it.
function neverIn(parts) {
  const out = [];
  const open = [];
  let at = 0;
  const tellUpTo = (to) => {
    if (open.length && !open.at(-1)[2] && to > at) {
      if (out.at(-1)?.[1] === at) out.at(-1)[1] = to;
      else out.push([at, to]);
    }
    at = to;
  };
  const closeUpTo = (from) => {
    while (open.length && open.at(-1)[1] <= from) {
      tellUpTo(open.at(-1)[1]);
      open.pop();
    }
  };
  for (const part of parts) {
    closeUpTo(part[0]);
    tellUpTo(part[0]);
    open.push(part);
  }
  closeUpTo(Infinity);
  return out;
}

// What two such lists have in common. A part that one thread left out can be larger than that of another.
function inBoth(one, other) {
  const out = [];
  for (let i = 0, k = 0; i < one.length && k < other.length;) {
    const from = Math.max(one[i][0], other[k][0]);
    const to = Math.min(one[i][1], other[k][1]);
    if (to > from) out.push([from, to]);
    if (one[i][1] < other[k][1]) i++;
    else k++;
  }
  return out;
}

// The same script can run in a page, its frames and its workers. Together they say what ran.
function byScript(all) {
  const scripts = new Map();
  for (const { url, hash, functions } of all) {
    if (!scripts.has(hash)) scripts.set(hash, { url, hash, functions: new Map() });
    const known = scripts.get(hash).functions;
    for (const [name, from, to, count, parts] of functions) {
      const f = known.get(`${from}:${to}`);
      if (!f)
        known.set(`${from}:${to}`, {
          name,
          from,
          to,
          count,
          never: neverIn(parts),
        });
      else {
        // A branch only counts as never run when it did in no thread.
        if (count) f.never = f.count ? inBoth(f.never, neverIn(parts)) : neverIn(parts);
        f.count += count;
      }
    }
  }
  return [...scripts.values()].map((s) => ({ ...s, functions: [...s.functions.values()] }));
}

// Code that was run at least once, in characters. Inner functions are parts of the outer ones, so the innermost says
// it.
function ranLength(functions, size) {
  const marks = new Uint8Array(size);
  for (const f of functions.toSorted((a, b) => a.from - b.from || b.to - a.to)) {
    marks.fill(f.count ? 1 : 0, f.from, f.to);
    if (f.count) for (const [a, b] of f.never) marks.fill(0, a, b);
  }
  return marks.reduce((n, m) => n + m, 0);
}

export class Code {
  #scripts;
  #store;
  constructor(store, instance) {
    this.#store = store;
    const { functions } = JSON.parse(instance.config ?? '{}');
    if (!functions)
      throw new Error(
        `Session ${instance.id} was saved without counting functions. capture(url, functions: true) counts them, and replay(id: ${instance.id}, functions: true) does it afterwards`,
      );
    const rows = store.all('SELECT id, hash FROM scripts WHERE instance=? ORDER BY id DESC', instance.id);
    const numbers = new Map(rows.map((r) => [r.hash, r.id])); // The first script with this text
    this.#scripts = byScript(JSON.parse(store.get(functions))).map((s) => ({ ...s, script: numbers.get(s.hash) }));
  }
  #text(hash) {
    return this.#store.get(hash).toString('utf8');
  }

  list({ limit = 30 }) {
    const rows = this.#scripts.map(({ url, hash, script, functions }) => {
      const size = this.#text(hash).length;
      const inner = functions.filter((f) => f.from > 0 || f.to < size);
      return {
        script,
        page: fromPage('script', { url }),
        size,
        functions: inner.length,
        ran: inner.filter((f) => f.count).length,
        never: inner.filter((f) => !f.count).length,
        ran_length: ranLength(functions, size),
      };
    });
    rows.sort((a, b) => b.ran_length - a.ran_length);
    return {
      total: rows.length,
      scripts: rows.slice(0, limit),
      next: 'code(id, script) lists its functions; add function to read one',
    };
  }

  #script(script) {
    const found = this.#scripts.find((s) => s.script === script);
    if (!found) throw new Error(`Script ${script} is not in the count of this session; code(id) lists those that are`);
    return found;
  }
  functions(script, { show = 'ran', after = 0, limit = 50 }) {
    const { functions, url } = this.#script(script);
    const list = functions
      .map((f, n) => ({ ...f, number: n + 1 }))
      .filter((f) => show === 'all' || (show === 'ran') === !!f.count);
    if (show === 'ran') list.sort((a, b) => b.count - a.count);
    const rows = list.slice(after, after + limit).map((f) => ({
      function: f.number,
      data: fromPage('script', { name: f.name || '(no name)' }),
      offset: f.from,
      size: f.to - f.from,
      times: f.count,
      ...(f.count && f.never.length && { parts_never_run: f.never.length }),
    }));
    return {
      script,
      page: fromPage('script', { url }),
      shown: rows.length,
      total: list.length,
      functions: rows,
      ...(list.length > after + limit && { more: `after: ${after + limit}` }),
    };
  }
  // One function, laid out to be read, with a mark at each part that never ran. `apart` takes the comments out of code.
  async read(script, number, { raw = false, after = 0, limit = 30 }, apart = (code) => ({ code, comments: [] })) {
    const { functions, hash } = this.#script(script);
    const f = functions[number - 1];
    if (!f) throw new Error(`Script ${script} has no function ${number}`);
    const { code, comments } = apart(this.#text(hash).slice(f.from, f.to));
    const never = f.count ? f.never.filter(([a, b]) => a >= f.from && b <= f.to) : [];
    const shown = raw ? { code, readable: false } : await readable(code);
    return {
      script,
      function: number,
      offset: f.from,
      size: f.to - f.from,
      times: f.count,
      readable: shown.readable,
      data: fromPage('script', { name: f.name || '(no name)', data: shown.code.slice(0, 60000) }),
      parts_never_run: never.length,
      ...(never.length > after + limit && { more: `after: ${after + limit}` }),
      never_ran: never.slice(after, after + limit).map(([a, b]) => ({
        offset: a,
        size: b - a,
        data: fromPage('script', { data: this.#text(hash).slice(a, Math.min(b, a + 160)) }),
      })),
      ...(comments.length && { comments: comments.map((c) => fromPage('script', { data: c.text })) }),
      ...(shown.code.length > 60000 && { cut: `${shown.code.length} characters; use body for the rest` }),
    };
  }
}
