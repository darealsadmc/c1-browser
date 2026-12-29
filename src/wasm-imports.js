// Stands in for the outside of a WebAssembly module: every import exists, answers the same each time, and is written
// down.

// A number from a number, the same on every computer.
export function hash32(n) {
  let x = (n + 0x9e3779b9) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}
const ANSWERS = [0, 0, 1, -1, 8, 1024];
const answer = (type, n) => {
  const x = ANSWERS[n % ANSWERS.length];
  if (type === 'i64') return BigInt(x);
  return /^[if]\d\d$/.test(type) ? x : null;
};

// { imports, calls: [[number of the function, ...arguments]], seed }: `answers` can give a function for
// `module.name`.
export function answering(m, answers = () => undefined) {
  const out = { imports: {}, calls: [], seed: 1 };
  const add = (x, value) => {
    const module = (out.imports[x.import.module] ??= {});
    module[x.import.name] = value;
  };
  for (const f of m.functions.filter((x) => x.import)) {
    const given = answers(`${f.import.module}.${f.import.name}`, f);
    add(f, (...args) => {
      out.calls.push([f.index, ...args]);
      if (given) return given(...args);
      const n = hash32(f.index * 7919 + out.seed++);
      const values = f.results.map((t, i) => answer(t, n + i));
      return values.length > 1 ? values : values[0];
    });
  }
  for (const x of m.memories.filter((x) => x.import))
    add(
      x,
      new WebAssembly.Memory({ initial: x.least, ...(x.most !== null && { maximum: x.most }), shared: x.isShared }),
    );
  for (const t of m.tables.filter((x) => x.import))
    add(
      t,
      new WebAssembly.Table({
        element: t.type === 'funcref' ? 'anyfunc' : 'externref',
        initial: t.least,
        ...(t.most !== null && { maximum: t.most }),
      }),
    );
  for (const g of m.globals.filter((x) => x.import)) {
    const isNumber = /^[if]\d\d$/.test(g.type);
    const first = g.type === 'i64' ? 0n : isNumber ? 0 : null;
    add(g, isNumber ? new WebAssembly.Global({ value: g.type, mutable: g.changes }, first) : first);
  }
  return out;
}
