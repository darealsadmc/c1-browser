// Places where JavaScript reads the same letters in another way: line ends, directives, comments of HTML, words that
// can be names, division or a regular expression, and brackets that are needed once something is worked out. The
// clean-up, the printer and the layout may change none of it. Each program is a script; what it says and throws is
// compared.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { layoutOf, textOf } from '../src/code-layout.js';
import { deobfuscate, STEP_NAMES } from '../src/deobfuscate.js';
import { readable } from '../src/readable.js';

const TRAPS = {
  'line ends': [
    'function f(){return /* security token */\n1+1}\nsay(f());',
    'function f(){return /* a\nb */ !0}\nsay(f());',
    'function g(){return {billing:[1,2]}}\nconst r=g()\n["admin","billing"].forEach(x=>say(x));say(r)',
    'var a=1,b=2;a\n++\nb;say(a,b);',
    'x:for(var i=0;i<2;i++){for(;;){break\nx}say(i)}',
    'var async=5;async\nfunction f(){return 1}say(typeof f(),async);',
    'var a="q"+"r"; //say(9)\nsay(a);',
    'function*g(){yield\n!0}say([...g()].length,[...g()][0]);',
    'function f(){return\n!0}say(f());',
    'do;while(0)say(1)',
    'var a=1\n,b=2;var c=a\n+b;say(c)',
    'var a=()=>1\nvar b=a\n(say(2));say(b)',
    'var i=0;say(i)\n;[1].map(x=>say(x))',
    'var a=2;a\n/1/2;say(a)',
  ],
  'comments of HTML': [
    'var a=1 <!-- +say(9)\nsay(a);',
    '<!-- say(9)\nsay(1);',
    'say(1);<!--say(9)\nsay(2);',
    'say(1);/* a\n*/--> say(9)\nsay(2);',
    '--> say(9)\nsay(1);',
    'var x=2;\n--> not code\nsay(x);',
    'function f(){var t=3 <!-- - 1\n;return t}say(f());',
    'say("<!-- a".length);',
    'var x=5,y=1;say(x< !--y,y);',
    'var x=5,y=1;say(x<(!(--y)),y);',
    'var x=5,y=1;say(x<(!0?!--y:0),y);',
    'var x=3;while(x-- >(!0?1:0))say(x);',
    'var x=3;say((!0?x--:0)>0,x)',
    'say("<!"+"--","--"+">","</scr"+"ipt>");',
  ],
  'words that can be names': [
    'var await=4;say(await+1);',
    'function await(x){return x+1}say(await(1));',
    'var await=[7];say(await [0]);',
    'function f(await){return await-1}say(f(3));',
    'await:for(;;){say(1);break await}',
    'var o={await:3};say(o.await);var{await}=o;say(await);',
    'var await=8,g=2;say(await/2/g);',
    'var await=1;await\n++\nawait;say(await);',
    'var await=5;function f(){return await*2}async function h(){return await 3}say(f());h().then(say);',
    'var await=3;say((!0?await:0)+(1+1),`${await}`);',
    'var await=1,o={async f(){return await 2},g(){return await}};say(o.g());o.f().then(say);',
    'var let=[7];say((!0?let:0)[0]);',
    'var yield=3;say(yield*2);',
    'var async=2;say(async+1);var of=[4];for(of of of)say(of);',
    'var get=1,set=2,static=3;say(get+set+static);',
    'var o={get:1,set:2,async:3,get a(){return 4},async*b(){},static(){return 5}};say(o.get,o.set,o.async,o.a,o.static());',
    'var undefined=5;say(undefined);(function(undefined){say(undefined)})(6);',
    '(function(){var NaN=1,Infinity=2;say(NaN,Infinity,0/0,1/0)})();',
    'var \\u0061=42;say(a);var caf\\u00e9=1;say(café);',
    '(function(){var arguments=3;say(arguments)})(1);',
  ],
  'eval and Function': [
    'var run=globalThis["ev"+"al"];var k=1;function f(){var k=2;return run("k")}say(f());',
    'var k=1;function f(){var k=2;return [eval("k"),(0,eval)("k")]}say(f());',
    '(function(){function eval(v){return "own "+v}say(eval("1+1"))})();',
    'var k=1;function f(){var k=2;return (!0?eval:0)("k")}say(f());',
    'function t(s,v){return s.raw[0]+v}say(t`a\\n${1+1}`);',
    'say(Function`return 1`());',
    'say((say("evil"),"innocent"));',
    'with({eval:function(v){return "own "+v}}){say(eval("1+1"))}',
    'var o={x:"in"};var x="out";with(o){say(x)}',
    'var o={x:1};with(o){x="a"+"b";var y=x}say(o.x,y)',
  ],
  directives: [
    '("use strict");function f(){return this===undefined}say(f());',
    'function f(){"use "+"strict";return this===undefined}say(f());',
    'function f(){"use strict";return this===undefined}say(f());',
    'function f(){"use strict"\n;return this===undefined}say(f());',
    'function f(){"use strict"+1;return this===undefined}say(f());',
    'function f(){"use strict".length;return this===undefined}say(f());',
    'function f(){"a";"use strict";return this===undefined}say(f());',
    'function f(){var a;"use strict";return this===undefined}say(f());',
    'function f(){`use strict`;return this===undefined}say(f());',
    'var f=()=>{"use strict";return (function(){return this===undefined})()};say(f());',
    'say(this===globalThis);var q=3;say(this.q);',
    '"use strict";try{q=1}catch(e){say(e.name)}say((function(){return this})());',
  ],
  'division or a regular expression': [
    'var a=8,g=2,b=2;say(a/b/g);if(a)/x/g.test("x")&&say("re");',
    'var a=8,g=2;say(a++/2/g);',
    'say((!0?/a\\/b/g:0).source);',
    'say(/[/]\\//.source,/[\\]/]/g.flags);',
    'var a=6;say(a/(!0?/2/.source:0));',
    'say([/a/]/1,{}/1,(function(){})/1);',
    'var a=4;{}/2/g;say(typeof/x/g,a/2)',
  ],
  'numbers and texts': [
    'say(010+1,"\\101",08.5,1_000,0b11,.5,5.,0xffn);',
    'say(("\\0"+"1").length,("\\x00"+"8").charCodeAt(1),"\\u2028".length);',
    'say((!0?1:0).toString(),(1+1).toFixed(1),(5).constructor===Number);',
    'say((-1)**2,(-(!0?1:0))**2,2**-(1),(!0?-2:0)**2);',
    'say(2- -1,2-(-1),+ +"3",- -1,1-(!0?-1:0),-(-(1)));',
    'var a=1,b=2;say(a+(!0?+b:0),a-(!0?-b:0),a+(!0?++b:0),a- --b);',
    'say(0x40000000*0x100,0x7fffffff+1,(0x7fffffff+1)|0,-0===0,1/-0,0x80000000>>>0);',
    'say(1+2,"1"+2,!0+1,[]+1,({})+1);say(1+"2"*3);',
    'say(`${!0?"`":0}`,`$${"{"}`,`\\${1}`,"a\\\nb");',
    'say("\\"\'"+\'"\',("a"+"\\n"+"b").split("\\n").length);',
  ],
  'brackets that are needed': [
    '{x:1}\nsay(({x:1}).x);',
    'true&&{a:say(1)};(!0?{b:2}:0).b;say(3)',
    '(!0?function(){say(1)}:0)();',
    '(!0?class{static a=say(1)}:0);say(2)',
    'var f=()=>(!0?{a:1}:0);say(f().a);',
    'function A(){this.a=1}function g(){return A}say(new (!0?g():0)().a,new(!0?A:0)().a);',
    'var o={f:function(){this.a=2}};say(new(!0?o.f:0)().a,new(!0?o:0).f().a);',
    'var k=0;for(var i=(!0?"a"in{a:1}:0);!k;k=1)say(i);',
    'var a=null,c=3;say((!0?a??0:0)||c,(!0?a||0:0)??c);',
    'var o=null;try{say((!0?o?.a:0).b)}catch(e){say(e.name)}say(o?.a.b);',
    'function*g(){say(1+(!0?yield 1:0))}var i=g();i.next();i.next(4);',
    'var a=1,b=2;say((!0?(a,b):0),[(!0?(a,b):0)].length);',
    'var a,b;a=(!0?b=3:0)+1;say(a,b);',
    'say(typeof(!0?function(){}:0),!(!0?1&&0:0),-(!0?1+1:0),(!0?1+1:0)*3);',
    'var f=(!0?a=>a+1:0);say(f(1),(!0?a=>a:0)(5));',
    'var a=1;if(a)if(!1)say(1);else say(2);if(!0){if(!1)say(3)}else say(4);',
    'if(!0)function f(){return 1}say(typeof f);l:function g(){}say(typeof g);',
    'class A{}class B extends(!0?A:0){}say(new B instanceof A);',
  ],
  'keys and members': [
    'var o={["__proto__"]:1,b:2};say(Object.keys(o));o={"__proto__":{c:1}};say(Object.keys(o),o.c);',
    'class A{["constructor"](){return 5}}say(new A().constructor());',
    'try{(class{static["proto"+"type"](){}})}catch(e){say(e.name)}',
    'var o={["a"+"b"]:1,"c d":2,1e3:3,"01":4};say(o["ab"],o["c d"],o[1000],o["1000"],o["01"],o[1]);',
    'var o={class:1};say(o["class"],o["cl"+"ass"]);o["a-b"]=2;say(o["a-b"]);',
    'var a={b:1,2:1,1:1,a:1};delete a.b;a.b=3;say(Object.keys(a));',
    'function h(o){return o.flag===!0}var o={};say(h(o));Object.prototype.flag=!0;say(h(o));',
    'function p(i){return i.cost+1}say(p({cost:10}),p({cost:"10"}),p({cost:{valueOf:()=>9}}));',
    'class A{static["a"](){return 1}async["b"](){return 2}static get["c"](){return 3}static async*["d"](){}static["e"]=4}say(A.a(),A.c,A.e,new A().b().then(say)+"",typeof A.d);',
    'var o={get["a"](){return 1},set["a"](v){say(v)},*["g"](){yield 2}};o.a=3;say(o.a,[...o.g()]);',
  ],
};
// What a module reads otherwise. Each one is a module and nothing else.
const MODULES = [
  'say(await 1);',
  'say(await +1);export{};',
  'import"data:text/javascript,";say(await(2));',
  'import"data:text/javascript,";say(await [3]);',
  'say(typeof import.meta,await(4));',
  'export default(!0?function(){}:0);say(this===undefined);',
  'export const a="b"+"c";say(a,await Promise.resolve(!0));',
  'for await(const x of[Promise.resolve(5)])say(x);',
];

function run(code) {
  const said = [];
  const say = (...x) => {
    said.push(x.map(String).join());
    return x[0];
  };
  try {
    vm.runInNewContext(code, { say }, { timeout: 2000, microtaskMode: 'afterEvaluate' });
  } catch (e) {
    said.push(`ended by ${e.name}`);
  }
  return said;
}
async function runModule(code) {
  const said = [];
  globalThis.say = (...x) => {
    said.push(x.map(String).join());
    return x[0];
  };
  try {
    await import(`data:text/javascript,${encodeURIComponent(`${code}\n//${Math.random()}`)}`);
  } catch (e) {
    said.push(`ended by ${e.name}`);
  } finally {
    delete globalThis.say;
  }
  return said;
}
const WAYS = {
  'laid out without a tree': (code) => textOf(code, layoutOf(code)),
  'all steps': async (code) => {
    const { code: made, notes } = await deobfuscate(code);
    assert.deepEqual(notes.filter((n) => /^the step/.test(n)), [], code); // prettier-ignore
    return made;
  },
  'all steps, no other script': async (code) => (await deobfuscate(code, { isAlone: true })).code,
  'only printed': async (code) => (await readable(code)).code,
};
const FRAMES = {
  'as it is': (code) => code,
  'in a function': (code) => `(function(){${code}\n})();`,
  'in a strict function': (code) => `(function(){'use strict';${code}\n})();`,
  'behind another file': (code) => `var other=1\n;${code}`,
};
const isScript = (code) => {
  try {
    return !!new vm.Script(code);
  } catch {
    return false;
  }
};

for (const [name, programs] of Object.entries(TRAPS))
  test(name, async () => {
    for (const program of programs) {
      assert.ok(isScript(program), `no script: ${program}`);
      for (const [frame, put] of Object.entries(FRAMES)) {
        const code = put(program);
        if (!isScript(code)) continue; // What strict mode or a function forbids
        for (const [way, make] of Object.entries(WAYS)) {
          const made = await make(code);
          assert.deepEqual(run(made), run(code), `${way}, ${frame}: ${code}\nbecame ${made}`);
        }
      }
    }
  });
test('modules stay modules', async () => {
  for (const code of MODULES) {
    assert.ok(!isScript(code), `also a script: ${code}`);
    for (const [way, make] of Object.entries(WAYS)) {
      const made = await make(code);
      assert.deepEqual(await runModule(made), await runModule(code), `${way}: ${code}\nbecame ${made}`);
    }
  }
});
test('each step alone', async () => {
  for (const code of Object.values(TRAPS).flat())
    for (const step of STEP_NAMES) {
      const { code: made } = await deobfuscate(code, { only: [step] });
      assert.deepEqual(run(made), run(code), `${step}: ${code}\nbecame ${made}`);
    }
});
