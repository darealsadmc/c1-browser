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
   trace is long. BotGuard has 3,475,802 reads and writes, 78 MB of arrays. A read says `MAYBE` when the writer is not certain: it means
   "not known", never "nobody". `vm` uses them with `show: value`: `put_by` names the function that filled a cell when no instruction did.

   An answer is certain only if no rule knows of something that could have changed the place since the write, and V8 gave what was written.
   129 scripts that try to fool the links are a test (`test/link-traps.js`). On 119 recorded programs, 2,666,421 certain answers were compared
   with walks that know nothing of the links: 0 different, also with the rules alone. What stays uncertain there (68,796 of 2,739,008
   reads, 2.5 %; 6.7 % before): a name that an object can have from its prototype (53,877), variables that eval code can write (8,808),
   lists behind a `push` whose values or length are not known (4,155), and a few that a built-in function was given. On BotGuard it was
   11 % before; that was not measured again.

   Left open: something that no rule knows writes the same value once more. Then the writer before it is named. With the rules alone ten of the
   129 scripts get a wrong writer, among them a bound method that V8 calls as a getter, `JSON.parse` with a function and a revocable Proxy.

   | trace | steps | index | links before | links now |
   | --- | --- | --- | --- | --- |
   | `confuser-vm-light` weigh | 213,396 | 132 to 154 ms | 178 to 244 ms | 215 to 264 ms |
   | javascript-obfuscator sums | 3,877,825 | 329 to 430 ms | 589 to 874 ms | 1,147 to 1,247 ms |

   Three times each, beside other work. At 100 million steps like the second row that is about 30 s, once, and only when somebody asks.
5. **Full walk, only where somebody looks.** `Shadow` starts at a chosen stretch with the values of the index.

## What uses the index today

Without formulas, in `vm`: what a script without a VM read most (`src/most-read.js`), and the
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

The usual script has no VM and pays for the search all the same. The whole trace is read with formulas (#437). Until 2026-12-30 that were
only the first 3 million steps, and behind them the beginnings of new code, so a VM could be missed because of what ran before it. Measured
then, for a script of ordinary work with 10.1 million steps:

| | Processor | Most memory of the process |
|---|---|---|
| first 3 million steps only | 6.4 s | 368 MB |
| 30 million steps with formulas | 31.8 s | 509 MB |
| new code only | 9.9 s | 459 MB |

Each measured once, on a busy computer.

Measured since, a loop that only calculates, each once, beside other work, with at most 400 MB: 65.8 MB of steps (3 million rounds) took 9 s
for the functions that decode texts and 12 s for the dispatcher, with at most 161 MB in use; 9.9 MB took 1.1 s and 1.6 s. A script that
keeps many values needs more, and that is not measured.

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

## The reader in Rust

`core/` against the generated code of `src/step-check.js`, each run in a process of its own, three runs each, other work beside them. Time
is that of reading alone, memory is the most that the process had; JavaScript has the recording in it, Rust the steps and the bytecodes.

| | Steps | JavaScript | Rust |
|---|---|---|---|
| confuser-vm-light/weigh | 0.21 million | 80 to 81 ms, 80 to 81 MB | 3.7 ms, 4.5 MB |
| a program of javascript-obfuscator | 1.51 million | 118 to 125 ms, 80 to 84 MB | 30 to 35 ms, 12 to 13 MB |
| virtualizer+confuser/fnv | 9.72 million | 498 to 627 ms, 147 to 148 MB | 175 to 210 ms, 43 MB |

The small one is mostly V8 getting its generated code ready. On the long trace Rust is about 2.7 times as fast, by the middle one of the three. Not in these numbers: writing the
bytecodes and the steps into files for it, which a build for Node or WASM does not need.

### Would the walk that follows values be faster in Rust?

A prototype on top of the reader builds the formulas of `Shadow` as numbers in one list: registers, memory, calls with their arguments, new
stretches at each loop head. It is not in the repository. At every jump the formula of its condition was compared with that of `Shadow`: of
665,516 conditions on five traces 665,485 are the same (99.89 % on krak, at least 99.99 % on the others). Three runs each, other work beside:

| | Steps | `Shadow` alone, JavaScript | Prototype | |
|---|---|---|---|---|
| krak | 0.43 million | 390 to 414 ms | 44 to 54 ms | 9 times |
| virtualizer+confuser/gcd | 1.93 million | 797 to 910 ms | 99 to 101 ms | 8 times |
| confuser-vm-light/weigh | 0.21 million | 167 to 182 ms | 11 to 17 ms | 16 times |
| a VM over a long text | 3.58 million | 662 to 717 ms | 119 to 149 ms | 5.5 times |

It leaves out typed arrays, names in eval code, private fields and most of what generators need, so the finished one will be slower. The 31
conditions that differ come from what it left out: 20 are the same since it follows `pop()`, `== null` and writes to global variables, and
it is as fast as before. The other 11 read a name in eval code.

**The walk itself** is now in the repository (`core/src/walk`, `core/TAKEN.md` says what it was taken from). It leaves out none of that, and
what it does not know yet it refuses by name. Three runs each in turn, other work beside, the largest memory a process had:

| | Steps | `Shadow`, JavaScript | Rust | |
|---|---|---|---|---|
| krak/fnv | 0.43 million | 555 to 699 ms, 180 to 185 MB | 76 to 85 ms, 44 MB | 8 times |
| confuser-vm-strong/gcd | 2.17 million | 2,082 to 2,656 ms, 246 to 265 MB | 440 to 660 ms, 74 MB | 4.6 times |
| virtualizer+confuser/fnv | 19.4 million | 11.8 to 13.1 s, 371 to 394 MB | 3.5 to 3.9 s, 187 MB | 3.4 times |

`node bench/core-walk.js FILE` compares both on a recorded trace, call by call, and measures them like this. It says nothing of what the
trace holds.

**What the lift costs.** Each sample of a profile belongs to the question of the lift that it was taken in, one run each, other work beside:

| | Long text | krak | confuser-vm-light/weigh | blind_cipher |
|---|---|---|---|---|
| `Shadow` itself, in there | 47 % | 43 % | 33 % | 29 % |
| Where an instruction ends and the next one begins | 21 % | 9 % | 32 % | 31 % |
| `put` | 11 % | 11 % | 5 % | 8 % |
| `load`, where it does not end an instruction | 3 % | 7 % | 7 % | |
| `write`, `at`, `touch` | 3 % | 7 % | 4 % | 4 % |
| Calls from `Shadow` for each step | 2.1 | 2.8 | 2.1 | 2.2 |

On the long text `Shadow` takes twice as long for a step in there as alone, on krak about 1.2 times. With `Shadow` alone in Rust the lift would be at most 1.4 to 1.9 times as
fast, without what it costs to pass the answers over. This is worked out. The 1.2 times that stood here before for the long text was too low,
because it took the time of `Shadow` alone.

**Once for each different instruction.** For each instruction all formulas that the lift was told, in their order, were made one number, and
what the lift wrote down was compared between those with the same number, without the values. 109 recordings, those of 22 MB left out:

| | |
|---|---|
| Instructions | 38,001 |
| The same formulas as one before | 34,359 |
| Of these with another answer than most | 760 (2.2 %) |
| only another opcode for the same work | 605 |
| only which results are kept beside the formulas, in 6 cases with the opcode | 108 |
| a condition with a value in it, all in one recording | 40 |
| a handler that was put into the list, in 3 cases with the opcode | 7 |

What an instruction writes, what it calls and where it goes next was never different. The values that it read were not compared. The opcode is known for each instruction anyway, and the
other 155 need a value beside the formulas. In one recording (eval_crc32) none of 1,285 instructions is like another one; why was not looked at.
One recording (confuser-vm-strong/gcd) needs more memory for this than there was.

### The same walk as WASM, and what handing it over costs

The prototype with a small crate around it for wasm32-unknown-unknown (235 KB, not in the repository), in Node, five runs each, other
work beside it. "With records" gives JavaScript for each instruction of the VM a record of 64 bytes (which of the different ones, step,
place, depth, four values) and each different formula once. In milliseconds:

| | Steps | Instructions, different ones | `Shadow` alone | Native | WASM | Native with records | WASM with records |
|---|---|---|---|---|---|---|---|
| krak-plain/fnv | 0.43 million | 211, 48 | 390 to 414 | 44 to 54 | 55 to 111 | 60 to 75 | 88 to 116 |
| a VM over a long text | 3.58 million | 59,985, 29 | 662 to 717 | 157 to 189 | 202 to 306 | 155 to 209 | 225 to 258 |
| confuser-vm-light/weigh | 0.21 million | 552, 26 | 167 to 182 | 12 to 16 | 18 to 22 | 14 to 16 | 21 to 30 |
| virtualizer+confuser/gcd | 1.93 million | 38, 32 | 797 to 910 | 118 to 150 | 157 to 195 | 180 to 195 | 241 to 265 |

So WASM takes 1.2 to 1.8 times as long as native. `Shadow` was measured an hour earlier. What makes records dear is not the handing
over but the formulas of the few instructions that hold a whole start of a program: 371,194 numbers for krak, 1.3 million for gcd.

The handing over alone, with a block of records again and again, in millions of records a second (three runs, all four programs):

| | Only read | Made into objects with JavaScript values |
|---|---|---|
| JavaScript reads the memory of the module, 4,096 records at once | 85 to 143 | 24 to 39 |
| The module calls JavaScript for each record, ten numbers | 24 to 38 | 18 to 28 |
| JavaScript calls the module for each field, eight a record | 10 to 28 | |

One small call takes 16 to 18 ns. The 59,985 records of the long text are 2 to 3 ms of work either way, and the 2.1 to 2.8 calls of today
for each step would be 0.12 to 0.18 s of its walk. Shared memory is the better way: a call for each record would do as well, a call for each
step would not. Texts that were put together go over as two numbers, and JavaScript joins them again.

For the whole lift this is worked out, not measured: with the shares of the profile, everything that is asked at each step asked once for
each different instruction, and the rest as it is, the long text would take a third to a quarter of the 10 s of today and krak a bit less
than half of the 1.7 s. A complete `Shadow` does more than the prototype and will be slower than it.

### What runs in Rust, and since when

C1 asks the core first since 2026-12-31. Three runs each on that day, other work beside them, the lowest and the highest time; `core/TAKEN.md`
says what is not taken yet. The search for the dispatcher does not include that for the decoders, which it needs.

| | Steps | Decoders, JavaScript | Rust | Dispatcher, JavaScript | Rust |
|---|---|---|---|---|---|
| 1,814 traces of our tests | | 19.8 to 21.0 s | 3.4 to 3.7 s | 14.2 to 15.1 s | 3.0 to 3.1 s |
| 1,101 of single parts of the language | | 2.6 to 3.1 s | 1.4 to 1.7 s | 0.39 to 0.48 s | 0.80 to 0.94 s |
| 600 random programs | | 3.2 to 3.4 s | 1.4 to 1.6 s | 0.52 to 0.55 s | 0.90 to 1.04 s |
| krak-plain/fnv | 0.43 million | 1.07 to 1.33 s | 0.17 to 0.28 s | 0.54 to 0.73 s | 0.11 to 0.14 s |
| virtualizer+confuser/gcd | 1.93 million | 0.88 to 1.02 s | 0.24 to 0.40 s | 0.03 to 0.07 s | 0.05 to 0.09 s |
| confuser-vm-strong/gcd | 2.17 million | 3.9 to 5.6 s | 1.2 s | 2.2 to 3.1 s | 0.78 to 0.88 s |

Reading the answer and writing the question are in these times. On traces of a few hundred steps they are most of it, so there the dispatcher
alone takes longer than in JavaScript, 1.6 ms instead of 0.9. Both searches together are 1.4 to 5 times as fast.

**WASM and not a program.** The same questions to both, with the same answers, byte for byte. In milliseconds, three runs each:

| | Decoders, program | WASM | Dispatcher, program | WASM |
|---|---|---|---|---|
| 1,200 questions about 600 small traces, together | 27,449 to 30,612 | 700 to 773 | | |
| krak-plain/fnv | 156 to 170 | 160 to 221 | 99 to 104 | 86 to 126 |
| confuser-vm-strong/gcd | 604 to 673 | 683 to 751 | 416 to 482 | 437 to 588 |
| virtualizer+confuser/fnv, 40 MB of steps | 356 to 387 | 368 to 685 | 113 to 135 | 76 to 100 |
| a VM inside of a VM, 40 MB of steps | 5,367 to 5,958 | 5,293 to 6,061 | 1,032 to 1,148 | 1,066 to 1,172 |

So a process for each question costs 22 to 25 ms, and WASM costs hardly anything behind that. Until that day it was planned as a program.

**Memory.** The most that the program had, three runs, and the whole Node process with WASM in it and the recording read, right after each question.
The first dispatcher of a process leaves more behind than later ones; why was not looked at. In MB:

| | Decoders, program | Dispatcher, program | Node with WASM, after the decoders | After the dispatcher |
|---|---|---|---|---|
| krak-plain/fnv | 47 | 50 | 235 to 245 | 235 to 245 |
| confuser-vm-strong/gcd | 66 | 87 | 182 to 188 | 181 to 186 |
| virtualizer+confuser/fnv, 40 MB of steps | 97 | 90 to 93 | 293 to 296 | 255 to 303 |
| a VM inside of a VM, 40 MB of steps, first question | 312 to 313 | 212 to 213 | 152 to 153 | 365 to 373 |
| the same ten times, from the second time on | | | 192 to 230 | 186 to 222 |

The highest while it worked was 524 MB in ten times, and 487 to 498 MB with six different traces one behind the other. So nothing stays behind.
A memory of WASM never gets smaller: where it holds more than 64 MB after a question, C1 throws it away and makes a new one.

- JavaScript stays the reference until the core refuses nothing: 0 different, and both can be asked by anybody.

### Where the time goes, and what asking once for each different instruction could save

`findDispatch()` and `lift()` together, from a CPU profile, two runs each, other work beside them. They walk the trace four times: for
functions that decode texts, for the dispatcher, and twice for the lift.

| | Whole | `Shadow` itself | `close()`, the formulas of an instruction | What else is asked | Which formulas stay |
|---|---|---|---|---|---|
| a VM over a long text | 8.7 to 9.4 s | 49 % | 15 to 16 % | 27 % | 4 % |
| krak-plain/fnv | 3.2 to 3.3 s | 52 to 54 % | 7 to 8 % | 25 % | 0 % |
| blind/cipher | 4.2 to 4.4 s | 40 % | 16 to 17 % | 24 to 25 % | 2 % |
| virtualizer+confuser/gcd | 0.9 s | 46 to 47 % | 1 % | 24 to 26 % | 0 % |
| confuser-vm-light/weigh | 1.2 s | 38 to 39 % | 13 to 14 % | 34 to 37 % | 1 % |

The rest is collecting garbage and what is done before and behind the walks.

Only the last walk writes instructions down. If all that is asked there cost nothing, also the marks that would say which instructions are
the same, the long text would be 1.4 times as fast as a whole, and with `close()` alone 1.2 times. So it is not built. The other three
walks ask about values that come from an input and about functions, and an instruction that repeats does not answer that.

The search for functions that decode texts began again for the lift when a trace is longer than the 3 million steps in which a
dispatcher is looked for. Now it reads on. Old and new in turn, three runs each, in seconds for the whole:

| | Steps | Anew | Read on |
|---|---|---|---|
| a VM over a long text | 3.58 million | 9.4, 9.7, 11.2 | 8.8, 8.9, 8.5 |
| the same with a list | 3.58 million | 10.1, 12.0, 10.6 | 8.3, 8.8, 8.7 |

It saves the first 3 million steps of one walk, whatever the length, so a trace of 100 million steps gains little.

## What a lift by ways would save

`src/lift-by-ways.js` against the lift of today, both with the search for decoders, in seconds of computing, three runs each in a process
of its own, other work beside them. Of 59,985 instructions 258 were read:

| | Steps | Whole walk | By ways |
|---|---|---|---|
| a VM over a long text | 3.58 million | 12.2 to 14.4 s, 343 to 366 MB | 3.7 to 4.4 s, 226 to 229 MB |

The index takes 0.7 to 0.8 s of that. It gives the formulas only and no program, and nothing in C1 uses it yet. A VM inside of a VM saves
nothing, because its first instruction holds all others.

A program that lets an input reach its position, its own code or the choice of an instruction has to be read as a whole.
`src/possible-flows.js` knows from a few instructions that it cannot, and is not certain for 29 small programs. For those
`src/input-walk.js` asks every step, with plain values. What it says about them, and about the larger ones:

| | Taken | Why not |
|---|---|---|
| eval 3, functions/stack 2, hard 2 | all 7 | |
| js-confuser-vm light 3, middle 3, strong 1 | 5 | middle/weigh, strong/gcd: one read of a counter is not certain |
| krakvm 3 | all 3 | |
| js-vm-guard 6, chosen/constant 1 | none | the position itself is a number that nothing proves; no input is in it |
| functions captured, closures, direct, two each | none | an input is the position |
| blind 3, a decoy, virtualizer+confuser/gcd, two of javascript-obfuscator | none | functions decode the program, which is refused before |

The formulas of all that are taken are those of the whole walk. The question costs one more pass: 0.9 to 1.5 s for the krak VMs with
0.41 to 0.55 million steps, 4.2 s for 2.2 million steps of confuser-vm-strong, up to 373 MB with the lift in the same process. Each was
measured once, beside other work. The krak VMs gain nothing: 4.7 to 6.2 s by ways and 3.0 to 4.7 s as a whole, because they run only 96 to
713 instructions, and 86 to 156 of them have to be read.
