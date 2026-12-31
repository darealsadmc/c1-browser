// Getters and setters in the formulas. An object holds the two functions of a property like two methods whose names no
// script can write: `\0get v` and `\0set v`.
/** What `object[key]` and `object[key] = value` are called where they can run a function of the program. */
export const [GETS, SETS] = ['get []', 'set []'];
// The same for what is read from an object behind a call that changed it, see readNow() in src/lift.js.
export const READ_NOW = 'now []';
/** The place that such a read is of, and any other formula as it is. */
export const placeRead = (f) => (f[0] === 'call' && f[1] === READ_NOW ? ['cell', f[2], f[3]] : f);
const NAME = /^\0(get|set) (.*)$/s;

/** The key of the place that holds the getter or the setter of `key`, a node of src/shadow.js. */
export function accessorKey(kind, key) {
  const head = { op: 'const', args: [], v: `\0${kind} ` };
  const v = head.v + String(key.v);
  return key.op === 'const' ? { ...head, v, accessor: key } : { op: '+', args: [head, key], v, accessor: key };
}
/** { kind, key } for the formula of such a key, where `key` is that of the property, or null for any other. */
export function accessorOf(f) {
  const [op, a, b] = f;
  const [text, rest] = op === '+' ? [a, b] : [f, null];
  const [, kind, name] = (text[0] === 'num' && typeof text[1] === 'string' && NAME.exec(text[1])) || [];
  if (!kind) return null;
  return { kind, key: rest ?? ['num', name] };
}
/** The key of the property itself, for the formula of any key. */
export const propertyOf = (f) => accessorOf(f)?.key ?? f;
