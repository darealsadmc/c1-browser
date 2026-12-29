# Reading WebAssembly modules

`c1 wasm <session>:<script>|<module.wasm> [view] [function]`, and the verb `wasm` for agents. Nothing here needs the browser: the module is
read from the recording or from a file (`src/wasm-verbs.js`). With `--out FILE` the file holds what the view gives: `code` as a script, every other view as JSON.

| View | What it gives | Where |
|---|---|---|
| `summary` | imports, exports, known hashes, tables and libraries | `src/wasm-known.js` |
| `functions` | every function with its size, who calls it and why it can be reached | `src/wasm-graph.js` |
| `code` | one function, or the whole module, as JavaScript that runs | `src/wasm-readable.js` |
| `graph` | the blocks of one function and the ways between them | `src/wasm-graph.js` |
| `calls` | who calls whom, also through tables | `src/wasm-graph.js` |
| `compare` | what is the same, moved, changed, removed and new in another build | `src/wasm-compare.js` |
| `check` | runs functions in the engine and as readable code, and compares | `src/wasm-check.js` |
| `run` | one function alone, as an experiment | `src/wasm-run.js` |

## Readable code

A function goes through four steps: its bytes become instructions (`wasm-body.js`), the stack becomes expressions (`wasm-tree.js`),
expressions that are used once go where they are used (`wasm-tidy.js`), and the rest is written down (`wasm-print.js`). The left column
of a line is the first of the bytes that it stands for.

The text is JavaScript, so it can be tested and not only looked at. `| 0` and `>>> 0` stay where the bits matter. Words such as `load32`
are functions of `src/wasm-runtime.js`. What the text does is compared with the engine: 49,367 assertions of the official tests, random
programs, and real modules (`test/wasm-spec.test.js`, `test/wasm-readable.test.js`). `check` does the same with any module; it says for how
many inputs, how many ways through the code there are and how many of them the runs came to, and names the functions where some are missing.

Without a readable form: objects of the engine (the "GC" types), exceptions, memories with addresses of 64 bits. Such a function is
named with the reason. Different on purpose: the bits inside a NaN, and very deep tail calls.

## Graphs

A block is named by the byte where it begins. `flowOf` reads the blocks from the instructions, not from the readable text; for 150 random
programs every step that was really taken is a way in the graph. A call through a table can reach every function of the table with the
right signature. If a table is imported, exported or written to, more than these can be in it, and the answer says so.

## What is known about a module

Hashes and ciphers are found by the same list as in decompiled code, see "Known algorithms" in [TRACER.md](TRACER.md), with constants of
64 bits in addition. Tables are looked for in the data of the module, also with some entries changed. Libraries are only named by texts
they leave behind, such as the path of a Rust crate; a stripped library stays unnamed.

## Two builds

Numbers of functions and places in memory move with every build, so they are not compared as they are. Functions are paired by name, by
what they do, by where they are called from, by their order, and at last by how much they are alike. Only the last is a guess, and is
marked so. After that it is asked whether what the numbers stand for belongs together: a call has to reach the paired function or the
import of the same name, a global has to begin with the same value, and at a place in memory the same bytes have to stand, up to the next
place that a function names and at most 4096.

| State | Meaning |
|---|---|
| `same` | the same instructions and numbers, and everything they name belongs together. What is called there has a state of its own |
| `moved` | only numbers that can be places in memory are others, and the same bytes stand there. The numbers are listed |
| `unclear` | the same instructions, but nothing tells whether what `not_compared` names belongs together, or whether `other_data` is a change |
| `changed` | anything else: other instructions, other `values`, something else in `outside` that is called or read, or other data |

A number can be a place when it is at least 1024, lies in the memory the module begins with, and is not multiplied, shifted, or used with
`and`, `xor` or a division. So a number that is only added or compared can be told as `moved` when it is none; it is listed for that reason.
Modules written by hand often begin their data at 0. Below 1024 a number only counts as a place where a load uses it: `i32.const 64; i32.load` reads
that place for certain, so other bytes there are `changed`. In `i32.load offset=64` and `i32.const 64; i32.add; i32.load` the number can also be the
distance of a field in an object, so other bytes make the function `unclear`. What reaches a low place in another way is not told.

When data moved, nobody knows where a table ends or which of its values are places, so other bytes make a function `unclear` and not
`changed`. The whole memory is compared as well, and what a call through a table reaches is told apart from the states.

Measured with the names hidden, on the Brotli library with 182 functions of its own: a new version with its files in another order, all
182 right; `-O3` instead of `-O2`, 170 of 177 right and none wrong; `-Os` instead of `-O2`, 113 of 181 right and 1 wrong. Functions that
the compiler put into others are not found. In that new version one function has another code, and it is the only one called `changed`; 99
are `same`, 31 `moved`, and 51 `unclear` because of data that moved. With the files in the old order it is 181 `same` and 1 `changed`.

## Into Ghidra

`c1 ghidra <session>:<script>|<module.wasm>`, verb `ghidra` (`src/ghidra-verbs.js`), writes a new folder under `data/ghidra` with

- `module.wasm`, byte for byte as it was recorded
- `marks.tsv`, what C1 knows: for each function its number and name in C1, known algorithms with what was found, missing, changed and not
  compared, and the tables it uses; a comment at the constant of an algorithm; labels for tables; bookmarks for all of these and for libraries
- `C1Marks.java`, a script for Ghidra that sets them. It stops when the SHA-256 of the open program is another one, adds to comments that are
  there, and can run again

The answer has the command for `analyzeHeadless`. In the window, import the module and run the script from the Script Manager. Ghidra cannot
read WebAssembly by itself: the extension [ghidra-wasm-plugin](https://github.com/nneonneo/ghidra-wasm-plugin) (GPL-3, not part of C1) does.
Its loader puts the file at `0x80000000` and the first memory at 0, and the marks count on that. Only the first memory gets marks.

With a recording alone the command lists the programs in it: modules, and answers that are PE, ELF, Mach-O, DEX or Java by how they begin. With
the number of a request it writes that one as `program.bin`, without an ending that Windows would run. C1 has no marks for these.

Ghidra carries out what stands in `{@...}` of a comment when somebody clicks it, so that is broken up in every text of the page.

**Not tried with Ghidra itself.** The places were read from the source of the extension, version 2.4.0, and the test runs the script against
stand-ins with the methods of Ghidra 12.0.

## One function alone

    c1 wasm 12:7 run crc32 --arg 5000 --arg 9 --memory 5000=text:123456789
    c1 wasm 12:7 run hash --first 'malloc(9)' --memory '$1=text:123456789' --arg '$1' --arg 9 --answer env.now=5

The engine runs the instructions of the module themselves, in a thread of its own. Only a counter is added at the head of functions and
loops, which ends the run after a number of steps, the same number every time. A clock ends whatever is left. Imports are cut off: they
give what `--answer` says, or 0, and what they were given is in the answer, together with every change of memory and globals. The memory
begins as the module describes it, not as it was when the page used it.
