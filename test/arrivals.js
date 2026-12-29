// Waits for several things of one recording. When one does not come, the failure says what came at which second, so
// that a slow computer can be told from something that is missing.
import { setTimeout as sleep } from 'node:timers/promises';

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

/**
 * `wanted` is { name: () => item or undefined }, `count` tells how many items there are by now.
 * Returns the items under the same names.
 */
export async function arrivals(wanted, count, { limit = 20_000, every = 100 } = {}) {
  const started = performance.now();
  const came = {}; // Name -> [item, when]
  const counts = []; // [when, how many], whenever the number has changed
  for (;;) {
    const now = performance.now() - started;
    for (const [name, find] of Object.entries(wanted)) {
      const item = came[name] ? undefined : find();
      if (item) came[name] = [item, now];
    }
    if (counts.at(-1)?.[1] !== count()) counts.push([now, count()]);
    if (Object.keys(came).length === Object.keys(wanted).length) break;
    if (now > limit) {
      const lines = Object.keys(wanted).map((name) => `${name}: ${came[name] ? seconds(came[name][1]) : 'NOT THERE'}`);
      const grew = counts.map(([when, n]) => `${n} at ${seconds(when)}`).join(', ');
      throw new Error(`Not everything came in ${seconds(now)}\n${lines.join('\n')}\nitems: ${grew}`);
    }
    await sleep(every);
  }
  return Object.fromEntries(Object.entries(came).map(([name, [item]]) => [name, item]));
}
