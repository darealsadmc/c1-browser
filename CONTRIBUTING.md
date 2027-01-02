# Contributing

## Start without building a browser

You need Node 24 or newer.

```
npm install
npm test
npm run lint
```

The files in `test/needs-browser.txt` start our browser and fail without it, the others do not need it. Most of `src/` can be worked on this way.

## Find your way

| To change | Look in |
|---|---|
| What the engine records | `engine/` (C++), then [docs/RECORDING.md](docs/RECORDING.md) for the file format |
| Edits to Brave, Chromium, V8 and Perfetto files | `engine/patches/`, written by `node scripts/engine.js save` |
| `C1.exe`, which starts the browser | `launcher/`, made by `scripts\build-launcher.cmd` |
| How a recording becomes events | `src/recording.js` reads records, `src/engine.js` gives them meaning |
| Requests and bodies | `src/wire.js` (from the engine), `src/network.js` (from the debugging interface) |
| The C1 page and sidebar | `interface/`, then [docs/INTERFACE.md](docs/INTERFACE.md). `src/session.js` gives it its events |
| What a person or agent can ask | `src/verbs.js`, used by `src/cli.js` and `src/mcp.js` |
| A command of `c1` | its words in `src/cli-options.js` and `src/cli-help.js`; what it does in `src/cli-ask.js` when it only asks a tool, otherwise in `src/cli-do.js` |
| Questions about a whole recording | `src/recording-verbs.js`; `src/opened.js` opens the recording |
| Questions to the browser that is open | `src/running.js` follows its recording, `src/opened-answers.js` answers the verbs of saved sessions from it |
| "Is it the site or is it us?" | `src/visit.js` looks at a page once, `src/blame.js` compares |
| Recordings for tests, without a browser | `test/shop.js` and `test/write-recording.js`; `test/open-browser.js` plays an open browser |
| Code on lines, with places and marks | `src/tokens.js`, `src/code-layout.js`, `src/places.js`, `src/code-marks.js`; `interface/code-view.js` shows it |
| Exact rows for a tool or a comparison | `src/slice.js`; `src/execution.js` for trees, graphs and stacks; `src/execution-verbs.js` and `src/listing-verbs.js` for agents |
| What is planned, and why a decision was made | [PLAN.md](PLAN.md), then `node tools/progress.js` |

## What runs where

GitHub checks each push to `stage` and `main` and each pull request on its own Windows and Linux machines:

| Workflow | What it does |
|---|---|
| `lint` | ESLint, Prettier for everything but CSS and HTML, and the form of the commits (`tools/hooks/pushed`) |
| `tests` | `cargo test` in `core/`, `service/` and `speech/`, their release builds, and with these every test file that needs no browser, in parts |
| `codeql` | Looks for security faults in JavaScript, Rust, C++ and the workflows, also once a week |

What GitHub does not have is our browser and the V8 test program. So these run only on a computer with a build, before `main` gets the work:

- The files in `test/needs-browser.txt`. Every other `*.test.js` runs on GitHub, so a new file that starts a browser fails there until it is
  on the list. Put it there only if it really starts one.
- Tests that need the V8 test program (`C1_HOOK`) or the sources of V8. They skip themselves.

The summary of each `tests` run says how many were skipped and why, and names the files that were not run. Green there is not yet a pass on our
own build. `C1_CORE=<target folder> node test/parts.js run 1 1 report`, then `node test/parts.js tell 1 report`, does the same here.

## Change the engine

Building Brave needs a lot of disk space and takes hours the first time. After that most changes take minutes.

1. Edit our files in `engine/`, and Brave's or Chromium's files in the source tree. List a newly edited file in `scripts/engine.js`.
2. `node scripts/engine.js copy`, then `scripts\brave.cmd run build`.
3. Set `C1_BROWSER` to the new `brave.exe` and run `npm test`.
4. `node scripts/engine.js save`, then `check`.

C++ that does not need a browser has its own tests: `scripts\test-engine.cmd`.

## Several people at once

- Take one open item of PLAN.md, set it to `~`, finish it with its test, set it to `x`. Then the next.
- Everybody has a worktree and a branch of their own. Only one person at a time changes the engine, because there is one source tree.
- New ideas, limits and contradictions go into PLAN.md in the same commit as the work that showed them.

## Rules that keep the results honest

- Recording happens in the engine. Nothing is added to the page that a page could notice.
- The recorder never waits. What it cannot keep is counted and reported as a gap.
- Say what is not known. Never show a guess or a cut value as if it were whole.
- Everything a page wrote is untrusted. It goes through `src/untrusted.js` before an agent sees it.
- Numbers in the file format are permanent. Add new ones, never reuse old ones.
- Never commit recordings. They hold cookies and private data.

## Code

- An editor finds the headers of the C++ files after `node scripts/editor.js <source tree of Brave>`. Without it VS Code
  shows errors in nearly each of them that no compiler has.
- `npm run format` lays the code out and `npm run lint` checks it. `npm install` sets a check before each commit that
  refuses a changed file with an error of either. No error is left in any file, and none is put on a list of exceptions.
- One statement per line, lines up to 120 characters, and functions that do one thing.
- Name things after what they are, without the name of the project: `compare`, not `c1-compare`. Use a comment for the
  reason, not for what the line does.
- A bug fix comes with a test that failed before it.
- After a change in how handlers are lifted or programs written, `npm run benchmark:mixed` has to end with 0 WRONG. It
  compares random instructions with the real script, and prints a number that repeats each failure.
- After such a change run `npm run benchmark -- --json new.json` as well, and on `stage` the same with `old.json`. What
  `--against` names as worse is repaired first, and gets a test.

By contributing you agree that your work is under the [Mozilla Public License 2.0](LICENSE).

## Commits

- One change per commit. Do not mix a clean-up with a change in behaviour.
- One line in the form `fix(vm): read numbers kept as several bytes`, at most 72 characters. The words are `feat`, `fix`, `perf`, `refactor`,
  `test`, `docs` and `chore`; in brackets stands the part, such as `vm`, `engine`, `agents` or `ui`.
- A body only where the reason can not be seen from the change: at most five lines, and `Closes #123`.
- An issue begins with `[Bug]` or `[Feature]`.
- Work goes to `stage`. `main` gets it after every test has passed on our own browser build.

## Before a feature begins

1. **What somebody does with it**, step by step, with mouse and keys, on a page that keeps working and on a recording of 300,000 events.
2. **How it can be wrong.** For each way: what C1 then says, and the test that shows it. A guess is never shown as a fact.
3. **Which shared part does the work.** A second list, menu, cache or parser is not written; the shared one is extended.
4. **Which rules hold** ([what every view must do](docs/INTERFACE.md#what-every-view-must-do), [speed](docs/SPEED.md)). A rule that is missing
   is written first, with its test.
5. **When it is done.** The test of the rule, a test with a known answer, and one real recording somebody looked at.

While a serious fault of an area is open, nothing new is begun there. A fault that a rule should have caught gets the rule and a test for
every view, not only a repair in one place.
