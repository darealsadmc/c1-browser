# What the Rust walk was taken from

`core/src/walk` follows JavaScript, which stays the reference until both agree in every test and in the benchmark. When
one of these files changes, the Rust file beside it has to follow, and this table with it. `git log <commit>..HEAD --
<file>` says what is still to come.

| Rust | JavaScript | Commit |
|---|---|---|
| `walk/run.rs`, `execute.rs`, `memory.rs`, `calls.rs`, `formula.rs`, `state.rs`, `eyes.rs`, `node.rs` | `src/shadow.js` | 5a504965 |
| `walk/by_name.rs` | `src/by-name.js` | 91432fbd |
| `walk/code.rs` | what a name of a bytecode does: `doingOf` of `src/shadow.js` | 5a504965 |
| `walk/state.rs`, `LongTexts` | `src/long-texts.js` | 5ce9543e |
| `walk/decoders.rs` | `src/decoders.js` | a3989399, which is d8d545ed |
| `walk/given.rs` | `src/given-values.js` | e6124475 |
| `walk/own.rs` | `src/own-constants.js` | 5a504965 |
| `walk/host.rs` | nothing: who asks, and the steps in pieces | |
| `walk/dispatch.rs` | `Selections` and the search for a dispatcher of `src/lift.js` | the commit that adds this line |
| `walk/remembered.rs` | `src/remembered.js` | the commit that adds this line |
| `walk/forms.rs`, `classes.rs`, `accessors.rs`, `closures.rs` | what `isNew` of the eyes turns on in `src/shadow.js` | c552e177 |
| `walk/ways.rs` | `src/other-ways.js`, without `neverRan`, which reads the text of the scripts | the commit that adds this line |

`src/bytecodes.js`, `src/literal-contents.js` and `src/standard.js` are not written again: `src/core.js` puts what they
say into the tables that the core reads.

A `Node` of the walk is a value of one moment, and what a program is made of stands in `Formulas` of `core/src/formula`.
One place turns the first into the second, where `src/lift.js` has `formulaOf`, and nothing behind it ever sees a `Node`.

## What C1 uses

`decodersOf` of `src/decoders.js` and `findDispatch` of `src/lift.js` ask the core first, for `vm`, `deobfuscate` and
whoever else calls them. It runs inside of the same thread as WASM: `core/wasm` is a small crate around the core that has
the names and the pointers, `src/in-core.js` is the other side of it, and `src/core.js` writes the questions and reads the
answers of `walk/search.rs`. The steps of the trace are handed over in pieces (`walk/host.rs`), and after each piece the
walk says how far it is and asks whether to go on.

    cargo build --release -p c1-core-wasm --target wasm32-unknown-unknown

`node scripts/interface.js copy <folder>` and `scripts/baseline.js` put it to the files of the C1 page, and Node takes it
from there as well (`coreAt` of `src/platform.js`); `C1_CORE` names the target folder of a build instead. `decoders_by`
and `dispatcher_by` in the answers, and "Searched in" on the C1 page, say which of the two ran and why it was not the
core. Both searches in JavaScript are there for a time only. They go when nothing on this list is left:

- the rules of chrome://c1 forbid WASM until build 53 (`test/page-core.test.js` waits for it);
- c1-core.wasm is not there, or it is of another version than `src/`;
- BigInt values in a trace;
- `findDispatch` with `limits`, which only a test asks for.

Where a walk is stopped or finds no room, the search for a dispatcher works out what it saw until then, as in JavaScript.
JavaScript begins once more after it found no room, since it can collect garbage. The core does not: its memory never gets
smaller.

`core/src/formula` takes `src/formula.js` (evaluate, text, sum, sizes) as of the commit that adds this line. Both are
compared on random formulas by `test/core-formula.test.js`; `C1_SEED` and `C1_COUNT` choose others. It says "not known"
where the JavaScript calculates:

- the sine, the logarithm, `Math.pow` and their like: V8 has its own, whose last digit can differ, so they are to be
  written after V8's and not taken from Rust;
- BigInt, `parseInt` of a number above 2^53 in a base other than 10, and `Math.random`, which nobody can know.

`core/src/formula/accessor.rs` takes the half of `src/accessors.js` that reads formulas.

`core/src/flow` takes `src/flow.js`, `src/structure.js`, `src/carried-numbers.js`, `src/letters-together.js`,
`src/held-values.js`, `src/frame-values.js`, `src/frame-returns.js` and `src/call-frames.js` whole, `callDirectly` of
`src/known-methods.js`, and `reachable`, `pushes` and `shortest` of `src/decompile.js`, as of the commit that adds this
line. Both are compared on random programs by `test/core-flow.test.js`, and `test/flow-runs.test.js` runs such programs
before and after they are made shorter, so that a fault which both have is seen as well. The frames of calls
(`core/src/flow/frames`) have the same two tests: `test/core-frames.test.js` and `test/frame-runs.test.js`.

`core/src/loops` takes `src/unroll.js` and `src/buffers.js` whole. `test/core-loops.test.js` compares both on random
instructions, `test/unroll-runs.test.js` runs such instructions with and without their loops. C1 does not use it yet.
The JavaScript walks all writes of an instruction for each read. Here they are kept for each object, so that a loop of
many rounds stays fast.

`core/src/explain` takes `src/explain.js`, `src/pauses.js`, and of `src/operands.js` what an operand is: `is` and the
keys. What writes operands into formulas (`replace`, `in`, the names of keys) is still only in JavaScript.
`core/src/lifted.rs` holds the lift that the walk makes. `test/core-explain.test.js` compares both on the VMs of random
instructions and on lifts that `test/lift-changes.js` changed at random. C1 does not use it yet.

`core/src/instructions` takes `src/handler-state.js` and `src/written-operands.js` whole, and of `src/instructions.js`
what goes over the steps: `instructionsOf`, `beginningOf` and `Fixed`, without `scope` and `valuesOf` of other
recordings. `core/src/formula/always.rs` takes `src/always.js`, and `core/src/formula/times.rs` takes `timesOf` and
`keptAddress` of `src/counted-from.js`. Still only in JavaScript: `blockOf`, `functionsOf`, `addressLists`, and which
functions an instruction makes or calls (`src/guests.js`).

`test/core-keys.test.js` compares the questions about keys. `test/core-instructions.test.js` compares all instructions
with their ways, and what `Fixed` answers about each formula in them, on the lifts of random VMs and on random changes
of those. Of 52 faults that were planted in the JavaScript such changes showed 47. They do not reach: an object with
one name that is another one in a second run, a list that a call got under its own formula, an operand that the program
writes and that is no value, an instruction that reads the operand which it writes, and the order of what follows two
ways out of one loop.

`core/src/flow/algorithms.rs`, `algorithm_list.rs` and `algorithm_runs.rs` take `src/algorithms.js`,
`src/algorithm-list.js` and `src/algorithm-runs.js` whole, as of the commit that adds this line. What `numbersOf` reads
from the steps of a recording comes into `Numbers::step`. `test/core-algorithms.test.js` compares both on random
programs that calculate the known algorithms, each in many forms and some with one number changed, and
`test/algorithm-forms.test.js` checks the JavaScript on the same programs against what they really calculate. `C1_SEED`,
`C1_COUNT` and `C1_ONLY` choose others. `src/wasm-known.js` with its constants of 64 bits and its tables in memory is
not taken.

## Not taken yet

- Of what only the formulas of a program need, all that hangs on `isNew` of the eyes: `keep`, `setAside`, `begin`,
  `unseen`, `results`, and how long a list is in the middle of an instruction. C1 does not use this part yet.

## Where the core refuses and JavaScript does not

`core/src/regexp.rs` finds what V8 finds and is not taken from anywhere: JavaScript asks V8 itself. It is used where a
program is read with `exec()` or `match()`, and `test/core-regexp.test.js` compares it with V8 on random patterns. What
it does not know is refused by name: the flag `v`, `i` together with `u`, `\p{…}`, groups with flags of their own, two
groups with one name, a name with an escape, a negated class with `i` and letters above U+007F, more than 100 groups in
one another, and a search of more than 50 million steps.

Beside that only damaged traces have this: a number above 2^53, which JavaScript rounds, and an object or a text with a
number above 2^30. The core refuses them where they stand, JavaScript a few steps later or never. What V8 never writes
otherwise is refused by both.

## How they are compared

`test/core-walk.js` makes one number of every call of an eye on both sides, with the whole formulas and all values in
them. `test/core-decoders.test.js` and `test/core-dispatcher.test.js` compare all that the two searches give.
`node bench/core-walk.js FILE` does the first for a recorded trace and prints only counts, the eye and the step of the
first difference, time and memory. The way `as for sources` also has the eyes that only `src/taint.js` asks for: `caught`,
`runsWith`, `oneOf`, `isShared`, `isAsked` and `everyRead`, and which list was passed entry by entry.

`test/core-forms.test.js` compares what only the formulas of a program need, on small programs with one form of the
language each, in two ways: everything is new, and only some objects are new and some functions outside. Its eyes
choose by the numbers in the trace, so that both sides choose the same. Of 124 faults that were planted in the Rust
such programs showed 121. Not shown: that the length of a list from a literal goes along when the list gets its
number, since the trace says that length again at the same moment; that a scope is another one than the one that the
same function made at the same level, since PushContext forgets that one before; that the formulas of the constructors
above and of the variables in a box are kept while a call goes on, since other places keep them as well. Some were
shown only against a copy of `src/shadow.js` without the length of a list in the middle of an instruction.
