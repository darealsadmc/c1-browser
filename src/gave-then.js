// What the calculations of src/source-slice.js gave at the time when they ran. A line keeps the list itself, and what
// changes the list later changes it there as well, so the lines are done once more with lists of their own.
import { evaluate, freshOf } from './source-slice.js';

const isObject = (v) => typeof v === 'object' && v !== null;

/**
 * Line -> `write(value)`, called while the value is still as the line gave it. For the lines in `wanted`. One that
 * cannot be done again is not in the map.
 */
export function gaveThen(lines, wanted, write) {
  const left = new Set(wanted);
  const own = new Map(); // Line -> its object in this run
  const out = new Map();
  const valueOf = ({ c, s }) => {
    if (!s) return c;
    if (!isObject(s.v)) return s.v;
    if (!own.has(s)) throw new Error('This object could not be made again');
    return own.get(s);
  };
  for (const line of lines) {
    if (!left.size) break;
    try {
      const v = again(line, valueOf);
      if (isObject(line.v)) own.set(line, v);
      if (left.has(line)) out.set(line, write(isObject(line.v) ? v : line.v));
    } catch {
      own.delete(line);
      // It may have been changed halfway.
      if (line.effect) own.delete(line.args[0].s);
    }
    left.delete(line);
  }
  return out;
}

function again(line, valueOf) {
  if (line.op === 'list') return freshOf(line);
  // Numbers and texts do not change afterwards.
  if (!line.effect && !isObject(line.v)) return line.v;
  const values = line.args.map(valueOf);
  if (line.op !== 'store') return evaluate(line, values);
  const [object, key, value] = values;
  object[key] = value;
  return undefined;
}
