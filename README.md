<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.svg">
  <img alt="C1 Browser. Left: the bytecode of a protected script. Right: the readable program C1 made of it." src="docs/media/hero-light.svg" width="100%">
</picture>

<h1 align="center">C1 Browser</h1>

<p align="center">
  A browser for reverse engineers. It records what a page runs, reads and sends, <b>inside the engine</b>,<br>
  and turns JavaScript VMs back into code you can read.
</p>

<p align="center">
  <a href="#what-it-shows">What it shows</a> &nbsp;·&nbsp;
  <a href="#how-it-works">How it works</a> &nbsp;·&nbsp;
  <a href="#use-it">Use it</a> &nbsp;·&nbsp;
  <a href="#for-agents">For agents</a> &nbsp;·&nbsp;
  <a href="docs/DESIGN.md">Design</a> &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

C1 is a fork of [Brave](https://github.com/brave/brave-browser) for people who study JavaScript VMs, WebAssembly and sandboxes. Open a page
as usual. C1 writes down its requests, scripts, messages and what it reads of your browser, and leads you from there to the function that did it.

## What it shows

### Bytecode back into code

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/decompiler-dark.webp">
  <img alt="The VM view of C1: the instructions of a script VM and the program made of them" src="docs/media/decompiler-light.webp" width="100%">
</picture>

C1 finds the loop of a VM in the steps V8 took, works out what each opcode does from the data and writes the program as JavaScript. The one
above, a hash function, was protected with [js-virtualizer](https://github.com/aesthetic0001/js-virtualizer), which is not ours. Large commercial
VMs are only read in part so far. Each result says how far it goes: that it fits the recording, that it also held for new inputs, what was
taken for granted, or what is still open.

### What a page did, and who did it

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/overview-dark.webp">
  <img alt="The overview of C1 for a demo page: requests over time, their answers, hosts and how long each took" src="docs/media/overview-light.webp" width="100%">
</picture>

## How it works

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
| `engine/` | Our C++ and the patches to Brave 1.101.67, Chromium 159 and V8. The Brave source itself is not here |
| `interface/` | The C1 page inside the browser |
| `src/` | The commands, the live screen and the analysis |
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

<!-- The star chart. It only works for a public repository: on the day C1 is published, take away this line and the last one.

## Stars

<a href="https://star-history.com/#darealsadmc/c1-browser&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=darealsadmc/c1-browser&type=Date&theme=dark">
    <img alt="Stars of C1 Browser over time" src="https://api.star-history.com/svg?repos=darealsadmc/c1-browser&type=Date" width="100%">
  </picture>
</a>

-->

## License

[Mozilla Public License 2.0](LICENSE), the license Brave uses. Contributions are accepted under the same terms.

`engine/patches/` changes files of other projects, and those changes stay under the license of the file they belong to: Brave (MPL 2.0),
Chromium and V8 (BSD), and Perfetto (Apache 2.0). The names in `src/web-features.json` come from Chromium (BSD).
