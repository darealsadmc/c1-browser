// The charts at the top of the Overview that are made of elements. What they show is also in a table, and a press on a
// part leads to the requests behind it, with the words that find them in the filter field.
import { callsOf, failuresIn, isFailed } from './counts.js';
import { bytes, count, el, host, millis, plural } from './format.js';
import { TYPES, typeOf } from './request-kinds.js';
import { Counts, scaleFor } from './time-columns.js';

const styled = (node, style) => Object.assign(node.style, style) && node;
const SVG = 'http://www.w3.org/2000/svg';
const ROOM = 240; // So wide the small courses are at least

// --- The key numbers
const downOf = (i) => (i.received ?? 0) + (i.missing ?? 0);
const firstOnly = () => {
  const seen = new Set();
  return (i) => {
    const name = host(i.url);
    const isNew = !seen.has(name);
    seen.add(name);
    return isNew ? 1 : 0;
  };
};
function course(totals, kind) {
  const most = Math.max(...totals, 1e-9);
  const path = document.createElementNS(SVG, 'path');
  const column = (v, k) => v && `M${k} 10v${-Math.max(0.8, (v / most) * 10).toFixed(2)}h.75V10z`;
  path.setAttribute('d', [...totals].map(column).filter(Boolean).join(''));
  const node = document.createElementNS(SVG, 'svg');
  const shape = { viewBox: `0 0 ${totals.length} 10`, preserveAspectRatio: 'none', 'aria-hidden': 'true' };
  for (const [name, value] of Object.entries({ ...shape, 'data-kind': kind })) node.setAttribute(name, value);
  node.append(path);
  return node;
}
export class KeyNumbers {
  #scale;
  #takes = new Counts(1, (i) => (i.kind === 'take' ? 0 : -1), callsOf);

  /** `calls`: how the number of calls is said. A number the recording does not hold is left out. */
  draw(app, { items, sends, calls, from, to }) {
    this.#scale = scaleFor({ from, to, width: ROOM }, this.#scale);
    const over = (weightOf) => new Counts(1, () => 0, weightOf).of(sends, this.#scale).totals;
    const number = (title, said, totals, tab, kind, ...more) =>
      el(
        more.length ? 'div' : 'button',
        { class: 'number', 'data-key': title, ...(!more.length && { type: 'button', onclick: () => app.open(tab) }) },
        el('b', {}, said),
        el('span', { class: 'soft' }, title, ...more),
        course(totals, kind),
      );
    const { client, server, net } = failuresIn(sends);
    const part = (title, n, words) =>
      n > 0 && el('button', { type: 'button', 'data-query': `Network ${words}` }, `${title} ${count(n)}`);
    const sum = (of) => sends.reduce((n, i) => n + of(i), 0);
    const hasRequests = sends.length > 0;
    const takes = this.#takes.of(items, this.#scale, `${app.listed} ${app.state.span} ${app.state.range}`).totals;
    return el(
      'section',
      { class: 'numbers', 'data-key': 'numbers', 'aria-label': 'Key numbers' },
      hasRequests &&
        number(
          'Requests',
          count(sends.length),
          over(() => 1),
          'Network',
        ),
      sends.some((i) => i.received !== undefined) && number('Down', bytes(sum(downOf)), over(downOf), 'Network'),
      hasRequests && number('Up', bytes(sum((i) => i.sent ?? 0)), over((i) => i.sent ?? 0), 'Network'), // prettier-ignore
      hasRequests && number('Hosts', count(new Set(sends.map((i) => host(i.url))).size), over(firstOnly()), 'Network'), // prettier-ignore
      hasRequests &&
        number(
          'Errors', count(sends.filter(isFailed).length), over((i) => (isFailed(i) ? 1 : 0)), 'Network', 'error',
          part('4xx', client, 'status:4xx'), part('5xx', server, 'status:5xx'), part('Net', net, 'error:*'),
        ), // prettier-ignore
      takes.some(Boolean) && number('API calls', calls, takes, 'API', 'take'),
    );
  }
}

// --- The types of requests, as the key of the wide chart
export function typeKey(sends) {
  const numbers = Map.groupBy(sends, typeOf);
  return el(
    'span',
    { class: 'key-line' },
    ...Object.entries(TYPES).map(([type, [title, words]]) => {
      const n = numbers.get(type)?.length;
      const mark = styled(el('i', { class: 'type' }), { background: `var(--type-${type})` });
      return n && el('button', { type: 'button', 'data-query': `Network ${words}` }, mark, `${title} `, el('b', {}, count(n))); // prettier-ignore
    }),
  );
}

// --- What came back. One request is in one part: a code goes before an error that came after it.
const ANSWERS = {
  '1xx': ['1xx', 'status:1xx'],
  '2xx': ['2xx', 'status:2xx'],
  '3xx': ['3xx', 'status:3xx'],
  '4xx': ['4xx', 'status:4xx'],
  '5xx': ['5xx', 'status:5xx'],
  error: ['Network error', 'status:none error:*'],
  pending: ['No answer, no error', 'status:none -error:*'],
};
const answerPart = (i) => (i.status ? `${Math.floor(i.status / 100)}xx` : i.error ? 'error' : 'pending');
export function answers(sends) {
  const numbers = Map.groupBy(sends, answerPart);
  const parts = Object.entries(ANSWERS)
    .map(([state, [title, words]]) => ({ state, title, query: `Network ${words}`, n: numbers.get(state)?.length }))
    .filter(({ n }) => n);
  const share = (n) => `${((100 * n) / sends.length).toFixed(1).replace('.0', '')}%`;
  return el(
    'div',
    { class: 'answers' },
    el(
      'div',
      { class: 'parts', 'aria-hidden': 'true' },
      ...parts.map(({ state, title, query, n }) =>
        styled(
          el('button', { type: 'button', tabindex: -1, 'data-state': state, 'data-query': query, title: `${title}: ${plural(n, 'request')}, ${share(n)}` }),
          { flexGrow: n },
        ),
      ), // prettier-ignore
    ),
    el(
      'div',
      { class: 'key-line' },
      ...parts.map(({ state, title, query, n }) =>
        el('button', { type: 'button', 'data-query': query }, el('i', { class: 'dot', 'data-state': state }), `${title} `, el('b', {}, count(n)), el('span', { class: 'soft' }, ` ${share(n)}`)),
      ), // prettier-ignore
    ),
  );
}

// --- How long it took, in steps of which each is about twice the one before
const EDGES = [0, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
const edgeSaid = (ms) => (ms < 1000 ? `${ms}` : `${ms / 1000} s`);
export const timesOf = (sends) =>
  sends
    .filter((i) => i.took !== undefined)
    .map((i) => i.took)
    .sort((a, b) => a - b);
/** The time in which this share of them was done. */
const within = (times, share) => times[Math.min(times.length - 1, Math.ceil(times.length * share) - 1)];
export const timesSaid = (times) =>
  times.length ? `median ${millis(within(times, 0.5))} · 95% in ${millis(within(times, 0.95))}` : 'none has ended';
export const timeSteps = (times) =>
  EDGES.map((from, k) => {
    const to = EDGES[k + 1];
    return { from, to, n: times.filter((ms) => ms >= from && !(ms >= to)).length };
  });
export function durations(times) {
  const steps = timeSteps(times);
  const most = Math.max(...steps.map(({ n }) => n), 1);
  return el(
    'div',
    { class: 'steps-chart' },
    ...steps.map(({ from, to, n }) => {
      const words = [from && `took:>=${from}`, to && `took:<${to}`].filter(Boolean).join(' ');
      const title = `${to ? `${from} – ${to}` : `from ${from}`} ms: ${plural(n, 'request')}`;
      return el(
        'button',
        { type: 'button', title, 'aria-label': title, disabled: !n, 'data-query': n > 0 && `Network ${words}` },
        el('b', {}, n ? count(n) : ''),
        styled(el('i'), { height: n ? `max(2px, ${(n / most) * 96}px)` : '0' }),
        el('span', { class: 'soft' }, edgeSaid(from)),
      );
    }),
  );
}

/** A name with a bar behind it that says how much of the most it has. What stands after the name goes first. */
export const ranked = (share, kind, ...name) =>
  el('span', { class: 'ranked', 'data-kind': kind }, share > 0 && el('i', { width: `${share * 100}%` }), ...name);
