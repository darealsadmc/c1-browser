// What the lists say of an answer. Its headers stay in the worker: those of all requests are too much for the page.
const WORDS = [
  [/javascript|ecmascript/, 'script'],
  [/css/, 'style'],
  [/^image/, 'image'],
  [/font/, 'font'],
  [/^(audio|video)/, 'media'],
  [/html/, 'page'],
  [/json/, 'JSON'],
  [/wasm/, 'WASM'],
  [/^text/, 'text'],
];
const MOST = 200; // Letters of a header in a column

/** What it holds in one word, or nothing without a Content-Type. */
export function kindOf(headers) {
  const type = headerOf(headers, 'content-type');
  return type && (WORDS.find(([test]) => test.test(type))?.[1] ?? 'data');
}
const headerOf = (headers, name) => headers?.find(([k]) => k.toLowerCase() === name)?.[1];

/** { holds, mime, server } of a request: a word, and the two headers that have a column. */
export const answerFacts = ({ headers, type }) => ({
  holds: kindOf(headers) ?? type,
  mime: headerOf(headers, 'content-type')?.slice(0, MOST),
  server: headerOf(headers, 'server')?.slice(0, MOST),
});
