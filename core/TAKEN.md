# What the Rust walk was taken from

`core/src/walk` follows JavaScript, which stays the reference until both agree in every test and in the benchmark. When
one of these files changes, the Rust file beside it has to follow, and this table with it. `git log <commit>..HEAD --
<file>` says what is still to come.

| Rust | JavaScript | Commit |
|---|---|---|
| `walk/run.rs`, `execute.rs`, `memory.rs`, `calls.rs`, `formula.rs`, `state.rs`, `eyes.rs`, `node.rs` | `src/shadow.js` | 91432fbd |
| `walk/by_name.rs` | `src/by-name.js` | 91432fbd |
| `walk/code.rs` | what a name of a bytecode does: `doingOf` of `src/shadow.js` | 91432fbd |
| `walk/state.rs`, `LongTexts` | `src/long-texts.js` | 5ce9543e |

`src/bytecodes.js` and `src/literal-contents.js` are not written again: `test/core-walk.js` puts what they say into the
tables that the core reads.

## Not taken yet

- What only the formulas of a program need, all that hangs on `isNew` of the eyes: spreads, `for in`, accessors,
  closures with variables, rest parameters, aliases, `keep`, `setAside`, `begin`, `unseen`, `results`.
- `#found`: `exec()` and `match()` with a regular expression that reads the program and remembers where it stopped. The
  core refuses such a trace there (`Fault::Refused`) and never answers differently.
- `remembered` (`src/remembered.js`): lists that keep what was decoded from the program.
- `unwatched`, which `src/shadow.js` is to get: how often a function ran without a step in the trace, because its script
  was not watched, by script and start.

## Where the core refuses and JavaScript does not

Only damaged traces have these. A number above 2^53 is rounded by JavaScript, which then takes another sign. The length
of a list that is no number is kept by JavaScript and breaks it later with a `TypeError`.

## How they are compared

`test/core-walk.js` makes one number of every call of an eye on both sides, with the whole formulas and all values in
them. `node bench/core-walk.js FILE` does that for a recorded trace and prints only counts, the eye and the step of the
first difference, time and memory.
