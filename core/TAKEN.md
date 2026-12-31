# What the Rust walk was taken from

`core/src/walk` follows JavaScript, which stays the reference until both agree in every test and in the benchmark. When
one of these files changes, the Rust file beside it has to follow, and this table with it. `git log <commit>..HEAD --
<file>` says what is still to come.

| Rust | JavaScript | Commit |
|---|---|---|
| `walk/run.rs`, `execute.rs`, `memory.rs`, `calls.rs`, `formula.rs`, `state.rs`, `eyes.rs`, `node.rs` | `src/shadow.js` | 7d781135 and the repair of #505 |
| `walk/by_name.rs` | `src/by-name.js` | 91432fbd |
| `walk/code.rs` | what a name of a bytecode does: `doingOf` of `src/shadow.js` | 7d781135 and the repair of #505 |
| `walk/state.rs`, `LongTexts` | `src/long-texts.js` | 5ce9543e |

`src/bytecodes.js` and `src/literal-contents.js` are not written again: `test/core-walk.js` puts what they say into the
tables that the core reads.

`core/src/formula` takes `src/formula.js` (evaluate, text, sum, sizes) as of the commit that adds this line. Both are
compared on random formulas by `test/core-formula.test.js`; `C1_SEED` and `C1_COUNT` choose others. It says "not known"
where the JavaScript calculates:

- the sine, the logarithm, `Math.pow` and their like: V8 has its own, whose last digit can differ, so they are to be
  written after V8's and not taken from Rust;
- BigInt, `parseInt` of a number above 2^53 in a base other than 10, and `Math.random`, which nobody can know.

`core/src/formula/accessor.rs` takes the half of `src/accessors.js` that reads formulas.

`core/src/flow` takes `src/flow.js`, `src/structure.js`, `src/carried-numbers.js`, `src/letters-together.js` and `src/held-values.js` whole, `callDirectly` of `src/known-methods.js`, and `reachable`, `pushes` and `shortest` of `src/decompile.js`, as of the commit that adds this line.
Both are compared on random programs by `test/core-flow.test.js`, and `test/flow-runs.test.js` runs such programs before
and after they are made shorter, so that a fault which both have is seen as well.

`core/src/flow/algorithms.rs`, `algorithm_list.rs` and `algorithm_runs.rs` take `src/algorithms.js`,
`src/algorithm-list.js` and `src/algorithm-runs.js` whole, as of the commit that adds this line. What `numbersOf` reads
from the steps of a recording comes into `Numbers::step`. `test/core-algorithms.test.js` compares both on random
programs that calculate the known algorithms, each in many forms and some with one number changed, and
`test/algorithm-forms.test.js` checks the JavaScript on the same programs against what they really calculate. `C1_SEED`,
`C1_COUNT` and `C1_ONLY` choose others. `src/wasm-known.js` with its constants of 64 bits and its tables in memory is
not taken.

## Not taken yet

- What only the formulas of a program need, all that hangs on `isNew` of the eyes: spreads, `for in`, accessors,
  closures with variables, rest parameters, aliases, `keep`, `setAside`, `begin`, `unseen`, `results`, classes with
  `super`, and how long a list is in the middle of an instruction.
- `#found`: `exec()` and `match()` with a regular expression that reads the program and remembers where it stopped. The
  core refuses such a trace there (`Fault::Refused`) and never answers differently.
- `remembered` (`src/remembered.js`): lists that keep what was decoded from the program.

## Where the core refuses and JavaScript does not

Only damaged traces have this: a number above 2^53, which JavaScript rounds, and an object or a text with a number above
2^30. The core refuses them where they stand, JavaScript a few steps later or never. What V8 never writes otherwise is
refused by both.

## How they are compared

`test/core-walk.js` makes one number of every call of an eye on both sides, with the whole formulas and all values in
them. `node bench/core-walk.js FILE` does that for a recorded trace and prints only counts, the eye and the step of the
first difference, time and memory.
