# Reading WebAssembly modules

`c1 wasm <session>:<script>|<module.wasm> [view] [function]`, and the verb `wasm` for agents. Nothing here needs the browser: the module is
read from the recording or from a file (`src/wasm-verbs.js`).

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
marked so. A pair is `same`, `moved` (only numbers from 1024 on, which can be addresses, differ) or `changed`.

Measured with the names hidden, on the Brotli library with 182 functions of its own: a new version with its files in another order, all
182 right; `-O3` instead of `-O2`, 170 of 177 right and none wrong; `-Os` instead of `-O2`, 113 of 181 right and 1 wrong. Functions that
the compiler put into others are not found.

## One function alone

    c1 wasm 12:7 run crc32 --arg 5000 --arg 9 --memory 5000=text:123456789
    c1 wasm 12:7 run hash --first 'malloc(9)' --memory '$1=text:123456789' --arg '$1' --arg 9 --answer env.now=5

The engine runs the instructions of the module themselves, in a thread of its own. Only a counter is added at the head of functions and
loops, which ends the run after a number of steps, the same number every time. A clock ends whatever is left. Imports are cut off: they
give what `--answer` says, or 0, and what they were given is in the answer, together with every change of memory and globals. The memory
begins as the module describes it, not as it was when the page used it.
