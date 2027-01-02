# The C1 page

Press the C1 button in the browser's sidebar, or open `chrome://c1`. It shows what the open site runs, reads, sends and stores, and
the code that did it. There is nothing to switch on.

## How it works

1. The recorder writes every session into `C1 session` in the profile folder ([RECORDING.md](RECORDING.md)).
2. `engine/brave/browser/c1/interface.cc` serves the page. It answers `state` (which parts exist, and their size),
   `data/<part>/<offset>` (the next bytes, at most 4 MB) and `keep`. It takes a few orders, and only from the browser's own page:
   `rules/<text>`, `notice/<text>`, `agents/<text>`, `settings/<text>` ([RECORDING.md](RECORDING.md)) and `connect/<what>` ([AGENTS.md](AGENTS.md)), and `continue/<process>`,
   `next/<process>`, `look/<json>` and `replay/<place>` ([STEPPING.md](STEPPING.md)).
3. `interface/reader.js` asks for new bytes and gives them to `src/session.js`, which turns them into one list of events. The same
   reading code runs in Node; only `platform.js` differs.
4. `interface/app.js` holds the filters and draws one of the views in `views.js`.

There is no debugging connection and no Node. A second browser is only opened for a replay.

## What every view must do

These hold for every view, table and piece of code, also for one that is added later. A view gets them from the shared parts and does not
write its own. The aim is one test for each rule that goes through all views, and fails for a view that is
missing there. The last column says how far that is.

| Rule | Shared part | Test |
| --- | --- | --- |
| Marked text stays that text while one scrolls and while a site is busy. Copying gives all marked rows, also those that are not drawn, one line each. Ctrl+A takes the list that was pressed last | `interface/rows-in-sight.js` | `test/interface-marking.test.js`: Network, Trace, Code |
| A press arrives at the row that was under the pointer | `held` in `interface/app.js` | `test/interface-steady.test.js`: Network |
| The wheel right after a press keeps the height it gave, and marks nothing | `findChosen` in `interface/app.js` | `test/windows-*.test.js` |
| A press on marked text opens its row; a drag, a double click and Shift mark and open nothing | `hasMarked` in `interface/rows-in-sight.js` | `test/windows-*.test.js` |
| A press does the same in a paused view | `held` in `interface/app.js` | `test/windows-*.test.js` |
| A value that is missing is never written as `undefined` | none | `test/windows-*.test.js` |
| Going back leads to the same row at the same height, also in panes that scroll by themselves | `interface/trail.js`, `scrollers` in `interface/app.js` | `test/windows-*.test.js` |
| Everything can be reached with keys, and one sees where one is | none yet | none yet |
| From 320 to 1,600 pixels, at 100, 125 and 150 percent, nothing is cut off without a way to read it | `interface/columns.js`, `interface/short-names.js` | none for all views yet |
| Loading, nothing there, nothing fits the filter, and broken are four different things, and each says which one it is | `message` in `interface/app.js` | none for all views yet |
| With 300,000 events a letter, a press or a step of the wheel is answered within 100 ms | none yet | none yet |
| What a site wrote is only ever text | `el` in `interface/format.js` | `test/interface.test.js`: not all views |

`test/every-window.js` has a place for each view and each longer list in it, and `test/window-rules.js` the rules that are tried in
all of them with a mouse: quiet, and while a recording grows four times a second (`test/full-visit.js`). `test/windows.test.js`
fails for a view without a place, and for a place that no file tries. What single windows show is in `test/window-details.test.js`.

## Views

Dense tables, exact names, no explaining sentences: C1 is a tool for people who read bytecode. What needs a word has it as a tooltip.

| View | One row is |
| --- | --- |
| Overview | key numbers, requests over time by type, answers by code, durations, and the top of every other table with a bar behind the name |
| Network | a request: code, method, host, path, state (a network error, still open, from the cache), type, sizes, duration, the function that asked, time, waterfall |
| API | a browser API: calls, different values, last value, call sites, and where a value of it was recognised (`Goes to`). Opens every value and every call site |
| Scripts | a script (also `eval`, blob, WASM) with every time it was compiled again, one compilation, a function, or a call between JavaScript and WASM. Opens source, SHA-256, what it used |
| Code | a line of a script, laid out, with its line and column in the file and what was recorded at it |
| Execution | what a script did: numbered steps inside the functions and tasks that led to them, the same as a call graph, or grouped by exact stack with the SHA-256 of what was sent |
| Trace | an event in order. The same call from the same place again is one row with a number |
| VM | an instruction of the VM in a recording with every step of V8, a line of its code, or a value it held at a step |
| Fingerprint | a question to the browser, by surface, with where the answer went. Pictures of canvases stand above |
| Console | a line that a page, frame or worker wrote, or an error nobody caught: level, text, how often in a row, and the code that wrote it as a link. Opens its values as a tree, as they were then |
| Diff | a call, request or message that two runs of a page do not have in common: other values, or only in one of them |
| Search | a place that holds a text, a `/pattern/` or bytes (`hex:0061736d`): a line of code, a call, a request, a message, a cookie. Says how the page got it there, and which place had it first |
| Chat | a step of the agent inside ([AGENTS.md](AGENTS.md)), between what was asked and what it answered. What it names opens with a click. The microphone beside the field writes down what you say |
| Bytes | a step of a chain that takes a value apart |
| Breakpoints | where pages stop, what to be notified of, and what was hit |
| Agents | what agents may do, sites they do not see, and every step they took |

- `interface/grid.js` makes every table: rows of 24 px, every other one a little lighter, only those in sight exist, a click on a head sorts, columns leave when the view is
  narrow. The button with three columns, or a right click on a head, switches columns on and off, also ones that are not there at first (`extra`); the edge of a
  head changes its width. `interface/columns.js` remembers both for each table. The same menu has `Copy TSV`, all rows with the chosen columns, and `Copy JSONL`, the exact rows of `src/slice.js` for the chosen time: fixed fields and order, with the
  units and the window in the first line. The command `slice` gives the same.
- Drag a stretch of time and press `Set A`, drag another one, and `Diff A → selection` lists what came, went and changed.
- A request has a code and a network error apart, and both are said, the code first: `403 ERR_FAILED` (`answerOf` in `src/names.js`). Errors have
  the names of Chromium (`src/net-errors.js`, made by `tools/net-errors.js` at an update of the engine); names of codes are the standard ones, as
  a recording has only the number. Not known, and never guessed: why a request ended with `ERR_FAILED`, which Chromium writes when it refused
  the answer to the page as well as when the page gave up; and requests that never reached the network, such as those a CSP stopped.
- `src/parties.js` says whose host it is: first party, challenge, ads, analytics, delivery, or only third party. `party:ads` filters.
- Numbers of calls are least numbers and carry `≥`: the engine writes its counter at the 1st, 2nd, 4th, 8th call. The last
  number follows a second later, and `calls_are` of the API rows says `exact` where it arrived; the sign does not follow that yet.
- The tree holds functions that led to a recorded event. A function that asks the browser for nothing leaves no trace in a recording.
- A right click on a row pins or mutes its host, script or function (`interface/pins.js`), for this site on this computer. Pinned ones
  stand first in the list of sources. Muted ones are out of every view, and the last line says how many events that hides and shows them again.
  While the list is closed, both stand above the view.
- Tabs (`interface/view-tabs.js`) hold several places of one recording: view, site, filter, time and what is open, each with its own way back.
  `t` makes one, `x` closes it; with Ctrl or the middle button a view or a row opens in a new one. The order of tables, the two runs of Diff and
  the step of the VM are the same in all tabs. The bar is hidden as long as there is one tab.
- The sources (`interface/sources-list.js`) stand below the views, one list with a find field (`g`): what was pinned, the hosts with their
  folders and files (`interface/file-tree.js`), counted in requests, and the scripts with the functions that led to events
  (`interface/navigator.js`), counted in events. A press on a host or a pin leaves only what belongs to it, beside what was typed; the second
  press shows all again. The triangle opens without filtering. A script or function opens in Code, a file as its script or its last request.
  The list is about the whole page and does not follow the filter. While events come it is made again once a second.
  Scripts that were opened stay as tabs above the code.
- A word of the code gets a name with the right button (`interface/code-panes.js`, `src/bindings.js`). It is shown wherever the same function or
  variable stands in this script, and a function has it in every view. The file is not changed: Copy and the offsets are those of the file.
- What takes longer than a second says in the last line what it does, for how long, and can be stopped if it is a search, the reading of
  another recording or the lifting of a VM (`interface/jobs.js`). Everything else in the worker runs to its end.
- Timeline (`interface/timeline-view.js`, `interface/lines.js`) has every event on one clock, in lines by script, host, kind or thread. A bar is
  how long a request or a run took. A click opens the event at that place, a drag picks the time for all views.
- In the VM view the pointer on a value, or on what was sent, shows how it was made (`interface/provenance.js`, `interface/value-chain.js`):
  where it began and the operations up to it. Of a long way the middle is left out, with its number; a click opens the whole, as a tree
  (`interface/value-tree.js`): what went into an instruction stands below it, and the longest way goes on at the same depth.
- Graph in the VM view (`interface/flow-graph.js`) draws the program by blocks (`core/src/view/blocks.rs`, `src/block-layout.js`). A line has the address,
  the opcode or its name, the operands and the effect; what the interpreter checked and never failed is only in its title. The number at a way
  is how often it was taken, and what never ran is dashed. A click on a line goes to the next step there, and the way that the open step took is
  marked. Drag moves, the wheel zooms. Letters are drawn when a block comes into sight.
- The same menu marks a row of Network, Trace, Scripts or Hits with a colour and a short text (`interface/marks.js`, `interface/mark-menu.js`).
  Marks are lines of `C1 names.jsonl` and belong to the event or to the text of the script (`src/name-lines.js`, `src/known-marks.js`), so they
  are there in every copy of the recording. `mark:red`, `mark:odd` and `mark:*` filter by them. A marked event is never folded into another row.
- The buttons of Network for what came back (`interface/answer-filter.js`) write `status:4xx`, `error:*` and the like into the filter field, beside
  the kind that was chosen. A request with a code and an error counts in both.
- The button beside the filter field shows the filter as rows (`interface/filter-panel.js`, `interface/filter-rows.js`): field, comparison,
  value and a switch. Both write the same filter; only a row that is off exists in the rows alone. Filters are kept there under names.
- The menu of the columns of Network takes a field from inside the requests (`src/request-fields.js`): `query:id`, `header:x-kind`,
  `cookie:sid`, `sent:$.event.type`, `got:$.ok`, `got-header:server`. What wraps a value is opened. Bodies over 4 MB are not.
  The right button on a value of an open JSON body makes the same column. The words work in the filter too: `sent:$.event.type` finds requests
  that have the field, `sent:$.event.type=move` those with that value. A value over 300 letters is cut, with
  its length and digest behind it.
  A name with a dot in it stands in quotes, here and wherever a field is named: `sent:$["a.b"]` is one name, `sent:$.a.b` is b in a
  (`src/field-way.js`).
- `Follow` in Agents opens what the last question of an agent was about, an event or a line of a script (`interface/follow-agent.js`). It does
  so for the live recording, not for kept ones and not for steps of a VM.
- `interface/filter.js` is the filter field: `canvas`, `host:cloudflare`, `status:4xx`, `status:403,5xx`, `status:none`, `error:ERR_FAILED`,
  `error:*`, `down:>10k`, `api:getParameter`, `script:54`,
  `-type:font`, `"text with spaces"`, `host:=a.com` (that host and no other), `/regular expression/`.
  In quotes `\"` is a quote and `\\` a backslash; `host:\=x` has the text `=x`. All terms must fit. A term that cannot be understood marks the field, says why in
  its tooltip and is not used. An empty table names the filter, and an empty view lists how many events each term leaves alone.
- The views stand in a list at the side (`interface/rail.js`), the tools below them. `m` folds it to icons and gives the sources the whole height
  beside them, `b` closes the sources; both are remembered. Below 900 px only the icons are there. A view gets its entry there when it exists.
- The last line has the recorder (a full disc records, a ring does not), the place in the table (`row 5 of 121`) and what can be done with the
  recording. A view with several tables has no place there, and a table of 20,000 rows or more only says it for a row that was found before.
- The bars are tools and no text: nothing in them can be marked, buttons keep the arrow as the pointer, and a field shows its edge under
  the pointer and while somebody types. Digits have one width, and a number that grows moves nothing beside it.
- A recording without CPU samples says `CPU not sampled` and is sorted by API calls. It never shows a column of zeros.
- Code has one name in every view (`codeName` in `src/names.js`): file, line and column; `(inline):1:8336` for a script inside a page;
  `VM3` with its maker, `eval by make pack.js:1:1`, for one made at run time.
- A body is `Not encoded` only when every field was shown to be readable (`src/proven-text.js`): by words, whose pairs of letters are far
  above chance, or by a form such as a number, a date or a language. A stretch that no words explain looks packed from the length on at
  which 99 of 100 random texts are noticed: 40 letters of one case, 72 for hex, 112 for base32 to base64, 120 for letters of both cases,
  144 with many signs. Below that it is `too short to tell`, with its length. Hex as long as a digest is said to be that, since it can also
  be a token. `node test/proven-measure.js` measures it again: at most about 1% of random texts pass as readable at any length. A plain
  decimal number counts as readable, and so does anything of up to 3 signs. At least 32 whole
  numbers in fields of one name that lie evenly in their bits are undecided (`src/random-numbers.js`): ids, or the words of a cipher. Agents get every short value with its length. The page only says
  `Too short to tell` when nothing else is in the body, otherwise `Written as JSON`.
- `Packed fields` (`interface/packed-fields.js`) has one row for each field that is not plain: unknown, undecided, packed or readable, the
  layers C1 opened, the calls that made it, the numbers it was judged by beside their limits, and each stretch nobody was seen making.
  A name that looks packed itself has a row of its own, `name …`.
  A closed value that is a whole answer of the browser about itself, such as the picture of a canvas, has that reading as its first step.
  A value from storage or a cookie has not: the page put it there, so who made it stays unknown.
- Below 900 px the host stands before the path in one column.
- A request (`interface/request-view.js`) shows what was sent beside what came back, below the list or beside it, one button to change.
  Method and answer are two labels beside the whole address, which wraps. `Copy as` has the address, the commands and the event as JSON.
  Values, Caller, Time and General are the third group and open beside the two. A half with nothing in it is narrower; the edge between
  them can be dragged, with one size for two full halves and one for an empty half. The form of a body is chosen at the end of the line of its tabs.
  Below 760 px of room the halves stand above each other.
- A body (`interface/body-view.js`, data in `src/body-forms.js`) is read as JSON, tree, form, code, text, hex, picture or decoded, which is
  the body with base64, percent signs and texts inside texts opened. The worker lays it out for the width of the pane. The field finds
  text, `/pattern/` and paths such as `$.context.userAgent`, and the line below says the path under the pointer. Above it stand the
  content type, the encoding and the SHA-256 (`interface/body-facts.js`): of what was sent as it was sent, of an answer after its
  `content-encoding`, because the recorder keeps it unpacked. When a part is missing, it says that the digest is of a part.
- A file is shown as what its first bytes say (`src/file-kind.js`), whatever its Content-Type is; `≠ PNG` stands where the two differ, and
  `+6 B` for bytes behind the end of a PNG or WebP. `interface/file-view.js` draws it from the bytes, since the rules of chrome://c1 let no
  address of a file be loaded: a picture; a font as its letters, only those it has (`src/font-tables.js`, or measured by
  `interface/font-characters.js` when the page cannot unpack a WOFF2); a sound as the outline of its first channel; WASM as its sections.
  A picture over 40 million pixels and a sound over 240 s are not unpacked: a small file can unpack to a huge one. The same view stands in
  the details of a call that got or gave a data: address or the bytes of a file, such as `toDataURL`.
  Of a picture that moves the first frame is shown, with the number of all.
  A picture is made to fit its pane, with the percent in the last line, and a click turns between that and its own size.
- An answer that was not recorded, or only in part, says how many bytes are missing: in place of the body, above it and in Raw. `Down` has all
  bytes that came; `≥` stands there where nobody knows how many are missing. `none` is an answer without a body.
- The small pictures in the rows of Network (`interface/small-pictures.js`) are asked for one after the other, for rows in sight only.
  Below 500 px only the sign `≠` stands there, and its title says the rest.
  An image keeps the place of its picture until it is known that there is none to draw.
- `Bytes` in a body, or `Marked text to Bytes` in Ctrl+K, opens the tool of that name (`interface/bytes-view.js`, `src/byte-chain.js`). A
  chain is a line of text such as `base64 | inflate | json`, with the result of every step below it, and is kept under a name on this
  computer. Block ciphers are missing.
- A value that a browser API gave the page before has one mark at its place. `src/sources.js` picks the reading that explains it best, or
  two that make it up together, as width and height do in `728x491`; `+2` are others with the same content, `?` says it could be there by
  accident. Headers and cookies have marks as well, message frames and parts of multipart bodies do not yet.
- The chosen row comes into sight when it is chosen and when the room for the table changes, and is left alone while somebody scrolls.
- `Ctrl+K` (`interface/palette.js`, names from `src/finder.js`) goes to a view, action, site, request, script, function, API, cookie or opcode by
  any part of its name; without a word it lists the last places. A function is found by the name somebody gave it and by the one in the file.
- `[` and `]` go back and forward (`interface/trail.js`) through views, details and places in code, with filter, time and scroll place. In the VM view a
  jump, another part and another VM are places; steps one after another and a drag over the picture are not.
- Fingerprint (`interface/fingerprint-view.js`, data in `src/surfaces.js`) has every question to the browser once, by surface: what it was
  asked for, what it gave, and the hosts, cookies and messages the answer went into. A picture that a canvas gave is drawn from its data URL
  with the recorded calls since the last time a picture was read. Only text and measures are recorded, not lines and shapes, and the
  recording does not say on which canvas a call drew. Looking for the answers in what was sent takes 5 s in a recording of 57 MB.
  Above stand the answers that cannot all be true (`src/identity.js`): a row for each topic, its sides, and the event of each answer. A
  topic with `?` can have an innocent reason, which its title says.
  A page can read more values than are compared with what it sent. APIs with such answers say "not all answers compared", so that an empty
  "Went into" is not taken for an answer that stayed in the page.
- When nothing can be read, the page says why in place of the recording: `worker.js` or a file it imports did not load, an answer could not
  be read, the page failed at its start (file and line), or there was no answer for more than five seconds, with the time.
- Overview says at its end what is behind a site (`interface/behind-view.js`, data in `src/behind.js`): hosting, delivery, server,
  framework and protection, each with the header, cookie or path that says so, and the API routes. Nothing is asked of the site. What
  other software uses as well has a `?`.
- `Not recorded` (`interface/blind-view.js`, data in `src/blind-spots.js`) lists what the recording cannot tell: APIs whose calls were only
  counted, or only counted after the first ones, values of which only the beginning was kept, records that were lost. At most five APIs of
  each kind, those with the most calls first; the head has the numbers of all. It ends the Overview, and stands below a search or a filter that
  found nothing, because there it could be taken for "the page did not do it". After a search the APIs with that text in their name come first.
- VM (`interface/tracer-view.js`) shows the VM in a recording that holds every step of V8. `c1 vm 12:3 --keep trace.c1rec` makes one from a
  script of a session or a `.js` file; the page opens it like any other recording. A worker of its own (`interface/vm-worker.js`, answers in
  `src/vm-desk.js`) reads and lifts it with the code the command line uses, 0.2 to 0.5 ms for each step of the VM. Once that is done, going to
  another step takes under 30 ms with 120,000 steps, and following a value 2 to 4 s.
  - The picture is the address over the steps. A click goes to a step, the wheel comes nearer, a double click shows all.
  - `Steps`: the program beside all values at this step. Changed ones have a colour, against the step before, the last time at this
    address or a pinned step. `Program`: the same beside the code as JavaScript. `Values`: the role of each list and variable, which can be
    corrected, and when each cell was written, over the steps in the picture; `Every slot` has all of them below each
    other. `Sent`: what the VM handed to the browser and the readings in it.
  - A line of the code and the instructions it was made of mark each other, `+4` says how many more than the first there are.
    `// left out: 27 checks` leads to the list of them (`Left out`). Jumps and values nobody used are in no line.
  - `Taken for granted: 27 conditions` stands above the code as one line and leads to their list: condition, how many are
    equal but for the register, addresses, and how many steps were there. The number stands in the bar of every part.
  - `Opcodes`: every handler with its ways, the unexplained ones first. It can be given a name and a note, which stand wherever the
    opcode does. They are written as lines (`src/name-lines.js`, `interface/given-names.js`) for the store that agents use as well. No
    browser takes them yet, only the page served from a file.
  - `Not compared`, `Fits the recording`, `Takes nothing`, `Assumed` or `No program found` leads to `Reading`: what is taken
    for granted, what was compared, the command that does it, and the candidates with the reason each was dropped. The code of a
    program that takes something for granted has the same list above its first line.
  - A value opens with what made it, down to readings and constants, what it went into, and all it was.
  - `,` and `.` go one step, `<` and `>` to the last and next time at this address. A row of the program goes to its next step.
  - The page cannot make such a recording by itself yet. Up to 5,000 cells and 500 rows of an origin are shown.
- The chosen row is orange with white in it, a chosen line of code only tinted, so that it keeps its colours. An open tab has orange text. Nothing
  else is orange. Rows have no lines between them but stripes, and everything begins 12 px from the edge.
  A mark that a person put on a row stays beside the orange.
- The chart above the view is the whole visit (`TimeColumns` in `interface/charts.js`, its numbers in `interface/time-columns.js`). A column
  stands for 1, 2, 5, 10 ms and so on, and keeps that while a site goes on until the visit is twice as long. Arrows lead from column to
  column, with Shift they take more than one, and Enter picks. In Network and the Overview the columns are requests by type, and a press
  picks the time of a column; `Esc` shows all again.
- Dragging picks a range. In the other views a click goes to a moment: every view then shows what had happened by
  then, and the trace shows the rest paler. `,` and `.` go one event back and on, among those that pass the filter.
- A page that stops is shown with its variables. They open like in DevTools, without running the page's code. F8 goes on, F10 goes to the
  next recorded call. `Replay to here` on an API call opens a window that stands at that call, see [STEPPING.md](STEPPING.md).
- From 900 pixels on there is room for more panes, each with an edge to drag (a double click gives the first size back), and remembered on
  this computer: views and sources at the side (220 px, 180 px to 40 % of the window), details or a request, and the code pane (`c`).
  `interface/layout.js` keeps the sizes.
- Diff (`src/run-diff.js`) compares two visits of this recording, or one of them with a kept recording or a file. Every thread is lined up by
  itself: first calls from the same line of code, then calls of the same name. `First value` goes to the first call that gave something
  else, `First path` to the first call that only one run made. Clocks, random numbers and the mouse differ in any two runs, so they are
  only shown with `Clocks` and are never the first. Requests are lined up by themselves; one that was sent before a call of the page in one
  run and after it in the other is a changed row with `order` (`src/request-order.js`). When no such call is of the same task, a timer can
  be the reason, and the row is only shown with `Clocks`. Calls that are the same but came from another line are counted beside `the same`. What a recording lost looks like a call that was not made. The filter leaves the rows
  of which one side fits, by the fields inside of both recordings; the runs are lined up before that. The chosen time does not count here.
- The cause of a request without a script (`src/asked-by.js`) is worked out when somebody opens it: the recorder has no stack for it, but
  the HTML, style sheet or `Link` header with its address is in the recording. If none has it, the gap stays.
- `Goes to` (`src/probes.js`) names hosts, cookies, messages, modules and packing functions. A `?` marks a value that could be there by
  accident. A value the page packed or encrypted with its own code is not recognised, so an empty cell proves nothing. `probe_map` with
  `try` answers that for agents: it replays the page with another answer to one API at a time. The page itself cannot start a replay.
- Search (`Ctrl+Shift+F`, with what is marked) runs in the worker (`src/search.js`). It gives other work a turn every 12 ms, and a new question
  ends the old one. The filter, the site and the chosen time hold for it too.
- Keys: `Ctrl+K` go to, `[` and `]` back and forward, `/` filter, up and down or `j` and `k` rows, `Esc` close, `1` to `9` the first nine views, `c` the
  code pane, `b` the sources, `g` their find field, `m` the views as icons. In the Code view `Ctrl+F` search, `n` and `p` next and last recorded place.
- Requests copy as cURL for bash, cmd or PowerShell or as `fetch`, with their cookies and the whole body. When a part of the body was not
  recorded, or a shell cannot hold it, the line of the menu says so and copies nothing (`interface/copy.js`, `interface/copy-windows.js`,
  `src/whole-upload.js`). Bytes are shown as a hex dump.
- Code without an address is named like in DevTools, `VM70:2:5`. Scripts Brave itself runs in a page are left out; `world:` shows them.

## Code

`Code` shows one script. The same view is in the details of every event, and with `c` in a pane below the table that follows the chosen row.

- `src/tokens.js` splits JavaScript into tokens without a parser, `src/code-layout.js` puts them on lines. It only adds spaces and line ends and
  never changes, drops or orders anything, so every character on the screen has its place in the file. The number before a line is
  `line:column` in the file. A script of 1.3 MB takes about 0.2 s, in the worker. `As is` shows the text of the file, with long lines cut.
  Code that already has short lines opens like that, and folds at its own brackets. Thin lines mark the steps lines are moved in, as wide as
  the file has them.
- `src/html-layout.js` does the same for a page or other markup in a body: an element on a line of its own, its contents further in, its
  scripts, styles and JSON laid out as what they are. It is only for reading. What the browser made of the page is not in it, and no answer
  uses it.
- `src/code-marks.js` finds what was recorded at a character. Underlined with a colour: a call of the browser, with its last value and the least
  number of calls behind the line; it opens the event. Underlined in grey: a function was called there, and `→ name` goes to it. `← name` at a
  function says who called it and opens its callers. All of it follows the filter and the chosen time.
- `src/variants.js` finds code that was compiled again with other names, numbers or keys: the same tokens in the same order, and at most 60 % of
  the letters differ. `×` in the Scripts view says how often and with how many different texts. The details list every copy with its own values
  and what else differs. A copy with one more statement in it is other code and gets a row of its own.
- Marks come from call stacks of recorded events. A call without a mark may still have run. Copies of the same text on one page share marks.
- `Recorded only` closes every function in which nothing was recorded.
- Search takes text, `/regular expression/`, `line:column` of the file and `@offset`. Capital letters in the search make it exact.
- Tokens are found by looking back, not with a grammar. Text that is not JavaScript is shown too, but may break in odd places. The line at the
  top says from where brackets do not match.
- **Readable code beside it.** Drop the map of `c1 deobfuscate <recording>:<script> --out a.js --map a.js.map` on the page. A press on one side
  brings the other to the same place; `‹ ›` go through the copies, and the bar says when a place is only the nearest one or was written by C1.

## What it can do besides showing

- **API values found in uploads** (`src/flows.js`). Every value a script read is looked for in later addresses, bodies, cookies and
  messages: as it is, inside something longer, or as an MD5, SHA, CRC-32 or FNV-1a digest. JSON, form fields, percent signs, base64 and
  gzip are opened first. This compares values, it does not follow them through the code, so it says "the same value". Values that turn
  up everywhere, such as `8` or `true`, only count when the field has the name of what was read. The page's own address never counts.
  A whole value that is the name of a field, as in `{"Arial": 1}`, is found too. Not looked at in names: parts of a value and digests.
  Arguments, results and memory of WASM calls are searched too (`src/wasm-fields.js`). The recorder keeps 256 bytes of memory at a guessed
  place, so a longer value is matched by "its beginning", which is never more than probable.
- **Encoded by** (`src/packers.js`). From each field of the request back to the calls that put it together: `JSON.stringify`, `TextEncoder`,
  `encrypt`, `btoa`, `CompressionStream`. What a call made must be the field, or stand in it, or in what a later step was given. It is sure
  only when every byte is covered. Stretches nobody was seen making are listed with their place, such as a start value of 12 bytes in front
  of encrypted ones, or with the call of `getRandomValues` that gave them. Otherwise the page calls them candidates, or says that the
  encoder is unknown. A site that packs with code of its own is only found by what ran longest just before.
- **Diff to previous visit** (`src/visits.js`). New, changed and missing scripts, hosts, readings and cookies of the same page.
  This needs a memory, so it stays after the browser closes: names and script digests of at most 200 pages, never values. "Clear visit
  history" removes it.
- **Watch** (`src/rules.js`). The browser keeps the rules in `C1 rules.json` in the profile folder. While there are any, it keeps
  `watch.html` open out of sight and shows a notification of the system, at most one per rule and page in 30 seconds.
- **Break on access.** The page stands still right after the call, without a debugger, and shows the variables of the
  innermost functions. Optimised code may have thrown some away. The clock goes on, so a page can notice that time went by; other pages
  of the same process stand still as well. A page goes on by itself about six seconds after the last C1 page was closed.

## Rules

- **Text from a site is text.** Elements are made with `el()` in `format.js`. Never `innerHTML`. The page's own security policy also
  allows nothing but its own files and Brave's fonts.
- **C1 does not watch itself.** Pages of the browser itself are not recorded.
- **Every number in a chart is also in a list or a table.**
- **Chart colours are fixed per kind** (`--run`, `--take`, `--send`, `--store`, `--message`) and per type of a request (`--type-page` and so
  on), and are never used for text. The colours of what went wrong are used for nothing else.
- **Every colour stands in `:root` of `style.css`**, for light and dark, and nowhere else. `test/colours.test.js` computes that text has a contrast of 4.5
  on all it stands on and a mark one of 3, and that what has to be told apart is so for people who see no red, green or blue.
- **What a part of a text is there for has one colour everywhere** (`--syn-…`, given by `interface/syntax.js`): names, texts, numbers,
  constants, words of the language, calls, and brackets by depth, in code, bodies, headers, addresses, bytes and what a VM does. An address
  in a text is underlined, and a press filters Network for it.
- **A colour never says something alone.** `data-state` on a request gives its mark a shape (`1xx 2xx 3xx 4xx 5xx error pending unfinished`), and the
  code or a word stands beside it. Only what went wrong has coloured digits.

## Working on it

The files are not built into the browser. They are in `c1-interface` beside the program, so a change needs a copy and a reload:

```
node scripts/interface.js serve data/recordings/1.c1rec                       any browser, with a finished recording
node scripts/interface.js copy C:\src\c1\browser                              beside a browser
brave.exe --c1-interface=FOLDER                                               another folder
```

## How long a recording stays

A session is at most 1 GB and is removed when the browser closes. After a crash it is removed at the next start. "Keep recording" moves it to
`C1 recordings` in the profile folder instead. `--c1-no-record` turns recording off.

From build 53 on the Recordings view has the settings of the recorder (`interface/settings-view.js`; what each means is in
[RECORDING.md](RECORDING.md), "Settings"): private windows, the size of a session, keeping each session with a limit for all, and every call
of listed sites or of all. Each change goes to the browser alone and at once (`settings/<JSON>`); the head says when something waits for the
next start, and what the browser rejects stands below in red and changes nothing. Without `settings` in the state they are not shown.
The last line says `beginning removed` when the first files of a session went to make room, and `kept with each session` when the setting
keeps it. "Keep recording" then still makes it one that no limit removes.

The Recordings view lists kept recordings with their date, first sites and size, and one press opens one in the same views. For that the
browser has to answer two more questions, which the engine does not do yet; until then the page says so and only opens files:

- `kept` gives JSON: `[{ "name": "20261228-171302-406", "parts": [{ "number": 1, "size": 268435456 }] }]`, one entry for each session in
  `C1 recordings`, from file names `c1-<name>-<number, 5 digits>.c1rec`. Other files are left out.
- `kept/<name>/<number>/<offset>` gives the next bytes of that part, at most 4 MB, as `data/` does. `<name>` is digits and dashes only.

There is no question that removes one. `node scripts/interface.js serve <recording>` answers both, to work on the list.

Private, guest and Tor windows are not recorded, and the page says so when one is in front. `--c1-record-private` or the setting `private` changes that. Their pages then say "private window" in the list of sites, and agents still see nothing of them.
