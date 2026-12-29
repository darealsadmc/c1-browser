// What two runs sent, got and stored beside values and bodies: headers, the rules of a cookie, and who called.

// Servers give these another value on every visit, so by themselves they do not tell two runs apart.
const NEW_ON_EVERY_VISIT =
  /^(age|cf-ray|date|expires|nel|report-to|server-timing|traceparent|x-amz-cf-id|x-amz-request-id|x-request-id)$/i;
const NOT_RECORDED = 'not recorded';

const lineOf = ([name, value]) => `${name.toLowerCase()}: ${value}`;
const nameOf = (line) => line.slice(0, line.indexOf(':', 1));

// The lines of `a` that `b` does not have. A line that came twice has to be there twice.
function without(a, b) {
  const left = Map.groupBy(b, (line) => line);
  return a.filter((line) => !left.get(line)?.pop());
}

function headersOf(name, a, b) {
  if (!a && !b) return {};
  if (!a || !b) return { [name]: [a, b].map((list) => (list ? list.map(lineOf) : NOT_RECORDED)) };
  const [x, y] = [a.map(lineOf), b.map(lineOf)];
  const pair = [without(x, y), without(y, x)];
  if (pair.some((lines) => lines.length)) return { [name]: pair };
  const [p, q] = [a, b].map((list) => list.map(([key]) => key));
  return p.join('\n') === q.join('\n') ? {} : { [`${name}, order and case`]: [p, q] };
}

/** The headers that two requests do not share: field -> [lines only in a, lines only in b]. */
export const headersApart = (a, b) => ({
  ...headersOf('sent headers', a.sentHeaders, b.sentHeaders),
  ...headersOf('headers of the answer', a.headers, b.headers),
});

/** Whether all that differs are headers that a server makes anew for every answer. */
export function isOfTheVisit(fields) {
  const { 'headers of the answer': pair, ...others } = fields;
  return (
    Array.isArray(pair?.[0]) &&
    Array.isArray(pair[1]) &&
    !Object.keys(others).length &&
    pair.flat().every((line) => NEW_ON_EVERY_VISIT.test(nameOf(line)))
  );
}

const SECONDS = 5; // Between the writing of a date and the record of the write
// How long a cookie is to live. A date is another one on every visit although the time is the same.
const lifeOf = ({ rules, at }) => (rules?.expires === undefined ? undefined : (Date.parse(rules.expires) - at) / 1000);
const sayRules = ({ expires, ...rules } = {}) =>
  Object.entries(rules)
    .sort(([x], [y]) => (x < y ? -1 : 1))
    .map(([name, value]) => (value === '' ? name : `${name}=${value}`));

/** The rules of a cookie, such as its path, when two writes do not share them. */
export function rulesApart(a, b) {
  const [x, y] = [a, b].map(({ rules }) => sayRules(rules));
  const [m, n] = [lifeOf(a), lifeOf(b)];
  const isOver = (seconds) => seconds <= 0; // 1970 and 1971 both delete it
  const isSameLife =
    m === n ||
    (isOver(m) && isOver(n)) ||
    Math.abs(m - n) <= Math.max(SECONDS, Math.abs(m) / 100) ||
    (m !== m && n !== n);
  if (isSameLife && x.join(';') === y.join(';')) return {};
  const life = ({ rules }) => (rules?.expires === undefined ? [] : [`expires=${rules.expires}`]);
  return { rules: [[...x, ...life(a)], [...y, ...life(b)]] }; // prettier-ignore
}

/** Whether two calls came through the same places. The last one is compared elsewhere. */
export const cameTheSameWay = (a, b) => {
  const way = ({ stack = [] }) =>
    stack.slice(1).map((w) => `${String(w.url ?? '').split(/[?#]/)[0]} ${w.line}:${w.column}`);
  return way(a).join('\n') === way(b).join('\n');
};
