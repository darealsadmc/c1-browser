// Everything a page did on one clock, a line for each script, host, kind or thread.
import { hideTip, showTip } from './charts.js';
import { callsIn } from './counts.js';
import { count, el, millis, plural, say, since } from './format.js';
import { grid } from './grid.js';
import { clockMarks, eventAt, lengthOf, linesOf, pathsOf, WAYS, WIDE } from './lines.js';
import { viewBar } from './views.js';

const NEAR = 4; // Pixels
const SVG = 'http://www.w3.org/2000/svg';
const node = (tag, attributes, ...children) => {
  const made = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value);
  made.append(...children);
  return made;
};

function track(app, line, { from, to }) {
  const timeOf = (e) => {
    const { left, width } = e.currentTarget.getBoundingClientRect();
    const long = to - from;
    return { at: from + Math.max(0, Math.min(1, (e.clientX - left) / width)) * long, near: (NEAR / width) * long };
  };
  const found = (e) => {
    const { at, near } = timeOf(e);
    return eventAt(line.items, at, near);
  };
  const paths = Object.entries(pathsOf(line.items, from, to)).flatMap(([kind, { ticks, bars }]) => [
    node('path', { 'data-kind': kind, class: 'going', d: bars }),
    node('path', { 'data-kind': kind, d: ticks }),
  ]);
  let down;
  return el(
    'div',
    {
      class: 'track',
      onpointerdown: (e) => (down = timeOf(e)),
      onpointermove: (e) => {
        const i = found(e);
        const long = lengthOf(i) ? `, ${millis(lengthOf(i))}` : '';
        showTip(e, el('b', {}, say(i)), el('span', { class: 'soft' }, `t ${since(i.at, app.start)} s${long}`));
      },
      onpointerleave: hideTip,
      // A drag over the line picks that time, a click opens the event that is there.
      onclick: (e) => {
        e.stopPropagation();
        const { at, near } = timeOf(e);
        const [a, b] = [down?.at ?? at, at].sort((x, y) => x - y);
        if (b - a > near) app.pickTime(a, b);
        else app.event(found(e).id);
      },
    },
    node('svg', { viewBox: `0 0 ${WIDE} 16`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, ...paths),
  );
}
function clock(app, { from, to }) {
  const marks = clockMarks(from, to, app.start, app.room < 700 ? 3 : 8).map(([place, seconds]) => {
    const word = el('span', {}, `${seconds} s`);
    word.style.left = `${place * 100}%`;
    return word;
  });
  return el('span', { class: 'clock-marks' }, ...marks);
}

export function timeline(app, items, time) {
  const way = app.state.lines;
  const lines = linesOf(items, way);
  const choices = Object.entries(WAYS).map(([key, { title }]) => [title, key === way, () => app.set({ lines: key })]);
  const chosen = app.state.chosen;
  const holds = (line, to) =>
    typeof chosen === 'number' ? line.items.some((i) => i.id === chosen) : !!to && chosen === `script ${to.script}`;
  return el('div', { class: 'whole' },
    viewBar(app, 'timeline', choices, `${plural(lines.length, 'line')}  ${plural(items.length, 'event')}`),
    grid(app, 'timeline', {
      rows: lines, empty: 'No events',
      attributes: ({ to, ...line }) => ({ 'data-script': to?.script, 'data-query': to?.query, chosen: holds(line, to) }),
      columns: [
        { key: 'name', title: WAYS[way].title, width: app.room < 500 ? '150px' : '220px', value: (r) => r.name, apart: (r) => r.name },
        { key: 'calls', title: 'Events', about: 'Recorded events', width: app.room < 500 ? '40px' : '56px', num: true, value: (r) => r.items.length, text: (r) => count(r.items.length) },
        { key: 'n', title: 'Calls ≥', about: 'With the repeats that were only counted', width: '62px', num: true, soft: true, from: 900, value: (r) => callsIn(r.items), text: (r) => count(callsIn(r.items)) },
        { key: 't', title: 'First t', width: '70px', num: true, soft: true, from: 700, value: (r) => r.items[0].at, text: (r) => since(r.items[0].at, app.start) },
        { key: 'track', title: 'Time', head: () => clock(app, time), width: 'minmax(0, 1fr)', value: (r) => r.items[0].at, text: () => '', cell: (r) => track(app, r, time) },
      ],
    })); // prettier-ignore
}
