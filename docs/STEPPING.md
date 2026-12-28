# Moving through a recording

A replay computes the same every time, so a place in a recording can be visited again: run it once more and stop there. Going back is
running again to an earlier place. This page is the contract between the engine and the tools. [REPLAY.md](REPLAY.md) explains replays.

## A place

`{"tape": 3, "api": "Performance.now", "call": 120}`: the page or worker whose tape is the third in the tape file (from 1, the number in
`Answers.Task` of the replay), the API by its name in the tape, and the number of its call in that realm, from 0. The tape and the replay
count alike, so a place is the same in every run.

## Stopping

- An entry of `stop` in the rules may have `tape` and `call` beside `name`. It then stops right after exactly that call, before the page
  gets to use the answer. The other conditions (`site`, `script`, `function`, `skip`) hold as well when they are given.
- In a replay (`--c1-replay`) stops hold without a C1 page being open, from the first moment, and a page does not go on by itself.
  The tools write `C1 rules.json` into the profile before the browser starts.
  Page processes ask for the rules before their first script runs. Taking the rules away does not let a page go in a replay; only an order does.
- The `Pause` record says where: `Type` 1, tape number in `Count` (left out outside a replay), call number in `Offset`, beside what it has
  today. `Reason` is the recorded call that came just before in the same thread, `{"tape": 3, "api": "Date.now", "call": 41}`, so that a tool
  can go back by running again to it. It is left out when there was none.
- `ApiCall` has the number of the call as well, in `Call` (field 50), for every API that is kept call by call and also outside a replay. So any
  event of a recording leads to its place. (`Offset` was taken: there it is the real number of arguments when there are more than 8.)
- Names may be written as in the tape, `Navigator.get language`, or without the `get`.

Script cannot stop at `Math.random`, of which only the seed is kept, at the time given to `requestAnimationFrame`, at `Temporal.Now` or at a call
that threw. Those are never the call before, either. A stop at `Storage.getItem` also holds for `localStorage.name`.

## While it stands still

| Order | What happens |
|---|---|
| `continue/<pid>` | goes on to the next stop |
| `next/<pid>` | goes on to the next recorded call of any API in the same thread and stops there |
| `look/<json>` | opens a variable: `{"pid": 7, "id": 1, "path": [0, "options", "key"]}`, the number of the function from the innermost, the variable, then names of properties |

The answer to `look` is a record `Looked` (68): `Task` is the `id`, `Value` is JSON:
`{"kind": "object", "text": "Map(3)", "properties": [["size", "3", false], ["entries", "Array(3)", true]], "more": 0}`. The third value of a
property says whether it can be opened. At most 200 properties of 200 characters; `more` counts the rest. `kind` is `missing` when there is no such thing. Looking never runs code of the
page: getters are named and not called, and proxies are not entered. Typed arrays and buffers give their first 4,096 bytes as `"hex"`.
A string is given with up to 20,000 characters, and `length` when it is longer. What is inside an object and is no property is listed first:
`size` and `entries` of a Map or Set (an entry of a Map has `key` and `value`), `state` and `result` of a promise, `[location]` of a function.
`[prototype]` comes last and can be opened. A property whose name is a symbol is listed and cannot be opened.

A process can have several threads that stand still, such as a page and its worker. `continue`, `next` and `look` go to all of them; the stream of
the `Looked` record says which one answered. `look` does nothing when no script stands still.

An agent may use `next` and `look` where it may use `continue`. The orders are the same in the C1 page and over the pipe.

## From the page to a place

`replay/<process>:<stream>:<sequence>` opens a second browser with a replay that stands still at that call. Only the C1 page can ask for it.
The browser runs the program of `connect.json` ([AGENTS.md](AGENTS.md)) with its arguments and `go <recording> --at <process>:<stream>:<sequence>`;
the recording is the file or folder this browser is writing now. The program runs until the second window is closed, and goes on when
the first browser closes before that. `state` has `replay`: `{"doing": bool, "ok": bool, "text": "..."}`, from the first time on. While one is
open, another is refused, and so is everything that is not three decimal numbers.

## From the tools

- `calls` lists what a recorded page asked, `go_to_call` stands at one of those calls, `step` moves `next`, `back`, `on` or waits,
  `open_variable` looks inside, `end_replay` closes the browser. It also closes by itself after 20 minutes without a question.
- `Pause.Reason` names the recorded call before this one in the same thread. `back` runs the page again up to there. A second replay kept
  ready near the place would make that faster at the price of a whole browser in memory; it is not done, because a run up to a place takes
  little longer than the page itself did.
- `ApiCall.Call` is the number of the call, so an event of any recording leads to its place.
- "Replay to here" on the C1 page: the browser runs `cli.js go <recording> --at <process>:<stream>:<sequence>`, which opens a window with the
  page standing there. Its own C1 page has the variables, `Resume` (F8) and `Next call` (F10).
