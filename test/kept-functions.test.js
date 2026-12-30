// #448: a built-in function that waits in a variable is called without the object it belongs to. The recording only
// says `keys`, so the code has to say where that lives, or that it does not know.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answersOthers } from './one-instruction.js';

const MANY = 's.push(f(s.pop()).length * 3)';
const FORMS = {
  'read by the instruction': ['const f = Object.keys; s.push(f(s.pop()).length * 3);'],
  'read before the VM': [`${MANY};`, 'const f = Object.keys;'],
  'taken out of its object': [`const { keys: f } = Object; ${MANY};`],
  'in a table': ['const T = [Array.isArray, Object.keys]; s.push(T[1](s.pop()).length * 3);'],
  'in an object under another name': ['const T = { k: Object.keys }; s.push(T.k(s.pop()).length * 3);'],
  'of a list, on another list': [
    'const l = s.pop(), m = []; m.add = l.push; m.add(l.length); s.push(m.length * 10 + m[0]);',
  ],
  'read by another function': [`const f = get(); ${MANY};`, 'function get() { return Object.keys; }'],
  'its object in a variable as well': [`const o = Object, f = o.keys; ${MANY};`],
  'of JSON': ['const f = JSON.stringify; s.push(f(s.pop()).length);'],
  'of the global object': ['const f = parseInt, l = s.pop(); s.push(f(l[0] + "") + l.length);'],
  'of Reflect, called with a list': ['const f = Reflect.ownKeys; s.push(f(...[s.pop()]).length * 3);'],
};
for (const [name, [body, before]] of Object.entries(FORMS))
  test(`a built-in function in a variable: ${name}`, { skip }, async () => {
    const code = await answersOthers(body, before);
    assert.doesNotMatch(code, /(?<![.\w])(keys|stringify|ownKeys)\(/, code);
  });
