// A flattened function inside of another one: its state travels through objects, lists and a function in a property.
// Each script writes down what it does in `said`, and has to do the same after the clean-up.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

const run = (code) => {
  const page = vm.createContext({ said: [] });
  let end = 'end';
  try {
    vm.runInContext(code, page, { timeout: 2000 });
  } catch (e) {
    end = e.name;
  }
  return JSON.stringify([page.said, end]);
};
const LOOP = `while (sum(o.own.s) !== 9) { switch (sum(o.own.s)) {
    case 3: said.push('a' + o.own.x); o.own.s[0] += 2; break;
    case 5: o.outer.sum = (o.outer.sum || 0) + o.own.x; o.own.s[1] += 4; break;
    case 7: said.push('never'); o.own.s[0] = 1; break;
  } }
  return o.own.x * 2;`;
const whole = ({
  take = '[o.own.s, o.own.x] = list;',
  relay = 'return inner({ outer: o.outer, own: {} }, all);',
  uses = "said.push((1, o.outer.call)([1, 2], x)); said.push(o.outer.call([1, 2], 'b'));",
  before = '',
  after = '',
  loop = LOOP,
} = {}) => `(function () {
  function sum(list) { var all = 0; for (var n = 0; n < list.length; n++) all += list[n]; return all; }
  function inner(o, list) { ${take} ${loop} }
  function outer(x, o = { outer: {} }) {
    ${before}
    o.outer.call = function (...all) { ${relay} };
    ${uses}
    said.push(o.outer.sum);
    ${after}
  }
  outer(4); outer(5);
})();`;

const cleaned = async (source) => {
  const made = await deobfuscate(source);
  assert.equal(run(made.code), run(source), `${source}\n=====\n${made.code}`);
  assert.deepEqual(made.notes.filter((n) => n.startsWith('the step ')), []); // prettier-ignore
  return made;
};
const OPENED = {
  'as js-confuser writes it': {},
  'a call with less than the list takes': { uses: 'said.push(o.outer.call([1, 2]));' },
  'a call with more': { uses: "said.push(o.outer.call([1, 2], 'c', said.push('more')));" },
  'a value for what is missing': {
    take: "[o.own.s, o.own.x = said.push('other')] = list;",
    uses: "o.outer.call([1, 2]); o.outer.call([1, 2], undefined); o.outer.call([1, 2], null); o.outer.call([1, 2], 'd');",
  },
  'arguments that do something keep their order': {
    uses: "o.outer.call([1, 2], said.push('first')); o.outer.call([1, 2], (said.push('second'), 'e'));",
  },
};
for (const [name, parts] of Object.entries(OPENED))
  test(`the inner loop is opened: ${name}`, async () => {
    const source = whole(parts);
    assert.match(run(source), /"end"\]$/);
    const { code, counts } = await cleaned(source);
    assert.equal(counts.unflattened, 1, code);
    assert.doesNotMatch(code, /while|switch|never/);
  });

// In each of these the call could reach another function, or the list and the objects could be seen by others.
const STAY = {
  'the page changes the object': {
    uses: "Object.assign(o.outer, { call: function () { return 'other'; } }); said.push(o.outer.call([1, 2], x));",
  },
  'the page gets it in a list': {
    uses: "Object.assign([o.outer][0], { call: function () { return 'other'; } }); said.push(o.outer.call([1, 2], x));",
  },
  'the function in the property does something first': {
    relay: "return inner({ outer: o.outer, own: {}, more: said.push('relay') }, all);",
    uses: "o.outer.call([1, 2], said.push('argument'));",
  },
  'all that it got is used twice': {
    relay: 'return inner({ outer: o.outer, own: {} }, all, all);',
    uses: "o.outer.call([1, 2], said.push('argument'));",
  },
  'the property gets another function': {
    uses: 'o.outer.call = function (list, x) { return x; }; said.push(o.outer.call([1, 2], x));',
  },
  'the called function writes the property': {
    take: "[o.own.s, o.own.x] = list; o.outer.call = function () { return 'other'; };",
  },
  'a key that is not known': { uses: "var k = 'ca' + (x ? 'll' : 'l'); said.push(o.outer[k]([1, 2], x));" },
  'the relay is given away': { uses: 'var f = o.outer.call; said.push(f([1, 2], x));' },
  'all arguments of another list': { uses: 'var both = [[1, 2], x]; said.push(o.outer.call(...both));' },
  'the list is used once more': { take: '[o.own.s, o.own.x] = list; said.push(list.length);' },
  'the function asks for its arguments': { take: '[o.own.s, o.own.x] = list; said.push(arguments.length);' },
  'the call comes from a function that runs earlier': {
    before: 'function early() { return o.outer.call([1, 2], x); } try { early(); } catch (e) { said.push(e.name); }',
    uses: 'said.push(early());',
  },
};
for (const [name, parts] of Object.entries(STAY))
  test(`it does the same when ${name}`, async () => {
    const source = whole(parts);
    assert.match(run(source), /"end"\]$/, run(source));
    await cleaned(source);
  });

test('an object of options in ordinary code stays as it is', async () => {
  const source = `(function () {
    function draw(o) { for (let n = 0; n < 3; n++) said.push(o.color + n); }
    draw({ color: 'red', size: 1 });
    draw({ color: 'blue', size: 2 });
  })();`;
  const { code } = await cleaned(source);
  assert.match(code, /color: 'red'/);
});

test('a loop with calls of the inner function is opened a round later, with the new arguments', async () => {
  // The outer loop calls inner() while the parameters of inner() change.
  const source = `(function () {
    function sum(list) { var all = 0; for (var n = 0; n < list.length; n++) all += list[n]; return all; }
    function inner(o, list) { [o.own.s, o.own.x] = list; ${LOOP} }
    function outer(x) {
      var at = 1, all = { sum: 0 };
      while (at !== 9) { switch (at) {
        case 1: said.push(inner({ outer: all, own: {} }, [[1, 2], x])); at = 4; break;
        case 4: said.push(all.sum); at = 9; break;
        case 6: at = 1; break;
      } }
    }
    outer(4); outer('b');
  })();`;
  const { code, counts } = await cleaned(source);
  assert.equal(counts.unflattened, 2, code);
  assert.doesNotMatch(code, /while|switch|never/);
});
