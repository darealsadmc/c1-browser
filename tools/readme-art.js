// Draws the pictures of README.md that are not screenshots, for the light and the dark theme: node tools/readme-art.js
// GitHub shows an SVG as a picture: no script runs in it, but its styles do, so the drawing can move.
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.join(import.meta.dirname, '../docs/media');
const THEMES = {
  dark: {
    ...{ page: '#0f1514', card: '#17211f', rule: '#2a3835', ink: '#e8efed', soft: '#8ba09a', faint: '#64807a' },
    ...{ mint: '#5fd6b4', amber: '#ffb454', violet: '#b7a6f7', blue: '#7cc0ff' },
  },
  light: {
    ...{ page: '#f6f9f8', card: '#ffffff', rule: '#d5dfdc', ink: '#15201d', soft: '#5a6d67', faint: '#8fa39d' },
    ...{ mint: '#0f8a69', amber: '#b56a00', violet: '#6a4fd0', blue: '#1f6fc4' },
  },
};
const SANS = "Inter, 'Segoe UI', -apple-system, 'Helvetica Neue', Arial, sans-serif";
const MONO = "ui-monospace, 'Cascadia Code', 'SF Mono', Menlo, Consolas, monospace";
const safe = (text) => String(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

// The mark of C1: an open ring and the thing it looks at.
const mark = (x, y, size, c) => `<g transform="translate(${x} ${y}) scale(${size / 16})">
  <path d="M9.6 5.2A3.6 3.6 0 1 0 9.6 10.8" fill="none" stroke="${c.mint}" stroke-width="1.7" stroke-linecap="round"/>
  <circle class="eye" cx="11.8" cy="8" r="1.3" fill="${c.amber}"/></g>`;

// What `c1 vm` gave for bench/others/js-virtualizer/fnv.js, a VM that somebody else wrote. The recorded
// input behind r210 and the line about left out checks of the interpreter are taken away, nothing else.
const PROGRAM = [
  [['violet', 'function'], ' vm(r210) {'],
  ['  r20 = ', ['amber', '0x811c9dc5'], ' | ', ['amber', '0'], ['soft', '; // FNV-1a, 32 bit (strong)']],
  ['  r117 = ', ['amber', '0'], ';'],
  ['  ', ['violet', 'while'], ' (r117 < r210.length) {'],
  ['    r20 = Math.imul(r20 ^ r210.charCodeAt(r117), ', ['amber', '0x1000193'], ');'],
  ['    r117 += ', ['amber', '1'], ';'],
  ['  }'],
  ['  ', ['violet', 'return'], ' r20;'],
  ['}'],
];
const spans = (parts, c) =>
  parts.map((p) => (Array.isArray(p) ? `<tspan fill="${c[p[0]]}">${safe(p[1])}</tspan>` : safe(p))).join('');

// The bytes of that program as they stand in the script, 13 in a row.
function bytecode() {
  const file = path.join(import.meta.dirname, '../bench/others/js-virtualizer/fnv.js');
  const text = /["'`]([A-Za-z0-9+/=]{200,}|[0-9a-f]{200,})["'`]/.exec(fs.readFileSync(file, 'utf8'))?.[1];
  if (!text) throw new Error(`No bytecode was found in ${file}`);
  const bytes = /^[0-9a-f]+$/.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64');
  return Array.from({ length: 13 }, (_, n) => [...bytes.subarray(n * 13, n * 13 + 13)]);
}

function hero(c) {
  const rows = bytecode().map((row, n) => {
    const cells = row.map((b, k) => {
      const hot = (n * 7 + k * 3) % 23 === 0;
      return `<tspan x="${56 + k * 25}"${hot ? ` fill="${c.mint}"` : ''}>${b.toString(16).padStart(2, '0')}</tspan>`;
    });
    return `<text class="row" style="animation-delay:${(n % 5) * -0.9}s" y="${220 + n * 21}">${cells.join('')}</text>`;
  });
  const code = PROGRAM.map(
    (parts, n) =>
      `<text class="line" style="animation-delay:${0.5 + n * 0.22}s" x="664" y="${236 + n * 27}" xml:space="preserve">${spans(parts, c)}</text>`,
  );
  const threads = [0, 1, 2, 3, 4].map((n) => {
    const y = 226 + n * 58;
    return `<path class="thread" style="animation-delay:${n * -0.55}s" d="M392 ${y}C446 ${y} 452 342 500 342"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 540" role="img" aria-label="C1 Browser: the bytecode of a protected script on the left, the readable program that C1 made of it on the right">
<style>
  text { font: 14px ${MONO}; fill: ${c.ink}; }
  .title { font: 700 52px ${SANS}; letter-spacing: -1.4px; }
  .sub { font: 400 21px ${SANS}; fill: ${c.soft}; }
  .tag { font: 600 12px ${SANS}; fill: ${c.soft}; }
  .row { fill: ${c.faint}; animation: seen 4.5s infinite; }
  .line { font-size: 13.4px; animation: come .5s both; }
  .thread { fill: none; stroke: ${c.mint}; stroke-width: 1.6; stroke-dasharray: 3 11; animation: run 2.2s linear infinite; }
  .eye { animation: look 4.5s ease-in-out infinite; }
  @keyframes seen { 0%, 70%, 100% { opacity: .75 } 20% { opacity: 1 } }
  @keyframes come { from { opacity: 0; transform: translateX(-10px) } }
  @keyframes run { to { stroke-dashoffset: -56 } }
  @keyframes look { 0%, 100% { transform: translateX(0) } 50% { transform: translateX(-1px) } }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important } }
</style>
<rect width="1200" height="540" rx="18" fill="${c.page}"/>
${mark(36, 28, 92, c)}
<text class="title" x="134" y="84">C1 Browser</text>
<text class="sub" x="136" y="116">See what a page really runs.</text>
<rect x="36" y="166" width="364" height="338" rx="12" fill="${c.card}" stroke="${c.rule}"/>
<text class="tag" x="56" y="190">What the page ships</text>
${rows.join('\n')}
${threads.join('\n')}
<circle cx="546" cy="342" r="46" fill="${c.card}" stroke="${c.rule}"/>
${mark(506, 302, 80, c)}
<path class="thread" d="M594 342H640"/>
<rect x="642" y="166" width="522" height="338" rx="12" fill="${c.card}" stroke="${c.rule}"/>
<text class="tag" x="664" y="190">What C1 gives you</text>
${code.join('\n')}
<text class="tag" x="664" y="488">js-virtualizer, 21 KB: the loop, the constants and the name of the algorithm</text>
</svg>
`;
}

// Where C1 listens: inside the engine, below everything a script can look at.
function layers(c) {
  const box = (
    x,
    y,
    w,
    h,
    title,
    words,
    colour = c.rule,
  ) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${c.card}" stroke="${colour}"/>
<text class="name" x="${x + 18}" y="${y + 29}">${safe(title)}</text>
${words.map((w1, n) => `<text class="words" x="${x + 18}" y="${y + 51 + n * 19}">${safe(w1)}</text>`).join('\n')}`;
  const parts = [
    ['V8', ['bytecode, every step', 'WASM, values'], c.violet],
    ['Blink', ['readings of the browser,', 'storage, timers'], c.amber],
    ['Network', ['requests, answers,', 'sockets, channels'], c.mint],
    ['Workers', ['frames, workers,', 'code from eval'], c.blue],
  ];
  const engine = parts.map(([title, words, colour], n) => box(52 + n * 200, 176, 184, 98, title, words, colour));
  const lines = parts.map(
    ([, , colour], n) =>
      `<path class="thread" style="animation-delay:${n * -0.5}s" stroke="${colour}" d="M${144 + n * 200} 274C${144 + n * 200} 322 452 306 452 346"/>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1116 510" role="img" aria-label="C1 records inside the engine, below the page, and analyses outside of it">
<style>
  text { font: 14px ${SANS}; fill: ${c.ink}; }
  .name { font-weight: 650; font-size: 16px; }
  .words { fill: ${c.soft}; }
  .side { fill: ${c.soft}; font-size: 15px; }
  .thread { fill: none; stroke-width: 1.8; stroke-dasharray: 3 9; animation: run 2.4s linear infinite; }
  @keyframes run { to { stroke-dashoffset: -48 } }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important } }
</style>
<rect width="1116" height="510" rx="18" fill="${c.page}"/>
${box(52, 32, 784, 76, 'The page', ['runs its own scripts, and none of ours among them'])}
<path d="M36 132H852" stroke="${c.soft}" stroke-dasharray="2 6"/>
<text class="side" x="880" y="66">Nothing is wrapped,</text>
<text class="side" x="880" y="88">nothing is injected.</text>
<text class="side" x="880" y="214">C++ inside the engine</text>
<text class="side" x="880" y="236">writes down what happens.</text>
${engine.join('\n')}
${lines.join('\n')}
${box(252, 348, 400, 56, 'Recorder', [], c.mint)}
<text class="words" x="346" y="377">requests, values and calls, in order</text>
<path class="thread" stroke="${c.mint}" d="M452 404V430"/>
${['Decompile', 'Follow a value', 'Replay', 'Compare', 'Agents'].map((name, n) => `<rect x="${52 + n * 160}" y="432" width="144" height="46" rx="10" fill="${c.card}" stroke="${c.rule}"/><text class="name" x="${124 + n * 160}" y="460" text-anchor="middle">${name}</text>`).join('\n')}
<text class="side" x="880" y="376">Outside of the page,</text>
<text class="side" x="880" y="398">while it runs or later.</text>
</svg>
`;
}

fs.mkdirSync(OUT, { recursive: true });
for (const [theme, colours] of Object.entries(THEMES))
  for (const [name, draw] of Object.entries({ hero, layers })) {
    const file = path.join(OUT, `${name}-${theme}.svg`);
    fs.writeFileSync(file, draw(colours).replace(/\n{2,}/g, '\n'));
    console.log(path.relative(process.cwd(), file));
  }
