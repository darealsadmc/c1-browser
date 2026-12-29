# C1 Browser plan

A Brave-based browser for researching WASM, JavaScript VMs and sandboxes. Engine features are C++ with no JS wrappers.
How they get built is in [docs/DESIGN.md](docs/DESIGN.md). What the engine records is in [docs/RECORDING.md](docs/RECORDING.md).
How VMs are traced and decompiled is in [docs/TRACER.md](docs/TRACER.md).

This file is the only place where status is kept. After editing it, run `node tools/progress.js` to redraw `progress.html`.

Every idea we discuss is written here: as a feature, or under Decisions with the reason it was changed or left out.

Each feature is one line: `- [state] Name | milestone | size | language | detail`

- State: `x` works and is tested, `~` started, blank is to do, `?` needs a decision from the user.
- Size: 1 (small) to 8 (very large). It is a rough guess at effort and sets the block size on the page.
- Language: main one first. `C++` and `Torque` (V8's own language for built-in functions) run inside the browser engine.
  `JavaScript`, `TypeScript` and `Rust` run outside the page, in the tools and panels, never as page wrappers.
  `Setup` means build configuration, not code.

## Milestones

- M1 | Clean base | Unmodified Brave builds here, runs, and passes the capture tests.
- M2 | Invisible recording | Everything is recorded while browsing, and the detection page sees no difference from the clean build.
- M3 | Exact replay | Two replays of one recording send identical payloads.
- M4 | VM tracing | The opcode table of our own test VM is rebuilt correctly. The VM shuffles its opcodes, rewrites its bytecode, hides its fetch and runs partly in a worker.
- M5 | Taint and provenance | Any byte of a test payload can be followed back to where it came from.
- M6 | Identity analysis | A recording's identity is checked for contradictions, and a changed profile gives the same answers in every realm of a replay.
- M7 | Other platforms | The same tests pass on macOS and Linux.
- M8 | Proven on a hard VM | A recorded BotGuard-class VM is explained offline, and predictions written down first hold on changed inputs.

## Base

- [x] Windows toolchain | M1 | 2 | Setup | Visual Studio 2026, Windows SDK 28000, private Node and pnpm
- [x] Brave and Chromium source | M1 | 2 | Setup | Brave 1.101.67 on Chromium 159, branch c1
- [x] First clean build | M1 | 3 | Setup | Unmodified Brave 1.101.67, compiled on this PC and working
- [~] Test VM with known answers | M4 | 3 | JavaScript | Shuffled opcodes, locked code, hidden fetch and a worker stage; browser run still to be tested
- [x] Clean baseline copy | M1 | 1 | Setup | Runs from its own folder and is never overwritten; a second copy holds our last tested build
- [x] Capture tests on our build | M1 | 1 | JavaScript | All capture, harness and live-view tests pass on the browser we compiled
- [~] Integrity gate | M2 | 5 | C++, JavaScript | 118,000 properties, errors, values and call depths of a page, a frame and a worker are the same in clean Brave, in C1 and while it records. Without recording the timing is the same too. While recording a page can measure that readings and WASM calls are slower
- [x] Rebuild time measured | M1 | 1 | Setup | 72 to 81 seconds after changing a few page-engine files; a widely used header can mean thousands of files
- [ ] Brave update routine | M2 | 3 | Setup | Moves our changes to a new Brave version; upkeep is one of the largest running costs

## Observation

- [x] Network bodies in capture runs | M1 | 3 | JavaScript | Requests, responses, wire headers and redirects, decoded
- [x] Scripts in capture runs | M1 | 3 | JavaScript | Files, eval, Function, Blob, worker and WASM
- [x] WebSocket frames | M1 | 1 | JavaScript | Text and binary, both directions, in captures and live sessions
- [x] Searchable store on disk | M1 | 3 | JavaScript | SQLite plus bodies named by SHA-256
- [x] Shared-memory telemetry | M2 | 5 | C++ | Out-of-band ring from each page process to the browser process; keeps its records even when the page process is killed
- [ ] Everything written before an answer | M5 | 3 | C++ | A command that empties the rings of all processes into the file and answers when every record made before it is written. The secrets filter waits 300 ms today, and on a busy computer a value stored at that moment is missed
- [x] Native recorder | M2 | 4 | C++ | Runs in our browser and feeds the live view: API calls, cookies, scripts, messages and the network
- [x] Recording format | M2 | 3 | C++, JavaScript | In use by the browser, readable while it is still being written, and can go on over several files
- [x] Realm and worker tags | M2 | 3 | C++ | Every record says which process, thread, frame or worker it came from, and messages link the threads into one order
- [x] Messages followed end to end | M2 | 3 | C++ | What was sent, by which line, and where it arrived: windows, frames in other processes, workers and message ports
- [x] The script and function behind each request | M2 | 3 | C++, JavaScript | Every caller with the exact start and end of its function, the code highlighted on the live screen, and a hint when the sender is only a wrapper
- [x] No blind seconds after a new page process | M2 | 2 | C++ | Ending the trace took 5 seconds once for every new page process; a one-line repair in Chromium's trace library brought it to under 0.1 seconds
- [x] Broadcast and service worker messages | M2 | 1 | C++ | BroadcastChannel to every channel that listens, and both ways between a page and its service worker
- [~] Callers of delayed requests | M2 | 2 | C++ | Frames, workers, forms, page moves, EventSource, style images, fonts and nested modules name every function that asked, even when the request starts later. A picture or font that was only asked for while other code measured the page says so, and that code is not named as the one who asked. Missing: which line changed the style, with the next build; video
- [x] Cookie writes with stacks | M2 | 3 | C++ | document.cookie and CookieStore: exact value, calling lines and frame, tested in the real browser
- [~] Cookie stored or refused | M2 | 2 | C++, JavaScript | Every cookie of a script or server says whether it was stored, or which rule refused it. Cookies that come with a page, a frame or a move to an address name no request in the file; they are matched by address, name and time, and one that fits none says so. Missing: the number itself, with the next build
- [x] API reads with values | M2 | 5 | C++ | Every browser API call in pages, iframes and workers, with arguments, result and calling line; one hook in V8, 70 to 140 ns per call
- [x] Answers that arrive later | M2 | 3 | C++ | Battery, detailed browser version, permissions and every other watched promise, without touching the page's promise
- [x] Service workers under their site | M2 | 1 | JavaScript | Listed per site with everything they read and send
- [x] Reads that are not browser APIs | M2 | 3 | C++ | Clock, time zone, language settings and error stacks, with values and calling line, straight from V8
- [x] Optimised clock reads | M2 | 1 | C++ | Five million Date.now calls in optimised code are all counted, also with V8's older compiler path forced; no change to V8 was needed
- [x] Extension scripts kept apart | M2 | 2 | C++ | Code run by Brave or an extension is listed separately, also when Shields puts it into the page itself
- [x] Extensions running as the page | M2 | 2 | C++ | Code that an extension or the browser starts in the page's own world is marked; which extension it was is not known
- [x] Function names in stacks | M2 | 2 | C++ | V8 names each function the first time it is on a stack
- [x] Scripts that fail to compile | M2 | 1 | C++ | Kept with their full text and marked as never run
- [x] Sensor-collection map | M2 | 3 | C++, JavaScript | Which mouse, touch, key, scroll and motion data a page listens for and reads, how often and by which line
- [x] Budget for long values | M2 | 1 | C++ | One noisy API cannot push other records out of the buffer; a page that lost 6,459 records now loses none
- [~] Native network recording | M2 | 4 | C++ | Requests, headers, uploads, files, bodies and WebSocket messages taken in the network service, with every byte. Missing: the body that a 307 or 308 redirect sends again is empty at the second address, and no gap says so; 68 of 69 other bodies and all WebSocket messages agree with the server
- [x] Server answers in live sessions | M2 | 2 | JavaScript | Full requests, answers and headers are kept, so a live session can be run again offline
- [x] Native script recording | M2 | 4 | C++ | Every script and WASM module that runs, also eval, new Function, blobs and workers, with full text and who made it; captured BotGuard's hidden 69 KB script on YouTube
- [x] Always-on recording | M2 | 2 | C++, JavaScript | "c1 browse" records normal browsing into parts and removes the oldest above 4 GB; "c1 import" turns a recording into a saved session
- [x] Capture without CDP | M2 | 3 | C++, JavaScript | "c1 capture URL --quiet" runs with no debugging interface and still knows what started every script
- [x] WebSocket frames and file uploads from the engine | M2 | 2 | C++ | The last network data only the debugging interface shows
- [x] Causes without the trace | M2 | 4 | C++ | The recorder itself notes which timer, click, message or answer started a script, so recordings without the debugging interface know it too and the trace is no longer needed
- [x] Every answer kept in live sessions | M2 | 1 | JavaScript | "No resource with given identifier found": Chromium had already dropped the answer when we asked; the engine's own copy is used instead
- [x] Pages of frames without scripts | M2 | 1 | C++ | A frame in which nothing runs leaves no trace, so its request is not tied to a page; record every document when it is opened
- [x] WebRTC | M2 | 3 | C++, JavaScript | Every message of a data channel, the connection descriptions and the addresses both sides learn, with the function that sent them. It is encrypted on the network, so it is taken in the page process. Not covered: picture and sound
- [x] WebTransport | M2 | 2 | C++, JavaScript | Streams and datagrams in both directions, tied to the script that opened the connection
- [x] Private windows are not recorded | M2 | 2 | C++ | Private, guest and Tor windows leave nothing in a recording unless --c1-record-private is given. The network service only writes requests it was told to let in
- [x] What recording costs | M2 | 1 | JavaScript | Measured with scripts/speed.js, same browser with and without: building pages, layout, calculation and text 0 to 3 percent, requests 15, reading browser data 20, a storm of messages 46, and about 80 ns for each WASM call
- [x] Pages survive recording | M2 | 2 | C++ | WASM compiled in the background ended the page, found on a Turnstile page that then hung for 48 seconds; such cases are now tests
- [x] Crash notice | M2 | 2 | C++, JavaScript | When a page process dies, C1 says so with the last thing the site did and how the process ended. Before, a crash looked like a page that stopped by itself
- [ ] Written up to now | M2 | 2 | C++, JavaScript | Last in the next batch, since hidden secrets no longer wait for it. A command that empties the ring of every process into the file and answers only when each record begun before the request is in it: by the position of every ring at that moment, not by a time. The answer names the file, its size and each process: whole, lost records, stopped in the middle of a record, damaged. Questions about the open browser wait for it instead of 300 ms. Numbers that a page still counts for itself (at most a second) are named as not included
- [ ] Same page in plain Brave | M2 | 2 | JavaScript | One command opens a page in unmodified Brave and in C1 and says what differs, to answer "is it the site or is it us?"
- [~] Build for daily use | M2 | 2 | C++ | Without Chromium's debug checks and with its speed tuning. Runs beside the work on features; about 8,500 of 50,000 files were compiled when it was taken up again
- [x] Why C1 feels slower than Brave | M2 | 1 | JavaScript | Measured: our unmodified developer build is as slow as C1, up to 30 times slower than the released Brave at building pages. The build type is the cause, not the recording, which only shows in message storms
- [x] Test windows out of sight | M2 | 1 | JavaScript | Browsers opened by tests stay off the screen, and a browser opened for a person starts on the ordinary start page instead of about:blank
- [ ] Cheaper messages and WASM calls | M5 | 3 | C++ | The two places where recording costs most

## Time travel

- [x] Offline replay | M1 | 3 | JavaScript | A recorded page runs again with the server gone
- [x] Fixed Math.random | M1 | 1 | JavaScript | The same sequence in every replay
- [~] Frozen clock | M3 | 4 | C++, Torque | A replay hands back every recorded clock reading, Date, performance.now and animation frames alike. Missing: performance.toJSON().timeOrigin, startTime and currentTime of an animation and the style of something in motion run on, and the report still says that the page was told the same
- [x] Recorded values handed back | M3 | 5 | C++ | A replay gives every call the value it had when it was recorded: clocks, random numbers, canvas, screen. A page built like Turnstile, with frames, workers and WASM, got all 405,410 answers from the recording and computed the same to the last bit. Not tried on a live site
- [ ] Cheaper recording of readings | M2 | 3 | C++ | Reading browser data in a loop costs 1.6 times as much with recording on, about 0.8 millionths of a second for each reading in the developer build. The code was read without finding a clear win; it needs a profile. Moved to the work on speed after the features
- [x] Last moments of a worker | M3 | 2 | C++ | Five busy workers ended at different moments: the recording has as many answers as each worker counted
- [x] Promise results handed back | M3 | 4 | C++ | High entropy client hints, storage.estimate, decodingInfo and crypto.subtle results come back from the recording. Not covered: other APIs, results that hold browser objects such as enumerateDevices, and more than 2,000 promises per API
- [x] Lists and plain objects handed back | M3 | 2 | C++ | navigator.languages and the like are rebuilt from the recording, also when their values were changed there. undefined inside an object comes back as null
- [x] Recorded blob addresses | M3 | 2 | C++ | A replay gives out the recorded ones. Not covered: MediaSource
- [x] Storage read as a property | M2 | 2 | C++ | localStorage.name is recorded, handed back, and can be a breakpoint like getItem. Not covered: 'x' in localStorage and Object.keys(localStorage)
- [x] Recorded crypto randomness | M3 | 2 | C++, Torque | Math.random from its seed and crypto.getRandomValues from the recording
- [~] Event and worker order | M3 | 7 | C++ | Timers and messages of workers, windows and ports come in exactly the recorded order: two frames, two workers with ports and 20 timers, 3 of 3 replays. Still free: redraws, input events, promises, network answers and when a frame's script starts
- [x] Repeatable canvas, WebGL and audio | M3 | 4 | C++ | A replay gives back the recorded image data, toDataURL, WebGL pixels and audio samples, shown by changing them in the recording. Pictures asked for as a blob (toBlob, convertToBlob) are drawn again
- [x] Fast-forward replay | M3 | 2 | C++ | Waits are skipped and the page cannot tell: one that took 11.7 seconds replays in 6.8 with the same values. On in every replay
- [x] What-if replay | M3 | 4 | C++, JavaScript | what_if changes one answer, or one call of it, in an offline replay and lists what comes out differently: fields the page sends, APIs it asks more or less often, and the line where it first took another way; test checks a claim that was stated first
- [ ] Checkpoints | M3 | 4 | C++ | Makes stepping backward fast. Snapshots of a page process are not possible on Windows, so going back runs the page again; a second replay kept ready costs a whole browser and is only worth it for pages that take long
- [x] Replay to here | M3 | 2 | C++, JavaScript | A button on every recorded call in the C1 page: a window opens with the page run again and standing at that call
- [x] Breakpoint in the past | M3 | 4 | C++ | Reruns to an earlier point and stops there
- [x] Stop where it happens | M5 | 4 | C++ | A page stands still the moment it used a chosen API, with the variables of the running functions and a Continue button. No debugger is involved; only the clock goes on. It goes on by itself when nobody is looking
- [x] Stop only when | M5 | 2 | C++, JavaScript | Conditions for a stop: a certain site, script or function, and how many uses to skip
- [x] Look deeper while stopped | M5 | 3 | C++ | Open objects and arrays among the variables, and step to the next watched call
- [x] Timeline scrubber | M3 | 3 | JavaScript | A strip on every view: drag for a range, click for a moment, and all views show the state by then; , and . go one event back and on
- [x] Replay on a busy computer | M4 | 2 | C++, JavaScript | Workers made from text share one address and got each other's values. They are now told apart by their place among the page's frames and workers: 9 of 9 with three browsers replaying at once

## Live view and search

- [~] Live activity map | M2 | 4 | C++, TypeScript | Reads now show the real value and calling line from our C++ recorder; what runs and why still comes from Chromium's trace
- [~] Cause chain | M2 | 6 | C++, TypeScript | Works through timers, events, messages, workers, promises and async replies: in a recording of 10,816 events 98% have a chain without a gap. A request without a script names the HTML or style sheet and the line that asked. Missing: which of several answers that came at once let the code go on, and requests in saved sessions, which only have what was known when they were saved
- [~] Code map with coverage | M4 | 4 | C++, Rust | The hook reports how much of each function ran and which never did; no VM bytecode or screen yet
- [ ] Forced paths | M4 | 6 | C++ | Takes the branch that never ran, in replay only; results are marked forced and never count as evidence
- [~] Search across code and execution | M4 | 4 | JavaScript | One field for text, a pattern or bytes: every line of code, call, request, message, cookie and WASM call that holds it, also inside forms, JSON, percent signs, base64, hex, JWTs, data addresses, gzip and deflate, up to eight layers deep, and as a digest in hex, base64 or a number. For agents: `find`. An answer of 0 says what was looked for and which requests hold something that could not be opened. Missing: brotli and zstd inside a text, texts split over several requests, and long programs inside a text
- [ ] Search in all kept recordings | M4 | 3 | JavaScript | The search looks through the open recording only. Sessions of the command line have `search`; kept ones would need an index, because reading 60 MB takes seconds
- [x] Ask the recording | M3 | 4 | JavaScript | The search says for every value how the page got it (read, packed, from a server, a message or a module) and which place had it first; with a name it lists the lines that used an API. For agents: `ask` with first, readers and between
- [x] Probe map | M5 | 4 | JavaScript | Everything a page asks about the browser, the lines that ask, and what the answers went into: `probe_map` for agents, `Goes to` in the API view. With `try` it replays the page with another answer to one API at a time and says whether anything it sends, reads or does changes, also when the value was packed beyond recognition
- [ ] Try answers from the page | M5 | 3 | C++, JavaScript | `probe_map` with `try` needs the command line, because the C1 page cannot start a replay. It also changes every call of an API at once, and leaves out answers that are objects or longer than 2,000 characters
- [x] Trace diff | M4 | 4 | JavaScript | Lines up two runs, thread by thread, and jumps to the first call that gave something else and the first that only one of them made. Two visits, a kept recording or a file. For agents: `trace_diff`. Measured: 6,300 events in 0.07 s. A loop that ran more often, or got its answers in other numbers, is a difference too: `calls`
- [ ] Which difference made the others | M4 | 4 | C++, JavaScript | The first difference is not always the reason. Replay run B with the values of run A put back one at a time, and see which one brings the path of A back
- [ ] Path finder | M8 | 7 | C++, Rust | Works out which input reaches a branch that never ran; research-level

## VM tracing

- [x] V8 interpreter hook | M4 | 6 | C++, Torque | Runs in page processes, only in a replay that asks for a trace: the same recorded page with a frame and a worker gives the same results with it. A replay without it leaves V8's table and flags alone. Windows on x64 only
- [x] Math functions | M4 | 3 | C++ | `c1 trace ... calls+natives` writes every call of a built-in function made by a chosen script, with arguments and result
- [~] VM or not check | M4 | 4 | Rust, JavaScript | Says vm, possible, parser, state machine or plain list, with reasons. No false alarm in 34 ordinary programs, none of 11 VMs missed; test program only, not in the browser
- [ ] VM suspects while browsing | M2 | 3 | C++, JavaScript | Cheap live signs, such as a small function that runs very often or a large block of numbers, choose which scripts the replay should trace
- [~] Programs hidden in strings | M4 | 3 | JavaScript | Characters read from a text count as reads, so such a VM is lifted like any other, and the check "is it a VM" works on the lifted steps and knows it too. Ten functions put into a VM of this kind come back right. Missing: a text of more than 1,024 characters is not in the trace whole, so no VM is found at all, and the message does not name the reason
- [~] What the VM is for | M5 | 3 | JavaScript | The summary of the vm command says protection, readings, game, calculation or unclear, with reasons and a list of what the program read and called. Tested with stand-ins for the browser. Missing: whether the caller sends the result, and a real page, which need steps in recordings of the browser
- [x] Manual dispatcher tag | M4 | 2 | C++, JavaScript | `--fetch START.OFFSET` names the bytecode that reads the program, for `c1 trace ... program` and for `c1 vm`, where it overrides the finder. summary shows the one in use
- [x] Dispatch loop finder | M4 | 4 | JavaScript, Rust | Function tables, switches, compare chains, hidden fetches, masked and packed opcodes and programs kept in text: the right one came first in all nine test VMs. Rust once the algorithm settles
- [ ] Dispatcher of a program in a text | M4 | 2 | JavaScript | A VM whose program is a text is not lifted when that program fills a long list, such as the 64 constants of MD5 (`bench/programs.js`, `inText`): no dispatcher is found, with every seed that was tried. TEA and SHA-1 work. Left out by name in test/hard-programs.test.js
- [~] Guest opcode mapping | M4 | 5 | C++ | Prototype matches the test VM step for step. Turns V8's own interpreter steps into the page VM's pc, opcode and operands
- [~] Live opcode trace | M4 | 6 | C++ | Address, opcode, operands, reads and writes of the test VM; shown nowhere yet
- [~] Opcode table from watching | M4 | 7 | Rust | Read off the data flow and shown by the vm command: every way through a handler, how often it ran, which operand picks it, and what it assumes. An opcode without a formula shows what its steps read and wrote. Missing: not tried on the VM of a real page
- [~] Differential opcode oracle | M4 | 7 | C++, JavaScript | Two tests. The exact formulas are tried on every step of recordings with other input, and only values the first recording did not have count as cases (`src/verdicts.js`). The older simple explanations are tested by changing what a handler reads. Missing: such changes for the exact formulas, for which the hook has to accept `--change` together with `--steps`; checkpoints; web pages
- [x] Handlers made while running | M4 | 4 | JavaScript | A handler that eval or new Function made is linked to the step, the instruction and the code that made it, with its text. One that is replaced becomes an opcode of its own (`9'1`). Tested on a VM that makes all its handlers and changes one; BotGuard itself was not tried
- [x] Every V8 step with its data flow | M4 | 6 | C++, JavaScript | The hook writes every bytecode in about 3 bytes and only the values that cannot be calculated; the rest is worked out, with the calculation each value came from. Compared with V8's own values on nine test VMs: no difference. Test program only, not in the browser yet
- [x] Exact opcode formulas | M4 | 7 | JavaScript, Rust | What an opcode does is read off the data flow instead of guessed from a list. A formula is kept only if it predicts every recorded step of its opcode; all opcodes of ten test VMs are explained, also behind a rolling key. BotGuard-class VMs not tried yet
- [ ] Model-proposed opcode labels | M4 | 3 | JavaScript | A model suggests meanings; only those that pass the oracle are kept
- [x] Lifted VM model | M4 | 8 | JavaScript, Rust | The formulas run without the VM: same result as the real V8 on the recorded input and on inputs the VM never got, and it stops with a reason where no step was ever seen. Loops inside a handler and code that unlocks itself included
- [~] Names from the script | M4 | 2 | C++, JavaScript | The decompiler uses the names of variables that closures share, unless they have one letter or are names of the browser. Tested with names put into a recording by hand; missing: a test with the hook, which writes them only in the browser
- [~] Copy of the VM's program | M4 | 2 | C++, JavaScript | The `vm` command traces twice, the second time with a copy, and shows code that never ran, marked as such. Right on inputs that go there, for programs in lists and in texts. Missing: a copy at the end of the run, arrays whose length can change, programs behind a rolling key
- [~] VM decompiler | M4 | 8 | JavaScript, Rust | Works by itself on ten test VMs of ours and one of somebody else: loops, ifs, functions, variables and new objects instead of bytecode, as JavaScript that gives the same results as the real V8 when it runs. An instruction that is not explained stands in the code as unexplained(opcode, address), and nothing around it is left out. Missing: your corrections; what a literal such as [7, 8] or {a: 1} in a handler holds, which the hook would have to write into the constants of FunctionCode
- [x] Harder test VM | M4 | 4 | JavaScript | A rolling key on every program byte, functions, caught errors, merged and padded handlers, texts and objects in registers. All its opcodes are explained and 252 steps become 29 lines, right for three shuffles and for inputs that were not recorded
- [x] VMs written by others | M4 | 4 | JavaScript | Three functions virtualized by the public tool js-virtualizer come back as the original code, also when its second stage has obfuscated the VM with js-confuser: right for inputs that were not recorded, with nothing set up for it. With the stronger preset medium a trace has 47 million bytecodes and takes about 25 s; that was tried by hand and is no test
- [x] Known algorithms named | M4 | 2 | JavaScript | 27 hashes, ciphers and generators and 9 tables, named behind the line where their first constant is used, with how sure it is, the signs that were found, what is missing and which constant was changed. Tested on ten whole programs, on the constants of eight hashes, and with every single constant of SHA-1, RIPEMD-160 and MD5 changed: never called strong, and the change named. Relatives that share all that was found are named together
- [x] Functions of the VM | M4 | 4 | JavaScript | Functions that jump and come back, and functions that run the interpreter again, also when they call themselves or use what the function around them holds. Arguments, results and shared places are read off the runs; what no rule explains is said in the code. Tested on five VMs with inputs the trace never saw
- [~] VM disassembler and flow graph | M4 | 4 | JavaScript, Rust | Every instruction with address, opcode, operands, effect and next address, and which ways never ran; code changed while running is listed in versions. Shown by the vm command as a listing; missing is a drawn graph
- [x] VM score | M4 | 2 | JavaScript | Share of opcodes, and of executed steps, whose formulas passed on every recorded step
- [x] Nested VM tracing | M4 | 5 | JavaScript | A program that is an interpreter itself is said to be one, and its decompiled code runs and is recorded in the V8 test program, which takes the next VM out: `c1 vm --layer 2`. Right through two more layers with merged opcodes and junk code; only programs that need no browser. 160,000 guest steps take 23 s
- [ ] VM alignment across loads | M4 | 7 | Rust | Separates real changes from re-encoding and carries names and notes over
- [ ] Pipeline regression check | M4 | 3 | JavaScript | Reruns every step on saved and new captures and reports what broke
- [x] Cross-realm trace | M4 | 5 | C++ | One trace covers the page, its frames and its workers; every function names its thread and realm
- [x] Dump on first run of fresh code | M4 | 4 | C++ | When a VM reads an element that is not what the last copy said, the whole program is copied again, with the place that changed
- [ ] Opcode naming | M4 | 2 | Rust | A name you give appears everywhere
- [~] WASM trace | M4 | 5 | C++ | Every call, return and memory access of a chosen module. Missing: single instructions and the arguments of a call
- [x] What goes in and out of WASM | M4 | 3 | C++ | Every call between JavaScript and a WASM module with arguments, results, the caller and the text it points at; 100,000 optimised calls each way were counted exactly. Not covered: calls between modules, suspending imports
- [ ] Readings followed into WASM | M5 | 2 | JavaScript | The same search for values, but in the arguments and memory a WASM module gets: "this module was given the canvas"
- [ ] Tracer panel | M4 | 5 | JavaScript | The VM view of C1 in three parts: Values (every value of the VM by its role, with its course over the whole run), Program (instructions, how often each ran, jumps, decompiled code beside it) and Steps (one moment: what ran, what the VM held, what changed, a time line of every slot)
- [x] VM state at every step | M4 | 6 | JavaScript | What the VM held at any step: position, stack, registers, variables, output, objects opened. What changed since the step before, since the last time at this address, or since a pinned step. `src/vm-states.js` keeps all writes in packed arrays, 110 bytes a step; reading the trace first takes 0.17 ms a step. View: one step with its values, changes marked, and a time line from `near`
- [x] Roles of a VM's values | M4 | 4 | JavaScript | Names each value of the interpreter as position, program, stack, registers, variables or output from how it is used, with the count it rests on and how sure it is. A person can overrule it with `--as`, and the rest is worked out again from that choice. View: a table where the role is a choice
- [ ] Keep chosen roles with a recording | M4 | 1 | JavaScript | A role that a person chose is given with each command and lost afterwards. It belongs to the notes of the recording
- [x] Follow a VM value | M4 | 4 | JavaScript | From one slot at one step back over the instructions that made it to browser readings, inputs and constants, and forward to what used it, up to the request. `sent` joins it with the page's own data flow, so a field that other code sends still names the VM steps that read what is in it. View: a value, the steps behind it as a tree, what left the VM
- [ ] The same VM in two recordings | M4 | 4 | JavaScript | What a VM held at the same place of its program in two recordings, side by side, such as an automated browser and one a person uses: every field that differs, and which of them the program branched on or sent. Fields that also differ between two runs of one browser are marked as noise
- [ ] Rival formulas | M4 | 3 | JavaScript | A formula that fits every recorded step can still be one of several, such as r3 and r3 % 129 with small numbers. Each is held against its rivals; where two fit, both are shown as "maybe" and the step does not count as explained
- [~] vm command | M4 | 2 | JavaScript | Opcode table, disassembly, decompiled code and test results of the VM in a trace, for a person (`c1 vm`) and for agents. Takes a recording with V8's steps, or a script that is run in the V8 test program; recordings of the browser hold no steps yet. Missing: with a second recording, code writes values that were the same in both as constants and does not say so there; only summary names them as assumed

## Deobfuscation

- [~] String decoder resolving | M4 | 4 | JavaScript | `c1 deobfuscate` puts decoded strings in their places, also those of calls that never ran. Tested on javascript-obfuscator with rc4 and base64 lists and on js-confuser. Missing: a decoder that looks at arguments.length, or whose name later gets another function, is taken for a pure one, and the code then gives other texts than the original
- [x] Opaque constant folding | M4 | 3 | JavaScript | Disguised constants, conditions with one answer, values kept in objects and lists, functions that only do one operation
- [~] Control-flow unflattening | M4 | 7 | JavaScript | Blocks ordered by a text (`3|0|1|2`) stand in order again. Missing: state machines, such as js-confuser's, whose next block is a sum of many numbers
- [ ] Synced source view | M4 | 4 | TypeScript | Readable code beside the original, following execution
- [ ] Slice to source | M5 | 6 | Rust | Only the code that produced one output field, as a small script checked against the recording
- [ ] Own version of a script in a replay | M4 | 3 | JavaScript | The readable or changed script runs in place of the recorded one, and what the page then sends is compared with the recording. Shows on the whole page that readable code still does the same. The replay answers requests from the store, so scripts with an address and scripts in the HTML need no C++. Has to say so when a script has an integrity attribute or reads its own text
- [ ] Own version of code made while running | M5 | 3 | C++ | The same for code that never was a request: eval, new Function, blobs and workers made from them. The engine has to put the other text in where such code is compiled, only in a replay, found by length and FNV-1a like the scripts of a trace
- [ ] Names that survive a new version | M4 | 5 | Rust | Recognises ordinary functions by what they do, so names and notes carry over when a site ships new code
- [ ] Export to Ghidra | M4 | 3 | JavaScript | Hands WASM modules and downloaded programs to Ghidra
- [~] Readable WASM functions | M5 | 5 | JavaScript | A function of a module as folded expressions with every line tied to its bytes, its flow graph, known libraries and constants named, two modules compared. The readable text is JavaScript that runs: 49,367 official tests of WebAssembly hold for it, and 4,400 functions of 11 real modules give the same results, traps and memory as in the engine. Missing: command and agent verb, flow and call graph, constants and libraries, the comparison of two modules. No readable form: objects of the engine, exceptions, addresses of 64 bits
- [ ] Run one WASM function alone | M5 | 4 | JavaScript | One function of a recorded module with chosen inputs and memory, imports cut off, limits on time and memory; only on request, and marked as an experiment

## Taint and provenance

- [~] Byte labels in V8 | M5 | 8 | JavaScript | Labels follow values through XOR, joined texts, tables and arithmetic, character by character. Worked out from the trace of every bytecode instead of inside V8: 8.2 million steps in 23 seconds and 400 MB before the reader became faster. Objects, copies, generators, getters, callbacks, thrown values and computed keys are followed; what cannot be followed is told as an unknown source, never as a constant. Missing: a class with private methods or fields makes a trace unreadable, because two functions share a position (next build); an object that code outside of the trace gave a new field
- [~] Rules for native calls | M5 | 6 | JavaScript | btoa, JSON, encodeURIComponent, join, slice and others are followed by character. Missing: WebCrypto, TextEncoder, typed arrays by byte, canvas
- [ ] Cross-realm taint | M5 | 5 | C++ | Labels survive postMessage, structured clone and shared memory
- [ ] Payload field origin | M5 | 3 | TypeScript | Click a field to see where it came from
- [ ] Dependency sweep | M5 | 5 | C++, JavaScript | Changes each input in offline replay and maps which output fields move
- [ ] Payload explanation check | M5 | 3 | Rust | Rebuilds a recorded payload from its own recording and compares every byte
- [ ] Provenance on hover | M5 | 4 | TypeScript | The full chain of operations behind a value

## Capture and diff

- [x] Labelled repeat captures | M1 | 1 | JavaScript | capture(site, 20)
- [x] Diff with a noise floor | M1 | 3 | JavaScript | Constant, machine-specific or signal
- [x] Nested payload fields | M1 | 1 | JavaScript | Looks inside JSON and base64
- [ ] One-click challenge bundle | M2 | 3 | C++, JavaScript | Loader, sub-requests, headers and cookies as one replayable file
- [ ] Key-matched bundles | M2 | 4 | C++, JavaScript | Pins the per-session key material with the capture, and flags a bundle that lacks any of it
- [ ] Decoded program in the bundle | M4 | 2 | Rust | Proves the bundle decodes back to the bytecode that ran
- [x] Diff panel | M2 | 3 | JavaScript | The Diff view: what only one run did in red and green, what both did with other values in yellow, each with both sides in full

## Identity

- [ ] Profile file and coherence checker | M6 | 4 | C++ | Lists every identity value a page read and flags contradictions between them
- [ ] Network identity report | M6 | 3 | C++ | Records JA3/JA4, HTTP/2 and client hints and compares them with the page's view
- [ ] Screen, timezone and language in replay | M6 | 3 | C++ | Matching in pages, iframes and workers
- [ ] Canvas, WebGL, audio and fonts in replay | M6 | 4 | C++ | Readbacks recorded on another real machine can be swapped in
- [ ] Real-machine profiles for replay | M6 | 2 | JavaScript | Taken from recordings made on machines you use
- [ ] Proxy and identity per tab | M6 | 5 | C++ | Separate storage and network for each tab
- [ ] Swap identity in replay | M6 | 2 | C++ | Shows whether a field depends on it
- [ ] Sensor weight test | M6 | 3 | C++, JavaScript | Changes one field of a recorded session at a time to see what a detector weighs; only on detectors you run or may test
- [ ] Changed answers on your own test page | M6 | 3 | C++, JavaScript | The last step of a proof: after a replay says that a check depends on one answer, the engine gives that other answer to a live page and the page's own server says whether it was true. Only for pages on this computer or the local network, one named field at a time, and the recording says which answer was changed

## Harness

- [x] RE commands | M1 | 3 | JavaScript | capture, diff, replay, search and show
- [x] Interactive console | M1 | 1 | JavaScript | The commands as functions
- [x] Notebook per target | M1 | 2 | JavaScript | Findings linked to the evidence behind them
- [x] Model access | M1 | 2 | JavaScript | Optional MCP adapter over the same commands
- [x] Text of a page as a person sees it | M2 | 3 | JavaScript | page command; Blink's own layout decides what can be seen, and text that is see-through, tiny, covered, cut off or in the colour of its background is listed apart with the reason
- [x] Hidden text, comments and attributes apart | M2 | 2 | JavaScript | Kept as clues in their own fields, also comments in scripts and messages written in characters that draw nothing
- [x] Page words never mixed with ours | M2 | 3 | JavaScript | Agents get everything a page could have written in marked objects; a hostile test page checks every reading command
- [ ] Agent rights while reading a hostile page | M4 | 2 | JavaScript | Marks cannot force a model; an agent that has read untrusted text should have to ask before it opens another site or writes a note as fact
- [ ] trace command | M4 | 1 | JavaScript | trace(vm)
- [~] taint command | M5 | 1 | JavaScript | `c1 taint` and the verb `taint`: which readings are in each part of what a script handed to the browser. Missing: a part of a typed array made with subarray() is followed without end until the memory is full, and a field that the function given to JSON.stringify replaces is taken for a constant
- [?] escalate command | M4 | 1 | JavaScript | Proposed: record deeper in steps, from network to scripts to VM trace
- [ ] Browser home panel | M2 | 3 | TypeScript | Recordings, requests and scripts
- [ ] Notebook panel | M2 | 2 | TypeScript | Notes beside the page being studied

## Platforms

- [ ] Linux build | M7 | 4 | Setup | Same source, separate toolchain
- [ ] macOS build | M7 | 5 | Setup | Needs a Mac to build and sign

## Agents and deep work

- [x] Live view saved in recordings | M2 | 3 | JavaScript | Every live session is stored and can be read back, with the exact recorder file beside it
- [x] Reopen a saved session | M2 | 1 | JavaScript | The same screen for a past session, with the event number to give to an agent or cite in a note
- [x] Shared data model | M2 | 3 | JavaScript | One number for each event, script, function, request and note in every command. A note can also hold an event of the open browser, whose number ends with it, in words
- [x] Evidence labels | M2 | 2 | JavaScript | Every answer about a session says whether it was seen live or in a replay, and every note whether it is a suggestion, tested or confirmed
- [x] overview command | M2 | 1 | JavaScript | A short summary, page by page, so an agent never starts from thousands of raw events
- [x] events command | M2 | 1 | JavaScript | What ran, was read, sent or stored, filtered by page, kind or any text in the event
- [x] why command | M2 | 2 | JavaScript | The chain of causes behind any event, with unknown links marked
- [x] value command | M2 | 1 | JavaScript | The exact value a script got or gave, such as a whole canvas image; events show only its beginning
- [x] source command | M2 | 1 | JavaScript | The code at the exact place an event came from, or at any of its callers
- [x] scripts command | M2 | 1 | JavaScript | All code of a session, also code made while running, with who made it
- [x] Search in live sessions | M2 | 1 | JavaScript | search also finds text in watched events, but only in the first 200 characters of long values
- [x] Where a reading ends up | M5 | 3 | JavaScript | Every value a page read is looked for in what it sent, also inside JSON, form fields, base64, gzip and as a digest: "Screen.width went to this host, in field u_w". The same value, not proof like taint
- [x] Compared with the last visit | M5 | 2 | JavaScript | New, changed and missing scripts, hosts, readings and cookies of the same page; only names are remembered, with a button to forget them
- [x] Watch rules | M5 | 2 | C++, JavaScript | "Tell me when any site reads the canvas", also while the sidebar is closed, as a notification of the system
- [x] Function that packs the payload | M5 | 3 | JavaScript, C++ | From the request back over btoa, encryption and TextEncoder to the JSON.stringify that began it, each step checked by its value. Code that packs in its own way is only guessed at
- [x] follow command | M5 | 1 | JavaScript | Agents get the same answers as the sidebar: where a reading went, what a request holds, what packed it and what changed since the last visit
- [x] Compare two watched sessions | M4 | 3 | JavaScript | compare: what one reads, asks for, stores and runs that the other does not, readings with other values, changed scripts, and the same code under another address
- [x] Agent watches while you browse | M4 | 3 | JavaScript | An agent can read a session that is still running and ask only for what is new
- [x] Agent sees the browser you use | M4 | 2 | JavaScript | The MCP server finds the C1 that is open and reads its session while it is written: every tab, request, reading, script, message and cookie
- [x] Agent controls the browser | M4 | 4 | C++, JavaScript | Tabs, navigation, reload, back, clicking, typing, scrolling, pictures, reading the page and running script in it, over a channel of C1's own instead of an open debugging port
- [x] Agent uses every tool of C1 | M4 | 2 | JavaScript | Watch rules, stops, continue, keeping, opening recordings, notes and replay all work. Each new part of the sidebar has to bring its command along
- [x] Rights for agents | M4 | 3 | C++, JavaScript | Off, read only, ask before acting, or act freely; set in C1, shown while an agent is connected, with one button that ends it
- [x] Browser pages closed to agents | M4 | 1 | C++ | The browser refuses every address that is not a site, before Chromium sees it, also javascript:, file: and view-source:
- [x] Rights held by the browser itself | M4 | 3 | C++ | The browser checks the list of sites on every command, so a program that skips our MCP server gains nothing. Only listed commands and parameters pass at all
- [x] What the agent did | M4 | 2 | JavaScript, C++ | Every click, text and script of an agent as events in the recording, marked as the agent's, so they are never mistaken for the site's or the person's
- [x] Connect Claude with one press | M4 | 2 | C++, JavaScript | A button in the Agents view registers C1's MCP server with Claude Code and the Claude desktop app, says whether it is connected and takes it away again
- [x] Panels in the chat | M4 | 3 | JavaScript | show_site puts a live panel into the conversation: activity, what a site reads, where data goes, which scripts work. Rows open, and one press asks about an event. By the MCP Apps standard, so every client that has it shows it
- [x] Start and ways of working | M4 | 2 | JavaScript | start says what is open, what is allowed and what fits the question; six recipes lead through whole tasks, and a person finds them as commands
- [x] Newest MCP protocol | M4 | 2 | JavaScript | The version of July 2026, which has no beginning to agree on, and the older ones beside it
- [x] More panels | M4 | 3 | JavaScript | One request with its fields and who packed them, two visits side by side, the picture of a page with what an agent is about to press
- [x] Progress of long tasks | M4 | 2 | JavaScript | capture, watch, replay, test and blame tell a client that asks how far they are
- [~] Extension file | M5 | 2 | JavaScript | One file to double-click that adds C1 to the Claude desktop app: made, and its server starts from it. Not tried in the app itself, which may bring a Node that is too old
- [x] Agent watches with you | M4 | 2 | JavaScript | A short frame around what an agent is about to press, only in the C1 panel's picture of the page, never in the page itself
- [x] code command | M4 | 2 | JavaScript | Which functions ran and how often, which never did, and one of them laid out to be read with its parts that never ran. Counted by V8 in a capture or, without disturbing the visit, in a replay
- [x] test command | M4 | 3 | JavaScript | Changes one answer in an offline replay, next to one with nothing changed. The expectation is said first; the answer is pass, fail or undecided. The packed results of a test are not kept
- [x] Checked claims | M4 | 4 | JavaScript | What a model notes is a suggestion. A test in a replay makes it supported or refuted, only a person can confirm it, and new words begin again
- [x] Shared session with an agent | M4 | 4 | C++, JavaScript | You and the agent look at the same recording, and the Agents view lists each question it asks and each thing it does, while it happens
- [ ] Follow the agent | M4 | 1 | JavaScript | One switch that opens in your view whatever event, script or request the agent is looking at
- [ ] Agent panel | M4 | 4 | JavaScript, C++ | Talk to the connected agent beside the page. What it says points at events, requests and VM steps that open with a click. Runs on the person's own Claude Code
- [ ] Names and notes shared by agents | M4 | 3 | JavaScript | Several agents work on one VM or module: who has which handler, what it does, checked by whom. Names appear in every view and carry over to the next version
- [ ] Agents without page contents | M4 | 2 | JavaScript | One more level of rights: an agent sees structure, counts and digests, and every text, body and value is held back
- [~] Secrets hidden in every answer | M2 | 3 | JavaScript | Cookies, stored values, login and token headers, passwords and card numbers are hidden in every answer, error and progress message of every verb, for a model and on the command line, and the same value again wherever it turns up, in any of about 20 ways to write it, also inside each other, or cut off. The harness does it in one place, and a test calls every verb on planted secrets. Nothing a page writes, sends, stores or names can make it hide less: there is no list of exceptions, and a second test attacks this rule. Missing: what a page encrypts or takes apart into short pieces, short values away from the place they are read, passwords in fields with strange names, and pictures
- [~] Redaction as a setting | M2 | 2 | JavaScript, C++ | A switch in the Agents view: with it off, agents get cookies, tokens and passwords as they are. Counts from the next answer on, is remembered, and only the person can change it, not the agent. Missing: the browser keeps the choice with the next build; until then the switch is shown but cannot be changed
- [x] Sites an agent may read | M4 | 2 | JavaScript, C++ | Reading live shows every site that is open, also private ones; a list of sites to leave out, or to read only, set under Agents
- [x] Closed tabs in the recording | M2 | 1 | C++ | A record when a page is closed, not only the end of its whole process

## C1 interface

- [x] C1 as a program | M5 | 2 | C++ | C1.exe with its own icon: one double-click opens the browser with the C1 sidebar and nothing else. Later it should bring the browser with it as one installer
- [ ] Final design | M2 | 4 | JavaScript | One look for the live view, VM tools, code map, diff, search and notebook; today's live screen is a test version
- [x] It just works | M2 | 2 | C++ | C1 records from its first moment into a folder of its profile, so the sidebar already has the page's data: no flags, no restart. At most 1 GB, removed when the browser closes unless "Keep it" was pressed
- [x] The interface leaves no trace of its own | M2 | 1 | C++ | C1's own pages are not recorded, or the live view would watch itself
- [x] Interface files beside the program | M2 | 1 | C++ | The page's files are read from a folder next to C1, so the look can change without a new engine build
- [x] C1 page inside the browser | M2 | 4 | C++, JavaScript | chrome://c1 reads the recorder inside the browser itself: no second browser, no debugging connection, no Node running. Views: Overview, Requests, Readings, Scripts, Events
- [x] C1 in Brave's sidebar | M2 | 3 | C++, JavaScript | A button in Brave's own sidebar opens C1 beside the site, in Brave's colours and type
- [x] Charts that filter | M2 | 3 | JavaScript | Activity over time, what is read about you, where data goes, which scripts cost time; dragging or clicking a chart filters everything below it
- [x] The panel follows the tab in front | M2 | 2 | C++, JavaScript | Changing tabs changes the site the sidebar shows; today it shows the newest site until one is chosen
- [x] A panel that holds still | M2 | 2 | JavaScript | A busy site no longer rebuilds the panel three times a second, which swallowed clicks and closed menus: only what changed is touched, and nothing moves while a button is down
- [x] A new tab without zeros | M2 | 1 | JavaScript | Before a site is open the panel says so, and Brave's own background requests are not counted as a site's
- [x] One script, everything about it | M2 | 2 | JavaScript | Clicking a script shows what it cost, read and sent, and its code
- [~] Quick first look at long sessions | M2 | 2 | JavaScript | A 68 MB session opened in 7.3 seconds, now 5.0, both while a build kept the computer busy, with progress shown meanwhile. Next: read the newest part first
- [x] Full-size research page | M2 | 4 | JavaScript | From 900 pixels on: a navigator with hosts, scripts and the functions behind recorded events, the view, the details, and a code pane below. Every edge can be dragged, sizes are remembered, details go back and on
- [ ] Two views side by side | M3 | 2 | JavaScript | Execution beside Trace, or the code of two scripts, each with its own filter. The panes there are now always follow the one view
- [x] Open a recording file | M2 | 2 | JavaScript | Choose or drop a .c1rec file on the C1 page and see it with the same views as a live site; several parts together are one session
- [~] List of kept recordings | M2 | 2 | C++, JavaScript | The page lists them with date, first sites and size, and opens one with one press. Missing: the engine does not answer `kept` and `kept/<name>/<part>/<offset>` yet, see docs/INTERFACE.md; until then the page only opens files
- [x] Views for researchers | M2 | 3 | JavaScript | Cards and sentences are gone. Dense sortable tables with exact API names, arguments, values, script:line:column, offsets and digests, and a detail page for every API and script
- [x] A filter language | M2 | 2 | JavaScript | host:cloudflare status:4xx down:>10k -type:font script:54 /pattern/ in every view
- [x] Copy as cURL, fetch, JSON and TSV | M2 | 1 | JavaScript | One request with its headers and body as a command, or a whole table for a spreadsheet; bytes as a hex dump
- [x] Keys for everything | M2 | 1 | JavaScript | / for the filter, arrows or j and k for rows, 1 to 7 for views
- [x] Code view for minified code | M3 | 3 | JavaScript | Every script laid out by our own tokenizer, each line with its line:column in the file, folding, search (text, pattern, place, offset), marks with the last value at every recorded call, and the way from a call to its function, from a function to its callers, and back
- [ ] Every use of a name | M3 | 3 | JavaScript | Click a variable and see all its uses in its scope. The tokenizer knows no scopes, so this needs a parser for the function in sight
- [ ] Names somebody gave in the code view | M3 | 2 | JavaScript | A researcher renames _0x3cf252 once and reads the new name in every view, as in IDA; kept beside the recording, never written into the code
- [x] Same code compiled again | M3 | 2 | JavaScript | Scripts with the same tokens in the same order are one row with the number of compilations and of different texts; the details show every copy with the values that are its own. For agents: `variants`
- [ ] Nearly the same code | M3 | 3 | JavaScript | Two versions of a script with statements added or moved: match functions by the shape of their tokens and show what is new. Also the first step to port notes to the next version
- [ ] What a script compiled every second is for | M3 | 2 | JavaScript | The eval that Turnstile compiles once a second is 1.3 MB of spaces, a pattern and the time. Say what such code does: text that is only there to cost memory or time, and how long each compilation took
- [x] Columns to choose | M5 | 1 | JavaScript | Hide, widen and add columns, remembered for each table. Added to choose from: URL, content type, server, cache, end, clock, stack depth, entry function, task, worker, offsets
- [ ] Double-click on a recording | M5 | 2 | C++ | Windows opens .c1rec files in C1; comes with the installer
- [ ] C1's own sidebar | M5 | 5 | C++, JavaScript | Takes the place of Brave's sidebar, with a panel for each job: Live, Requests, Code, Recordings, Replay, Agents, Notebook. Comes after the agent work, which decides what the Agents panel has to show
- [x] Execution tree of a script | M2 | 4 | JavaScript | What a script really did, as in a decompiler: numbered steps 1, 2, 3 in exact order, a tree of task, function and call with counts and time, and jumps to the code. Today it is a flat list. Built from recorded call stacks, so it holds every function that led to a recorded event
- [x] The execution tree and the code for agents | M2 | 2 | JavaScript | `execution` gives the tree, the graph and the stacks in pages, any row can be opened again by its number; `listing` gives laid out code with the calls, callees and callers recorded in it. Everything a page wrote is marked, comments come apart
- [x] Function graph | M3 | 3 | JavaScript | Functions as boxes and calls as arrows with counts, like the graph view of Ghidra or IDA, for one script or one request; a click opens the code
- [x] Every function call, exactly | M4 | 5 | C++, JavaScript | `c1 trace` runs a recorded session again and counts every call, return and error of a chosen script or range of functions, with callers: 1,973 calls of a recursive function in page, frame and worker, exactly
- [x] Numbers that say what they count | M2 | 1 | JavaScript | "Things read 137" next to "4,649 readings" were different APIs next to calls. Every number now has its unit, a repeated call is no longer counted twice, and numbers of calls carry ≥ because the recorder writes its counter at the 1st, 2nd, 4th, 8th call
- [x] Final number of every counter | M2 | 2 | C++, JavaScript | A second after a counter changed, when a frame goes and when a thread ends the recorder writes what it says now, by page, line and result. A page that counts its own calls agrees with the recording, 5,000 readings and a worker ended while it ran included. `Session.least` names the processes where it is not so: older recordings, lost records, a process that ended within a second of its last call
- [x] Pivot by call stack | M2 | 3 | JavaScript | From the 126 readings and 64 requests of a script straight to the exact stacks behind them, each with its calls, requests and the SHA-256 of what was sent. Totals in milliseconds do not say who did it
- [x] Kinds of hosts | M2 | 2 | JavaScript | First party, ads and analytics, challenge and login, content delivery, as a tag and a filter (party:challenge) in every view. The list is short and written down with its reason; what it does not know is called third party, never guessed
- [x] Slices and differences as JSON Lines | M2 | 3 | JavaScript | APIs, hosts, requests, scripts, functions, stacks, cookies and events of a time window as rows in a fixed order with their units, and what differs between two windows or two recordings: in the page, as "slice" command and for agents
- [ ] Event timeline | M2 | 3 | TypeScript | Everything a page did, in order, on one time axis
- [x] Code beside each event | M2 | 3 | JavaScript | The details of an event show its function in the code view, and a pane below every table follows the chosen row
- [x] Navigation on the left | M2 | 3 | JavaScript | Evidence and tools as a list at the side that folds to icons and stays as it was left; in the sidebar a strip of icons. Recordings is a view of its own. The details of a request have parts: General, Headers, Payload, Response, Cookies, Caller, Time. VM, Fingerprint and Notebook get their entries when they exist
- [ ] Files as a tree with open files | M3 | 3 | JavaScript | Everything a page loaded by frame, host and folder, not only scripts as in the navigator. Open files stay as tabs above the code, and a foot line says place, size and SHA-256
- [ ] A job that says what it does | M3 | 2 | JavaScript | Everything that takes longer than a second names its step, says how long it runs and can be stopped: search, diff, the reading of a second recording, a replay, the VM
- [ ] Body as a researcher reads it | M2 | 2 | JavaScript | In Payload and Response: laid out or as sent, wrapped or not, hex, a field to find in it, content type, encoding and SHA-256 above it
- [ ] Request and answer side by side | M2 | 2 | JavaScript | Both halves in sight at once, each with its own parts: headers, query or cookies, body, raw. Below the list or beside it, one button to change. Above them method, status and the address with host and path set apart
- [ ] Bodies that can be read | M2 | 3 | JavaScript | Line numbers, folding and colours for JSON, forms and scripts, a choice of JSON, tree, form, text, hex and decoded, search by path such as `$.context.userAgent`, and the path of the value under the pointer. API values found in a body are marked in their place
- [ ] Pinned and muted sources | M2 | 2 | JavaScript | Hosts, scripts and functions pinned above the list, and noisy hosts out of sight with a number that says how much is hidden. Remembered for each site
- [ ] Filter rows | M2 | 2 | JavaScript | Field, comparison and text in rows, each with its own switch. They write the filter language, so both ways stay the same filter, and a filter can be kept under a name
- [ ] Columns from inside requests | M2 | 2 | JavaScript | A header, a parameter or a field of a JSON body as a column, to tell requests with the same address apart, such as the kind of each Turnstile message
- [ ] Marks and comments on rows | M2 | 2 | JavaScript | A colour and a short text on a request, call, script or VM step, to be filtered by. Kept beside the recording and shown to agents, together with their notes
- [ ] Tabs of views | M2 | 2 | JavaScript | Each tab keeps its view, source, filter and chosen row over the same recording, and opens from a host or script with a click
- [ ] Search box from everywhere | M2 | 2 | JavaScript | Ctrl K opens one field for views, actions, requests, scripts, functions, names and opcodes
- [ ] Back and forward | M2 | 1 | JavaScript | Returns to the exact row, script line or VM step that was open, with a list of the last ones
- [ ] Fingerprint view | M2 | 3 | JavaScript | What a page asked by surface: canvas, WebGL, audio, fonts, device, permissions, storage, WebRTC. Canvas results as pictures with the calls that drew them, and which request each reading went into
- [ ] What is behind a site | M2 | 3 | JavaScript | Hosting, delivery network, server, framework, protection product and API routes, each with the header, cookie name or path that says so. Only from the recording, nothing is asked of the site
- [ ] Byte tools | M2 | 2 | JavaScript | A chain of decoders for a chosen value, JWT, float lists; the chain can be kept and named in the notebook

## Proof

- [x] Hard test VM | M4 | 4 | JavaScript | `bench/compile.js` puts any small function into a VM: merged opcodes, two instructions in one, junk code with conditions that always hold, more VMs around it. Ten functions come back and are right for arguments that were never recorded
- [ ] Other people's obfuscators | M8 | 4 | JavaScript | Programs we wrote, protected by tools we did not design
- [ ] Blind test VM | M8 | 2 | JavaScript | Built or picked by you, with no hints given
- [ ] Recorded real VM | M8 | 8 | C++, Rust | A BotGuard-class VM explained offline from a saved recording
- [ ] Next version of the same VM | M8 | 4 | Rust | Shows how much of the work survives an update
- [ ] Public benchmark | M8 | 3 | JavaScript | Test VMs from easy to hard with known answers, so others can measure C1 and other tools
- [ ] Shareable recordings | M8 | 3 | JavaScript | Private data removed, so other people can check a finding themselves

## Decisions

Ideas that pulled in different directions, and what came of them. Every idea discussed ends up here or as a feature above.
Each is one line: `- [state] Topic | the contradiction | the outcome`. State: `x` settled, `?` still open.

- [?] Meaning of escalate | It was on the original list without a description | Proposed: record deeper in steps, from network to scripts to VM trace. Waiting for your answer
- [x] What an agent may read | Researchers often need the real token or cookie, but what a model reads goes to its provider and into the history of the chat | The person decides with a switch in C1. The users are researchers, so sending data to a provider is no reason to hold features back. Hidden stays the default, because one click shows the values, while nothing takes back what was sent
- [?] Hardest VM tricks | A test VM built from our own guesses may miss what hurts in practice | Merged opcodes, junk code and nesting come first; tricks from your own cases should replace our guesses
- [x] Not every script is a VM | The VM tools assumed there was one, but parsers, decompressors and game boards look similar | Judged by behaviour, not looks: the program stays the same when the input changes, follows a steady path with a few branches, runs different code per number and passes values between them
- [x] Say VM early or be sure | One run is quick, but a data decoder then looks like a VM | One run never says more than possible; a second replay with another input is needed
- [x] Check every script or only some | Tracing every script in depth is slow, but skipping one could miss a VM | Cheap signs pick the suspects, the replay checks them, and scripts that were not checked are listed as not checked
- [x] A VM is not always protection | A Game Boy emulator is a real VM but protects nothing | First is it a VM, then what it is for, as two separate answers
- [x] See everything, stay unnoticed | Tracing every step slows the page, and a page can measure that | Cheap facts are recorded live; a replay follows behind and fills in VM steps and values
- [x] Undetectable | It was asked for as a certainty, but no hook costs zero time | It is a goal tested against clean Brave on every build, never a promise
- [x] No debugging interface, yet the live view uses it | Hard rule: C++ only. The live view had to start before Brave was built | The debugging interface and Chromium's trace are stand-ins; C++ hooks replace both
- [x] Frozen clock | Exact replay needs time to stand still, but a frozen clock on a live page gives us away | Live pages get real time, which is recorded; only the replay returns recorded time
- [x] Wait for Brave or build now | Engine code cannot run in a page before the build, but waiting wasted time | Everything that can be tested outside the browser is built now; edits to Brave start once the clean copy is saved
- [x] Our own engine or REB's | Porting would save work; our own code can fit our goal better | Our own. REB is for ideas and pitfalls only
- [x] Our own cause chain or Brave's PageGraph | PageGraph already exists but records only selected APIs | Our own
- [x] Replay is a small part | It is a small share of the features, but the oracle, what-if, sweep and past breakpoints all need it | Built early and kept narrow: VM-style scripts first, ordinary pages after
- [x] Exact tracing or cheap recording | A researcher wants every function a script ran, in order; recording every call on a live page would slow it down enough to be noticed | The live recording has every function that led to a browser call. The complete trace is made afterwards, in the replay, for the script that was chosen
- [x] Tagging hosts or guessing | A tag for ads, analytics and challenges saves half the triage, but a wrong tag hides what one is looking for | A short written list with exact names. Everything else is third party, and a tag never removes a row unless the filter is set
- [x] Every VM is custom, yet it should be automatic | No two protections share opcodes, encoding or registers, so nothing can be known in advance | What they share is V8: the meaning is read from the recorded steps and values of each VM, never from a list of known ones. What did not run, original names and a wrongly picked dispatcher still need a person
- [x] Automatic or by hand | Full automation was the wish; hard VMs have parts no tool can settle | The Ghidra and JADX standard: a useful automatic first version, with your corrections kept
- [x] Proven or tested | Proven sounds stronger, but an untested case can always differ | Results say passed N cases, refuted or untested
- [x] A model that guesses | Models label opcodes quickly and are sometimes confidently wrong | The model suggests, the engine tests, and only what passes is kept
- [x] Learn handlers from inputs and outputs | Pairs alone fit too many explanations | Handlers are derived from the traced operations; the pairs are used to test them
- [x] Change every input byte | Each change needs its own replay, and after a hash every output byte moves | Groups are changed first and then split; values are compared before the hash
- [x] Taint inside V8's values | Changing how V8 stores values would break its compiler and memory layout | Labels are kept beside the values
- [x] Code that never ran | Forcing a branch shows it, but may reach a state that could never happen | Allowed in replay only, marked as forced and never used as evidence
- [x] Our own test VM as proof | We know its answers, but we also wrote the tool | It only shows the basics; other people's obfuscators, a blind test and a real recorded VM must follow
- [x] Shields on or off | Shields changes canvas results on every run, but switching it off is not normal browsing | On in the live view, off in captures; runs with different settings must not be compared
- [x] Compare with Chrome or Brave | The goal was to look like Chrome, but pages can already tell Brave and Chrome apart | The integrity gate compares with clean Brave
- [x] Test screen or official screen | The live view works, but it is lists in a separate window | A test version; the data groups and the "why" view carry over to the official design
- [x] When a feature counts as done | Many parts work on their own | Only when the whole feature works; parts count as started
- [x] Changed identity on live sites | On the original list, but together with the solver ideas it becomes a tool for passing as someone else | Identity changes in replay only; live visits use this PC's real identity, and a proxy per tab stays
- [x] Synthetic human input and made-up interaction time | Listed under behaviour; it shows a detector nothing about its own code | Not built. The sensor map and sensor weight test cover the analysis side
- [x] Fresh payloads for a chosen identity | Rebuilding a payload proves we understand it; generating new ones makes a bypass tool | Only a recorded payload is rebuilt, from its own recording, and compared byte for byte
- [x] Self-repairing loop against a live site | A regression check is useful; an unattended solver is not analysis | The check runs on saved captures or ones you make, and reports what broke in the analysis
- [x] One V8 hook or thousands of generated files | Brave's PageGraph puts a probe in every generated API binding, which rebuilds thousands of files and is easy to break on updates | One hook in V8 that every API call passes through, page, iframe and worker alike
- [x] Record every API call or stay fast | Pages make millions of calls; writing each one would slow them enough to be noticed | Calls that reveal the visitor are kept per calling line and result; all others are counted and written the 1st, 2nd, 4th, 8th time
- [x] Exact counts or few records | A loop of a million calls should not make a million records, but a count must not be wrong either | The recording doubles, and once a second one record says what all changed counters are now; where that is missing it says "at least"
- [x] The build we work on or a stable one | Tests and tools could start a browser that is half rebuilt | Tools use a copy of the last build that passed the tests
- [x] Tidy header list or fast rebuilds | Listing one new header in V8's public list marked 10,820 files for rebuilding | Our V8 code stays out of public headers; only the files that need it include it
- [x] Values on the live screen | Values make the reads meaningful, but cookies and stored data can hold logins | Shown for everything except cookies and storage, whose values stay in the recording file
- [x] Same label for captures and watched sessions | Both are named after the site, so a comparison by name mixed in sessions that hold no request details | Labels in diff mean captures only; asking for a watched session by number says why it cannot be compared
- [?] Short events or whole values | An agent needs short lines to read a page quickly, but text beyond the first 200 characters cannot be searched | Whole values are one command away; searching inside them would mean reading the full recording each time
- [x] Record scripts early or late | Hooking the compiler sees everything, but also scripts that never run and V8's own temporary ones | The hook sits where a script is about to run, which covers fresh, cached, eval and WASM code in one place
- [x] Function names a page can choose | A page can rename its functions and give eval code a made-up address, so names can mislead | Names are shown as a help; the script number, line and column come from V8 and are what the tools rely on
- [x] main or stage | Fast progress needs unfinished work saved, but others should always find a version that works | Work goes to stage; main only gets what passed every test on our own build
- [x] Guess who injected code, or record it | Code from Shields has no address and no caller, but a page can get the same look with setTimeout("code") | V8 is asked whose code is running at that moment, which a page cannot change
- [x] Start listening before the page starts | Opening an address directly is quickest, but the first request leaves before anybody listens; waiting for a worker's answer first makes it hang | Pages open empty and are then sent to the address; workers get their orders and the start signal together
- [x] navigator.webdriver while a person browses | Chromium says "automated" when it is asked for any free debugging port, so C1 looked like a bot although a person was using it; a bot test page showed it | A browser used by hand gets a port with a number, which Chromium does not call automated. A browser that code drives keeps saying that it is
- [x] Test pages for bots: a goal or a measuring tool | They show what our tools change, but working until every detector is content is a different project | Used to compare C1 with plain Brave. A difference is a bug in C1; what plain Brave also shows is left alone
- [x] Change V8's list of functions or work around it | A clean new builtin marked 11,800 files for rebuilding, because nearly all of V8 includes that list | An existing runtime function got a second use, with a note that says why
- [x] A number on every message | Linking sender and receiver needs a number, but a page must not see one | Chromium's own trace number is used; where there is none, it travels in a field meant for the debugger
- [x] Whole values or no lost records | Long buffers are evidence, but hundreds of them fill the shared memory before it is saved; one page lost 6,459 records that way | Each API keeps its first 2 MB of long values whole, then the first 1 KB and the real size
- [x] Which function sent it: the last one or the interesting one | Monitoring libraries replace fetch, so the last function is the same wrapper for every request; on a real page all of them pointed at rollbar.min.js | All callers are recorded and shown. The first caller from another script is named on the line, and a place that sends for several callers is marked as a probable wrapper
- [x] Guess where a function ends or ask V8 | Finding the end by reading the text fails on packed or broken code | V8 already knows both ends, so they are recorded once for each place on a stack
- [x] Report every answer without a body | A HEAD answer or the browser's own question before a cross-site request never has a body, yet each was listed as a problem | Those are not asked for; a real loss is shown on the request itself with the reason
- [x] Stop on a record that makes no sense or go on | Stopping hides good records behind one bad one; going on could hide the bad one | The others go on, and the bad one is listed by number under problems
- [x] Repair Chromium's trace or replace it | The unmodified development build waits 5 seconds too, the installed Brave 40 ms; a shorter flush or stop timeout and no spare process did not help | Repaired. A page process that starts during a trace copied "need not confirm the stop" before the connection had set it, so the browser waited for an answer that never came. Why the installed Brave is not affected was not looked into
- [x] Delete hidden text or keep it | Hidden text can carry instructions for a model, but for reverse engineering it is often the clue | Nothing is deleted; it stands in its own field with the reason, and code comments can be put back with raw
- [x] Mark what is untrusted or list what is ours | Marking page fields one by one fails when one is forgotten; a function or event name can already carry an instruction | Our own words are on a list and everything else is marked. The test page found two leaks the first version had
- [x] Layout from Blink is free | Blink knows the layout already, but asking for blended colours and rectangles as well stopped a page with 10,000 elements for 0.6 seconds | Only styles, boxes and paint order are asked for, colours are worked out outside, and the reading comes last
- [x] Text on a picture: seen or hidden | White text on a dark photo is normal, but the colours of a photo are not known to us | Contrast is checked with the page colour behind it; when that fails the text is listed apart as "cannot be checked"
- [?] Marks make answers longer | Marked answers are 1.2 to 1.7 times as long, which costs an agent money and room | Kept for safety; shorter marks are worth testing once agents use it daily
- [x] The browser already knows every cookie verdict | The plan said so, but Chromium keeps quiet when the cookie store itself refuses, for example when a script writes over an HttpOnly cookie | Two small edits in the network service make it report every refusal
- [x] Show a cookie at once or wait for its verdict | The verdict comes from another process about 0.1 seconds after the write | The write waits for it; after 3 seconds it is shown as "outcome not seen", never as stored
- [x] Where bodies are recorded | In the page process, in the browser process, or in the network service | In the network service, where every byte passes once before anybody gets it. It gets its own ring, and page processes may not write network records
- [x] Network recording needs a request id | Chromium only gives a request an id while a debugger is attached, so recording without the debugging interface would have nothing to join a body to its caller | The recorder sets the same kind of id itself when none is there
- [x] Wait for the recorder or lose part of a body | A download can be faster than the file is written; waiting would change the timing a page can measure | Never wait. A lost part is counted and the body is marked incomplete, never shown as whole
- [x] Compressed bodies | Newer Chromium can leave decompression to the page process, so the network service may only see compressed bytes | The bytes are recorded with their encoding and unpacked when reading; proven with gzip, deflate, br and zstd
- [x] Rebuild after every change or once per batch | Every rebuild costs minutes of waiting, but one huge untested build hides which part broke | All engine work of a batch, ideally a whole category, goes into one build; changed files are compiled on their own first to catch typos. A batch is only split when a failure cannot be traced
- [x] Tell browsing and network apart without a debugger | Without the debugging interface nobody says which page a request belongs to | The recorder names the outermost page of every frame; requests are joined by request number, new documents by frame and address
- [?] Everyday recording keeps secrets | Recording everything also stores passwords and private messages in request bodies on this computer | It is off unless started with "c1 browse", stays in a folder git ignores, and the oldest parts are removed above 4 GB; hiding secrets inside bodies is still open
- [?] What starts code is unknown without the trace | Chromium's trace says which timer or click started a script, but reading it needs the debugging interface | A recording without it says so for every event; recording timers and events ourselves would close this
- [x] Clean the code now or after the features | Long lines and large functions keep contributors out, but moving code around untested features hides mistakes | Features are tested and committed first, then the clean-up comes in its own commits that change no behaviour: layout, then folders, then splitting the largest functions
- [x] Optimised code hides clock reads | The plan said V8 turns Date.now into a direct clock read that a hook cannot see | Measured: the build without any change to V8 counts all of them. The patch written for it was removed. Why V8 does not take its shortcut here was not looked into
- [x] A command file or a real program | Double-clicking c1.cmd opens a black window and looks like a script; a real program needs building for every release | The user wants an executable. It comes with the C1 interface; until then c1.cmd stays. Features go first, then the code clean-up
- [x] Interface now or after Observation | Observation still has its last batch in the build; the user wants the interface next | Interface first, once this batch is tested: seeing results makes every later feature faster to check
- [x] Interface in a second window or inside C1 | A separate screen over a debugging connection exists today and a page may notice that connection | Built into C1: a page of its own and a side panel, fed by the recorder inside the browser
- [x] Record always or only when asked | A recording holds cookies and page contents, so recording silently is a risk; a sidebar that "just works" needs the past of the page it opens on | Always, but temporary: at most 1 GB on this computer, removed when the browser closes, kept only when the user presses "Keep it". `--c1-no-record` turns it off
- [x] A list of events or charts | The first C1 page was a list with labels; the user expected charts, more detail and something that feels native in Brave | Charts first, details behind every one, Brave's own look, opened from Brave's sidebar
- [x] c1.cmd opens the old live view or C1 itself | It still started the older browser with a second window beside it, so none of the new features showed | It opens C1 alone; the sidebar is the interface. The old live view stays as a command for agents and for browsers without our recorder until C1 replaces it
- [x] Rebuild per feature or per category | One rebuild per feature finds mistakes early but costs the user hours of waiting | Per category. Changed files are compiled alone first, which takes a minute, and everything that needs no engine is tested in between
- [x] c1.cmd or C1.exe | A real program needs building before the first use, while a command file works at once | C1.exe; the command file is gone. It is made in seconds without a browser build
- [x] Record the browser's own background requests | They share the mark "keeps nothing on disk" with private windows, and only that mark is known inside the network service | Left out together with private windows: rather too little than something private. --c1-record-private brings both back
- [x] Stop a page or stay unnoticed | A page that stands still can see in the clock that time went by, and an alarm of the site can fire meanwhile | The person decides per API and only while a C1 page is open; everything else stays as it is. A replay is the place to stop without being noticed
- [x] Remember visits or leave nothing behind | "Removed when the browser closes" is a promise, but comparing with the last visit needs a memory | Only names of scripts, hosts, readings and cookies of the last 200 pages stay, never a value or an address with its fields, and one button removes them
- [x] The same value or a proven way | A short value such as 8 is in nearly every request, so finding it says nothing | Short values only count when the field has the name of the reading, the address of the page never counts, and the page says "the same value" instead of "came from". Taint tracking stays the proof
- [?] WASM calls recorded by default | Seeing every call keeps V8 from using its fastest wrappers: about 80 ns more per call, and JavaScript and WASM can call each other 980 instead of 4,000 levels deep, which a page could measure | On for now. If real sites become slow or a target measures it, it becomes a switch
- [x] Virtual clock or recorded clock | Chromium can already run a page on a virtual clock, but it stands still inside a running script, so a VM that waits for time to pass never ends, and only some values repeat | Replay hands back the recorded readings one by one; the virtual clock at most helps to skip waits
- [?] Debug checks on or off | They found two bugs of ours, but they also end the browser over things a release build ignores | On in the test build, off in the copy for daily use, once there is time for a full build
- [x] Show everything or show what matters | Eight thousand events were all listed, half of them script runs and the same clock call again and again | Repeats become one row with a number, script runs are shown when asked for, and long lists begin short; the recording still has everything
- [x] Live or readable | A list that updates all the time cannot be read or clicked | It updates in place, waits while a button is down, keeps the reader's place, and has a pause button that never stops the recording
- [x] Agents over a debugging port or a channel of our own | A debugging port gives an agent everything at once, but every program on the computer can use it, and C1 promised to work without one | Reading comes from the recorder, which a page cannot notice. Control goes over a private channel inside C1 that only exists while the person allows it
- [x] An agent in control and a page that asks | A page can ask whether code drives the browser, and the earlier decision is that C1 then says so | Reading along stays invisible. A tab that an agent clicks, types or runs script in says that it is automated
- [?] Control everything or ask first | An agent that reads a hostile page may be talked into acting in tabs where the person is logged in | Four levels from off to act freely, the person chooses. Proposed start: ask before acting on a site the person has not opened or allowed
- [x] Finish the release build or stop it | It had run for 44 minutes, but V8 and the page engine, which the new work changes, had not begun | Stopped. The engine batch goes in first and the release build continues after it, so nothing large is compiled twice
- [x] Give agents the debugging language or only our own words | Chromium's language can do everything and is well tested, but it also reaches settings, other extensions and C1's own page, where an agent could raise its own rights | Its language, limited in the browser to pages of the web, plus one word for C1's own tools that cannot change rights
- [x] Read a page by script or by its outline | A script in the page is flexible but can be noticed and fooled, and it also reads text that nobody sees | The accessibility outline: no script runs, hidden text is left out, and everything that can be used gets a number
- [x] Hold replay answers in the page's own way or ours | Replacing V8's calls would be exact but slow for every page | The value is replaced after the call and before the page sees it; what does not fit gets the real value and is reported as a divergence
- [?] Record every answer | Replay needs every answer, not the 1st, 2nd and 4th, which costs time and space on every page | Packed: about 30 ns for a repeated answer and 10 bytes for a new one, measured outside the browser. The cost on real pages decides whether it stays on by default
- [x] Read everything or hide secrets | An agent should be able to read everything, but a login form in the open browser holds the person's password, and a model sends what it reads to its provider | Everything can be read, except passwords, card numbers, cookies and login headers. C1_SECRETS=1 shows those too, chosen by the person and not by the agent
- [x] Our server on this computer or in the cloud | Services such as Higgsfield are connected by an address and a sign-in, which also works on a phone, but then everything somebody browses would pass through a server of ours | On this computer. What makes them good to use is taken over: panels, a start, recipes, one step to connect
- [x] A panel that talks to the model for the person | One press should ask about an event, but the names in it were chosen by the site, and a site could put its own words into the question | The question holds only the number of the event
- [?] A sidebar of our own or Brave's with our buttons | Writing the whole strip again would mean keeping up with every Brave update, but one C1 button among Brave's does not feel like a tool of its own | Proposed: Brave's strip stays as the frame, with our buttons in it, one for each panel, and without wallet, chat, news and talk. Open: whether bookmarks and history stay
- [x] Many categories at once or one after the other | Work jumped between agents, replay, interface and builds, and each category stayed half done | One category is finished and tested before the next. Bugs and speed come after the features. First: Agents and deep work. The vm command moved to VM tracing, because it needs the tracer inside the browser
- [x] When is a claim proven | A test that passes shows what follows from one changed answer in one recording. Calling that a fact would be too much | It is called supported, one failed test outweighs those that passed, and only a person confirms
- [x] A replay with changed answers could make payloads for another device | That is the way to test what a payload depends on, and also the first half of a tool for faking one | Runs offline, the results live in a store that is removed, and the answer names the fields that changed and not what is in them
- [x] Explain everything or trust the reader | The views said things like "What it reads about you" in large cards, which the user called a guide for an intern | They are for working researchers: exact terms and dense tables like DevTools or IDA; explanations only as tooltips and in docs/
- [?] How well a hidden site is hidden | The list goes by name. The same site under its IP address, through a proxy or a translation service is another name, and text a person copied from it can be pasted by an agent | Names only, said in docs/AGENTS.md. The recording itself keeps hidden sites, because it belongs to the person
- [x] May an agent know which sites are hidden | The list of hidden names is in the file with the rights, which an agent can read as a program of the same user | Yes: a refusal has to say why, and hiding the name would only pretend safety
- [x] A few commands or all of Chromium's language for agents | Network, Storage and Debugger would be handy, but they also read cookies of every site | A list of allowed commands and parameters. Reading comes from the recording. A new tool has to add its command to the list
- [x] Whose scripts count | Brave runs scripts of its own in every page, and they were counted as the site's | Left out of all numbers and lists; `world:` in the filter shows them
- [x] A counter that was called exact | The view called the counter of the engine exact, but it is only written at the 1st, 2nd, 4th, 8th call, so the true number can be almost twice as high | The engine writes last numbers now. A number is only exact where they arrived; the views still show every number as a least one
- [x] One worker or several | The user asked for three agents at once, while one category at a time was the rule and there is one source tree and 16 GB of memory | Three workers with categories that touch different files. Each still finishes one feature before the next, only one changes the engine, and one heavy job runs at a time
- [x] Prettier or our own layout | Prettier writes nicer code, but takes seconds for a megabyte, stops at broken code and does not say where a character came from | Our own tokenizer and layout that only add spaces and line ends. Prettier stays for the `code` command
- [x] Two functions that begin at the same character | A script that starts with a function and that function both begin at 0, and were one function in tree, graph and stacks | A function is known by its begin and its end
- [x] Deleting a kept recording from the page | A page that can delete files needs an order that takes a name, and a mistake there costs evidence | No such order. People delete the files themselves
- [x] What two runs are lined up by | Values, names of APIs or lines of code | The line of code, then the name. Values made wrong pairs: Brave shuffles the plugin list, and by value 637 of 2,529 calls had no partner instead of 276
- [x] Read off or tested | A formula read off the data flow looked proven, but when one operand named what another had just written, it was only right for that case: merged opcodes stayed unexplained or were right by luck | Whether operands meet is part of the explanation: two ways when both were seen, a named assumption when only one was
- [x] A list that never changes | A look into a table that nothing writes is folded to its value; a list of registers counted as one too, so a result made of it became a constant | It has to be a list no instruction writes into or hands to a call
- [x] Runs of a VM | One run, one listing | All runs that began at the same address of a program are read together as one function, so more branches are known; a value that differs between them becomes a parameter
- [x] Half a prediction | A step in which one result could not be worked out counted as open, even when another result was wrong | Each result is compared by itself: one that is wrong refutes the formula, whatever the others are
- [x] Constants or inputs | A VM can keep its constants in a list that looks like a list of arguments; from one recording nobody can tell them apart | With a second recording, what was the same in both is written into the code and named as assumed; with one, they stay parameters with their value
- [x] Release build now or after the features | It was stopped so that features come first, but the user wanted it to finish beside them | It runs at low priority. The engine worker writes code without touching the source tree meanwhile, because both builds read the same files
- [x] Last numbers and a browser that ends pages at once | When a tab closes, the browser ends its process without asking, so the numbers of its last second never arrive | The ring counts the threads that still had numbers to write. The recording then says `ended` for that process and its numbers stay least numbers; only those of a page that was quiet for a second are called exact
- [x] A traced replay and the page's own limits | The hook needs the interpreter, and without compiled code functions can call each other less or more deeply than in the recording | Accepted: a trace is asked for, runs offline, and the clock is the recorded one. An untraced replay is not touched
- [x] Frames that run the same script | Their timers read the same in the recorded order, so a replay mixed them up | The text of a turn also names the frame. The outermost page goes without, so older recordings fit as before
- [x] A page that asks for nothing | It had no answers to hand back, so it counted as recorded by an older browser and could not be traced | Its tape is empty but there: what ran and in which order is still something to replay
- [?] Recording can be measured | A page that times a reading in a loop sees 1.4 instead of 0.9 millionths of a second, in a worker 0.56 instead of 0.12, and a WASM call 0.09 instead of 0.01, in the developer build | Known and named in test/integrity.test.js; anything else that differs fails the test. The release build has to be measured, and "Cheaper recording of readings" and "Cheaper messages and WASM calls" stay open
- [x] Labels in V8 or from the trace | Labels beside V8's values need a rule in C++ for each bytecode and a build for each mistake | The trace already holds every value and every bytecode, so labels are worked out from it afterwards. One trace answers every question about a script. docs/TAINT.md
- [x] A payload split into its parts, or a guess | A wrong split would name the wrong reading | A split is only shown when the parts put together give exactly the text V8 had. Otherwise the whole text gets all sources. What the trace does not show is a source called unknown, never a constant
- [x] What `new` makes as a source | Every object made by `new` could be told as unknown, but then an empty Uint8Array looks like a reading | `new Date()` and classes of the browser are sources by name; classes that only hold what they are given pass that on
- [x] Count WASM calls in V8 | Telling the recorder about each call costs ten times the call | The shared wrapper counts by itself until the next record is due, and the numbers are read back at every write. Written and tested alone; not built yet
- [x] What Origin Trace does better | Seen in its video for 0.6.2 and its public repository: VM states step by step, a calm layout with navigation at the side, WASM tools, pictures of canvases, 101 operations for agents where C1 has 67 | All of it goes into the plan as our own design and code. Its files mostly carry no licence, and our decision to write everything ourselves stays
- [x] Fewer or more commands for agents | Origin Trace has 101 operations, C1 67, and each one costs an agent reading before it starts | The number is not the point. Missing are answers about VM states and WASM; they come as few commands with a choice inside, like vm and slice
- [x] Answers of a real browser given to a live page | The video ends with a script that gives a page other answers for webdriver, graphics and time zone until the shop lets the visitor in | C1 changes answers only in a replay (what_if), where it shows which field a check depends on. The user says that a changed answer is also how a finding is tested, and that is right: a replay shows what changes in the payload, but only a server can say whether it was believed. So it is planned for test pages on this computer or the local network, and not for other people's live checks
- [x] When an answer of the browser matters to a page | When its value is found in what was sent, or when another answer changes something | Both are told, apart. A value the page packed itself is never found, so only the replay can say no
- [x] Who asked for a request without a script | The recorder would need the parser's position from Blink, or the files in the recording are searched for the address | The files. It needs no engine change and works for old recordings: 159 of 185 such requests of a news site. An address in no file stays a gap
- [x] Skip what decodes texts | Behind an obfuscator 99% of the bytecodes only decode texts, and skipping code can hide what matters | Only a function with plain arguments, one result for the same arguments and no effect that others can see is skipped, and only when it was given constants
- [x] Everything in one browser | Many features do not make one tool, and the user wants one for people and agents that does the whole job | The measure is one job without leaving C1: record a page, find its VM, read its program, and say which readings are in which part of what it sent. A feature that shortens this job goes before one that only adds to the list
- [x] Who says that a feature works | The one who wrote it also writes its test, and a test can miss the same thing as the code | A separate verifier tries to show that finished lines are false. What does not hold goes back to `~`, so the number of finished features can fall
- [x] Icons in the sidebar: a row above or a strip at the side | A row costs 28 px of height and has room for 13 icons, a strip costs 40 px of width and has room for all that will come | The strip. It is the same list as in the wide page, folded
- [x] What to take from Proxyman | Its window is calm and quick to read, but it is made for traffic only, and a proxy between browser and server changes the TLS and HTTP/2 signs that detectors look at | The layout: request and answer side by side, bodies with structure, pins, filter rows, columns from a field, marks. C1 has the data from inside the browser, needs no certificate and changes no connection
- [x] Colour in dense tables | Coloured labels for every method and status are found quickly, but a table full of them has no emphasis left | Colour only for what is unusual or was marked by somebody: errors, blocked, still open, changed answers. GET and 200 stay plain
- [x] Changing answers of a live page as a proxy does | Proxyman can replace a response or script while a site is open. Useful, but then the recording no longer shows what the site did | In C1 replacement happens in a replay or on a test page of one's own, and the recording says what was replaced
- [x] A variable called undefined | The deobfuscator wrote `undefined` for `void 0`, which means something else where a parameter has that name; found by the verifier in 2 of 178 programs | Variables with the name of a value are renamed first, or the value is left as it stood. A script's own Function, eval, Math and others are no longer taken for the built-in ones
- [x] New VM features or VMs nobody prepared us for | The first benchmark: own VMs 90% of the instructions right and js-virtualizer 100%, but js-confuser-vm 0 of 781 and a blind VM 0 of 2,841. More views of a VM help nobody whose VM is not found | First the unknown VMs: opcodes that are compared with properties, registers in a list, long programs, large traces. After each step a new blind VM is made, because the old one is known by then
- [x] Exceptions when hiding secrets | Without exceptions a cookie with the value `example.com` hides the address in every answer; with them a page can write its secret where nothing is hidden, and it did in a test | A page can never make C1 hide less: whether a value is hidden depends on that value alone, never on what else is in a recording. So there is no list of texts that may be shown, not even for addresses. Values that say nothing by their form (words, `example.com`, numbers, fewer than 8 characters) are hidden only where they are read; in a host name only the secret part is hidden. The one exception is what the browser calls itself
- [x] Readable WASM is JavaScript that runs | A form like C reads well but nobody can check it | The text itself is run and compared with the engine, by us and for every module on request. Its price: `| 0` and `>>> 0` where the bits matter, bits of a NaN are not kept, and tail calls are ordinary calls
- [x] Constant or not known | A reading that was lost on the way looked like a text of the script itself | Only what is written in the code and what was made while the trace watched is a constant. Everything else says that its source is not known
- [x] Who writes a cookie without a request | The browser names no request for the cookies of a page, a frame or location.href | Matched by address, name and time. If two could fit or none does, the recording says that it is not known and names nobody
