# C1 Browser

A Brave-based browser for studying what web pages do to a visitor: JavaScript VMs, WASM and sandboxes. The recording happens in C++
inside the engine, not in scripts added to the page. Windows first.

- [PLAN.md](PLAN.md): every feature, idea and open contradiction. `node tools/progress.js` turns it into `progress.html`.
- [docs/DESIGN.md](docs/DESIGN.md): how the parts fit. [docs/RECORDING.md](docs/RECORDING.md): the recorder and its file format.
  [docs/TRACER.md](docs/TRACER.md): the V8 tracer. [docs/UPDATING.md](docs/UPDATING.md): moving to a newer Brave. [docs/INTERFACE.md](docs/INTERFACE.md): the C1 page and sidebar.

## Use it

Double-click `C1.exe` (made by `scripts\build-launcher.cmd` in a few seconds). It opens C1; the C1 button in the sidebar shows what the open site runs, reads, sends and stores.

To let Claude use C1, press "Connect Claude" in C1 under Agents (or run `node src/cli.js connect`) and say "start with C1" in a new conversation. It can then read what the open browser records. Whether it may also click, type
and open sites is your choice in C1 under Agents.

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

## Contribute

[CONTRIBUTING.md](CONTRIBUTING.md) says how to start, where things are and what we expect of a change.

## Branches

Work goes to `stage`. `main` only gets work that passed every test on our own browser build.

## License

[Mozilla Public License 2.0](LICENSE), the license Brave uses. Contributions are accepted under the same terms.

`engine/patches/` changes files of other projects, and those changes stay under the license of the file they belong to: Brave (MPL 2.0),
Chromium and V8 (BSD), and Perfetto (Apache 2.0). The names in `src/web-features.json` come from Chromium (BSD).
