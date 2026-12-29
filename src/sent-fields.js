// What a page sent in one run, and what of it can be compared with other runs of the same page.
import { fields, shapeOf } from './diff.js';

// Of the browser and not of the page. A name of the page cannot stand here: it comes behind "query" or "body".
const OF_THE_BROWSER = /^\S+ \S+#\d+ (status|header\.(.+))$/;
const HEADERS = new Set(
  'accept accept-encoding accept-language cache-control connection content-length cookie dnt host if-modified-since if-none-match keep-alive origin pragma priority purpose range referer te upgrade upgrade-insecure-requests user-agent via x-client-data'.split(
    ' ',
  ),
);
const isOfTheBrowser = (field) => {
  const [, what, header] = OF_THE_BROWSER.exec(field) ?? [];
  return what === 'status' || (header !== undefined && (HEADERS.has(header) || /^(sec|proxy)-/.test(header)));
};
const isHeader = (field) => OF_THE_BROWSER.exec(field)?.[2] !== undefined;

// Differences that no field shows. diff.js puts a name of the page with a bracket in quotes, so none ends like these.
const [REQUEST, ORDER, BYTES] = [' (request)', ' (order of names)', ' (bytes)'];
const isShape = (field) => [REQUEST, ORDER, BYTES].some((end) => field.endsWith(end));
export const isValue = (field) => !isShape(field);

// Field -> value, and beside them the shapes.
export function sentIn(store, id) {
  const all = fields(store, id);
  const { order, bytes } = shapeOf(all);
  const out = {};
  for (const [field, value] of Object.entries(all)) {
    if (!isOfTheBrowser(field)) out[field] = value;
    else if (field.endsWith(' status')) out[field.slice(0, -' status'.length) + REQUEST] = 'sent';
  }
  for (const [at, names] of Object.entries(order)) out[at + ORDER] = JSON.stringify(names);
  for (const [at, summary] of Object.entries(bytes)) out[at + BYTES] = summary;
  return out;
}

const sorted = (names) => JSON.stringify(JSON.parse(names).sort());

// The names that say something about these runs: all fields, and a shape only where it is another one and nothing else
// tells why. `before` are runs with nothing changed. `unsure`: names whose value is not known in `after`.
export function comparable(before, after, unsure) {
  const runs = [...before, after];
  const doubtful = new Set(unsure);
  const names = [...new Set(runs.flatMap(Object.keys))];
  const isOther = (name) => doubtful.has(name) || runs.some((run) => run[name] !== runs[0][name]);
  // A recording of another kind may not have the headers, which is no difference in what the page did.
  const isKept = (name) => !isHeader(name) || new Set(before.map((run) => Object.hasOwn(run, name))).size === 1;
  const values = names.filter((name) => isValue(name) && isKept(name));
  const others = values.filter(isOther);
  const told = [];
  const add = (end, isTold) => {
    const shapes = names.filter((name) => name.endsWith(end) && isOther(name));
    told.push(...shapes.filter((name) => isTold(name.slice(0, -end.length), name)));
  };
  const isExplained = (at) => [...others, ...told].some((name) => name.startsWith(at));
  add(REQUEST, (at) => !isExplained(`${at} `));
  // Names that came or went are told as fields.
  add(ORDER, (at, name) => runs.every((run) => run[name]) && new Set(runs.map((run) => sorted(run[name]))).size === 1);
  add(BYTES, (at) => !isExplained(at) && !isExplained(at.replace(/ (query|body)$/, REQUEST)));
  return [...values, ...told];
}
