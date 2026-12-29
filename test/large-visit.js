// A made visit with as many events as somebody wants, spread the way two real recordings of protected pages have
// them: mostly the clock and packing from few lines, the rest from a thousand lines of code.
import { Site } from './shop.js';

const LINES = 100; // Of each script
const SCRIPTS = 10;
// How many of 1,000 events: [share, api, name, value]
const CALLS = [
  [480, 'Performance', 'now', (n) => n / 7],
  [170, 'TextEncoder', 'encode', (n) => `piece ${n % 5000}`],
  [90, 'EventTarget', 'addEventListener', () => undefined],
  [60, 'Element', 'getBoundingClientRect', (n) => `{"x":${n % 900}}`],
  [50, 'Navigator', 'get userAgent', () => 'Mozilla/5.0 (Windows NT 10.0) Example/1.0'],
  [50, 'Screen', 'get width', () => 1920],
  [40, 'WebGLRenderingContext', 'getParameter', (n) => `ANGLE ${n % 60}`],
  [30, 'HTMLCanvasElement', 'toDataURL', (n) => `data:image/png;base64,${n % 40}`],
  [20, 'Storage', 'getItem', (n) => `item ${n % 300}`],
  [10, 'Intl.DateTimeFormat', 'resolvedOptions', () => '{"timeZone":"Europe/Berlin"}'],
];

export function largeVisit(events) {
  const site = new Site();
  const scripts = Array.from({ length: SCRIPTS }, (_, s) =>
    site.script(
      `https://cdn${s % 3}.example/bundle-${s}.js`,
      Array.from({ length: LINES }, (__, n) => `function step${s}_${n}(){ return ${n} }`).join('\n'),
    ),
  );
  // Different in every place and the same in every run.
  let state = 1;
  const chance = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
  const listened = ['click', 'mousemove', 'keydown', 'load', 'message', 'scroll'];
  for (let n = 0; n < events; n++) {
    let left = chance(1000);
    const [share, api, name, value] = CALLS.find(([part]) => (left -= part) < 0);
    // The clock and packing come from a handful of lines.
    const line = share > 100 ? 1 + chance(5) : 1 + chance(LINES);
    const at = scripts[share > 100 ? chance(2) : chance(SCRIPTS)](line);
    if (n % 2000 === 0) site.request(at, `https://collect.example/in?n=${n}`, { method: 'POST', body: `{"n":${n}}` });
    const args = name === 'addEventListener' ? [{ value: listened[chance(6)], kind: 'string' }, { value: 'f', kind: 'function' }] : undefined; // prettier-ignore
    site.read(at, api, name, value(n), { args, total: n + 1 });
  }
  return site.end();
}
