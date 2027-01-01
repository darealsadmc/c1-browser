# Tracing and decompiling a page's VM

Design for V8 15.9.128 (Chromium 159). Facts about V8 were read in its source. Anything not tried yet says so.

    replay -> 1 V8 trace -> 2 find the dispatcher -> 3 guest steps -> 4 opcode table -> 5 oracle -> 6 lifted program
                                  ^ your tag wins                      ^ your names and corrections win

The live page is not traced. It runs the untouched interpreter, and tracing happens in an offline replay.

## 1. The V8 trace

**Hook.** Every V8 bytecode ends by loading the next handler's address from a table and jumping to it. Each isolate has its own
table (`Interpreter::dispatch_table_`), and V8's entry code reads the same one. In a replay isolate, C1 overwrites chosen
entries with a trace stub. The stub writes one record and jumps to the original handler, kept in a second table. Live pages
keep the original table, so they run no added instruction.

**Everything must stay in the interpreter.** Compiled code never reads the table. Replay runs with Sparkplug, Maglev and
Turbofan off.

**Two levels**, so that long recordings stay usable:

| Level | Entries replaced | Used for |
|---|---|---|
| A | property loads and stores, calls | whole run: steps 2 to 4 |
| B | every bytecode | exact data flow, lifting, taint |

**Record:** isolate, frame, function, bytecode offset, then the inputs of that bytecode. Objects are written as stable ids,
because the garbage collector moves them. A result is the accumulator at the frame's next record, so level A also needs a hook
right after each load. The current hook replaces every entry
and picks out level A itself, which gives the result without a second hook.

**Traps found in the source**

- **Folded stores.** After many bytecodes V8 runs a following short `Star` inline (`StarDispatchLookahead`), without using the
  table. The stub must decode the bytes between two records and add the missing stores.
- **Typed arrays convert on store.** The hook sees the value before conversion, so the record needs the array's element type.
- **Builtins do their own reads.** `Array.prototype.map` or `Reflect.get` touch data without a bytecode. Calls are recorded, and
  the common ones need rules.
- **The stub is written in assembly,** outside V8, so the hook needs no change to V8's own files and no rebuild of V8. macOS on ARM
  needs its own version.

**In the browser.** `engine/v8/` is compiled into V8 through Brave's override of `interpreter.cc`, so no file of V8 has to change for it.
`c1/trace.cc` in Blink starts it. Only the browser process can ask for a trace, with `--c1-trace`, and it passes the switch on only in a
replay. The table is replaced when the first chosen script arrives in a page or worker. Without the switch nothing is replaced and no
flag of V8 changes, so an ordinary replay costs nothing more. In a traced replay the browser process also turns off the compilers, the
flushing of bytecode and lazy source positions. That makes the page slower and changes how deep it can recurse. The clock is the recorded
one, so the slowness cannot be measured; the depth can.

    --c1-trace=level=calls;max=64;fetch=120.34;script=5120.2166136261.300.900

| Rule | Meaning |
|---|---|
| level | `calls`, `calls+natives`, `accesses` (level A), `steps` (level B), `program` or `wasm` |
| script | Length and FNV-1a of the script's text or the module's bytes, then optionally the range in which functions begin. May come more than once; none means everything. All of it is in the recorded text: the script is also found when the page gives it another text in this run, see [REPLAY.md](REPLAY.md), "Matching" |
| made | `1` adds what these scripts make, at any depth and whatever its text is |
| fetch | Start of a function and offset of a bytecode in it: this is where the VM reads its program, in the first script named. Your tag, it overrides the finder |
| max | Megabytes for each thread. A trace that reaches it ends early and says so (`Flags` 1 on its last block) |

`src/trace-run.js` writes the switch and runs the replay; `c1 trace` and the verb `trace` give the numbers.

**What a script makes is traced with it**: code from eval, new Function, a timer with a text, a blob, a worker or a frame written from a
text, at any depth. Since build 53 the engine finds them by who made them (`made=1`), so one whose text is new in each run is watched as
well. Its rules are the same as those of `src/made-scripts.js`: code that runs at once belongs to the script on top of the stack, code behind a
`blob:` address to who called `createObjectURL`, behind a `data:` address to who gave that to the browser, and code in a frame to who wrote its
`srcdoc`. V8 keeps the code of a text it has seen, so a text that a script nobody watches ran before in the same page stays unwatched.
Older builds find only the texts that the recording has. The switch names these for them, at most 700, because a command line has an end, and
the answer says how many were left out, which did not come again with the same text, and how many new ones nobody watched. `--all`, or
`12:3:all` in place of `12:3`, watches every script of the page. A session of the debugging interface does not say who made what, and one
that was imported before this knows it only for code with a stack, so not for timers, blobs, workers and frames. A blob belongs to the script
that called `createObjectURL`, a script in a frame to the one that wrote the HTML with exactly this text; when two scripts wrote the same
HTML, no maker is named.

**When the replay is over**: nothing was asked, loaded or written for a while, and every thread of the page has time to answer a command
that runs no script. The while is 1 to 4 s: three times the longest pause between two events of the recording, plus 0.5 s
(`soonestEnd` in `src/trace-run.js`). After 4 s it is over whatever the threads say, and after 120 s in any case. Every answer that is read
out of such a trace says when one of these two cut it off (`runNotes`), and when the trace reached the length it may have, with the reason
for that length (`src/trace-room.js`).

**Records of a trace**

| Kind | Holds |
|---|---|
| Traced | A chosen script arrived: its number, the range, the level, and `Result` 0 if V8 would not start |
| Calls | Every call and return of chosen functions with their values, packed as `engine/v8/calls.h` says; `src/call-trace.js` reads it |
| FunctionCode, Steps | Level B, see below |
| Program | A copy of the VM's program: when the fetch reads it first, and each time it reads an element that is not what the last copy said, which is fresh code. `Count` numbers the copies, `Offset` is the changed element |
| ContextNames | Names of the variables that closures share, by slot, for one context |
| WasmSteps | Calls, returns and memory accesses of chosen functions of a module, packed as `engine/v8/wasm_trace.h` says |

`Before` in a block is the number of the record that came right before it on that thread, so the calls inside a script and the calls of
browser APIs have one order. Each function also says to which page or worker it belongs, so one trace covers frames and workers.

**Counting without reading.** `node tools/count-steps.js RECORDING` gives the steps by script and function of a trace of any length, in
seconds and with little memory. A step can only be read when the bytecodes of its function are known, so one lost `FunctionCode` makes
everything after it unreadable for the lifting. This counter begins again at the next place where a known function starts and the next 300
entries fit exactly, and says how many bytes it passed over (`src/step-count.js`). It knows no values behind a hole.

**Limits of the trace in the browser**

- Windows on x64 only: the stub is assembly.
- `steps` and `accesses` give objects numbers and keep them alive for that. `WeakRef` and `FinalizationRegistry` then behave differently.
- A built-in function that is bound or behind a Proxy has the name of the function that runs, with the receiver and arguments that it gets.
  Not when the Proxy has a trap for calls: then the code of the trap decides. A trap that is a built-in function itself, such as
  `{ apply: Reflect.apply }`, is not written.
- What a built-in function does inside, such as `Array.prototype.sort`, is one call. Calls it makes back into chosen functions are there
  and marked as not direct.
- A program kept in a typed array whose length can change is not copied. There is no copy at the end of the run, only at the first read and
  at fresh code, so what was written and never read is missing.
- WASM: calls and memory accesses, not every instruction, and not the arguments of a call.

**Correctness check:** V8 has its own slow tracer (`V8_TRACE_UNOPTIMIZED`). In a d8 test build both run on the same script, and
the two traces must agree.

## Is it a VM at all?

`core/src/verdict/mod.rs` answers this from traces, never from how the source looks. To be called a VM, all of these must hold:

1. A number read from an array picks what runs next, and different numbers run different code.
2. With another input, the list of numbers stays the same. In a parser or decoder it changes, because the list is the input.
3. The position follows a steady path and splits at a few places. Lookups in a table jump anywhere.
4. One opcode uses values another one stored: registers or a stack.

Otherwise the verdict is `possible`, `parser`, `states`, `list`, `apart` or nothing, always with reasons. `apart` are pieces that have
nothing to do with one another, such as templates (`core/src/verdict/ties.rs`). One run alone never gives more than `possible`. Nor does a place
where only a value that is handed on ties the pieces together, without operands and jumps: a reducer looks just like that. You can always overrule it with a manual tag.

Measured on 2026-12-28: 11 VMs (8 `vm`, 3 `possible`), one of them a Game Boy emulator written by others, and 34 ordinary programs
(0 `vm`, 2 `possible`). The rules were adjusted after mistakes on some of these, so this is not a blind score. Known gaps: programs kept in strings,
opcode fetches that go through several array sites, VMs in WASM, dispatch without an array or a switch, and very short VM programs.

## 2. Finding the dispatcher

- **Function table:** a position in the code that keeps loading functions by a number that was just read from an array. The array
  is the VM's bytecode, the index is its program counter and the number is the opcode.
- **Switch or compare chain:** a number just read from an array decides where the code goes next. V8 uses a jump table for dense
  opcodes and compares one by one for scattered ones; both are covered.
- **Manual tag:** you give the dispatch and fetch positions. This always overrides the finder.

If nothing qualifies, the tool says so and asks for a tag.

**By what it does.** A VM that puts its opcodes together from single bits, or that gets its handlers out of a getter, reads no number from an
array that picks code. `core/src/walk/call_sites.rs` then goes over the whole trace with `core/src/steps.rs`, without formulas, and looks for a call
that runs a program: many functions, and one number (a register of V8, a variable, a field) that tells which function comes next.

- The same number leads to the same function, also when the program comes back to it. 2% may contradict.
- There are more numbers than functions, since a program uses an instruction at more than one address. A list of listeners has one each.
- The number jumps, or goes on in steps of different length. Going up one by one from the beginning is what every loop over a list does.

Then `core/src/walk/site_program.rs` follows up to 40 of its calls back: the check gives the state at the round of the loop, and `Shadow` walks with
formulas from there to the call, through all loops. Where these formulas read one list at the number divided by 1, 2, 4 … 32, that list is
named as the program.

Such a place `looks like a dispatcher`. That is no proof, and the answer says `proven: false` beside the counts. When no other place stands,
the VM is lifted from there: each call begins an instruction, the function is its opcode
and the number its address. A handler that runs without a new number, because the instruction before put it in place, belongs to that one.
Only a program that gives the recorded result is taken; everything else stays a hint. In a recorded page with
26.2 million steps one place of all passes: 5,564 calls of 53 functions, 3,315 numbers, 2,249 calls that came back to one of them and 13 of
these that called something else (0.2%). In 38 of 40 calls the choice was read from one list at the number divided by 8, so the opcodes are
read bit by bit. All of it takes 17 s. These counts take every call for an instruction that was fetched. Read by hand, 523 of them are not:
there the loop runs handlers from a stored list, and the register holds something else. Of the 5,041 others 2,234 came back to one of 2,807
numbers and none contradicts. The tool does not tell the two kinds apart. It stays quiet on all decoys and look-alikes of `bench/`. Missed: handlers in a
`switch`, fewer than 30 calls or 5 functions, and a program whose instructions all have one length and that only goes back to its beginning.

What "gives the recorded result" means (`core/src/trial/on_recorded.rs`): the same kind, all recorded entries and names, and the length. Everything
that the recording does not hold makes the verdict `stopped`, which says neither right nor wrong: what a function in the result does, objects
of the browser, a name more than recorded, how many bytes there are when the script did not read it, and a list or an object that a function
such as `splice`, `sort` or `Object.assign` changed. An object that a function was only asked about, as by `join` or `JSON.stringify`, counts as
unchanged; the names of these functions are a list in that file.

## 3. Guest steps

One dispatch to the next is one step: program counter, opcode, operand bytes, reads, writes and calls. A write into the bytecode
array marks those bytes as fresh, and the first step that runs one triggers the dump of unlocked code. A call that appears in
every step belongs to the dispatcher and is removed. A handler that contains a second dispatcher is a nested VM: repeat from 2.

## 4. Opcode table

For each opcode, every simple explanation is tried against every step seen: copy, constant, arithmetic, comparison, jump,
self-rewrite, native call. Those that fail once are dropped. **All survivors are kept and shown**, so doubt is visible.
Handlers that do more than one thing need the formulas of level B.

## 5. Oracle

The first tracer had an experiment (`src/oracle.js`, last at commit 2f5ef49a) that no part of C1 used in the end. The idea stays for the
exact formulas of level B. It ran the script again from the start with the same inputs. At one guest step the hook replaces what the handler
reads: a register, or a constant in the bytecode. The real handler runs on it, and the explanations that predicted something else
are dropped. Changes are picked so that the remaining explanations disagree. The script is stopped soon after, because it is no
longer the recorded run.

- Explanations that no tried input can separate are kept together and marked `same`.
- "Calls push" passes easily, since it claims so little. A pass is only as strong as the claim.
- Replacements are integers up to 2^30, so behaviour that depends on the top two bits of a word is only seen in recorded steps.
- Rerunning from the start is fine for a small VM. Large ones need checkpoints.

`core/src/view/verdicts.rs` tests the exact formulas of level B on other recordings of the same VM, such as one with other input. V8 numbers functions
and objects anew in every run, so `src/same-code.js` first finds which function is which, and variables get the same names. Then every step
is predicted. For each opcode it says `passed N cases`, `refuted in N steps`, `untested`, or how many steps went a way nobody saw before.
A step counts as a case only when what it read was not in the first recording, since the formulas were made from that one: an instruction that
only depends on the program stays `untested`, however often it held. What is missing is the first kind of experiment for these formulas: the
hook ignores `--change` while it records every bytecode.

## Level B: every bytecode, and where each value came from

`engine/v8/steps.h` records each bytecode that runs as its offset, about 3 bytes a step. A value is written only when it cannot be
calculated from what was already there: results of loads, calls and allocations. The bytecode of each function is written once.

`src/shadow.js` runs that recording again on paper. It knows every value and the calculation it came from, down to the places that were
read. With `--steps=all` V8 writes every value, and the test compares them: no difference on nine test VMs.

`core/src/steps.rs` goes through the same recording without formulas, about ten times faster, and lists the ways it went. `Shadow.begin()`
then starts at any round of a loop with the values that the check gives for it.

**What "0 odd" means.** Without `--steps=all` V8 leaves out what follows from other values. Of the 23,630,048 steps of a BotGuard trace only
80,828 values were written although they could be worked out. These are compared directly, and so is where 1,435,307 jumps went, which
follows from the values. Nothing else is checked by the trace itself: a wrong value that no jump and no written value depends on would not
be noticed. Apart from that, the check and `Shadow` were run side by side over the first 5 million steps of that trace and all 2,172,129 of
js-confuser-vm "strong": the place and the accumulator at every step, and all registers at each loop head, are the same. Both read the same
trace with the same table of what a bytecode does, so an error in that table would be in both.

**A trace with a hole** (the code of a function is missing, or a part was cut out): with `goesOn` the check begins again behind it. `holes`
lists what was passed over, `firstBehind` is the first stretch after the first hole, and `isWhole` is false. "Nobody else wrote this" must not
be concluded then.

This replaces guessing from a fixed list of explanations (section 4) by reading off the exact one:

1. **Cut at the dispatcher.** The run is cut each time a number read from memory picks the next code. Between two cuts lies one guest
   instruction plus the fetch of the next one, so the address of the next instruction comes out as a formula too.
2. **Formulas.** Everything a stretch wrote, called or decided on is a formula over what was there at the cut: operands (relative to the
   program counter), registers, stack, variables. Loops inside a handler get a cut at each round.
3. **Same opcode, same formula.** Formulas of one opcode are compared over all its steps. Where they differ, for example because two
   operands named the same register, the one that predicts every step is kept. If none does, the opcode is shown as not explained.
4. **State or scratch.** A variable of the interpreter that no later stretch reads is scratch and disappears.
5. **Operands that meet.** In a merged opcode such as `r[a] = k; r[c] = r[b] + 1` it matters whether b names a. Where no formula holds for
   every step, the opcode gets one way for each case. Where only one case was seen, the way keeps it as `assumes`, and the machine
   stops with that reason when the other one comes up.

The oracle stays for what watching cannot settle: a formula is proven for the paths that ran, not for those that never did.

`core/src/walk/lift/mod.rs` cuts and makes the formulas, `core/src/explain/mod.rs` tests them and has a machine that runs them, `src/formula.js` calculates and prints
them. `test/lift.test.js` checks on 16 programs that every opcode is explained, and that the machine gives what the real V8 gives, on the
recorded input and on inputs the VM never got. Where a way was never taken, the machine stops and says so.

**Known limits.** Objects that a VM keeps in its registers are followed only as far as they are plain memory. A call into the browser is
named with its arguments, but its answer is only known for the recorded run. One dispatcher for each recording, and no nested VMs yet.
All test VMs are our own and small.

**A VM that somebody else wrote.** `bench/others/` has functions virtualized by js-virtualizer, a public tool. Its design is not ours: one
object holds registers, program counter and handlers, the handlers are bound functions, and texts and numbers are read from the program
byte by byte in loops. Every opcode of three programs is explained on every step, and the formulas agree with the names the tool gives
its opcodes. Decompiled, they are the original functions again and right for inputs that were not recorded (`test/others-vm.test.js`):

    function vm(r195, r210 = "hello") {        // r195 is Math, which the VM was given
      let r20, r117;
      r20 = 0x811c9dc5 | 0;
      r117 = 0;
      while (r117 < r210.length) {
        r20 = r195.imul(r20 ^ r210.charCodeAt(r117), 0x1000193);
        r117 += 1;
      }
      return r20;
    }

What that took, none of it made for this tool: loops of a handler that only the program decides are carried out (`core/src/loops/mod.rs`), objects
that are found the same way in the whole run get one name, arguments put into an array for `apply()` become a call, what the program
began with becomes a parameter, and what is read from its memory afterwards becomes the result. Checks of the interpreter on tables that
never change are left out if they never failed. The program is then called `assumed`, because another input could still fail one.
With a second recording, an entry of a list that no instruction writes to becomes a constant if it was the same both times. In the code it
is marked, `3 /* assumed */`. The mark goes when the number is calculated with, so the first lines name up to ten of these places with their
values, and say how many checks are left out. A field such as `s.length` or a value that was given always stays under the name of its source.

A parameter has the recorded value as its default, so the program can be run as it stands. The line behind the heading,
`[v, v2] = Object.assign([v, v2], arguments)`, is there because JavaScript uses a default for `undefined` too, and that is an input like
any other (`core/src/decompile/heading.rs`).

**How sure a program is** stands before it, in `summary`, `listing` and `code`, and in the interface:

| State | Meaning |
|---|---|
| `checked` | It gives the recorded result, and the same as the script for at least 8 other inputs that stayed on the recorded ways, with every input changed in one of them and at least two different answers |
| `fits` | It gives the recorded result. Too few other inputs say anything, `why` says how many or what kept them from being tried |
| `differs` | It gives the recorded result, and for another input something else than the script. `differs` names the smallest such input |
| `fixed` | The same, but nothing from outside went into it, so it gives the same each time |
| `assumed` | The same, but it rests on what was the same each time and nothing proves. `assumed` names it |
| `open` | Its result could not be compared, `why` says what for |
| `wrong`, `none` | Something speaks against it, or against every place that picks code |

**Trial with new inputs** (`core/src/trial/new_inputs.rs`). The script and its decompiled program run in the V8 test program with the same changed inputs, and
what the function of the interpreter gives is compared, and so is what it leaves in variables of the page.

- **Where the input goes in.** A program takes registers and lists as they stood when the VM began. So the arguments of one function that was
  running then are changed, the outermost one that will do. `core/src/trial/entry.rs` follows in the trace which part of the program came from
  which argument. What is only equal to an argument is not taken for it.
- **Which inputs.** Around 8, 16 and 32 bits, with a sign, with a fraction, texts instead of numbers, equal and different pairs, empty, shorter
  and longer lists. At most 240, always the same ones, see `core/src/trial/inputs.rs`.
- **What says nothing.** An input that leads the program to a way or an entry that nobody recorded is counted and not judged. So is one that the
  script refuses before its VM begins. A program that is right for few inputs and stops for the others stays `fits`.
- **An input that the program does not use** is changed for the script alone. If the result changes, that is a difference too.
- **Variables of the page** (`core/src/trial/page.rs`) are inputs like arguments, whether the script reads them as `input` or as `window.input`. After
  each run every variable that is something else than before is compared, in objects and lists entry by entry. What the script changes with the
  recorded input and no instruction does is the state of the interpreter, such as its stack, and is left out. A variable that only the script
  changes with another input could be either, so that input says nothing. `let` and `const` outside of all functions are no variables of the page.
  What the script itself sets there before the call, by a constant or a literal, and only the interpreter uses (`var KEY = 90`, a table of
  handlers) is no input: with another one it would be another VM. The answer names it under what was not changed.
- **No trial** is made if a value of the program is worked out from an argument before the VM begins, if the interpreter leaves its result
  elsewhere in memory or was made by `eval`, or if the script does not run without its page. `why` says which.
- **Memory.** A script that makes a text or list as large as a value says only gets numbers up to 65,535 (`core/src/trial/inputs.rs`).
  The V8 test program has a limit for its memory as well, see "What works today"; `why` says when a trial ended there.

An agreement is no proof: a fault in a small range that no input meets stays unseen.

## 6. Lifted program

`core/src/decompile/program.rs` fills the operands of each instruction into its formulas, which gives a listing, and turns the listing into code:

- **Stacks become variables** when their height is the same each time an instruction runs. Registers that are only named by operands
  become variables too; an array that is used with a calculated index stays an array.
- **Fewer statements.** A value that is used once is written where it is used, unless something it was made of changes in between.
  Values nobody reads disappear, and with them the flags and helpers of the interpreter.
- **Loops and ifs.** `src/structure.js` nests the graph without jumps (N. Ramsey, "Beyond Relooper", 2022). A graph that cannot be nested
  becomes a loop around a switch.
- **Code that was changed** between two visits of an address counts as two instructions.
- **Not explained** is said as well: such an instruction stands in the code as `unexplained(opcode, address)`. What it read and changed is not
  known, so every register is written down before it and read again after it.
- **Never ran** is said where it is true: a way that no step took ends in `stopped("never went another way at 4")`.

The output is JavaScript. `test/decompile.test.js` runs it and compares with the real V8, for the recorded input and for others. The hash of the
test VM comes out like this, from shuffled bytecode with a hidden fetch:

    r0 = 0x811c9dc5;
    ...
    do {
      r0 = Math.imul((r0 ^ mem[r2]) >>> 0, r1) >>> 0;
      r0 = (r0 << 5 | r0 >>> 27) >>> 0;
      r2 = r2 + r5 >>> 0;
    } while (r2 < r3);

A protection adds more, and `bench/hard-vm.js` has it: a key that changes with every byte read, functions, caught errors, handlers with two
meanings, objects and texts in registers. For those:

- **Operands** (`core/src/explain/operands.rs`). What is made only of program bytes, addresses and a key that itself is made of nothing else is one
  operand with one value at each address. The key disappears, and ways that differ only in how they decode become one.
- **Positions that count whole instructions** (`core/src/walk/counted.rs`). In `code[p * 4 + 1]` or `text.slice(p * 8 + 2, p * 8 + 4)` one step
  of `p` is several places of the program. Formulas keep the address, and the position is the address divided by that. Only for addresses
  that go up: a program that is read backwards comes out right, but with this arithmetic in its code.
- **An interpreter that runs itself** (`core/src/walk/values_before.rs`). Before its loop a function can call the same interpreter once more. The one
  that runs is the outermost function that stands in the loop, and each run gets the variables that were set for it.
- **Texts built letter by letter** (`core/src/flow/letters.rs`): `t = []; t.push("a"); …; x = t.join("")` and `s += "a"` are one text in the code,
  if every part is a constant, no branch lies in between and nothing else sees the list or the text half done. A list that the program fills
  and never reads is written as a text only if `eval` or `new Function` got exactly this text in the recording. The code does not show that
  the interpreter evaluated it.
- **Operands that are read ahead** (`core/src/flow/carried.rs`) lie in variables when their instruction begins. A variable of the interpreter
  that holds the same number on every way into a block is that number there. A program that writes over its own instructions keeps the reads.
- **Functions.** An instruction that stores the address behind itself is a call if a later one goes back there. Calls and returns have to
  fit together over the whole recorded run, otherwise nothing is shown as a function.
- **Calls out of the VM.** A function that the VM looked up in its own memory is not part of the instruction: the call stays in the code.
- **Caught errors.** At an address where a call threw, the code has `try` and both ways. Where none ever threw, it is a plain call, so an error
  there leaves the code instead of reaching a handler of the VM.

A program that takes 252 steps of that VM comes out in 29 lines. `test/hard-vm.test.js` runs them for three shuffles of the opcodes,
also on inputs that were not recorded.

Still missing: parameters and results of the VM's functions (they share its registers), code that never
ran (its bytes are not in the recording), and names. Names and corrections will be stored by
behaviour, not by opcode number, so they survive a reshuffle.

### Loops that pause

A loop can run a few instructions a call and go on at the next call: `while (!done) some(50)`. All these calls are one run if each time the
position goes on where it stopped, and the function around the loop did nothing in between but to call it again (`withLoopAround` in
`core/src/walk/lift/mod.rs`). The loop around it is then one more loop of the interpreter. What counts the instructions of a call is left out of the program
if it decides about nothing but itself: with each of its answers the same instruction comes next and does the same (`core/src/explain/pauses.rs`). A count
that had one answer only stays, as it can be a limit.

Limits: a loop that goes on in a timer or after an `await`, and one whose caller writes something down between two calls. These are read as
runs of their own, as before.

### Functions of the program

A program calls its own functions in one of two ways.

- **It jumps and comes back.** An instruction stores the address behind itself and a later one goes there. Calls and returns are matched over
  the whole run. Such a function shares registers and memory with its caller, so it becomes a function without parameters and a comment says
  what it takes and gives: `const f9 = () => { // takes mem, r1, r2, r3; gives r0`.
- **It runs the interpreter again**, from inside a handler. Often the VM makes a function of JavaScript for it. The lifter puts the outer run
  aside (`pause` in `core/src/walk/lift/mod.rs`), and all runs that began at one address of a program are one function, `f35`. `core/src/instructions/guests.rs` reads off
  the runs where each value it begins with comes from: an argument, a constant, an object of a function around it, or a list that did not
  exist before the call. A rule has to hold in every run. If none does, the code says `stopped("not known where this comes from: r3")`.

Limits: a number that a function object keeps from where it was made is not found. A list that a function finds empty is taken for a new one if it
was never seen before the call. A function that never ran is not in the code.

A function of the script itself that the program hands to a built-in one, `[v].map((x) => x + 1)`, is declared at the
top of the code with its own text, `const fn198 = (x) => x + 1;`, if it uses nothing from outside
(`src/named-functions.js`). Any other one is declared as a function that calls `stopped()` and says why. Code that does
not parse is `open`, and the reading says so.

### What belongs to one call

An interpreter can keep the registers of all calls in one list, each call behind a base of its own, or have one stack, one list or one chain
of frames for all of them. `core/src/flow/frames/mod.rs` works out the functions of a program with addresses: a place is "where this call began + 3". What
always has such an address becomes a variable of its function, with parameters and results, and a state that only the interpreter reads (the
height of a stack, a counter for noise) is left out, because nothing of the program hangs on it.

A list is only followed as long as nobody else can reach it (`core/src/decompile/frame_start.rs`) and each place in it is known. One write to a place that an
input names, one list handed to a function of the page, and the list stays in the code. What the interpreter had set up before its first
instruction comes from `core/src/walk/before_run.rs`: only what its code says counts for every run. A table that the machine was made with is a part of
it, `new VM(texts, code).run(5)`. In `start(new VM(texts, code))` the call that runs the program gets the machine with all that is in it, so the
table stays an input: nothing tells it from `start(new VM([4, 8]))`, where the list is what the program works on. An address that came in with an object, such as the
size of the first frame, is taken for granted and named, so such a program is `assumed` and not `checked`. A number of the input is never written
down as a constant.

A function of the program can work on an object that the interpreter keeps for it: `makeFn()` gives a function that puts the arguments, an empty
stack and the address in there and then calls `run()`. Those writes belong to no instruction, so each run keeps what its call set up
(`setUp` in `core/src/walk/lift/mod.rs`). `isSetUp` in `core/src/instructions/guests.rs` goes through all steps and asks whether every call finds only what was set up for it or what
it wrote itself. Then the object is written as one of its own for each call. A counter that stays in it, or an inner call that spoils what
the outer one still needs, is a difference, and then the code says that nobody knows where the object comes from. What a call takes
over from the function around it is written with the way that leads there, `mem.defs[1]`, if exactly one way leads there each time.

### Registers that are closures

`function reg(v) { return { get: () => v, set: (w) => { v = w; } }; }` makes a scope for each register, and the program picks
the closure, `R[c[p++]].get()`. A formula with the name of one such scope holds for one register only. So a scope that one function of the
script finds in several copies is an object in memory like any other (`src/scope-copies.js`): it lies in the function, `R[x].get.<scope 0>`,
and its variables are its fields. The first walk sees which scopes these are, the second one reads them that way. A scope that is there
once keeps its name. A function that only reads and writes such variables belongs to the instruction, also when the lookup gave the function
itself, `R[c[p++]]()`; where functions of several kinds are called at one place, they belong to the program and stay calls.

A register that always is the same closure becomes a variable, `r3`. One that is replaced or moved while the program runs says in the code
where it looks: `q6.get["<scope 0>"][2]`. If the program hands a function to somebody else, its scope stays in memory, and that nobody
else changes the others is named as assumed. A register that an input picks is not explained.

Limits: getters and setters over a closure (#442), and a register that was found before the reading had to begin anew after a gap in the trace.

### Constants in the code of a handler

A handler can look its constant up in a list that its code spells out: `r[a] = [true, false, null][c[p++]]`. V8 copies such a list from
the constants of the function, and the trace does not hold them. `src/literal-contents.js` reads them in the text of the script, if the
recording has it: the literal that fits is the one whose other entries are exactly those that the bytecodes behind it write. If two of
them fit and hold different constants, or V8 could treat an entry in two ways, nothing is said.

What is left goes by what was read. `core/src/walk/code_literals.rs` collects in the first walk what was read from the copies of one place. Each copy begins the same, so an entry that was read once is a constant of the code; that is a rule of the language
and no guess. It holds only for a list that is never handed on, kept or compared. An entry that nobody read stops the program:
`stopped("never read this entry of a list in the code")`.

### What was the same each time

A recording shows what happened, not what must happen. "It was the same in all recorded visits" is no reason to build a
value into the program, and neither is "it was so most of the time": one visit that differs is enough. What the lift does
with each thing that never changed:

| What was the same | What the lift does | State |
| --- | --- | --- |
| The key of an address, the number of a handler | Taken only if it never differs at that address and nothing the input chose is in it | `fits` |
| The answer to a question | The question goes only if its formula always says the same, for every value. Otherwise it stays, and the other way stops | `fits` |
| Which of two places of a list were meant | They are compared in the code. If they are the same one, or another one than recorded, it stops | `fits` |
| Where a jump, a call or a return goes | Built in only if the address is an operand of the program. A calculated one is asked for, others stop | `fits` |
| An object, list or function | Built in only if the input did not choose it. Then its identity is asked for | `fits` |
| Key and stack height where a way that never ran joins another | Not joined if they are not known to be the same. The way stops there | `fits` |
| A constant that is equal to an argument | It is a constant if it stands in the interpreter's own code, see `began` in `core/src/walk/lift/mod.rs` | `fits` |
| The same, where nobody knows where the number came from | Taken for the argument | `assumed` |
| A check of the interpreter on a place it computes | Left out, and named | `assumed` |
| An entry of a list that no instruction can write to, in two recordings | A constant, marked in the code | `assumed` |
| An argument that was the same number at each call | A constant, marked in the code | `assumed` |
| An object of the browser that lay in a place of the program | Its name, unless the script itself names it there: then nothing is assumed | `assumed` |
| An address to go back to, in a list that holds other things as well | Taken to be untouched | `assumed` |
| A number that the interpreter works out itself, equal to an argument at each call | Taken for the argument, and named | `assumed` |
| A place of the program, a handler or its place, or text that becomes code, with a value of the input in it | Asked for where it is used, others stop | `fits` |
| Whether a later write hit the place that is read | Asked for with `==`, since `4` and `'4'` name one place | `fits` |
| How large an object is that a function of the language made | Kept as a formula if an input is in it | `fits` |

### What a call moved

A formula speaks of what was there when the instruction began. What is read behind `shift()`, `sort()` or another function
that writes into a list is therefore a step of its own at its place among the calls. C1 says that it does not know:

- a question about two such reads, if one way takes its `push()` back before it
- a question about an entry of a map behind its `set()`
- a list that a function given to its own `forEach()` writes into

**What counts as input** (`core/src/walk/from_input.rs`): the arguments of the outermost call that has any, what is read out of them, and what the
browser answers. Not what the interpreter works out from its own constants, and not what a function of the language gives for
those. In the first pass each place is noted where such a value goes into the program, a handler or code, and the
second pass asks there.

`assumed` is a program that gave the recorded result, with a list of what it rests on. The list stands before the program.

These go by what was recorded as well, and are right:

- Bytes of the program: the list is never written to, or the lift does not call it the program.
- The opcode a byte stands for on a way that never ran: it was seen elsewhere with the same byte, and with one meaning only.
- What chooses a place to look at, such as "most steps", "half of the visits" or "one after another" in `core/src/walk/lift/mod.rs`,
  `core/src/walk/call_sites.rs` and `core/src/verdict/mod.rs`. The result of the program judges that choice.

Limits. The height a real stack begins with and the entry address of the main program are those of the recorded call; the
parameters of the program show them. An error of the browser that nobody caught in the recording leaves the program as an
error. A variable that was `undefined` at the beginning is not marked. A function whose memory is variables of the
interpreter, and not a list, still tells arguments by their value.

The small VMs in `bench/input-choices.js` have one such thing each and are in the quick check of the benchmark.

### Code that never ran

A recording of steps only holds the parts of the program that were read. With a copy of the program (`--fetch`, see section 1), or when the
program is a text, `core/src/instructions/unseen.rs` reads on where no step went: the opcode is known from other places, and so are its operands. Such
lines end with `// never ran`, and in the listing they ran 0 times. They are as good as the formulas, but nothing tested them at that
place. The reading stops at an opcode that never ran, at a way that an opcode never went, at operands behind a rolling key, and at functions
that jump and come back; the code then says `stopped("never ran: ...")` as before.

The `vm` command traces twice for this: the finder says after the first time which bytecode reads the program. If it is wrong, `--fetch
START.OFFSET` names the right one.

Variables of the interpreter that closures share keep the name of the script if the hook wrote names (`ContextNames`; so far only the hook
in the browser does) and the name has two letters or more.

### A VM behind an obfuscator

An obfuscated interpreter keeps its texts and names encoded and decodes one wherever it is used, so nearly all bytecodes of a trace belong to
decoders (99% for js-virtualizer behind js-confuser). `src/decoders.js` looks through the trace first and finds:

- **decoders**: functions that were only given plain values, always gave the same text for the same values, and changed nothing that other
  code uses. A call with constants is a constant, and the bytecodes inside are skipped.
- **lists of constants**: arrays that nothing was written into after the first read, and that are read at fixed positions by three functions
  or more.
- **questions with one answer**: `"name" in object`, where the object is found by its name and nobody writes into it.

The lifter then sees the plain interpreter. Nothing in it knows the tool. Texts that a script joins from pieces are joined as well.

### Handlers made while running

Some interpreters build a handler with `eval` or `new Function` when it is needed first. Putting a function into the list that the dispatcher
picks from is the interpreter's own work, so it is no effect of the instruction; `lifted.made` keeps when it happened, which code did it,
during which instruction, and the text of the new function. If the handler of an opcode is replaced by one with other bytecode, it is another
opcode from then on: `9'1` is opcode 9 after the first change.

### A VM inside a VM

If the program of a VM is an interpreter itself, the decompiled code is that interpreter, and the summary says `is_a_vm_itself`. `core/src/verdict/peel.rs`
writes this code down as a script, with the values that the recording found at its beginning. The V8 test program runs and records it, and
the lifter takes the next VM out: `c1 vm a.js code --layer 2`. It has no browser, so a value that is an object of the page stops it with the
name of that value.

### Known algorithms

`src/algorithms.js` finds hashes, ciphers and generators by their constants, by what is done with them, and by tables that were read. The
name stands behind the line where the first constant is used. These signs only say what it can be: a copy with one other turn has nearly all
of them. What settles it are the numbers of the recording. `src/algorithm-runs.js` calculates what the standard says, and every word it gives
on the way has to be among the recorded ones; one other constant, turn, order or number of rounds gives other words from that step on.

A changed copy can still have rounds that are right. So the calculation also counts how often its lines ran: a line with a constant of the
algorithm must give a word of the standard every time, and so must a line for each result of a round. Otherwise the answer is `likely` and says
`only 1 of 11 rounds in the recording are those of the standard`. Of a text of several blocks each one is calculated, beginning with the sums of
the one before. The final mix of a MurmurHash3 can stand in a function of its own; without it, or without the length before it, the answer is
`likely` and names what does not follow.

A VM can keep the constants of its program in a list that was made before the program began. What nothing writes there is looked up, so the
hash is named as with constants in the bytecode.

It does not matter either how a program multiplies and in how many instructions. `src/held-values.js` follows what each register holds from
block to block, so `r4 = Math.imul` one instruction before its call is that function, and these are all one product: `Math.imul(h, 0x1000193)`,
`h * 403 + (h << 24)`, the sum of five shifts, and `(h & 0xffff) * c + (((h >>> 16) * c & 0xffff) << 16)`. Tried with FNV-1a in js-virtualizer,
js-vm-guard, js-confuser-vm and krakvm. Where two ways meet, a register is known only if both bring the same. It is looked at only if the program has
a constant that nobody has by accident, and not if blocks times registers are more than 3 million.

Two equal words can change places without giving anything else, so a recording does not show which of them a step takes. If all 16 words of a
block are equal, or all four of a key, the answer is `likely` and says that; another input would show it. If only some are, `not_compared` has
their number: of the block of "abc" 14 of 16 words are zero.

| Answer | Stands on |
|---|---|
| `strong` | a whole calculation in the recording, and every round of it that ran is right. `compared` says which: a block of 80 steps, 32 rounds, 11 letters in a row. Of a table: every entry was read and is right |
| `likely` | most signs are there. `missing`: not seen. `changed`: a number close to the right one, with both values. A changed copy can look like this |
| `possible` | a sign that other code has too |

`not_compared` is there for both of the first two. For `strong` it names what stands around the calculation: how a text becomes the words of a
block, or what is done with the result, and equal words. A program that reads one word wrongly still calculates SHA-1, of another block. For `likely` it says why
the calculation is open: the recorded numbers are not those of a whole one, there is no recorded run (a WASM module that is only read), or C1
has no copy of this algorithm to compare with. It has MD4, MD5, SHA-1, SHA-256, RIPEMD-128 and -160, FNV-1 and -1a, MurmurHash3, CRC-32 and
-32C, TEA and XTEA. `test/algorithm-runs.test.js` changes every number in a sample of each, one after the other, and
`test/changed-operators.test.js` every operator and variable: no copy that calculates something else is ever `strong`.

Many hashes begin with the same numbers. MD5, SHA-1, RIPEMD-160, MD4 and RIPEMD-128 share four, SHA-1 and RIPEMD-160 also the fifth and three
constants of their rounds; SHA-512 holds the start of SHA-256, and BLAKE2 has them too. Such a hash is only named alone if no relative
fits what was found, otherwise all that fit are named. What has no constant for itself is known by its turns: the one by 1 for SHA-1 (SHA-0
lacks it), those of MD4 and of BLAKE2. BLAKE2s and BLAKE3 are not told apart.

### What the VM is for

`core/src/view/purpose.rs` follows the objects of the browser through the steps, so `navigator.languages` is known by its name wherever the program
keeps it. The summary lists what was read and called, and says what the program looks like: `protection` (many things that differ between
browsers, and a hash, a cipher or something sent), `readings` (the same, but neither was seen), `game` (it draws and never reads the picture
back), `calculation` (nothing of the browser), or `unclear`. It is a guess with reasons, no proof. It does not look at whether the caller of
the VM sends its result. `sent` names the steps of the VM whose readings are in what any code of the page handed to the browser.

### What the VM held at every step

`c1 vm <trace> values`, `state` and `value` show the data beside the code. `core/src/walk/vm_states.rs` keeps every write of every step in packed
arrays, in order and sorted by place, so a value at any step is found by halving and nothing is replayed. A run of 325,725 VM steps with
1.4 million writes takes 35 MB. One state takes 0.1 ms, the changes since the step before 0.01 ms, since step 0 up to 23 ms. Reading the
trace is what costs: 54 s for that run, 3 s for 16,295 steps. Formulas are made for as long as less than 60 % of the memory for the
analysis is in use; later steps have their state, and their formula is looked up among those already known.

`state --step N --against last|here|M` compares with the step before, the last time this run was at the same address, or a chosen step.
`@5` behind a value is the step that wrote it. Limits:

- What nobody saw being written, such as by a built-in function that is not followed, shows at the next instruction that reads it, marked
  `from outside`. Until then the old value is shown.
- A cell that was read before anything wrote it counts as there from the beginning, also if its list was made later.
- `here` compares within one run. Another call of the same function has other lists.

`core/src/view/roles.rs` says what each value is: position, program, stack, registers, variables, memory, output, pointer, counter, key, handlers
or unknown. It counts how the formulas reach it, never a name: a list whose cells are named by operands holds registers, one that is reached
at its moving end is a stack. Beside a stack, a list that is mostly moved and seldom calculated with holds variables. Each has its count.
`strong` needs 95% of at least 8 uses, `likely` 60%. `--as '#17=stack,s0.4=position'` overrules it: position and program are chosen before
the trace is cut into steps, the others change what the rest is taken for. Choices are not kept with the recording yet.

The VM view of the C1 page (docs/INTERFACE.md) asks `src/vm-desk.js`. Below it, `new VmView(lifted, explained, { choices })` in
`core/src/view/held.rs` has `meta`, `step(n)`, `changes(n, against)`, `near(from, to)` and `value(slot, n)`.

### Following a value

`origin --step N --slot registers[46]` goes back over the formulas of the steps that made a value, `uses` forward to what it went into, and
`sent` lists what reached the browser with the step that sent it. `core/src/view/follow.rs` links one write to the next, so each link gave exactly the
value that was seen. A search ends at a reading of the browser, a constant of the program, an input that was there from the beginning, a
change from outside, or `unknown`. `argument2` stands for what the call of that step was given.

- Calls of functions of the program are followed in and out. A list that is given to `join` or to the browser counts with all it holds.
- `only picked something` marks a value that chose a cell or a function and was not calculated with.
  Steps that only moved the top of a stack are such steps. They stand behind the others and count in `only_picked`, not in `total`.
  What is made of something that a value only picked was not calculated with that value either.
- A branch that decided whether a step ran at all is listed under `uses`, but `origin` does not count it as part of the value.
- Steps behind those with formulas have no recorded reads. `uses` does not see them, and `origin` goes through
  them only where a known formula fits what the step wrote; what a call gave there is taken from where it was put.
- 100,000 instructions are followed at most, then the answer says `cut`.

`core/src/view/held.rs` joins this with `src/taint.js`, which follows the values of the whole page and counts the same steps of V8. A field that other
code sends still names the steps of the VM that made the readings in it (`read_at`). For the 442 instructions behind the hash of
`bench/browser-vms.js` the way back takes 12 ms, and it finds its nine readings and its input and nothing else.

### The code of one field

`c1 extract <recording> [event] [field]`, verb `extract`: the calculation behind a request or one field of it, as a function that is given
the readings. Nothing of the VM, the obfuscation or the other fields is in it. An FNV-1a hash inside a VM comes out as

    function made({ now }) {
      const text = "hello " + now;
      let x = 0x811c9dc5;
      for (let i = 0; i < text.length; i++) {
        x = Math.imul(x ^ text.charCodeAt(i), 0x1000193);
      }
      return String(x >>> 0);
    }

1. `src/source-slice.js` goes back from the value through every calculation that src/shadow.js did again, and lists them in their order. What
   is the same for all inputs becomes a constant. Objects stay objects only where an input decides what is read or written in them, or where a
   built-in takes them whole. Each line is calculated once more; one that does not give what V8 had becomes an input called `recorded`.
2. `src/reroll.js` finds the same operations again and again and makes loops of them, also inside each other. The order never changes. An
   argument may count with the loop, come from a table, or be a value of one or more rounds before.
3. `src/source-text.js` writes it down, and `src/extract.js` runs it alone with the recorded inputs and compares. If the form with loops does
   not give the value, the plain list is used and the answer says so.

A loop gets the condition of the script, such as `i < text.length`, when that condition was seen once in each round and ended it. Otherwise it
has the recorded number of rounds.

The value may be a text or bytes: a buffer, a typed array, a `DataView` or a part of one, also inside the options of `fetch` or a `Blob`. All
views of one buffer are one memory, so a number written as 32 bits and read as a byte is followed. Messages of a WebSocket
cannot be traced yet, because an offline replay opens none and the code that sends never runs; the answer says so.

`--show file` (with `--out F` the default) gives a file that runs by itself in Node or in a console: the code, the recorded inputs and the
recorded result. It ends with an error if the two differ.

`--show steps` tells nothing in words. It lists the last calculations, each with the step of V8 in which it ran, such as
`#4711 = #4705 ^ #4698`, and for everything they are made of that is not shown the step, how many calculations stand behind it and which
readings. `--step 4705` goes on from there. The test walks through all layers and meets every calculation.

Every answer has `size`: the steps and bytes of the whole trace, what is left of them, and how many inputs have no known source. `decisions`
lists the branches an input decided, by function and bytecode, with how often they were true. They are not part of the code. There is no line
number, because V8's bytecode is recorded without positions in the source.

What it cannot do, and says in `only_for_this_recording`: only the ways that were taken are in the code. CRC-32 calculated bit by bit asks each
bit, so its code is right for this recording and for nothing else. A value that came back from a cipher of the browser, from a callback of
`sort` or `replace`, or from a class nobody watched is an input called `recorded`.

`test/extract.test.js` has the proof: SHA-1, MD5, TEA, XTEA, MurmurHash3, FNV and others, plain and inside a VM, give what the original gives
for inputs that were never recorded, for texts also of other lengths. So do two VMs that others wrote.

### Whether two formulas are the same

`c1 prove <A> <B>`, verb `prove` (`src/equal.js`). The answer names what it rests on, and never says more:

| Verdict | Means |
| --- | --- |
| `refuted` | there is an input for which they differ. The simplest one found is in the answer |
| `proven` | for every input of the named kinds: all of them were tried, or the solver Z3 found that no other can exist |
| `tested` | no difference in so many cases, and `why` there is no proof |
| `open` | no difference in so many cases, and the solver had no answer in its time; or nobody can tell whether the input that differs exists |

Unknown values are 32-bit numbers with a sign unless `--kinds` says something else. Parts that need the page, such as `r[3]`, are unknown
values too. First come the numbers at which computers change their behaviour, the constants of the formulas and their neighbours, and random
ones, 5000 cases, the same on every computer.

Unknown values can depend on each other (`src/readings.js`). `r[x]` and `r[y]` are one value when `x` and `y` are the same, `r['1']` is `r[1]`,
and a letter that was read lies inside the length of its text. So `x` and `y` are chosen too when that matters, one place gets one value, and
an input for which that is impossible is left out. The test builds real objects from the inputs that refute, and plain JavaScript has to differ
for them. Where it is not known which object is read, as in `(r || q)[x]`, or a text is read with several methods, the answer is `open`.
A call that C1 does not know, or `Math.random()`, can give something else each time: with one in it nothing is `proven`, only `tested`, and
`simplify` changes nothing around it. That `r[x]` runs no code of the page, such as a getter, is taken for granted.

With `--solver` Z3 is asked. JavaScript calculates with fractions, so `src/formula-smt.js` works out the lowest and highest value of every part
and gives it as many bits as that needs. Where a result could pass 2 ** 53, be a fraction or be an error, it gives no question to the solver and
says why. `Math.imul(x, y)` and `(x * y) | 0` are therefore not the same, and the answer shows an input. The test asks the solver about random
formulas with fixed inputs: it has to know the result of JavaScript as the only one, and wrong results have to be refused.

Z3 is the npm package `z3-solver` 5.5.0 (MIT, 41 MB) and not part of C1. It is loaded only when asked, from `node_modules` or from the folder in
`C1_Z3`, and only if its files have the known digests. It runs in a process of its own that may read that folder and nothing else, without
network, and is ended when the time is up.

`c1 simplify <formula>`, verb `simplify` (`src/simplify-bits.js`), looks for a shorter form: `(x ^ y) + 2 * (x & y)` is `x + y`. Guesses come from
building every small formula, and from reading the constants of a sum of bitwise parts off its values for 0 and -1. Only what is proven is put into
the answer. What is shorter and only tested stands apart in `only_tested`.

## The `vm` command

`c1 vm <trace> [summary|opcodes|listing|code|tests]`, and the verb `vm` for agents, show all of the above (`src/vm-verbs.js`). A trace is a
recording with every step of V8. Until the browser writes one, a `.js` file is run in the V8 test program first.

    opcodes   144  33x  passed 10 cases   11x when c === 1: r[a] ^= r[b]; -> pc+4
                                          11x when c === 2: r[a] = Math.imul(r[a], r[b]); -> pc+4
    listing    21    110  b=0 c=2 a=3       r3 = r0[r2]; -> 25  1x

- **`opcodes`**: one line for each way through a handler, with how often it ran. `a`, `b`, `c` are operands, `pc+4` the next address, and
  `when c === 1` a meaning that an operand picks. `(only seen with ...)` is an assumption, see section 5. An opcode without a formula has
  `seen`: what three of its steps read and wrote.
- **`listing`**: address, opcode, operands, effect, where it goes, how often. A way that never ran is marked. `88'1` is the second version
  of address 88, whose code had changed.
- **`tests`** needs `--against`, a second trace of the same VM with other input.
- `--dispatcher 2` takes the next place that looks like a dispatcher, `--run 2` the next run of the VM, `--thread 2` the next thread.
- `--more-ways` (`more_ways` for an agent): the code has the ways of its recorded input only and stops elsewhere. The trial with other
  inputs knows some that go elsewhere, so the script runs once more with the recorded input and up to 16 of these, and all runs are lifted
  as one recording (`core/src/trial/more_ways.rs`). Run 1 stays the recorded one, and an answer says how many inputs were added. The wider program
  has to give the recorded result and stand in the same trial, or it is not taken. In these runs only the input is changed: what counts
  steps in a trial would stand in the program. It needs a script that the V8 test program can run.
- An agent gets everything that is made of the page's code in marked fields, and nothing from a recording with a hidden site.

## Obfuscated code without a VM

`c1 deobfuscate <session>:<script>|<script.js> [--out FILE]`, and the verb `deobfuscate` for agents. The script runs once with every step
recorded, to learn which functions decode texts (`src/decoders.js`). All other work is on the text of the script (`src/deobfuscate.js`):

- calls of a decoder become the text. Calls that never ran are worked out by running only the decoders in the V8 test program; that counts
  only if they give the recorded texts again there
- a function only counts as a decoder if its name stands for nothing else, and if it always gave the same for the same values once its list
  was in order. If it uses `arguments`, calls with fewer of them are only decoded after it gave the same both ways. What it reads from the
  page is named in the notes, because another run could give other texts
- a function that makes a text from numbers and one constant text, `text(445628, 21, 6)`, is worked out from its code alone, by the interpreter
  below. If a part of it is not certain, the call stays
- constants, conditions with one answer, numbers and small functions kept in an object or a list, names in brackets
- blocks that a text such as `3|0|1|2` puts in order (`src/straighten.js`)
- flattened code: a loop in which a state says which block is next becomes loops and branches again (`src/unflatten.js`, below)
- `f(a = 1, b = 2)` with an empty `f`, `a && b()` and `a, b` as statements
- scripts inside a text that is only started (`src/unpack.js`)
- what then nothing uses is removed, if no other script can see it

**What other scripts see.** Variables and functions at the top of a script are there for the whole page, so they stay with their names. Variables
stay where they are, functions that nothing here uses and the decoders go to the end, behind `Nothing in this script uses what follows`. A
decoder that checks its own text would hang there and is removed; the notes say so. With `--only-script` (`only_script` for agents) nothing else
uses them: then they are removed, and names such as `_0x3f2a` get a short one. In a module this is always so. Values of a global object are also put
into functions that run later, and the notes count such objects: taken is that no other script changes them. The state of a flattened loop at the
top of a script keeps its last value. What another script sees while a loop runs, or after an error in it, can differ in that one variable.

Every step keeps what the code does, or is not done: an object that something could change stays. With a direct `eval` or `with` only
constants, texts and flattened code are worked out. Not covered: lists that a function shuffles, names.
A script that checks its own text is named, not repaired.

**Flattened code.** `while (s != 9) if (s == 4) ... else if (s == 7) ...` is followed with the state in hand, without running the script. What
only changes the state is carried out by a small interpreter for numbers, texts and lists (`src/small-run.js`), what does something else is kept,
and where a condition is not known both ways are followed. So it does not matter how the next state is written:

| Part | Kinds that are followed |
|---|---|
| Choosing | `switch`, one comparison after the other, halving with `<`, `?:` and `&&`, a list of functions |
| Holding | one or several variables, an entry of a list, a property of an object that never leaves its function, a list of numbers whose sum counts (js-confuser) |
| Writing | a constant, `+=`, `^=`, one of two constants, an entry of a constant list, `5 + (a < b) * 3`, inside of `f(a, (s = 3, b))` |
| Beginning | a constant, or a parameter when calls in the script give a constant; several beginnings become several branches, and for a list one copy of the function each |

If some calls give something unknown, or another script could call the function, the known beginnings are opened and the loop itself stays behind
them for all others, under the label `other_beginnings`. The notes count statements that no state leads to, because they are left out, and name functions of which `eval`
could know. A loop stays as it is when its state comes from a call or an input, is read outside of the loop, or can be seen by `eval` or
by a function inside. When blocks jump into the middle of a loop, the part of it that they reach before its beginning is written a second time
(`src/loop-entries.js`), and only a loop that would grow to more than about three times its size stays. Measured results are in [BENCHMARK.md](BENCHMARK.md). The answer says
that the opened code was not run. Of BotGuard's main script 66 of 69 loops are opened, and that it then behaves the same was not checked.

A condition is asked where it stood: `x = (x = 0, x > 4 ? 7 : 8)` is not opened as `if (x > 4)`. `test/random-flattened.test.js` makes 200 random
flattened programs and compares what each gives, writes down and throws before and after (`C1_SEEDS=from-to` for others). Not seen: a getter or
a `valueOf` of the page that changes a variable while an expression is worked out.

A list for a state has to be written in the call itself, `main([...part(0, 11), 815, 7])`, so that nobody else holds it, and a function that gets it
may only read its numbers. When one function holds the blocks of several and each call begins elsewhere, every beginning gets a copy of it, if
the function is only called and never given away. For a function inside of a flattened one, js-confuser sends the list through a list of arguments,
an object in an object, and a function that is a property. Where every call of such a function is known, these become ordinary parameters and
variables first (`src/closed-calls.js`). An object that the page or another function could get stays. Measured with js-confuser's flattening
alone, six small programs with three seeds each: all 18 give the same as before, and all 21 machines are gone. Of seven programs with the presets
`medium` and `high` none gives anything else; 62 loops are opened, and 21 with such a state stay. `test/random-flattened.test.js` makes 200 programs of this kind too.

`test/random-plain.test.js` does the same with 150 ordinary programs: tables, small functions, getters, loops with labels, functions that keep a
variable of a loop, code that never runs. A second script then calls and reads what the first one declared. Every sixth program also goes through
each step alone, so a fault names its step.

**Does the readable script do the same?** `c1 check-readable <session>:<script>|<script.js> [file]`, verb `check_readable`, runs the script and
what the clean-up makes of it, or the code in the file, each in a locked process of its own (`src/twin-run.js`, `src/twin-room.js`): no network,
no files, a fixed clock and fixed random numbers. The browser is a stand-in that writes down what is read, called and written, with the values,
and gives both scripts the same made-up answers. Functions that the script gave to the browser are called afterwards. Then everything is written
down that the script leaves: its variables at the top, what is new, changed or deleted on `window` and in every object of the language, with all
names, flags, prototypes and what a Map, a buffer or a promise holds. The expressions of `--call` are worked out, and every function that was
seen on the way, also methods of classes, getters and functions that functions return, is called with three sets of arguments, up to 1,000
calls. After that all is written down once more. The lines are compared in their order. The answer is `same`, `different` with the first
difference and the three lines before it, or `undecided` when a script was stopped by the time or by 50,000 lines before anything differed.
`same` means the same on the ways that were taken, so the first line also says how many functions began: `same only where it ran, 78 of 294
functions reached`. They are counted in a third run, of the original with a mark in each function (`src/reached.js`); when that run does
something else, as with a script that looks at its own text, the number is not known. What nobody could look at is named under `not_compared`,
and then the first line is `same only in what was compared`: a WeakMap or a generator, an object with more than 100,000 parts, a promise that
did not settle, calls behind the first 1,000, and what comes after an error that ended the script. Never compared, and said in every answer:
ways that need a real answer of the browser, the words of errors that V8 makes (they hold names of variables), and the names and the text of
functions, so a script that reads its own text can be called different although the clean-up is right. `try_script` compares with the real
answers of a recorded page.

**A step that fails.** The clean-up goes in rounds, and a round only counts when every step ran, its result is a script, and that reads no name
from outside that the script before did not read: such a name was a variable that a step removed (`src/steps.js`). Otherwise the round
begins again with half of its steps, and halving finds the first one that fails in a few rounds, also in a script of some million letters. That
one is left out from then on, and the notes say so: `the step declareLate failed near 12:7 of the original (its result read a variable that it
had removed)`. A loop that cannot be opened because of a fault only costs that loop. Such a note is a fault of C1 and worth a report. Not seen by this: a step that gives other code without a new name, or that never ends.

**Built-in names.** `undefined`, `NaN` and `Infinity` are ordinary names, and a script can use them for its own variables. Such variables
inside functions get another name before anything is worked out; where that is not possible (outside of functions, or when `eval` or `with`
can see them) `void 0`, `0 / 0` and `1 / 0` stay as they are. A `var` outside of functions with the name of something the page has, such as
`name` or `navigator`, is not looked through, because a browser keeps its own value. `test/deobfuscate-names.test.js` runs sixteen ways to
shadow a name before and after. Still assumed: that nobody changed the methods of texts and lists, such as `String.prototype.split`.

**Beside the original.** `--places` says for each line of the readable code where in the original it comes from, and `--place LINE:COLUMN` where a
place of the original went, such as that of a recorded call. Nothing is compared or guessed: while the text is rewritten, every piece that is
taken over carries its old place through all rounds (`src/origins.js`), also through flattened code, moved functions and copies.

| Answer | Meaning |
|---|---|
| `3:12` | the first part taken over on this line stood there |
| `3:12~` | C1 wrote the line, for what stood there |
| `-` | nothing of its own, such as `}` |
| `is_exact: true` | exactly this place. `false`: what is left of the statement around it; without `stands_at` nothing is left |

A value that was put in stands for the place that used it, not for the list it came from. `--out FILE --map FILE` writes the same as a source map,
which DevTools and editors read. The C1 page reads it as well: dropped there, it shows
the readable code beside the original in the Code view (`x_c1` in the map holds what that needs). `src/synced-source.js` is the data behind it:
`lines()`, `toReadable(place)` and `toOriginal(place)`. Places count from 1 inside of the script; an inline script of a page begins further down in its file. Of a script that was
packed into a text, the original is the text that was taken out. A script that has the characters U+E8A0 to U+E8A3 itself cannot be followed.

## Two versions of a script

`c1 compare_code <old> <new> [--show changes|all|code] [--out FILE]`, and the verb `compare_code` for agents. Each side is
`RECORDING:SCRIPT` or a `.js` file. `src/code-compare.js` reads a function as its syntax tree, in which its own variables are numbers and
those from outside only places; names of properties and globals, constants and operators stay. So another run of a minifier changes nothing.
Every node also says which parts it has and how many, so a statement that leaves an `if` or a hole in a list is seen.
`src/pairing.js`, which also compares WebAssembly modules, pairs what is equal, then what the pairs call or hold, then what is much alike.

After the pairing, everything that two functions take from outside is compared as well (`src/belongs.js`): functions belong together when they
are a pair, classes when their methods are, variables when they are declared at the same place of a function with the same tree, or else by a
name that nobody shortened, by what they begin with, or by all other functions that use them. A pair that is only "much alike" never says no.

| State | Meaning |
|---|---|
| `same` | the same tree and constants, and everything from outside belongs together. What is called there is listed for itself |
| `unclear` | the same tree and constants, but nothing tells whether the variables in `not_compared` belong together. Shown like a change |
| `constants` | the same code with other constants, which are listed as old -> new |
| `changed` | most of it is the same; `alike` says how much, 1 being all. `outside` names what it takes from there that is something else |
| `removed`, `added` | nothing on the other side is like it |

With `--show code` the new version is given with the names of the old one. Each place where a variable stands in both is a vote, and a name
goes over when six of ten agree. Only names change, never one that another module or `eval` can see, and a name that is taken gets a number.

Names given with `name` go over by a stricter rule (`src/same-function.js`): all operations, constants and names of properties have to be
equal, each variable has to stand for one variable everywhere, and the function has to be in the script exactly once. Such a name is told as
"carried over, not proven here", with the number of names from outside that were not compared: the same text can call something else there.

Measured with public libraries whose newer version lost all its names first: of the functions that were paired between acorn 8.0.5 and
8.18.0, 290 of 293 had the same name in both, and between less 3.13.1 and 4.8.1 it was 681 of 740. The other ones are mostly functions that
the authors renamed. Of the variables whose name is in both versions of acorn, 902 of 1076 got it back. Two versions of a script of
1 MB take about three seconds.

A script that an obfuscator writes anew for each visitor has to go through `deobfuscate` first. Private names such as `#a` count as names of
properties, so a minifier that shortens them makes a function look changed.

## What works today

`engine/v8/tracer.cc` is the hook. `scripts/build-v8-hook.js` builds it with a small program, `engine/v8/run.cc`, against the
`v8.dll` of our Brave build, without writing to the build folder. C1 never starts `run.exe` alone: `limited.exe`
(`engine/v8/limited.cc`, a Windows job object) holds the memory of it and of all that it starts below a number of megabytes, 512 for a trial
and what is free for a trace. A script that asks for more gets V8's error for that, or ends, and the answer says so. Without `limited.exe`
no script is run. `node scripts/build-v8-hook.js <folder> limited` makes it alone in a second. `test/v8-hook.test.js` checks the hook:

- Eight variants of `bench/vm.js` (function tables with a plain or hidden fetch, scattered and dense switches) are recovered from real V8
  traces: dispatcher found without a tag, every step with the right address and opcode, the right explanation kept.
- The handler that never ran is listed by the code map, with its source.
- Traced and untraced runs give the same result with thrown errors, recursion, generators, async code, wide operands, typed arrays
  and heavy garbage collection.
- The oracle leaves one explanation for each of the ten opcodes with a testable effect on values, jumps or code, and rejects a wrong one it
  is given. `LOADK` keeps three that always give the same result. `HALT` stays untested.
- The clock and `Math.random` replay exactly, traced or not. A replay that asks for more or less than was recorded says so.
- Cost: about 40 ns for each V8 bytecode in one short loop (2 ms became 48 ms), in a build with V8's debug checks on.

In the browser, `test/engine-trace.test.js` records a page with a frame and a worker and runs it again with the hook: exact calls in all three,
one chosen function, every bytecode, copies of a small VM's program, and the memory accesses of a WASM module.

**What this does not show.** It has not been compared with V8's own tracer.
The same author wrote the VM and the tool, and the VM is small with clean handlers, so this says nothing yet about BotGuard-class
VMs. Objects seen while tracing are kept alive, so memory grows and `WeakRef` and `FinalizationRegistry` behave differently.

`bench/trace.js` was the stand-in before the hook existed. It stays as a second opinion and never goes into the browser.

## Build order

1. Done: the hook in a page process, for replay only, with one for each worker.
2. VMs written by others: public obfuscators, then a recorded protection.
3. Level B and data-flow expressions.
4. Oracle on recorded pages, with checkpoints.
5. Lifting, then alignment between versions. The analysis moves to Rust when the algorithms settle.
