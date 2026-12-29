// Names that were sent more than once, as in v=1&v=2 or {"a":1,"a":2}: each value gets an address of its own, v[0] and
// v[1], and the name that was sent is kept beside it.

/** Address -> name that was sent, on an object made by addressed(). Only for those that are not the same. */
export const SENT = Symbol('names as they were sent');

/** The addresses of values with these names, in the same order. A name that comes once is its own address. */
export function addressesOf(names) {
  const count = new Map();
  for (const name of names) count.set(name, (count.get(name) ?? 0) + 1);
  if (count.size === names.length) return names;
  const taken = new Set(count.keys());
  const seen = new Map();
  return names.map((name) => {
    if (count.get(name) === 1) return name;
    const nth = seen.get(name) ?? 0;
    seen.set(name, nth + 1);
    let number = `[${nth}]`;
    // Somebody can send the name v[0] as well.
    while (taken.has(name + number)) number = `[${number}]`;
    taken.add(name + number);
    return name + number;
  });
}

/** An object of [name, value] pairs that loses none of them. */
export function addressed(pairs) {
  const names = pairs.map(([name]) => name);
  const addresses = addressesOf(names);
  const out = Object.fromEntries(pairs.map(([, value], n) => [addresses[n], value]));
  if (addresses !== names) {
    const changed = addresses.flatMap((address, n) => (address === names[n] ? [] : [[address, names[n]]]));
    Object.defineProperty(out, SENT, { value: new Map(changed) });
  }
  return out;
}
