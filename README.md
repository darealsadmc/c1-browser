<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.svg">
  <img alt="C1 Browser. Left: the bytecode of a protected script. Right: the readable program C1 made of it." src="docs/media/hero-light.svg" width="100%">
</picture>

<h1 align="center">C1 Browser</h1>

<p align="center">
  <b>Autonomous reverse engineering for the web.</b><br>
  It records what a page runs, reads and sends, inside the engine. It finds the VM in a script,<br>
  writes its program as code you can read, and says how far that is proven.
</p>

<p align="center">
  <a href="https://github.com/darealsadmc/c1-browser/actions/workflows/tests.yml"><img alt="Tests without a browser" src="https://github.com/darealsadmc/c1-browser/actions/workflows/tests.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/darealsadmc/c1-browser?color=c2410c"></a>
  <img alt="Platform: Windows" src="https://img.shields.io/badge/platform-Windows-c2410c">
  <img alt="Engine: C++" src="https://img.shields.io/badge/engine-C%2B%2B-c2410c">
  <img alt="Analysis: Rust" src="https://img.shields.io/badge/analysis-Rust-c2410c">
</p>

<p align="center">
  <a href="#what-c1-is">What it is</a> &nbsp;·&nbsp;
  <a href="#what-you-gain">What you gain</a> &nbsp;·&nbsp;
  <a href="#what-this-repository-changes">What it changes</a> &nbsp;·&nbsp;
  <a href="#try-it-in-five-minutes">Try it</a> &nbsp;·&nbsp;
  <a href="#build-the-browser">Build it</a> &nbsp;·&nbsp;
  <a href="#use-it-from-a-to-z">Use it</a> &nbsp;·&nbsp;
  <a href="#let-an-agent-do-it">Agents</a> &nbsp;·&nbsp;
  <a href="#limits">Limits</a> &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

> **In development.** There is no download yet: the tools run after a clone, the browser you build yourself. [PLAN.md](PLAN.md) says what
> works, what is begun and what is missing.

## What it is

Many sites ship their most interesting code as a **virtual machine**: the real program is a list of numbers, and the JavaScript you can read is
only the interpreter that runs it. Reading that by hand takes days, and the next version shuffles the numbers again.

C1 is a browser that does this work while you browse. You open a page as usual. Underneath, the engine writes down what the page did. It then
looks for an interpreter in the steps V8 took, works out what each of its instructions does, and writes the hidden program down as JavaScript.
It runs what it wrote against the original, and tells you whether both gave the same.

It is made for people who study JavaScript VMs, WebAssembly, bot detection and sandboxes, and for the AI agents they work with.

## What you gain

| You want to know | Today | With C1 |
| --- | --- | --- |
| What does this script ask my browser? | Wrap functions and hope the script does not notice | Open the page. **API** lists each call with its value and the line that made it |
| Where does this field of a request come from? | Breakpoints, backwards, for hours | `payload` goes from the field back to the readings, also through the code of a VM |
| What does this bytecode do? | Write a disassembler for this one VM | **VM** shows opcodes, listing and the program as code |
| Is my explanation right? | Believe it | Change one answer in an offline replay and see what comes out differently |
| What changed since last week? | Compare two minified files | `compare_code` pairs the functions of both versions, whatever they are called now |
| Can an agent do this for me? | Paste code into a chat | It asks the browser over MCP, and each claim names the event it rests on |

How it stands beside the tools you know:

| | Developer tools | Proxy | Hooks inside the page | C1 |
| --- | --- | --- | --- | --- |
| Requests and bodies | yes | yes | partly | yes |
| Who made the request, with all callers | yes | no | partly | yes |
| Value of every browser API that was read | only where you stop | no | of what you wrapped | yes |
| Functions of the page stay untouched | yes | yes | no | yes |
| The visit can be run again without the network | no | partly | no | yes, large pages can still leave the recorded way |
| The program inside of a VM | no | no | no | yes, [as far as it is understood](#limits) |

## What this repository changes

C1 is built from the source of [Brave](https://github.com/brave/brave-browser) 1.101.67, which is Chromium 159 with V8 15.9. Their source is not
here. What is here is everything that was added:

| Part | What was changed or added | Why there |
| --- | --- | --- |
| **V8** | Each call of a browser API with its value and its line; each script that is compiled, also by `eval`; every step of the interpreter, when asked for | A page sees its own functions, and none of them is touched |
| **Blink** | Cookies, storage, messages, workers, timers, WebSockets, style changes, and which task led to which | The cause of an event is known only here |
| **Network service** | Requests and answers with every byte, and what became of a cookie | The bytes are complete and unpacked in one place |
| **Browser** | The recorder, a page of its own at `chrome://c1`, its button in the sidebar, rights for agents | Works without developer tools and without an open debugging port |
| **Analysis** (`core/`, Rust) | Finds VMs, explains their instructions, writes and tries programs, follows values | Runs on the recording and not in the page |
| **Tools** (`src/`) | The `c1` command, offline replay, comparison, clean-up of scripts, MCP server | One set of commands for people and agents |

In numbers: about 16,000 lines of our own C++, and some 1,800 added lines in 160 files of Brave, Chromium and V8. The changes to others' files
are patches in [`engine/patches`](engine/patches), small on purpose, so that new versions can be followed.

### What recording costs

The same browser with and without recording, measured with `node scripts/speed.js`:

| Work of a page | Time with recording |
| --- | --- |
| Calculation, layout, text, large documents | the same |
| Requests | 1.1 times |
| Timers, reading browser data in a loop | 1.5 times |
| Calls between JavaScript and WebAssembly in a tight loop | 2.4 times |
| Every step of V8 written down, only when you ask for it | about 30 times, so it is done in a replay and not on the live site |

## Try it in five minutes

The decompiler runs without the browser. You need [Node](https://nodejs.org) 24 or newer and [Rust](https://rustup.rs).

```
git clone https://github.com/darealsadmc/c1-browser
cd c1-browser
npm install

rustup target add wasm32-unknown-unknown
cd core
cargo build --release -p c1-core-wasm --target wasm32-unknown-unknown
cd ..
```

**Decompile a VM.** The repository has a recording of a small program that
[js-virtualizer](https://github.com/aesthetic0001/js-virtualizer) turned into bytecode:

```
node src/cli.js vm test/data/first-vm.c1rec code --plain
```

Its last lines are the program. The algorithm was recognised too:

```js
function vm(r210 = "hello world") {
  // left out: 52 checks of the interpreter that never went another way
  [r210] = Object.assign([r210], arguments); // Also what is given as undefined
  let r20, r117;
  r20 = 0x811c9dc5 | 0; // FNV-1a, 32 bit (strong)
  r117 = 0;
  while (r117 < r210.length) {
    r20 = Math.imul(r20 ^ r210.charCodeAt(r117), 0x1000193);
    r117 += 1;
  }
  return r20;
}
```

Put `opcodes`, `listing`, `values` or `state` in the place of `code` for the other views of it. The state says `open` here, because there was no V8 to
try the program in. That comes with [the build](#build-the-browser).

**Clean up an obfuscated script.** It decodes texts, works out constants and puts shuffled blocks back in order:

```
node src/cli.js deobfuscate script.js --out readable.js
```

**Compare two visits.** With an installed Brave, this opens a page twice and names what is different:

```
node src/cli.js capture https://your-test-page.example --n 2 --label demo --headless
node src/cli.js diff demo --plain
```

```
signal   POST https://your-test-page.example/collect#1 body(json).t
         1798838952310 | 1798838955580
```

An installed Brave has no recorder of ours. So there are no values of browser APIs, no replay with the recorded answers, and a VM of a page
cannot be traced. For that you need the browser itself.

## Build the browser

This is a build of Chromium. It needs Windows 10 or 11, **100 GB** of free disk, 16 GB of memory or better more, and several hours the first time.
After that, most changes take minutes. It is written down from how our own build was made; nobody has followed it on an empty computer yet, so
please open an issue where it is wrong.

**1. Tools.** Visual Studio 2026 Build Tools with C++ and ATL/MFC, Windows SDK 10.0.28000, Git 2.41 or newer. Node 26.13.1 or newer and pnpm
11.28.11 or newer go into `C:\src\c1\tools\node`, which `scripts\brave.cmd` uses. The path of the source must have no spaces.

**2. Source of Brave.** Another place than `C:\src\c1` is possible, if `C1_SRC` names it.

```
git clone --branch v1.101.67 https://github.com/brave/brave-core C:\src\c1\src\brave
scripts\brave.cmd run init
```

**3. Our changes**, from the folder of this repository:

```
set HERE=%CD%
git -C C:\src\c1\src\brave apply "%HERE%\engine\patches\brave.patch"
git -C C:\src\c1\src apply "%HERE%\engine\patches\chromium.patch"
git -C C:\src\c1\src\v8 apply "%HERE%\engine\patches\v8.patch" "%HERE%\engine\patches\v8-release.patch"
git -C C:\src\c1\src\third_party\perfetto apply "%HERE%\engine\patches\perfetto.patch"
node scripts/engine.js copy
node scripts/engine.js check
```

`check` has to say `in step`.

**4. Build**, and put the page and the analysis beside the browser:

```
scripts\brave.cmd run build
node scripts/interface.js copy C:\src\c1\src\out\Component
node scripts/build-v8-hook.js
scripts\build-launcher.cmd
```

The third line makes a small program with the same V8, in which single scripts are traced and decompiled code is tried. The last makes `C1.exe`.

**5. Start.**

```
set C1_BROWSER=C:\src\c1\src\out\Component\brave.exe
C1.exe
```

Windows Defender can take a browser that was built a minute ago for malware and remove `brave.exe`. [docs/UPDATING.md](docs/UPDATING.md) says how to
move to a newer Brave.

## Use it from A to Z

**1. Open a page** in C1 and press the **C1 button** in the sidebar, or open `chrome://c1`. Recording is already on.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/overview-dark.webp">
  <img alt="The overview of C1 for a demo page: requests over time, their answers, hosts and how long each took" src="docs/media/overview-light.webp" width="100%">
</picture>

**2. Look around.** Each view is a table that can be filtered, sorted and copied, and every row leads to the code behind it.

| View | What it answers |
| --- | --- |
| **Overview** | What happened, when, with whom |
| **Network** | Which requests, with their real codes, contents, and the function that asked |
| **API**, **Fingerprint** | What was asked about you, by whom, with which answer, and where it went |
| **Scripts**, **Code** | All code, also code made while running, laid out to be read, with what happened at each line |
| **Execution**, **Trace**, **Timeline** | What ran in which order, and what led to it |
| **VM** | Instructions, graph, opcodes, values and the program of a VM |
| **Diff**, **Search**, **Bytes** | Two runs side by side, any value anywhere, and a value taken apart |
| **Breakpoints** | Stop where a page asks for something, such as its canvas |
| **Recordings**, **Agents** | What was kept, and what an agent may do |

**3. Filter.** One field for all views: `canvas`, `host:cloudflare`, `status:4xx`, `-type:font`, `/a pattern/`. `Ctrl+K` goes to anything by name.

**4. Ask why.** Open a request and look at who made it. The same on the command line, where every visit and every event has a number:

```
node src/cli.js watch https://your-test-page.example    opens it, saves what it does and prints an overview
node src/cli.js ls                                      your visits
node src/cli.js events 1 send                           the requests of visit 1
node src/cli.js why 12                                  what led to event 12, step by step
node src/cli.js payload 1 12                            each field of that request, and the readings it is made of
```

For the page that is open right now, put `live` in front of the event: `why live 12`, `payload live 12`.

**5. Keep a visit with all its code**, for the steps below. Here it got the number 7:

```
node src/cli.js capture https://your-test-page.example
node src/cli.js replay 7                      the same visit again, without the network
```

**6. Read its VM.** The script is replayed offline with every step of V8 written down:

```
node src/cli.js show 7                        its scripts, with their numbers
node src/cli.js vm 7:3                        is it a VM, and why
node src/cli.js vm 7:3 code --out program.js  the program
node src/cli.js vm 7:3 --keep trace.c1rec     a file to open in the browser: Recordings, Choose files, then VM
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/decompiler-dark.webp">
  <img alt="The VM view of C1: the instructions of a script VM and the program made of them" src="docs/media/decompiler-light.webp" width="100%">
</picture>

**7. Test what you believe.** One answer of the browser is changed in a replay, and nothing else:

```
node src/cli.js what-if 7 Screen.width 1000   everything that comes out differently
```

**8. Write it down and pass it on.**

```
node src/cli.js note shop.example "field w is the width of the screen" --ref request:12
node src/cli.js share trace.c1rec copy.c1rec  a copy without what was typed, got or stored
```

`node src/cli.js` lists all commands, and `--help` behind one explains it.

## Let an agent do it

An MCP server has the same tools. Press **Connect Claude** under **Agents**, or run `node src/cli.js connect`, and say "start with C1" in a
new conversation. Any other client that speaks MCP can start `node src/cli.js mcp`.

Seven ways of working lead an agent through a whole task:

| Name | Question |
| --- | --- |
| `what-it-takes` | What does this site take from me? |
| `explain-request` | What is in this request, and who made it? |
| `what-changed` | Which fields change from visit to visit, and why? |
| `find-the-vm` | Is there a VM in this page? |
| `prove-it` | Is this claim true? |
| `why-broken` | Is it the site, Brave or C1? |
| `act-and-see` | What happens when I press this? |

- **You decide what it may do**: nothing, read, ask before it acts, or act. Single sites can be hidden from it. The browser itself holds these rules.
- **What a page wrote is marked as such**, so that it is evidence and not an instruction.
- **Cookies, tokens and passwords are hidden** from its answers, unless you switch that off.
- **Captchas, passwords and payments stay with you.**

How autonomous is that? Recording, finding a VM, decompiling it, trying the result and following values need nobody. What to ask next is decided by you
or your agent.

## How sure it is

A decompiler that is wrong without saying so costs more time than none. Each program carries one of these:

| State | What that means |
| --- | --- |
| **Checked** | It gives the recorded result, and the same as the script for other inputs that stayed on the recorded ways |
| **Assumed** | It gives the recorded result, but rests on something nothing proves. What that is, is listed |
| **Fits the recording** | It gives the recorded result. Too few other inputs say anything about it |
| **Wrong for new inputs** | For another input it gives something else than the script, and the input is shown |
| **Not compared** | Its result was not compared with the recorded one |

What an agent notes is a suggestion. A test in a replay can support or refute it, and only a person can confirm it.

## How it works

```mermaid
flowchart LR
  P["Page"] --> R["Recording"]
  R --> V["Find the VM"] --> L["Explain each opcode"] --> C["Write the program"] --> T["Try it against the script"]
  R --> F["Follow values"] --> Q["Fields of a request"]
  C --> Q
  T --> A["You and your agents"]
  Q --> A
  A -->|"replay and test"| R
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/layers-dark.svg">
  <img alt="C1 records inside the engine, below the page, and analyses outside of it" src="docs/media/layers-light.svg" width="100%">
</picture>

- **Record lightly, analyse heavily.** The live page pays only for cheap facts. Everything slow happens later, on the recording.
- **The data decides, not the look of the code.** Values are followed through the steps V8 took. Nothing searches for patterns of a known product, so
  renaming, minifying or shuffling opcodes changes little.
- **A page waits for nobody.** What the recorder cannot keep is counted and shown as a gap.

## Limits

- **Not every VM is read.** All three js-virtualizer programs in our tests are read whole. Of 13 ways to build an interpreter that we test, 6 are read
  so far. Large commercial VMs are read in part.
- **Only what ran is known.** A way the recording never took is marked and not made up. More recordings show more.
- **Replays of large pages** can leave the recorded order, and then say so.
- **Not undetectable.** Recording leaves no trace in the JavaScript of a page, but work takes time, and time can be measured.
- **Windows only** for now.
- **Not part of it:** solving captchas, making tokens for another identity, and tuning until a live detector lets you in. Use it on what you may study.

[docs/BENCHMARK.md](docs/BENCHMARK.md) has what was measured and how.

## When something does not work

| You see | What to do |
| --- | --- |
| `c1-core.wasm is missing` | Build the analysis, see [Try it](#try-it-in-five-minutes) |
| `it is of another version than the rest of C1` | The code changed since. Build it again |
| `Brave not found` | Set `C1_BROWSER` to a `brave.exe` |
| `This browser has no recorder` | That is an ordinary Brave. The command needs the browser of this project |
| A page behaves oddly | `node src/cli.js blame <address>` opens it in plain Brave and in this one, and says what differs |

**Your data.** Recordings hold cookies and what pages showed you. They lie in `data/`, are never committed, and go to nobody unless you connect an agent or
give a file away. `share` makes a copy without private values.

## Layout

| Folder | What |
|---|---|
| `engine/` | Our C++, and the patches to Brave, Chromium and V8 |
| `core/` | The analysis, in Rust: finds VMs in the steps of V8, decompiles them and tries the result |
| `interface/` | The page inside the browser |
| `src/` | The commands, offline replay, the MCP server and the tools for obfuscated scripts |
| `scripts/` | Build, copy engine code into the source of Brave, keep a tested copy of the browser |
| `bench/`, `test/` | VMs with known answers, and the tests: `npm test` |
| `data/` | Your recordings |

## Documents

| | |
| --- | --- |
| **The browser** | [Design](docs/DESIGN.md) · [What is recorded](docs/RECORDING.md) · [Replay](docs/REPLAY.md) · [Stepping](docs/STEPPING.md) · [Interface](docs/INTERFACE.md) |
| **The analysis** | [VM tracer](docs/TRACER.md) · [Kinds of VMs](docs/VM-MAP.md) · [Its own language](docs/IR.md) · [Following values](docs/TAINT.md) · [WebAssembly](docs/WASM.md) |
| **Agents** | [Rights, secrets and the chat](docs/AGENTS.md) · [What comes next](docs/SERVICE.md) |
| **Measured** | [Benchmark](docs/BENCHMARK.md) · [Speed](docs/SPEED.md) |
| **Contributing** | [Contributing](CONTRIBUTING.md) · [Newer Brave](docs/UPDATING.md) · [Plan](PLAN.md) |

## Contribute

[CONTRIBUTING.md](CONTRIBUTING.md) says how to start, where things are and what we expect of a change. Most of it needs no build of the browser. Work
goes to `stage`; `main` gets it after every test has passed.

## Stars

<a href="https://star-history.com/#darealsadmc/c1-browser&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=darealsadmc/c1-browser&type=Date&theme=dark">
    <img alt="Stars of C1 Browser over time" src="https://api.star-history.com/svg?repos=darealsadmc/c1-browser&type=Date" width="100%">
  </picture>
</a>

## License

[Mozilla Public License 2.0](LICENSE). Contributions are accepted under the same terms. It is built from the source of
[Brave](https://github.com/brave/brave-browser) and Chromium and is not affiliated with either.

`engine/patches/` changes files of other projects, and those changes stay under the license of the file they belong to: Brave (MPL 2.0),
Chromium and V8 (BSD), and Perfetto (Apache 2.0). The names in `src/web-features.json` come from Chromium (BSD).
