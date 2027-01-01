# What the Rust was taken from

The analysis of a VM was written in JavaScript first and then in Rust. This file is the record of that move: which file
came from which, how both were compared, and what the comparisons did not show. The JavaScript of it is gone. Its files
last stood in the repository at commit 2f5ef49a: `git show 2f5ef49a:src/lift.js`. So did the tests that compared both
sides and are named here, and `core/src/walk/helped.rs`, which only they used.
All of them ran a last time on 2027-01-01 on the newest core, with its repairs switched off: 293 tests, no difference.

What a change of the core is judged by now stands in `PLAN.md` under Decisions, "Who judges the core once the
JavaScript is deleted". `src/shadow.js` and the files it needs still follow values where there is no core.

| Rust | JavaScript | Commit |
|---|---|---|
| `walk/run.rs`, `execute.rs`, `memory.rs`, `calls.rs`, `formula.rs`, `state.rs`, `eyes.rs`, `node.rs` | `src/shadow.js` | b5e968cf |
| `walk/by_name.rs` | `src/by-name.js` | 91432fbd |
| `walk/code.rs` | what a name of a bytecode does: `doingOf` of `src/shadow.js` | b5e968cf |
| `walk/state.rs`, `LongTexts` | `src/long-texts.js` | 5ce9543e |
| `walk/decoders.rs` | `src/decoders.js` | a3989399, which is d8d545ed |
| `walk/given.rs` | `src/given-values.js` | e6124475 |
| `walk/own.rs` | `src/own-constants.js` | 5a504965 |
| `walk/begin.rs` | `begin` of `src/shadow.js` | the commit that adds this line |
| `walk/host.rs` | nothing: who asks, and the steps in pieces | |
| `walk/dispatch.rs` | `Selections` and the search for a dispatcher of `src/lift.js` | the commit that adds this line |
| `walk/remembered.rs` | `src/remembered.js` | the commit that adds this line |
| `walk/call_sites.rs`, `walk/site_program.rs` | `src/call-sites.js`, `src/site-program.js` | 35883eef |
| `walk/step_programs.rs` | `Program` of `src/step-check.js` | b99bf228 |
| `walk/most_read.rs`, `view/most_read.rs` | `src/most-read.js` | the commit that adds this line |
| `view/call_sites.rs` | `callSitesText` of `src/call-sites.js`, and its places as JSON | the commit that adds this line |
| `view/same_handlers.rs` | `matchHandlers` of `src/same-handlers.js` | the commit that adds this line |
| `walk/in_text.rs` | `read` and `isClosed` of `src/made-functions.js`, with the text that makes a function | the commit that adds this line |
| `walk/forms.rs`, `classes.rs`, `accessors.rs`, `closures.rs` | what `isNew` of the eyes turns on in `src/shadow.js` | b5e968cf |
| `walk/ways.rs` | `src/other-ways.js`, without `neverRan`, which reads the text of the scripts | the commit that adds this line |
| `taint/sets.rs`, `sources.rs`, `store.rs` | the sets of sources of `src/taint.js`: `sources`, `#join`, `#close`, `#stop` | the commit that adds this line |
| `taint/bytes.rs` | `src/taint-bytes.js` | the commit that adds this line |
| `taint/lists.rs`, `ordered.rs` | `src/taint-lists.js` | the commit that adds this line |
| `taint/names.rs`, `promises.rs`, `parts.rs` | `src/taint-names.js`, `src/taint-promises.js`, `src/text-parts.js` | the commit that adds this line |
| the others in `taint/` | the rest of `src/taint.js` | the commit that adds this line |
| `taint/origins.rs` | `src/put-by.js`, and `textIn`, `readsIn` and `kidsOf` of `src/taint.js` | the commit that adds this line |
| `taint/vm.rs` | `Makers` of `src/sent-by-caller.js` and how it watches | the commit that adds this line |
| `walk/whole.rs` | nothing: one question for the whole way, where `src/core.js` asked three | |
| `source/script.rs`, `walk/literal_contents.rs`, `long_texts.rs`, `never_ran.rs` | `src/literal-contents.js`, `src/long-texts.js`, `neverRan` of `src/other-ways.js` | the commit that adds this line |
| `view/moments.rs`, `roles.rs`, `held.rs`, `follow.rs` | `src/vm-moments.js`, `src/vm-roles.js`, `src/vm-view.js`, `src/vm-follow.js`, `instructionsIn` of `src/payload.js` | the commit that adds this line |
| `view/browser.rs` | `browserUses` of `src/purpose.js` | the commit that adds this line |
| `view/timeline.rs` | what `src/vm-desk.js` worked out of the states: `course`, `cells`, `next`, `moment` | the commit that adds this line |
| `opened.rs`, `view/asked.rs` | nothing: a VM that stays open in the core, `vmOf` of `src/vm-recording.js` did it with objects | |
| `taint/around.rs` | `sentByCaller` of `src/sent-by-caller.js` | the commit that adds this line |
| `walk/who_put.rs`, `writers.rs`, `shown_bytes.rs` | `src/who-put.js`, and of `src/links.js` and `src/link-bytes.js` what that asks for | the commit that adds this line |
| `taint/history.rs`, `slice.rs` | `History`, `Slice` and `choose` of `src/source-slice.js`, without doing a calculation | the commit that adds this line |

`src/bytecodes.js`, `src/literal-contents.js` and `src/standard.js` are not written again: `src/core.js` puts what they
say into the tables that the core reads.

A `Node` of the walk is a value of one moment, and what a program is made of stands in `Formulas` of `core/src/formula`.
One place turns the first into the second, where `src/lift.js` has `formulaOf`, and nothing behind it ever sees a `Node`.

## What C1 uses

`decodersOf` of `src/decoders.js` and `findDispatch` of `src/lift.js` ask the core first, for `vm`, `deobfuscate` and
whoever else calls them. It runs inside of the same thread as WASM: `core/wasm` is a small crate around the core that has
the names and the pointers, `src/in-core.js` is the other side of it, and `src/core.js` writes the questions and reads the
answers of `walk/search.rs`. `follow` of `src/taint.js` asks it in the same way, `taint/follow.rs` answers, for the verb
`taint` and for what the page did with the values of a VM (`src/vm-sent.js`). `followInCore` is for those who want more:
`src/payload.js` which function put each field into a text that was sent, `src/sent-by-caller.js` what the code around a
VM sent of its values. `sliceOf` of `src/source-slice.js` asks for the calculations behind a text that was sent,
`taint/slice.rs` answers. The steps of the trace are handed over in pieces (`walk/host.rs`), and after each piece the walk
says how far it is and asks whether to go on.

    cargo build --release -p c1-core-wasm --target wasm32-unknown-unknown

`node scripts/interface.js copy <folder>` and `scripts/baseline.js` put it to the files of the C1 page, and Node takes it
from there as well (`coreAt` of `src/platform.js`); `C1_CORE` names the target folder of a build instead. `decoders_by`
and `dispatcher_by` in the answers, and "Searched in" on the C1 page, say which of the two ran and why it was not the
core. Both searches in JavaScript are there for a time only. They go when nothing on this list is left:

- the rules of chrome://c1 forbid WASM until build 53 (`test/page-core.test.js` waits for it);
- c1-core.wasm is not there, or it is of another version than `src/`;
- `findDispatch` with `limits`, which only a test asks for, and `follow` with them.

Where a walk is stopped or finds no room, the search for a dispatcher works out what it saw until then, as in JavaScript.
JavaScript begins once more after it found no room, since it can collect garbage. The core does not: its memory never gets
smaller.

`core/src/formula` takes `src/formula.js` (evaluate, text, sum, sizes) as of the commit that adds this line. Both are
compared on random formulas by `test/core-formula.test.js`; `C1_SEED` and `C1_COUNT` choose others. It says "not known"
where the JavaScript calculates:

- the sine, the logarithm, `Math.pow` and their like: V8 has its own, whose last digit can differ, so they are to be
  written after V8's and not taken from Rust;
- `BigInt` in a formula of a program, `parseInt` of a number above 2^53 in a base other than 10, and `Math.random`, which nobody can know.

`core/src/formula/accessor.rs` takes the half of `src/accessors.js` that reads formulas.

`core/src/flow` takes `src/flow.js`, `src/structure.js`, `src/carried-numbers.js`, `src/letters-together.js`,
`src/held-values.js`, `src/frame-values.js`, `src/frame-returns.js` and `src/call-frames.js` whole, `callDirectly` of
`src/known-methods.js`, and `reachable`, `pushes` and `shortest` of `src/decompile.js`, as of the commit that adds this
line. Both are compared on random programs by `test/core-flow.test.js`, and `test/flow-runs.test.js` runs such programs
before and after they are made shorter, so that a fault which both have is seen as well. The frames of calls
(`core/src/flow/frames`) have the same two tests: `test/core-frames.test.js` and `test/frame-runs.test.js`.
`core/src/flow/by_place.rs` finds statements by the places that they name. An index that takes two views of the same bytes
for two places is found by `test/same-bytes.test.js`. Two things are shown by no test: that a block goes on alone after 20
rounds (only longer code would come out), and the time that it takes.
What one instruction does with two views of the same bytes is no part of the JavaScript: a read through another view
behind a write is a step in its turn (`shows_in_views` and `rewrites_views` in `core/src/walk/lift/writes.rs`).
`test/same-bytes.test.js` has a case for each way in which that can go wrong, `test/same-bytes-random.test.js` makes
instructions with four views at random and compares what they give for other inputs.
Of 45 faults that were planted in this and in the buffers of programs (see below) 38 showed. No test shows six in what a loop
or an instruction forgets: `stale` for a variable, behind the calls after a write and for a place that is written anew
(`core/src/loops/run.rs`), a call that rewrote the other views, a read that became late, and that two ways are taken
together again (`is_back`). The seventh is a read in `core/src/verdict/after.rs`. Whether these can change an answer is open.

`core/src/loops` takes `src/unroll.js` and `src/buffers.js` whole. `test/core-loops.test.js` compares both on random
instructions, `test/unroll-runs.test.js` runs such instructions with and without their loops. C1 does not use it yet.
The JavaScript walks all writes of an instruction for each read. Here they are kept for each object, so that a loop of
many rounds stays fast.

`core/src/explain` takes `src/explain.js`, `src/pauses.js`, and of `src/operands.js` what an operand is: `is` and the
keys. What writes operands into formulas (`replace`, `in`, the names of keys) is still only in JavaScript.
`core/src/lifted.rs` holds the lift that the walk makes. Stretches that do the same share their formulas there (`Form`),
which the JavaScript does not do, and each one keeps only its values. `test/core-explain.test.js` compares both on the
VMs of random instructions and on lifts that `test/lift-changes.js` changed at random. C1 does not use it yet.

`core/src/instructions` takes `src/handler-state.js` and `src/written-operands.js` whole, and of `src/instructions.js`
what goes over the steps: `instructionsOf`, `beginningOf` and `Fixed`, without `scope` and `valuesOf` of other
recordings. `core/src/formula/always.rs` takes `src/always.js`, and `core/src/formula/times.rs` takes `timesOf` and
`keptAddress` of `src/counted-from.js`. `block.rs` takes `blockOf` and `functions.rs` takes `functionsOf` and
`addressLists`. `guests.rs` takes `Guests` of `src/guests.js`: which functions of the program an
instruction makes or calls, and which run made what. All 27 faults that were planted in `Guests` showed, after random
changes of the runs were added.

`test/core-keys.test.js` compares the questions about keys. `test/core-instructions.test.js` compares all instructions
with their ways, and what `Fixed` answers about each formula in them, on the lifts of random VMs and on random changes
of those. Of 52 faults that were planted in the JavaScript such changes showed 47. They do not reach: an object with
one name that is another one in a second run, a list that a call got under its own formula, an operand that the program
writes and that is no value, an instruction that reads the operand which it writes, and the order of what follows two
ways out of one loop.

The same test compares the blocks and the functions of the program. `test/random-lifts.js` has small VMs with functions,
with changes to their own program and with several runs for that. Of 46 planted faults 38 showed. Not reached: a stack of
calls that a second run finds filled, an address to go back to with something added, a call that goes back to two
places, a list that holds addresses and other things, a write of a length to itself, a function that only another unused
one holds, a call whose function has no single name, and the place of a loop asked for outside of one.

`scopes.rs` takes `nameScopes` of `src/scope-copies.js`, with `scope` and `registers` of `Fixed`. It is compared on small
VMs whose registers are closures. Of 29 planted faults 25 showed. Not reached: a call to a function outside of the
program that is given such a scope, a key of a place that is such a scope, both of these as what is handed on, and an
object that a formula stood for when the run began and that no key leads to.

`core/src/flow/algorithms.rs`, `algorithm_list.rs` and `algorithm_runs.rs` take `src/algorithms.js`,
`src/algorithm-list.js` and `src/algorithm-runs.js` whole, as of the commit that adds this line. What `numbersOf` reads
from the steps of a recording comes into `Numbers::step`. `test/core-algorithms.test.js` compares both on random
programs that calculate the known algorithms, each in many forms and some with one number changed, and
`test/algorithm-forms.test.js` checks the JavaScript on the same programs against what they really calculate. `C1_SEED`,
`C1_COUNT` and `C1_ONLY` choose others. `src/wasm-known.js` with its constants of 64 bits and its tables in memory is
not taken.

`core/src/flow/pops.rs` takes `refills`, `pops` and `popsOf` of `src/decompile.js`. `test/core-pops.test.js` compares both
on random lines, and runs these before and after on real lists. All 33 planted faults showed.

`core/src/flow/settled.rs` takes `settle` and `usedOtherwise` of `src/decompile.js` and `withoutKnownMethods` of
`src/known-methods.js`. Which methods the language has is a list in `core/src/formula/builtin.rs`, where the JavaScript
asks the engine it runs in; `test/core-settled.test.js` looks whether each of them is really there. All 31 planted
faults showed.

`core/src/instructions/said.rs` takes `globalOf`, `sameEverywhere`, `ofProgram`, `changingLists`, `programSays` and
`readAhead` of `src/decompile.js`. `test/core-said.test.js` puts objects of the browser, lists of constants and texts
into the lifts of random VMs, and gives them a second recording. 35 of 38 planted faults showed. Two others change
nothing, and no lift has a program that is a text: there `ofProgram` could answer where it does not.

`core/src/instructions/unseen.rs` and `untried.rs` take `src/never-ran.js` and `src/untried-ways.js`: instructions that
no step reached, read from the copy of the program, and the ways that go on somewhere else than any step did.
`core/src/decompile` takes `writtenOf` and `ownLists` of `src/decompile.js`. `test/core-written.test.js` compares them on
random VMs, on programs that are not run to their end, and on stack machines that jump over code with a loop, another
height, a hole or a number that is no opcode. 41 of 52 planted faults showed. The other eleven only decide in cases that
none of these programs has, such as a VM whose functions were not all read, or an operand that is no number.

`core/src/instructions/caught.rs` takes `withErrors` of `src/instructions.js`: ways that came past an operation which
failed once say so. The comparison has 21 instructions in which something fails for one input and not for another. 17 of
21 planted faults showed.

`core/src/decompile/names.rs` takes `namesFor` and `needsOf` of `src/decompile.js`. `core/src/decompile/blocks.rs` and
`turns.rs` take `asBlocks`, `withExactPlaces`, `withoutNameless` and what they call: the ways of an instruction become
blocks of statements in the order in which it did things. `test/core-written.test.js` compares both, also on seven
machines that take entries off a list whose length nobody knows. 61 of 93 planted faults showed on 1,242 lifts. Most of the
others decide about names that no program of ours has, such as a reserved word or a register of an outer function, and
nine are about what a call finds that was made in the same instruction.

`core/src/decompile/start.rs` takes `startOfMain` of `src/decompile.js`, and `name_order.rs` the order of names, which is
`localeCompare` for English with numbers. The same test gives each run other values in the variables and lists around
it, also in those that no instruction read, and on machines that run twice something else each time. All 25 planted
faults showed. A text with letters that are not ASCII is ordered by their numbers: names have none.

`core/src/decompile/others.rs` takes `placesIn`, `namesAtStart` and `othersOf` of `src/decompile.js`, and
`core/src/instructions/fixed.rs` the `wasNamed` that these ask: which lists can only be reached by their own name. The
same test asks it for every place of each lift. 15 of 17 planted faults showed. The others need an object with an entry
that is called like a variable, and a list that only a later run knows under a second name.

`core/src/decompile/called_with.rs` takes `Beginning` of `src/guests.js`, which says where a function of the program
finds what it begins with, and `core/src/instructions/ways.rs` what only that asks of `Guests`: `isSetUp`, `isSaid`,
`isOfInterpreter`, `memoryAt` and `wayTo`. `test/core-called.test.js` asks both for every place that a function reads,
and for some that it does not, on random VMs whose functions get their values in seven ways. 70 of 84 planted faults
showed. One of the others changes nothing, and one compares two times that are never equal. No VM of this test does what
the last twelve decide about: a number of the interpreter's own code in one of two runs, a counter that is the same as
an argument, entries under different names in two runs, a new memory with handlers in it, a way through more than four
objects, a variable of a scope that came after the run, and a memory that each call sets up while a function made by
another one works on it as well.

`core/src/decompile/frame_start.rs` takes `src/frame-start.js`, with `saidFor` of `src/decompile.js`: which objects
belong to one call of the interpreter, and what its code says about them. `core/src/before.rs` has what the walk saw
before the program began. A lift keeps that for the places that an instruction read and for the variables in scopes.
JavaScript asks the walk itself, which learns then what lay in the literals of the script, so that is worked out again.

`core/src/decompile/lines.rs`, `printer.rs` and `listing.rs` take `linesOf`, `marked`, `atOnce`, `listing`,
`joinedListing` and `declared` of `src/decompile.js`. `test/core-lines.test.js` compares the lines of random programs,
letter for letter, with the instructions that each came from.

`core/src/decompile/program.rs` is `decompile()` of `src/decompile.js`, from a finished lift to the printed code, with
`function.rs` for `functionOf`, `inner.rs` for `guestText`, `heading.rs` for what stands above the code and
`dispatcher.rs` for `isDispatcher`. `test/core-program.test.js` compares everything that `decompile()` gives, letter for
letter: the lines with their addresses, what the program takes and rests on, its names, the algorithms and the listing.
It has the lifts of random VMs and random changes of them, some of them with a second recording, programs with frames of
their own, six of the benchmark, programs that are interpreters themselves, and machines whose handlers do what random
ones do not.

`of_script.rs` takes `src/named-functions.js`: the text of a function that the program hands to others, and whether it
uses more than what it is given. `core/src/source` reads it, and whoever asks for the walk has the scripts, `source` of
`walk/host.rs`. `test/core-functions.test.js` compares both for every function in `src/` and `test/`, and for each way to
write one. Rust differs on purpose: a method called `asyncName` is not `async`, and one whose name is worked out keeps
its `async`, `*`, `get` and `set`. `taken.rs` says what a trial asks of a program, and `withoutDefaults` of
`src/program-heading.js`.

`program` of `core/src/lib.rs` goes the whole way in one call: from the trace of a script over its lift to the code of
its program. `test/core-code.test.js` compares that code, letter for letter with all that belongs to it, on random
programs and on every VM of the benchmark whose trace is not longer than 150,000 bytes, and three longer ones.

## Where values came from

`core/src/taint` takes `src/taint.js`. It has the sets of sources, which are there once each and named by a number, the
nodes that `src/taint.js` makes beside those of the walk, and the search that joins the sets, also in circles. `test/core-taint.test.js` compares both on random graphs that grow
while they are asked about, with circles that are closed later. In between, what nobody needs is thrown away and its
numbers are used again; JavaScript keeps everything there, so a number that speaks of a node that is gone gives another
answer. `C1_SEED` and `C1_COUNT` choose other graphs.

32 faults were planted, 8 of them in the sweep in Rust, and 28 were noticed. The four others cannot change an answer: a
node whose sources are known has no parts, a circle is found by the first or by the lowest member that it reaches, no set
loses a source on the way round, and entries of the table of sets that nobody needs only take room.

Three things are other than in JavaScript. In a circle only those are joined again that have an input that changed, in
the same order: JavaScript joins all of them once for each step that a source goes. The sources of a set are in the order in which they were first named, not in
the one in which they came into it. And `MOST_OPEN` (1,000,000 nodes that wait for their sources at the same time)
changes an answer, so whoever asks gives it: `Graph::most`.

`taint/bytes.rs` says which byte of a buffer holds what. The same test compares it on random windows onto buffers that
are written, copied, cleared and read in all kinds and both orders of bytes, also where they do not fit. 46 faults were
planted in `src/taint-bytes.js` and all noticed. Of 4 in Rust 2 were noticed; the others only take room or time.
`MOST_WRITTEN` (1,048,576 bytes that one call writes, or that are read as one text) changes an answer: more are not
followed byte by byte. Lengths are whole numbers here, so whoever makes a window rounds them as V8 does. Which
nodes the bytes still name (`Bytes::nodes`) is not compared before the eyes use it.

`taint/lists.rs` says which entry of a list or Map holds what. The same test writes, moves and cuts random lists, with a
real list beside each that says what V8 would give, and also names places that could have been written. 40 faults were
planted in `src/taint-lists.js` and 36 noticed. The four others change no answer: a list that is cut to the length it has
loses nothing, one line only takes the shorter way, what `splice()` gives was met just then, and no two entries are moved
to one place. `MOST_MOVED` (1,000 entries of a list that a call moves) changes an answer: with more of them nobody knows
which entry is which. `Lists::nodes` waits for the eyes as well.

`taint/names.rs` has the lists of `src/taint-names.js`: what is known of a function, class or bytecode by its name. The
same test asks both about every name in these lists, about parts of two names and about names that are nearly one of them.
38 faults were planted in the lists and patterns, and all noticed.

`taint/parts.rs` takes `src/text-parts.js`: texts whose letters have sources of their own, and what `btoa`, `decodeURI`,
`replace` and the like make of them. Where the pieces of a text stand in it (`kids`) is for
`taint/origins.rs`. In JavaScript what is known of a letter of `btoa` hangs on the map with its sources, here it is a note at
the number of the set. Patterns are searched by `core/src/regexp.rs`, and one that it does not know by the host, see
below. 44 faults were planted in `src/text-parts.js` and 39 noticed. The five others change no answer: one
is about the pieces, one lets a byte through that `decodeURI` refuses anyway, and three only take the shorter way.
`MOST_FOUND` (100,000 places in one text) changes an answer: with more of them the text is not split.

`taint/promises.rs` takes `src/taint-promises.js`: which value every promise got, and which ones a function that goes on
can have waited for. 42 faults were planted in `src/taint-promises.js` and 40 noticed. The two others change no answer:
one only takes the shorter way for a single generator, and no callback waits for nothing at all. `LONGEST` (1,000
promises that are settled with one another) changes an answer: what comes out of a longer row is not known.

`taint/follow.rs` answers for a whole trace as `follow()` of `src/taint.js` does, with the steps of each piece. The rest of
the class is in `at.rs`, `events.rs`, `objects.rs`, `buffers.rs`, `calls.rs`, `made_of.rs`, `letters.rs` and `hand.rs`, and
`written.rs` reads what `JSON.stringify` wrote. `test/core-follow.test.js` compares both on traces of random programs and of
programs written for what those do not reach, `test/engine-follow.test.js` on a page in the browser.
Of the faults that can be planted in `src/taint.js` every tenth was tried on those traces and on the ones of the tests of
following: 189 of 279 showed. The 90 others were looked at one by one. 19 stood where no program came and 24 showed in
nothing that was compared; 42 of these 43 are noticed now. 35 are noticed by the programs in `test/core-follow-edges.js`,
each written for a place that `test/core-follow.test.js` counts: a program that does not get there, or ends early, fails.
The other seven belong to `doubts` and to those who watch, and their own tests notice them. One place is left that nothing
reaches: no V8 here writes the bytecode `ArrayDestructure`. 47 faults change no answer, as far as reading the code can
tell: something else asks the same again, the value cannot occur there, or only memory and time hang on it.

`taint/origins.rs` tells of each field of a text that was handed out which function put it there and which calls gave its
readings. Which texts that is done for, and what their fields are, says the host (`Asker` of `walk/host.rs`): it is asked
about each text at the moment it goes out, since an object can hold something else later. A host that answers nothing gets
what was handed out, without origins. `src/deep-fields.js` finds the fields and is not taken yet. `taint/vm.rs` knows
which values the functions of a VM made, for a lift that says which of them carry out instructions. Both were compared
with the JavaScript from before on random programs and on VMs of `bench/compile.js`. `MOST_NODES` (200,000 values behind
one field) and `MOST_LAYERS` (1,000 texts in each other) change an answer as they did there.

`taint/history.rs` keeps what happened to values and objects, and `taint/slice.rs` finds which calculations made a text or
bytes, in which order, and how each is done. It does none of them: the host does every one again with real values (`Doer`
of `walk/host.rs`, `Again` of `src/source-slice.js`), since a calculation only counts when V8 gives the recorded value
again, and no arithmetic written in Rust would show that. A host that does none gets words for why there is no answer.
`test/core-slice.test.js` compares both on random programs, on hashes and ciphers, and on the same ones inside of a VM:
every line with its step, inputs, ends of loops and decisions. `LONGEST` (200,000 calculations), `MOST_LOOPS` (50 loops in
each other at one place) and `MOST_BYTES` (12 buffers that are looked at) change an answer as they did there.

In the answers a value that is no object is told as it is. An object, and what the trace does not hold, is "not kept", and
never `undefined`, which a script can have as well.

BigInts are followed as all other values. `test/core-follow.test.js` compares programs with them in texts, keys, typed
arrays and calculations, and random ones of `test/walk-programs.js`. It needs the V8 test program of build 53 for that, and
says so when it has another one.

A pattern that `core/src/regexp.rs` does not know, such as one with `\p{…}` or with the flags `i` and `u`, goes to the host
(`Finder` of `walk/host.rs`): `src/in-core.js` lets V8 search with it. A host without JavaScript finds nothing. Then the
text stays whole: each piece of it has the sources of all of it, and such searches are counted in `refused`. A search that
takes the core too long is not passed on.

These limits change an answer. All but that of `written.rs` are the same in JavaScript. Behind each one less is told apart:

| Limit | What is no longer told apart |
| --- | --- |
| `MOST_OPEN`, 1,000,000 nodes that wait for their sources | the search stops, and `stopped` says so |
| `MOST_WRITTEN`, 1,048,576 bytes of one call | which byte came from where |
| `MOST_FILLED`, 65,536 elements that one call writes | the same for lists |
| `MOST_MOVED`, 1,000 entries that one call moves | which entry is which |
| `MOST_PARTS`, 2,000 entries of a list made of a text | which letters are in which entry |
| `MOST_FOUND`, 100,000 places in one text | the pieces of the text |
| `NESTED`, 300 pieces of texts made of pieces, and `DEEPEST`, 400 texts made of texts | the letters of the text |
| `DEEPEST` of `written.rs`, 10,000 lists in lists of one JSON text | its entries |
| `LONGEST`, 1,000 promises settled with one another, and `MOST_CHOICES`, 32 that can be the one | which promise gave the value |

`BLOCK` (100) only says how often the letters of a long row of texts are kept.

`core/src/flow/structure.rs` bounds how deep code is nested, as `src/structure.js` does: from `NESTED` levels on, what
would stand inside a condition or a loop stands behind it, and from `MOST_LEVELS` on the ways are cases. It writes cases
from 200 levels on and JavaScript from 1,000, because the stack of WASM is small.

## Not taken yet

- C1 does not use yet what only the formulas of a program need.
- `contentOf` of `src/shadow.js`: what lies in a list now, entry by entry, up to `MOST_HELD` of them.

## Where the core refuses and JavaScript does not

`core/src/regexp.rs` finds what V8 finds and is not taken from anywhere: JavaScript asks V8 itself. It is used where a
program is read with `exec()` or `match()` and where `replace` and `split` cut up a text for `taint/parts.rs`, and
`test/core-regexp.test.js` compares it with V8 on random patterns. What it does not know is refused by name: the flag
`v`, `i` together with `u`, `\p{…}`, groups with flags of their own, two groups with one name, a name with an escape, a
negated class with `i` and letters above U+007F, more than 100 groups in one another, and a search of more than 50
million steps.

Beside that only damaged traces have this: a number above 2^53, which JavaScript rounds, and an object or a text with a
number above 2^30. The core refuses them where they stand, JavaScript a few steps later or never. What V8 never writes
otherwise is refused by both.

An opcode that is once the number 21 and once the text "21" is one opcode in the core and two in JavaScript: as the key
of a handler they are the same. It was seen at a place that no VM has, where a script that uses `eval` fills its table.

## How they are compared

`test/core-walk.js` makes one number of every call of an eye on both sides, with the whole formulas and all values in
them. `test/core-decoders.test.js` compares all that the search for decoders gives, and `test/places-of-vms.test.js` holds
the other one against twelve kinds of interpreters whose steps are known.
`node bench/core-walk.js FILE` does the first for a recorded trace and prints only counts, the eye and the step of the
first difference, time and memory. The way `as for sources` also has the eyes that only `src/taint.js` asks for: `caught`,
`runsWith`, `oneOf`, `isShared`, `isAsked` and `everyRead`, and which list was passed entry by entry.

`test/core-forms.test.js` compares what only the formulas of a program need, on small programs with one form of the
language each, in four ways: everything is new; only some objects are new and some functions outside; some formulas
stay known behind a cut, some functions are cut on their own and each list is told whole; and three walks from places
in the middle, with what `statesAt` of `src/step-check.js` says of them. Its eyes
choose by the numbers in the trace, so that both sides choose the same. Of 182 faults that were planted in the Rust such
programs showed 169. The other 13, so nobody knows whether these are the same:

- Another place says it as well: the length of a list from a literal, which the trace tells again when the list gets its
  number; a scope that is made again at the same level, which PushContext forgets before; and the length that was worked
  out for a node, which is only kept to save time.
- No program of ours showed it: a filled list that counts as a table; a splice() whose count is not fixed; a read that
  fails on an object with an accessor; a function that gave something and then failed; a list of arguments of which some
  are not known; a length below zero in the recording itself; a place behind the end of what is no list; a list of an
  instruction that is written behind its end, with what a search for decoders found; pop() on a stack that an
  interpreter made for itself; and the places behind an end, while the walk throws formulas away.

`test/core-random-walks.test.js` compares random programs (`test/walk-programs.js`) in two more ways: some formulas stay
known behind a cut and some functions are set aside, with every formula or only those of some objects. It asks for what
lies in the lists that a function gets, and which values changed unseen. Of 40 faults that were planted in the
JavaScript of `keep`, `setAside`, `contentsOf`, `unseen` and `results` 36 were shown. The other four cannot change an
answer: a stretch that stays aside only takes room; the length of a list without a number is also in its names; and
`contentsOf` looks into typed arrays, but the walk knows neither names nor a length of them, so it finds nothing there,
nor would it in any other object. What a built-in function reads out of a typed array is told by neither side.

The same test lets walks begin at random places of programs with generators, async functions, scopes that closures keep,
errors and loops over names (`begin`, with what `statesAt` says of these places). Of 33 faults that were planted in the
JavaScript 28 were shown, one of them only with functions that ended without a word of the trace and lie between others
that run (`endedOf`). The other five cannot change an answer: what was set aside before only takes room; a length of
before is told again for every list; nobody asks when the registers of a waiting generator were written; a part begins
with a step, and then no function that ended is above the one that runs; and how many functions a walk left out matters
only if the same walk begins a second time, which only `parts` of `src/lift.js` does. That is not moved.

The way `with the helpers of the lift` has the first helpers of `src/lift.js` as well: `counted-from`, `unproven-numbers`
(without the places in the code that it counts), `from-input` and `possible-flows`. Both sides (`test/helped.js`,
`core/src/walk/helped.rs`) tell them everything that the walk hears and make a number of each answer.
`test/core-helped.test.js` has random programs of what these helpers have a rule for. 65 faults were planted, 47 were
shown. Not shown, so not known to be the same: what `apply` and `call` in one another hand on, a borrowed `add` on
something that is no collection, bound functions of the script that a built-in function calls, a row of flows that takes
more than one round, and what is forgotten when nobody knows where something was written.

Then came `list-ends`, `copied-lists`, `changerOf` of `moved-handlers`, and of `link-bytes` what the lift asks: `made`,
`behind`, `part` and `others`. Its views of one memory have random programs of their own. 62 faults were planted, 44 were
shown. Not shown: a list that gets its number later, the object that a borrowed method was read from, `delete` on a
list, two memories that turn out to be one, and a view that begins between two elements of the first one. That a length
is what was read before, and that a constant is counted from nothing, cannot be shown: the walk itself sees to it.

Then came `kept-formulas`, `list-changes`, and of `src/lift.js` itself `Names`, `placeName`, `unitOf` and `Rewritten`.
Both sides begin an instruction at every fourth read of an entry and ask of each value whether it stays known. Random
interpreters keep their position in every kind of place and read their program ahead, in steps of several places, in
pieces, from its end and out of a text; others change lists with every function of the language. 95 faults were
planted, 83 were shown. Not shown: that a variable is only followed when it holds a text of the code, an address that
lies before the one that was read, two registers of the same name in two functions, and what a function that has the
values of its variables from elsewhere does to the name of an object. The other six cannot change an answer, such as
`>=` for two times that are never the same.

Then came `code-literals` and `before-run`, with random lists and objects that the code spells out and random work of an
interpreter before the first instruction of its program: 91 faults, 76 shown. That is seen after 40 reads, which stand
for the beginning of the program. Not shown: an input that chose a way and turns out to be the program, and a function
that the browser itself calls. The others cannot change an answer, because V8 writes `list['1']` as `list[1]`, tells
`[...list, 1]` as two steps, or says itself that a list stands in the code. They found a fault of `list-ends` in
JavaScript, which calculated with the length of `list.length = 'ab'`.

Then came `ScopeCopies` of `src/scope-copies.js`, the scopes that one function made more than once, with random programs
whose registers are closures and that pick functions at the same place. A run is 16 reads there, and the numbers of the
functions say which are busy and which run the interpreter again. 29 faults, 27 shown. Not shown: which place counts
when functions of several scripts have one number, since these programs have no copies of functions. The other one
cannot change an answer: a function only ever runs out of a node that holds it.

`made-functions`, the functions that a handler makes while the program runs, is compared twice: the calls of it by
`test/core-helped.test.js`, and with the whole lift by `test/core-lift.test.js`, on random handlers that make functions,
hand them to the language, keep them or call them, and on 42 handlers that are written out in `test/made-bodies.js`.
What the text of the script says of a function is in `in_text.rs`, see below. 1,401 random programs had no difference; 926 of them were lifted, 891 of
those with such functions. 96 faults were planted, 76 were shown. The other 20 cannot change an answer: most of them ask
again for what another line has seen to already, such as `from` of a place and whether the instruction wrote it. That
the scope of a loop is forgotten when its next round begins is one of them: V8 writes into each such scope before a
function is made in it, except into that of a `catch`, whose value is kept apart. They found that the functions of given
values got out of step with those that run when a run of the VM ended inside of one, which is repaired in `given.rs`.
Not compared: copies of functions that have one number.

`walk/in_text.rs` reads in the text which variables a function uses from outside of itself and in which places V8 keeps
them, whether it does the same wherever it stands, and the text that makes it: `read` and `isClosed` of
`src/made-functions.js`. `test/core-in-text.test.js` compares every function of random scripts, of the handlers in
`test/made-bodies.js` and of 22 scripts that are written out. 250 random scripts with 6,284 functions had no difference;
1,233 of these functions have a text that makes them, and 118 of the variables are changed there. 96 faults were
planted, 84 were shown. The other 12 cannot change an answer: the bytecodes contradict what the fault lets through, as
with `super`, or the line asks for what cannot be, such as a function that is declared in a block and not in the function
around it. Rust differs on purpose where JavaScript reads the text in front of a method and gets it wrong (`asyncAdd`,
`[k]`, `5`), for a field with a value of its own in a pattern, for `all[map]` with a variable `map`, for a variable of the
script with the name of a built-in function, and for what `eval` made: a script without a number is the one that was run,
so it is the one with the lowest number and no other.

`vm-states`, what a VM held at every step, is compared alone by `test/core-states.test.js`: random recordings, and then
every question about every step and place. 3,000 of them had no difference. Of 40 planted faults 37 were shown; the other
three cannot change an answer. How many bytes it takes (`bytes`) is not there yet.

`walk/lift/states.rs` writes these states down while a VM is lifted: `keyOf`, `keep`, `changedBy`, `saw` and `shortens`
of `src/lift.js`. `Lifted::states` has them. `test/core-lift.test.js` compares every place with all that was written
there, and all places at eight steps: on its random programs, on the VMs of the benchmark, and on VMs whose handlers
change their lists with functions of the language, call each other and functions beside the VM (`handlersOf` of
`test/walk-programs.js`), a third of them with formulas for a few instructions only. 300 of those had no difference. Of
45 faults planted in the JavaScript 44 were shown. Not shown: that a write under a symbol which stands in the code
leaves all other places as they were, since no trace had such a write. `src/lift.js` stops making formulas when its
memory is nearly full (`isFuller`); the lift in Rust only if it is told how many. Views of it and the search through it
(`vm-view`, `vm-follow`) still need the JavaScript.

Some faults are repaired in Rust only, since the JavaScript is not repaired any more. `core/src/repairs.rs` can switch
these repairs off, and the programs that are compared with the JavaScript do that, so any other difference still shows.
`test/core-repairs.test.js` tests them switched on. Until now: what a function of the language makes of a list that holds
an input (#621), what it takes out of such a list (#637), a text that a template makes of an input (#624), `from()`,
which makes a new list (#623), a variable of the program that a made function reads, which had two places (#632), what a
function of the script makes of constants, which counted as an input (#636), and what stands behind an early `return`
that hangs on an input, which counted as said by the code: then a number that is right for the recorded input alone stood
in the program. And what functions of the language left in a list before the VM began, with its length, which nobody
knew: then no program was found, or the length was a number that is right for the recorded input alone.

Of 60 faults that were planted in these repairs and in `view/held.rs` 55 were shown. The other five change nothing that
was found: a source that is over is left out a second time by whoever reads it (two of them), what was asked before is
only kept longer for a trace that is walked again, a function of the script that gives a list is followed write by write
with or without the repair, and a scope gets its name in the program from `passes.rs` as well.

`values-before`, what variables hold before a run, is compared there as well: of 18 planted faults 16 were shown, and
the other two cannot change an answer.

`walk/cutting.rs` is the first piece of the lift itself: `Handlers`, `EachStep`, `interpreterAmong` and `withLoopAround`
of `src/lift.js`. `test/core-cutting.test.js` compares each answer of 3,300 random programs. Of 36 planted faults 35 were
shown, and the other one cannot change an answer. The loops of a dispatcher are a set there, and their order is not
compared.

BigInt values are calculated in `value/big.rs` as `calculate` of `src/shadow.js` does it, up to 16,384 bits. The random
programs of `test/walk-programs.js` have them in calculations, comparisons, lists, texts and keys: 2,750 walks in 13 ways
were the same, and all of 16 faults planted in the JavaScript were shown. Only the V8 test program of build 53 writes
them into a trace, `C1_HOOK` names it. A formula of the lift has them too, and what Rust makes of such a formula later on
is not compared.

`same-code`, which functions of two recordings are the same and which were made from a text more than once, is compared
alone by `test/core-same-code.test.js`: random functions in two recordings, with functions inside of them, loops and one
thing changed here and there. 10,000 pairs had no difference. For that the tables say which constants are functions and
have the digits of a BigInt. Of 45 planted faults 42 were shown; the other three cannot change an answer: two only save
time, and a function that has its pair already finds no other one. This found a fault in JavaScript, which took NaN,
Infinity, -Infinity and null for one constant. V8 cuts long texts off, so two functions that differ behind that count
as the same on both sides.

`one-name`, the one name that all variables with the same object get, and the names of what a run leaves behind, works on
finished steps and is compared alone by `test/core-one-name.test.js`: random steps whose objects go from variable to
variable in up to three runs. 32,000 of them had no difference, and neither had 236 lifts of random VMs, 62 of which
got new names. Of 42 planted faults 39 were shown; the other three cannot change an answer, because the entry of an
object is never the name of a variable. When two names of one object ask the same question and the recording has two
answers, JavaScript takes the one that was asked first later, and Rust the one whose formula is newer.

`walk/lift/` is the lift itself, `cut` and `lift` of `src/lift.js`: from the trace of a script to its runs, steps and
formulas. `test/core-lift.test.js` compares all of it on random programs, on programs whose handlers make functions and
on the VMs of the benchmark. Rust does not have yet:

- the walk in parts (`parts`, `part`). Nothing but a test asks for it, so it does not move

C1 does not use any of this yet: it waits for these.

`walk/call_sites.rs` and `walk/site_program.rs` are for a VM whose dispatcher no number read from memory shows: a place
that calls many functions, the number that tells which one comes next, and the list that the choice was read from. They
go through the steps with the `Reader` of `steps.rs`, as the JavaScript does with `StepCheck`, so its tables have the
names of the registers now and begin with `C1T2`. `call_sites` of `lib.rs` lists the places, the most used first, and
`lift_at_call` lifts at one of them, which is the kind `calls` of `src/lift.js`.

`Whole` of `walk/whole.rs` has both for one question: `call_sites` lists the places once and keeps them, `lift_at_call`
lifts at one of them, counted from 0. No tables from outside are needed: `walk/step_programs.rs` makes them from the
bytecodes of the question, as `Program` of `src/step-check.js` does, without the flags `SCOPED` and `CALLS`, which only
the JavaScript asks for. `most` ends this search too, and the host is asked every 262,144 steps. The trace is read into
memory as a whole for it, because this reader looks back and ahead. `test/core-calls.test.js` compares the bytecodes of
both, list by list, on random functions and on one script with 167 kinds of bytecode. Of 77 planted faults 64 showed. The
other 13 cannot change an answer: 11 are about which registers a bytecode reads or writes, which the core does not ask,
one about a kind that waits for nothing anyway, and one about a list that the test takes from somewhere else.

What is said of a script without a VM: `view/call_sites.rs` has these places as JSON and as a sentence,
`view/most_read.rs` what was read by number most, and `Whole::unwatched` which functions ran without being watched, in the
order in which they first did. `mostRead` of `src/most-read.js` reads the values alone and counts what a bytecode or a
function for pieces of texts reads. Rust goes through the trace with formulas and counts the same, so it leaves out what
`list.map(f)` and `list.at(n)` read, which `mostReadFollowed`, the way back in JavaScript, counts. Of 31 planted faults 28
showed in 124 answers on 62 scripts. The others: a letter read without a number, `text.at()`, and a
name of the page in the sentence have a test of their own now, and how often one address was read is only asked for reads
that are taken back.

`view/same_handlers.rs` says which handler of one VM is which one of another, from the texts that a book of names keeps.
3,000 random pairs of VMs are the same, and all of 16 planted faults showed.

`test/core-calls.test.js` compares the places and the whole lifts on the seven VMs that read their program bit by bit
and on two kinds of random interpreters. 933 random ones had no difference; about 440 of them had a position and about
140 were lifted. Of 95 planted faults 90 were shown. Two of the others cannot change an answer: two ways to count that
find the same number of functions tell them apart in the same way, and too few known positions never have enough that
fit. Not shown: that the positions that fit are held against all calls and not only those with a known position, that
something is asked when what is called is no function, and that only the function with the loop moves a position in a
register.

Not taken: the limit of `doingLikeOne`, which ends the search after some time and says so.

`core/src/verdict` takes `src/is-vm.js`, `src/against.js`, `src/ordinary-picks.js`, and `signs` and `sameProgram` of
`src/detect.js`: whether a place that picks code by numbers is the dispatcher of a VM. `test/core-verdict.test.js`
compares both on random VMs, on code that only looks like one, and on lifts that were changed at random. A text of a
formula that is too large to be read is told by the number of the formula there, so nothing is written out. C1 does not
use it yet.

`Signs::said` is the record that isVm() gives. The second recording has to be lifted with the same `Formulas`, since
opcodes are compared by their numbers there. `test/core-two-recordings.test.js` compares what two recordings say.
Of 23 faults in the JavaScript it shows 22. The other one, `>` for `>=` at half of the opcodes, was seen only
with twice as many programs, for which the test has no time.

`core/src/verdict/after.rs` and `comparison.rs` take `memoryAfter` and `recorded` of `src/recorded-result.js`: what lies
in each place when a run is over, and the JavaScript that compares it with what a decompiled program gives. Running that
JavaScript stays with the host. `test/core-left.test.js` compares both. Of 292 small faults in the JavaScript about 260
show there. The rest are guards that change nothing, the limit of 50,000 values, and a list whose length nobody told.

`core/src/verdict/peel.rs` takes `src/peel.js` and `src/turns.js`: the program of a VM as a script that runs by itself.
Two things differ on purpose. A BigInt is written with its `n`, and a name such as `007` in quotes (#625, #626).
`test/core-script.test.js` compares the rest, with programs that are given bytes, maps, long texts and functions. 134 of
147 small faults in the JavaScript show there.
Lists that show the same bytes are no part of the JavaScript: a program gets one buffer with its lists and DataViews on
it (`in_buffer`), and `core/src/same_bytes.rs` says which entries share bytes. What a run found there when it began
(`core/src/instructions/beginning.rs`) and what lies there at its end (`after.rs`) go by bytes as well.
`test/buffers-in-programs.test.js` runs such scripts. Which bytes a DataView wrote is not known, so the whole buffer
counts as written then, and a program that reads on there is tried with no other input.

`core/src/source` reads the text of scripts, which C1 does with the parser of prettier (acorn) today, and takes
`src/scopes.js`: which variable each name means. The nodes have the names of ESTree. A group of `&&` that stands in
brackets is kept as it was written, so `src/regroup.js` is not needed. `test/core-source.test.js` compares both on our
own scripts, on 12,000 random ones of which about a third is right, and with `C1_SCRIPTS=<folder>` on others: of the
10,984 test files of V8 all have the same tree. What differs on purpose:

- `0x1000000000000081` gets the number that V8 makes of it. acorn adds up what was rounded digit by digit.
- A module has no variable `await`.
- `type` in `import … with { type: 'json' }` is no variable.
- What stands in a regular expression is not checked, so it takes one that only a newer V8 knows.
- It reads 30,000 brackets in each other, and acorn about 700.

Of 1,130 small faults in the Rust 894 show with right scripts alone. Nothing uses it yet.

`core/src/trial/source.rs` and `inputs.rs` take `src/trial-source.js`, `src/count-steps.js`, `src/takes-memory.js` and
`src/trial-inputs.js`: how another input is put into a script, which inputs are tried, and whether code makes something
that takes much memory. Rust reads the scripts with `core/src/source`. `test/core-trial.test.js` compares both on random
scripts, 50,000 of them so far. Running a script stays with the host.

`core/src/trial/entry.rs` takes `src/trial-entry.js`: which function of a script another input can go into, and which
places of the program get it. It walks through the trace once more with `core/src/walk/came_in.rs`, which keeps for each
value where it came from. Places come in as a lift names them, so nothing of the decompiler is needed here.
`test/core-entry.test.js` compares both on random scripts that bring an input to their VM in many ways. All calls in the
tests of the trial were compared as well: 1,860 are the same, and 3 have a VM that Rust cannot lift yet, one that
dispatches by calls.

`core/src/trial/new_inputs.rs`, `script.rs` and `page.rs` take `src/trial.js` and `src/trial-page.js`: the whole trial
with other inputs. The core runs no script. A part that needs an answer ends with the script that has to run
(`asks.rs`), and is begun again when the answer is there. `test/core-tried.test.js` hands the answers of the JavaScript
to Rust, which has to ask for the same scripts, letter for letter, and to come to the same result: 150 random scripts and
1,912 trials of the other tests are the same. The JavaScript does a trial twice when its program differs, because it
takes the same function for another one. Rust does not.

`core/src/trial/on_recorded.rs` takes the second half of `src/recorded-result.js`: whether a program gives what was
recorded when it runs with the recorded input. 1,927 such runs of the tests are the same.

`core/src/trial/choice.rs` and `reading.rs` take `src/candidates.js`: which place of a script is its VM, and in which
words the reader is told how sure that is. Whoever has the trace gives it the lifts, the programs (`for_choice` of
`decompile/taken.rs`) and the answers of V8 (`Parts`). 1,888 choices of the tests are the same. Missing are places that only look like a dispatcher by what they call, `doingLikeOne` of
`src/call-sites.js`, and lifts that ended early. `test/core-choice.test.js` compares both.

`core/src/trial/more_ways.rs` takes `src/more-ways.js`: the script runs again with inputs that led somewhere new, and the
ways of all of them belong to one program. `test/core-more-ways.test.js` compares both.

`core/src/walk/who_put.rs` says who put a value into an object of a VM when none of its instructions did. It walks
through the trace once more with plain values and answers all questions together (`questions` takes them from the states
of a lift). Entries of lists are kept for all lists, because `splice` hands them on, and names only for the objects that
are asked about. `test/core-who-put.test.js` has scripts whose right answer was set by hand, and holds every read of
random programs and every question of the VMs of the benchmark against a walk that knows nothing of it,
`test/link-judge.js`. It differs from `src/who-put.js` on purpose:

- It counts single steps. `src/who-put.js` counts rows of them, and can answer with a read of the next step of the VM.
- An object that was first seen after an unknown call was not changed by it.
- A name of a list, such as `list.top = 1`, does not make it longer. Who sets `length` is known, and in an object that
  is no list that changes no other field.
- What `splice` takes out of a list that something unknown changed stays uncertain in the new list.
- `f(...list)` gives a function of the language the entries, so these can be changed, and not the list.
- What a function of the language changed is uncertain again when it called a function of the script meanwhile.
- A step can have found several values in one place. One that no bytecode read does not hide the others.
- What `Proxy.revocable` was given is uncertain from then on, as with `new Proxy`.

`core/src/taint/around.rs` says what the code around a VM sent of what the VM gave it, from the lift that is in memory.
`told` writes it as `src/purpose.js` and `src/vm-verbs.js` read it, with what the host says when it stopped the walk.
`test/core-around.test.js` has scripts that send what the VM gave them or something else, each with what it has to say.
The V8 test program has no cookies and no requests, so which names count as those is only tested by themselves.

What `core/src/taint` says differently from `src/taint.js`, because it was repaired after the move.
`test/core-sources.test.js` has a case for each, and the comparing tests leave such programs out (`isSameInBoth` of
`test/core-follow.js`) or accept that Rust says more (`saysMore`):

- An object that a reading chose stays one that it chose, whatever way it goes before something is written into it.
- `Object.defineProperty(o, 'a', { enumerable: false })` leaves the value as it is.
- `NaN` and `Infinity` are constants, as long as the page has not put something else there.
- How long a buffer is, and a copy of it, hangs on the reading that said so.
- What the function of `Array.from(text, f)` was told last hangs on how long the text or the list is.
- The place that `replace()` tells its function hangs on the letters before it and on what was found, of a pattern on
  the first letter.
- `BigInt()`, `BigInt.asIntN()` and `BigInt.asUintN()` pass on what they are given and are no sources.
- `f(...a, b)`, `new F(...a, b)` and `list.push(...a, b)` are calls like any other. Of a list of which each entry is known,
  the function got the entries.
- `taint/slice.rs`: a call that changes a list and gives a value, such as `const a = l.shift()`, is made once and not twice.

## What C1 shows of a program

`core/src/view/listing.rs` takes `listingRows` and `valueText` of `src/vm-listing.js`, `opcodes.rs` its `opcodeRows` with
`opcodeTable` of `src/operands.js`, `blocks.rs` `src/vm-blocks.js`, `purpose.rs` `src/purpose.js` with the groups of
`src/engine.js`, `verdicts.rs` `src/verdicts.js`, and `code.rs` gives what `decompile()` does without its formulas. Each
answers as JSON with the fields of the JavaScript in their order. The value of a parameter is there as `valueText()`
writes it, because JSON has no word for an object of the page. `src/vm-verbs.js` and `src/vm-desk.js` make rows and
texts of that.

`shapes.rs` takes `shapesOf` of `src/same-handlers.js`: what each handler does, as a text that another build of the VM
has too. The names that people gave handlers hang on these texts in the store, so they are compared letter for letter.

`inside.rs` is for whoever holds a VM against known answers, which are `bench/benchmark` and `bench/language`: the steps,
the listing with its ways as code, and the values that the program began with, and apart from that the formulas of each
opcode. `bench/benchmark/inside.js` reads it.

`test/core-shown.test.js` compares all of them for up to three runs of random programs, each with handlers that were made
on the way, objects of the browser and a second recording that says something else. Two things are other than in
JavaScript: a long text is never cut between the two halves of a letter, and the name of a register is searched as it is
and not as a pattern.

`like` of `core/src/walk/whole.rs` lifts a second recording of a VM with the names of the first, as `like` of
`src/lift.js` asks it. `test/core-like.test.js` compares that lift, what it says of the formulas and the code that both
give, on random programs and the benchmark with two inputs each. Lists that remember what was decoded are searched in the
second recording itself; JavaScript takes the numbers of the first one, which name other objects there.
