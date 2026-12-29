// Asks the person at the other end of an MCP connection, in the client's own dialog. A model cannot answer there. The
// protocol of July 2026 has the client call again with the answer; in older ones the server sends a request of its own.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const META = 'io.modelcontextprotocol/';
const LASTS = 15 * 60_000; // Milliseconds in which an answer counts
const NOTHING = { type: 'object', properties: {} }; // A form without fields is a yes or no.

const canAsk = (capabilities) => {
  const { elicitation } = capabilities ?? {};
  return !!elicitation && (!!elicitation.form || !elicitation.url);
};

/** The call ends here. `result` tells the client what to ask before it calls again. */
export class NotYetAsked extends Error {
  constructor(result) {
    super('The person has to be asked first');
    this.result = result;
  }
}

export class Questions {
  #send;
  #stateless;
  #isAgreed = false;
  #waiting = new Map(); // id -> resolve
  #count = 0;
  #key = randomBytes(32);
  constructor(send, stateless) {
    this.#send = send;
    this.#stateless = stateless;
  }
  /** What a client of an older protocol said it can do. */
  agreed(capabilities) {
    this.#isAgreed = canAsk(capabilities);
  }

  // Says for which site and until when an answer counts. It goes through the client, so it is signed.
  #sign(host, until) {
    return `${until}.${createHmac('sha256', this.#key).update(`${until} ${host}`).digest('hex')}`;
  }
  #isOurs(state, host) {
    const until = Number(/^(\d{13,15})\.[0-9a-f]{64}$/.exec(state)?.[1]);
    if (!(until > Date.now())) return false;
    return timingSafeEqual(Buffer.from(state), Buffer.from(this.#sign(host, until)));
  }

  /** What call() in verbs.js asks with, for one tools/call. */
  asker({ _meta: meta, inputResponses, requestState }) {
    const params = (message) => ({ mode: 'form', message, requestedSchema: NOTHING });
    if (meta?.[`${META}protocolVersion`] !== this.#stateless) {
      return async ({ message }) => {
        if (!this.#isAgreed) return undefined;
        const id = `c1-${++this.#count}`;
        const answer = new Promise((resolve) => {
          this.#waiting.set(id, resolve);
        });
        this.#send({ id, method: 'elicitation/create', params: params(message) });
        return meant(await answer);
      };
    }
    return async ({ host, message }) => {
      if (!canAsk(meta[`${META}clientCapabilities`])) return undefined;
      const given = inputResponses?.site;
      if (given && this.#isOurs(requestState, host)) return meant(given);
      throw new NotYetAsked({
        resultType: 'input_required',
        inputRequests: { site: { method: 'elicitation/create', params: params(message) } },
        requestState: this.#sign(host, Date.now() + LASTS),
      });
    };
  }

  /** Whether this message is the answer to a question. */
  answered({ id, method, result }) {
    const resolve = method === undefined && this.#waiting.get(id);
    if (!resolve) return false;
    this.#waiting.delete(id);
    resolve(result);
    return true;
  }
  /** Nobody will answer any more. */
  end() {
    for (const resolve of this.#waiting.values()) resolve(undefined);
    this.#waiting.clear();
  }
}
// Closing the dialog says neither yes nor no.
const meant = (answer) => ({ accept: true, decline: false })[answer?.action];
