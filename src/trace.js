// Reads what the V8 hook recorded: the event stream for src/recover.js, and the code map.
const place = (f) => `${f.script}:${f.function}:${f.site}`;

export function eventsFrom({ records }) {
  const out = [];
  let loads = 0;
  for (const { kind, fields: f } of records) {
    if (kind === 'PropertyLoad' || kind === 'PropertyStore') {
      const e = {
        t: kind === 'PropertyLoad' ? 'load' : 'store',
        site: place(f),
        obj: f.object,
        key: f.key,
        value: typeof f.value === 'number' ? f.value : null,
        fn: f.type === 'function',
      };
      const n = e.t === 'load' ? loads++ : undefined; // Its number, for experiments that change it.
      e.n = n;
      if (typeof f.key !== 'string') out.push(e);
      else if (e.t === 'load' && e.value !== null)
        out.push({ t: 'named', site: e.site, obj: e.obj, name: f.key, value: e.value, n });
      else if (e.t === 'store' && e.value !== null)
        out.push({ t: 'set', site: e.site, obj: e.obj, name: f.key, value: e.value });
    } else if (kind === 'Branch') out.push({ t: 'branch', site: place(f), value: f.value });
    else if (kind === 'Call')
      out.push({ t: 'call', site: place(f), name: f.name, native: f.native === 1, args: f.count });
  }
  return out;
}

// Every function V8 knows of in the traced scripts. `total` is 0 for one that was never even compiled.
export const codeMap = ({ records }) =>
  records
    .filter((r) => r.kind === 'Coverage')
    .map(({ fields: f }) => ({
      script: f.script,
      name: f.name,
      start: f.function,
      end: f.end,
      entries: f.count,
      ran: f.ran,
      total: f.total,
    }));
