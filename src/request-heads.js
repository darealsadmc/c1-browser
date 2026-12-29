// The headers of one request and of each redirect after it. The debugging interface tells them twice: as the page
// process knows them, and as they went over the network, in events of their own that may come earlier or later. Which
// belong together is only told by their order, so an answer that the browser made up itself must not take part in it.

const REDIRECT = 307;
const NOT_MODIFIED = 304;
const isCookie = (name) => name.toLowerCase() === 'set-cookie';
const withoutHash = (url) => url.split('#')[0];

const locationOf = (headers) => Object.entries(headers).find(([name]) => name.toLowerCase() === 'location')?.[1];
/** Names that make the browser ask for a page again by itself: it lacked something this answer calls critical. */
export const isCritical = (name) => /^critical-(ch|origin-trial)$/i.test(name);

// ThrottlingURLLoader::StartNow() writes such an answer: a 307 to the same address and nothing else in it.
const isMadeRestart = (url, status, headers) =>
  status === REDIRECT &&
  Object.keys(headers).length === 1 &&
  withoutHash(locationOf(headers) ?? '') === withoutHash(url);

/**
 * Whether a saved answer is no answer of a server but the mark that the browser asked again. Older captures have the
 * headers of the first real answer there, which names what was critical and leads nowhere.
 */
export function isRestart({ url, status, resp_headers: text, error }) {
  const headers = JSON.parse(text ?? '{}');
  const isAskedFor = !locationOf(headers) && Object.keys(headers).some(isCritical);
  // A watched session has that first answer itself, which the browser broke off.
  if (status !== REDIRECT) return isAskedFor && !!error;
  return isAskedFor || isMadeRestart(url, status, headers);
}

// Older captures saved the few headers of a 304 with an answer that the cache gave. A capture begins with an empty
// cache, so the same body came before, with all its headers.
const hasType = ({ resp_headers: text }) => /"content-type":/i.test(text ?? '');
export const isShort = (row, earlier) =>
  row.status === 200 &&
  !hasType(row) &&
  earlier.some((r) => r.url === row.url && r.resp_body === row.resp_body && hasType(r));

export class RequestHeads {
  #hops = []; // { url, sent, head }: what was asked, and { status, headers, isFromNetwork } once it is known
  #sent = [];
  #got = [];

  ask(url, headers) {
    this.#hops.push({ url, sent: headers });
  }
  /** The answer to the last request. `isFromNetwork`: the headers as they came over the network are told too. */
  answer({ status, headers }, isFromNetwork) {
    this.#hops.at(-1).head = { status, headers, isFromNetwork };
  }
  /** Headers from the network. */
  addSent(headers) {
    this.#sent.push(headers);
  }
  addGot(headers, status) {
    this.#got.push({ headers, status });
  }

  /** For each request { sent, got }, as far as it is known now. */
  all() {
    let next = 0;
    return this.#hops.map(({ url, sent, head }) => {
      const isMade = head && isMadeRestart(url, head.status, head.headers);
      // Before a restart there was a real answer, and both of its events come. Other answers of the browser have none.
      const n = !head || head.isFromNetwork || isMade ? next++ : undefined;
      return { sent: this.#sent[n] ?? sent, got: isMade ? head.headers : gotOf(head, this.#got[n]) };
    });
  }
}

function gotOf(head, real) {
  if (!head || !real) return real?.headers ?? head?.headers;
  // The cache answered, and the server only said that it still may.
  if (real.status !== NOT_MODIFIED || head.status === NOT_MODIFIED) return real.headers;
  const cookies = Object.entries(real.headers).filter(([name]) => isCookie(name));
  return { ...head.headers, ...Object.fromEntries(cookies) };
}
