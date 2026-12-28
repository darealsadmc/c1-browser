# Agents: what the browser and the tools agree on

The engine keeps the rights and writes down what an agent did. The tools (`src/`) and the C1 page (`interface/`) only show and ask.

## Rights

`C1 agents.json` in the profile, written by the browser, and the same object as `agents` in `chrome://c1/state` (there with `connected`):

    {"level": "off" | "read" | "ask" | "act", "sites": ["shop.example"], "hidden": ["bank.example"], "pipe": "\\\\.\\pipe\\c1-..."}

- `sites`: where an agent may act on `ask`. `hidden`: what an agent never sees, on every level. A name also covers the names under it:
  `example.com` covers `www.example.com`. A port is part of a name only when it is written.
- The pipe is there on every level but `off`. On `read` it takes only `C1.order` with `state` and `step/...`; everything else is refused.
- On `ask` the browser itself refuses other sites: a tab can be used when its site is in `sites`, or when a person opened that site. A person
  opened it when the document was opened in a tab that no agent was attached to.
- `Page.navigate` and `Target.createTarget` with an address that is not http, https or about:blank are refused before they reach Chromium.
  So is an address on a hidden site, and on `ask` one that is not allowed.
- An agent loses a tab that goes to a hidden site, or on `ask` to one that is not allowed.
- When rights become narrower, every connection ends. An agent connects again and gets the new ones.

## Records

| Kind | Fields | Written |
|---|---|---|
| 66 `AgentDid` | `Name` what was done, `Value` its details as JSON, at most 4,000 characters, `Frame` the outermost frame of the tab, if there is one | by the browser, before it does what an agent asks |
| 67 `PageClosed` | `Frame` the outermost frame | when a tab is closed |

`AgentDid` is written for the commands that change something: `Page.navigate`, `Page.reload`, `Page.navigateToHistoryEntry`, `Page.close`,
`Page.bringToFront`, `Page.handleJavaScriptDialog`, `Input.*`, `Runtime.evaluate`, `Runtime.callFunctionOn`, `Target.createTarget`,
`Target.closeTarget`, for the orders `rules`, `continue` and `keep`, and for steps. A mouse that only moves is left out.

A step is what the agent's tool was asked, so that a person can follow along: `C1.order` with `step/{"tool": "why", "note": "event 812"}`
becomes `AgentDid` with the name `step`. Pages can write neither record.

## Connecting Claude from the C1 page

`c1-interface/connect.json` next to the browser holds `{"program": "C:\\...\\node.exe", "arguments": ["C:\\...\\src\\cli.js"]}`. The page
asks for `connect/check`, `connect/on` or `connect/off`; the browser runs the program with those arguments and `connect --check`, `connect` or
`disconnect`, without a window, and puts `{"doing": bool, "ok": bool, "text": "..."}` into `state` as `claude`. No agent can ask for this.
