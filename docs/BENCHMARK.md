# Measuring the VM analysis

`npm run benchmark` runs the automatic analysis over VMs whose answers are known and prints a table. Nothing is told to the analysis:
it gets a script, a second one of the same VM with other input, and does what `c1 vm SCRIPT --against OTHER` does.

    npm run benchmark -- own                      one part: own, random, others, blind; or a case such as hard/3
    npm run benchmark -- --json now.json          writes the numbers down
    npm run benchmark -- --against bench/benchmark/kept.json    which numbers got better or worse; ends with 1 if one got worse
    npm run benchmark -- --export FOLDER          scripts and known answers as files, to measure another tool with them
    npm run benchmark -- hard/3 --wrong           examples of what was wrong or not known
    npm run benchmark:sizes                       what breaks first when a VM gets larger, see below

It needs the V8 test program (`C1_HOOK`). Two analyses run at once, each with at most 1.2 GB and one minute; `own`, `random` and `others`
take about half a minute each, `blind` takes longer because nearly everything in it runs into a limit.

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
registers: those of real runs, and four changed copies of each. A formula that only fits the recorded values fails there.

**The known answers are tested themselves.** `test/benchmark.test.js` runs them as a machine of their own, and they have to give what the
script gives, for all inputs. It also gives the scorer wrong formulas, which it has to find.

## The cases

| Part | Level | What |
|---|---|---|
| own | 1 to 3 | `bench/compile.js`: shuffled opcodes; merged opcodes and junk; a program in a text |
| own | 4 | programs with functions of their own. Only results are known, no single instructions |
| own | 5, 6 | `bench/hard-vm.js` with a rolling key; a VM inside a VM |
| random | 2, 3 | functions made at random, with 0, 2, 4 and 8 places where the input decides |
| others | 4, 6 | js-virtualizer, plain and behind js-confuser |
| others | 5 to 7 | js-confuser-vm with light, middle and strong settings: registers in one list, a table of handlers |
| others | 3, 4 | js-vm-guard, plain and with its program packed: a stack, instructions that are lists, variables by name |
| others | 5 | KrakVM: registers, every byte mixed with a rolling key, handlers that the program itself brings as text for `eval` |
| blind | 7, 8 | `bench/blind`: written before its author had read the lifter; alone, and with another VM inside |

The known programs of `own` have hardly any choices, so all new inputs stay on recorded ways there. `random` exists because of that.

**A second blind VM** is of another kind and not in this repository yet, so that nobody can suit the analysis to it. Only its results are
here. Its file has the SHA-256 `e1db1a679ec9a39fe6efcdc9036a0c3250ac094455203519c63cee1fbfbff74d`; when the first one is read, it is added,
and shows whether the repairs hold for more than the VM they were made for.

Limits: time and memory depend on the computer, and on a busy one a case can run into the minute that it did not need before. The known
answers of js-virtualizer hold only the instructions that one of the inputs reaches, since the tool does not list them. For js-confuser-vm
the places and opcodes of instructions are compared, but not what they do.

## Size

`npm run benchmark:sizes` makes one easy VM larger in one direction at a time and says what breaks first: the size of the trace, time,
memory or the analysis. Each size comes in five forms: the program as a list, a typed array, a text, base64 that the script decodes first,
and packed. A quarter of the program is in a loop, spread over its whole length; the rest never runs. The limits are one minute, 1.2 GB of
objects and 1.5 GB in all. `size-kept.json` has the numbers, and `--json` and `--against` work as above.

SIZES

## Results

The numbers are in `bench/benchmark/kept.json`. The first result of the blind VM is in the table below as it was, before anybody
changed the lifter for it.

First run, 29 December 2026, one recording and a second one for comparison:

| Part | Instructions | Formulas right | partly | wrong | Answers of the decompiled program |
|---|---|---|---|---|---|
| own | 1134 | 90.3% | 0.5% | 0 | 64 right, 0 wrong, 0 not known |
| random | 1755 | 72.0% | 2.2% | 0 | 38 right, **2 wrong**, 8 not known |
| others, js-virtualizer | 130 | 100% | 0 | 0 | 20 right, 0 wrong, 0 not known |
| others, js-confuser-vm | 781 | 0 | 0 | 0 | 0 right, 0 wrong, 21 not known |
| blind | 2841 | 0 | 0 | 0 | 0 right, 0 wrong, 24 not known |

What is not explained in `own` is code that none of the inputs runs. In `random` a part of it is run by other inputs than the recorded one.

New inputs of `random`, 168 in all:

| | right | wrong | not known |
|---|---|---|---|
| stay on recorded ways: 129 (77%) | 121 | **8** | 0 |
| go another way: 39 | 0 | **3** | 36 |

With the ways of two recordings 83% would stay, with five 93%. All wrong answers have one cause: the second recording had a text
of the same length, so the length was taken for a constant.

**js-confuser-vm:** `light` has no dispatcher found, because its opcodes are compared with properties (`case OP.ADD:`). `middle` has the right
dispatcher in two of three, but the formulas speak of the list that holds all registers, and the program does not run. `strong` does not
end within a minute.

**Blind VM, first result:** in the smallest program another place is taken for the dispatcher. The other two need more than 1.2 GB,
and with a VM inside none ends within a minute. Nothing of it is explained, and nothing wrong is said about it.
