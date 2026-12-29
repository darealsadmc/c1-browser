# 100 million steps

The aim: a visit with 100 million steps of V8 is read and analysed on an ordinary computer (12 threads, 16 GB) in well under a minute, with
less than 2 GB, and with the same results as following every step one by one.

## The idea: work once for each different thing

A VM is a small program that runs long. On the BotGuard trace, 23,630,048 steps are 699,806 stretches (what a function runs between two loop
heads, without what it calls), and these go only about 750 different ways, 15,468 steps in all. That is 0.07 % of the steps. Everything that
costs much is done once for each way. What remains for each step is reading it and comparing its value.

    time = S / (r · p)  +  D / l  +  E · k / c  +  Q

| | What it is | BotGuard, 23.6 million | At 100 million, if the kind of work stays the same |
|---|---|---|---|
| S | steps | 23,630,048 | 100,000,000 |
| r | steps one reader reads and checks in a second | 7.9 million, measured, with jumps checked too | the same |
| p | readers at once | 1 | 1 to 4, limited by memory |
| D | steps in all different ways | 15,468, measured | grows with new code, not with time |
| l | steps that get formulas in a second | 252,000, measured with `Shadow` | the same |
| E | stretches | 699,806, measured | about 3 million |
| k | values that go into a stretch from outside | 12.0, measured: 4.6 registers and 7.4 told by V8 | the same |
| c | values compared in a second in one loop over a column | 125 million, measured on a busy computer | the same |
| Q | the question itself, on the index | not measured | |

The formula leaves out work that is done for every step today and is no comparison: keeping every write for the view of the VM's state, the
operands of every step, and reading the trace again for the dispatcher and the decoders. These have to become questions to layers 1 and 4.

With one reader the first term is 3.0 s for BotGuard and would be about 13 s for 100 million. The second is less than 0.1 s, where the way
of today needs 40 s. The third is 0.07 s, and 0.3 s at 100 million. The fourth is open and has to be measured before anybody promises a total.

**Where the 3.0 s go**, roughly, measured on a busy computer: 65 % reading the numbers of the trace and following the way, 19 % doing the
work of the bytecodes, 16 % comparing with what V8 wrote. So fewer records help more than faster arithmetic. Without generated code the
same pass takes 3.9 s, and 1.3 to 1.5 times as long as with it on a busy computer. The results are the same.

## Five layers

Each layer reads only the one below. Everything is in arrays of numbers; objects are made only for what somebody looks at.

1. **Index** (`src/step-check.js`). One pass with plain values and no formulas. For each stretch: its way, its place in the trace, its caller.
   Values are not kept: a place in the trace is enough to read them again. 12 bytes for a stretch, about 36 MB at 100 million steps.
2. **Templates.** Each way gets its formulas once, from `Shadow` on one of its stretches, with holes for what comes from outside. Where a
   hole gets its value (a word in the code, a read, a parameter) is known from `Shadow` and from nowhere else. An instruction is often more
   than one stretch: the loop, a function that reads the program, and a handler. So templates are put into each other along the calls.
3. **Columns.** All stretches of one way are a table: a row for each, a column for each hole, and a column for each question whether two
   places are the same one ("is what read 2 looked at what write 1 changed"). The template is checked against the whole table in one
   generated loop. **A column can only prove a template wrong.** That a value never changed, or was always equal to another, proves nothing.
4. **Links** (`src/links.js`). For every read, the stretch that wrote the value last, as one number. Where a value comes from, where it goes,
   what a request was made of and who else touched an object are walks over these numbers. They cost what the answer is long, not what the
   trace is long. BotGuard has 3,475,802 reads and writes, 78 MB of arrays, and the pass takes about a sixth longer than the index alone.
   At 100 million steps that would be about 330 MB. A read behind a built-in function that may have changed the object says so (`MAYBE`): it
   means "not known", never "nobody".
5. **Full walk, only where somebody looks.** `Shadow` starts at a chosen stretch with the values of the index.

## What uses the index today

Without formulas, in `vm`: what a script without a VM read most (`src/most-read.js`), code that begins late (`src/late-code.js`) and the
call sites of a dispatcher (`src/call-sites.js`). With formulas for every step, still: the search for decoders and both passes of the lift.

What a script read most, alone, three runs each in a process of its own. The engine was being built beside it, so these have to be
measured again:

| | Steps | Following every value | On the index |
|---|---|---|---|
| virtualized and then confused | 9.7 million | 3.56 to 3.60 s, 266 to 271 MB | 0.70 to 0.71 s, 150 to 156 MB |
| a VM over a long list | 3.46 million | 0.62 to 0.65 s, 130 MB | 0.14 s, 75 MB |

What still follows every value, in seconds of computing, three runs each, old and new in turn or one after the other, other work beside
them. The process used at most 383 to 423 MB before and 352 to 380 MB now:

| | Steps | Whole search for decoders | Both passes of the lift |
|---|---|---|---|
| a VM over a long list, before | 3.46 million | 2.31 to 2.44 | 9.89 to 11.17 |
| now | | 1.84 to 2.11 | 7.44 to 7.70 |
| a VM over a long text, before | 3.58 million | 2.36 to 2.50 | 9.58 to 10.72 |
| now | | 1.91 to 2.09 | 6.59 to 7.17 |

If it goes on like that, 100 million steps need 4 to 5 minutes for these two alone. That is worked out, not measured. Two smaller VMs
behind other obfuscators (0.4 and 1.9 million steps) showed no difference: there most of the time is not in the steps.

## What has to be known before the templates

Four things come from the whole trace and not from one stretch: which variable is the position in the program, what the functions that decode
texts gave, which names never change, and which variable a name in eval code stands for. They are questions to the index and the links.

## Measured on small programs

8 programs of the benchmark, 4,725 stretches of instructions: 185 different ways, and 184 of them have exactly one formula. The one with two
is told apart by whether two operands named the same place. In `blind/checksum` 380 of 547 values never change within their way and 132 pairs
are equal in every row, and most of them are inputs that happened to be the same. That is why columns prove nothing.

## Looking for a dispatcher where there is none

The usual script has no VM and pays for the search all the same. The first 3 million steps are read with formulas. Behind them
`src/step-check.js` goes through the rest (about 0.08 s for a million steps) and only the beginnings of code that did not run before are
read with formulas: 200,000 steps in at most 8 places (`src/late-code.js`). A script of ordinary work with 10.1 million steps:

| | Processor | Most memory of the process |
|---|---|---|
| first 3 million steps only | 6.4 s | 368 MB |
| 30 million steps with formulas | 31.8 s | 509 MB |
| new code only | 9.9 s | 459 MB |

Each measured once, on a busy computer. 30 million steps are not measured.

## Rules

- No step is left out and nothing is estimated. A row that does not fit its template gets a template of its own. Each opcode says how many
  steps stand behind its formula.
- The slow way stays in the tests as the judge: both give the same on every program of the benchmark and on the first million steps of the
  large traces.
- What needs the whole trace ("nobody else ever wrote this") is only said when the trace has no hole and no end.
- Code made at run time is allowed, also in `chrome://c1`: speed goes first. It holds only integers and names of ours, which costs nothing.
- A number in this document is measured or says that it is not.

## Recording it faster

Reading is only half of it: a page with every step written down runs about 30 times slower. The time of a script in the hook test program,
best of 5 runs, in ms:

| | js-confuser, strong, 2.18 million steps | a plain VM loop, 11.85 million |
|---|---|---|
| no hook | 47 | 41 |
| hook at every bytecode, nothing done | 82 | 188 |
| every step written | 954 | 1,640 |
| pieces instead of steps, same recorder | 888 | 1,461 |

Calling the hook is cheap, and what the recorder does costs the time. **Pieces instead of steps**, where bytecodes that need no record keep
V8's own handler, leave out 62 % of the calls in the loop and save 11 % of the time. So the recorder comes first: it asked V8 and Blink the
same questions at every step. Without them it writes the same bytes in about 60 % of the time. This is in the next build of the engine.

**In the browser** BotGuard took 41.5 s for 23.6 million steps, 1.75 µs each, where the test program needs 0.25 to 0.4. Two differences are
known: Blink was asked for the page at every step, and 93 % of the blocks ended early because the names of a scope were written in between.
What each of them costs is not measured yet.

After that: places in the trace where a reader can begin (all registers, every few million steps), so that several read at once.

## What a lift by ways would save

`src/lift-by-ways.js` against the lift of today, both with the search for decoders, in seconds of computing, three runs each in a process
of its own, other work beside them. Of 59,985 instructions 258 were read:

| | Steps | Whole walk | By ways |
|---|---|---|---|
| a VM over a long text | 3.58 million | 12.2 to 14.4 s, 343 to 366 MB | 3.7 to 4.4 s, 226 to 229 MB |

The index takes 0.7 to 0.8 s of that. It gives the formulas only and no program, and nothing in C1 uses it yet. A program that lets an
input get near a counter or near its own code has to be read as a whole, see `src/possible-flows.js`. Those are 29 of the 99 small test
programs, and of the large copies of protections that were tried (krak-plain, confuser-vm-strong) all. A VM inside of a VM saves
nothing, because its first instruction holds all others.
