# Recording format, version 1

What the C++ hooks write and every tool reads. Defined in `engine/record_format.h`; read by `src/recording.js`.

## What a record says

| Part | Meaning |
|---|---|
| process | Stamped by the browser process, because a page's process cannot be trusted to name itself |
| stream | One per V8 isolate and thread: the page, each worker |
| realm | Which global inside that isolate: main page, iframe |
| sequence | Counts every record of the stream, including lost ones |
| time | Monotonic nanoseconds, for display only |
| kind and fields | What happened, as numbered, typed values |

## Rules

1. **Loss is always visible.** A missing sequence number is a lost record; a stream without `StreamEnd` was cut off. Replay
   refuses to call such a recording exact.
2. **Order comes from sequence and messages, not clocks.** Inside a stream the sequence is the order. Between streams, each
   message has an edge number shared by `MessageSend` and `MessageReceive`. Shared-memory races between threads are not covered
   by version 1.
3. **Strings stay as JavaScript has them:** Latin-1 or UTF-16, lone surrogates included.
4. **Stacks are script, line and column.** Function names and text come from the recorded script.
5. **Values over 1024 bytes** are split into `BlobPart` records. A value with a missing part reads as null and is reported.
6. **Numbers are permanent.** New kinds and fields get new numbers, and readers skip the ones they do not know.
7. **The browser process checks every record** with `ParseRecord` before writing it to disk.

## Kinds

| Group | Kinds |
|---|---|
| Structure | StreamBegin, StreamEnd, RealmBegin, RealmEnd, BlobPart, RingEnd (written by the browser process: the page process is gone, `Count` records were lost, and `Total` threads had numbers of calls they could not write any more), ProcessGone (also by the browser process, only when a page process ended unplanned: `Result` is Chromium's termination status, `Value` the exit code) |
| Agents | AgentDid (what an agent did: `Name`, `Value` its details as JSON, `Frame` the outermost frame of the tab, if there is one), PageClosed (`Frame`: the outermost frame of a tab that was closed). Written by the browser process, see [AGENTS.md](AGENTS.md) |
| Messages | MessageSend, MessageReceive |
| Test program | ClockRead, RandomRead, HostRead: only the small V8 program in `engine/v8` writes these. The browser writes Answers |
| Cause | Cause, Run (see below). TaskSchedule, TaskBegin and TaskEnd are reserved for replay and not written |
| Replay | Answers, AnswerText, Tape, Divergence, Turns: see [REPLAY.md](REPLAY.md). Looked: a variable somebody opened while script stood still, see [STEPPING.md](STEPPING.md) |
| Evidence | ScriptCompiled, ScriptSeen (the address of a script on a stack that was not recorded itself), FunctionSeen (the function around a position, the first time it is on a stack; `Offset` and `End` are where it starts and ends in the script's text, absent for code outside a function), CookieWrite, CookieRead, WasmCall (see below), Console (see below), ApiCall, Counts (how often things were called by now, see below), ApiAnswer (what a promise from an ApiCall became; both have the same `Edge`), RequestStart (who asked for something from the network: `Name` is the DevTools request id, `Stack` is empty when the HTML or the browser asked; a redirect is not a new start. Without a `Name` the browser process makes the request, for a new document or a worker's script; `Frame` says for which frame. Since build 53 `Flags` says what the request has to do with a style: 0 nothing, 1 the script in `Stack` changed the style that asks, 2 one of `Count` lines did and `Stack` is the last of them, both empty when none is known, 3 no script changed it. No `Flags` for a font: a style or a script can have asked, and that is not told apart), CookieOutcome (written by the browser process: whether a cookie was stored, and the rule that refused it) |
| V8 trace | PropertyLoad, PropertyStore, Call, Branch, Coverage, FunctionCode, Steps, Calls, Traced, Program, ContextNames, WasmSteps, Build (which V8 wrote the trace): only in a replay that was asked for a trace, see [TRACER.md](TRACER.md) |
| Network | NetworkRequest, NetworkResponse, NetworkData, SocketData, NetworkEnd (written by the network service, see below) |
| File | PartBegin (written by the browser process: what the date was at this moment of the recorder's clock) |

## Cookie writes

`engine/cookie_recorder.h` writes them; `engine/brave/third_party/blink/renderer/core/c1/recorder.cc` gathers the arguments. Working in our build:

| API | Hook | Reports |
|---|---|---|
| `document.cookie = x` | `CookieJar::SetCookie` in `core/loader/cookie_jar.cc` (Brave already overrides this file) | the whole assigned string, and whether Blink sent it on |
| `cookieStore.set`, `cookieStore.delete` | start of each, in `modules/cookie_store/cookie_store.cc` | name, value, domain, path, expiry |

- `Result` 1 means Blink passed the cookie on, not that it was stored. What became of it is in a `CookieOutcome`.
- Stacks hold up to 64 frames, innermost first. `Count` is how many there really were.
- To check in the browser: taking a stack with `v8::StackTrace` allocates on V8's heap, which rule 2 in DESIGN.md limits. If the
  integrity test sees it, walk the frames inside V8 instead.

## What became of a cookie

The network service decides. It reports to the browser process, where a hook in `content/browser/renderer_host/cookie_utils.cc` writes a
`CookieOutcome` for every cookie that a script or a server tried to set. Chromium reports only some refusals, so two small edits in
`services/network` make it report all.

- `Process` is the page process, `Stream` and `Sequence` are 0: the browser does not number its own records, and a page cannot write this kind.
- `Request` or `Task` is there when a server set the cookie. `Task` is the number of the network service, for pages, frames and moves to an
  address, which have no other one without a debugger (since build 53; before that, neither was there). Otherwise a script did, and the reader joins the outcome to the `CookieWrite` of the
  same process with the same name and value. The outcome comes about 100 ms later; after 3 seconds a write is shown as "outcome not seen".
- `Source` replaces name, value, domain and path when the cookie could not even be read.

## Network

`engine/brave/services/network/c1_network_recorder.cc` writes them, called from `services/network/url_loader.cc`, where every byte passes once.

- The network service has a ring of its own. In the file it is process 4294967295, stream 1. The browser process accepts nothing else from it, and no network record from a page process.
- `Task` tells requests apart. `Request` is the DevTools request number; the recorder sets it when no debugger does. `Process` is the page process that asked, 0 for the browser itself.
- A `NetworkRequest` with a `Url` starts a request, and again for each redirect that is followed. One without carries the method and headers that were really sent; an answer from the cache has none.
- `NetworkData` holds up to 32 KB of a body and its `Offset`. `Flags` 1 marks what the page sent. `NetworkEnd` has the error number, and in `Total` and `Count` the sizes received and sent, so a missing piece is always noticed.
- `Encoding` is set when the page process does the unpacking. The bytes are recorded packed, and `src/wire.js` unpacks them.
- The recorder never waits. Whatever does not fit in the ring is counted as lost.
- An upload with files or streams in it is not in memory when the request starts. It is recorded while it is read to be sent. When a redirect or a retry sends it again, it is recorded once.
- A WebSocket is one request that stays open. `SocketData` holds a piece of a message: `Type` is the opcode (1 text, 2 binary, 0 more of the message before), `Flags` 1 means the page sent it and 2 that the message ends here, and `Offset` counts each direction by itself. Its `NetworkEnd` has the close code in `Flags` and the reason in `Reason`. The network service does not know the DevTools number of a socket, so it is joined to the script that opened it by process, address and time.
- WebTransport is recorded like a WebSocket. Its `NetworkRequest` has `Method` "WebTransport"; `Channel` in `SocketData` is the stream, and a piece without one is a datagram. The network service does not know which page opened it, so it is joined by address and time.
- Requests of private, guest and Tor windows are not recorded, and neither are those the browser makes for itself outside a profile: inside the network service both look the same. A request is only written when it was let in at its start. `--c1-record-private` records them too, and then the `NetworkRequest` with the `Url` has `Flags` 1.

## WebRTC

A page process writes `PeerData`, because outside of it everything is encrypted.

- `Channel` tells data channels and connections apart, unique inside a process. `Name` is the label of a data channel.
- `Type`: 1 text, 2 binary, 3 a connection description, 4 an address candidate. `Flags` 1 means it is this side's own.
- `Value` holds at most 64 KB of a message; `Total` is its real size.
- `src/peers.js` makes one conversation per channel, and one per connection for how it was set up.
- Of one conversation 2,000 messages and 32 MB stay in memory, the first and the newest. Readings are looked for in each
  message when it comes, so one that made room is not lost for `follow`.
- Not covered: picture and sound.

## Causes

Why did this code run? `engine/causes.h` keeps the numbers, `recorder.cc` fills them in, `src/cause.js` reads them.

- A `Cause` record describes one reason and gives it a number (`Task`), unique inside its stream. Every other record made by running code carries the number of its reason in `Cause`, and so does a `Cause` itself, which makes the chain: click, timer, message, request.
- `Type`: 1 something that was asked for and done later (`Name` is `setTimeout`, `requestAnimationFrame`, `PendingScript`..., `Stack` is who asked, `Value` how many milliseconds a timer was set for), 2 an event, 3 a function the browser called back, 4 a promise the browser kept (`Name` is the API), 5 a message (`Edge` is its number; the reasons of the sender go on from there), 6 several promises kept at once, so that which one mattered is not known, 7 a script that ran for the first time (`Script`).
- The same reason in the same place, brought about by the same thing, is written once and keeps its number. A timer that sets itself again is the same reason, not a longer chain, so `Value` is that of the first time.
- Events and callbacks only count when the browser started them. When a script runs already, its stack tells who did.
- Memory is limited: after 50000 reasons in one thread old ones are forgotten and get new numbers, and at most 20000 waiting tasks and promises are remembered.
- A `Run` says that the browser started a function or script: where it is (`Script`, `Line`, `Column`, `Name`), how often since the last such record (`Count`) and how many nanoseconds that took (`Total`). `Type` 1 is a script's first run. The first run is written at once, the rest within a second; when a page process is killed, its last second can be missing (`ended`, see API calls).
- The first script of a worker has no `Cause`; `src/worker-starts.js` joins it to the `RequestStart` of the page by its address, its `Path` and the time. When several starts fit, `why` ends in a gap that says so.
- After an `await` the reason is what let the code go on. Promises of the page's own in between are not listed.
- A page that polls has one round of its chain many times. From three equal rounds on (up to 8 records each) the first is told, then `the last 2 steps, 39 more times`, then what was before them (`src/repeated-steps.js`). Rounds whose timers waited for another time count as equal, and the line says so. At most 24 steps are told and 2,000 records followed; a longer chain ends in a gap that says it goes on.

## Recording into a folder

`--c1-record-folder=FOLDER` records into parts named `c1-<start>-<number>.c1rec`, 128 MB each (`--c1-record-part-mb`). When all of them are over 4096 MB (`--c1-record-keep-mb`), the oldest are removed; other files in the folder are never touched. A part never ends inside a record. Scripts and pages are only described the first time, so parts are read together, and what a removed part described is missing.

**Settings** (since build 53) are in `C1 settings.json` beside the profiles. They hold from the next start on, and a switch wins over them.
`chrome://c1/settings/<JSON>` changes those that are named, and `settings` in `chrome://c1/state` has all of them, with `restart` when they
differ from what the browser goes by now. Agents see neither.

| Name | Meaning | Usually |
|---|---|---|
| `private` | Private, guest and Tor windows are recorded too; like `--c1-record-private` | `false` |
| `session_mb` | Size of a session; its oldest parts go first. 128 to 1048576 | `1024` |
| `keep` | Each session is moved to "C1 recordings" when the browser closes, and after a crash at the next start | `false` |
| `kept_mb` | Size of all sessions kept in this way; the oldest go first, the newest stays. What somebody kept by hand is never removed | `10240` |
| `every_call` | A list of sites, or `true` for all; like `--c1-record-all` | `[]` |

- `automatic` in the state says that this session is kept because of `keep`. `keep/` makes it one that somebody kept by hand.
- The beginning of a session is gone when the first of `parts` has a number above 1.
- What is of a private window says so: `Flags` 1 in `RealmBegin` and in the `NetworkRequest` with the `Url`, 2 in `StreamBegin`, 8 in
  `CookieOutcome`. A thread says it in its first record, so it is known also when that of a page is lost. Agents never see any of it
  (docs/AGENTS.md). In the C1 page these pages carry "private window".

## Without any switch

C1 then records into `C1 session` in the profile folder: parts of 64 MB, at most 1024 MB, removed when the browser closes unless somebody
keeps them ([INTERFACE.md](INTERFACE.md)). `--c1-no-record` turns this off.

## From the page to the file

1. The page process makes the shared ring at its first record, so nothing waits for a connection, and sends it to the browser.
2. The browser process empties every ring 20 times a second, checks each record and appends it to the file.
3. When a page process ends or crashes, the browser reads what is left and writes `RingEnd` with the number of lost records.

### When everything is in the file

The order `written` (`C1.order` of an agent, `Recording::WriteOut()` in the browser) answers when **every record that was begun before the
browser process got the order is in the file**. The browser notes how far each ring is reserved at that moment and reads until it is there, so this is no
matter of time. No page has to do anything for it. The answer is the state, whose last part is the one written to, with `written`:

| Field | Meaning |
|---|---|
| `failed` | the file cannot be written any more, for example because the disk is full. Then nothing below holds |
| `process` | the number that its records have. The network service is 4294967295 |
| `state` | `whole`: every record it had begun is there, except the lost ones. `stopped`: after a second a thread was still in the middle of a record; what came after that is missing. `damaged`: its ring held something that is no record and is not read any more. `ended`: it ended after the question; its `RingEnd` says the rest |
| `lost` | records it could not write because its ring was full, since it began |
| `counting` | threads that have counted calls and not written the numbers yet |

- **A page that hangs** in a loop is `whole`: its memory is read without its help. One that was halted while it wrote a record is `stopped`.
- **A process that had ended before** is not named. Its ring was read to the end and its `RingEnd` is in the file.
- **Not included** is what a page still holds itself: the last numbers of counted calls (at most a second old, see "Last numbers"),
  recorded answers and turns (at most 100 ms while script runs), and a process so new that its ring has not reached the browser.
- "In the file" means given to the system. A computer that loses its power can still lose it.

`--c1-record=FILE` writes one file. An existing file is never overwritten, and a page process never learns the path. With
`--c1-no-record` nothing is recorded and V8 runs its normal machine code.

## The end

The processes of the browser write the last records while it closes. That took 0.5 to 1.6 seconds on a calm computer and 6, 20 and 81 with 16
busy processes beside it. A browser that is ended by force before leaves streams without an end. So `src/browser-end.js` waits as long as the
recording grows or the browser and its processes use computing time (1 % of a processor or more, asked from Windows after the first three
seconds). It is ended by force after 20 seconds without either, or when it has only computed and written nothing for 3 minutes. The session, the
trace or the import then says so and names the streams without an end. A recording that goes on growing is waited for without a limit.

## Stops

Somebody asked in the C1 page that script stops after a chosen API. `Pause` with `Type` 1 is written the moment it does: the API, the
stack, and in `Locals` the variables of the innermost functions as JSON, `[{"fn": "look", "vars": [["local", "secret", "\"word\"", false]]}]`. The last value says whether `look` has
more to say about it, see [STEPPING.md](STEPPING.md).
`Pause` with `Type` 2 and the same `Task` says that it went on. The code is `core/c1/stops.cc`; V8's debugger is never switched on, so
nothing about the page changes except the time that goes by. The names come from the browser process over `PageControl` in `c1.mojom`.
For an API whose every call is kept, `Offset` is the number of this call; [STEPPING.md](STEPPING.md) has the rest.

## Which frame or worker

`Path` in `RealmBegin`, in the first `Answers` of a realm and in `Tape`: `0/2` is the third frame of the page, `0/2/w1` the first worker that
frame started. Workers made from text and frames with `srcdoc` all have the same address, and only this tells them apart. Shared and service
workers have none. In a `Cause` of the type message, `Path` is the worker that sent it.

## API calls

Every call from JavaScript to a browser API passes two places in V8: `InvokeFunctionCallback` in `src/api/api.cc`, which V8 uses
when any execution mode bit is set, and `CallOrConstruct` in `api-arguments-inl.h`. The recorder sets a bit of its own. That
covers functions, getters, setters and constructors in pages, iframes and workers, without changing a script object.

- **Names** come from the engine's own template, so a page cannot fake them.
- **Values** are copied without running script. Buffers are read after the call, so a buffer the call filled is seen filled.
- **Which calls are written** is decided in `engine/api_calls.h`. Up to build 52: each calling line and result of APIs that reveal the
  visitor, for the first 2,000 calls of an API on a thread. All others are counted. Both are written the 1st, 2nd, 4th, 8th... time.
- **Since build 53** the first calls of every API have their line, arguments and result, and the list only decides how many:

  | API | Looked at closely, on a thread | After that, for each line | Long values kept whole |
  |---|---|---|---|
  | Reveals the visitor or keeps something of it (`kWatched`) | 2,000 | 2,000 | 2 MB |
  | Any other | 200 | 50 | 256 KB |
  | Builds or moves the page (`kBusy`; `Flags` 2) | 20 | none | 64 KB |

  Of one line, calls with another result or other arguments are kept apart. To find a line after the first limit V8 is asked who calls, at
  most a million times on a thread. A line that V8 compiles again counts as a new one, so it can get its number more than once.
- **`--c1-record-all=example.com,localhost:8080`**, or without a value for every site: every call of these sites and of the frames in their
  pages is written, also of WASM, and the page waits when the browser cannot write as fast. Only the limits of a single value stay: 256K
  characters, 64 KB of bytes. The oldest parts of a recording still go when it is over its size.
- **Databases** (since 53): `put` and `add` of an `IDBObjectStore` have the value and the key. What a request returns is read from
  `IDBRequest.result` later; an `ApiAnswer` with the same `Edge` as the call of `get` then has it too. What is stored in a `Cache` is an
  argument of `new Response` or a body from the network, and what comes out is the answer of `text()` or `json()`. Since build 54 that holds
  for `blob()` and `body` too, for JSON, plain text and answers without a type. The answer of `blob()` has the bytes of the blob. What is read
  from the stream that `body` or `textStream()` gave comes in parts, each an `ApiAnswer` with the `Edge` of that call; `Flags` 1 says that more
  can follow. Of one body the first 256 KB are kept. Not recorded: `formData()`, and what a clone holds that nobody reads.
- **A call that throws** has the kind `threw` instead of a result. Since build 53 it has its line and arguments too, so it is known who
  tried `new Navigator()`. Not recorded: what V8 refuses before it asks the browser, such as a getter called on a wrong object.
- `chrome.loadTimes()` and `chrome.csi()` come from the renderer and not from Blink. Recorded since build 53.
- `Count` is how often this line got this result in this realm, `Total` how often the API was called on this thread. Without `Count` the
  call was only counted. `Before` is how many of the `Count` were told already, so `Count - Before` calls are new.
- Measured twice: 68 and 136 ns more per call in a loop of a million calls that V8 had optimised.

**Last numbers.** After 100 calls these records say 64. The rest comes in a `Counts` record for each realm, about a second after a number
changed, when a frame goes and when a thread ends. `src/last-counts.js` reads them.

| Field | Meaning |
|---|---|
| Total | Pairs of varints: the number (`Sequence`) of an `ApiCall` of this thread that names the API, and how often it was called in this realm |
| Count | The same for one line with one result: the number of its last `ApiCall`, and what its `Count` is now |
| Offset | Nanoseconds since the first of these calls |

- `Flags` 1 in `StreamBegin` says that a thread writes them. Then all numbers are exact, except in these cases, and `Session.least` names the
  process and the reason: `old` (no such flag), `lost` (records did not fit into the ring), `ended`.
- `ended`: the ring counts the threads that have not written their numbers yet, and `Total` in `RingEnd` is that count when the process was
  gone. More than 0 means that up to a second of calls is missing. A page that was quiet for a second before it closed is complete.
- While a page is open its numbers are at most a second old, or as old as its longest script run.

**Accesses by name.** `localStorage.name` calls no function. Since build 52 it has an `ApiCall` with `Flags` 1 all the same, named after the
function that does the same, with the key, the value and the line:

| Code | Recorded as | Since |
|---|---|---|
| `localStorage.id`, `localStorage['id']`, also of `sessionStorage`, also inside `JSON.stringify` and `{...localStorage}` | `Storage.getItem` | 52 |
| `localStorage.id = 'x'`, `Reflect.set`, `Object.assign`, `Object.defineProperty` | `Storage.setItem` | 52 |
| `delete localStorage.id` | `Storage.removeItem` | 52 |
| `getComputedStyle(x).color`, `x.style.color` | `CSSStyleDeclaration.getPropertyValue` | 52 |
| `navigator.plugins['...']`, `navigator.mimeTypes['...']` | `namedItem` | 52 |
| the same of `localStorage` with a number as the name, such as `localStorage[7]` | as above | 53 |
| `navigator.plugins[0]`, `navigator.mimeTypes[0]`, and the types of one plugin | `item`, `namedItem` | 53 |
| `'id' in localStorage`, `hasOwnProperty` | `Storage.in`, true or false | 53 |
| `Object.keys(localStorage)`, `for (k in localStorage)` | `Storage.keys` with all names, then `Storage.in` for each | 53 |
| `'color' in style` | `CSSStyleDeclaration.in` | 53 |
| `x.style.color = 'red'` | `CSSStyleDeclaration.setProperty` | 53 |
| Any other list by its index: `NodeList`, `HTMLCollection`, `document.all`, `DOMTokenList`, `DOMRectList`, `getComputedStyle(x)[0]` | `item` of that interface | 53 |
| The same by name: `form.email`, `document.name_of_a_form`, `window.name_of_a_frame`, `x.dataset.id` | `namedItem` of that interface | 53 |
| `[...list]` where V8 asks for the whole list at once | `values` | 53 |

The last three come from V8 (`SetListHook`), so a list that a new version of Chromium brings is covered as well. An index that
is not there has the answer `undefined`; a name that is not there, `form.nothing`, leaves no record. Lists of the page are busy APIs, so a loop leaves its first 20 and then a count.

**In older recordings** the `Answers` for a replay have the reads as `Storage.getItem`, and `src/property-reads.js` makes events of them:
`read by name`, with the line and the value. For those:

- The name is taken from the code at that line: `.id` and `['id']`. For `[key]` it is not known.
- Of one line the first 5,000 different values are an event each. All others are one event without a value (`isRest`), and `gaps` counts them.
- How often: the answers minus the counted calls of `getItem()`, so the total of an API is exact where the counter is.
- A line gets what is surely its own. Equal answers in a row are one entry with the first line, and can hold calls and other lines too, so it
  counts once for that line.
- The time is the one when the answers were written, up to 0.1 s of running code later. What started the read is not known.
- Writes, styles and plugins are in no record of them.
- Calls that code of another world makes (Brave, an extension) have a realm, and so a number, of their own.
- Up to build 52, after 2,000 calls of a watched API on a thread only the API is counted and no longer the line.

What else is recorded:

- **Plain objects and lists** in results are copied as JSON (kind `json`), up to 64K characters. Properties that would call a function are left
  out, because calling it could be noticed.
- **Long values** (over 1 KB) are kept whole until an API has used its share on a thread (table above). After that only their first 1 KB is, and the kind says
  how long the value really was.
- **Answers that arrive later:** the recorder keeps the promise and looks at its state after the page's own code has run. It never adds
  a reaction to it. At most 1,000 promises per thread are waited for.
- **What V8 itself tells a page** is written as an ApiCall too: `Date.now` and `new Date()`, the time zone offset, dates as text, every
  `Intl` `resolvedOptions`, `Intl.supportedValuesOf`, error stacks and `JSON.stringify`.
- **Listening for input** (`addEventListener`, `onmousemove = ...`) counts per kind of event. `sensors` builds its map from this.
- **What was told about the computer** is listed by `identity <recording>` (`src/identity.js`), with the answers that cannot all be true.
  Each answer claims all that it can mean: "Linux armv81" is Linux, Android or Chrome OS. A topic contradicts itself when nothing is left
  that all its answers can mean. What Brave changes for each site (processors, memory), a language list that is shorter in the header, and
  an offset that is none of the zone in that year are told as not sure. Compared are user agent, client hints in headers and from
  `getHighEntropyValues`, platform, architecture, engine, version, languages, time zone, screen and WebGL renderer. Fonts and audio are
  listed only. The extra blanks that Brave puts into the user agent do not count.
- **Processors and memory can differ inside one visit, and that is Brave.** It makes both numbers up from a token of a site. The page,
  frames of every site, sandboxed frames and dedicated workers (`blob:`, `data:`, module, nested) use the token of the site in the address
  bar; a shared or a service worker uses that of its own origin. So in a frame of another site these two are told other numbers than the
  frame that started them. Two visits each in plain Brave and in C1, with Shields on, gave the same split of 34 contexts.

Not covered: `Math`, whose last digits differ between machines, clock reads that V8 has optimised into the page's own code, single date fields
such as `getHours`, and answers inside answers (a promise's result that is itself an API object).
V8 must run with `--no-turbo-fast-api-calls`, which the browser process adds; if it is missing
the recording says so. Timing can still show that something is slower. The integrity gate has to measure that.

## WASM

A `WasmCall` is one call between JavaScript and a WASM module: `Type` 1 when JavaScript called into WASM, 2 when WASM called an import.

| Field | Meaning |
|---|---|
| Module | Digest of the module's bytes: the same module has the same number on every page and visit |
| Script, Function | The module on this thread, as stack frames name it, and the function's number in it. Imports are counted first |
| Api, Name | For an import the module and name it is imported as; for an export its name. Taken from the module, so the page chose them |
| Argument, ValueKind | The arguments, then the results. `End` says how many are arguments. `i32`, `i64` (64 bits without a sign), `f32`, `f64`; of a `reference` or `null` only the kind. `other`: JavaScript gave something else where WASM wants a number, and V8 converts it after the record is written |
| Flags 1 | There were more than 16 arguments or 16 results; the rest is left out |
| Result 0 | It threw |
| Count, Total | How often this line made this call with these values and this outcome; how often the function was called this way on this thread |
| Stack | Taken when the call began. The innermost place is the caller, for an import the byte offset in the module |
| Memory, Offset | The start (up to 256 bytes) of what arguments number `Offset` and the next could point at |

- **How.** V8 has one shared wrapper for each direction and compiles faster ones for functions that are called often. While recording,
  functions keep the shared one, which tells the recorder (`engine/v8-src/src/api/c1-wasm-calls.h`). Without recording it only compares a
  number it has loaded anyway. No function is wrapped or replaced, and stacks stay as they are.
- **Which calls are written** is decided in `engine/wasm_calls.h`. For the first 1,000 calls of a function: each calling line with each
  different set of values, the 1st, 2nd, 4th, 8th... time. After that the 1024th, 2048th... call. All modules of a thread together may
  write 4 MB a second; what is over is only counted.
- **`Total` is exact.** A record with nothing but the function and `Total` follows about a second after the calls and when a worker ends.
  When a page process is killed, its last second of counts is missing.
- **Order.** A record is written when the call ends, so calls made during another come before it. A call that never returns only shows in
  `Total`.
- **`Memory` is a guess.** The first two neighbouring `i32` arguments that fit into the module's first memory are taken for address and length,
  and copied before the call runs. A width and a height can look the same. If another thread writes to shared memory at that moment, the
  copy can be a mixture.
- V8 replaces some imports, such as `Math.sin` and `DataView` methods, with its own code. It does not while recording, so they show up as
  calls and take longer.
- **What a page could notice:** time, and how deep JavaScript and WASM can call each other before the stack is full. V8's compiled wrappers
  use less stack than the shared ones, so that depth is about 980 calls while recording and grows to about 4,000 without. The first try is
  equal in both cases.

Not covered:

- imports that suspend WASM (`WebAssembly.Suspending`). For `WebAssembly.promising` the call into WASM is recorded, and its result, a promise, as `other`
- the string functions built into V8 that a module asks for when it is compiled (`builtins: ['js-string']`)
- one module calling another directly: no JavaScript takes part
- functions made with `new WebAssembly.Function`, which is still behind a flag
- WASM run by V8's interpreter, which Brave uses where the JIT is switched off for a site. The recording then says that calls can be missing.

V8 must run with `--no-turbo-inline-js-wasm-calls --no-wasm-in-js-inlining-body --no-wasm-in-js-inlining-wrapper`, which the browser
process adds. If one is missing, the recording says so.

## Console

A `Console` record is what a page, frame or worker wrote to its console, or an error that nobody caught.

- **Where all of it passes.** Every function of `console` is built into V8 and goes through `ConsoleCall` in `builtins-console.cc`, before V8
  asks whether anybody listens. The hook stands there (`engine/v8-src/src/api/c1-console-calls.h`), so it is the same with developer tools
  open and closed, and `console.log` stays the function it was. Uncaught errors pass `ExecutionContext::DispatchErrorEvent`, rejected
  promises `RejectedPromises`. Those edits are in `engine/patches`.
- **How a page could notice, and what is done about it.**
  - It logs an object with a getter, `toString`, `valueOf`, `Symbol.toPrimitive` or a proxy, and waits for its code to run. Values are read
    from memory without calling anything (`console_preview.cc`), and V8 is told to refuse script meanwhile. What only script could tell is
    named and not read. What the standard itself converts for `%s` and `%d` runs once, as without C1.
  - `Error.prepareStackTrace` or a getter `stack`. `stack` is never read: V8 gives the
    calls it kept, which it does in every browser and without developer tools.
  - The clock: a large object with `console.table` against `console.log`, or a hundred thousand lines. One call reads at most 200 values
    and 8,192 characters, whichever function it is, and a thread spends at most 10 ms at once and then 1 % of its time, and 1 MB and then
    1 MB a second (`engine/console_calls.h`). Nothing waits. Lines above that are counted, by function and realm.

| Type | What | Fields |
|---|---|---|
| 1 | A line | `Name` the function, or `uncaught` or `rejected`. `Stack`, `Cause`. `Total` how many values there were, `Argument` and `ValueKind` those that were kept. For an error `Reason` is the browser's message and `Flags` 1 says that the page called `preventDefault` |
| 2 | The line with the number `Edge` came again | `Count` how often in all by now, `Offset` the ns from the first to the last. Only the same function at the same place, with the same cause and the same plain values, and nothing in between |
| 3 | Lines that were only counted | `Name`, and `Total` how many of them by now |
| 4 | The rejection with the number `Edge` was handled after all | |

A plain value is written as elsewhere. Anything else has the kind `preview`, which is JSON. Strings, numbers, `true`, `false` and `null`
stand for themselves. The rest is an object with the form in `k`:

| `k` | Further fields |
|---|---|
| `object`, `array`, `function`, `error`, `boxed` | `c` class, `p` own properties as `[name, value]`, `m` how many more there are, `n` length of an array, `closed` nothing of it could be read. A function has its name in `t` and `at` `[script, offset]`; an error its message in `t`, `name`, `cause` and its calls in `s` as `[script, line, column, function]`, or as text in `st` once the page has read `stack`; a boxed value `v` |
| `map`, `set` | `n` size, `e` entries |
| `date`, `bytes`, `regexp`, `symbol`, `bigint`, `number`, `text` | `n` the time, or a length, and `t` the text. `number` is `-0`, `NaN` or an infinity, `text` the beginning of a longer string |
| `promise` | `t` its state, `v` its value |
| `node`, `browser` | An object of the browser: `c` its class, and for an element `t` its tag |
| `getter`, `proxy`, `closed`, `again`, `hole`, `undefined`, `unknown` | Not read, lies too deep, an object it lies in itself, an empty place |

Not in it: asserts that hold, since V8 does not pass them on, and what the browser itself writes there, such as a refused request or a
broken policy. An error in a worker is written by the worker and not again by the page that started it.

## Scripts

V8 reports every script that is about to run to one function, `Debug::OnAfterCompile`. The recorder is told there too, whether or not
a debugger is attached: files, scripts in HTML, `eval`, `new Function`, blobs, workers, WASM modules, and code from the browser's cache.

- `ScriptCompiled` holds the number that stack frames use, `Type` (0 file, 1 eval or `new Function`, 2 WASM), `Url`, the full text or
  module bytes in `Source`, and the stack of the code that made it.
- `Name` is what the code calls itself in a `sourceURL` comment. The page chooses it, so it is not evidence.
- `Line` and `Column` say where the script starts in its file. Positions on a stack count from the start of the file, not the script.
- `eval` of the same text at the same place gives one record: V8 reuses the script.
- `Result` 0 marks a script with a syntax error. It never ran, and has no stack, because an exception is on its way out at that moment.

Not covered: the text of functions that were never part of a script.

## Whose code it was

A realm with a `World` belongs to Brave or an extension: code that shares the page's document but has its own globals. `Name` says
which one, when it has a name. Brave Shields also puts code into the page's own world.
V8 hides that caller from the page's stack, so `ScriptCompiled` names it in `ParentRealm`. Having no address and no caller proves
nothing by itself: `setTimeout("code")` looks the same. When an extension asks the browser to run code in the page's world
(`world: MAIN`), `Native` 1 marks the script. The recorder knows that it came from outside, but not from which extension.

## Messages

`MessageSend` has what was sent (`Value`), the sending line (`Stack`) and an `Edge` number; `MessageReceive` has the same number, written just before
the receiving code runs. That is the order between threads and processes. Covered: `postMessage` between windows and frames, also in another
process, dedicated workers, and message ports, which shared workers use too. Chromium numbers most messages itself. For ports and frames in
another process the number travels in a field that Chromium sends along for its debugger, so the message a page sees does not change.

BroadcastChannel and messages to and from service workers are covered too; one broadcast has one `MessageSend` and a `MessageReceive` for every
channel that listens.

Not covered: memory shared between threads.

## The browser it was made with

No record holds a version or a flag of V8 yet; the number in `StreamBegin` is that of this format. Counts depend on both, so whoever opens the
browser writes them beside the recording (`build` in the settings of a session, src/build.js): Chrome, Brave, V8, and the flags. For the
browser that is open now, Brave writes its version into the profile. Everything else is "version not recorded".

- Flags: every page that is recorded runs with four flags against inlined calls, and one that is traced without Sparkplug, Maglev and
  Turbofan. `--js-flags` takes the place of all of them.
- A bundle carries what is known, and only what looks like a version or a flag is read from it.

## Brave's shields

No record says yet how the shields stood in a page, and none holds the key by which they change canvas, audio and some names. Both are
planned for the next batch of the engine (PLAN.md). What will hold for the key:

- It is as private as the cookies in the same file. It goes into an offline replay and nowhere else: no page on the network gets it, no
  verb, export, bundle or agent shows it, and the filter for secrets knows it.
- Brave makes it of two parts. The one for the site stays in the profile with the settings of the site. The other is made anew at each
  start of the browser, so a recorded key is of no use after the next start. With the feature `BraveFarblingTokenReset` turned off the
  second part is missing, and the key lasts as long as the settings of the site.
- `AudioBuffer.getChannelData` multiplies the buffer in place at every read. A page that reads one buffer twice sees two results.

## Giving a recording away

`c1 share RECORDING FILE` writes a copy in which other people can check a finding: which code ran, what it called, in which order, and
whom it wrote to. `src/share.js` makes it with two rules that do not rest on each other.

1. **Only what is named is kept.** Each kind of record has a list of the fields that stay. Values, arguments, texts, bodies, messages,
   lines of the console, cookie values and WASM memory are replaced by `<removed>`, or `<removed 7>` for a longer text, so that the same one can be seen again in
   another place. Bodies keep their length. A kind that nobody has put on the list leaves only its number. Addresses lose
   everything behind `?` and `#`, and a part of a path stays only if it is made of words that C1 knows, a date, a version or a
   number of up to four digits. Any other becomes `removed-3`, with the same number for the same part. Of headers the names stay, and the values of a few
   such as `content-type`. Code stays if it is a file of its own. Code in a page, `eval` and `new Function` can hold what a server wrote for
   one person, so it is left out until somebody names it with `--keep NUMBER`.
2. **What is known to be secret is looked for in all that is kept**, and once more in the finished file, read in four ways. If something is
   left there, no file is written. Known are cookies, stored values, passwords, headers that open an account, the name of the user and the
   computer, and whatever `--hide TEXT` names. In code they are written over with as many `x`, so that every line and column stays true.

`test/share.test.js` plants 14 secrets in every field of every kind of record, in 28 spellings: plain, percent-encoded once and twice, JSON,
base64 in all positions and twice, hex, UTF-16, codes of characters, escapes, HTML, backwards, rot13, letter by letter, and pieces of ten
characters. It looks for them with code of its own. `test/share-browser.test.js` does the same with a recording that the browser wrote.

What it cannot do:

- A code or a name that happens to be a known word stays in a path; of random codes in ten forms at most 1 in 100 does. Harmless words C1
  does not know are taken out too. The command lists every address as it is in the copy, so that a person can read them first.
- A text in a kept file that nobody marked as a secret stays, for example a name in a script that a server made for one person. The command
  lists the kept files and hosts so that a person can read them first.
- A secret that was hashed, encrypted or cut into pieces shorter than eight characters is not found in code. In values it is gone anyway.
- `follow`, `find` and everything else that compares values finds nothing in the copy. `overview`, `events`, `why`, `scripts` and `source` work.
- The traces of V8 (`Steps` and the like) are left out as a whole, because they hold every value. Who wants to check a VM traces the
  script again.
- Hosts, times since the start and the number of calls stay. They can tell what kind of visit it was. The date is taken out.
- It takes about five seconds for each megabyte.
