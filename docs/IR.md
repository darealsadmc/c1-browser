# The C1 IR, version 1.0 (draft)

The form that a program has between a trace and its code. A decompiler writes it, and everything else reads it: the
printer that makes JavaScript, the view of C1, agents, and tools that are not ours. Until now this form lived in the
heads of a few modules. It was made of `pc` and `opcode`, so nothing without a dispatcher fitted into it.

`schema/ir/operations.json` holds every operation and `schema/ir/v8-bytecodes.json` says what becomes of each bytecode
of V8. Where this text and those files differ, the files count. `test/ir.test.js` keeps them together.

## What it must do

1. **The language decides, no VM.** Its operations are those of JavaScript. There is no `pc`, no opcode, no handler and
   no stack in a program. What was found out about the machine may stand beside it, and nothing depends on that.
2. **The recorded order is the order.** What has an effect stands in a list, in the order in which it ran. Nothing with
   an effect is ever part of an expression.
3. **Nothing is taken for granted in silence.** What was not shown is an assumption with a name and a reason. The operation
   `assume` stops the program when it is wrong. The few that a program cannot test while it runs are marked `unchecked`,
   and a reader shows them first.
4. **What is not known has a form of its own.** A way that never ran ends in `stop`, a step that nobody understands is
   `unknown`. Leaving something out is a fault, saying `unknown` is not. The one exception is what "The one form" allows.
5. **Program and evidence are apart.** `program` says what it does. `evidence` says why we believe it. Two recordings of
   the same ways through a program give the same `program` and add to the `evidence`.
6. **It runs.** Each operation has one meaning in JavaScript. That is how it is proved, on the recorded input and others.

## The file

`.c1ir`, JSON Lines in UTF-8: the first line is the header, each other line one thing with its kind. So a large program
can be read piece by piece, and what a reader does not need it passes over.

| Line | Holds |
|---|---|
| `{"c1ir": "1.0", ...}` | version, `language`, `begins` with the function that is started, scripts by SHA-256, recordings with their build of V8, what each of them lacks |
| `{"input": "i0", ...}` | something that came in: `kind` and `what` |
| `{"function": "f0", ...}` | the head of one function of the program |
| `{"block": "b0", "of": "f0", ...}` | one block of it. They stand behind their function, so that a very large one is read piece by piece |
| `{"evidence": "f0", ...}` | what was seen of it. A long one can stand in several lines, which add up |
| `{"origin": "f0", ...}` | where in the script and in the trace it comes from |
| `{"machine": "m0", ...}` | what is known of the interpreter, if there is one |

Names are `i`, `f`, `b`, `v`, `s`, `r`, `m`, `a` with a number, for inputs, functions, blocks, values, scripts, recordings,
machines and assumptions. Blocks and values are counted inside of their function; from outside they are `f0/b2`, `f0/v7`.

**The header says what is missing**: a trace that was cut, functions that ran without being watched, a thread that is not
there. A reader shows that first. `whole: true` is written only when nothing of it applies, otherwise `missing` lists it.

## A function

    {"function": "f0", "kind": "plain", "name": "hash", "length": 2, "strict": true,
     "receives": ["v0", "v1"], "this": "v2", "itself": "v3", "new_target": null, "captures": []}

- `kind`: `script`, `module`, `plain`, `arrow`, `method`, `class`, `generator`, `async`, `async generator`.
- `receives` are the parameters as they came in. One that the code writes to, and that `arguments` can see, is a `slot`.
- `strict` counts: without it `this` is turned into an object, and `arguments` can be tied to the parameters.
- A generator does everything up to its first `suspend` of kind `yield` when somebody asks for the first value, but its
  default parameters run at the call. They stand in a function of their own that makes the generator.
- The first block is where it begins.

## A block

    {"block": "b1", "of": "f0", "takes": ["v4", "v5"], "caught": {"to": "b7", "gives": ["v4"]},
     "does": [ ... ],
     "end": {"op": "branch", "args": ["v6"], "yes": {"to": "b2", "gives": ["v5"]}, "no": {"to": "b3", "gives": []}}}

- A value is written once and never again. Where ways meet, the block takes values (`takes`) and each way gives them
  (`gives`), values or constants. That is SSA with arguments of blocks in place of phi.
- `does` is run from the first to the last. `end` is one of: jump, branch, switch, return, throw, suspend, stop.
- `caught` is where an error of this block goes, also one that comes back into a `suspend`. The block there takes the error
  first and then what is given. This way leaves **at the start** of the block, because behind an error nobody knows how far
  it came. So it gives only what was there before. What changes inside and is needed there is a `slot`.
- What comes back into a `suspend` is likewise the first value that the next block takes.
- A `switch` has `cases`, each with `is`, `to` and `gives`. `is` is a number or a text, and none is there twice.
- In an async generator `yield` and `return` wait for what they hand out. The `await` is written down.

## An operation

    {"v": "v6", "op": "less", "args": ["v3", {"number": 16}]}
    {"op": "set", "args": ["v1", "v3", "v5"], "strict": true}
    {"v": ["v8", "v9"], "op": "iterator_result", "args": ["v7"]}

A mark that is a yes or no can be left out and is then a no. Another one is left out only where the table has a `?`. In the
middle of the arguments `{"undefined": 0}` stands for one that is not there.

An argument is the name of a value or a constant:

| Constant | |
|---|---|
| `{"number": 1.5}` | also `"NaN"`, `"Infinity"`, `"-Infinity"`, `"-0"` as texts |
| `{"text": "a"}` | half a surrogate pair is written as `\ud800`, which JSON allows |
| `{"bigint": "12"}` `{"boolean": true}` `{"null": 0}` `{"undefined": 0}` | |
| `{"symbol": "iterator"}` | a symbol of the language. Others are values |
| `{"global": "Math.imul"}` | an object of the language, as it is before a page runs. That nobody has replaced it is an assumption: `"sure": "a1"` stands beside it. Anything else is `global_get` and `get` |
| `{"hole": 0}` | an item of a list that is not there |
| `{"spread": "v4"}` | the last argument of a call: a list that was built before with `array` and `array_append` |

### Effects

Each operation has an effect, which says what a tool may do with it:

| Effect | A tool may |
|---|---|
| `none` | move it, do it twice, or leave it out when nobody uses it |
| `read` | the same, but not move it over a `write` or an `any` |
| `make` | leave it out when nobody uses it. Never do it twice: two objects are not the same |
| `guard` | do nothing with it. Nothing that relies on it is moved before it |
| `write`, `any` | do nothing with it |

**An operation that can throw is never left out, and moved over nothing that has an effect**, whatever its effect is.

`a + b` is `any`: with an object it calls `valueOf`. It also throws, as `1n + 1` does without any object. So there are two
marks, and each names its reason:

    {"v": "v6", "op": "add", "args": ["v3", "v4"], "calm": "a0", "sure": "a1"}

- `calm`: it has no effect here. The table says for each operation what has to be shown.
- `sure`: it does not throw here.

A reason is an entry of `assumes` in the evidence. When it is no proof, an `assume` with the same name stands before the
operation on every way that leads there. Whether an object is a Proxy cannot be asked in JavaScript, so such a reason is a
proof or it is `unchecked`. The one exception is a text, which has no getters of its own: there the `assume` asks
`typeof x === "string"`.

A `slot` is no value of JavaScript. Only `slot_get`, `slot_set`, `check`, `arguments`, `scope` and `closure` take one.

## What came in

    {"input": "i0", "kind": "browser", "what": "Navigator.userAgent"}

`kind`: `argument`, `browser`, `clock`, `random`, `network`, `storage`, `message`, `person`, `unknown`. Reading it is an
ordinary `get` or `call`. The evidence of its value names the input.

## Evidence

    {"evidence": "f0", "state": "checked", "ran": 3,
     "values": {"v6": {"holds": "open", "from": {"i0": "value", "i2": "choice"}, "types": ["boolean"], "seen": 48}},
     "ways": {"b1/yes": 47, "b1/no": 1, "b2/to": 47},
     "assumes": {"a0": {"why": "v3 was a number in 48 of 48 rounds", "kind": "seen", "unchecked": false}}}

- `holds` is one of three, for each value:
  - `fixed`: it follows from the script alone
  - `open`: something that came in is in it. `from` names each input and how it is in there: `value`, or `choice` when it
    only decided between others. `perhaps` names those that may be in it as well
  - `unknown`: nobody can tell whether something is in it. `why` names the value where the doubt began, and `perhaps`
    what could be in it. There is no "maybe" beside these three, so that a weak analysis cannot pass for a strong one.
    How good an analysis is gets counted over the steps of a trace, since a file no longer holds the machine
- `ways` counts each edge by its block and its name: `b1/yes`, `b1/caught`, `b3/cases/0`. 0 is a way that exists and never ran. An edge without a number is a fault.
- `assumes` tells why. `kind`: `proved`, `seen` (each time so far) or `said` (by a person).
- `state` is what running it showed: `checked` right on inputs that were not recorded, `fits` right on the recorded ones,
  `differs`, `open` it has parts that are unknown, `none` not run.

## Origin

    {"origin": "f0", "values": {"v6": [{"script": "s0", "at": [120, 134]}, {"recording": "r0", "step": 8812}]}}

Every operation leads back to the script and to one moment of a trace. An answer that cannot be looked up is not used.

## The machine

What C1 knows of an interpreter: where it picks its handlers, its opcodes, a listing, names that a person gave.

    {"machine": "m0", "in": "s0", "picks": {"at": [900, 940]}, "opcodes": {"17": {"name": "ADD", "ways": ["f0/b1"]}}}

A program without this part is complete. There can be several, one inside another: `runs` names the function that is the
interpreter of the next one.

## The operations

<!-- operations -->

`a?` can be missing, `a*` is any number of them, `name=` is a mark that is no value. A yes or no that is missing is a no.

| Operation | Takes | Effect | What it does | In JavaScript |
|---|---|---|---|---|
| `add` | `a b` | any, calm with primitives, throws | Sum, or two texts joined | `a + b` |
| `sub` | `a b` | any, calm with primitives, throws | Difference | `a - b` |
| `mul` | `a b` | any, calm with primitives, throws | Product | `a * b` |
| `div` | `a b` | any, calm with primitives, throws | Quotient | `a / b` |
| `mod` | `a b` | any, calm with primitives, throws | Remainder | `a % b` |
| `exp` | `a b` | any, calm with primitives, throws | Power | `a ** b` |
| `bit_and` | `a b` | any, calm with primitives, throws | Bits in both | `a & b` |
| `bit_or` | `a b` | any, calm with primitives, throws | Bits in either | `a \| b` |
| `bit_xor` | `a b` | any, calm with primitives, throws | Bits in one of them | `a ^ b` |
| `shift_left` | `a b` | any, calm with primitives, throws | Bits moved up | `a << b` |
| `shift_right` | `a b` | any, calm with primitives, throws | Bits moved down, the sign stays | `a >> b` |
| `shift_right_zero` | `a b` | any, calm with primitives, throws | Bits moved down, zeros come in | `a >>> b` |
| `equal` | `a b` | any, calm with primitives, throws | Equal after conversion | `a == b` |
| `less` | `a b` | any, calm with primitives, throws | Smaller | `a < b` |
| `greater` | `a b` | any, calm with primitives, throws | Larger | `a > b` |
| `less_equal` | `a b` | any, calm with primitives, throws | Not larger | `a <= b` |
| `greater_equal` | `a b` | any, calm with primitives, throws | Not smaller | `a >= b` |
| `same` | `a b` | none | Equal without conversion | `a === b` |
| `not` | `a` | none | True for what counts as false | `!a` |
| `typeof` | `a` | none | The name of the type | `typeof a` |
| `to_boolean` | `a` | none | Whether it counts as true | `!!a` |
| `negate` | `a` | any, calm with primitives, throws | The other sign | `-a` |
| `bit_not` | `a` | any, calm with primitives, throws | Every bit turned around | `~a` |
| `increment` | `a` | any, calm with primitives, throws | One more, of a number or a BigInt | `++a` |
| `decrement` | `a` | any, calm with primitives, throws | One less, of a number or a BigInt | `--a` |
| `to_number` | `a` | any, calm with primitives, throws | As a number | `+a` |
| `to_numeric` | `a` | any, calm with primitives, throws | As a number or a BigInt. This is what a++ gives, while increment is what it writes | `a++` |
| `to_string` | `a` | any, calm with primitives, throws | As a text | ``${a}`` |
| `to_key` | `a` | any, calm with primitives, throws | As the name of a field: a text or a symbol | `{ [a]: 0 }` |
| `to_object` | `a` | make, throws | As an object | `with (a) {}` |
| `instance_of` | `a class` | any, throws | Whether the class made it | `a instanceof class` |
| `has` | `key object` | any, throws | Whether there is such a field | `key in object` |
| `get` | `object key receiver?` | any, calm with plain, throws | What a field holds. receiver: for super.key | `object[key]` |
| `set` | `object key value receiver? strict?=` → nothing | any, calm with plain, throws | Writes a field | `object[key] = value` |
| `define` | `object key value enumerable?= writable?= configurable?=` → nothing | any, calm with plain, throws | Makes a field of its own, without asking a setter | `{ [key]: value }` |
| `define_accessor` | `object key get? set? enumerable?= configurable?=` → nothing | any, calm with plain, throws | Makes a getter or a setter | `{ get [key]() {} }` |
| `delete` | `object key strict?=` | any, calm with plain, throws | Takes a field away | `delete object[key]` |
| `set_prototype` | `object prototype` → nothing | any, calm with plain, throws | __proto__ in a literal | `{ __proto__: prototype }` |
| `private_name` | `name?=` | make | A new private name of a class | `#name` |
| `private_get` | `object private` | any, throws | Reads a private field, method or getter | `object.#name` |
| `private_set` | `object private value` → nothing | any, throws | Writes one | `object.#name = value` |
| `private_define` | `object private value? get? set? kind=` → nothing | write, throws | Gives an object one | `class { #name = value }` |
| `private_has` | `object private` | read, throws | Whether it has one | `#name in object` |
| `object` |  | make | A new object without fields | `{}` |
| `array` | `items*` | make | A new list. An item can be a hole. For a spread see array_append | `[a, , b]` |
| `array_append` | `array iterable` → nothing | any, throws | Puts everything of something at the end. A list for a call with a spread is made this way, before the arguments behind it run | `[...array, ...iterable]` |
| `copy_fields` | `object from except*` → nothing | any, throws | Copies fields that can be listed | `{ ...from }` |
| `regexp` | `source= flags=` | make | A new regular expression | `/a/g` |
| `template` | `strings= raw= site=` | read | The texts of a tagged template. site: a number, since two places with the same text have two objects | `tag`a${b}`` |
| `closure` | `captures* function=` | make | A new function | `() => {}` |
| `arguments` | `slots*` | make | The object `arguments`. With slots it is tied to them, as in code that is not strict: they hold the parameters | `arguments` |
| `rest_arguments` | `from=` | make | The arguments from a number on, as a list | `(...rest) => {}` |
| `slot` | `value? name?=` | make | A new variable that a closure shares, or that outlives a try. Without a value it is not there yet | `let a` |
| `slot_get` | `slot` | read, throws | What it holds. Throws when it is not there yet | `a` |
| `slot_set` | `slot value first?=` → nothing | write, throws | Writes it. first: this is its declaration | `a = value` |
| `global_get` | `name= quiet?=` | any, throws | A variable of the page by name. quiet: undefined when there is none, as typeof asks | `name` |
| `global_set` | `value name= strict?=` → nothing | any, throws | Writes one | `name = value` |
| `global_declare` | `value? name= kind=` → nothing | any, throws | var and function at the top of a script, let, const and class | `var name` |
| `scope` | `around holds* kind= names=` | make, throws | A scope that is asked by name, in the one around it. holds: the object of a `with`, or slots, whose names stand in names | `with (object) {}` |
| `name_get` | `scope name= quiet?=` → 2 | any, throws | Looks a name up, scope by scope: what it holds, and the `this` for a call of it | `name` |
| `name_set` | `scope value name= strict?=` → nothing | any, throws | Writes where the name is found | `name = value` |
| `name_delete` | `scope name=` | any, throws | delete of a name | `delete name` |
| `module_get` | `module= name=` | read, throws | A variable of this module or an imported one | `name` |
| `module_set` | `value name=` → nothing | write, throws | Writes an exported variable | `name = value` |
| `module_object` | `module= kind=` | read | import.meta, or everything a module exports | `import.meta` |
| `import` | `specifier options?` | any, throws | Loads a module and gives a promise | `import(specifier)` |
| `call` | `callee this args*` | any, calm with callee, throws | Calls a function. The last argument can be a list to spread | `callee(a, b, ...rest)` |
| `construct` | `callee new_target args*` | any, calm with callee, throws | Makes an instance. The last argument can be a list to spread | `new callee(a, b, ...rest)` |
| `super_constructor` | `function` | read, throws | What super() calls | `super()` |
| `eval` | `scope args* strict?=` | any, throws | A direct eval: its text sees the variables around it | `eval(text)` |
| `iterator_open` | `iterable kind=` | any, throws | Begins to go through something | `for (const a of iterable)` |
| `iterator_next` | `iterator` | any, throws | Asks for the next one. Of an async iterator that is a promise | `iterator.next()` |
| `iterator_result` | `result` → 2 | any, throws | What such an answer says: whether it is over, and the value | `{ done, value }` |
| `iterator_close` | `iterator after=` | any, throws | Ends it early and gives what it answers. after: whether an error or a jump led here | `iterator.return()` |
| `names_open` | `object` | any, throws | Begins to go through the names of an object | `for (const name in object)` |
| `names_step` | `names` → 2 | any, throws | The next name that is still there: whether it is over, and the name | `for (const name in object)` |
| `check` | `value is= name?=` → nothing | guard, throws | Throws the error of the language when the value is not what is asked | `null.x` |
| `error` | `message? kind=` | make | An error that the language itself makes | `new TypeError(message)` |
| `dispose_open` | `kind=` | make | Begins to collect what `using` has to end | `using a = value` |
| `dispose_add` | `stack value` | any, throws | One more to end | `using a = value` |
| `dispose` | `stack error?` | any, throws | Ends them, the last one first. Gives a promise if one has to be waited for | `the end of a block with using` |
| `debugger` |  → nothing | any | The statement debugger | `debugger` |
| `assume` | `condition assumption=` → nothing | guard | Stops the program, visibly, when this does not hold. The only way to take something for granted | `if (!condition) stop()` |
| `unknown` | `args* why=` | any, throws | Something happened here that C1 cannot say | `unknown()` |

| End of a block | Takes | Ways | What it does |
|---|---|---|---|
| `jump` |  | `to` | Goes on there |
| `branch` | `test` | `yes` `no` | Two ways. test: a value, counted as true or false |
| `switch` | `on` | `cases*` `other` | Many ways, by a number or a text without conversion |
| `return` | `value*` |  | The end of the function. In JavaScript with one value |
| `throw` | `value` |  | An error. It goes to the handler of the block, or to the caller |
| `suspend` | `value kind=` | `next` `return?` | yield or await. What comes back is the first value that the next block takes. An error goes where every error goes. Only a yield can be told to end: return |
| `stop` | `why=` |  | Nobody knows what comes here: it never ran, or the recording ends |

<!-- end of operations -->

## What V8 has and the IR does not

Registers, the accumulator, contexts, the number of a round, feedback and tiers are how V8 runs a program and not what
it does. `schema/ir/v8-bytecodes.json` has all bytecodes of the build and all functions of V8 that its code generator
calls. One without an entry fails a test, so a new version of V8 shows by itself what is new in the language.

## WASM

Not in 1.0. The names `wasm.*` are kept for it: they will be the instructions of WebAssembly under their own names, such
as `wasm.i32.add`, with `wasm.` memories, tables and types, in the same functions, blocks and evidence. Room is there
already: an operation can give several values, `return` can hand out a list, and `caught` can get a tag beside `to`. A header with
`"language": "wasm"` or `"both"` says that they occur. A program in JavaScript that calls into WASM is complete today: that is a
`call`.

## Putting two recordings together

One recording has `stop` where the other went on. Such programs are not the same, they **fit**: everything is equal except
that one has `stop` where the other has code. Putting them together fills it in and adds the counts. Two that differ
anywhere else do not belong together, and that is said.

Blocks and values are numbered anew by that. So names, colours and notes that a person gave hang on the origin, the script
and the place in it, and never on `f0/v7`.

## The one form

Two programs that do the same can be written differently: `i++` or `i + 1`, a state in an object or in variables. To
compare them, and to see that a machine has dropped out, both are brought to one form. It gets a text of its own. What it
may do beyond moving things:

- An object or a list that nobody outside ever sees becomes values. It is the only thing that may disappear with effects.
- `increment` of what is known to be a number becomes `add`.
- Blocks with one way in and one way out are joined, and calm work that nobody uses goes.
- Blocks and values get their numbers in the order in which they are reached.

## The rules a file has to keep

A file that breaks one is refused, and the message names the rule.

1. The first number of the version is known. A reader of 1.x reads every 1.y. An operation it does not know counts as `any`
   that throws. A mark it does not know makes its operation `unknown`. It shows both and never guesses.
2. Every name is there once, and every name that is used is there.
3. Every operation has the arguments, results and marks of `operations.json`, and a mark with a list there has a value from it.
4. A value is written before it is used, on every way that leads there. A `caught` leaves at the start of its block.
5. An edge gives as many values as its block takes. One is there already behind `caught` and `suspend`. The first block
   takes none. A `closure` gives as many as its function captures.
6. Every block can be reached and has one `end`. Nothing else leaves it but `caught`.
7. `calm`, `sure` and a `global` name an entry of `assumes`. Unless it is `proved` or `unchecked`, an `assume` with that name
   stands before it on every way.
8. Every edge has a count. One that never ran leads to `stop`, or to a block that was reached on another way. Reached
   means from the beginning, by edges that ran: a loop does not stand for itself.
9. Every value has `holds`. `open` names at least one input in `from`, `unknown` says `why`.
10. When the header is not `whole`, it says what is missing. What is `unchecked` stands there too.
11. A `spread` is the last argument, and it is a list that the program built.
12. A file has limits: no reader has to take more than it wants, and deep nesting is refused. It can come from anywhere.

## Versions

The second number grows when something is added that an older reader may pass over. The first grows when the meaning of
something changes. An operation is never given another meaning under the same name.

## Measured against

The schema is good when every kind of interpreter and all of the language fit into it, and not when one VM does.

- Every bytecode and every function that V8's code generator calls has an entry: `test/ir.test.js`.
- Each operation is written as JavaScript by `core/src/ir/print.rs`, and does the same as the entry of its table for
  values of every kind, objects that notice when they are asked included: `test/ir-meaning.test.js`. `c1-ir FILE print`
  writes a program. Not written yet, and refused: scopes that are asked by name, modules and scripts as a whole, `using`,
  `arguments` that is tied to the parameters, and a `yield` that does something when it is told to end.
- Each rule is broken by at least one small change of the examples in `schema/ir/examples`, and the checker in
  `core/src/ir` notices each: `core/tests/ir_rules.rs`. `c1-ir FILE` checks a file.
- Every program of the map of the language can be written in it, and gives the same as the script: to be built.
- The same program in each of the 13 kinds of `bench/builds.js` gives the same `program` in the one form: to be built. This
  is the strongest test there is, since the machine is what differs between them.
- Real targets are a test of size and of speed. Nothing in here was made for one of them, and if one does not fit, the
  language is looked at and not the target.

## Open questions

- `with`, direct `eval` and names of the page that appear later keep a scope that is asked by name. How often a program
  can do without is not measured.
- A slot that comes in from outside, as one that a closure captures, is not known to be one, so a wrong use of it is not
  noticed. The function could say which of its `captures` are slots.
- In code that is not strict `arguments` has a field `callee` when it is tied, also without parameters. A program does not
  say that yet.
- What an `assume` asks is not compared with what its reason says, but for the case of a text.
- Threads: a worker is a program of its own and `call` its message. Shared memory has an order that one list cannot
  hold.
