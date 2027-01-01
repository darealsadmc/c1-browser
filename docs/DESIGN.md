# C1 Browser design

An autonomous reverse engineering browser for the JavaScript, WebAssembly and custom VMs that pages ship, built from the source of Brave. Windows first; macOS and Linux later.

The features, milestones and their status are in [PLAN.md](../PLAN.md). This file covers how they get built.

## Main idea: observe lightly live, analyse heavily offline

Deep tracing is slow, and a page can measure slowness. So the live run records only inputs and artifacts, using cheap
native probes. Bytecode tracing, taint and provenance run on an **offline replay** of that recording, where the clock is
ours and no server is watching. This is what makes "invisible" and "trace everything" compatible.

    live tab -> native probes (V8, Blink, network service) -> recorder -> store (SQLite + SHA-256 blobs)
                                                                            |-> diff, search, notebook
                                                                            '-> replay tab -> trace, taint, provenance

## The standard: a decompiler for VMs

C1 aims to do for a page's VM what Ghidra or JADX does for a binary: an automatic first version that is useful, not perfect.

- It always produces output. What it cannot explain is shown raw and marked, never hidden or guessed silently.
- Every opcode shows its verdict (`untested`, `passed N cases`, `refuted`), so the reader knows which lines to trust.
- The researcher can rename, retype and correct anything, and corrections carry over to the VM's next version.
- Progress is a number: the share of opcodes, and of executed steps, that are explained and passed.

## Hard rules for engine features

1. **No JS wrappers.** Nothing is injected into a page: no patched prototypes, preload scripts or isolated-world helpers.
   Hooks are C++ in V8, Blink, the network service and the GPU path.
2. **Zero mutation.** A hook reads and never changes a value, property, exception, stack trace, task order or garbage
   collection timing that the page can observe. The persona layer is the only code allowed to change what a page sees.
3. **Out-of-band telemetry.** Probes write to a shared-memory ring that no page API can reach. The browser process drains it.
   No recording work runs as a page task, and no event, console message or debugger state is created.
4. **A full ring never blocks the page.** Records are dropped and logged as a gap. Exact-replay recording must not lose
   data, so it gets a larger ring and marks the recording incomplete if it overflows.
5. **Coherent persona.** One profile object per tab identity feeds every surface: headers, client hints, navigator, screen,
   fonts, canvas, WebGL, audio, timezone, TLS and HTTP/2, in pages, iframes and workers alike. No surface has its own setting.
   A profile that contradicts itself does not load.
6. **Capture does not depend on CDP.** The current CDP capture is a stand-in until native probes replace it.

Each hook ships with a test page that compares the fork with the unmodified baseline build: same values, descriptors, stacks
and event order, and timing within normal run-to-run variation.

Node stays outside the browser, for reading the store, diffing, the REPL and the optional MCP adapter.

## Live view: two layers

The live page records only cheap facts: processes, scripts, workers, API calls, cookies, requests and what started each. A replay
follows behind and fills in VM steps, values and forced paths. The screen marks which layer each fact came from.

- **Cause chain** (decided 2026-12-28): our own C++ recording, not Brave's PageGraph. Each record names the task and the script
  position it came from; timers, promises and messages link one task to the next. A link that was not recorded is shown as a gap.
- **Today's source** (`c1 live`): in our own build, the C++ recorder reports every API read with its value and every script cookie,
  with the calling line (RECORDING.md). It also reports who started each request, with
  all callers and the exact start and end of each function, joined by request id, what runs, and why (RECORDING.md, Causes). Request
  contents and processes come from the DevTools protocol, which a page may be able to notice. `c1 capture --quiet` and `c1 browse` do
  without it and take the contents from the recorder as well.
  - With the installed Brave instead of our build, what runs and why comes from Chromium's trace log (`src/activity.js`). It is read by
    restarting it; what ran in between is lost, and the screen shows the share of time missed. Reads fall back to first use only,
    without values, and script cookies are unnamed.
- **Forced paths** can reach states the page never could, so they are kept apart from recorded evidence.

## Which layer owns what

| Layer | Owns |
|---|---|
| V8, C++ | opcode trace, taint, replay clock and randomness, every compiled script |
| Network service and browser process, C++ | response bodies, cookie storage, the recorder |
| Blink, C++ | document.cookie and CookieStore with stacks, task and worker-message order |
| Browser UI, JavaScript | tracer panel, timeline, diff, notebook |

The UI is a WebUI page in its own process. It does not use DevTools, because an attached debugger changes engine state.

Details that decide whether this works:

- **Two levels of opcodes.** Ignition's dispatch shows V8's bytecode, not the page VM's. A mapping layer, anchored on the tagged
  dispatcher, turns many V8 steps into one guest step. The manual tag comes first; automatic finding only suggests.
- **Clock.** A frozen clock during a live visit is itself detectable: elapsed time would be zero. Live runs keep real time and
  record each reading. Replay returns those readings in order, in every realm. A worker counting in shared memory is also
  a clock, so its message and memory order has to be recorded too.
- **Taint storage.** Labels sit beside V8's values: shadow registers for each interpreter frame and side tables for strings and
  buffers. Changing V8's value representation would alter object layout and break the JIT and pointer compression.
- **Fresh code.** A JavaScript VM's bytecode is data in an array, string or typed array. The dump trigger is a write watch on
  the tagged bytecode buffer plus the first fetch from a written position, so it depends on the dispatcher tag.
- **Realms.** Same-process iframes share an isolate, workers have their own, and cross-site iframes run in another process.
  Records carry process, isolate, realm and sequence, and message edges join them into one order.
- **Oracle verdicts** are `untested`, `passed N cases` or `refuted`, with the inputs kept. Passing is strong evidence, not proof:
  a handler can depend on state no test reached. Each case starts from a restored snapshot, so it needs exact replay first.

## Scope

C1 explains what page code does and tests that explanation against recordings. Perturbation, lifting and payload checks
run offline, on recorded sessions.

Not built: generating fresh payloads or tokens for a chosen identity or behaviour, tuning a profile or interaction data
until a live detector accepts it, and unattended loops that keep a solver working against a live target. Testing how a
detector scores changed input is for detectors the researcher runs or has permission to test.

## Limits to accept

- "Undetectable" is a goal to test against, not a guarantee. Native hooks remove the JavaScript-visible evidence
  (`toString`, prototypes, stack traces). Timing overhead can only be kept small.
- rr is Linux-only and does not carry over to a Windows browser. Instead, record the nondeterministic inputs at the
  engine boundary (clock, random, network, events, task and worker-message order) and run again. Stepping backward means
  rerunning to an earlier point from a checkpoint.
- Taint needs the traced scripts kept in V8's interpreter (Ignition), because optimised code bypasses the hooks.
  Taint through native calls (WebCrypto, TextEncoder, canvas) needs a rule for each API.

## The browser is the product

`src/verbs.js` is the harness. The browser's panels, the REPL and MCP are all ways into it and add no behaviour of their
own. MCP is optional. A model may send what it reads to its provider, so every answer, error and progress message of every verb passes one
gate (`src/secrets.js`) before it leaves the harness, on the command line as well. docs/AGENTS.md says what it hides and what it cannot find.
The person can turn it off in C1 under Agents, or with `C1_SECRETS=1` on a command line.

## An agent and the browser that is open

`live` stands for the C1 that is running, wherever a command takes a recording. `src/running.js` reads the parts in `C1 session` of its
profile while the browser writes them. This needs no connection to the browser, and a page notices nothing. Control is a separate way in, see
below.

- **Is it running?** Chromium holds `lockfile` in the profile as long as it runs, and Windows removes it with the process. Parts alone say
  nothing: a crash leaves them behind. Parts older than the lock file belong to an earlier browser.
- **Event numbers** are the same for everybody who reads a recording, also while it grows. `src/batches.js` cuts it by its own clock for that,
  so the last quarter of a second is told a moment later.
- **What it costs.** The first question reads the whole recording, about 80 MB a second; after that only what is new. `opened` recordings stay
  in memory as long as the MCP server runs.
- **Limits.** Private windows are not recorded. The recording does not say when a tab is closed. Values and bodies that had to make room in
  memory are counted under `gaps`.

What somebody does in an open browser is private in a way a test page is not. Apart from the secrets above, an agent sees addresses, form
fields and answers of every open site. "Off" under Agents ends that.

### In the chat

`src/mcp.js` speaks the MCP version of July 2026 and the older ones. Beside the tools it has:

- `start` and `recipe` (`src/start-verbs.js`, `src/recipes.js`): what is possible now, and the steps for whole tasks. The recipes are also MCP
  prompts, which Claude Code shows as commands.
- `show_site`, `show_request`, `show_compare` and `show_aim`: panels in the chat (MCP Apps). `src/panel.js` joins `src/panel/` into one page
  that loads nothing. The model gets a short version of the data. `show_aim` frames in a picture what an agent is about to press. Names a site chose are shown as text, and what the panel says to the model holds only event numbers.

The server works in a thread of its own, and `src/mcp-front.js` holds the connection, so that somebody answers while a long trace is read:
after 20 seconds an agent hears how far it is, and it can end the reading. See docs/TAINT.md.

### Acting in it

Whatever acts goes over a named pipe (`engine/brave/browser/c1/agent_pipe_win.cc`) that only programs of the same user can open and that
exists on every level but `off`. It speaks the DevTools protocol, so no debugging port is open. `C1 agents.json` in the
profile says what is allowed and where the pipe is.

| Level | Reading what is recorded | Acting |
|---|---|---|
| `off` | no | no |
| `read`, at first | yes | no; the pipe only takes the state and the steps of the agent |
| `ask` | yes | on sites a person has open or that are on the list |
| `act` | yes | everywhere |

The browser checks all of this itself, with a list of commands and parameters ([AGENTS.md](AGENTS.md)). Sites on the hidden list are left
out of every answer. What an agent did and asked for stands in the recording as events of the kind `agent`.

`node scripts/extension.js` makes `C1 Browser.mcpb`, one file that adds C1 to the Claude desktop app.

- **What the browser refuses** (`agents.cc`), whatever the level: its own pages such as settings, passwords, wallet and C1, other extensions,
  and files. An agent can therefore not raise its own rights.
- **What our server refuses** (`src/channel.js`): sites outside the list on `ask`. The browser does not check that itself yet, so another
  program of the same user that opens the pipe is not held by the list.
- **Looking** uses the accessibility outline (`src/control.js`): no script runs in the page and text that nobody sees is left out.
- **`navigator.webdriver` is always false**, also in a tab that an agent acts in and in a browser without a window. It is Chromium's own
  answer, given by how the browser is started, and no hook in the page. Clicks and typing are not made to look like a person's.
- **C1's own tools** (`src/tool-verbs.js`): one word on the pipe, `C1.order`, takes the orders the C1 page gives, except changing rights.

## Pages must not talk to agents

A page can write text meant for the model that studies it. Three measures, in the order an answer is made:

1. **What a person sees** (`src/pagetext.js`, command `page`). Blink reports sizes, styles, line boxes and paint order; no script runs in the page.
   Each line of text is checked: drawn at all, opacity, visibility, size, cut off or outside the page, covered, and contrast with what is
   painted behind it. What cannot be checked, such as text on a picture of the same colour as the page, counts as hidden.
2. **What a person does not see** is never dropped. `hidden_text` (with the reason), `comments` and `attributes` are separate fields. Comments
   in code are listed beside it and blanked inside it, so positions stay right; `raw` gives the exact text.
3. **Whose words they are** (`src/untrusted.js`). In MCP and command-line answers, every string a page could have chosen sits in an object whose
   `source` starts with `untrusted`. Our own words are on a list; whatever is not on it is marked, so a forgotten field fails safe.
   Characters that draw nothing are written as `\uXXXX`. An answer that is too long is cut inside its marks.

`test/hostile.js` is a page that plants one phrase everywhere a site can put text. The test runs every command that reads recordings on it, and the phrase may not
appear outside the marks.

Limits: marks help a model tell evidence from instructions, but cannot force it to; visible text can hold instructions too. An agent that reads
hostile pages should not also hold rights that such a page would like to use. Not detected: a font that draws other letters than the text
holds, and text that is readable for a moment only. The reading reflects the end of a session, and on a page with 10,000 elements it makes the
page stand still for about 0.2 seconds, so it is done last; only in `c1 live` it is also done once, 1.5 seconds after loading. `cat`, `ls`, `show`, `search`
and `diff` on the command line print for people and are not marked; agents should use MCP.

## Stack

| Layer | Choice | Why |
|---|---|---|
| Base | brave-core v1.101.67 on Chromium 159.0.8154.113, branch `c1` | same version as the installed Brave, so results can be compared |
| Probes | C++ in V8, Blink and the network service | the only layer the page cannot inspect |
| Transport | one shared-memory ring per renderer, drained by the browser process | keeps probe overhead small; dropped records become gaps |
| Store | SQLite for metadata, SHA-256 files for bodies | already working, and the fork writes to the same format |
| Verbs, REPL, MCP server | Node, no dependencies | one implementation for people and models |
| JS deobfuscation | Rust with a parser of its own, `core/src/source`, in Node and in the page as WASM | fast on large bundles; no crates from outside |
| UI | a WebUI page inside the browser (TypeScript and React, as Brave uses) | no separate desktop app, and portable to macOS and Linux |

Source and build output live in `C:\src\c1`. Use `scripts\brave.cmd` for every brave-core command.

## Changing Brave

Fork rule, following Brave's own guidance: new code in brave-core first, then `chromium_src` overrides, then small patches.

## Windows build requirements

| Needed | This PC (2026-12-27) |
|---|---|
| Visual Studio 2026 with C++ and ATL/MFC | had Build Tools 2022; 2026 being installed |
| Windows SDK 10.0.28000 | had 10.0.26100; 28000 being installed |
| 100 GB+ free, NTFS | 433 GB free |
| 8 GB RAM minimum, over 16 GB highly recommended | 16 GB: expect slow links and limited parallelism |
| Path with no spaces | this folder has spaces, so check out to `C:\src\c1` |
| Node 26.13.1+, pnpm 11.28.11+, Git 2.41+ | private Node 26.15.1 and pnpm 11.29.1 in `C:\src\c1\tools`; Git 2.51 |

## Reference: Reverse Engineering Browser (REB)

github.com/sunghoojung/reverse-engineering-browser, read at commit 3928d99. A macOS-only fork of Brave 1.99.57 (Chromium 157).

- **Decision (2026-12-28):** C1 writes its own engine code. REB is a reference for ideas and pitfalls; none of its code is copied.
- **How it hooks:** about 160 patches to Brave, Blink and V8, plus its own C++ component. Observation is native; its earlier CDP
  collection and injected hooks were removed. JavaScript enters a page only through its opt-in console and start scripts.
- **What it already has:** native network, script, cookie and worker recording; JavaScript and WASM dispatch traces at chosen
  sites; a V8-level recording with an offline replay program; a parity check against official Brave.
- **Origin Trace,** its Mac app, reads what the browser recorded. Version 0.6.2 finds a page's VM by how values change, names position,
  program, stack, registers and output with a degree of certainty, and shows what the VM held at every step, forward and backward.
  In its own demonstration 6 of 22 instructions of a made-up VM were worked out. It has no decompiler that gives running code, and it
  removed its trace of request fields together with the debugging interface.
- **What it lacks for us:** a Windows build, taint tracking and a full opcode oracle. Cookie records carry the frame, not a call stack.
- **Its measured leaks:** slower layout and WASM than official Brave, a shallower stack limit, and missing Shields lists.
- **Licence:** there is no licence file at the root, but its engine files carry an MPL-2.0 header (all 192 C++ and Mojo files in
  the overlay). Those may be reused if the header stays and changes to those files are published with any release. The Rust
  backend and the UI mostly carry no licence, so do not copy them without permission.

Another model, for the interface only:

- **Proxyman** is a proxy with a window that is quick to read. From its public pictures we take the arrangement, not the look: request and
  answer side by side, bodies with line numbers, folding and paths, pinned sources, filters in rows, columns taken from a field, marks and
  comments. It sees only traffic. C1 adds who sent it, from which readings, and through which code.
