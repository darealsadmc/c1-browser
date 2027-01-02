# Agents: what the browser and the tools agree on

The engine keeps the rights and writes down what an agent did. The tools (`src/`) and the C1 page (`interface/`) only show and ask.

## Rights

`C1 agents.json` in the profile, written by the browser, and the same object as `agents` in `chrome://c1/state` (there with `connected`):

    {"level": "off" | "structure" | "read" | "ask" | "act", "sites": ["shop.example"], "hidden": ["bank.example"], "redact": true, "pipe": "\\\\.\\pipe\\c1-..."}

- `sites`: where an agent may act on `ask`. `hidden`: what an agent never sees, on every level. A name also covers the names under it:
  `example.com` covers `www.example.com`. A port is part of a name only when it is written. The browser spells names the way addresses do
  (small letters, punycode, no dot at the end) and gives them back like that. When one entry is no name of a site, the whole order is
  refused: leaving the entry out would show an agent what somebody wanted to hide. An order without `hidden` keeps the sites that were hidden;
  only `"hidden": []` shows them again. An order without `sites` allows none.
- `structure`: an agent sees how things hang together and no contents, see "Agents without contents". For the browser it is the same as
  `read`; the tools hold the contents back. `levels` in `state` lists the levels this build knows, and the page offers no others.
- `redact`: whether the tools hide secrets in their answers, see "Secrets of the person". The browser only keeps it. An order without it leaves
  it as it was, a file without it means true, and anything but true or false is refused. Changing it ends no connection.
- A file that cannot be read means `off`, and is kept as `C1 agents.json.broken`: the rights in it may have been strict ones.
  The tools (`src/rights.js`) then tell an agent nothing at all, also not from saved recordings, because nobody knows which sites were
  hidden, and every answer is the reason. The same holds for a list with an entry that names no site, for a file that this process has read and that is gone, and for
  level `off` without hidden sites beside a `.broken` file, until the person chooses a level again. A profile that never had the file
  means `read` with nothing hidden.
- The browser writes the file beside and puts it in the place of the old one (`ImportantFileWriter`). Windows does that in steps, in which it is
  busy or not there, so the tools read again for 0.4 seconds before they give up.
- One answer has one list. It is read again before each question to the store; a site that was hidden meanwhile counts for the rest, and
  the answer is not given at all, because its beginning may name that site. The agent is told to ask again.
- The pipe is there on every level but `off`. On `structure` and `read` it takes only `C1.order` with `state` and `step/...`; everything else is refused.
- On `ask` the browser itself refuses other sites: a tab can be used when its site is in `sites`, or when a person opened that site. A person
  opened it when the document was opened in a tab that no agent was attached to, and the page that led there had never been in the hands of
  an agent either. That counts for exactly this site (not the names under it) and as long as a tab still shows it.
- `Page.navigate` and `Target.createTarget` with an address that is not http, https or about:blank are refused before they reach Chromium.
  So is an address on a hidden site, and on `ask` one that is not allowed.
- An agent loses a tab that goes to a hidden site, or on `ask` to one that is not allowed. A tab with a hidden site in a frame is hidden too:
  its text and its picture would show what is in the frame. Hidden tabs and private windows are not in any list an agent gets.
- When a page goes out of an agent's sight while it works there, the answer comes at once. It says that the page holds something of a hidden
  site, or that somebody closed the tab, because the two look the same from here. It does not say which site.
- When rights become narrower, every connection ends, and the pipe gets a new name. An agent connects again and gets the new ones. More
  rights leave the connections as they are.
- Only the commands in `agent_commands.cc` are passed on, with the parameters listed there. Everything else is refused with "Not allowed".
  Chromium's debugging language can also read the cookies of every site and run code as an extension, and it grows with each version. A tool
  that needs another command adds it there. `Target.attachToTarget` needs `flatten: true`.

What this does not hold back: a hidden site that is reached under another name (its IP address, a translation or proxy service), text of a
hidden site that a person copied and an agent pastes, and what a site's own code does in its other tabs because of an agent.
In a recording the place counts in which something ran, not the address of its script: code from `eval`, `about:srcdoc` and blobs belong to
the frame or worker they run in. One of which neither origin, address nor maker is known is left out while any site is hidden, and `gaps`
counts it (`src/hidden-places.js`). A frame is also of the pages around it, whose addresses it can read: a frame of a shown site in a hidden
page is hidden. For a frame in a frame every site in that page counts, because the recording does not say for certain which one is around it.

What a hidden place did reaches a shown page: a frame sends it a message, a script of the hidden site calls into it, a server sends a request
on. There the stack and the chain of causes say `hidden` and nothing else: no name, address, line or function, one word however long the way
through it was. The same word stands for its address in a header or as the target of a redirect.

A saved session is held to the same list. When it is saved, every event, script, request, message of a socket and text of a page gets a
column `place`: the sites it is of, `[]` for none, and `unknown` in it when nothing says whose it is. That does not depend on what is hidden,
so hiding a site later counts for what is saved already. `places` of the session lists all sites that have anything to do with it, also those
that are only named: a caller, a header, a redirect. One function decides, `isOut()` in `src/hidden-places.js`, and the store asks it itself
(`src/asker.js`): while an agent asks and a site is hidden, no query gives a row of a hidden place, and the bytes of a digest are read only
when a row that may be shown has them. A verb that forgets to ask can therefore tell nothing. The few files that read all rows are named with
their reason in `test/one-decision.test.js`.
Each process writes for itself, so the record of a page can stand behind those of a frame in it, in real recordings by up to 68 ms.
`src/ahead.js` therefore reads 250 ms further than what is decided. In the open browser an event is told that much later, or when
the newest record is a second old and the file stands still. A frame whose page is still an empty document is of an unknown site. Events and
scripts of a shown page that are left out because its tab was at a hidden site when they were understood are counted under `gaps`.

A request without a known page is of nobody that can be named, so it is left out too while any site is hidden, with its cookies and the
addresses it was sent on to (`src/unasked.js`). `gaps` says how many: in one real recording 28 of 342, most of them images. The page is known by the page's own record of the request, or
by the document it brought; when that record is read later, the request is there from then on, and `news` tells it then. Its referer and its own
address never show it. A cookie whose request is not in the recording follows the same rule and is counted apart. In saved rows its place holds `no asker`. That does not count for the session as a whole, because a hidden site that did
something is in it with its own address, from its document. So a replay may use such requests, and `bundle` leaves them out and says how many.

- `overview`, `events`, `why`, `value`, `source`, `scripts` and `sensors` answer a session with a hidden site from its recording.
- `show`, `request` and `page` by its number, `diff` and everything that replays it are refused (`src/held-back.js`).
- `calls` leaves out the pages and workers of a hidden place, and counts them. `tape_places` of the session says whose the answers of each are;
  a session saved before that was written tells none of them while any site is hidden.
- `body` by digest gives what a shown place has too, and refuses what only a hidden one has.
- A session that began on a hidden site is in no list.
- **Private windows.** Agents never see what a private, guest or Tor window did, also when the person has it recorded and hides no site. The
  same function decides: such a place holds `private window`, or `sent in a private window` for a request or cookie that no page of the
  recording asked for, and `forAgents()` puts that into every agent's list. Every answer about such a recording has `private_windows`, `gaps` counts pages, requests
  and cookies, and what takes a recording as a whole (`replay`, `bundle`) is refused. A session of private windows alone is in no list.
  Unlike a hidden site this leaves out nothing else: what nobody knows the site of is still told. `gaps` can show an agent that
  there was a private window, and never which site was in it.
- A session saved by an earlier version has no places. While any site is hidden it answers from its recording, and where that cannot answer, or is
  not there, the refusal says how to save it again: `import` its `.c1rec` file, or open the page once more.
- What somebody made from sessions (`marks`, `names`, `notebook`, `codes`) has a column `place` too: all places it was made from, also those a note
  named before it was revised or was tested on. It is told when all of them may be (`HeldBack.mayTellMade`), and `left_out` counts the rest. So a
  name given on a hidden site is not told for the same script on a shown one, nor carried over to a version of it. Of what an earlier version
  saved, or a person left in the C1 page, the thing it stands on counts; a note whose target is a hidden site is always left out. `in_no_session` counts apart the marks and names on a script or an event that no saved session has. What a person or an agent
  wrote elsewhere is not searched: a note without a reference that merely mentions the site is shown.
- `seen_before`, `codes` and `check_code` read the rows of all sessions. `sessions_left_out` counts those they could not read, or not whole, so
  that "new" is not taken for "never seen". `search` says it in `not_searched`.

What a browser without the recorder saves gets its places from the debugging interface (`src/debugger-places.js`): from the frame of each request
and script. Where it does not name the frame, the thing is of all frames of that page.

Whether a recording as a whole may be used, to replay, save or bundle it, is asked in one place, `HeldBack.needsAll()`: every site that has to
do with anything in it counts, also with a frame that only ran code or did nothing.

What stays open between two calls is asked again at every use: a replay that `go_to_call` opened is closed when its site is hidden, traces and
modules that are kept in memory are found again by name first, and the browser ends the connection of an agent whose rights became narrower.
`test/hidden-while-open.test.js` lists all of them. No progress is told either once a site was hidden during an answer.

A shown page can itself know the address of a hidden one: in its HTML, in a value it read, in a list of allowed sites without `https://`.
It can read one as well: `document.referrer` after a link from there, `event.origin` of a message, or the address of a frame it holds. Where the
value was read decides, not what it says: that is content of the shown page and is not searched for names. test/hidden-everywhere.test.js asks every verb that answers from a file,
test/hidden-browser.test.js every one that acts in the open browser or starts one.

## Secrets of the person

The person chooses in C1 under Agents: "Redact secrets", On or Off. On is what holds without a choice. The tools read the choice for every
answer, so a click counts from the next one on. No tool sets it, the browser refuses the order `agents` from an agent, and C1's own page is
closed to them. On a command line `C1_SECRETS` wins over it: `1` shows secrets, `0` hides them. An agent that may change files or its own
configuration on this computer could still set either; that is not in C1's hands. `start` says what holds, and with Off every answer carries
`hidden_values: "off: ..."`, nothing is replaced and nothing waits. A browser built before this setting always redacts, and its buttons are
shown as not usable.

`harness()` in `src/verbs.js` gives nobody a verb to run, only `call()`. Every answer, error and progress message leaves through it, and there
`src/secrets.js` hides:

- cookies: what a page reads and writes, the headers `cookie` and `set-cookie`, also of cookies no script can read,
- what a page keeps in `localStorage`, `sessionStorage`, `cookieStore` and `window.name`,
- `authorization` and other headers whose names say token, auth, secret, session, csrf or api key,
- passwords and card numbers in bodies and addresses, found by the names of their fields.

`src/secret-sources.js` collects these values itself, from every saved session, from every recording an argument names, and from the open
browser. A verb does not have to say what it opened. `src/secret-values.js` then finds them wherever they turn up: in addresses, bodies,
arguments, messages, code, variables and the state of a VM. `src/spellings.js` reads a text in every way it can be written: percent-encoded,
with `escape()`, escaped for JSON or HTML, in base64 at any position, as hex with or without spaces, as lists of character codes, as UTF-16,
in capitals, backwards, in gzip or deflate, and several of these inside each other, up to eight layers. What was cut off is hidden while at
least 8 characters in a row are left, 24 for sentences and code. Names of cookies and keys stay readable: they explain a page and open
nothing. `hidden_values` in an answer says how many places were hidden.

**Nothing a page can write, send, store or name may ever make C1 hide less.** Whether a value is hidden depends on that value and on which
recording it is from, never on what else a page did. So there is no list of texts that may be shown, not even for addresses: a page chooses which hosts it asks and
where it sends the main frame. When a host name holds a secret, only that part is hidden, and the rest still says where it went. The one
exception is what the browser calls itself (`navigator.userAgent` and the like), because no page can change what the recorder wrote there.
Three rules keep answers readable, and no page can use them either:

- What C1 says itself is never changed: its sentences, the names of its fields, and up to four whole words that stand in its own source, in
  JavaScript or in the browser's interfaces (`src/own-words.js`). A stored `a1function9x-22` does not hide the word `function`.
- A value is looked for in answers about its own recording from 8 characters on. In answers about another recording or a file it takes 16
  characters, so a short value can be read there. Passwords, card numbers and what the open browser keeps count everywhere. So does everything
  when an answer covers several recordings, or was asked for by the number of an event.
- Names in what a page wrote are hidden like any other text.

There is no limit on how many values are known. `test/secrets-hostile.test.js` tries to break this rule; whoever adds an exception adds an
attack there first.

What it does **not** do:

- A value of fewer than 8 characters, up to four plain words, a number, a date or an address without a telling part is hidden only where it is
  read, not everywhere. Hiding "dark" or "en-US" in every answer would make them useless.
- What a page puts into the Cache API is known when the page made it itself, with `new Response(text)`, and when the call names the address of an
  answer of the network that is JSON or plain text: `cache.add('/me')`, `cache.put('/me', response)`. Where only objects are given, a browser before
  build 53 does not say which answer it was. Code, pages and pictures in a cache are no secrets. What an earlier visit put there is known
  since build 53 as soon as the page reads it with `text()`, `json()`, `arrayBuffer()` or `bytes()`, and since build 54 through `body`, `textStream()`
  and `blob()`.
- Of the calls to IndexedDB and to a cache, a browser before build 53 records only the 1st, 2nd, 4th, 8th and so on. What the others put there is
  not known.
- A session keeps what its pages stored, so that it stays hidden when its recording is deleted. That holds for what `capture` and `import` saved
  since the end of 2026. Of an older session, and of one that `watch` saved, only what the tape says is still known then.
- A page that wants to can take a secret apart. Pieces with dashes, spaces, commas or invisible characters between them are found while at
  least 12 letters and digits in a row are the secret's, also as a list, backwards, with the last piece first or with each piece turned round. Letters or digits in
  between, pieces in any other order, turned pieces of a secret that has other signs than letters and digits in it,
  pieces in different rows of an answer,
  or a calculation of its own show the whole value: XOR, encryption, a hash, another
  alphabet, brotli or zstd. Redaction is a help against secrets that turn up by chance and not a wall. An agent that reads a hostile page
  must not have the person's profile.
- A page can make C1 hide **more**: it stores a word it wants to be missing in the answers. `hidden_values` tells, and the person can look
  with redaction off.
- For an open page an answer waits 300 ms (`src/settled.js`), so that the recorder, which writes 20 times a second, has written down what the
  page just stored. On a computer that is too busy for that, a value stored in this very moment can be missed once. `filter` says so.
- A capture keeps only the answers its page was given. A value the page stored there and never read is not known.
- A password whose field has a name nobody would expect is not found.
- `picture` shows what is on the screen, and a secret can be on it.
- A tab behind another one, or in a window that is minimised or covered, may not draw. `picture` waits 4 seconds for it and then says so.
  It never brings the tab to the front by itself, because the person may be working in that window.
- `picture` with `whole` gives a page that is longer than its window another size for a moment, and the page gets a `resize` event. The
  answer says so. A picture of what is in sight, and of a whole page that fits its window, is not noticed.
- The files in `data/` and in the profile are not changed. Whoever may read files on this computer can read them.

- A tab behind another one, or in a window that is minimised or covered, may not draw. `picture` waits 4 seconds for it and then says so.
  It never brings the tab to the front by itself, because the person may be working in that window.
- `picture` with `whole` gives a page that is longer than its window another size for a moment, and the page gets a `resize` event. The
  answer says so. A picture of what is in sight, and of a whole page that fits its window, is not noticed.
`test/secrets-everywhere.test.js` and `test/secrets-browser.test.js` call every verb there is on visits full of planted secrets. A new verb
without arguments in `test/every-verb.js` fails them.

## Code that an agent proposes

An agent can write a decoder, parser or extractor and has to show that it is right. `check_code` runs it on every payload of the same sort in
all saved recordings: the body, the answer or the address of a request, or one field of it. It answers how many of how many are right, and
shows the smallest one that is not.

- The code defines `decode(payload)`, and if possible `encode(value)` and `check(value)`. It is judged by these checks, in this order:
  `runs`, `same_each_time` (called again, alone and in another order), `opens_it` (the payload does not come back as it was),
  `there_and_back` (`encode` gives exactly the recorded bytes), `own_check`, and `same_fields` for code that is checked again.
- "pass" needs something that shows the result to be right: the way back, a decoded text that the page itself had before, or `check`.
  `rests_on` says which. Without any of them the answer is "undecided". `check` is a rule of the agent itself and counts the least.
- When `decode` ends with an error or gives something else each time, the smallest payload that shows it is made shorter for as long as the
  same thing happens (`shortest`, at most 50 tries). `encode` never sees such a text.
- With `keep` it is kept for all agents, only if it passed. `codes` lists it, and `kept` runs it again on whatever was recorded since.
- `codes` says how many payloads were recorded since the last check. Where kept code fails on a newer recording, the answer has the first
  recording it broke in and the last one before it, the form of the payloads that are right and wrong (letters, length, how they begin), and
  which of the scripts that sent the request changed: `text` when only names, numbers or texts are different, `code` when more is.
- It runs in a process of its own, which Node allows no file, no network and no other process, and in a context without anything of Node
  (`src/locked-run.js`). The limit counts rounds of loops and calls of functions, so it is the same on every computer. There is no clock
  and no `Math.random`. Node 25 or newer is needed, because older versions cannot take away the network.
- No request is ever made, and `encode` only gets what `decode` gave for a recorded payload.

Not covered: payloads in headers, cookies and WebSocket messages, code that has to wait for a promise, and recordings that are only files,
unless `recordings` names them. The lock of Node is no promise against code that attacks Node itself.

## Code that is known from other recordings

`seen_before` compares the code of one recording with that of all saved recordings. Without `script` it calls each script `same`, `version`,
`parts` or `new` and says where it was last. With `script` it lists the functions both have, what is new since the closest version, scripts
that read the same from the browser, VMs with the same handlers, and the names others gave. It is worth asking before any work on a script.

A function is known by two digests of its plain form (`src/plain-code.js`), which is the same whatever its variables are called and whichever
way a minifier wrote it: `exact` has its constants and names of properties, `form` has neither. When no digest fits, the function with the
most statements in common is named, with the share and the structure of the statements that only one of them has. A share of 100 with another
digest means that the same statements work on other variables. VMs are compared by what their handlers do (`core/src/view/same_handlers.rs`); a VM is
in the index once `vm` was asked about it. Scripts written anew are found by what they read from the browser: at least 5 different readings,
and 60 % of all in common.

The index is part of the store and holds digests, sizes, places and names of browser interfaces, no text of a page. It is made while you ask,
for at most 10 seconds a time, and a `note` says how many scripts are still missing.

Not covered: code whose control flow was flattened or whose names of properties come out of a decoder (`deobfuscate` first), WASM modules, and
which reading went into which request: only what a script reads and what it sends are compared.

## A text in all recordings

`search` (also `c1 search <text>`) says which kept recordings hold a text and where: saved sessions and the files `browse` made. It looks at
the same texts as `find`, because it collects them by asking `find`'s own code: also inside base64, JSON or gzip, and as a digest. The first
question after a new recording reads it, for up to 10 seconds in one question; `not_searched` says how many are left, and which kinds were
left out: the recording that is being written, those that cannot be read, and those with a site the person has hidden.

For a saved session the answer shows what stands around the text. For a file it gives only the place, because the secrets of a file are not
known before it is opened; `find` with the name of the recording shows the rest. The number of an event is the one all other tools take.
The index is the file `text-index.db` in the store. It holds texts of the recordings, so it is as private as they are, and it can be deleted.

## One file for another computer

`bundle` (also `c1 bundle <recording>`) puts a recording into one `.c1bundle` file in the folder `bundles` of the store: pages, scripts,
requests with their headers, cookies, and the answers the browser gave. `import` reads it there and here. `kept` says for each page how many
random values (`chance`), times (`clock`) and answers in all a replay gives back. `missing` lists what it cannot: a session without such
answers, requests nobody answered, parts that were lost. Both are looked up again on import.

The file holds the secrets of the visit. For somebody who may not see them there is `share`, whose files cannot be replayed. A bundle can come
from anybody, so every part has to fit its digest; that finds damage and later changes, not a file that was made to deceive. An agent can
neither bundle nor import a recording with sites that the person has hidden.

## Agents that have read a page

A page can hold text that is meant for the agent. Marks say whose words they are, but they cannot force a model. So the tools change what an
agent may do once an answer has given it text of a page (`src/caution.js`): `go`, `watch`, `capture` and `blame` open a new site only after
the person said yes. This holds on every level of rights, because an address alone can carry away what the agent knows.

- No question is needed for a site that the agent opened before it had read anything, that the person opened (only for `go`) or has in
  "Allowed sites", or for exactly the address of a page in the open browser or in the recording the agent is working with. The same page with
  other parameters is a new address and asks.
- The question comes from the client, in its own dialog (`elicitation/create` of MCP). A model cannot answer it. It shows the site and the
  beginning of the address. A yes counts for this site until the server ends, a no as well, and closing the dialog is neither.
- A client without such a dialog, and Claude Code without a person (`claude -p`), gets a refusal that says what the person can do.
  `c1 mcp --any-site` turns the question off, for work that runs alone.
- What an agent writes into the notebook is a suggestion until a test in a replay supports it or a person confirms it.
- Both belong to the words and the evidence they were given for. When one of them changes, the entry begins again: `note` says who
  changed it, when, and what it was before, and `revised` keeps the earlier versions. No test overrules what a person decided.
- Every answer about a session says in `evidence` whether it was seen live, in a replay, or read from a file, for two recordings one after
  the other, and whether it was run again offline for this answer. It is added in one place (`src/evidence.js`), so a new tool has it by
  itself. `search` and `body` with a digest do not have it, because the same text can stand in several sessions.

What this does not hold back: what an agent types into a page or runs in it, on a site it may use, and links it follows there. A page that
has already talked an agent into something can get it to write down there what it knows from elsewhere.

## Agents without contents

On the level `structure` an agent gets events, causes, counts, sizes, places in code and names of browser APIs. Every text, body and value of
a page is replaced: `<24 characters, 5f3a9c01d2e4>`. That is enough to answer "which request holds, unchanged, what this script read from
storage" without knowing one word of either. The person chooses it in C1 under Agents, or starts the server with `c1 mcp --structure`; then
it holds whatever C1 allows. `src/without-contents.js` does it, at the gate every answer, error and step of a long task passes.

- **Nothing passes by default.** Everything in an object marked `untrusted_` is held back, with the names of its fields, because a page
  chooses the names of headers. Notes and names of other agents are held back too: they may quote a page.
- **C1's own sentences** often quote a page. Only pieces that stand in C1's source pass, the rest is replaced.
- **Digests** are HMACs with a key that stays in the data folder (`digest.key`). They are equal for equal texts in all recordings of this
  folder, and nobody can try out offline what a short text was. Texts under 8 characters get no digest, only their length.
  Notes, names and errors get none either: an agent can put a guess into them, and an equal digest would say that it is right.
- **No questions about contents.** Tools that show or search contents refuse, and so do arguments that name a text or a part of one.
  Otherwise an agent could spell out a value letter by letter.

What it does not hold back: lengths and sizes, which can tell a lot about a short list of possible texts; that two texts are equal; which
browser APIs a page used, and when; and whatever the agent reaches without C1. An agent that can also read files on this computer reads the
recordings themselves.

`test/without-contents.test.js` calls every verb on a visit full of planted words, and no word of that recording that C1's own source does
not contain may be in an answer.

## Names that agents share

`name` gives a function or a VM handler a name, with what it does, the evidence and who says so. `names` lists them, `check_name` says
whether somebody else's name is right. All agents and people of one data folder see the same ones.

- A name belongs to the SHA-256 of the script's text and a place in it, not to a recording (`src/known-names.js`). For a function that is
  its first and last character, for a handler the first character of the interpreter and the opcode.
- It stands behind `//` in the listings of `vm` and `payload`, as `named` in the list of opcodes, and as `known_as` beside every place in
  code in any answer. A `?` means that nobody else has agreed so far, or that somebody does not.
- What was agreed to is the name of that code. In another version of the code its state is `carried`, with a `?`, until it is named there.
- What a person says counts more than what agents say, and among agents the last name counts that nobody disputes. An agent cannot check
  its own name. `by` is what the agent calls itself, and nothing proves it: it keeps agents apart that work together, no more.
- Nothing is deleted. Earlier names are in the answer of `names`.
- The C1 page has no access to the tables of the tools. What a person names there the browser adds as a line to `C1 names.jsonl` in the
  profile, with `person: true` (`src/name-lines.js` has the form), and refuses the same order from an agent. Before every answer the tools
  take in new lines and write all names to `C1 names.json`, which the page reads. Every entry has a random `id`, so two data folders that
  use one profile end up with the same names. The code of a function is not in these files: a function that was named in the page keeps its
  name in this very script only.
- The words come from an agent that may have read a hostile page, so they are marked like text of a page (`untrusted_note`).

**The next version of a script.** A handler is known again by its formulas, without the names of places and numbers of opcodes
(`core/src/view/same_handlers.rs`). The name goes over only if at least 70 % of the smaller VM's handlers, and at least 5, are the same, if exactly one
handler in each version does this, and if it uses the same parts of the VM as the others say. Otherwise `opcodes` lists it under
`not_carried` with the reason. A function is known again when the same text of at least 40 letters stands exactly once in
the other script, or exactly one function there does the same with other names for its variables (`src/same-function.js`).
Functions whose variables have new names are not recognised yet.

## A decoded program in a bundle

`bundle` with `script` traces that script, decodes its VM, and puts the program into the file: address, opcode, operands and meaning of every
instruction, for each run. The bundle then has version 2, which an older C1 refuses. Where it was imported, `check_program` runs the script
again offline, decodes the VM there, and compares address, opcode and operands of every instruction. `same: true` therefore means: this is
what the interpreter really read on this computer too. The meaning of an instruction is our explanation and is not compared, because a newer
C1 can explain more. A program covers only what ran; code that never ran is not in it.

## What a recording cannot tell

An API is looked at closely for its first calls and only counted after that, long values are cut once their API has used up its share, and
records can be lost. So "the site never did this" is only as good as the recording. `src/blind-spots.js` lists what is missing:

| `what` | Meaning |
|---|---|
| `lost` | Processes whose numbers of calls are least numbers, with the reason |
| `counted` | APIs that were called and of which only the number of calls is known |
| `limited` | APIs of which some calls have a line and a value and the others are only counted |
| `cut` | Values of which only the beginning was recorded, with the longest |
| `wasm` | Calls between JavaScript and WebAssembly without their values, or modules without any recorded call |
| `removed` | Values and bodies that had to make room in memory |

- `blind_spots` gives the whole list with names, for a recording or one page, together with what `find` does not search and the known gaps.
  `overview` of a recording has it without the names.
- An empty answer of `find`, `events` and `ask` has `could_hide`: the rows that fit the kind of event, APIs with the text in their name first.
- `ask readers` lists under `only_counted` the APIs with that name whose calls were not all told, also when it found functions.
- A cut value says so in every answer: `(first 1024 of 90000 characters)`, and `cut` in the answer of `value`.
- The C1 page can use `blindSpots(session, { page })` as it is: rows with `what`, `n`, `note` and the names behind them.

It cannot name what the recorder does not know itself, such as reads of a list by its index before build 53. Those stand in `test/interfaces/known.js`.

## What was written to the console

`console` (`c1 console RECORDING [LEVEL] [--text T] [--script S]`) lists the lines of all pages, frames and workers with level, text, how often
they came and the line of code, and the errors nobody caught. `src/console-list.js` picks them, `src/console-lines.js` writes them as
developer tools do. The text is the site's and stands under `untrusted`. Level `gap` is lines that were only counted. `value` gives one
argument, `why` what led to the line, and `events` has them as the kind `console`. [RECORDING.md](RECORDING.md), "Console", has what is kept.

## Talking to an agent beside the page

`c1 chat` is the part of the Agent panel outside the page. It starts the Claude Code that the person has installed, once for a conversation,
and passes lines on. One JSON object a line goes in: `{"ask":"…"}` or `{"stop":true}`. These come out:

| `is` | With | Meaning |
|---|---|---|
| `ready` | `model` | It runs and has the tools of C1 |
| `part` | `text` | The next letters of the answer, while it is written |
| `said` | `pieces` | A finished part of the answer: `[{ text, point }]`, where `point` is `{ event }`, `{ script, line, column }`, `{ step }` or `{ page }` |
| `asks` | `tool`, `about` | A question to C1, cut after 300 characters |
| `waits` | `why` | Its server is busy and it tries again |
| `done` | `cost`, `ms`, `refused` | The answer is complete. `cost` is what Claude Code estimates in dollars, `refused` the tools it was not allowed to use |
| `stopped` | | The person stopped it. The next question goes on with the same conversation |
| `failed`, `refused` | `why` | It ended, or the line that came in was none |

- It gets the tools of C1 and nothing else: no files, no commands, no web, no other servers, and none of the person's settings, hooks or
  `CLAUDE.md` files. Without `--act` it also does not see the tools that change something.
- C1 never sees a key or a login. The program uses the one it has, and the conversation costs what it costs there.
- Everything in `pieces` is drawn as text. A page can put words into an agent's mouth, so no HTML, and addresses are not made into links.
- Checked with Claude Code 2.1.358 on an empty configuration: it takes these switches, connects to C1, has only our tools, and says that it is
  not signed in. A conversation with a model has not been tried.

## Marks on rows

`mark` puts a colour and a text of up to 1,000 letters on a request, a call or a script, and the person can do the same in C1. The marks stand
as `marks` beside that event or script in every answer about the recording, the person's first. `marks` lists them. A new mark replaces the
earlier one of an agent on that thing, but never the person's; one without colour and text takes it away. They travel in the same files as
names. A mark stays when the recording is saved: an event is known by its record and its time, a script by its text. A request has no record.
There kind, address and time decide, so a mark can move to an equal request in the same two milliseconds.

## Records

| Kind | Fields | Written |
|---|---|---|
| 66 `AgentDid` | `Name` what was done, `Value` its details as JSON, at most 4,000 characters, `Frame` the outermost frame of the tab, if there is one | by the browser, before it does what an agent asks |
| 67 `PageClosed` | `Frame` the outermost frame | when a tab is closed |

`AgentDid` is written for the commands that change something: `Page.navigate`, `Page.reload`, `Page.navigateToHistoryEntry`, `Page.close`,
`Page.bringToFront`, `Page.handleJavaScriptDialog`, `Input.*`, `Runtime.evaluate`, `Runtime.callFunctionOn`, `Target.createTarget`,
`Target.closeTarget`, for the orders `rules`, `continue`, `next` and `keep`, and for steps. `look` is left out, as it changes nothing. A mouse that only moves is left out, and so is what was
not allowed. The details of `rules` are the rules, those of `continue` and `next` are `{"process": "..."}`. Long texts in the details are cut and end in "…".

A step is what the agent's tool was asked, so that a person can follow along: `C1.order` with `step/{"tool": "why", "note": "event 812"}`
becomes `AgentDid` with the name `step`. Pages can write neither record.

## Connecting Claude from the C1 page

`c1-interface/connect.json` next to the browser holds `{"program": "C:\\...\\node.exe", "arguments": ["C:\\...\\src\\cli.js"]}`. The page
asks for `connect/check`, `connect/on` or `connect/off`; the browser runs the program with those arguments and `connect --check`, `connect` or
`disconnect`, without a window, and puts `{"doing": bool, "ok": bool, "text": "..."}` into `state` as `claude`. No agent can ask for this.

`program` needs its whole path. `ok` is whether the program ended with 0, `text` is what it wrote, at most 4,000 bytes. It has 60 seconds.
While one is running, another is not begun. `claude` is there from the first question on, and not in the `state` an agent gets.
The order `replay/...` runs the same program; see [STEPPING.md](STEPPING.md).

## The agent inside, with your own key

`c1 talk` is an agent that needs no other program: it asks the model you chose, runs the commands it wants, and goes on until your question
is answered. Build it once with `cargo build --release` in `service/`. So far it runs on Windows. In the browser it is the view **Chat** of the
C1 page: choose a provider, put in your key, ask. The row that is open goes along with a question, and the conversation stays until the browser
closes. Pages, private windows and agents from outside cannot read it or write into it.

```sh
c1 model add --provider anthropic --model claude-opus-5-6     # type or pipe the key, it is never an argument
c1 model add --provider ollama --model qwen3                  # a model on this computer, without a key
echo '{"ask":"What does this site read about me?"}' | c1 talk
```

- **Providers**: `anthropic`, `openai`, `openrouter`, `ollama`, `lmstudio`, or any other with `--format anthropic|openai --address <https://…>`.
  The provider is asked about the model first, which costs nothing, so a wrong key or name is seen at once.
- **The key** lies in the store of Windows, bound to the address it was given for. It goes there over HTTPS, or to this computer, and to no other
  address, also not after a redirect. `c1 model list` shows its last four characters.
- **It only reads**, unless `--act` lets it use the browser and write. What you decided in the browser about sites and secrets counts as for
  every other agent. What it reads of a page goes to the provider you chose.
- **Limits for one question**: `--steps 60`, `--tokens 2000000`, `--dollars 5`. Money is only counted where the price is known: for some models of
  Anthropic, for OpenRouter, which says it, and where `price` was given.

One JSON object a line goes in: `{"ask":"…"}`, `{"stop":true}`, `{"new":{"act":false}}` for a new conversation, `{"models":true}`,
`{"add":{"provider":"…","model":"…","key":"…"}}`, `{"choose":"…"}`, `{"remove":"…"}`. For speech: `{"voice":true,"language":"en"}`
asks how it stands,
`{"install_voice":true}` fetches what it needs, `{"listen":true,"microphone":"<id>"}` opens the microphone, `{"listen":false}` ends with the text
and `{"listen":"drop"}` without. These come out:

| `is` | With | Meaning |
|---|---|---|
| `began`, `new` | `act` | The program has started, or a new conversation has, and whether it may act |
| `asked` | `text` | The question, as it was taken |
| `ready` | `model` | The question is on its way |
| `thinks`, `part` | `text` | The next letters of its thinking, if the provider shows it, and of the answer |
| `said` | `pieces` | A finished part of the answer, as in the table above |
| `asks` | `id`, `tool`, `about` | It runs a command, with its input cut after 300 characters |
| `got` | `id`, `ok`, `letters`, `ms`, `why` | The command is done, or why it was refused |
| `waits` | `why`, `seconds` | The provider is busy or the line broke. It asks again, and what was written of this answer so far does not count |
| `done`, `limit`, `stopped`, `failed` | `steps`, `read`, `cached`, `written`, `cost`, `ms`, `why` | The end. Tokens are counted for the question. After a limit, the next question goes on |
| `voice` | `state`, `percent`, `size`, `why` | Speech is `missing`, `loading`, `ready` or `busy` |
| `devices` | `microphones`, `output` | What is connected, each with `id`, `name` and `kind`: `headset`, `headphones`, `microphone`, … Again after a change |
| `languages` | `languages` | The short names of those that can be spoken, such as `en` or `zh-Hans`. Again with every `voice` |
| `hears`, `heard` | `level`, `text` | How loud it is, 0 to 100, twenty times in a second, and what was said |
| `models`, `refused` | `models`, `providers`, `why` | The list after a change, or what was wrong with a line |

**Speech** becomes text on this computer. [TinyASR](https://github.com/dkaraush/tinyasr) writes along while you speak, in 76 languages and ways of
writing them. It is part of the program `speech/`, which runs only while you speak and needs about 100 MB of memory. The model of the chosen language,
32 to 42 MB, is fetched once, when you agree, and is used only if its SHA-256 is right. It lies in `voice` of the store. The sound stays in memory and is
gone afterwards. In English, words of this field such as "opcode" or "Turnstile" are expected. Build it once with `cargo build --release` in `speech/`,
which puts `speech.exe` beside the service.

Commands that only read run side by side. A call that was cut off, is no JSON or names a command that is not allowed never runs. Tested with a
made-up provider in both formats; a conversation with a real model has not been tried yet.

## Agents from outside, over HTTP

`c1 serve` answers many agents with one program, so each question is quick and a second agent costs no second program. It listens only on
127.0.0.1, port 7337 or `--port`, and only while it runs. Build it once with `cargo build --release` in `service/`.

| | |
|---|---|
| `c1 serve key add <name>` | makes the key of an agent and shows it once. Only its SHA-256 is kept, in `agents.json` of the store |
| `c1 serve key remove <name>` | takes it back, at once |
| `GET /v1` | all commands with what they take, as JSON Schema |
| `POST /v1/<command>` | asks one: the input is a JSON object. Commands that MCP lists under `more` and `change` have an address as well |
| `POST /mcp` | MCP over HTTP (Streamable HTTP) for clients that connect to an address |

```sh
curl http://127.0.0.1:7337/v1/events -H "Authorization: Bearer $KEY" -d '{"recording":"live","kind":"send"}'
```

An error is `{"error":{"code":"…","message":"…"}}`. A question that takes longer than 20 seconds answers `unfinished` and how far it is, and the
same question asked again waits for the rest. Requests with `Origin` or `Sec-Fetch-Site` come from a page and are refused, and so is every
`Host` but this address. The rights the person gave in the browser count for all agents here. Rights for each agent come next.
