// What `c1` prints when nobody told it what to do.
import { VIEWS } from './slice.js';

export const HELP = `c1 - web reverse-engineering harness

  capture <url> [--n 3] [--label name] [--manual] [--headless] [--shields] [--arg=--flag ...]
  capture <url> --functions   also count how often each function runs, for "code"
  capture <url> --quiet    the same without a debugging interface, so a page has nothing to notice
  browse [url]             everyday browsing with its own profile; everything is recorded, the oldest goes first
  recordings               what everyday browsing has recorded
  import <recording>       turn one of them, or a bundle, into a saved session
  bundle <recording> [--script N]
                           one file that can be replayed on another computer, with cookies and all; with a script also
                           the decoded program of its VM
  check-program <id> [script]
                           after an import: run the script again here and compare its VM with that program
  share <recording> <file> [--hide <text> ...] [--keep <script> ...]
                           a copy to give away: which code ran and what it called, without what anybody typed, got or stored
  live [url] [--no-open]   browse, and watch what every site runs, takes, sends and stores (saved)
  open <id>                a saved session on the same screen
  watch <url> [--seconds 15]   the same without a screen; prints an overview
  blame <url> [--runs 2] [--seconds 5] [--headless]
                           is it the site or is it us? The page in plain Brave and in C1, and what differs
  overview <id>            what a watched session did, page by page
  events <id> [run|take|send|store|message] [text]
  why <event>              the chain of causes behind one event
  value <event> [argument] the exact value a script got or gave
  source <event> [caller]  the code that did it
  scripts <id> [kind]      all code of a watched session, also code made while running
  request <recording> <event>           one request with its headers
  body <recording> <event> [answer|sent]   what it got or sent
                           overview, events, why, value, source, scripts and sensors take a recording too: c1 why live 12
  page <id> [page]         the text of a page as a person sees it, and apart from it what is hidden
  ls                       list captures and watched sessions
  identity <recording> [--page 1]
                           what pages and servers were told about the computer, and which of it cannot all be true
  sensors <id>             which mouse, touch, key and motion data the pages sample
  browser                  the C1 browser that is open now: is it recording, which pages, what failed
  news [recording] [--since <event>]    what is new, by default in the open browser
  follow <recording> [event] [--page 1] [--against <recording>]
                           where the things a page read went, what a request holds and what packed it, and what is new since the last visit
  find <recording> <text> [--kind code|readings|requests|messages|cookies|wasm_calls] [--exact]
                           every place that touched a value or a name
  ask <recording> first <text>          what first had this value, and why
  ask <recording> readers <api>         which functions used an API, and which code only names it
  ask <recording> between <from> <to>   what happened between two events, or two times such as 1200ms
  console <recording> [error] [--text T] [--script S]  what pages wrote to the console, and errors nobody caught
  blind-spots <recording> [--page 1]    what the recording cannot tell: calls only counted, values cut, records lost
  slice <recording> <view> [--from ms --to ms] [--from-b ms --to-b ms] [--against <recording>] [--page 1]
                           exact rows as JSON Lines, or with a second stretch or recording what differs; the same
                           question always gives the same bytes. Views: ${Object.keys(VIEWS).join(', ')}
  show <id>                requests, scripts and gaps of one instance
  cat <hash>               write a stored body to stdout
  search <text>            find text in URLs, headers, bodies, scripts, frames and events
  diff <A> [B] [--all]     A and B are labels or comma-separated ids
  vm <session>:<script>|<trace> [summary|opcodes|listing|code|tests|values|state|value|origin|uses|sent] [--against <trace>|last|here|N] [--step N] [--slot registers[3]] [--as '#17=stack'] [--run 1] [--opcode 7] [--dispatcher 1] [--fetch 91.14] [--layer 2] [--more-ways]
                           the VM in a trace of V8's steps: its opcodes, its program as code, and how far each formula
                           was tested on a second trace. A script of a session is replayed offline, a .js file is run
                           in the V8 test program
  compare_code <old> <new> [--show changes|all|code] [--out FILE] [--after N] [--limit N]
                           two versions of a script: which functions changed, and the new one with the old names
  vm <session>:<script>|<script.js> --keep FILE
                           the recording of that run with every step, for the VM view of the C1 page
  deobfuscate <session>:<script>|<script.js> [--out FILE [--map FILE]] [--places] [--place LINE:COLUMN] [--only-script]
                           [--after N] [--limit N]
                           the script made readable: texts decoded, constants and conditions worked out, shuffled blocks
                           in order again. It runs once, offline, to learn which functions decode
  check-readable <session>:<script>|<script.js> [file] [--call 'run(5)' ...] [--only-script] [--seconds N]
                           runs a script and its readable form, or the one in the file, apart from everything with the
                           same made-up browser, and compares what both ask it, give it, throw and leave behind
  wasm <session>:<script>|<module.wasm> [summary|functions|code|graph|calls|compare|check|run] [function] [--out FILE] [--against <module>] [--after N] [--limit N]
                           a WebAssembly module: known hashes, functions as JavaScript that runs, who calls whom, what
                           changed in another build. run calls one function alone, as an experiment: --arg 5000 --arg 3
                           [--memory 5000=text:abc] [--first 'malloc(16)'] [--answer env.now=5] [--start] [--steps N] [--pages N] [--seconds N]
  ghidra <recording>       the programs in a recording: WebAssembly, and answers that are PE, ELF, Mach-O, DEX or Java
  ghidra <session>:<script>|<module.wasm>|<recording> [request]
                           a folder for Ghidra with one of them, and with what C1 knows about a WebAssembly module
  compare <A> <B>          two recordings side by side: what one reads, asks for, stores and runs that the other does not
  code <id> [script] [function] [--show ran|never|all]
                           which functions ran and which never did, for a session made with --functions
  test <id> <api> <value> <changes|same|contains|lacks> [where] [--text T] [--note 3] [--replays N]
                           change one answer in a replay and see whether what you expect comes true
  calls <id> [api]         what a recorded page asked the browser, call by call
  go <recording> --at P:S:N  replay up to that call in a window; the C1 page starts this for "Replay to here"
  what-if <id> <api> <value> [call] [--replays N]
                           change one answer in a replay and list everything that comes out differently;
                           2 replays, or up to 8 when a changed value was encrypted, stored or drawn
  trace <id> <script> [calls|calls+natives|program|wasm] [--from N --to N] [--fetch S.O] [--all]
                           rerun offline and count exactly which functions of a script, and of what it made with
                           eval and the like, called which; --all watches every script
  taint <id> <script> [to] [--from N --to N] [--all]
                           which readings are in each part of what a script handed to the browser
  try <id:script> [file]   replay with other code in the place of one script, by default the deobfuscated one, and compare
                           what the page sends with the recording
  extract <recording> [event] [field] [--show code|file|steps] [--step N] [--message N] [--script N] [--out F]
                           the code that made a request or one field of it, as a small script that ran and gave the same
  payload <recording> [event] [field] [--script N]
                           each field of a request, also inside base64: its readings, who read them and who put it there
  rebuild <recording> [event] [field] [--script N]
                           calculates a request again from its recorded readings and compares every byte: calculated,
                           constant, taken over from the trace or unclear, field by field. A check of this recording:
                           it takes no other values, sends nothing and gives the comparison, not a body
  prove <A> <B> [--kinds 'x=u32, r[3]=u8'] [--solver] [--seconds 10]
                           whether two formulas give the same: proven, refuted with an input, tested on so many, or open
  simplify <formula> [--kinds K] [--solver] [--seconds 10]
                           a shorter formula for mixed bit arithmetic, made only of steps that were proven
  replay <id> [--n 2]      rerun offline: the same network answers and, in our browser, the same answers from every API

  note <target> <text> [--ref request:12 ...]   add a finding to a target's notebook
  notebook [target]        read a notebook, or list them all, and whether each entry is a suggestion, tested or confirmed
  confirm <note> [--not]   you looked at it and agree, or not

  repl                     interactive console: capture(url, 20), diff(a, b), replay(id)
  mcp                      serve the same verbs to a model over stdio
      --structure          only structure, counts and digests; every text, body and value is held back
      --any-site           do not ask before it opens a new site after it has read text of a page
  serve [--port 7337]      serve them to many agents at once over HTTP, on this computer alone: POST /v1/<command> and /mcp
  serve key add <name>     make the key of an agent, which is shown once; "serve key remove <name>" and "serve key list"
  model add --provider anthropic|openai|openrouter|ollama|lmstudio --model <name>
                           choose the model of the agent inside. The key is read from standard input and kept in the store of Windows.
                           Any other provider: --format anthropic|openai --address <https://...>. Also --name and --effort
  model list               the models that were added; "model choose <name>" and "model remove <name>"
  talk [--act]             talk to that model, one JSON line for each question and each part of an answer. It only reads, unless
                           --act lets it use the browser and write. For one question: --steps 60, --tokens 2000000, --dollars 5
  chat [--act]             talk to your own Claude Code about C1, one JSON line for each question and each part of an answer;
                           for a panel beside the page. It only reads, unless --act lets it use the browser and write notes
  connect                  give Claude Code and the Claude desktop app this server; disconnect takes it away again

  <recording> is "live" for the C1 browser that is open now, the number of a saved session, a name from "recordings", or a
  path to a .c1rec file or a folder of them. C1_PROFILE names the profile of the open browser, if it is not data\\profile.

  --help                   this text, or with a command only its own lines
  --plain                  short sentences for a person; by default everything a page wrote is marked, so a model can tell it apart
  --data <dir>             store location (default: data beside this tool)`;

const FIRST = /^ {2}(?=[a-z])/;

/** The lines about one command: its own, or those that name it when it has none, as `disconnect`. */
export function helpOf(command) {
  const blocks = [];
  for (const line of HELP.split('\n')) {
    if (FIRST.test(line)) blocks.push([line]);
    else if (/^ {3}/.test(line)) blocks.at(-1)?.push(line);
  }
  const own = blocks.filter(([line]) => line.trim().split(' ')[0] === command);
  const named = blocks.filter((lines) => new RegExp(`\\b${command}\\b`).test(lines.join('\n')));
  return (own.length ? own : named).flat().join('\n');
}
