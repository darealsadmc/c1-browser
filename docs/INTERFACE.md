# The C1 page

Press the C1 button in the browser's sidebar, or open `chrome://c1`. It shows what the open site runs, reads, sends and stores, and
the code that did it. There is nothing to switch on.

## How it works

1. The recorder writes every session into `C1 session` in the profile folder ([RECORDING.md](RECORDING.md)).
2. `engine/brave/browser/c1/interface.cc` serves the page. It answers `state` (which parts exist, and their size),
   `data/<part>/<offset>` (the next bytes, at most 4 MB) and `keep`. `rules/<text>`, `continue/<process>` and `notice/<text>` are the
   only orders it takes, and only from the browser's own page.
3. `interface/reader.js` asks for new bytes and gives them to `src/session.js`, which turns them into one list of events. The same
   reading code runs in Node; only `platform.js` differs.
4. `interface/app.js` holds the filters and draws one of the views in `views.js`.

There is no debugging connection, no second browser and no Node.

## What it can do besides showing

- **What it read and sent** (`src/flows.js`). Every value a script read is looked for in later addresses, bodies, cookies and
  messages: as it is, inside something longer, or as an MD5, SHA, CRC-32 or FNV-1a digest. JSON, form fields, percent signs, base64 and
  gzip are opened first. This compares values, it does not follow them through the code, so it says "the same value". Values that turn
  up everywhere, such as `8` or `true`, only count when the field has the name of what was read. The page's own address never counts.
  Arguments, results and memory of WASM calls are searched too (`src/wasm-fields.js`). The recorder keeps 256 bytes of memory at a guessed
  place, so a longer value is matched by "its beginning", which is never more than probable.
- **Packed by.** From the request back to the call that first put the payload together: `JSON.stringify`, `TextEncoder`, `encrypt`,
  `btoa`, `CompressionStream`. Each step must have been given what the one before it made. Otherwise the page says "probably", or that
  it does not know. A site that packs with code of its own is only found by what ran longest just before.
- **Since your last visit** (`src/visits.js`). New, changed and missing scripts, hosts, readings and cookies of the same page.
  This needs a memory, so it stays after the browser closes: names and script digests of at most 200 pages, never values. "Forget all
  visits" removes it.
- **Tell me when** (`src/rules.js`). The browser keeps the rules in `C1 rules.json` in the profile folder. While there are any, it keeps
  `watch.html` open out of sight and shows a notification of the system, at most one per rule and page in 30 seconds.
- **Stop when this is used again.** The page stands still right after the call, without a debugger, and shows the variables of the
  innermost functions. Optimised code may have thrown some away. The clock goes on, so a page can notice that time went by; other pages
  of the same process stand still as well. A page goes on by itself about six seconds after the last C1 page was closed.

## Rules

- **Text from a site is text.** Elements are made with `el()` in `format.js`. Never `innerHTML`. The page's own security policy also
  allows nothing but its own files and Brave's fonts.
- **C1 does not watch itself.** Pages of the browser itself are not recorded.
- **Every number in a chart is also in a list or a table.**
- **Chart colours are fixed per kind** (`--run`, `--take`, `--send`, `--store`, `--message`) and are never used for text.

## Working on it

The files are not built into the browser. They are in `c1-interface` beside the program, so a change needs a copy and a reload:

```
node scripts/interface.js serve data/recordings/1.c1rec                       any browser, with a finished recording
node scripts/interface.js copy C:\src\c1\browser                              beside a browser
brave.exe --c1-interface=FOLDER                                               another folder
```

## How long a recording stays

A session is at most 1 GB and is removed when the browser closes. After a crash it is removed at the next start. "Keep it" moves it to
`C1 recordings` in the profile folder instead. `--c1-no-record` turns recording off.

Private, guest and Tor windows are not recorded, and the page says so when one is in front. `--c1-record-private` changes that.
