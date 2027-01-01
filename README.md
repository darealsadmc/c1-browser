<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.svg">
  <img alt="C1 Browser. Left: the bytecode of a protected script. Right: the readable program C1 made of it." src="docs/media/hero-light.svg" width="100%">
</picture>

<h1 align="center">C1 Browser</h1>

<p align="center">
  <b>Autonomous reverse engineering for the web.</b><br>
  C1 records what a page runs, reads and sends, inside the engine. It finds the VM in a script,<br>
  writes its program as code you can read, and says how far that is proven.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/darealsadmc/c1-browser?color=c2410c"></a>
  <img alt="Platform: Windows" src="https://img.shields.io/badge/platform-Windows-c2410c">
  <img alt="Engine: C++" src="https://img.shields.io/badge/engine-C%2B%2B-c2410c">
  <img alt="Analysis: Rust" src="https://img.shields.io/badge/analysis-Rust-c2410c">
</p>

<p align="center">
  <a href="#what-c1-does">What C1 does</a> &nbsp;·&nbsp;
  <a href="#what-it-shows">What it shows</a> &nbsp;·&nbsp;
  <a href="#how-sure-it-is">How sure it is</a> &nbsp;·&nbsp;
  <a href="#how-it-works">How it works</a> &nbsp;·&nbsp;
  <a href="#use-it">Use it</a> &nbsp;·&nbsp;
  <a href="#for-agents">For agents</a> &nbsp;·&nbsp;
  <a href="docs/DESIGN.md">Design</a> &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

C1 is a browser for people who study JavaScript VMs, WebAssembly and sandboxes, and for their AI agents. Open a page as usual: C1 records it,
and everything it finds leads back to the step, the function and the request it came from.

> **In development.** There is no download yet, you build it yourself. [PLAN.md](PLAN.md) says what works and what does not.

## What C1 does

- **Records below the page.** Requests, scripts, messages, storage and what is read of your browser, by C++ in V8, Blink and the network service.
- **Finds the VM** in the steps V8 took: its loop, its program, and where each instruction begins.
- **Decompiles it.** Works out what each opcode does from the data and writes the program as JavaScript.
- **Tries its own result** against the script, for the recorded input and for others.
- **Follows values** from the field of a request back to the function that read them, also through the code of a VM.
- **Goes back in time.** Replays a visit without the network, stops at a call, and changes one answer to see what depends on it.
- **Works with agents.** All of this can be asked for over MCP. You decide what an agent may see and press.

## What it shows

### Bytecode back into code

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/decompiler-dark.webp">
  <img alt="The VM view of C1: the instructions of a script VM and the program made of them" src="docs/media/decompiler-light.webp" width="100%">
</picture>

On the left the instructions of a VM, on the right the program C1 made of them: a hash function. The script was protected with
[js-virtualizer](https://github.com/aesthetic0001/js-virtualizer), which is not ours. Large commercial VMs are only read in part so far.

### What a page did, and who did it

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/overview-dark.webp">
  <img alt="The overview of C1 for a demo page: requests over time, their answers, hosts and how long each took" src="docs/media/overview-light.webp" width="100%">
</picture>

## How sure it is

A decompiler that is wrong without saying so costs more time than none. Each program C1 writes carries one of these:

| C1 says | What that means |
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

The recorder is C++ in V8, Blink and the network service. No function of the page is wrapped and no script is added to it. The analysis runs
outside of the page, on the recording, while the page runs or a year later.

| | |
| --- | --- |
| **Decompile** | VMs in JavaScript: opcodes, listing, program, and the value of every register at every step |
| **Clean up** | Obfuscated scripts: strings decoded, constants folded, names given, structure restored |
| **Follow** | A value from the function that read it to the field of the request it left in |
| **Replay** | A recorded visit without the network, with the recorded answers of the browser. Large pages can still leave the recorded way |
| **Compare** | Two visits or two versions of a script: what came, went and changed |
| **WebAssembly** | Calls in both directions, memory, and the module itself |

What it cannot do yet stands beside each feature in [PLAN.md](PLAN.md), and what was measured in [docs/BENCHMARK.md](docs/BENCHMARK.md).

## Use it

Double-click `C1.exe` (made by `scripts\build-launcher.cmd` in a few seconds). It opens C1; the C1 button in the sidebar shows what the open site runs, reads, sends and stores.

## For agents

Everything C1 shows can also be asked for by an AI agent, over MCP. What a page wrote is always marked as such, so that it is
evidence and not an instruction.

To let Claude use C1, press "Connect Claude" in C1 under Agents (or run `node src/cli.js connect`) and say "start with C1" in a new conversation. It can then read what the open browser records. Whether it may also click, type
and open sites is your choice in C1 under Agents.

### On the command line

For saved captures, run `node src/cli.js` for all commands. Needs Node 24 or newer. Without our own browser build the tools use
the installed Brave, which cannot show values or name the script that wrote a cookie.

## Layout

| Folder | What |
|---|---|
| `engine/` | Our C++ and the patches to what C1 is built from: Brave 1.101.67, Chromium 159 and V8. Their source is not here |
| `core/` | The analysis, in Rust: finds VMs in the steps of V8, decompiles them and tries the result |
| `interface/` | The C1 page inside the browser |
| `src/` | The commands, the live screen, the MCP server and the tools for obfuscated scripts |
| `scripts/` | Build, copy engine code into the Brave source, keep a tested copy of the browser |
| `test/` | `npm test` |
| `data/` | Your recordings. Never committed: they hold cookies and page contents |

## Documents

[Design](docs/DESIGN.md) · [Recorder](docs/RECORDING.md) · [VM tracer](docs/TRACER.md) · [Replay](docs/REPLAY.md) ·
[WebAssembly](docs/WASM.md) · [Following values](docs/TAINT.md) · [Interface](docs/INTERFACE.md) · [Agents](docs/AGENTS.md) ·
[Benchmark](docs/BENCHMARK.md) · [Newer Brave](docs/UPDATING.md) · [Plan](PLAN.md)

## Contribute

[CONTRIBUTING.md](CONTRIBUTING.md) says how to start, where things are and what we expect of a change.

## Branches

Work goes to `stage`. `main` only gets work that passed every test on our own browser build.

## Stars

<a href="https://star-history.com/#darealsadmc/c1-browser&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=darealsadmc/c1-browser&type=Date&theme=dark">
    <img alt="Stars of C1 Browser over time" src="https://api.star-history.com/svg?repos=darealsadmc/c1-browser&type=Date" width="100%">
  </picture>
</a>

## License

[Mozilla Public License 2.0](LICENSE). Contributions are accepted under the same terms. C1 is built from the source of
[Brave](https://github.com/brave/brave-browser) and Chromium and is not affiliated with either.

`engine/patches/` changes files of other projects, and those changes stay under the license of the file they belong to: Brave (MPL 2.0),
Chromium and V8 (BSD), and Perfetto (Apache 2.0). The names in `src/web-features.json` come from Chromium (BSD).
