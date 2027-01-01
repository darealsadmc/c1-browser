// Short texts at the edges of the grammar, most of them wrong by one letter. Each line is a text of its own, and each
// stands beside one that is right. ⏎ is a new line. `module`: those that are read as a module.
export const CLASSIC = String.raw`
async function f() { for await (const x of y); }
async function f() { for await (const x in y); }
async function f() { for await (let i = 0; i < 2; i++); }
async function f() { for await (x; ;); }
for (let of x);
for (let.x of y);
for (let in x);
for (let.x in y);
for (async of x);
for (async in x);
for (async of => 1; ;) break;
for ((async) of x);
for (\u0061sync of x);
for (async.x of y);
for (var i = 0 in x);
for (let i = 0 in x);
for (var i = 0 of x);
for (var [a] = 0 in x);
"use strict"; for (var i = 0 in x);
if (1) function f() {}
if (1) function* f() {}
if (1) async function f() {}
if (1) class A {}
if (1) let
if (1) let [a] = 1;
a: function f() {}
a: function* f() {}
a: async function f() {}
"use strict"; a: function f() {}
while (1) function f() {}
label: { break label; }
label: { break other; }
label: { continue label; }
label: while (1) { continue label; }
a: a: ;
break;
continue;
switch (1) { case 1: break; }
switch (1) { default: default: }
class A { constructor() {} }
class A { #constructor() {} }
class A { #constructor; }
class A { constructor() {} constructor() {} }
class A { "constructor"() {} "constructor"() {} }
class A { ["constructor"]() {} ["constructor"]() {} }
class A { get constructor() {} }
class A { *constructor() {} }
class A { async constructor() {} }
class A { async⏎*a() {} }
class A { async⏎a() {} }
class A { async *⏎a() {} }
class A { static⏎*a() {} }
class A { static⏎a() {} }
class A { static async⏎*a() {} }
class A { get⏎*a() {} }
class A { get⏎a() {} }
class A { set⏎*a(x) {} }
class A { get *a() {} }
class A { async get a() {} }
class A { async⏎get a() {} }
class A { static⏎get⏎a() {} }
({ async⏎a() {} });
({ async *⏎a() {} });
({ get⏎a() {} });
async⏎function f() {}
async⏎(x) => x
async (x)⏎=> x
class A { constructor = 1 }
class A { static constructor = 1 }
class A { static constructor() {} }
class A { static prototype() {} }
class A { static prototype = 1 }
class A { static ["prototype"]() {} }
class A { #a; #a; }
class A { get #a() {} set #a(x) {} }
class A { get #a() {} get #a() {} }
class A { get #a() {} static set #a(x) {} }
class A { #a; m() { delete this.#a; } }
class A { #a; m() { delete this.a; } }
class A { #a; m() { delete (this.#a); } }
class A { #a; m() { delete this?.#a; } }
class A { #a; m() { return #a in this; } }
class A { #a; m() { return #a; } }
class A { #a; m() { return #a + 1; } }
class A { #a; m() { return 1 + #a in this; } }
class A { #a; m() { for (#a in this); } }
class A { #a; m() { return (#a) in this; } }
class A { static { await; } }
class A { static { return; } }
class A { static { arguments; } }
class A { static { var await; } }
class A { static { (await) => 1; } }
class A { x = arguments }
class A { x = () => arguments }
class A { x = function () { return arguments; } }
class A { get x(a) {} }
class A { set x() {} }
class A { set x(...a) {} }
class A { a b }
class A { 'a' 'b' }
class A { a = 1 b = 2 }
class A { get
x() {} }
class A extends B { constructor() { super(); } }
class A extends B, C {}
class A extends a => a {}
class let {}
class static {}
class yield {}
class await {}
({ __proto__: 1, __proto__: 2 })
({ __proto__: 1, ["__proto__"]: 2 })
({ __proto__: 1, __proto__ })
({ __proto__: 1, __proto__() {} })
({ __proto__: a, __proto__: b } = x)
({ get a() {}, set a(x) {} })
({ get a(x) {} })
({ set a() {} })
({ set a(...x) {} })
({ a = 1 })
({ a = 1 } = {})
({ a = 1 }) => a
({ a: 1 } = {})
({ a: b } = {})
({ a: (b) } = {})
({ a: ({ b }) } = {})
({ a: { b } } = {})
({ a() {} } = {})
({ get a() {} } = {})
({ a += 1 } = {})
({ a: b += 1 } = {})
({ a: b = 1 } = {})
({ async a() {} } = {})
({ ...a } = {})
({ ...a, } = {})
({ ...a, b } = {})
({ ...{ a } } = {})
({ ...[a] } = {})
({ ...a.b } = {})
({ ...(a) } = {})
({ ...a = 1 } = {})
({ ...(a = 1) } = {})
let { ...{ a } } = {};
let { ...[a] } = {};
let { ...a } = {};
let { ...a, } = {};
let { ...a = 1 } = {};
({ ...{ a } }) => 1
({ ...a }) => 1
([...a]) => 1
([...a,]) => 1
([...a, b]) => 1
([...a = 1]) => 1
[...a] = b
[...a,] = b
[...a, b] = c
[...a = 1] = b
[...[a]] = b
[...{ a }] = b
[(a)] = b
[([a])] = b
[(a = 1)] = b
[a += 1] = b
[a = 1] = b
[a()] = b
[a?.b] = c
[a] += b
({ a }) += b
({ a }) = b
([a]) = b
(a) = b
(a.b) = c
(a, b) = c
a() = b
a() += b
a++ = b
++a++
++a()
a()++
++(a)
++[a]
a?.b = c
a?.b++
delete a
"use strict"; delete a
"use strict"; delete (a)
"use strict"; delete a.b
"use strict"; eval = 1
"use strict"; [eval] = 1
"use strict"; ({ eval } = 1)
"use strict"; arguments++
"use strict"; var eval
"use strict"; function eval() {}
"use strict"; (eval) => 1
"use strict"; try {} catch (eval) {}
"use strict"; public
"use strict"; var static
"use strict"; yield
"use strict"; let
"use strict"; 010
"use strict"; 08
"use strict"; "\010"
"use strict"; "\0"
"use strict"; "\08"
"use strict"; "\8"
"use strict"; with (a) b
function f() { "\010"; "use strict"; }
function f(a = 1) { "use strict"; }
function f(a) { "use strict"; }
function f({ a }) { "use strict"; }
function f(...a) { "use strict"; }
function f(a, a) {}
function f(a, a) { "use strict"; }
function f(a, [a]) {}
function f(a, a = 1) {}
(a, a) => 1
(a, [a]) => 1
({ m(a, a) {} })
function f(a) { let a; }
function f(a) { var a; }
function f(a) { { let a; } }
function* f() { yield }
function* f() { yield = 1 }
function* f() { var yield }
function* f() { (yield) => 1 }
function* f() { (x = yield) => 1 }
function* f(x = yield) {}
function* f() { function yield() {} }
function* f() { yield * 2 }
function* f() { yield
* 2 }
function* f() { 1 + yield }
function* f() { (yield) + 1 }
function* f() { yi\u0065ld }
async function f() { await }
async function f() { await 1 }
async function f() { await
1 }
async function f() { var await }
async function f(x = await 1) {}
async function f() { (x = await 1) => 1 }
async function f() { (await) => 1 }
async function f() { async (await) => 1 }
async function f() { async (x = await 1) => 1 }
async function f() { function await() {} }
async function f() { await 1 ** 2 }
async function f() { aw\u0061it 1 }
async function f() { ({ await }) }
async function f() { ({ await: 1 }) }
async function f() { await: ; }
async await => 1
async (await) => 1
async (x = await) => 1
async (x = await 1) => 1
async ({ await }) => 1
async ({ x: await }) => 1
async ([await]) => 1
async (await)
async (x = await)
async (x, await) + 1
await => 1
(await) => 1
var await
async x => 1
async x
async x
=> 1
async
x => 1
async
(x) => 1
async (x)
=> 1
async (x) => 1
async () => 1
async ()
async (...x) => 1
async (...x)
async (...x,) => 1
async (x,) => 1
async (x,)
async (,) => 1
\u0061sync x => 1
\u0061sync (x) => 1
\u0061sync (x)
\u0061sync function f() {}
async
function f() {}
a => {} ()
a => {} + 1
a => {}, 1
(a => {}) + 1
a
=> 1
()
=> 1
()
() + 1
(a,)
(a,) => 1
(,) => 1
(...a)
(...a) => 1
(...a,) => 1
(...a, b) => 1
(a, ...b) => 1
(a, ...b)
(a)(b) => 1
(a.b) => 1
((a)) => 1
([(a)]) => 1
({ a: (b) }) => 1
(a = 1) => 1
((a = 1)) => 1
(a) => 1 ? 2 : 3
1 ? (a) => 1 : 2
1 || (a) => 1
1 || ((a) => 1)
a ?? b || c
a || b ?? c
a && b ?? c
(a || b) ?? c
a ?? (b && c)
a ?? b ?? c
-1 ** 2
(-1) ** 2
2 ** -1
typeof a ** 2
++a ** 2
a ** b ** c
new.target
function f() { new.target }
function f() { n\u0065w.target }
function f() { new.t\u0061rget }
function f() { new.other }
function f() { new.target = 1 }
function f() { new.target++ }
() => new.target
new a?.b
new a?.()
new (a?.b)
new a.b?.c
new a()?.b
new a
new a.b()
new a().b
new import("x")
new (import("x"))
new import.meta
import("x")
import("x", y)
import("x",)
import("x", y,)
import("x", y, z)
import(...x)
import()
import.meta
import.other
im\u0070ort("x")
super
super()
super.x
super[x]
super.#x
super?.x
super?.()
({ m() { super.x } })
({ m() { super() } })
({ m() { super } })
({ m() { super?.x } })
({ m() { new super.x } })
({ m() { new super } })
({ m() { new super() } })
a?.b
a?.[b]
a?.(b)
a?.5:1
a?.b${'`'}c${'`'}
a.b${'`'}c${'`'}
a?.b.c${'`'}d${'`'}
a${'`'}\u${'`'}
${'`'}\u${'`'}
${'`'}\01${'`'}
${'`'}\0${'`'}
a${'`'}\01${'`'}
${'`'}$${'{'}a}${'`'}
${'`'}$${'{'}a${'`'}
${'`'}$${'{'}}${'`'}
${'`'}a
a.
a.1
a.if
a.#b
if
var if
var i\u0066
({ if: 1 })
({ if })
({ i\u0066: 1 })
var a\u0062
var \u0061
var \u0031
var \u{61}
var \u{110000}
var \u{}
var \u{61
var \x61
var a\x62
var \u006
var a\u0020
var \
var 𠮷
var \u{20BB7}
var \uD842\uDFB7
var a‌b
var ·a
var a·
var @
var #a
1_0
1__0
1_
_1
1_.0
1._0
1.0_0
1.0_
1e1_0
1e_1
1e1_
0_1
0x_1
0x1_0
0x1_
0x1__0
0b1_0
0b1_
0o7_0
0_7
07_0
08_0
00_1
0x
0xg
0b
0b2
0o
0o8
0X1F
0B11
0O17
1e
1e+
1e-1
1.e1
.1e1
.e1
1a
1in x
0x1g
1n
0n
01n
08n
1.5n
1e1n
0x1n
0b1n
1_0n
1_n
1n1
1\u0061
'a
'a\
'a\
b'
'\x4'
'\x4g'
'\x41'
'\u004'
'\u0041'
'\u{41}'
'\u{}'
'\u{110000}'
'\u{10FFFF}'
'\u{4 1}'
'\u{41'
/a
/a\
/[a
/[a/
/[/]/
/[\]/]/
/a/gg
/a/g
/a/x
/a/uv
/a/u
/a/v
/a/dgimsuy
/a/dgimsvy
/a/\u0067
/a/g\u0069
/(/
/a/ /b/
a /b/ c
a = /b/
{} /a/
({}) /a/g
/* a
/* a */
/* a
*/ --> b
--> a
a --> b
<!-- a
a <!-- b
#!a
 #!a
let a; let a
let a; var a
var a; var a
var a; let a
let a; { var a }
let a; { let a }
let let
var let
const a
const a = 1
const { a }
let { a }
let { a } = 1
let [a]
let a, [b]
for (const a of b);
for (const a; ;);
for (let a, b of c);
for (let a of b, c);
for (let a in b, c);
for (let [a]; ;);
try {}
try {} catch {}
try {} catch (a) {}
try {} catch (a, b) {}
try {} catch ([a, a]) {}
try {} catch (a) { let a }
try {} catch (a) { var a }
try {} catch ([a]) { var a }
try {} catch (a) { for (var a of b); }
try {} finally {}
throw
1
throw 1
return
return 1
do a; while (1) b
do a while (1)
do a; while (1); b
if (a) b else c
if (a) b; else c
a b
a
b
{ a } b
function () {}
function f( {}
function f(a {}
function f(a,) {}
function f(,) {}
function f(...a,) {}
function f(...a = 1) {}
function f(a b) {}
[a b]
[,]
[, a,, b,]
[, a] = b
{ a: 1, b: 2 }
({ a: 1, b: 2 })
({ a 1 })
({ 1 })
({ 'a' })
({ 1: 2 })
({ 1n: 2 })
({ [a] })
({ [a]: 1 })
({ [a, b]: 1 })
({ a b })
({ async *a() {} })
({ *async() {} })
({ async get a() {} })
({ get *a() {} })
({ async
a() {} })
({ get
a() {} })
({ get: 1, set: 2, async: 3 })
({ get, set, async })
({ get() {}, set() {}, async() {} })
enum
var enum
debugger
debugger a
with (a) b
with (a) function f() {}
with (a) let
with (a) let [b]
var a = 1 in b
var a; in
a in b in c
;;
}
(
[
`;
export const MODULE = String.raw`
import a from "b"
import a from b
import a from
import * as a from "b"
import * from "b"
import a, * as b from "c"
import a, { b } from "c"
import * as a, b from "c"
import { a } from "b"
import { a, } from "b"
import { , } from "b"
import {} from "b"
import { a b } from "c"
import { a as b } from "c"
import { a as } from "c"
import { default } from "b"
import { default as a } from "b"
import { if as a } from "b"
import { if } from "b"
import { "a" as b } from "c"
import { "a" } from "c"
import { "\uD800" as b } from "c"
import { a as "b" } from "c"
import { a as eval } from "b"
import { a, a } from "b"
import { a as b, c as b } from "d"
import "a"
import 'a' 'b'
import a
import {a} "b"
import let from "b"
import await from "b"
import a from "b"; let a
import a from "b"; var a
import { as } from "b"
import { as as } from "b"
import { as as as } from "b"
import { \u0061s } from "b"
import { a \u0061s b } from "c"
import a fr\u006fm "b"
if (1) import a from "b"
{ import a from "b" }
if (1) import("a")
import("a")
import.meta
import.meta = 1
import.m\u0065ta
new import.meta
new import.meta.a
export { a }
var a; export { a }
var a; export { a, a }
var a; export { a as b, a as b }
var a; export { a as b, a as c }
var a; export { a as default }
var a; export { a as if }
var a; export { if }
var a; export { a as "b c" }
var a; export { a as "\uD800" }
var a; export { a as "\uD83D\uDE00" }
var a; export { "a" }
var a; export { "a" as b }
export { "a" } from "b"
export { "a" as "b" } from "c"
export { "\uDC00" } from "b"
export { a } from "b"
export { a } from b
export { a } from
export { if } from "b"
export { default } from "b"
export * from "a"
export * from a
export * as b from "a"
export * as "b" from "a"
export * as "\uD800" from "a"
export * as default from "a"
export *
export * as
export default 1
export default 1, 2
export default 1; export default 2
export default a b
export default function () {}
export default function f() {}
export default function f() {} f
export default async function () {}
export default async () => 1
export default async
export default async
function f() {}
export default class {}
export default class A {}
export default let
export default var a
export var a
export var a, b = 1
export var a; export var a
export let a; export { a }
export let a
export let
export const a
export const a = 1
export const [a, { b }] = c
export const [a, { a }] = c
export function f() {}
export function () {}
export function* f() {}
export async function f() {}
export async
function f() {}
export class A {}
export class {}
export a
export 1
export (a)
if (1) export var a
{ export var a }
await 1
await
await: ;
var await
for await (const a of b);
for await (const a in b);
function f() { await 1 }
() => await 1
(a = await 1) => a
async (a = await 1) => a
class A { a = await 1 }
class A { [await 1] = 1 }
class A { static { await 1 } }
class await {}
with (a) b
010
delete a
let yield
public
arguments = 1
return
new.target
this
<!-- a
--> a
a: { break a }
super.a
enum
#!a
`;
const textsOf = (all) => {
  const lines = all
    .slice(1, -1)
    .split('\n')
    .map((line) => line.replaceAll('⏎', '\n'));
  // A line that goes on in the next one stands there as two. Both together are a text as well.
  return [...new Set([...lines, ...lines.slice(1).map((line, n) => `${lines[n]}\n${line}`)])].filter(Boolean);
};
export const edges = () => [
  ...textsOf(CLASSIC).map((text) => ['classic', text]),
  ...textsOf(MODULE).map((text) => ['module', text]),
  ...textsOf(CLASSIC).map((text) => ['module', text]),
];
