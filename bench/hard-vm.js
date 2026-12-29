// A test VM with the habits of real protections, to find where the lifter breaks before a real target does:
//   - each program byte is masked with a key that changes at every read and starts again wherever a jump can go
//   - registers hold numbers, texts, arrays, objects and functions
//   - functions of its own, with return addresses and saved registers on a stack
//   - errors that are caught inside the VM
//   - handlers with two meanings, chosen by an operand, and with calculations that lead nowhere
//   - texts that are put together from characters while it runs
// `source(input)` is a script whose last value is the result, `expected(input)` the same in plain JavaScript.

const OPS = [
  'NUM',
  'CHAR',
  'MOVE',
  'MATH',
  'TEST',
  'JUMP',
  'IF',
  'CALL',
  'RET',
  'GET',
  'SET',
  'INVOKE',
  'TRY',
  'THROW',
  'NEW',
  'END',
];
const SUB = { add: 0, xor: 1, mul: 2, shr: 3, shl: 4, or: 5, and: 6 };

function assemble(seed) {
  const opcode = Object.fromEntries(OPS.map((name, n) => [name, (n * 37 + seed * 11) & 255]));
  const code = [];
  const labels = new Map();
  const later = [];
  const label = (name) => labels.set(name, code.length);
  const to = (name) => {
    later.push([code.length, name]);
    return [0, 0];
  };
  const op = (name, ...operands) => code.push(opcode[name], ...operands.flat());
  const num = (r, v) => op('NUM', r, v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255);
  const word = (r, s) => {
    op('NEW', r, 0);
    for (const c of s) op('CHAR', r, c.charCodeAt(0) ^ 85);
  };
  // Jumps need the place of their operand, so they are written by hand.
  const jump = (name) => {
    code.push(opcode.JUMP);
    code.push(...to(name));
  };
  const when = (r, name) => {
    code.push(opcode.IF, r);
    code.push(...to(name));
  };
  const call = (name) => {
    code.push(opcode.CALL);
    code.push(...to(name));
    labels.set(`after ${code.length}`, code.length); // Where it comes back to
  };
  const attempt = (name) => {
    code.push(opcode.TRY);
    code.push(...to(name));
  };

  // r0 host  r1 result  r2.. scratch
  num(1, 0x9747b28c);
  word(2, 'name');
  op('GET', 3, 0, 2); // host.name
  call('hash');
  word(2, 'list');
  op('GET', 4, 0, 2);
  word(2, 'length');
  op('GET', 5, 4, 2);
  num(6, 0);
  num(8, 1);
  label('each');
  op('TEST', 7, 6, 5);
  when(7, 'body');
  jump('done');
  label('body');
  op('GET', 9, 4, 6);
  op('MATH', SUB.xor, 1, 9);
  num(10, 0x5bd1e995);
  op('MATH', SUB.mul, 1, 10);
  op('MATH', SUB.add, 6, 8);
  jump('each');
  label('done');
  attempt('caught');
  word(2, 'missing');
  op('INVOKE', 9, 0, 2); // throws: host.missing is no function
  op('MATH', SUB.add, 1, 8);
  label('caught');
  word(2, 'tag');
  op('INVOKE', 3, 0, 2); // host.tag()
  call('hash');
  op('END', 1);
  // r1 = r1 mixed with every character of r3. Uses r11 to r15.
  label('hash');
  num(11, 0);
  word(12, 'length');
  op('GET', 13, 3, 12);
  label('next');
  op('TEST', 14, 11, 13);
  when(14, 'more');
  op('RET');
  label('more');
  word(12, 'charCodeAt');
  op('INVOKE', 15, 3, 12); // r15 = r3.charCodeAt(r11)
  op('MATH', SUB.xor, 1, 15);
  num(15, 0x1000193);
  op('MATH', SUB.mul, 1, 15);
  num(15, 1);
  op('MATH', SUB.add, 11, 15);
  jump('next');

  for (const [at, name] of later) [code[at], code[at + 1]] = [labels.get(name) & 255, labels.get(name) >>> 8];
  // The key starts at each target of a jump, call or error, so every stretch between two of them is masked on its
  // own.
  const starts = new Set([0, ...labels.values()]);
  return { code, opcode, starts };
}

export function hard(seed = 3) {
  const { code, opcode, starts } = assemble(seed);
  // Where the key starts again when code is reached by falling through is known to the VM: there is a bit for it.
  let key = 0;
  const masked = code.map((byte, at) => {
    if (starts.has(at)) key = (at * 7 + 91) & 255;
    const out = byte ^ key;
    key = (key * 5 + 17 + byte) & 255;
    return out;
  });
  const o = opcode;
  const marks = [...starts].sort((a, b) => a - b);
  const source = (
    input,
  ) => `var C=[${masked}],M=[${marks}],host=${JSON.stringify(input)};host.tag=function(){return "t"+this.name.length};
function vm(h){var p=0,k=0,r=[h],st=[],tr=[],on=1,junk=1;
function b(){if(M.indexOf(p)>=0)k=(p*7+91)&255;var x=C[p++]^k;k=(k*5+17+x)&255;return x}
function w(){return b()|b()<<8}
var H={};
H[${o.NUM}]=function(){var a=b();r[a]=b()|b()<<8|b()<<16|b()<<24};
H[${o.CHAR}]=function(){var a=b();r[a]+=String.fromCharCode(b()^85)};
H[${o.MOVE}]=function(){var a=b();r[a]=r[b()]};
H[${o.MATH}]=function(){var f=b(),a=b(),c=b(),y=r[c];junk=junk*3+a&1023;switch(f){case 0:r[a]=r[a]+y|0;break;case 1:r[a]=r[a]^y;break;case 2:r[a]=Math.imul(r[a],y);break;case 3:r[a]=r[a]>>>y;break;case 4:r[a]=r[a]<<y;break;case 5:r[a]=r[a]|y;break;default:r[a]=r[a]&y}};
H[${o.TEST}]=function(){var a=b(),c=b(),d=b();junk^=c;r[a]=r[c]<r[d]};
H[${o.JUMP}]=function(){p=w()};
H[${o.IF}]=function(){var a=b(),t=w();if(r[a])p=t};
H[${o.CALL}]=function(){var t=w();st.push(p);p=t};
H[${o.RET}]=function(){p=st.pop()};
H[${o.GET}]=function(){var a=b(),c=b(),d=b();r[a]=r[c][r[d]]};
H[${o.SET}]=function(){var a=b(),c=b(),d=b();r[a][r[c]]=r[d]};
H[${o.INVOKE}]=function(){var a=b(),c=b(),d=b();r[a]=r[c][r[d]](r[11])};
H[${o.TRY}]=function(){tr.push(w())};
H[${o.THROW}]=function(){throw r[b()]};
H[${o.NEW}]=function(){var a=b();r[a]=b()?[]:""};
H[${o.END}]=function(){on=0;junk=b()};
while(on){try{H[b()]()}catch(e){if(!tr.length)throw e;p=tr.pop()}}
return r[1]}
vm(host)`;
  // What the program above means.
  const expected = ({ name, list }) => {
    let h = 0x9747b28c | 0;
    const mix = (s) => {
      for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x1000193);
    };
    mix(name);
    for (const v of list) h = Math.imul(h ^ v, 0x5bd1e995);
    mix(`t${name.length}`);
    return h;
  };
  return { source, expected, opcode, code, length: code.length };
}
