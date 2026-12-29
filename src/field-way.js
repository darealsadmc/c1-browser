// How the way to a value inside of a text is written: `data (base64).screen.width`. A name that holds one of the signs
// between two steps stands in quotes, so that `["a.b"]` is one name and `a.b` is b in a. A name that itself ends in
// ` (base64)` is not told from a wrapped one: the decoded form of a body has such names, for the wrapped ones.
const SIGNS = /\.|\["/;
const QUOTED = String.raw`\["(?:[^"\\]|\\.)*"\]`;
const LAST = new RegExp(`${QUOTED}$`);
const FIRST = new RegExp(String.raw`^[.\s]*(${QUOTED}|(?:(?!\[")[^.])+)`);

/** A name as it stands in a way. One without letters would not be seen. */
export const step = (name) => (name === '' || SIGNS.test(name) ? `[${JSON.stringify(name)}]` : String(name));
const behind = (way, last) => `${way}${last.startsWith('["') ? '' : '.'}${last}`;
export const below = (way, name) => (way ? behind(way, step(name)) : step(name));
/** Two ways after each other. */
export const joined = (way, more) => (way && more ? behind(way, more) : way || more);
export const wayTo = (path) => path.reduce(below, '');

const nameIn = (spelled) => (spelled.startsWith('["') ? JSON.parse(spelled.slice(1, -1)) : spelled);
export const lastName = (way) => nameIn(LAST.exec(way)?.[0] ?? way.split('.').at(-1));
/** The name of the first step behind `way` in a longer one. */
export const nextName = (longer, way) => nameIn(FIRST.exec(longer.slice(way.length))[1]);
/** Whether a way goes on inside of what the other one leads to. */
export const isInside = (longer, way) => ['.', ' (', '["'].some((sign) => longer.startsWith(way + sign));

// The number of a name that was sent several times belongs to the name: v[0], ["a.b[0]"].
const isQuoted = (way) => LAST.test(way);
export const numbered = (way, n) => (isQuoted(way) ? `${way.slice(0, -2)}[${n}]"]` : `${way}[${n}]`);
/** The way to all values that were sent with the name `sent`, from the way `at` to one of them or into it. */
export function wayAsSent(at, sent) {
  const spelled = step(sent);
  const known = spelled.startsWith('["') ? spelled.slice(0, -2) : spelled;
  return at.slice(0, at.lastIndexOf(known)) + spelled;
}

/** Those of [{ name }] with this name. Somebody who writes a.b can mean the one name as well. */
export function namedAs(fields, name) {
  const exact = fields.filter((f) => f.name === name);
  return exact.length ? exact : fields.filter((f) => f.name === step(name));
}
