// Which answer of a server set a cookie. The browser tells what became of each cookie. Since build 53 it says the
// number of the request too. A server can send a request on and set a cookie each time, so which of its answers it was
// is looked for here. Older recordings have the number only when the page itself asked for something: not for the page,
// a frame or a move to another address. There the address, the name and the time decide among all answers.
const KEPT = 1000;
const LATER = 60000; // An answer can be told late when the computer is busy
const EARLIER = 1000;
const plain = (url) => (url ?? '').split('#')[0];

export class CookieAnswers {
  #open = new Map(); // Request of the network service -> its address now, and how often it was sent on
  #set = [];

  feed({ kind, time, fields: f }) {
    if (kind === 'NetworkEnd') this.#open.delete(f.task);
    if (kind === 'NetworkRequest' && f.url !== undefined) {
      const hop = (this.#open.get(f.task)?.hop ?? -1) + 1;
      this.#open.set(f.task, { url: plain(f.url), hop });
    }
    const about = this.#open.get(f.task);
    if (kind !== 'NetworkResponse' || !about || !f.headers) return;
    const names = [...f.headers.matchAll(/^set-cookie: *([^=;\n]*?) *(?:[=;]|$)/gim)].map((m) => m[1]);
    if (!names.length) return;
    this.#set.push({ ...about, task: f.task, answer: `${f.task}:${about.hop}`, names: new Set(names), at: time / 1e6 });
    if (this.#set.length > KEPT) this.#set.shift();
  }

  // The number of the answer, "task:hop", or undefined when none of them set this cookie at this address and time.
  // `task`: the request, when the browser said it.
  find(url, name, at, task) {
    const isIt = (a) => (task === undefined ? a.at > at - LATER && a.at < at + EARLIER : a.task === task);
    const all = this.#set.filter((a) => a.url === plain(url) && a.names.has(name) && isIt(a));
    const near = (a) => Math.abs(a.at - at);
    return all.reduce((best, a) => (best && near(best) <= near(a) ? best : a), undefined)?.answer;
  }
}

// Why the request of a cookie is not named. `unsure` is what is not known: which request, or even who wrote it.
export const whoSet = (unsure) =>
  unsure === 'writer'
    ? 'not known: no answer of this address in the recording set it, and no recorded script wrote it'
    : 'a server set it; its request is not known';
