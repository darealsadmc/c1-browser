// Events on one clock, in lines: by kind, script, host or thread. The view that shows them is timeline-view.js.
import { KINDS, OTHER_KINDS, file, host } from './format.js';

export const WIDE = 1000; // The clock from its beginning to its end, in the units of a drawing
const TICK = { top: 3, height: 10 };
const BAR = { top: 6, height: 4 };

const KIND_NAMES = { ...KINDS, ...OTHER_KINDS };
const urlOf = (i) => (i.kind === 'send' ? i.url : i.who?.url);
// How to sort events into lines: { title, of(event): [key, name, what the line leads to] }
export const WAYS = {
  script: {
    title: 'Script',
    of: ({ who }) => (who ? [`${who.script ?? who.url}`, file(who.url, who.script), { script: who.script ?? who.url }] : ['', '(no script)']), // prettier-ignore
  },
  host: {
    title: 'Host',
    of: (i) => {
      const name = host(urlOf(i) ?? '');
      return name ? [name, name, { query: `Trace host:=${name}` }] : ['', '(no host)'];
    },
  },
  kind: { title: 'Kind', of: (i) => [i.kind, KIND_NAMES[i.kind] ?? i.kind] },
  thread: {
    title: 'Thread',
    of: ({ pid, worker }) => [`${pid} ${worker ?? ''}`, `${pid ?? '(no process)'}  ${worker ? file(worker) : 'page'}`, pid && { query: `Trace pid:${pid}` }], // prettier-ignore
  },
};

/** How long an event went on, in milliseconds. A row of many runs has their sum, which is no stretch of time. */
export const lengthOf = (i) => i.took ?? ((i.count ?? 1) === 1 ? (i.ms ?? 0) : 0);

/** The lines in the order they began: [{ key, name, to, items }], each with its events in order. */
export function linesOf(items, way) {
  const lines = new Map();
  for (const i of items.toSorted((a, b) => a.at - b.at)) {
    const [key, name, to] = WAYS[way].of(i);
    if (!lines.has(key)) lines.set(key, { key, name, to, items: [] });
    lines.get(key).items.push(i);
  }
  return [...lines.values()];
}

/** One line as paths: { kind: { ticks, bars } }. Events at the same place are one tick, so a path stays short. */
export function pathsOf(items, from, to) {
  const scale = WIDE / (to - from);
  const kinds = {};
  for (const i of items) {
    const x = Math.min(WIDE - 1, Math.floor((i.at - from) * scale));
    const long = Math.min(WIDE - x, Math.round(lengthOf(i) * scale));
    const { ticks, bars } = (kinds[i.kind] ??= { ticks: new Set(), bars: new Map() });
    ticks.add(x);
    if (long > 1) bars.set(x, Math.max(long, bars.get(x) ?? 0));
  }
  const box = (x, width, { top, height }) => `M${x} ${top}h${width}v${height}h-${width}z`;
  const drawn = ({ ticks, bars }) => ({
    ticks: [...ticks].map((x) => box(x, 1, TICK)).join(''),
    bars: [...bars].map(([x, width]) => box(x, width, BAR)).join(''),
  });
  return Object.fromEntries(Object.entries(kinds).map(([kind, all]) => [kind, drawn(all)]));
}

/** The event at a time: one that began within `near` of it, else the last that was still going on, else the nearest. */
export function eventAt(items, at, near = 0) {
  let best;
  let going;
  for (const i of items) {
    if (!best || Math.abs(i.at - at) < Math.abs(best.at - at)) best = i;
    if (i.at <= at && i.at + lengthOf(i) >= at && lengthOf(i) > 0) going = i;
  }
  return best && Math.abs(best.at - at) <= near ? best : (going ?? best);
}

/** Places for the words of the clock: [[place from 0 to 1, seconds]]. */
export function clockMarks(from, to, start, most = 6) {
  const rough = (to - from) / most;
  const ten = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * ten).find((s) => s >= rough * 0.999);
  const marks = [];
  for (let k = Math.ceil((from - start) / step); start + k * step <= to; k++)
    marks.push([(start + k * step - from) / (to - from), Number(((k * step) / 1000).toPrecision(8))]);
  return marks;
}
