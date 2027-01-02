# The browser for agents: the design

Decided on 2027-01-02. The browser is built for agents first: any model can use it, reach everything a person can see or do and more, and get
it at once. What agents can do today stands in [AGENTS.md](AGENTS.md).

Built so far, in `service/`: HTTP with a key for each agent, `POST /v1/<command>`, MCP at `/mcp`, the filters of the page in Rust, and the agent
inside with `c1 talk`, still without its panel. All commands are still answered by one Node program behind it. An overview of a small recording takes 7 to 29 ms that way instead of 0.9 to 1.7 s.

## Where we start

Measured on 2027-01-02 with a small recording (522 events) and a large one (100,000 events), on a computer that did other things as well.

| What an agent meets today | Measured |
|---|---|
| Every command and every agent starts a program of its own | 0.9 to 1.7 s for most questions, 610 MB for each agent on the large recording |
| Secrets of all saved sessions are read at each start | 95 ms for each session |
| A saved recording is read again for each question, one question at a time | 0.7 s for `overview`, and a question of 3 ms waited 3.8 s behind `follow` |
| Nothing tells an agent that something happened | it asks `news` again and again, 0.33 to 0.47 s each |
| The list of tools goes into every conversation | 52 tools, 41,168 characters |
| Requests can not be filtered as in the page | 50 events are 12,722 characters |
| Only on this computer, over MCP or a smaller command line | 19 tools are missing on the command line |
| No proxy, and no session of its own | can not be asked for |

## One service, one table of commands

A program in Rust, the service, runs while the browser or an agent needs it. It holds the recordings, answers the questions and talks to the
open browser. The agent inside, agents from outside, the command line and the page all ask it.

Every command stands once in a table: its name, what it takes, what it gives, what it does outside (nothing, starts a browser, loads a
page, acts in a page), and which right it needs. Everything else is made from the table: the tools for MCP, the addresses for HTTP, the
description for other programs, the command line and its help. A test compares the table with the views and actions of the page and
fails when a person can do something that an agent can not.

| Way in | For whom |
|---|---|
| The agent inside | Somebody who has a key for a model and wants to begin at once |
| MCP over standard input | Claude Code, Claude for the desktop and others that start a program. It only passes on to the service. |
| MCP over HTTP | Agents that connect to an address |
| `POST /v1/<command>` with JSON | Any language, any model with functions, scripts |
| `c1 <command>` | People and agents with a shell |

## The agent inside

Choose a provider, put in a key, choose a model, and ask. No other program is needed.

- **Two formats cover the models**: the one of Anthropic, and the one of OpenAI, which OpenRouter, Ollama, LM Studio and most others speak too.
  For another one the address is put in by hand. A model on this computer needs no key.
- **The key lies in the store of Windows.** The page shows only its last four characters. It is never in a recording, an answer, a log or a
  file that is given away, and it is sent to no address but the one it was given for.
- **The loop is ours, in Rust**: ask the model, run the commands it calls, several at once where they only read, and go on until the question
  is answered. Work that is thought through needs room: the investigation below holds it, so a long conversation can be shortened without loss.
- **What is seen**: each step as it happens, the thinking if the provider gives it, tokens and cost, and a stop that works at once.
- **Limits** for steps, tokens and money, set by the person. After an error of the provider it waits and tries again; a call that was cut
  off is never run with what is left of it.
- What a page wrote goes to the chosen provider when the agent reads it. That is said once, where the key is put in.

Agents from outside bring their own model, over MCP or HTTP, and no key is needed here.

## At once

- **Recordings stay open**, with an index over events, requests, scripts and texts. A question does not begin with reading the file.
- **Questions run side by side.** A long one does not hold up a short one.
- **Secrets are learned once**, when a recording is saved, and not at each start.
- **Filters are those of the page**: `host:`, `status:4xx`, `kind:`, `down:>10k`, `-type:font`, `/pattern/`. A word that is no filter is refused
  and never taken for a text that gives 0.
- **Work is done ahead** when the computer is idle: the VM of a script that was just recorded is looked for before somebody asks.

Goals, measured in the tests: 100 ms for a question on an open recording with 100,000 events, 200 ms for the first answer to a new agent,
and less than 50 MB more for a second agent.

## Long work and waiting

A command that takes longer than a second gives a number, what it has so far and how far it is. The number can be asked, waited for and
stopped, also by another agent. What starts a browser says so before it is called.

`wait` takes a condition and returns when it holds or the time is over: a request to a host, a script made while running, a stop reached,
work finished. Over HTTP the same comes as a stream. Notifications of MCP come after that, since many clients do not show them to the model.

## Answers made for a model

- Whole rows, how many are left, and a handle to read on or to search in the rest. Nothing is cut inside of a row.
- Long addresses stand once in the answer and the rows name them by a short number. That page text is not to be trusted is said once for
  each answer and by the field, not in each value.
- Errors have a code, what is wrong, the nearest right name and the next step.
- A first list of about 12 tools. The others are found with `more`, by what one wants to do.
- The service counts for each command its characters, its time and repeated calls, without contents, and shows that to the person.

## Room to think

An **investigation** holds a question, what is open, what was found with its evidence, what was tried in vain, and the last step. It is a view
of the notebook and no second store.

- `start` gives it in at most 2,000 characters. A new conversation, or another model, goes on from there.
- If an agent ends without a word, the service writes the last step itself from the commands it has seen, without a model.
- Evidence is checked without a model: a quote has to stand in the event word for word, and a claim is tried in a replay.
- What was tried in vain says what it covered and with which version, so that nobody takes "not found" for "not there".
- Several agents can work on one investigation, each on an open question of its own.

## Who may do what

Each agent has a key with a name. The person sets for it what it may do, on which sites and until when, and can take it back. Reading a
recording is always free. Between "only read" and "ask me each time" there is **free**: for this job, on these sites or on all, the agent
works without a question. One press of the person gives it, and it lasts as long as they said, also after a new start.

What stays also then: text of a page never becomes an instruction, an agent can not change its own rights, private windows are not shown,
and passwords, payments and checks for robots are left to the person. No tokens are made for another identity.

The service listens only on this computer, and not at all over HTTP until the person turns it on. Any page can send requests to this
computer, so each one needs the key, and `Host` and `Origin` are checked. Attacks by a page are among the tests before it can be turned on.

## Network

A proxy has a name. Its address and password are given by the person and lie in the store of Windows. An agent names the proxy for a visit
or a job and never sees the password, and the recording says which name was used. If the proxy fails, nothing goes out past it. Tests cover
WebRTC, QUIC, name lookups and service workers. A replay uses no network, with or without a proxy.

First for visits in a browser of their own, then in C++ for each tab with storage of its own.

## Order

Each step is used by agents as soon as it is done, and ends with a push.

1. **The service**: table of commands, MCP, HTTP, keys; the questions about recordings with filters, in Rust; numbers for long work; counting.
2. **The agent inside**, with a key of one's own, waiting, answers with handles, and the short list of tools.
3. **Investigations**, checked quotes, the same investigation for several agents.
4. **Free work** for a job, proxies for visits.
5. **Everything else**: what acts in the browser, and the page as a client of the service. The test for completeness is then on.
6. Proxy and storage for each tab.

Commands that are still JavaScript run in one Node program behind the service until their turn. So agents lose nothing on the way, and a
command counts as moved when it gives the same answers in Rust.

Done is measured, not said: the same tasks on our own VMs and pages, by the same model, with this browser and with the usual tools.

## What speaks against it

| Contradiction | Outcome |
|---|---|
| Everything for the agent, but a page can give orders to an agent that reads it | The person can give free work. Page text stays marked, and rights can not be changed by an agent |
| HTTP is easier for everybody, also for an attacker | Off until turned on, a key for each agent, attacks as tests |
| A key of one's own, but each provider has its peculiarities | Two formats and an address. No failover and no list of providers that has to be kept up |
| A short list of tools saves room, but a model does not look for what it does not see | About 12, chosen by what was really called, tried with a small model as well |
| The core takes no crates from outside, but the service needs SQLite and HTTPS | The core stays without. The service may use one library for each of the two. Windows does HTTPS itself, so that one is not needed yet |
| A service in the background uses memory | It ends by itself when nobody needs it, and closes recordings that are not asked about |
