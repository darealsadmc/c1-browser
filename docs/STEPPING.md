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
- The `Pause` record says where: `Type` 1, `Tape` number in `Count`, call number in `Offset`, beside what it has today.

## While it stands still

| Order | What happens |
|---|---|
| `continue/<pid>` | goes on to the next stop |
| `next/<pid>` | goes on to the next recorded call of any API in the same thread and stops there |
| `look/<json>` | opens a variable: `{"pid": 7, "id": 1, "path": [0, "options", "key"]}`, the number of the function from the innermost, the variable, then names of properties |

The answer to `look` is a record `Looked` (68): `Task` is the `id`, `Value` is JSON:
`{"kind": "object", "text": "Map(3)", "properties": [["size", "3", false], ["entries", "Array(3)", true]], "more": 0}`. The third value of a
property says whether it can be opened. At most 200 properties of 200 characters; `more` counts the rest. Looking never runs code of the
page: getters are named and not called, and proxies are not entered. Typed arrays and buffers give their first 4,096 bytes as `"hex"`.

An agent may use `next` and `look` where it may use `continue`.

## From the tools

- `calls` lists what a recorded page asked, `go_to_call` stands at one of those calls, `step` moves `next`, `back`, `on` or waits,
  `open_variable` looks inside, `end_replay` closes the browser. It also closes by itself after 20 minutes without a question.
- `Pause.Reason` names the recorded call before this one in the same thread. `back` runs the page again up to there. A second replay kept
  ready near the place would make that faster at the price of a whole browser in memory; it is not done, because a run up to a place takes
  little longer than the page itself did.
- `ApiCall.Offset` is the number of the call, so an event of any recording leads to its place.
- "Replay to here" on the C1 page: the browser runs `cli.js go <recording> --at <process>:<stream>:<sequence>`, which opens a window with the
  page standing there. Its own C1 page has the variables, `Resume` (F8) and `Next call` (F10).
