# Where a value came from

A payload is a long text or a row of bytes. The question is which part of it holds which reading, also when a VM packed, hashed or
encrypted it. This file says how that is answered, and what the answer is worth.

    recording -> replay with --c1-trace=level=steps -> src/shadow.js -> src/taint.js -> pieces of a text, each with its sources

`c1 taint <session> <script> [to]` runs it, and so does the verb `taint`: one row for each argument or field handed out, with its parts.

## The plan and what changed

The plan spoke of labels kept beside V8's values while a page runs. Level B of the trace ([TRACER.md](TRACER.md)) already writes every
bytecode with every value that cannot be calculated, and `src/shadow.js` runs that again on paper. So labels need no change in V8: they are
worked out afterwards, from the calculation of each value. That is slower for one question and better for many, because the same trace answers
all of them, and rules can be mended without a build.

## What a source is

- A property read from an object of the browser, named by its interface: `Navigator.userAgent`. A global the script did not set itself is
  `global.name`.
- What a function of the browser returned: `Performance.now`. `Date.now` and `Math.random` count too.
- `unknown: ...`: the trace does not show where the value came from, such as the parameter of a callback that a built-in function calls. It is
  reported like any other source. Leaving it out would read as "a constant".

A variable of the page has two names, `T` and `window.T`. What was written under one is known under the other, if the value that is read is the
same; a `T` made with `let` is another variable. The object must have been met before as `window`, `self`, `globalThis` or the `this` of a
script, not only as the `this` of a function.

Every source is one of three kinds:

- `value`: it went into the calculation.
- `choice`: it only picked which element of a table was read, or in which place something was written.
- `maybe`: it is in the same list, Map or object, and the trace does not tell whether it is in this entry. The verbs show it as `maybe_made_of`.

`new Date()` and `new` of a class of the browser are sources by that name. `new Uint8Array(4)`, `new Date(5)` or `new URL(text)` are not: they
hold only what they were given.

## What a way out is

Arguments of functions of the browser and of any built-in function without a rule, arguments of `new` for them, and properties set on objects
of the browser, such as `document.cookie`. Objects are opened, and each field is told by its path.

## Pieces of a text

These are followed character by character: `+` and templates, `fromCharCode`, `charCodeAt`, `charAt`, `at`, `concat`, `slice`, `substring`,
`substr`, `trim`, `padStart`, `padEnd`, `repeat`, `join`, upper and lower case, `encodeURIComponent`, `encodeURI`, `decodeURIComponent`,
`decodeURI`, `btoa`, `atob`, `JSON.stringify`, `TextDecoder.decode`, and `replace`, `replaceAll`, `match` and `split` with a text or a
pattern. `replace` with a function takes what it gave for each place. A number that only says which letters are taken is a `choice`. Not
followed are `exec`, sticky patterns, and `$` with a name or a quote in what `replace` puts in: such a text has the sources of the whole.

**A split is only believed when it proves itself:** the pieces put together must give exactly the text that V8 had. If they do not, the whole
text gets all the sources of everything that went in. So an answer can be too coarse, and that is visible; it is not split wrongly. A piece
that the script cuts out of such a text has them as `maybe`.

## Who put a field there

`c1 payload <recording> [event] [field]` and the verb `payload` name for each field of a request its readings, `read_by` and `put_by`.
`src/deep-fields.js` finds the fields, also those inside base64, hex, percent signs and forms, with the characters they stand on.
`src/put-by.js` goes from the whole text back through what it was joined of, until one value covers the field.
When no traced script handed out the recorded text, `looked_at` says what it handed out instead. `nearly_sent` is the one with the same fields
and other values, with the names of those fields: then the code ran, and the replay gave it something else. `payload`, `rebuild` and `extract`
say it. The names have to agree in at least two fields and in half of them.

The replay for one request ends a second after that request was sent again, because many a page has a timer and never rests. Sent again means:
the same method, address and content, and as often as in the recording up to that one. When no script was seen sending
it by then, they are replayed once more, one after the other, until the page rests; the answer then says that there were two.

When a page sent the same several times, `payload`, `rebuild` and `extract` take the text that belongs to the request that was asked for: the
second time the script handed it out for the second request of that script (`src/equal-requests.js`). When the numbers do not fit, the answer
says that it cannot be told which of them it explains.

A request with no reading in it, such as a fixed address, is answered as well: its fields have an empty `made_of`, and the code of `extract`
is the text. That holds only for a text that was given to a function that sends or opens something. When an equal text with a reading in it
left the script too, that one is told, unless the order of the requests says which it is.

- `read_by`: the function that ran when the reading was made, for each call that went into this field. Other calls of the same function of
  the browser are not listed.
- `put_by`: the function that wrote the value into an object, or else the one that joined it to the text. An object counts as it was when it
  became a text; what is written later does not show. `{ ...o }` passes on who wrote it.
- The line is exact when the name of the field stands only once in the code of that function. Otherwise the place is the beginning of the
  function, because the trace has the bytecode and not the line of each step.
- A script that encodes by itself, with a table, makes every reading a `choice` of a letter. For a field inside such a text the sources are
  taken from the text before it was encoded, when that text can be found among the values that went in.

Not covered: a body that is an object (`FormData`, `URLSearchParams`, `Blob` of several parts) has the sources of the whole; compressed or
encrypted bytes are one field; messages of a WebSocket cannot be traced yet.

## Whether an explanation holds

`c1 rebuild <recording> [event] [field]` and the verb `rebuild` (`src/rebuild.js`) run the calculations behind a request alone, with the
recorded readings, and compare every byte with what was sent. The verdict is `explained`, `copied` when some bytes rest on a value that no
calculation gave and that was taken over from the trace, `lost` when a reading went in that the calculations do not use, `other` or
`failed`. Each field is `calculated`, `constant`, `copied`, or `unclear` when a copied value is in the request and nobody knows whether it
is in this field. Bytes have no fields.

It is a check and stays one: it uses the readings of the recording it checks and has no option for other values, sends nothing, and gives
the comparison and not a body that could be sent.

## Promises

A value goes into a promise in one function and comes out in another one that V8 starts by itself. `src/taint-promises.js` notes what each
promise was settled with: `await`, async functions, `then`, `catch`, `finally`, `new Promise`, `Promise.resolve` and `all`, whose entries stay
apart. After `race` and `any` each of them is `maybe`. When several runs of a function or callback wait, the value that came
out and the arguments that the function goes on with say which one it is. If more than one is left, C1 does not choose: what came out, and every
variable of the run, is `maybe` from each of them, and so is all that is made of it. Only a source that all of them have is a `value`. A
promise that the browser settles, or code outside of the trace, can give any value, so it is always among them. With more than 32 the answer is
an unknown source.

A promise of the browser gives what the call that made it gives: `await fetch(url)` is `Window.fetch`. Why a promise was rejected is not
followed, and neither are async generators and `for await`.

## WebCrypto

What `digest`, `encrypt`, `decrypt`, `sign`, `importKey`, `deriveBits` and the like give is made of all that they were given, key and
parameters included, and every byte has all of these sources. They are no sources themselves, and what they are given is still listed as handed out.
`generateKey` and `getRandomValues` are sources. The randomness that RSA-OAEP, RSA-PSS and ECDSA add by themselves is not told.

## Where it ends

A page decides how long its trace is, and the length alone ends nothing. `src/limit.js` ends the work when less than 2048 MB of the computer's
memory are free or when 85% of what its own thread may use is taken. Both are asked while it runs, so two analyses at once leave the 2048 MB
as well. Work that took less than 256 MB goes on even then, since ending it would free nothing. The answer has the numbers: `Too much to
follow, stopped at step N of the trace, 43 % of it: 2048 MB of this computer's memory stay free (it uses 3100 MB, 2031 of 16310 MB are free)`.
What was handed out before that step is answered as always, and the answer says that what came later is missing. Every loop and every list
whose size a page decides pays with `spend()`, and now and then that looks, after a collection when it seems full.

Whoever waits is told how far it is: `following the VM once more: step 1560079 of the trace, 49 % of it, 274 MB used, 6836 MB free`, on stderr after two
seconds, over the same line in a terminal and every ten seconds elsewhere. The first Ctrl+C ends the reading. What was read until then is
lifted, explained and shown as `open`, with the step in `reading`, and nothing new is begun: no other place, no other inputs. A second one ends
the program. The same is shown of a lift that ends for lack of memory. The C1 page shows the same line and share. Its Stop reaches a
worker that computes only through memory that both share, which a browser allows to pages that it keeps apart from all others
(`crossOriginIsolated`). There the part is shown, with `Read whole` beside it, and a second Stop ends the worker. The engine does not do
this for the C1 page yet, see #437, so its Stop still ends the worker with all it knew.

An agent waits for its tool, so it hears nothing while a trace is read. `c1 mcp` therefore works in a thread of its own, and
`src/mcp-front.js` holds the connection. After 20 seconds it answers in the place of the tool: `unfinished`, the stage, the step and the
memory. The same question asked again waits for the answer and gets it. `stop_reading` (under `more`) ends the reading, and then the same
question is answered with what was read until then; with `again: true` the trace is read from its beginning next time. Other calls wait for
their turn; one that waited 20 seconds is told that it was not begun, and is not done later. A client that asked for progress gets
`notifications/progress`, and `notifications/cancelled` ends the reading and forgets it. Limits: a replay that is
traced ends only by itself, tools that work in a browser say nothing on the way, and what a client of the version 2025-03-26 sends several
in one gets no early answer.

On the command line a command that only asks runs in a thread of its own (`src/cli.js`), which may use all that is free apart from the
2048 MB. A given `--max-old-space-size` counts instead, and `C1_MEGABYTES` sets a smaller number, as the tests do. The C1 page is not told
what is free and keeps a bound of its own: 1200 MB, 600 seconds, and in its worker, which is not told what it uses either, 30 million values (up to 78
bytes were held for each).

A text that grew letter by letter hangs on the one before it. Such a row is followed in blocks, so it needs neither the stack nor a list of
letters for every text on the way.

## What counts as a constant

Only what is written in the code, and what objects hold that were made while the trace watched and that only watched code or known built-in
functions changed. Everything else is `unknown: ...`, with what it is: a field of an object, a parameter, a variable, a function without its code.

- `undefined` is told as nothing, since it holds nothing that could be sent, unless a reading chose the place where it stands.
- Callbacks, getters, `toString()`, generators and async functions of the script are followed. What a built-in function gives after it ran them
  has the sources of all that they returned.
- A source belongs to the entry it was written to, and not to the list, Map or object around it. Entries are followed through `push`, `pop`,
  `shift`, `unshift`, `splice`, `slice`, `concat`, `reverse`, `map`, `filter`, `find`, `at`, spreading, taking apart, iterating, `split` with a text
  and `set` and `get` of a Map. After other functions that move entries, such as `sort`, an entry has the sources of the whole list as `maybe`.
- After `list[r] = 9` with `r` made of a reading, every entry could have been the one that was written. So each of them has the reading as a
  `choice`, until something is written to it at a known place. The same holds for the places that `splice`, `fill`, `set`, `copyWithin` and the
  functions of a `DataView` are given, for `slice(r)` and for a window onto a buffer that begins at `r`. An object with numbers as keys counts
  as a list.
- After `o['a' + r] = 9` each field whose name could have been the chosen one, here all that begin with `a`, has the reading as `maybe`, and so
  has a field `a` of every object in `O` after `O[r].a = 9`. It ends for a field when something is written to it at a known place. `delete
  O[r].a` is not followed.
- A reading that only decides how many entries there are, such as the end `r` of `slice(0, r)`, is a `choice` of the length and of the list as a
  whole, and not of its entries: with another length there are more or less of the same ones. A packed body does not name it for each field.
  Its length is handed out beside the entries, as `length`. An entry does have it where another length gives another entry: behind such a list
  in `concat`, after `reverse`, with a place counted from the end (`pop`, `at(-1)`, `slice(-1)`), in what `reduce` or `every` made of all of
  them, and where nothing is there. Whether an entry is there at all is a decision, and so is a loop over the list, also one that `forEach` runs: neither is told.
- The name of a field has sources of its own, also in a copy of the object. After functions that move fields and are not followed one by one,
  such as `JSON.parse` and `Object.fromEntries`, a name has the sources of the whole as `maybe`, as its value does.
- A function that a built-in runs is given the entry, its place, or what it gave before (`reduce`). The place is a constant. A Map, a Set and
  `sort` do not tell which entry it is, so there it is `maybe` any of them.
- What a method gives is not in its object afterwards: `Math.random()` leaves no trace on `Math.abs(560)` or `Math.PI`.
- A function without a rule could have changed the objects it was given. Their entries have it as `maybe` from then on.
- A byte belongs to its buffer and its place there (`src/taint-bytes.js`). Typed arrays, `DataView` and the buffer are windows onto it, so a
  number that was written as `Uint32` and is read as `Uint8` has the sources of these four bytes and no others. Followed are reads and writes,
  `subarray`, `slice`, `set`, `fill`, `copyWithin`, `from`, `of`, `map`, `new` of a list or buffer, `encode`, `encodeInto` and `decode`. A
  source is only believed when the bytes that were written give exactly the number V8 read.
- Not followed byte by byte, and then all of a buffer has the sources of everything in it: `BigInt64Array`, `BigUint64Array`,
  `Float16Array`, `sort`, `reverse`, buffers that nobody saw being made, such as the memory of WebAssembly, and buffers that can grow.
- A buffer that is handed out is told as one text, in UTF-8 when it is that, otherwise with a letter for each byte (`isBytes`).
- Objects can hold what was made of them, so values can be each other's sources. All values of such a circle get the sources of the whole circle.

## When the answer is not whole

`missing` says why, one sentence each. "Nothing left" is only true without it.

- Results that came out differently on paper than in V8, or bytecodes that `src/bytecodes.js` does not know.
- The script made requests, and no reading was found in anything it handed out.
- **The search was stopped.** If 1,000,000 values wait for their sources at the same time, the search ends there. These values get
  `unknown: stopped, more sources may exist` beside what was found so far, so a circle that nobody thought of cannot take the memory.

## What is not followed

- **Decisions.** `if (navigator.webdriver) x = 1` makes `x` depend on the reading, but its value is a constant and is told as one. Only a test
  shows such a dependency: change the reading in a replay and see what moves (`c1 what-if`). `(r ? x : y).a = 9` is one too: whether `x.a` is
  the 9 is not told, and neither is what chose the list in `(r ? l[0] : l[1])[0]`.
- **How many there are.** `Array.from({ length: r })` or `text.split(/\d/)` can give more or fewer pieces with another reading. That is a
  decision too: the commas that `join` puts between them have no source. The same for the place of a letter: which one `text[4]` is can
  depend on how long the pieces before it are, and only the piece it was found in is named.
- **Texts longer than 1,024 characters** that a script makes while it runs are not in the trace whole. They get all sources, unsplit.
- **WebCrypto, workers and WASM.** What comes out of them has the sources of what went in only when both ends are in the same call. Messages
  between threads are not followed yet.
- **Untraced scripts.** An object that was made while the trace watched, and that a script outside of it gives a new field later, is still taken
  for known: that field counts as a constant.
- **Classes with private methods or fields.** V8's trace numbers functions by their position, and two of such a class share one. The trace cannot
  be read then, and C1 says so. The next build repairs it.
- Memory: every value keeps its history, so this is for one script and not for a whole site.

## Whether it is true

`test/taint-truth.test.js` writes random programs, runs each again with other readings, and compares: a piece that is called untouched must stay
as it was. Only runs that give texts of the same shape are compared, because how many pieces there are is a decision.

## Measured

A VM made by js-virtualizer (`bench/others`) hashes 40 characters of the user agent, and the page sends the hash with the width of the screen.
Recorded and replayed in the browser, the hash leads back to `Navigator.userAgent` alone and the width to `Screen.width`, in 7 seconds.
