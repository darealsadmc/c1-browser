// The trace has the first 1,024 characters of a text. The whole one is looked for in the scripts, without parsing them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { longTexts } from '../src/long-texts.js';

const REST = 'z'.repeat(2000);
const START = 'A\n"\t\\é{7';
const whole = START + REST;
const find = (...sources) =>
  longTexts(sources.map((source) => ({ kind: 'ScriptCompiled', fields: { source } }))).whole(
    whole.slice(0, 1024),
    whole.length,
  );
const units = (write) => START.split('').map((c) => write(c.charCodeAt(0))).join(''); // prettier-ignore

const WAYS = {
  'as JSON': JSON.stringify(whole),
  'in single quotes': `'A\\n"\\t\\\\é{7${REST}'`,
  'as a template with its lines': `\`A\r\n"\t\\\\é{7${REST}\``,
  'over two lines': `"A\\n\\"\\t\\\\\\\r\né{7${REST}"`,
  '\\x': `"${units((n) => `\\x${n.toString(16).padStart(2, '0')}`)}${REST}"`,
  '\\u': `"${units((n) => `\\u${n.toString(16).toUpperCase().padStart(4, '0')}`)}${REST}"`,
  '\\u{}': `"${units((n) => `\\u{0${n.toString(16)}}`)}${REST}"`,
  octal: `"${units((n) => `\\${n.toString(8).padStart(3, '0')}`)}${REST}"`,
};
for (const [name, literal] of Object.entries(WAYS)) {
  test(`a long text is found when it is written ${name}`, () => {
    assert.equal(find(`other(${JSON.stringify(REST)})`, `run({ code: ${literal} })`), whole);
  });
}

test('a quote inside of a text or a pattern does not hide the text', () => {
  assert.equal(find(`/['"\`]/.test("it's"); run(${JSON.stringify(whole)})`), whole);
  assert.equal(find(`run(\`\${name}${whole.replace('\\', '\\\\').replace('{', '\\{')}\${"}"}\`)`), whole);
});

test('nothing is made up', () => {
  assert.equal(find(`run(${JSON.stringify(`B${whole.slice(1)}`)})`), null);
  assert.equal(find(`run(${JSON.stringify(whole)}, ${JSON.stringify(`${whole.slice(0, -1)}y`)})`), null, 'two of them');
});
