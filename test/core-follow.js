// What core/src/taint answers about a trace, and that answer beside the one of src/taint.js.
import assert from 'node:assert/strict';
import { followFrom } from '../src/core.js';
import './core.js'; // Says where the core lies

const byName = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

export function fromCore(records, wanted, most) {
  const those = new Set(wanted);
  let n = 0;
  const asks = ({ isConstant }) => (!isConstant && those.has(n++) ? [] : null);
  const said = followFrom(records, { asks: wanted && asks, most });
  assert.ok(said, 'the core gave no answer');
  assert.equal(said.refused, 0, 'patterns that nobody could read');
  return said;
}
/** Both answers with the sources in the order of their names */
export function told({ handed, read, calls, steps, stopped, odd, ended, unhandled, unwatched }) {
  return {
    ended: ended !== undefined,
    unhandled: Object.entries(unhandled).sort(byName),
    unwatched: [...unwatched].sort(byName),
    handed: handed.map(({ pieces, isBytes = false, origins: _, ...one }) => ({
      ...one,
      isBytes,
      pieces: pieces.map(({ text, from, steps: between = null }) => ({
        text,
        from: [...from].sort(byName),
        steps: between && [...between],
      })),
    })),
    read: [...read].map(([name, at]) => [name, [...at].sort((a, b) => a - b)]).sort(byName),
    calls,
    steps,
    stopped,
    odd,
  };
}
