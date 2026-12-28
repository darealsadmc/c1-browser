// VMs whose programs have functions of their own, made in the ways that real VMs use. Each entry has the source for
// given arguments and the same in plain JavaScript.

// A table of handlers, and a program with names instead of addresses: `:name` stands for a place, `name` for its
// address.
function assemble(program, opcodes) {
  const code = [];
  const labels = new Map();
  for (const word of program.trim().split(/\s+/)) {
    if (word.startsWith(':')) labels.set(word.slice(1), code.length);
    else code.push(word);
  }
  return code.map((w) => opcodes[w] ?? labels.get(w) ?? Number(w));
}

// Arguments, results and return addresses share one stack; a function takes its arguments from below its address.
// fact(n) = n < 2 ? 1 : fact(n - 1) * n        area(a, b) = fact(a) + fact(b)
const STACK = { PUSH: 1, ARG: 2, LESS: 3, IF: 4, CALL: 5, RET: 6, SUB: 7, MUL: 8, ADD: 9, INPUT: 10, END: 11 };
const factorial = assemble(
  `INPUT 0 CALL fact INPUT 1 CALL fact ADD END
   :fact ARG 2 PUSH 2 LESS IF small
         ARG 2 ARG 3 PUSH 1 SUB CALL fact MUL RET 1
   :small PUSH 1 RET 1`,
  STACK,
);
const stack = ([a, b]) => `var C=[${factorial}];function run(d){var s=[],p=0,on=1,x,y;var H=[0,
function(){s.push(C[p++])},function(){s.push(s[s.length-C[p++]])},function(){y=s.pop();x=s.pop();s.push(x<y?1:0)},
function(){x=C[p++];if(s.pop())p=x},function(){x=C[p++];s.push(p);p=x},
function(){x=C[p++];y=s.pop();p=s.pop();s.length-=x;s.push(y)},
function(){y=s.pop();x=s.pop();s.push(x-y)},function(){y=s.pop();x=s.pop();s.push(Math.imul(x,y))},
function(){y=s.pop();x=s.pop();s.push(x+y|0)},function(){s.push(d[C[p++]])},function(){on=0}];
while(on)H[C[p++]]();return s.pop()}run([${[a, b]}])`;

// Registers that all functions share, a list of return addresses, and a function that saves what it needs itself.
// fib(n) = n < 2 ? n : fib(n - 1) + fib(n - 2), in r1 with the result in r0
const REGISTER = { SET: 1, LESS: 2, IF: 3, CALL: 4, RET: 5, SAVE: 6, LOAD: 7, SUB: 8, ADD: 9, MOVE: 10, END: 11 };
const fibonacci = assemble(
  `SET 2 2 SET 3 1 CALL fib END
   :fib LESS 4 1 2 IF 4 small
        SAVE 1 SUB 1 1 3 CALL fib LOAD 1
        SAVE 0 SUB 1 1 2 CALL fib LOAD 5
        ADD 0 0 5 RET
   :small MOVE 0 1 RET`,
  REGISTER,
);
const registers = ([n]) => `var C=[${fibonacci}];function run(n){var r=[0,n],p=0,on=1,back=[],kept=[],a,b,c;var H=[0,
function(){a=C[p++];r[a]=C[p++]},function(){a=C[p++];b=C[p++];c=C[p++];r[a]=r[b]<r[c]},
function(){a=C[p++];b=C[p++];if(r[a])p=b},function(){a=C[p++];back.push(p);p=a},function(){p=back.pop()},
function(){kept.push(r[C[p++]])},function(){a=C[p++];r[a]=kept.pop()},
function(){a=C[p++];b=C[p++];c=C[p++];r[a]=r[b]-r[c]},function(){a=C[p++];b=C[p++];c=C[p++];r[a]=r[b]+r[c]|0},
function(){a=C[p++];r[a]=r[C[p++]]},function(){on=0}];
while(on)H[C[p++]]();return r[0]}run(${n})`;

// A function of the program is a function of JavaScript that starts the interpreter again at an address.
// gcd(a, b) = b ? gcd(b, a % b) : a            the program: gcd(a, b) * 1000 + gcd(b, 12)
const CLOSURE = { NUM: 1, FUNC: 2, ARG: 3, CALL2: 4, MOD: 5, IF: 6, RET: 7, MUL: 8, ADD: 9 };
const divisor = assemble(
  `FUNC 0 gcd ARG 1 0 ARG 2 1 CALL2 3 0 1 2 NUM 4 1000 MUL 3 3 4
   NUM 5 12 CALL2 6 0 2 5 ADD 3 3 6 RET 3
   :gcd ARG 1 0 ARG 2 1 IF 2 more RET 1
   :more MOD 3 1 2 FUNC 0 gcd CALL2 4 0 2 3 RET 4`,
  CLOSURE,
);
const closures = ([a, b]) => `var C=[${divisor}];function run(p,d){var r=[],x,y,z,w,o;for(;;){switch(C[p++]){
case 1:x=C[p++];r[x]=C[p++];break;case 2:x=C[p++];r[x]=make(C[p++]);break;case 3:x=C[p++];r[x]=d[C[p++]];break;
case 4:x=C[p++];y=C[p++];z=C[p++];w=C[p++];r[x]=r[y](r[z],r[w]);break;case 5:x=C[p++];y=C[p++];z=C[p++];r[x]=r[y]%r[z];break;
case 6:x=C[p++];y=C[p++];if(r[x])p=y;break;case 7:return r[C[p]];case 8:x=C[p++];y=C[p++];z=C[p++];r[x]=r[y]*r[z];break;
case 9:x=C[p++];y=C[p++];z=C[p++];r[x]=r[y]+r[z];break}}}
function make(at){return function(){return run(at,arguments)}}run(0,[${[a, b]}])`;

// A handler starts the interpreter again itself, with an address and a list of arguments.
// sum(n) = n < 1 ? 0 : n + sum(n - 1)          the program: sum(n) * sum(3)
const DIRECT = { NUM: 1, ARG: 2, RUN: 3, LESS: 4, IF: 5, RET: 6, SUB: 7, ADD: 8, MUL: 9 };
const sums = assemble(
  `ARG 0 0 RUN 1 sum 0 NUM 2 3 RUN 3 sum 2 MUL 4 1 3 RET 4
   :sum ARG 0 0 NUM 1 1 LESS 2 0 1 IF 2 none SUB 3 0 1 RUN 4 sum 3 ADD 5 0 4 RET 5
   :none NUM 6 0 RET 6`,
  DIRECT,
);
const direct = ([n]) => `var C=[${sums}];function run(p,d){var r=[],x,y,z,o;for(;;){o=C[p++];
if(o===1){x=C[p++];r[x]=C[p++]}else if(o===2){x=C[p++];r[x]=d[C[p++]]}
else if(o===3){x=C[p++];y=C[p++];r[x]=run(y,[r[C[p++]]])}else if(o===4){x=C[p++];y=C[p++];z=C[p++];r[x]=r[y]<r[z]}
else if(o===5){x=C[p++];y=C[p++];if(r[x])p=y}else if(o===6)return r[C[p]];
else if(o===7){x=C[p++];y=C[p++];z=C[p++];r[x]=r[y]-r[z]}else if(o===8){x=C[p++];y=C[p++];z=C[p++];r[x]=r[y]+r[z]}
else if(o===9){x=C[p++];y=C[p++];z=C[p++];r[x]=r[y]*r[z]}}}run(0,[${n}])`;

// A function that uses the registers of the one that made it, and an interpreter with a stack that all runs share.
// total = 1; add(n) = n ? (total += n, seen(n - 1)) : 0; add(a); add(b); the result is total
const SCOPE = { NUM: 1, FUNC: 2, ARG: 3, CALL1: 4, ADDUP: 5, IF: 6, RET: 7, LESS1: 8, PUSH: 9, POP: 10 };
const totals = assemble(
  `NUM 0 1 FUNC 1 add ARG 2 0 PUSH 2 CALL1 1 ARG 3 1 PUSH 3 CALL1 1 RET 0
   :add POP 0 IF 0 more RET 0
   :more ADDUP 0 0 LESS1 1 0 FUNC 2 seen PUSH 1 CALL1 2 RET 1
   :seen POP 0 RET 0`,
  SCOPE,
);
const captured = ([a, b]) => `var C=[${totals}],s=[],n=0;function run(p,d,up){var r=[],x,y;for(;;){switch(C[p++]){
case 1:x=C[p++];r[x]=C[p++];break;case 2:x=C[p++];r[x]=make(C[p++],r);break;case 3:x=C[p++];r[x]=d[C[p++]];break;
case 4:x=C[p++];r[x]();break;case 5:x=C[p++];y=C[p++];up[x]=up[x]+r[y];break;case 6:x=C[p++];y=C[p++];if(r[x])p=y;break;
case 7:return r[C[p]];case 8:x=C[p++];r[x]=r[C[p++]]-1;break;case 9:s[n++]=r[C[p++]];break;case 10:r[C[p++]]=s[--n];break}}}
function make(at,up){return function(){return run(at,arguments,up)}}run(0,[${[a, b]}])`;

const fact = (n) => (n < 2 ? 1 : Math.imul(fact(n - 1), n));
const fib = (n) => (n < 2 ? n : (fib(n - 1) + fib(n - 2)) | 0);
const sum = (n) => (n < 1 ? 0 : n + sum(n - 1));
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const add = { source: stack, expected: ([a, b]) => (fact(a) + fact(b)) | 0, seen: [5, 3] };
const both = ([a, b]) => gcd(a, b) * 1000 + gcd(b, 12);
export const functionVms = {
  stack: { ...add, unseen: [[1, 7], [12, 2], [0, 0]] },
  registers: { source: registers, expected: ([n]) => fib(n), seen: [6], unseen: [[0], [3], [11]] },
  closures: { source: closures, expected: both, seen: [84, 36], unseen: [[7, 5], [100, 75]] },
  direct: { source: direct, expected: ([n]) => sum(n) * 6, seen: [4], unseen: [[0], [1], [9]] },
  // Two functions, not one.
  captured: { source: captured, functions: 2, expected: ([a, b]) => 1 + a + b, seen: [4, 0], unseen: [[0, 0], [5, 9]] },
}; // prettier-ignore
