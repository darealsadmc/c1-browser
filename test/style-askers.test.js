// Which line asked for a picture: the one that wants it, or one that only measured after a style had changed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { AFTER_STYLE, afterStyle, loadsItself, styleOf } from '../src/style-askers.js';

// `|` stands where the engine says the script was.
const loads = (code) => loadsItself(code.replace('|', ''), code.indexOf('|'));

test('what the code at that place does decides who asked', () => {
  for (const code of [
    'new Image().src |= "/a.png"',
    'e["src"] |= u',
    'body.style.background |= "url(/a)"',
    'x.className |+= " b"',
    'image.|setAttribute("src", u)',
    'image[|"setAttribute"]("src", u)'.replace('[|"', '|["'),
    'list.|append(picture)',
    'new FontFace("q", u).|load()',
    'sheet.|insertRule(rule)',
  ])
    assert.equal(loads(code), true, code);
  for (const code of [
    'box.|getBoundingClientRect()',
    'getComputedStyle(b).|backgroundImage',
    'box.|offsetWidth',
    'style.|getPropertyValue("src")',
    'box.|innerText',
    'box.scrollTop |= 0',
    // A move within the page works out the style as well.
    'location.hash |= "#a"',
    'location.href |= "#a"',
    'location |= "#a"',
    'location.|replace("#a")',
    'h|[a(12)]',
    'x |== 3',
    'f |=> 3',
  ])
    assert.equal(loads(code), false, code);
});

test('a script that measured is never told as the one who asked', () => {
  const source = 'function B(){\n return box.offsetWidth }\nB()';
  const stack = [
    { script: 1, line: 2, column: 13, fn: 'B' },
    { script: 1, line: 3, column: 1, fn: '' },
  ];
  const told = afterStyle('image', stack, { source });
  assert.deepEqual([told.who, told.stack, told.why[0].gap], [undefined, [], AFTER_STYLE]);
  assert.deepEqual(
    told.why.slice(1).map((w) => w.who.line),
    [2, 3],
    'where it was is still said',
  );
  assert.equal(afterStyle('Image', [{ line: 1, column: 7 }], { source: 'i.src =1' }), null);
  assert.ok(afterStyle('font', stack, undefined), 'without the text of the script it is not certain');
  assert.equal(afterStyle('script', stack, { source }), null, 'only pictures and fonts come from a style');
});

// Found by the verifier in the browser: moving to a place on the same page makes Blink work out the style as well, so
// the picture belongs to an earlier change. Each of these was named as the one who asked.
test('a move to a place on the page is no request for a picture', () => {
  for (const code of ['location.hash |= "#a"', 'location.href |= "#a"', 'location.|replace("#a")'])
    assert.equal(loads(code), false, code);
});

test('since build 53 the engine says who changed the style, and the text of the script is not asked', () => {
  const stack = [
    { script: 1, line: 2, fn: 'changes' },
    { script: 1, line: 9, fn: 'later' },
  ];
  // The place is a measurement by its text, which would decide in an older recording.
  const script = { source: 'x\nbox.offsetWidth' };
  const say = (flags, count, lines = stack) => afterStyle('Image', lines, script, styleOf({ flags, count }));
  assert.equal(say(0), null, 'it comes from no style');
  const sure = say(1, 1);
  assert.deepEqual(
    [sure.who.fn, sure.stack.length, sure.why.map((w) => w.who.fn)],
    ['changes', 2, ['changes', 'later']],
  );
  const several = say(2, 3);
  assert.deepEqual([several.who, several.stack, several.why[1].who.fn], [undefined, [], 'changes']);
  assert.match(several.why[0].gap, /one of 3 lines/);
  assert.match(say(2, 0, []).why[0].gap, /not known/);
  assert.match(say(1, 1, []).why[0].gap, /not known/, 'a place that was lost');
  const nobody = say(3, 0, []);
  assert.deepEqual([nobody.who, nobody.stack, nobody.why.length], [undefined, [], 1]);
  assert.equal(styleOf({}), undefined, 'an older recording');
});
