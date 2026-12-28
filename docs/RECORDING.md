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
| Structure | StreamBegin, StreamEnd, RealmBegin, RealmEnd, BlobPart, RingEnd (written by the browser process: the page process is gone, and this many records were lost) |
| Replay inputs | ClockRead, RandomRead, HostRead, TaskBegin, TaskEnd, MessageSend, MessageReceive |
| Cause | TaskSchedule, joined to TaskBegin by an edge number |
| Evidence | ScriptCompiled, ScriptSeen (the address of a script on a stack that was not recorded itself), FunctionSeen (the function around a position, the first time it is on a stack; `Offset` and `End` are where it starts and ends in the script's text, absent for code outside a function), CookieWrite, CookieRead, ApiCall, ApiAnswer (what a promise from an ApiCall became; both have the same `Edge`), RequestStart (who asked for something from the network: `Name` is the DevTools request id, `Stack` is empty when the HTML or the browser asked; a redirect is not a new start. Without a `Name` the browser process makes the request, for a new document or a worker's script; `Frame` says for which frame), CookieOutcome (written by the browser process: whether a cookie was stored, and the rule that refused it) |
| V8 trace | PropertyLoad, PropertyStore, Call, Branch, Coverage |
| Network | NetworkRequest, NetworkResponse, NetworkData, NetworkEnd (written by the network service, see below) |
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
- `Request` is there when a server set the cookie. Otherwise a script did, and the reader joins the outcome to the `CookieWrite` of the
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
- Not covered: WebSocket frames, and uploads from files or streams.

## Recording into a folder

`--c1-record-folder=FOLDER` records into parts named `c1-<start>-<number>.c1rec`, 128 MB each (`--c1-record-part-mb`). When all of them are over 4096 MB (`--c1-record-keep-mb`), the oldest are removed; other files in the folder are never touched. A part never ends inside a record. Scripts and pages are only described the first time, so parts are read together, and what a removed part described is missing.

## From the page to the file

1. The page process makes the shared ring at its first record, so nothing waits for a connection, and sends it to the browser.
2. The browser process empties every ring 20 times a second, checks each record and appends it to the file.
3. When a page process ends or crashes, the browser reads what is left and writes `RingEnd` with the number of lost records.

Start with `--c1-record=FILE`. An existing file is never overwritten, and a page process never learns the path. Without the switch
nothing is recorded and V8 runs its normal machine code.

## API calls

Every call from JavaScript to a browser API passes two places in V8: `InvokeFunctionCallback` in `src/api/api.cc`, which V8 uses
when any execution mode bit is set, and `CallOrConstruct` in `api-arguments-inl.h`. The recorder sets a bit of its own. That
covers functions, getters, setters and constructors in pages, iframes and workers, without changing a script object.

- **Names** come from the engine's own template, so a page cannot fake them.
- **Values** are copied without running script. Buffers are read after the call, so a buffer the call filled is seen filled.
- **Which calls are written** is decided in `engine/api_calls.h`. APIs that reveal the visitor: each calling line and result, for the
  first 2,000 calls of an API on a thread. All others are counted. Both are written the 1st, 2nd, 4th, 8th... time.
- `Count` is how often this line got this result, `Total` how often the API was called on this thread. Without `Count` the call was
  only counted.
- Measured twice: 68 and 136 ns more per call in a loop of a million calls that V8 had optimised.

- **Plain objects and lists** in results are copied as JSON (kind `json`), up to 64K characters. Properties that would call a function are left
  out, because calling it could be noticed.
- **Long values** (over 1 KB) are kept whole until an API has used 2 MB on a thread. After that only their first 1 KB is, and the kind says
  how long the value really was.
- **Answers that arrive later:** the recorder keeps the promise and looks at its state after the page's own code has run. It never adds
  a reaction to it. At most 1,000 promises per thread are waited for.
- **What V8 itself tells a page** is written as an ApiCall too: `Date.now` and `new Date()`, the time zone offset, dates as text, every
  `Intl` `resolvedOptions`, `Intl.supportedValuesOf` and error stacks.
- **Listening for input** (`addEventListener`, `onmousemove = ...`) counts per kind of event. `sensors` builds its map from this.

Not covered: `Math`, whose last digits differ between machines, clock reads that V8 has optimised into the page's own code, single date fields
such as `getHours`, and answers inside answers (a promise's result that is itself an API object).
V8 must run with `--no-turbo-fast-api-calls`, which the browser process adds; if it is missing
the recording says so. Timing can still show that something is slower. The integrity gate has to measure that.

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
