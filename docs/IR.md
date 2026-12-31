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
3. **Nothing is taken for granted in silence.** The only way to rely on something that was not shown is the operation
   `assume`, which stops the program when it is wrong.
4. **What is not known has a form of its own.** A way that never ran ends in `stop`, a step that nobody understands is
   `unknown`. Leaving something out is a fault, saying `unknown` is not.
5. **Program and evidence are apart.** `program` says what it does. `evidence` says why we believe it. Two recordings of
   the same program give the same `program` and add to the `evidence`.
6. **It runs.** Each operation has one meaning in JavaScript. That is how it is proved, on the recorded input and others.

## The file

`.c1ir`, JSON Lines in UTF-8: the first line is the header, each other line one thing with its kind. So a large program
can be read piece by piece, and what a reader does not need it passes over.

| Line | Holds |
|---|---|
| `{"c1ir": "1.0", ...}` | version, `language`, scripts by SHA-256, recordings with their build of V8, what each of them lacks |
| `{"input": "i0", ...}` | something that came in: `kind` and `what` |
| `{"function": "f0", ...}` | one function of the program |
| `{"evidence": "f0", ...}` | what was seen of it |
| `{"origin": "f0", ...}` | where in the script and in the trace it comes from |
| `{"machine": "m0", ...}` | what is known of the interpreter, if there is one |

Names are `i`, `f`, `b`, `v`, `s`, `r`, `m`, `a` with a number, for inputs, functions, blocks, values, scripts, recordings,
machines and assumptions. Blocks and values are counted inside of their function; from outside they are `f0/b2`, `f0/v7`.

**The header says what is missing**: a trace that was cut, functions that ran without being watched, a thread that is not
there. A reader shows that first. `whole: true` is written only when nothing of it applies.

## A function

    {"function": "f0", "kind": "plain", "receives": ["v0", "v1"], "this": "v2", "captures": [], "blocks": [...]}

`kind`: `plain`, `arrow`, `method`, `class`, `generator`, `async`, `async generator`. `receives` are the parameters. The
first block is where it begins.

## A block

    {"block": "b1", "takes": ["v3", "v4"], "caught": "b7",
     "does": [ ... ],
     "end": {"op": "branch", "args": ["v6"], "yes": {"to": "b2", "gives": ["v5"]}, "no": {"to": "b3", "gives": []}}}

- A value is written once and never again. Where ways meet, the block takes values (`takes`) and each way gives them
  (`gives`). That is SSA with arguments of blocks in place of phi.
- `does` is run from the first to the last. `end` is one of: jump, branch, switch, return, throw, suspend, stop.
- `caught` is where an error of this block goes. It takes one value, the error. Behind an error nobody knows how far the
  block came, so **the handler sees only values from before the block**. What changes inside and is needed there is a
  `slot`.

## An operation

    {"v": "v6", "op": "less", "args": ["v3", {"number": 16}]}
    {"op": "set", "args": ["v1", "v3", "v5"], "strict": true}
    {"v": ["v8", "v9"], "op": "iterator_step", "args": ["v7"]}

An argument is the name of a value or a constant:

| Constant | |
|---|---|
| `{"number": 1.5}` | also `"NaN"`, `"Infinity"`, `"-Infinity"`, `"-0"` as texts |
| `{"text": "a"}` | half a surrogate pair is written as `\ud800`, which JSON allows |
| `{"bigint": "12"}` `{"boolean": true}` `{"null": 0}` `{"undefined": 0}` | |
| `{"symbol": "iterator"}` | a symbol of the language. Others are values |
| `{"global": "Math.imul"}` | an object of the language, as it is before a page runs. Anything else is `global_get` and `get` |
| `{"hole": 0}` | an item of a list that is not there |
| `{"spread": "v4"}` | in a list of arguments or items |

### Effects

Each operation has an effect, which says what a tool may do with it:

| Effect | A tool may |
|---|---|
| `none` | move it, do it twice, or leave it out when nobody uses it |
| `read` | move it, but over no `write` and no `any` |
| `make` | leave it out when nobody uses it. Never do it twice: two objects are not the same |
| `write`, `any` | do nothing with it |

`a + b` is `any`: with an object it calls `valueOf`. When both are known to be no objects it has no effect. The operation
then says so, `"calm": "a0"`, and `a0` is the reason: a proof, or an `assume` that stops the program if it is wrong.
**A throw is no effect of its own**: `throws` says that an operation can end the block. It may not be moved over a
`write` or an `any` either, unless it is known not to throw.

## What came in

    {"input": "i0", "kind": "browser", "what": "Navigator.userAgent"}

`kind`: `argument`, `browser`, `clock`, `random`, `network`, `storage`, `message`, `person`, `unknown`. Reading it is an
ordinary `get` or `call`. The evidence of its value names the input.

## Evidence

    {"evidence": "f0", "state": "checked", "ran": 3,
     "values": {"v6": {"holds": "open", "from": {"i0": "value", "i2": "choice"}, "types": ["boolean"], "seen": 48}},
     "ways": {"b1/yes": 47, "b1/no": 1, "b2/to": 47},
     "assumes": {"a0": {"why": "v3 was a number in 48 of 48 rounds", "kind": "seen"}}}

- `holds` is one of three, for each value:
  - `fixed`: it follows from the script alone
  - `open`: something that came in is in it. `from` names each input and how it is in there: `value`, or `choice` when it
    only decided between others
  - `unknown`: nobody can tell, with `why`. **There is no "maybe".** What may be in a value makes it `unknown`, with the
    inputs in `perhaps`, so that a weak analysis cannot pass for a strong one
- `ways` counts each edge. 0 is a way that exists and never ran. An edge without a number is a fault.
- `assumes` tells why. `kind`: `proved`, `seen` (each time so far) or `named by a person`.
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

`a?` can be missing, `a*` is any number of them, `name=` is a mark that is no value.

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
| `increment` | `a` | any, calm with primitives, throws | One more, of a number or a BigInt | `a++` |
| `decrement` | `a` | any, calm with primitives, throws | One less, of a number or a BigInt | `a--` |
| `to_number` | `a` | any, calm with primitives, throws | As a number | `+a` |
| `to_numeric` | `a` | any, calm with primitives, throws | As a number or a BigInt | `a++ without the sum` |
| `to_string` | `a` | any, calm with primitives, throws | As a text | ``${a}`` |
| `to_key` | `a` | any, calm with primitives, throws | As the name of a field: a text or a symbol | `{ [a]: 0 }` |
| `to_object` | `a` | make, throws | As an object | `Object(a)` |
| `instance_of` | `a class` | any, throws | Whether the class made it | `a instanceof class` |
| `has` | `key object` | any, throws | Whether there is such a field | `key in object` |
| `get` | `object key receiver?` | any, calm with plain, throws | What a field holds. receiver: for super.key | `object[key]` |
| `set` | `object key value receiver? strict=` → nothing | any, calm with plain, throws | Writes a field | `object[key] = value` |
| `define` | `object key value enumerable= writable= configurable=` → nothing | any, calm with plain, throws | Makes a field of its own, without asking a setter | `{ [key]: value }` |
| `define_accessor` | `object key get? set? enumerable= configurable=` → nothing | any, calm with plain, throws | Makes a getter or a setter | `{ get [key]() {} }` |
| `delete` | `object key strict=` | any, calm with plain, throws | Takes a field away | `delete object[key]` |
| `set_prototype` | `object prototype` → nothing | any, calm with plain, throws | __proto__ in a literal | `{ __proto__: prototype }` |
| `private_name` | `name=` | make | A new private name of a class | `#name` |
| `private_get` | `object private` | any, throws | Reads a private field, method or getter | `object.#name` |
| `private_set` | `object private value` → nothing | any, throws | Writes one | `object.#name = value` |
| `private_define` | `object private value` → nothing | write, throws | Gives an object one | `class { #name = value }` |
| `private_has` | `object private` | read, throws | Whether it has one | `#name in object` |
| `object` |  | make | A new object without fields | `{}` |
| `array` | `items*` | make | A new list. An item can be a hole | `[a, , b]` |
| `array_append` | `array iterable` → nothing | any, throws | Puts everything of something at the end | `[...array, ...iterable]` |
| `copy_fields` | `object from except*` → nothing | any, throws | Copies fields that can be listed | `{ ...from }` |
| `regexp` | `source= flags=` | make | A new regular expression | `/a/g` |
| `template` | `strings= raw=` | read | The texts of a tagged template: one object for each place in the code | `tag`a${b}`` |
| `closure` | `captures* function=` | make | A new function | `() => {}` |
| `arguments` | `mapped=` | make | The object `arguments`. mapped: it is tied to the parameters | `arguments` |
| `rest_arguments` | `from=` | make | The arguments from a number on, as a list | `(...rest) => {}` |
| `slot` | `value? name=` | make | A new variable that a closure shares, or that outlives a try. Without a value it is not there yet | `let a` |
| `slot_get` | `slot` | read, throws | What it holds. Throws when it is not there yet | `a` |
| `slot_set` | `slot value first=` → nothing | write, throws | Writes it. first: this is its declaration | `a = value` |
| `global_get` | `name= quiet=` | any, throws | A variable of the page by name. quiet: undefined when there is none, as typeof asks | `name` |
| `global_set` | `value name= strict=` → nothing | any, throws | Writes one | `name = value` |
| `global_declare` | `value? name= kind=` → nothing | any, throws | var and function at the top of a script, let, const and class | `var name` |
| `scope` | `object? kind=` | make, throws | A scope that is asked by name: with (object), or the variables of a direct eval | `with (object) {}` |
| `name_get` | `scope name= quiet=` | any, throws | Looks a name up, scope by scope | `name` |
| `name_set` | `scope value name= strict=` → nothing | any, throws | Writes where the name is found | `name = value` |
| `name_delete` | `scope name=` | any, throws | delete of a name | `delete name` |
| `module_get` | `module= name=` | read, throws | A variable of this module or an imported one | `name` |
| `module_set` | `value name=` → nothing | write, throws | Writes an exported variable | `name = value` |
| `module_object` | `module= kind=` | read | import.meta, or everything a module exports | `import.meta` |
| `import` | `specifier options?` | any, throws | Loads a module and gives a promise | `import(specifier)` |
| `call` | `callee this args* optional=` | any, throws | Calls a function. An argument can be a list to spread | `callee(...args)` |
| `construct` | `callee new_target args*` | any, throws | Makes an instance | `new callee(...args)` |
| `super_constructor` | `function` | read, throws | What super() calls | `super()` |
| `eval` | `scope args* strict=` | any, throws | A direct eval: its text sees the variables around it | `eval(text)` |
| `iterator_open` | `iterable kind=` | any, throws | Begins to go through something | `for (const a of iterable)` |
| `iterator_step` | `iterator` → 2 | any, throws | The next one: whether it is over, and the value | `iterator.next()` |
| `iterator_close` | `iterator after=` → nothing | any, throws | Ends it early | `iterator.return()` |
| `names_open` | `object` | any, throws | Begins to go through the names of an object | `for (const name in object)` |
| `names_step` | `names` → 2 | any, throws | The next name that is still there: whether it is over, and the name | `for (const name in object)` |
| `check` | `value is= name=` → nothing | none, throws | Throws the error of the language when the value is not what is asked | `null.x` |
| `error` | `message? kind=` | make | An error that the language itself makes | `new TypeError(message)` |
| `dispose_open` | `kind=` | make | Begins to collect what `using` has to end | `using a = value` |
| `dispose_add` | `stack value` | any, throws | One more to end | `using a = value` |
| `dispose` | `stack error?` | any, throws | Ends them, the last one first. Gives a promise if one has to be waited for | `the end of a block with using` |
| `debugger` |  → nothing | any | The statement debugger | `debugger` |
| `assume` | `condition assumption=` → nothing | none | Stops the program, visibly, when this does not hold. The only way to take something for granted | `if (!condition) stop()` |
| `unknown` | `args* why=` | any, throws | Something happened here that C1 cannot say | `unknown()` |

| End of a block | Takes | Ways | What it does |
|---|---|---|---|
| `jump` |  | `to` | Goes on there |
| `branch` | `test` | `yes` `no` | Two ways. test: a value, counted as true or false |
| `switch` | `on` | `cases*` `other` | Many ways, by a number or a text without conversion |
| `return` | `value` |  | The end of the function |
| `throw` | `value` |  | An error. It goes to the handler of the block, or to the caller |
| `suspend` | `value kind=` | `next` `throw` `return` | yield or await. Three ways back: with a value, with an error, with an end |
| `stop` | `why=` |  | Nobody knows what comes here: it never ran, or the recording ends |

<!-- end of operations -->

## What V8 has and the IR does not

Registers, the accumulator, contexts, the number of a round, feedback and tiers are how V8 runs a program and not what
it does. `schema/ir/v8-bytecodes.json` has all bytecodes of the build and all functions of V8 that its code generator
calls. One without an entry fails a test, so a new version of V8 shows by itself what is new in the language.

## WASM

Not in 1.0. The names `wasm.*` are kept for it: they will be the instructions of WebAssembly under their own names, such
as `wasm.i32.add`, with `wasm.` memories, tables and types, in the same functions, blocks and evidence. A header with
`"language": "wasm"` or `"both"` says that they occur. A program in JavaScript that calls into WASM is complete today: that is a
`call`.

## The rules a file has to keep

A file that breaks one is refused, and the message names the rule.

1. The version is known. A reader of 1.x reads every 1.y: what it does not know it keeps and shows, and it never guesses.
2. Every name is there once. Every name that is used is there.
3. Every operation is in `operations.json`, with the arguments, results and marks it has there.
4. A value is written before it is used, on every way that leads there.
5. An edge gives as many values as its block takes.
6. A block that can be reached ends. Only `end` leaves it.
7. The handler of a block uses no value that is made in that block.
8. Every edge has a count in the evidence, and one that never ran leads to `stop` or to code that was seen on another way.
9. `calm` names an assumption that is there.
10. Every value has `holds`, and `open` names at least one input.
11. When the header is not `whole`, it says what is missing.
12. A file has limits: no reader has to take more than it wants, and deep nesting is refused. It can come from anywhere.

## Versions

The second number grows when something is added that an older reader may pass over. The first grows when the meaning of
something changes. An operation is never given another meaning under the same name.

## Measured against

The schema is good when every kind of interpreter and all of the language fit into it, and not when one VM does.

- Every bytecode and every function that V8's code generator calls has an entry: `test/ir.test.js`.
- Every program of the map of the language can be written in it, and gives the same as the script: to be built.
- The same program in each of the 13 kinds of `bench/builds.js` gives the same `program`: to be built. This is the
  strongest test there is, since the machine is what differs between them.
- Real targets are a test of size and of speed. Nothing in here was made for one of them, and if one does not fit, the
  language is looked at and not the target.

## Open questions

- Two programs are the same when only names and the order of independent operations differ. The one form that both are
  brought to is not written down yet.
- `with`, direct `eval` and names of the page that appear later keep a scope that is asked by name. How often a program
  can do without is not measured.
- Threads: a worker is a program of its own and `call` its message. Shared memory has an order that one list cannot
  hold.
