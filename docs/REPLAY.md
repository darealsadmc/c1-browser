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
   answers come from `src/capture.js`, as before. Brave's shields are on or off as they were in the recording (`hadShields()` in
   `src/replay.js`): they change answers, and they run code of Brave in each page before its own. A session says it in its settings. The
   recording of a person does not, so there the scripts of Brave itself tell it.
4. When a page first asks something, its process asks the browser process for the tape of its address (`TakeTape` in `c1.mojom`) and waits
   for it. Page processes never learn where the file is, and get no other page's tape.
5. After each API call, and before the page sees the result, `core/c1/replay.cc` puts the recorded answer in place of the real one.
6. The replay is recorded as well. `compareReplay()` in `src/tape.js` says how much came from the tape and where the first difference was.

`c1 replay <id>` does all of this. Sessions keep their tape in the store; one from `c1 live` gets it at its first replay.

## Matching

Calls are matched by realm, API and order. The recording knows the line where a run of equal answers began, and the replay's call has to
come from the same line. Which script of the recording a script of the replay is, `engine/made_scripts.h` finds out:

1. One that a script made (eval, new Function, a timer with a text) is known by its maker, the place of that call, and there first by its
   text and then by how many came before. White space at both ends of a text does not count.
2. Any other is known by its text, or else by its address without the query.

Lines and columns are then moved to where they were in the recorded text. A script with another text keeps its recorded answers, one after
the other (type 10). Scripts that are in no table are matched up by their number, at the first line that agrees. Not known: a worker or
blob with another text, when there are several from the same address.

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
| 10 | the script has another text, so its lines say nothing | the recorded one that is next |

Every one of these is a `Divergence` record with the place in the replay's code, the 1st, 2nd, 4th, 8th... time for each API and type.

**Clocks.** When a clock has no recorded reading, it goes on from the last one it gave, by as much as real time went on. Real time can lie
before that reading, and code that waits for a moment would then never see it come.

**Several pages with one address**, such as workers made from text, are told apart by which frame or worker they are among the others: `Path` in
[RECORDING.md](RECORDING.md). Where the recording does not say that, they get their tapes in the order in which they first asked something.

## What is handed back

| Kind | In a replay |
|---|---|
| number, text, true, false, null, undefined | put in place |
| buffers a call fills or returns: `getRandomValues`, `readPixels`, `getImageData`, `AnalyserNode.get...`, `getChannelData` | contents put in place |
| `Math.random` | its seed, one for each realm |
| clock and time zone from V8: `Date`, `getTimezoneOffset`, `toLocaleString` | put in place |
| `Temporal.Now`, the time given to `requestAnimationFrame` | put in place |
| plain objects and lists: `navigator.languages`, `resolvedOptions()` | made again from their JSON when they differ. Compared only when something in them could not be written down. `undefined` in them comes back as `null` |
| what a promise becomes, for the APIs in `kPromised`: `getHighEntropyValues`, `storage.estimate`, `decodingInfo`, `crypto.subtle.encrypt` and more | put in place. Kept under names such as `StorageManager.estimate result 3`, the fourth promise of this API. One that was broken is not turned into a kept one, or the other way round |
| `localStorage.name` and `getItem` | put in place, both as `Storage.getItem` |
| what `getComputedStyle` says, from the first animation or transition of the document on, also the `<animate>` of an SVG | put in place, both ways to ask as `CSSStyleDeclaration.computed`. Before that nothing is kept, because pages that measure fonts read thousands. |
| the address of a blob | the browser process keeps the blob under the recorded address. A new one is made when that is taken; for a `MediaSource` always |
| other objects | the real one. What is read from it has answers of its own |

Not covered: promises of other APIs, or with objects of the browser in them (`enumerateDevices`: what is read from those has answers of its own),
which names storage has (`'x' in localStorage`, `Object.keys(localStorage)`), input by a person, WebRTC, memory that threads share, and the code of
extensions, which runs beside the page. A clock read inside a browser function that is not in `kAnswered` is not noticed by any of this.

## One answer changed

`what_if` and `test` (`src/experiment.js`) replay a page with another answer to one API, next to a replay with nothing changed. Then a
recorded result can be the wrong one: the page encrypts another text, writes another cookie, draws something else, and would be given what
came of the old one. `src/read-back.js` finds these results:

| Why | Found by |
|---|---|
| the page put something else in | the records of both replays: arguments of `encrypt` and `sign`, writes of storage and cookies, `fillText`, arguments of `getParameter` and the like |
| the recording does not hold everything that goes in | the API, from the changed answer on: keys, storage written by name, other drawing, sound, sizes of elements |

From the first of them on, the browser works out the results of that API by itself. That needs two more replays, one with the change and one
with nothing changed:

- the one with nothing changed sends what was recorded: then the changed one is right, and its field is `changed` or the same;
- it does not: a field that did not change is in `not_known`. A key made with `generateKey` is new each time, so nothing that was encrypted
  with it can be told. `test` says `undecided` for such a field.

More results can follow from the new ones, so this goes on for at most three rounds. After that every field that stayed the same is not known.
`replays` in the answer says how many it took, 2 to 8, and `--replays N` gives a limit.

`try_script` looks at the inputs too and says `undecided` instead of `same` when the other script put something else in. `probe_map` with
`try` then says that it is not known whether an API matters.

What is compared (`src/sent-fields.js`):

| What | How |
|---|---|
| address, body, order of names, bytes of a request | as sent |
| order of requests (`src/request-moves.js`) | between requests that scripts of one page or one worker asked for. The one that changed places with most others is named first, then the next, `GET https://host/a#1 (order of requests)`: few, not always the fewest. What changes places between the runs with nothing changed is left out |
| messages of WebSockets, WebTransport and data channels | by connection and place: `WebSocket wss://host/path message#3 data`. The same letters as bytes and not as text are a difference in `(bytes)` |
| headers that no script can set (`Cookie`, `User-Agent`, `Origin`, `Sec-*` and the rest of Chromium's list) | not compared |
| headers that a script can set and the browser sets too (`Accept`, `Range`, `Cache-Control` ...) | only where a replay has them. No request of a replay goes to a server, and the browser adds its own on that way, so what a replay has was set in the page |
| `Referer` | between the two replays: on the way to a server it can be made shorter |
| cookies that a script can read | their values at the end of the run |

**WebSockets.** A replay opens no connection of its own. Since build 53 the engine takes the place of the server (`engine/socket_tape.h`,
`src/socket-table.js`): the page's connection opens as it did, gets each recorded message as soon as the page has sent as many as it had sent
then, and ends in the same way. What the page sends is compared with the recording and goes nowhere. A connection that the recording does not
have breaks at once. Where a message was recorded only in part, the messages end there.

In older builds, and always for WebTransport and data channels, the messages are missing: `not_compared` counts those of the
recording and names the connections, and "same" becomes `undecided`, also in `try_script` and `probe_map`. With `where`, `test` still decides about
fields that are in no message.
It names requests as well whose body one of the runs did not record. Their fields are left out in all runs, and as long as nothing else is different
the verdict is `undecided`.

Not covered: the order of a message and a request, or of messages of two connections, and of requests that no script or another thread asked
for. The answers of servers are the recorded ones, also to a request with other contents. A worker asks `WorkerNavigator`, which is
another API; `change.not_changed` names it.

## Another script in the place of a recorded one

`c1 try <session:script> [file]`, verb `try_script`: the page runs again with other code where one of its scripts stood, and every field it
sends is compared with the recording. Without a file it is the code as `deobfuscate` writes it.

- A script with an address gets another stored answer, a script in the HTML another piece of the page (`src/own-script.js`). Where the page or
  its policy names the digest of the script (`integrity`, `script-src 'sha256-...'`), the digest of the new text is put there, and the answer
  says how often. Code made while the page ran has no request, so it is refused.
- Recorded answers are matched by line, and other code has other lines. Both runs, the one with the recorded script and the one with the other,
  therefore get a tape without lines, where only the order counts.
- The answer is `same`, `different` or `undecided`, the last also when the new script never ran. Fields that differ between two runs of the
  recorded script are only counted.
- When something differs, the recorded script runs once more with nothing but a line break at the start of every function. If that changes what
  is sent too, the page looks at its own text or lines, and the answer says so.

## What is not recorded

A replay says how many recorded answers it gave again. That is no promise that the page saw nothing else: a value that comes from none of
the APIs above is made anew. These were found by reading them in a recording and in its replay:

| Value | Why it differs |
|---|---|
| `performance.toJSON()`, up to build 52 | holds the time origin and the timing of the page |
| `startTime` and `currentTime` of an animation, up to build 52 | come from the clock of the renderer |
| computed style of something that moves, before build 53 | follows from the moment it is read |
| the boundary of a `FormData` body, in its text and in `content-type` | random, made by Blink outside of `kAnswered` |
| names, files, descriptions and types of plugins (`Plugin`, `MimeType`) with Brave's shields on | made up by the key of the shields |
| session number and `ice-ufrag` of an `RTCPeerConnection` offer, and the `RTCCertificate` | random, made by WebRTC |

The list is what somebody looked for, so it can be longer. The report of a replay names these and says so.

What a page read of its plugins is in both recordings, so the two are compared (`src/unkept.js`). When a page or worker read other values, or
the same ones in another order, the replay does not count as the same, and the report names what differs. A session that was saved without
them, and whose recording is gone, says that nobody knows. Only which values there were is compared, not how often each was read.

## Records

`Answers` (60) belongs to a realm and holds packed entries in `Value`. The first of a realm has its address in `Url` and, in a replay, the
number of its tape in `Task` (from 1; 0 for none). They are written when the page's code has run, and at least every 100 ms while code runs,
so a process or worker that is ended loses little.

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
| 14 digest, since build 53 | kind, size in bytes, 8 bytes of digest (`HashText` in engine/answers.h) of a text that was not kept |

`AnswerText` (61) holds a text or buffer of more than 256 bytes: `Object` is its number, `Type` its kind. It is always written before the
entry that uses it. Together these may take 8 MB a second for each thread. A buffer past that is still kept while half of the ring is free, up to 256 MB for each thread; beyond that only the digest of an answer is written. A replay gives the browser's own answer there, and counts it as
the recorded one when the digest is the same.

`Tape` (62) is `Type` ("page" or "worker"), `Url`, `Path` and `Value`, packed the same way with all texts inside. `Order` holds the turns of the
thread for the first page of it: how many in a row, length of the reason, the reason; or length 0 and the number of one that came before. Page processes may not write it.

`Scripts` (75), also only written by our tools, is `Type`, `Url`, `Path` and `Value`: twelve varints for each script of that page, frame or
worker, in the order in which they came. Its number (each script of a recording has its own), those of the maker, line and column of the call
that made it (0 0 0 for none), FNV-1a of its address (0 for none), length and FNV-1a of its text, the same without the white space at both
ends, and what stands before that: units, ends of lines, and units on the first line of the code.

`ScriptMatch` (76) is written in a replay: `Script`, and in `Value` the number of the recorded script, whether the text is the same, ends of
lines and units on the first line before it now and then, and units before it now and then.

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

`Turns` say in which order the browser started code: timers, events, messages, answers. `c1 replay` names the first turn that came in another
order. Little of it follows by itself: answers of the network come at once and not after the time the server took, or later when they are
large, and timers are due at nearly the same time. So a replay holds what comes too early until it is its turn. One place decides who is
next, `core/c1/turn_order.cc`, and only in a replay; all others ask it.

| what | held | where it asks |
|---|---|---|
| timers | yes | `DOMTimer::Fired` |
| messages of dedicated workers, windows and ports | yes | see below |
| callbacks for a frame | yes, until the next frame | `FrameRequestCallbackCollection` |
| scripts with an address: async, in order, blocking the parser, deferred | yes | `ScriptRunner`, `HTMLParserScriptRunner` |
| the parser | it stops behind the recorded tag and goes on in its turn | `HTMLDocumentParser` |
| events from a queue (media and others), `load` and `error` of images | yes, when code listens | `EventQueue`, `ImageLoader` |
| the end of an answer of the network | since build 53, until the code has run that ran before it | `ResourceLoader`, through `ResourceLoadObserver::C1MustWait` |
| answers of the network among each other | yes, each until those before it are there | `src/answer-order.js` |
| module scripts, scripts without an address, answers given to `fetch` and XMLHttpRequest, all other events, promises, idle callbacks | no | |

- The order is there before the first code of a page runs, and not only with the first answer that it asks for (issue 114).
- Since build 53 the moment at which a promise of the browser lets code go on is a turn as well, `answered` and what was asked. Nothing is
  held for it, but a report names it when it came before or after other code than in the recording. A recording without such turns is
  compared without them.
- The tape of the first page of a thread carries the turns of the thread, with reasons as text, because their numbers differ between runs.
  `OrderBook` in `src/order.js` and `Describe()` in `recorder.cc` must make the same text. The event that hands over a message goes by the
  text of the message.
- A message names its sender: the path of a frame or worker, or the number of the port in its page. A turn in an inner frame also names that
  frame (`in 0/1`), because frames can run the same script.
- `DOMTimer::Fired`, `PostMessageToWorkerObject`, `WorkerGlobalScope::ReceiveMessage`, `LocalDOMWindow::DispatchPostMessage`,
  `LocalFrame::PostMessageEvent` and `MessagePort::DispatchMessageEvent` ask whether they are next. If not, they are put on a
  list and leave. The list is looked at after every turn. No thread is blocked, so nothing can lock up.
- What the recording does not have among the next 256 entries is not held. Two that read the same keep their own order. A script is looked
  for in the whole recording, because one that is ready far too early must not run.
- A callback for a frame that comes too early is kept for the next frame, and nothing is put on the list.
- What comes next may never come, because this run is another one. So waiting has an end, and what waits and comes first in the recording
  then goes first:
  - after 1 second, or after 10 while a page of the thread waits for an answer or its document still comes in. Not after 10 when a timer is
    next, which no answer brings, and not for requests that were open already when something was passed over: they may never end.
  - after 0.1 seconds when something of the same name was passed over before and has not come since.
  - A script more than 256 entries ahead is not let go this way. Only what is next is passed over.
- An answer that is held is let go when nothing in the order has moved for 1 second, and at once when its recorded place is more than 256
  entries away. Nothing ever waits for an answer because of this. What the page sees at its end is held with it: `load`, `img.complete`, the
  entry of a PerformanceObserver. Parts of a picture that are drawn while it loads are not held, nor are answers from the memory cache or
  those a script stands still for.
- After five of those in a row, or 30 seconds of such waiting in one thread, the order is given up and nothing is held any more. The report
  says so: which turn it waited for and what went first instead. These are per thread; a page with frames of other sites has several.
- Between threads nothing else is needed: a message cannot come before it was sent.

Which of two answers comes first is decided outside of the engine: `Fetch.requestPaused` holds every request, and `src/answer-order.js` answers
it when all that had ended before it have ended. The moments are kept with each request (`moments`: asked, begun, ended). What was asked for
after an answer had begun is not waited for, since it can come from that answer, as the scripts of a page do. When nothing moved for a second
(five while an answer is on its way) and the page is free, the missing ones are passed over and the gap `replay-order` counts them. After five
times in a row nothing is held. Sessions saved before have no moments and are answered at once.

Why it has to be held. Each of these is decided by real time, which no tape gives back:

- The HTML parser gives the thread back when it has worked for 10 ms (`GetDefaultTimedBudget` in `html_document_parser.cc`). Whether a redraw or an
  event comes between two scripts of the page depends on whether the first ended after 9.8 or 10.1 ms.
- The `error` or `load` of an image or script comes when its answer comes. An answer that is faster than the recorded one is as wrong as a slower one.
- While the head is parsed, Blink sends only two requests of medium priority at once (`resource_load_scheduler.cc`).

`same` in the report is the place of the first difference. It does not say how many turns came in order after that.

Known limits:

- A script is held by the address it was asked for. After a redirect, or with a `sourceURL` in it, the recording has another name, and it is
  not held. `c1 replay` still names the first turn that came in another order.
- An answer is given whole. A page that reads the first bytes of a long one, or only waits for its head, gets them where the end was.
- Between an answer and a timer or a message nothing decides yet but the engine: see the table.
- An older recording does not say where the parser stopped or when an answer ended. It is replayed with the rest.
- All answers go through one debugging connection as base64. A small script that was asked for together with 20 answers of 1 MB ran after
  780 ms in the recording and after 1,350 to 1,440 ms in three replays, with 92 to 173 redraws before it and not none
  (`test/replay-arrival.test.js`, issue 31). Now the redraws wait for it, so this costs time and no longer the order. Cheaper would be: the
  browser reads the answers from a file that the replay names, as it reads the tape, so that no byte goes through the connection; or, without
  a change to the engine, the small ones are handed over before the large ones. Neither is done.

**No waiting.** With `--c1-replay-fast`, which `src/replay.js` gives, a timer that is next in the order and already set goes off at once. The
clocks say what they said in the recording, so the page cannot tell.
