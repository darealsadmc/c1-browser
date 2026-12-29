// An agent that has read text of a page may have been talked into something by it. From then on it opens another site
// only after the person said yes, because an address can carry away what the agent knows. docs/AGENTS.md has the rule.
import { covers } from './sites.js';

/** Verbs that open an address, whatever the rights in C1 are. */
const OPENS = new Set(['go', 'capture', 'watch', 'blame']);
// Their answers hold nothing a page wrote that could be an instruction: names of sites, and what the agent asked for.
const HARMLESS = new Set(['start', 'recipe', 'capture']);
const SHOWN = 300; // Letters of an address in the question

const isPage = (x) =>
  !!x &&
  typeof x === 'object' &&
  ((typeof x.source === 'string' && x.source.startsWith('untrusted')) || Object.values(x).some(isPage));

export class Caution {
  #hasRead = false;
  #known = new Set(); // Sites it opened before it read anything, or that the person allowed
  #refused = new Set();

  /** After every answer that is given to the agent. */
  heard(name, answer) {
    if (HARMLESS.has(name)) return;
    this.#hasRead ||= !!answer?.picture || isPage(answer);
  }

  /**
   * Before a verb runs. `isFine(host, url)`: the person opened or allowed it already. `ask(question)` gives true,
   * false, or undefined when nobody could be asked.
   */
  async before(name, { url: text }, { isFine, ask }) {
    const url = OPENS.has(name) ? URL.parse(text) : null;
    if (!url || !/^https?:$/.test(url.protocol)) return; // The verb says what is wrong with it.
    const { host } = url;
    if (!this.#hasRead) {
      this.#known.add(host);
      return;
    }
    if (this.#known.has(host) || (await isFine(host, url.href))) return;
    const no = `The person does not want ${host} to be opened. Do not look for another way`;
    if (this.#refused.has(host)) throw new Error(no);
    const answer = await ask({ host, message: questionAbout(url) });
    if (answer === undefined) {
      throw new Error(
        `Not opened: you have read text of web pages, and ${host} is new. Ask the person. They can open it themselves, add it to the allowed sites in C1 under Agents, or start this server with --any-site`,
      );
    }
    if (!answer) {
      this.#refused.add(host);
      throw new Error(no);
    }
    this.#known.add(host);
  }
}

// Without http:// in front, so that no client makes a link of it.
function questionAbout({ host, pathname, search, hash }) {
  const rest = `${pathname}${search}${hash}`;
  const shown = rest.length > SHOWN ? `${rest.slice(0, SHOWN)}… (${rest.length} characters)` : rest;
  return `The agent wants to open a new site: ${host}\nAddress: ${host}${shown}\nIt has read text of web pages before, and a page can try to talk it into this. An address can also carry away what the agent knows. Allow ${host} for this conversation?`;
}

/** Whether the person has allowed a site by name, or opened exactly this address in the recording. */
export const allowedBefore = (rights, pages) => (host, url) =>
  covers(rights.sites, host) || pages().some((p) => URL.parse(p.url)?.href === url);
