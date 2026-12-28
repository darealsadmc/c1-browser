# Replay from recorded answers

A page runs again and is told what it was told before: the same clock, the same random numbers, the same canvas. What it computes is
then the same too, so one run can be looked at as often as needed. Chromium's virtual clock with a fixed seed repeats only `Date` and
`Math.random`, and code that waits on `performance.now` hangs in it.

A replay is for studying what was recorded. It only works in a browser that can reach no server, and the engine checks that itself.

## How it goes

1. While recording, the page process writes down every answer of the APIs in `kAnswered` (`engine/answers.h`): those that depend on the
   moment, on chance or on the computer. What follows from the page's own doing is left out, because the page does it again.
2. `src/tape.js` turns the recording into a tape: a file with one `Tape` record for each page, frame and worker.
3. The browser is started with `--c1-replay=FILE`, `--host-resolver-rules="MAP * ~NOTFOUND"` and a recording switch. The network
   answers come from `src/capture.js`, as before.
4. When a page first asks something, its process asks the browser process for the tape of its address (`TakeTape` in `c1.mojom`) and waits
   for it. Page processes never learn where the file is, and get no other page's tape.
5. After each API call, and before the page sees the result, `core/c1/replay.cc` puts the recorded answer in place of the real one.
6. The replay is recorded as well. `compareReplay()` in `src/tape.js` says how much came from the tape and where the first difference was.

`c1 replay <id>` does all of this. Sessions keep their tape in the store; one from `c1 live` gets it at its first replay.

## Matching

Calls are matched by realm, API and order. The recording knows the line where a run of equal answers began, and the replay's call has to
come from the same line. Numbers of scripts can differ between runs, so they are matched up at the first agreement.

| Type | What happened | What the page is given |
|---|---|---|
| 0 | the same | the recorded answer. Not written down |
| 1 | the recording has no page or worker with this address, or not that many | the real one |
| 2 | the recorded page did not use this API | the real one |
| 3 | the recorded page asked less often | the real one |
| 4 | the recording does not hold this answer: lost, or longer than 2 MB | the real one |
| 5 | none of the next 256 recorded runs began at this line | the real one, and no recorded one is used up |
| 6 | a later run began at this line: two timers went off the other way round | the recorded one |
| 7 | it does not fit: an object instead of a number, a buffer of another size | the real one |
| 8 | it can only be compared, and is not the same | the real one |
| 9 | the page's address differs in its query, fragment or blob number | its tape, said once |

Every one of these is a `Divergence` record with the place in the replay's code, the 1st, 2nd, 4th, 8th... time for each API and type.

**Clocks.** When a clock has no recorded reading, it goes on from the last one it gave, by as much as real time went on. Real time can lie
before that reading, and code that waits for a moment would then never see it come.

**Several pages with one address** get their tapes in the order in which they first asked something.

## What is handed back

| Kind | In a replay |
|---|---|
| number, text, true, false, null, undefined | put in place |
| buffers a call fills or returns: `getRandomValues`, `readPixels`, `getImageData`, `AnalyserNode.get...`, `getChannelData` | contents put in place |
| `Math.random` | its seed, one for each realm |
| clock and time zone from V8: `Date`, `getTimezoneOffset`, `toLocaleString` | put in place |
| `Temporal.Now`, the time given to `requestAnimationFrame` | put in place |
| plain objects and lists: `navigator.languages`, `resolvedOptions()` | compared only |
| `URL.createObjectURL` | compared only: the browser process keeps the blob under the address it made. Counted apart, as it always differs |
| other objects | the real one. What is read from it has answers of its own |

Not covered: what a promise becomes (`getHighEntropyValues`, `getBattery`, `storage.estimate`; encryption with random padding), storage
read as a property (`localStorage.foo` instead of `getItem`), input by a person, WebRTC, memory that threads share, and the code of
extensions, which runs beside the page. A clock read inside a browser function that is not in `kAnswered` is not noticed by any of this.

## Records

`Answers` (60) belongs to a realm and holds packed entries in `Value`. The first of a realm has its address in `Url` and, in a replay, the
number of its tape in `Task` (from 1; 0 for none). They are written when the page's code has run, so a process that is ended loses little.

All numbers are varints: 7 bits a byte, the lowest first, the top bit set when more follow.

| Entry | Contents |
|---|---|
| name | 0, number of the API in this realm, length, name such as `Navigator.get userAgent` |
| run | number of the API * 4 + flags, number of the first call (from 0), how many calls, [script, line, column], answer |

Flag 1: the place is there. Flag 2, in a replay: the page was given the browser's own answer. The place is left out where V8 cannot be
asked, and after the first 2,000 runs of an API for all but every 16th.

| Answer | Bytes after it |
|---|---|
| 0 undefined, 1 null, 2 false, 3 true, 11 object, 12 threw, 13 not kept | none |
| 4 number | 8, a double |
| 5 whole number | varint, sign in the lowest bit |
| 6 Latin-1, 7 UTF-16, 8 bytes, 9 JSON | number of the text (0 when it cannot be named again), length, contents |
| 10 known text | number of a text that came before in this realm |

`AnswerText` (61) holds a text or buffer of more than 256 bytes: `Object` is its number, `Type` its kind. It is always written before the
entry that uses it. Together these may take 8 MB a second for each thread; beyond that an answer is "not kept".

`Tape` (62) is `Type` ("page" or "worker"), `Url` and `Value`, packed the same way with all texts inside. Page processes may not write it.

`Divergence` (63) is `Type`, `Api`, `Offset` (number of the call), `Count`, `Stack` (the replay's code), `Script`, `Line` and `Column` (what
the recording has there) and `Value` (what the page was given). One with a `Reason` says why nothing is replayed at all.

`Turns` (64) belongs to a thread. `Offset` is the number of its first turn, `Value` holds entries of cause (number of a `Cause` record, 0
when not known), how many turns in a row, microseconds since the entry before (the first: of the recorder's clock) and, for more than one,
microseconds until the last of them began.

**Recordings from before Answers** can be replayed as far as they go. An answer that never changed is taken for the calls that were only
counted; the others are "not kept". `src/tape.js` says that such a recording is not exact.

## What it costs

Measured alone, without V8: 28 ns for a call with the same answer as before, 67 ns and 10 bytes for a new one; 12 ns and 4 bytes for a turn.
Asking V8 for the line comes on top of a new answer.

In the browser, with everything the recorder does and not only the answers (`scripts/speed.js`, dev build): building pages 7 percent longer,
requests 15, reading browser data 45, a storm of messages 48; layout, calculation and text the same. For one call that is about 0.6 µs for
`navigator.userAgent`, 0.5 for `performance.now`, 0.2 for `Date.now`, 0.9 for `crypto.getRandomValues` and nothing for `Math.random`,
of which only the seed is kept.

## Order

Today the order is recorded and compared, not enforced. `c1 replay` names the first turn that came in another order. Most of the order
follows by itself, because network answers come from the same machine at once and timers see the recorded clock. Two things still move:
timers that are due at nearly the same time, and anything between two threads.

The design for enforcing it, not built:

- **What a turn is.** One call of the browser into JavaScript that is not inside another. `Turns` says which cause each had, and `Cause`
  says what that was: type, name and the line that asked. That is enough to know the next one, except between two that read the same; those
  are interchangeable in order of asking.
- **Where to hold.** Before the turn begins, not in it: `DOMTimer::Fired`, `MessagePort::Accept` and the message event of windows and
  workers, the delivery of a kept promise, `FrameRequestCallbackCollection`. Each asks "is this the next turn of this thread?". If not, the
  task goes to the end of a waiting list of the thread, which is looked at after every turn. No thread is blocked, so nothing can lock up.
- **Network answers** are held in `src/capture.js`: the turn that uses the answer names its request.
- **Between threads** nothing extra is needed. A message is a turn of the thread that gets it, and it cannot come before it was sent.
- **When the next turn does not come** within 500 ms of an idle thread, the oldest waiting task goes first. That is a `Divergence`, and from
  there the thread looks for the recorded turn that fits the one it had, as `AnswerTape` does with lines.
- **What is missing in the format:** the tape needs the turns of its thread, with causes as text instead of numbers, because numbers differ
  between runs. `OrderBook` in `src/order.js` already makes that text.
- **Why it waits:** it changes when tasks run, in files that every page depends on. It should be built when a real page shows that it is needed.
