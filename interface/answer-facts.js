// What the lists say of an answer. Its headers stay in the worker: those of all requests are too much for the page.
import { contentOf } from './request-kinds.js';

const MOST = 200; // Letters of a header in a column

const headerOf = (headers, name) => headers?.find(([k]) => k.toLowerCase() === name)?.[1];

/** { holds, mime, server } of a request: a word, and the two headers that have a column. */
export const answerFacts = (request) => ({
  holds: contentOf(request),
  mime: headerOf(request.headers, 'content-type')?.slice(0, MOST),
  server: headerOf(request.headers, 'server')?.slice(0, MOST),
});
