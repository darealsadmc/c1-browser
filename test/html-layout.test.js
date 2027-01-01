// A page laid out to be read: where its lines begin, and that no character of it is lost or moved.
import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutOf, piecesOf, textOf } from '../src/code-layout.js';
import { htmlLayout, PART } from '../src/html-layout.js';
import { KIND } from '../src/tokens.js';

const shown = (html) => textOf(html, htmlLayout(html));
// Every character that is no space is on the screen once, at its place in the file.
function isWhole(html) {
  const layout = htmlLayout(html);
  const seen = new Uint8Array(html.length);
  for (let line = 0; line < layout.pretty.size; line++) {
    if (line) assert.ok(layout.pretty.at[line] > layout.pretty.at[line - 1], `line ${line}`);
    for (const { at, text, added } of piecesOf(html, layout, line)) {
      if (added) continue;
      assert.equal(html.slice(at, at + text.length), text);
      for (let n = at; n < at + text.length; n++) seen[n]++;
    }
  }
  const lost = [...html].findIndex((c, n) => (/\s/.test(c) ? seen[n] > 1 : seen[n] !== 1));
  assert.equal(lost, -1, `${html.slice(lost, lost + 20)} at ${lost}`);
}

test('elements that stand by themselves have lines, words and links stay in theirs', () => {
  const html =
    '<!doctype html><html><body><!-- one --><p>A <b>bold</b> word<ul><li>one<li>two <a href="/x">x</a></ul>' +
    '<table><tr><td>1<td>2</table><br><div></div><pre> a\n  b</pre></body></html>';
  assert.equal(
    shown(html),
    `<!doctype html>
<html>
  <body>
    <!-- one -->
    <p>A <b>bold</b> word
    <ul>
      <li>one
      <li>two <a href="/x">x</a>
    </ul>
    <table>
      <tr>
        <td>1
        <td>2
    </table>
    <br>
    <div></div>
    <pre> a
  b</pre>
  </body>
</html>`,
  );
  isWhole(html);
});

test('scripts, styles and JSON in a page are laid out as what they are, with their functions', () => {
  const html =
    '<head><style>a{color:red}</style><script>function f(a){return a}</script>' +
    '<script type="application/json">{"a":{"b":1}}</script><script type="text/template"><p>x</p></script></head>';
  assert.equal(
    shown(html),
    `<head>
  <style>
    a {
      color: red
    }
  </style>
  <script>
    function f(a) {
      return a
    }
  </script>
  <script type="application/json">
    {
      "a": {
        "b": 1
      }
    }
  </script>
  <script type="text/template"><p>x</p></script>
</head>`,
  );
  isWhole(html);
  const { tokens, pretty } = htmlLayout(html);
  const [f] = tokens.functions;
  assert.equal(html.slice(f.at, tokens.ends[f.close]), 'function f(a){return a}');
  // Each fold ends at the line that closes what its line opens.
  const lines = shown(html).split('\n');
  const folds = [...pretty.fold].flatMap((to, n) => (to ? [[lines[n].trim(), lines[to].trim()]] : []));
  assert.deepEqual(folds, [
    ['<head>', '</head>'],
    ['<style>', '</style>'],
    ['a {', '}'],
    ['<script>', '</script>'],
    ['function f(a) {', '}'],
    ['<script type="application/json">', '</script>'],
    ['{', '}'],
    ['"a": {', '}'],
  ]);
});

test('a name, its value and a text are told apart', () => {
  const html = '<a href=/x title="a > b" on>c (d)</a>';
  const { tokens } = htmlLayout(html);
  const all = Array.from({ length: tokens.size }, (_, n) => n);
  const of = (kind, part = PART.tag) =>
    all
      .filter((n) => tokens.kinds[n] === kind && tokens.parts[n] === part)
      .map((n) => html.slice(tokens.starts[n], tokens.ends[n]));
  assert.deepEqual(of(KIND.keyword), ['a', 'a']);
  assert.deepEqual(of(KIND.name), ['href', 'title', 'on']);
  assert.deepEqual(of(KIND.string), ['/x', '"a > b"']);
  assert.deepEqual(of(KIND.name, PART.text), ['c', '(d)']);
});

test('what is wrong, cut or made to be slow is laid out as far as it goes', { timeout: 60000 }, () => {
  for (const html of [
    '',
    'only words',
    '</b></i>a < b && c > d <3',
    '<p>a<div>b</p>c</div></div>',
    '<div class="never closed',
    '<div a b=',
    '<!-- never closed <p>',
    '<script>if (a < b) { "</b>"',
    '<script>var a = "<script>"</script><p>',
    '<textarea>\n a\n</textarea><svg><path d="M0 0"/></svg>',
    `<img src="data:${'a'.repeat(3000)}"><p title="one\ntwo ${'b'.repeat(900)}\nthree">x</p>`,
  ])
    isWhole(html);
  const many = 200_000;
  for (const [name, html] of Object.entries({
    deep: '<div>'.repeat(many),
    'closed wrongly': '<b>'.repeat(many) + '</i>'.repeat(many),
    signs: '<'.repeat(5 * many),
    attributes: `<a ${'x '.repeat(many)}`,
    scripts: '<script>'.repeat(many),
  })) {
    const began = performance.now();
    htmlLayout(html);
    const took = performance.now() - began;
    assert.ok(took < 8000, `${name}: ${Math.round(took)} ms`);
  }
});

test('a file as it is folds where its brackets are, and says how far it moves lines in', () => {
  const js = 'function a() {\n    if (b) {\n        c();\n    }\n    d([\n    ]);\n}\n';
  const { raw } = layoutOf(js);
  // `d([` hides nothing, so it has no fold.
  assert.deepEqual([...raw.fold], [6, 3, 0, 0, 0, 0, 0, 0]);
  assert.equal(raw.step, 4);
  assert.equal(layoutOf('a\n\tb\n\t\tc').raw.step, 4);
  assert.equal(layoutOf('a\n  b\n    c\n      d').raw.step, 2);
});
