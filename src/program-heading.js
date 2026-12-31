// The heading of a decompiled program. Its parameters have the recorded values as defaults, so that it can be run as it
// stands. JavaScript uses a default for `undefined` as well, and that is an input like any other.
import { num, text } from './formula.js';
import { Ref } from './shadow.js';

const HEADING = /^function vm\(.*\) \{(?: \/\/ .*)?$/m; // A known algorithm is named behind it
const GIVEN = /^ {2}\[.*\] = Object\.assign\(\[.*\], arguments\);.*\n/m;

/** The first lines of a program with these parameters, [{ name, value }]. `between` stands behind the heading. */
export function headingOf(params, between = []) {
  // No text says which symbol it was, and UNKNOWN is one as well.
  const hasDefault = ({ value }) => !(value instanceof Ref) && typeof value !== 'symbol';
  const all = params.map((p) => (hasDefault(p) ? `${p.name} = ${text(num(p.value))}` : p.name));
  const lines = [{ text: `function vm(${all.join(', ')}) {` }, ...between];
  if (!params.some((p) => hasDefault(p) && p.value !== undefined)) return lines;
  const names = `[${params.map(({ name }) => name).join(', ')}]`;
  return [...lines, { text: `  ${names} = Object.assign(${names}, arguments); // Also what is given as undefined` }];
}

/**
 * The lines that define what these lines use of the interpreter. Whatever is looked up in it, also through an object
 * that inherits from it, ends the program, except for the names that it was seen not to have, `lacks`.
 */
export function interpreterIn(lines, lacks) {
  if (!lines.some(({ text: line }) => /\bINTERPRETER\b/.test(line))) return [];
  const isAsked = (name) => name !== 'code' && lines.some(({ text: line }) => line.includes(name));
  const names = [...(lacks ?? [])].filter(isAsked).map((name) => text(num(name)));
  const get = names.length
    ? `(_, name) => ([${names.join(', ')}].includes(name) ? undefined : inherited())`
    : 'inherited';
  return [
    "  const inherited = () => stopped('needs code of the interpreter');",
    `  const INTERPRETER = new Proxy({}, { get: ${get}, has: inherited, ownKeys: inherited, getPrototypeOf: inherited });`,
  ].map((line) => ({ text: line }));
}

/** The program for a caller that gives every parameter. In a trace each is an argument then, and nothing else. */
export const withoutDefaults = (code, params) =>
  code.replace(HEADING, () => `function vm(${params.map(({ name }) => name).join(', ')}) {`).replace(GIVEN, '');
