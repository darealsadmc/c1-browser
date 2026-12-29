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
| r | steps one reader reads and checks in a second | 9.4 million, measured | the same |
| p | readers at once | 1 | 1 to 4, limited by memory |
| D | steps in all different ways | 15,468, measured | grows with new code, not with time |
| l | steps that get formulas in a second | 252,000, measured with `Shadow` | the same |
| E | stretches | 699,806, measured | about 3 million |
| k | values that go into a stretch from outside | not measured | |
| c | values compared in a second in one loop over a column | not measured | |
| Q | the question itself, on the index | not measured | |

With one reader the first term is 2.5 s for BotGuard and would be about 11 s for 100 million. The second is less than 0.1 s, where the way
of today needs 40 s. The third and fourth are open and have to be measured before anybody promises a total.

## Five layers

Each layer reads only the one below. Everything is in arrays of numbers; objects are made only for what somebody looks at.

1. **Index** (`src/step-check.js`). One pass with plain values and no formulas. For each stretch: its way, its place in the trace, its caller.
   Values are not kept: a place in the trace is enough to read them again. 12 bytes for a stretch, about 36 MB at 100 million steps.
2. **Templates.** Each way gets its formulas once, from `Shadow` on one of its stretches, with holes for what comes from outside.
3. **Columns.** All stretches of one way are a table: a row for each, a column for each hole. A column that never changes is a constant, one
   that equals another is the same variable, one that rises by the same number is a counter. The template is then checked against the whole
   table in one generated loop. That finds operands and opcodes too: they are the columns that depend on the place in the program.
4. **Links.** For every read, the stretch that wrote the value last, as one number. Where a value comes from, where it goes, what a request
   was made of and who else touched an object are walks over these numbers. They cost what the answer is long, not what the trace is long.
5. **Full walk, only where somebody looks.** `Shadow` starts at a chosen stretch with the values of the index.

## Rules

- No step is left out and nothing is estimated. A row that does not fit its template gets a template of its own.
- The slow way stays in the tests as the judge: both give the same on every program of the benchmark and on the first million steps of the
  large traces.
- What needs the whole trace ("nobody else ever wrote this") is only said when the trace has no hole and no end.
- Code made at run time is allowed, also in `chrome://c1`: speed goes first. It holds only integers and names of ours, which costs nothing.
- A number in this document is measured or says that it is not.

## Recording it faster

Reading is only half of it: a page with every step written down runs about 30 times slower. The bytecode between two jumps always runs from
the first to the last, so the hook need not write each step. **Pieces instead of steps**: it writes which way a jump went and the values
that cannot be worked out, and nothing in between. The index works these out already. How much that saves is not measured; it needs C++.

After that: places in the trace where a reader can begin (all registers, every few million steps), so that several read at once.
