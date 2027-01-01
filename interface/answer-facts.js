// What the lists say of an answer. Its headers stay in the worker: those of all requests are too much for the page.
import { contentOf } from './request-kinds.js';

const MOST = 200; // Letters of a header in a column

const headerOf = (headers, name) => headers?.find(([k]) => k.toLowerCase() === name)?.[1];

// What the headers say about an answer with an error after it. That is not the reason, which is recorded nowhere.
function beside({ error, status, headers, sentHeaders }) {
  const [mode, site] = ['sec-fetch-mode', 'sec-fetch-site'].map((name) => headerOf(sentHeaders, name));
  if (!error || !status || mode !== 'cors' || !site || site === 'same-origin') return undefined;
  const allowed = headerOf(headers, 'access-control-allow-origin');
  const answer = allowed === undefined ? 'no access-control-allow-origin' : `access-control-allow-origin: ${allowed}`;
  return `sec-fetch-mode: cors, sec-fetch-site: ${site}; ${answer}`.slice(0, MOST);
}

/** { holds, mime, server, beside } of a request: a word, the two headers that have a column, and see above. */
export const answerFacts = (request) => ({
  holds: contentOf(request),
  mime: headerOf(request.headers, 'content-type')?.slice(0, MOST),
  server: headerOf(request.headers, 'server')?.slice(0, MOST),
  ...(beside(request) && { beside: beside(request) }),
});
