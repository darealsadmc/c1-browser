# Measuring the VM analysis

`npm run benchmark` runs the automatic analysis over VMs whose answers are known and prints a table. Nothing is told to the analysis:
it gets a script, a second one of the same VM with other input, and does what `c1 vm SCRIPT --against OTHER` does.

    npm run benchmark -- own                      one part: own, eval, forms, builds, random, others, known, blind; or a case such as hard/3
    npm run benchmark -- --json now.json          writes the numbers down
    npm run benchmark -- --against bench/benchmark/kept.json    which numbers got better or worse; ends with 1 if one got worse
    npm run benchmark -- --export FOLDER          scripts and known answers as files, to measure another tool with them
    npm run benchmark -- hard/3 --wrong           examples of what was wrong or not known
    npm run benchmark:check                       the quick cases that work: did a number fall? For each merge
    npm run benchmark:sizes                       what breaks first when a VM gets larger, see below
    npm run benchmark:versions                    what survives the next version of a VM, see below

It needs the V8 test program (`C1_HOOK`). Two analyses run at once, each with at most 1.2 GB and one minute; `own`, `random` and `others`
take about half a minute each, `known` takes longer because nearly everything in it runs into a limit.
A case ends after 60 s of computing. Other work on the computer does not change that. On the clock it has 5 minutes.

## What is counted

**The score never uses what the analysis says about itself.** Its `explained` and its verdicts are not read, apart from one thing: where it
says that it does not know, that is counted as not known and not as wrong.

| Column | Meaning |
|---|---|
| dispatcher | `right`: 95% of the steps it cut out begin at true instructions with the true opcode, and cover 95% of those that ran. `partly`: half and a third. `none`: nothing was cut out |
| program | instructions it has, of all in the program. `+4`: addresses it has that are none |
| right | the formula gives what the instruction gives, on recorded registers and on changed ones |
| partly | the same where it answers, but for some registers it says that this way never ran |
| wrong | another result at least once, without saying that it does not know. **Worse than not knowing** |
| unknown (ran) | not explained or not found; in brackets those that one of the inputs does run. The rest is code that no input reaches |
| not comp. | it explains the instruction in names that cannot be matched with the known answer, so this is no success |
| decompiled | answers of the decompiled program for the recorded input, the second one and others: right, wrong, `?` where it stops or does not run |
| new inputs | up to 14 inputs that are in no recording, apart by whether they stay on ways that the recording took |
| stay with 1/2/5 rec. | how many of them would, if the ways of one, two or five recordings were known |

**Two numbers for new inputs.** A program that only knows the ways it has seen has to stop on others. So "right among the inputs that stay
on recorded ways" tells how good the analysis is, and "how many inputs stay" tells how much one recording is worth. Which inputs stay is
worked out by running the known answers, not by whether the decompiled program stopped. The share for two and five recordings is a limit
that could be reached: the analysis takes its ways from the first recording only.

**A formula is right only for registers nobody recorded.** Each instruction is carried out by the known answer and by the listing on the same
registers: those of real runs, four changed copies of each, and copies in which the registers of this instruction get values that tell close
formulas apart: equal ones, neighbours, both signs, no common bits, the constants of the formula. A formula that only fits the recorded values
fails there.

**How surely "right" is right.** `test/benchmark-close-formulas.test.js` makes formulas at random and one place of each wrong on purpose. Whether
the two really differ is decided by thousands of random registers, without the benchmark. Found out, of 1,500 for each number:

| Recorded states | Before issue 294 | Now, the same formulas | Now, other formulas |
|---|---|---|---|
| three | 90.7% | 99.3% | 99.5% |
| one: 3, 4, 9 | 81.5% | 99.1% | 99.5% |
| one: 0, 0, 0 | 77.2% | 99.3% | 99.6% |

Neither of the two seeds played a part in the repair. What still gets through:

- Mostly comparisons with a constant that very few numbers tell apart, such as `(8 + r2) < 100` for `(9 + r2) < 100`.
- What differs only for another kind of value, such as `==` for `===` between two numbers: a register keeps the kind that it had.
- These formulas have numbers only. For lists, texts and answers there are eight single cases in the test and no share.

**The known answers are tested themselves.** `test/benchmark.test.js` runs them as a machine of their own, and they have to give what the
script gives, for all inputs. It also gives the scorer wrong formulas, which it has to find.

## The cases

| Part | Level | What |
|---|---|---|
| own | 1 to 3 | `bench/compile.js`: shuffled opcodes; merged opcodes and junk; a program in a text |
| own | 4 | programs with functions of their own. Only results are known, no single instructions |
| own | 5, 6 | `bench/hard-vm.js` with a rolling key; a VM inside a VM |
| own | 5 | `bench/boxed-vm.js`: each handler stands in a box with other things and is taken out by a function; 50 instructions a call |
| eval | 5 | `bench/eval-vm.js`, ours: the machine is made with `eval` behind another number of empty lines each time, makes its handlers with direct `eval`, some anew before each run with other names, and works out the key of its program from its own source |
| forms | 1 | `bench/forms.js`: one small program behind 16 ways of picking the handler: a list, names, boxes, classes, a Map, a handler that gives the next one and others |
| builds | 1 | `bench/builds.js`: the same small program in 13 interpreters that are built in different ways: a tree, linked instructions, woven functions, a generator and others. See VM-MAP.md |
| random | 2, 3 | functions made at random, with 0, 2, 4 and 8 places where the input decides |
| others | 4, 6 | js-virtualizer, plain and behind js-confuser |
| others | 5 to 7 | js-confuser-vm with light, middle and strong settings: registers in one list, a table of handlers |
| others | 3, 4 | js-vm-guard, plain and with its program packed: a stack, instructions that are lists, variables by name |
| others | 5 | KrakVM: registers, every byte mixed with a rolling key, handlers that the program itself brings as text for `eval` |
| known | 7, 8 | `bench/blind`, the first blind VM: written before its author had read the lifter; alone, and with another VM inside. Its formulas were read since, see below |

The known programs of `own` have hardly any choices, so all new inputs stay on recorded ways there. `random` exists because of that.

**A second blind VM**, the part `blind`, is of another kind and not in this repository yet, so that nobody can suit the analysis to it. Only its results are
here. Its file has the SHA-256 `e1db1a679ec9a39fe6efcdc9036a0c3250ac094455203519c63cee1fbfbff74d`; when the first one is read, it is added,
and shows whether the repairs hold for more than the VM they were made for.

**The first blind VM is not blind any more**, since 2026-12-29, 03:31 (+01:00). The worker vm, who writes the lifter, printed the formulas
and the made code of `blind/checksum`, `blind/cipher` and `blind/answers` from traces of its own, to find out why they were not read. Its
source files were not opened, but formulas show how a VM is built as well as the source does. So all of `bench/blind`, with `blind-nested`, which
holds the same VM, counts as known, and so its part is called. The cases keep their names, `blind/checksum`, because issues and commits go
by them. `first.json` keeps the old name of the part as well: it holds the one result that was blind.

- Blind is only its first result, on 7985577: 0 of 2,841 instructions, no answer.
- Everything later is not, that of d23cb41 included. At least e88ac40, a0204c9 and e09d21e were made with a look at it, and later 050c3c0.
  Its good numbers say that the repairs work there, not that they work for a VM that nobody has seen.
- On the same evening a debug print of the worker who repaired the lifter showed fragments of conditions of `blind/checksum` once more, so
  this program is not fully blind and its number says no more than that of any known one.
- Only the second blind VM can still say that. The worker vm has seen none of its code, trace or formulas, only results and one message
  of an error.
- From now on nobody who changes the lifter prints formulas or code of a blind program, also not from a trace. The benchmark gives numbers.
  Faults are looked for with programs of our own.

Limits: time and memory depend on the computer, and on a busy one a case can run into the minute that it did not need before. The known
answers of js-virtualizer hold only the instructions that one of the inputs reaches, since the tool does not list them. For js-confuser-vm
the places and opcodes of instructions are compared, but not what they do.

## Size

`npm run benchmark:sizes` makes one easy VM larger in one direction at a time and says what breaks first: the size of the trace, time,
memory or the analysis. Each size comes in five forms: the program as a list, a typed array, a text, base64 that the script decodes first,
and packed. A quarter of the program is in a loop, spread over its whole length; the rest never runs. The limits are one minute, 1.2 GB of
objects and 1.5 GB in all. `size-kept.json` has the numbers, and `--json` and `--against` work as above.

Measured on the state of 559ab68. A number is the seconds it took, with all instructions that ran and all three answers right. Words say what
broke first:

| Size | Trace | list | typed array | text | base64 | packed |
|---|---|---|---|---|---|---|
| small: 1,000 numbers, 20 opcodes, 10,000 steps | 1 MB | 9 | 12 | 12 | 14 | 10 |
| program of 20,000 | 1 to 3 MB | 28 | 31 | 35 | 54 | 50 |
| program of 300,000 | 1 MB; base64 39, packed 25 | **time**: decompiling | **time**: decompiling | **time**: decompiling | **analysis**: no dispatcher | **time**: finding and lifting |
| 100 opcodes | 1 MB | 9 | 14 | 14 | 11 | 11 |
| 250 opcodes | 1 MB | 18 | 11 | 16 | 17 | 18 |
| 1 million steps | 91 to 101 MB | **time**: finding and lifting | the same | the same | the same | the same |
| 20 million steps | none | **time**: writing the trace | the same | the same | the same | the same |
| 20,000 numbers, 100 opcodes, 1 million steps | 99 to 105 MB | **time**: finding and lifting | the same | **trace size**: cut at 100 MB | **time**: finding and lifting | the same |
| 300,000 numbers, 250 opcodes, 20 million steps | none | **time**: writing the trace | the same | the same | the same | the same |

- **The number of opcodes breaks nothing**, and neither does the form of the program up to 20,000 numbers. Before 5f4f001 no text of that length
  was found.
- **Steps break first.** Each takes about 100 bytes of trace, so a million of them filled the 100 MB that a script of a file could write then, and are
  more than a minute of work. The rest of a longer trace is missing. `c1 vm` says so since 20cf0a4. Since #437 a trace may be as
  long as there is room for, see src/trace-room.js.
- **Then the length of the program**, although only a quarter of it can run and few steps do: 20,000 numbers take three times as long
  as 1,000.
- **Memory never broke first.** It stayed under 360 MB in all that got to the end; the others ran out of time before.

Other work ran on the computer at the same time, so the seconds are higher than on a quiet one.

## The quick check

`npm run benchmark:check` runs 26 quick cases that work and 5 that do not work yet. It compares every number
with `bench/benchmark/kept.json`, ends with 1 if one fell and says which. Time and memory are not judged, because a busy computer is slow
without anybody's mistake. Who makes a number better writes the new ones down: `npm run benchmark -- --json bench/benchmark/kept.json`.

To see that it notices something, a mistake was planted in a copy: `>>>` read as `>>`. Within one run the check named
plain/fnv1a, text/crc32, nested/fnv1a and random-2/2 with wrong formulas and wrong answers, and ended with 1.

A mistake in the table of calculations agrees with itself: with `(a >>> b) | 0` in it every formula, every answer and the state stay the
same. So each quick case is traced once more with every value that V8 had, and `values odd` counts what came out differently here. It has to
be 0. With that mistake plain/fnv1a and nested/fnv1a have 1; the other cases tried never shift a number that large.

What the analysis says about itself is compared too, but not counted as right: `says1 state`, `explained`, `known` opcodes, `assumed`, and how
many other inputs gave the `same`. The digit is the layer.

### Recordings of real pages

    c1 vm SESSION:SCRIPT --keep data/traces/NAME.c1rec                      a trace with every step
    npm run benchmark:saved -- data/traces --json data/traces.json          what the analysis says about each of them
    npm run benchmark:saved -- data/traces --against data/traces.json       what changed since; ends with 1 if a number fell

`SESSION:SCRIPT` can stand there as well; it is replayed in the browser each time. A recording that was read before and is not there now is
named. `code: another text` means that the program changed although no count did.

- Nobody knows the right answers there. A number that fell is a question, and one that did not fall is no proof.
- `odd` counts only the values and jumps that a usual trace holds. A wrong `^` in the table is not seen there, only by the quick check.
- The numbers name recordings of real pages, so they belong into `data/`, which is never committed.

**Wrong without doubt** is a number of its own, over all cases: formulas and answers that are wrong and were given like right ones. It has to
be 0. Only stopping or showing no program is a doubt; a remark beside a wrong answer is none. As long as the number is not 0, every run names
the cases, those that did not run with the count from `kept.json`. One that is not known yet is called NEW, and the check ends with 1. It is 0 since
2026-12-30. Until then it was 56, all in the second blind VM: a loop of its script was taken for the VM. C1 finds no program there now and
says so, which is right and still leaves 657 of its instructions unread.

**Does not run** is counted beside it: the decompiled program threw an error or did not end. It has to be 0 as well, but everybody sees this
fault, so a new one is named and does not fail the check by itself. Until 2026-12-29 these counted as wrong; none was among them.

## The next version of a VM

`npm run benchmark:versions` protects the same program twice, with other opcodes, another order of the handlers and other names for all
variables. Somebody has named the opcodes and the lines of version A. How many of these names come to the right place in version B?

- **by number**: opcode 12 keeps the name it had. That is what happens to notes that nobody carries over.
- **by formula**: an opcode gets the name of the one with the same formula, without the names of the interpreter's variables. First all
  constants have to be equal, then they may differ, because junk code gets new ones each time. If two opcodes of one version do the same,
  neither is carried over.
- **lines**: the instructions that ran, lined up by the opcodes that were found by formula.

| VM | Opcodes by number | Opcodes by formula | Lines |
|---|---|---|---|
| plain/fnv1a | 0 of 11, 6 wrong | 11 of 11 | 18 of 18 |
| plain/sort | 1 of 14, 7 wrong | 14 of 14 | 33 of 33 |
| plain/tea | 0 of 11, 6 wrong | 11 of 11 | 52 of 52 |
| text/crc32 | 0 of 12, 6 wrong | 12 of 12 | 40 of 40 |
| merged/fnv1a, with junk | 2 of 9, 2 wrong | 7 of 9 | not compared |
| merged/sort, with junk | 1 of 11, 5 wrong | 9 of 11 | not compared |
| random/1, random/2 | 1 of 37, 17 wrong | 37 of 37 | 173 of 173 |
| hard | 0 of 13 | 13 of 13 | 80 of 80 |
| js-virtualizer, then behind js-confuser: gcd, fnv | 22 of 22 | 21 of 22 | 44 of 47 |
| blind/checksum | 0 of 23, 1 wrong | 6 of 23, **2 wrong** | not compared |

js-virtualizer keeps its opcodes there, only its interpreter is rewritten, so the numbers are right as well. In the blind VM the dispatcher is
not the right one, and what is compared are pieces of handlers.

This is a measurement and no feature yet: C1 has no command that carries notes from one version to the next. `carriedByFormula` in
`bench/benchmark/versions.js` is small enough to become one.

## The map of the language

Every VM in a page is built from the same finite set of operations: the bytecodes of V8 and the functions of the language. `npm run
benchmark:language` gives each of them a small example, puts it as an instruction into a VM of ours (`bench/language`) and sends that through
the hook, the reader, the formulas and the decompiled code. The marks:

- **exact**: the decompiled program answers inputs that nobody recorded. Where an input takes a way that was not recorded the program stops;
  that does not count against the operation as long as another new input was answered.
- **value only**: it gives what was recorded, and says so.
- **not handled**: there is no program, or it stops or fails at this place.
- **wrong**: it gives another answer and does not say so. That is a fault of its own.
- **not tried**: there is no example for it yet.

The lists of names are read from the build, and a mark holds for this build and the place where it was seen only. A function with several names
is there once. `-- --check` ends with 1 when a mark is lower than in `bench/language/kept.json`; after a new version of the browser it also
says what is new and what is gone.

<!-- map of the language -->

Chromium 159.1.101.0, Brave 1.101.67, V8 15.9.128.73, C1 ac16403, V8 flags `--no-sparkplug --no-maglev --no-turbofan --no-flush-bytecode --no-enable-lazy-source-positions`.
Seen in: interpreter. Nothing is known yet for: optimised, after a deopt, inside a builtin, WASM bridge, browser API, worker.
Not in the table: 14 bytecodes that are prefixes, breakpoints or faults, which no code of a page is made of.
Nor these, which belong to experiments of V8 that are off: ArrayDestructure, ForOfNext, GetPrivateField, SetPrivateField.
Not tried, because the V8 test program runs no module (#459): LdaModuleVariable, StaModuleVariable.
Not tried, because Node 26.7.0 does not have it, and the decompiled program runs there: Math.sumPrecise, Intl.v8BreakIterator, Iterator.zip, Iterator.zipKeyed, Intl.v8BreakIterator.supportedLocalesOf, Iterator.prototype.join, Iterator.prototype.includes, Intl.v8BreakIterator.prototype.resolvedOptions, get Intl.v8BreakIterator.prototype.adoptText, get Intl.v8BreakIterator.prototype.first, get Intl.v8BreakIterator.prototype.next, get Intl.v8BreakIterator.prototype.current, get Intl.v8BreakIterator.prototype.breakType.

| In the interpreter | There | Exact | Value only | Not handled | Wrong | Not tried |
|---|---|---|---|---|---|---|
| Bytecodes that code of a page can reach | 199 | 151 | 1 | 44 | 0 | 3 |
| Functions | 959 | 775 | 0 | 171 | 0 | 13 |
| Object | 36 | 23 | 0 | 13 | 0 | 0 |
| Function | 11 | 5 | 0 | 6 | 0 | 0 |
| Array | 44 | 22 | 0 | 22 | 0 | 0 |
| Number | 11 | 11 | 0 | 0 | 0 | 0 |
| parseFloat | 1 | 1 | 0 | 0 | 0 | 0 |
| parseInt | 1 | 1 | 0 | 0 | 0 | 0 |
| Boolean | 3 | 3 | 0 | 0 | 0 | 0 |
| String | 53 | 52 | 0 | 1 | 0 | 0 |
| Symbol | 7 | 7 | 0 | 0 | 0 | 0 |
| Date | 51 | 51 | 0 | 0 | 0 | 0 |
| Promise | 13 | 6 | 0 | 7 | 0 | 0 |
| RegExp | 60 | 60 | 0 | 0 | 0 | 0 |
| Error | 4 | 4 | 0 | 0 | 0 | 0 |
| AggregateError | 1 | 1 | 0 | 0 | 0 | 0 |
| EvalError | 1 | 1 | 0 | 0 | 0 | 0 |
| RangeError | 1 | 1 | 0 | 0 | 0 | 0 |
| ReferenceError | 1 | 1 | 0 | 0 | 0 | 0 |
| SyntaxError | 1 | 1 | 0 | 0 | 0 | 0 |
| TypeError | 1 | 1 | 0 | 0 | 0 | 0 |
| URIError | 1 | 1 | 0 | 0 | 0 | 0 |
| SuppressedError | 1 | 1 | 0 | 0 | 0 | 0 |
| ArrayBuffer | 11 | 11 | 0 | 0 | 0 | 0 |
| Uint8Array | 7 | 4 | 0 | 3 | 0 | 0 |
| Int8Array | 1 | 0 | 0 | 1 | 0 | 0 |
| Uint16Array | 1 | 0 | 0 | 1 | 0 | 0 |
| Int16Array | 1 | 0 | 0 | 1 | 0 | 0 |
| Uint32Array | 1 | 0 | 0 | 1 | 0 | 0 |
| Int32Array | 1 | 0 | 0 | 1 | 0 | 0 |
| BigUint64Array | 1 | 1 | 0 | 0 | 0 | 0 |
| BigInt64Array | 1 | 1 | 0 | 0 | 0 | 0 |
| Uint8ClampedArray | 1 | 1 | 0 | 0 | 0 | 0 |
| Float32Array | 1 | 0 | 0 | 1 | 0 | 0 |
| Float64Array | 1 | 0 | 0 | 1 | 0 | 0 |
| Float16Array | 1 | 0 | 0 | 1 | 0 | 0 |
| DataView | 26 | 26 | 0 | 0 | 0 | 0 |
| Map | 15 | 2 | 0 | 13 | 0 | 0 |
| BigInt | 6 | 5 | 0 | 1 | 0 | 0 |
| Set | 17 | 5 | 0 | 12 | 0 | 0 |
| Iterator | 22 | 10 | 0 | 8 | 0 | 4 |
| WeakMap | 7 | 7 | 0 | 0 | 0 | 0 |
| WeakSet | 4 | 4 | 0 | 0 | 0 | 0 |
| Proxy | 2 | 0 | 0 | 2 | 0 | 0 |
| FinalizationRegistry | 3 | 3 | 0 | 0 | 0 | 0 |
| WeakRef | 2 | 2 | 0 | 0 | 0 | 0 |
| DisposableStack | 7 | 0 | 0 | 7 | 0 | 0 |
| AsyncDisposableStack | 7 | 0 | 0 | 7 | 0 | 0 |
| decodeURI | 1 | 1 | 0 | 0 | 0 | 0 |
| decodeURIComponent | 1 | 1 | 0 | 0 | 0 | 0 |
| encodeURI | 1 | 1 | 0 | 0 | 0 | 0 |
| encodeURIComponent | 1 | 1 | 0 | 0 | 0 | 0 |
| escape | 1 | 1 | 0 | 0 | 0 | 0 |
| unescape | 1 | 1 | 0 | 0 | 0 | 0 |
| eval | 1 | 0 | 0 | 1 | 0 | 0 |
| isFinite | 1 | 1 | 0 | 0 | 0 | 0 |
| isNaN | 1 | 1 | 0 | 0 | 0 | 0 |
| SharedArrayBuffer | 7 | 7 | 0 | 0 | 0 | 0 |
| JSON | 4 | 3 | 0 | 1 | 0 | 0 |
| Math | 37 | 36 | 0 | 0 | 0 | 1 |
| Intl | 79 | 69 | 0 | 2 | 0 | 8 |
| Atomics | 14 | 14 | 0 | 0 | 0 | 0 |
| Reflect | 13 | 8 | 0 | 5 | 0 | 0 |
| console | 23 | 21 | 0 | 2 | 0 | 0 |
| Temporal | 232 | 224 | 0 | 8 | 0 | 0 |
| WebAssembly | 34 | 25 | 0 | 9 | 0 | 0 |
| TypedArray | 39 | 18 | 0 | 21 | 0 | 0 |
| GeneratorFunction | 1 | 0 | 0 | 1 | 0 | 0 |
| AsyncFunction | 1 | 0 | 0 | 1 | 0 | 0 |
| AsyncGeneratorFunction | 1 | 0 | 0 | 1 | 0 | 0 |
| ArrayIterator | 1 | 0 | 0 | 1 | 0 | 0 |
| StringIterator | 1 | 1 | 0 | 0 | 0 | 0 |
| MapIterator | 1 | 1 | 0 | 0 | 0 | 0 |
| SetIterator | 1 | 1 | 0 | 0 | 0 | 0 |
| RegExpStringIterator | 1 | 1 | 0 | 0 | 0 | 0 |
| IteratorHelper | 2 | 0 | 0 | 2 | 0 | 0 |
| WrapForValidIterator | 2 | 2 | 0 | 0 | 0 | 0 |
| Generator | 3 | 0 | 0 | 3 | 0 | 0 |
| AsyncGenerator | 3 | 0 | 0 | 3 | 0 | 0 |
| all other functions | 0 | 0 | 0 | 0 | 0 | 0 |

<!-- end of the map -->

What the first map shows, for the interpreter only:

- **Wrong:** the 11 functions have one kind of fault, a length, a size or a first element of something just made from the input, which becomes
  the recorded number (issue 274). The bytecode is `CreateEvalContext`: code that is made out of the input (issue 276).
- **Not handled:** that is what C1 says itself, it gives no answer there. The most frequent reasons are a function of the script's own inside an
  instruction, a call that gets such a function (`map`, `filter`, `find`), and a list from outside that a function of the language reads whole.
- **Not tried** is most of the functions, `Intl` and `Temporal` with it. Nothing is said about them.

## Random instructions

The map above tries one part of the language at a time. `npm run benchmark:mixed` puts up to five statements at random into one instruction of
a small VM and compares the decompiled program with the script, for the recorded input and five others. Each number it prints makes the same
instruction again: `node bench/mixed/index.js =4021`. A wrong one is made smaller as long as it stays wrong, and the command ends with 1.

| 2026-12-31 | Tried | Right | Right but doubted | Not known | Wrong |
|---|---|---|---|---|---|
| with #480 and #482 repaired | 106 | 57 | 29 | 20 | 0 |
| with #485 repaired too | 111 | 88 | 2 | 21 | 0 |

Before #480 and #482 were repaired, one to three programs in each run were wrong. The runs take other instructions each time and as many as fit
in the seconds given, so two rows are not about the same ones. Five inputs do not prove a program: "right" means none of them showed a fault.

## The next version of an ordinary script

`node bench/benchmark/libraries.js OLD.js NEW.js [--others]` asks how many names `compare_code` brings over. Two published versions of a library
are read. Every variable of the newer one first loses its name and gets one that says nothing (`$0`, `$1` ..., not in the order of the script).
Then the functions are paired and the names carried over, and the names that the authors wrote in the newer version are the known answers.

- **Functions, same name**: of the pairs that were found, how many have the same name in both versions. A pair without it can be right all the
  same: the authors rename functions too (`has` became `hasOwn` in acorn), and many functions have no name of their own.
- **Variables, back**: how many got the name that the authors gave them, of those whose name stands somewhere in both versions, and how many
  got another one. That is an upper limit for wrong names, because renamed variables are among them.

| Library | Functions old, new | Paired | Same name | Variables, back | Another name | Time |
|---|---|---|---|---|---|---|
| acorn 8.0.5, 8.18.0 | 297, 360 | 293 | 290 | 902 of 1076 | 33 | 0.7 s |
| less 3.13.1, 4.8.1 | 836, 878 | 740 | 681 | 2198 of 2576 | 40 | 1.4 s |
| *not seen before:* bignumber.js 9.3.1, 10.0.2 | 71, 72 | 70 | 70 | 374 of 377 | 1 | 0.3 s |
| *not seen before:* bn.js 4.12.5, 5.2.5 | 191, 197 | 189 | 188 | 823 of 854 | 1 | 0.5 s |
| *not seen before:* js-yaml 3.15.2, 4.3.2 | 204, 194 | 141 | 112 | 614 of 722 | 56 | 0.6 s |
| *not seen before:* rxjs 6.6.7, 7.8.2 | 1417, 1057 | 367 | 288 | 714 of 1982 | 137 | 1.0 s |

acorn and less were at hand while the comparison was written, so their rows say little about other scripts. The other four were chosen before any
of them was tried, and this is their first result. Small steps come back nearly whole. Where a library was rewritten, as js-yaml and rxjs were
between these versions, one name in twelve to one in six is not the one the authors chose, and most of rxjs is not paired at all. Measured on
2026-12-29. A minifier that also changes the code, not only the names, is not measured here.

The rows of less and rxjs were measured again after a repair on the same day: functions with another structure, or with something else from
outside, had been called the same. less had 685 and 2209, rxjs 369, 291 and 717. Of the functions called `same` in five of these libraries,
every variable from outside was looked at by the names of the authors: those with another name are renamed ones (`has` and `hasOwn`, or the
`$1` that a bundler adds), none is another variable.

## Real targets

Two scripts of others that the user chose, measured on 2026-12-29 before anything was built for them. Each page was only loaded and watched, with
a new empty profile and without a click or a login, and then replayed offline. The recordings stay on one computer. Here are rates and
counts only.

**BotGuard**, on a public video page. One visit and one replay of each kind:

| Replay, at most 60 s | no trace | interpreter only | chosen scripts traced | everything traced, 90 s |
|---|---|---|---|---|
| V8 steps of the loader and all it made | | | 23,630,048 | at least 43,339,165 |
| of these in the hidden main script | | | not in the trace | 15,013,147, 34.6% |
| Bytes a step | | | 2.3 | |
| Recording | 25 MB | 25 MB | 88 MB | 420 MB, steps cut at 300 MB |
| Loader to its 281st made script | 1.0 s | 0.8 s | 30.9 s | 33.6 s |
| Requests, 182 in the visit | 176 | 179 | 56 | 86 |
| Recorded answers used | 11,002 of 18,158 | 10,870 of 17,931 | 6,293 of 11,797 | 10,282 of 17,069 |

- **The counts of steps are not from C1's analysis.** They come from a counter that follows no value (`tools/count-steps.js` and an earlier
  form of it), because C1 cannot read the trace of everything: the code of one very large function of the page is lost, and nothing after it
  can be read. The counter begins again behind such a hole. It passed over 6.2 of 314 MB, so the count is at least.
- **The replay leaves the recorded way without a trace as well**, at the same call of the page's own code, before the loader runs.
- **All of it is made with `eval`.** The loader (64,289 characters) makes the main script, and that one and its handlers make 40 to 45, 34 to 39,
  58 and 148 to 156 more. The 57 handlers with most of the steps have 21 to 1,149 characters. Three of these handler scripts have 41.8% of the steps.
- **The text of the main script changes.** It begins with thousands of empty lines, another number each time: 66,566 to 70,169 characters in
  four runs. A trace that chooses scripts by their text does not find it.

| Level | BotGuard |
|---|---|
| VM found | no. In the trace without the main script `findDispatch` names one place, 82 dispatches in 3 million steps: **not believed** |
| Program, instructions, formulas, result, new ways | not reached |

**One place does pick code by numbers**, seen with the counter and with the eye: a loop of 518 characters in a made script called 43
different functions of 42 scripts at one place, 7,145 times. The main script has a loop of the same length: 30 functions, 881 calls. C1 found neither.
In both, a function takes the handler out of a box before it is called. A VM of our own that does only this is not found either
(`boxed/fnv1a`), and with the box taken away it is found.

**Flattened code of its main script**, a count over 69 loops of the form `while (state != 9)`: `deobfuscate` opens 66 without a run, knowing
only the text. The other three: one function has an `eval` that can see the state, one uses `arguments`, one begins with a value that is not
known. The whole script takes 5 s, and its largest function no longer has a state. **66 is a count of loops that were opened, not of code that
is proven right: nobody has checked that the opened script behaves like the original.** That was checked on 306 samples of our own and 239 random ones. Of
these 15 stayed as they were at first, all because blocks jump into the middle of a loop. Now all are opened, also in 12 more sets of random ones.

What else stops it: the trace. It has to follow what a script makes, keep the code of large functions, and be read in far less time:
`findDispatch` took 51 to 70 s on it, whatever part of the steps it was allowed to look at.

**Turnstile, test key, not Turnstile's real behaviour.** Cloudflare's demo page uses the public key that always passes: 1,018,314 steps,
94.5% of them in the document of the challenge (817,446 characters), nothing made with `eval`. C1 called the loop that decodes its texts a VM, with
82 of 82 opcodes explained. **That is wrong**, and an ordinary UTF-8 encoder was taken for one in the same way.

**Turnstile with a real key.** One visit to a sign-in page that shows it, only loaded: 21 requests and 258 scripts, 250 of them made with `eval`
out of 211 different texts. 199 of these texts are longer than a million characters and nearly all blank.

The replay of the recording as it is runs nothing: the browser made the first answer itself, a 307 because of `Critical-CH`, and C1 serves it
(issue 270). With that answer taken out of a copy, measured on 2026-12-29 with the development build:

| Replay | Calls | From the recording | From this browser | Recorded, not asked for | Requests | Wall time |
|---|---|---|---|---|---|---|
| without a trace | 12,538 | 12,390 (98.8%) | 148 | 72 | 20 of 21 | 79 s |
| 15 scripts, every step | 634 | 629 | 5 | 11,833 | 14 of 21 | 72 s |

Neither is exact: the turns of the page come in another order, and both first differ at the same call. Both were still busy when their 60
seconds were over, so the second row is only the beginning of the page. The 199 blank texts were not traced.

## Results

`bench/benchmark/first.json` has the numbers of the first run and stays as it is. `kept.json` has the newest ones. The first result of the
blind VMs is the one from before anybody changed the lifter for them. Later results of the first one are those of a known VM.

29 December 2026, one recording and a second one for comparison. **First** is the state of 7985577, **then** the one of 559ab68, with
programs in texts over 1,024 characters (5f4f001), a repaired constant (4f060b4) and steps read faster (8e24243).

**The three columns about formulas are open.** They were measured with a comparison that can count a wrong formula as right, such as `<=` for `<`
(issue 294): it seldom tries equal registers. The same holds for these numbers in `first.json` and `kept.json`. They are being measured again.
`first.json` stays as it was. Answers of whole programs are held against known answers and are not concerned.

| Part | | Instructions | Formulas right | partly | wrong | Answers of the decompiled program: right, wrong, not known |
|---|---|---|---|---|---|---|
| own | first | 1134 | 90.3% | 0.5% | 0 | 64, 0, 0 |
| | then | 1134 | 90.3% | 0.5% | 0 | 64, 0, 0 |
| random | first | 1755 | 72.0% | 2.2% | 0 | 38, **2**, 8 |
| | then | 1755 | 72.0% | 2.2% | 0 | 40, 0, 8 |
| js-virtualizer | first | 130 | 100% | 0 | 0 | 20, 0, 0 |
| | then | 130 | 100% | 0 | 0 | 20, 0, 0 |
| js-confuser-vm | first | 781 | 0 | 0 | 0 | 0, 0, 21 |
| | then | 753 | 0 | 0 | 0 | 0, 0, 21 |
| js-vm-guard | first | 408 | 0 | 0 | 0 | 0, 0, 18 |
| KrakVM | first | 309 | 0 | 0 | 0 | 0, 0, 9 |
| known, blind then | first | 2841 | 0 | 0 | 0 | 0, 0, 24 |
| known | then | 2841 | 0 | 0 | 0 | 0, 0, 24 |
| second blind VM | first | 657 | 0 | 0 | 0 | 0, **13**, 0 |

What is not explained in `own` is code that none of the inputs runs. In `random` a part of it is run by other inputs than the recorded one.
js-vm-guard, KrakVM and the second blind VM came after the first run; what they gave on the state of 7985577 was the same as now. js-confuser-vm
has fewer instructions than before because the first count held 28 places that the tool does not list as instructions. In the second run virtualizer+confuser/fnv went over the minute on a busy computer; its numbers are from a run of its own (28 s).

New inputs, for the parts where something is right or wrong. "Stay" are the inputs that go only ways that one, two or five recordings took:

| Part | | Inputs | Stay with 1, 2, 5 | On recorded ways: right, wrong, not known | On others: right, wrong, not known |
|---|---|---|---|---|---|
| own | first and then | 166 | 100%, 100%, 100% | 166, 0, 0 | none |
| random | first | 168 | 77%, 83%, 93% | 121, **8**, 0 | 0, **3**, 36 |
| | then | 168 | 77%, 83%, 93% | 129, 0, 0 | 1, 0, 38 |
| js-virtualizer | first and then | 70 | 100%, 100%, 100% | 70, 0, 0 | none |
| second blind VM | first | 43 | 84%, 100%, 100% | 0, **36**, 0 | 0, **7**, 0 |

All wrong answers of `random` had one cause: the second recording had a text of the same length, so the length was taken for a constant. That
is repaired. For js-confuser-vm, js-vm-guard, KrakVM and the first blind VM all new inputs are not known.

**js-confuser-vm:** `light` has no dispatcher found, because its opcodes are compared with properties (`case OP.ADD:`). `middle` has the right
dispatcher in two of three, but the formulas speak of the list that holds all registers, and the program does not run. `strong` does not
end within a minute.

**js-vm-guard:** the dispatcher is right and all instructions are found, plain and packed. But an instruction is a list `[opcode, a, b]` there,
and the code speaks of `op0[1]` instead of the constant in it. So no formula can be compared and no program runs.

**KrakVM:** no dispatcher is found. The program brings its handlers as text and `eval` makes them.

**Blind VM, first result:** in the smallest program another place is taken for the dispatcher. The other two need more than 1.2 GB or more than
a minute, and with a VM inside none ends within a minute. Nothing of it is explained, and nothing wrong is said about it.

**Second blind VM, first result:** another place is taken for the dispatcher in all three programs, in three to ten seconds. A loop of the
script is shown as its program, without a word of doubt, and every answer of it is wrong. That is the worst result in this table.

**Second blind VM, what vm knows of it:** since 2026-12-29 not nothing any more. On lead-try (ef02d7c) C1 gives no wrong answer there, and no
right one: "No program was found". The worker vm got that whole message, with the place `compare:3:33`, how often it ran, how many numbers it
read, and the reason "the numbers it reads pick no instructions that differ". How the VM is built was not told. A later result is that of a VM
whose error message was known, not of an untouched one.

**Second blind VM, on a frozen state** (d23cb41, 2026-12-29, measured once): no program is found, as before on lead-try. Nothing is right and
nothing is wrong. From now on it is the only blind VM: the formulas of the first one were seen while its analysis was repaired.

| Program | Instructions found, right, wrong, unknown | Answers right, wrong, none | New inputs right, wrong, none | "checked" and wrong | Time, memory |
|---|---|---|---|---|---|
| checksum | 0, 0, 0, 79 | 0, 0, 5 | 0, 0, 15 | 0 | 1.6 s, 176 MB |
| cipher | 0, 0, 0, 333 | 0, 0, 4 | 0, 0, 14 | 0 | 4.8 s, 212 MB |
| answers | 0, 0, 0, 245 | 0, 0, 4 | 0, 0, 14 | 0 | 2.0 s, 196 MB |
