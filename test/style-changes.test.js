// A picture of a style sheet is asked for when the browser works out the style, often while some code measures
// the page. The engine says which line changed the style (since build 53). In each case another line measures
// right after it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launchQuiet, testBuild } from '../src/browser.js';
import { RecordingReader } from '../src/recording.js';

const skip = !fs.existsSync(testBuild()) && 'needs our own browser build';
const [CERTAIN, ONE_OF, NO_SCRIPT, NO_STYLE] = [1, 2, 3, 0];
// Name of the picture -> the code, what is said, and the text that the line named begins with.
const CASES = {
  inline: [['box.style.background = "url(/inline)";'], CERTAIN, 'box.style'],
  className: [['box.className = "className";'], CERTAIN, 'box.className'],
  classList: [['box.classList.add("classList");'], CERTAIN, 'box.classList'],
  above: [['document.body.classList.toggle("above");'], CERTAIN, 'document.body'],
  beside: [['before.setAttribute("data-on", "beside");'], CERTAIN, 'before.set'],
  inserted: [
    ['box.append(Object.assign(document.createElement("i"), { className: "inserted" }));'],
    CERTAIN,
    'box.append',
  ],
  byHtml: [['box.innerHTML = "<i class=byHtml>x</i>";'], CERTAIN, 'box.innerHTML'],
  sheet: [['document.head.append(sheet);'], CERTAIN, 'document.head'],
  rule: [
    ['document.styleSheets[0].insertRule("#far { border-image: url(/rule) 1; }");'],
    CERTAIN,
    'document.styleSheets',
  ],
  // Somewhere else in the page, so it cannot be the reason.
  elsewhere: [['box.className = "elsewhere";', 'far.className = "other";'], CERTAIN, 'box.className'],
  both: [['document.body.dataset.a = "1";', 'box.className = "both";'], ONE_OF, 'box.className'],
  itself: [['new Image().src = "/itself";'], NO_STYLE, 'new Image'],
};
const RULES = `
  .className { background: url(/className) !important } .classList { background: url(/classList) !important }
  .above #box { background: url(/above) !important } [data-on=beside] + #box { background: url(/beside) !important }
  .inserted { background: url(/inserted) } .byHtml { background: url(/byHtml) }
  #box.elsewhere { background: url(/elsewhere) !important } [data-a] #box.both { background: url(/both) !important }
  #html { background: url(/html) }`;
const setup = `const [box, before, far] = ['box', 'before', 'far'].map((id) => document.getElementById(id));
const sheet = Object.assign(document.createElement('style'), { textContent: '#far { background: url(/sheet) }' });
const measure = () => box.offsetWidth;
const steps = [];`;
const steps = Object.values(CASES).map(([code]) => `steps.push(() => {\n${code.join('\n')}\nmeasure();\n});`);
const CODE = `${setup}\n${steps.join('\n')}
const next = () => (steps.length ? (steps.shift()(), setTimeout(next, 50)) : fetch('/done'));
onload = () => { measure(); setTimeout(next, 100); };`;

test('the line that changed the style is named, not the one that measured', { skip, timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const done = Promise.withResolvers();
  const site = http.createServer((q, r) => {
    if (q.url === '/done') done.resolve();
    if (q.url === '/a.js') r.setHeader('content-type', 'text/javascript');
    if (q.url === '/') r.setHeader('content-type', 'text/html');
    const page = `<!doctype html><link rel=icon href="data:,"><style>${RULES}</style><body><p id=html>x</p><section>
      <b id=before>x</b><div id=box>x</div></section><section><b id=far>x</b></section><script src=/a.js></script>`;
    r.end({ '/': page, '/a.js': CODE }[q.url] ?? '');
  });
  await new Promise((ok) => {
    site.listen(0, '127.0.0.1', ok);
  });
  const record = path.join(dir, 'a.c1rec');
  const browser = launchQuiet(`http://127.0.0.1:${site.address().port}/`, { record, args: ['--headless=new'] });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await done.promise;
  await new Promise((ok) => {
    setTimeout(ok, 500);
  });
  await browser.close();
  site.closeAllConnections();
  site.close();

  const reader = new RecordingReader();
  const asked = [...reader.feed(fs.readFileSync(record)), ...reader.finish()].filter((r) => r.kind === 'RequestStart');
  const ours = new Set(asked.filter((r) => r.fields.url.endsWith('/itself')).map((r) => r.fields.stack[0].script));
  const lines = CODE.split('\n');
  const told = (name) => {
    const all = asked.filter((r) => r.fields.name && new URL(r.fields.url).pathname === `/${name}`);
    assert.equal(all.length, 1, `/${name} was asked for once`);
    const { flags, stack } = all[0].fields;
    return [flags, ours.has(stack?.[0]?.script) ? lines[stack[0].line - 1] : ''];
  };
  for (const [name, [, sure, start]] of Object.entries(CASES)) {
    const [flags, line] = told(name);
    assert.equal(flags, sure, `${name}: ${flags}, ${line}`);
    assert.ok(line.startsWith(start), `${name}: ${line}`);
  }
  // Brave puts a script of its ad blocker into each page, which may have changed a style as well.
  const [sure, line] = told('html');
  assert.ok([NO_SCRIPT, ONE_OF].includes(sure) && line === '', `a style of the HTML: ${sure}, ${line}`);
});
