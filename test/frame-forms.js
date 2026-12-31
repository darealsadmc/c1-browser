// Stack VMs that differ only in where the frame of a call is kept. Each runs fib by calls of itself, and `more` adds
// an instruction 4 of its own.
const FIB = '[1,0, 0,2, 2, 6,10, 1,0, 5, 1,0,0,-1,3, 7,0, 1,0,0,-2,3, 7,0, 3, 5]';

const loop = ({ call, back, slot = 'a', more = '' }) => `for (;;) switch (c[p++]) {
  case 0: s.push(c[p++]); break;
  case 1: s.push(${slot}); p++; break;
  case 2: { const b = s.pop(); s.push(+(s.pop() < b)); break; }
  case 3: s.push(s.pop() + s.pop() | 0); break;
  ${more}
  case 5: ${back}
  case 6: { const t = c[p++]; if (!s.pop()) p = t; break; }
  case 7: { const t = c[p++]; ${call} }
}`;
const LISTS = {
  call: 'q.push(p); q.push(a); a = s.pop(); p = t; break;',
  back: 'if (!q.length) return s.pop(); a = q.pop(); p = q.pop(); break;',
};
const OBJECTS = {
  call: 'q.push({ p, a }); a = s.pop(); p = t; break;',
  back: '{ if (!q.length) return s.pop(); const o = q.pop(); p = o.p; a = o.a; break; }',
};
// The list of a frame is taken apart, which V8 does with an iterator.
const PAIR = 'q.push([p, a]); a = s.pop(); p = t; break;';
const APART = { call: PAIR, back: 'if (!q.length) return s.pop(); [p, a] = q.pop(); break;' };
const NAMED = {
  call: PAIR,
  back: '{ if (!q.length) return s.pop(); const [to, was] = q.pop(); p = to; a = was; break; }',
};
const CHAIN = {
  call: 'e = { a: s.pop(), up: e, back: p }; p = t; break;',
  back: '{ if (!e.up) return s.pop(); p = e.back; e = e.up; break; }',
  slot: 'e.a',
};
const withLists = (how, code = FIB, begin = 'a = n') =>
  `function f(n) { const c = ${code}, s = [], q = []; let p = 0, ${begin}; ${loop(how)} }`;

export const FORMS = {
  'one by one in a list': withLists(LISTS),
  'as objects in a list': withLists(OBJECTS),
  'as a chain of objects': `function f(n) {
    const c = ${FIB}, s = []; let p = 0, e = { a: n, up: null }; ${loop(CHAIN)} }`,
};

// They are read, but not yet as variables of the function.
export const TAKEN_APART = { 'into variables of the VM': withLists(APART), 'into constants': withLists(NAMED) };

// What a rule about frames could take for its own although it is not: the function `f` is called with one number.
const fibWith = (end) => FIB.replace('3, 5]', `3, ${end}, 5]`);
export const HOSTILE = {
  // Any place of the stack can be the one, also one of a call that waits.
  'the input says which place of the stack is written': withLists(
    { ...LISTS, more: 'case 4: { const v = s.pop(); s[v & 1] = 100; break; }' },
    fibWith('1,0, 4'),
  ),
  'the input says which register of another call is written': withLists(
    { ...LISTS, more: 'case 4: { const v = s.pop(); if (q.length > 3) q[(v & 1) * 2 + 1] = 1; break; }' },
    fibWith('1,0, 4'),
  ),
  // Somebody else has the stack, and changes it.
  'a function of the page has the stack': `const seen = []; const watch = (list) => { list[0] += 5; };
    ${withLists({ ...LISTS, more: 'case 4: seen.push(s); seen.forEach(watch); seen.length = 0; break;' }, fibWith('4'))}`,
  // It got there before the program began, once in an object and once in a variable of the page.
  'the page got the stack before': `const held = {}; const bump = () => { if (held.s.length) held.s[0] += 5; };
    ${withLists({ ...LISTS, more: 'case 4: bump(); break;' }, fibWith('4'), 'a = (held.s = s, n)')}`,
  'the page got the registers before': `var leak; const bump = () => { if (leak.length) leak[leak.length - 1] = 1; };
    ${withLists({ ...LISTS, more: 'case 4: bump(); break;' }, fibWith('4'), 'a = (leak = q, n)')}`,
  // The variable holds another list later, so an entry of the first one has no name in it.
  'a table is another one each time': withLists(
    { ...LISTS, more: 'case 4: s.push(s.pop() + k[0] | 0); k = [k[1], k[0] + 1]; break;' },
    fibWith('4'),
    'a = n, k = [3, 4]',
  ),
  // One of two lists, and the input came in a list as well.
  'the input chooses a list': withLists(
    { ...LISTS, more: 'case 4: s.push(s.pop() + l[c[p++]] | 0); break;' },
    fibWith('4,1, 4,2'),
    'a = n, l = [[3, 14, 15], [92, 65, 35]][n & 1]',
  ),
  // What a register begins with was worked out of the input before the first instruction.
  'a register begins with something of the input': withLists(LISTS, FIB, 'a = (n * 2 + 1) % 10'),
  // Which one it is was decided by the input, and both stand in the code.
  'the input chose what a register begins with': withLists(LISTS, FIB, 'a = 3; if (n > 5) a = 9'),
  // The function at 16 goes back to 13, wherever it was called from, if its parameter is less than 3.
  'the program changes where it goes back to': withLists(
    { ...LISTS, more: 'case 4: q[q.length - 2] = s.pop(); break;' },
    `[1,0, 7,16, 0,50, 3, 0,1, 7,16, 0,70, 3, 5, 5,
      1,0, 0,3, 2, 6,29, 0,5, 0,13, 4, 5, 0,9, 5]`,
  ),
};

const ONLY_READ = '[1, 7,12, 1, 0,3, 3, 7,12, 8, 3, 5, 1, 0,5, 3, 4, 1, 5]';
const FILLED = '[1,0, 7,8, 8, 3, 5,0, 1,0, 0,5, 3, 4, 1,0, 5]'; // Its function writes n + 5 there and gives n
// The interpreter runs a second program from inside of the first one, which calls a function that writes a variable of
// the interpreter. The second one never calls a function, so its list of frames stays as it was made.
const inside = (write, read, { begin = '[]', program = ONLY_READ } = {}) => `let acc = 0;
  const box = { n: 0 };
  const inner = [9, 0,1, 3, 9, 3, 0,2, 3, 9, 3, 5];
  const f = (n) => {
    acc = 0;
    return run(${program}, n);
  };
  function run(c, a) { const s = [], q = ${begin}; let p = 0; ${loop({
    call: 'q.push(p); q.push(a); a = s.pop(); p = t; break;',
    back: 'if (q.length < 2) return s.pop(); a = q.pop(); p = q.pop(); break;',
    more: `case 4: ${write} = s.pop(); break; case 8: s.push(run(inner, 0)); break; case 9: s.push(${read}); break;`,
  })} }`;
export const INSIDE = {
  'in a variable': inside('acc', 'acc'),
  'in an object': inside('box.n', 'box.n'),
  'with something in the list of frames': inside('acc', 'acc', { begin: '[7]' }),
  'in a variable that it fills': inside('acc', 'acc', { program: FILLED }),
  'in an object that it fills': inside('box.n', 'box.n', { program: FILLED }),
};
