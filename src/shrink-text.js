// Makes a payload shorter that code fails on, as long as it fails in the same way: entries of JSON first, then letters.
import { digitsOf, exactJson } from './exact-json.js';
import { shrink } from './shrink.js';

const TRIES = 50; // Each can start a process

/**
 * `still(text)` says whether the same thing still happens. Gives { text, tried, isSmallest }, see src/shrink.js.
 */
export async function shrinkText(text, still, { tries = TRIES } = {}) {
  const known = new Map(); // The same text comes again from several sides
  let tried = 0;
  const ask = async (candidate) => {
    if (known.has(candidate)) return known.get(candidate);
    if (tried >= tries) return false;
    tried++;
    const is = !!(await still(candidate));
    known.set(candidate, is);
    return is;
  };
  if (!(await ask(text))) throw new Error('There is nothing to shrink: it does not happen with all of the text');
  // Lists of more tries than there are left end by themselves, because ask() then says no.
  const part = async (parts, whole) => {
    const { parts: left } = await shrink(parts, (some) => ask(whole(some)), { tries: tries * 4 });
    return left;
  };

  // `whole(value)` puts a part back where it belongs.
  const value = async (x, whole) => {
    if (typeof x === 'string') return (await part([...x], (some) => whole(some.join('')))).join('');
    if (x === null || typeof x !== 'object' || digitsOf(x) !== undefined) return x;
    const isList = Array.isArray(x);
    const made = (entries) => (isList ? entries.map(([, v]) => v) : Object.fromEntries(entries));
    const entries = await part(Object.entries(x), (some) => whole(made(some)));
    for (const [n, [key, v]] of entries.entries()) {
      const others = (now) => made(entries.with(n, [key, now]));
      entries[n] = [key, await value(v, (now) => whole(others(now)))];
    }
    return made(entries);
  };

  let json;
  try {
    json = exactJson(text);
  } catch {} // Then it is made shorter letter by letter.
  const isJson = json !== null && typeof json === 'object' && (await ask(JSON.stringify(json)));
  const left = isJson ? JSON.stringify(await value(json, JSON.stringify)) : (await part([...text], (some) => some.join(''))).join(''); // prettier-ignore
  return { text: left, tried, isSmallest: tried < tries };
}
