# Which kinds of VM C1 can read

A decompiler that was only tried on the VMs at hand is fitted to them, even when no name of a VM is written in it. This
map lists the ways a VM can be built, also those we have not met, and says for each what was measured. A line without a
test is a gap and not a promise. `docs/BENCHMARK.md` has the numbers, and the map of the language there says which parts
of JavaScript are understood.

## What the decompiler takes for granted today

It looks for one place where a number that was read from memory picks the code that runs next. Where there is none it
says so and shows no program. So how a handler is picked makes no difference, and how the VM is built makes a large one:

    npm run benchmark -- forms       16 ways to pick a handler, always one loop over a list of numbers: 16 are read
    npm run benchmark -- builds      13 ways to build the interpreter, the same small program in each: 6 are read

`extract` takes nothing of that for granted. It follows values and leaves out what only the interpreter needed. On the
same 13 it gives the recorded result for all, and for 12 a program of 8 lines that holds for texts of other lengths.
`test/builds.test.js` keeps that. That says less than it seems: the program is
one loop without a decision. With an `if` in the loop, or a number of rounds that the input decides, `extract` repeats the
recorded way and is wrong for most other inputs, where the decompiler is right.

| `builds` | Decompiler | `extract` |
|---|---|---|
| a list and a loop, fields of bits, a key from the step before, thrown positions, a function that calls itself | read | right |
| two programs in turn | read, one input unknown | right |
| one memory of bytes | found, its program does not run | right for the recorded length only |
| a tree | not found | right |
| linked instructions | not found | right |
| woven functions | not found | right |
| names in place of positions | not found | right |
| a generator | not found | right |
| instructions as text | not found | right |

## The map

Each VM is one choice from every line. "Single" means that a test has it alone, in a small VM of ours. Nothing here says
that a mixture works: faults lie in mixtures.

| What can differ | Choices | Measured |
|---|---|---|
| How the program is kept | list of numbers, text, bits | read |
| | bytes in one memory with everything else | found, does not run |
| | tree, linked objects, functions that hold the next one, names, text that becomes code | not found |
| | inside WASM, in the page (styles, elements), an answer of the server piece by piece | not tried |
| What leads to the next instruction | loop, recursion, exception | read |
| | generator | not found |
| | timer, promise, message, event, another thread | not tried |
| How the handler is picked | 16 ways, `forms` | read |
| How the code is hidden | key by place, key from the step before, opcodes with two meanings | read, single |
| | key made from the input or from the browser's answers | not tried |
| | handlers made or replaced while running | read, single |
| Where values are | stack, registers, scopes, objects | read |
| | bytes of one memory, WASM memory | does not run, not tried |
| Functions of the program | own stack, closures, functions of the script | read, single |
| Layers | a VM in a VM, two programs in turn | read, single |
| | two VMs that call each other, a VM in a worker | not tried |
| What the program works on | numbers, texts, lists | see the map of the language |
| | answers of the browser, promises | partly |
| Defence | its own source as part of a key, unused code | single |
| | time, traps that change the result without an error | not tried |
| Size | up to some 100 instructions | read |
| | some 1,000 instructions, millions of steps | found, and most of its stretches explained, but no program |

## The framework

What a VM is does not depend on how it is built: a program that is data, and a machine that turns it into actions. So
the decompiler asks one question of every step, whatever the machine looks like: **does this follow from the code alone,
or from something that came in?**

0. **The recorded order stays.** Every read and write keeps its place in the order, and nothing is worked out again later.
   Half of the last faults came from doing that.
1. **Two kinds of values.** A value is fixed when it follows from the script alone, and open when an input is in it: an
   argument, an answer of the browser, a clock. What came in is known, because C1 records where it enters.
2. **The machine drops out.** A step that only has fixed values is work of the interpreter: reading an instruction,
   working out a key, picking a handler, walking a tree. It is done and left out. What is open or reaches the outside is
   the program.
3. **A place in the program** is a position in the script with those callers that still do something after the call. Two
   moments with the same place are one until they go on differently. What differed between them becomes a variable, so
   that nothing is merged in silence. This is not proven yet: a trial decides it, see the goals in PLAN.md.
4. **Decisions stay open.** Where an open value decides, both ways belong to the program. One that was never taken is
   marked, and an input that would take it is looked for.
5. **It is proved by running it.** With the recorded input and with others, as today. What cannot be shown is said.
6. **A dispatcher is a help.** Where one is found it gives opcodes, a listing and names. Nothing depends on it.

Hard, and not solved by this alone: a loop whose number of rounds is open, so that its fixed state never comes back and
has to be made general; a key that an input is mixed into, which makes the program itself open; millions of steps, which
is why this is written in Rust.

## Rules

- A new kind of VM that is met, or thought of, gets a line here at once, and a small VM of ours with that one property.
- No analysis asks which VM it is. Names of products only stand in `src/behind.js`, which tells who protects a site.
- A repair for one VM also has to help, or at least not harm, `forms`, `builds`, `random` and the random instructions.
- A VM that nobody of us has read is measured without looking into it, and its result is written down also when it is 0.
