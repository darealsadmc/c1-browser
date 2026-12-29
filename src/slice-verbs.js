// Exact rows of one view, and what differs between two stretches of time or two recordings. Part of the harness in
// verbs.js.
import { createHash } from 'node:crypto';
import { choosePages } from './pages-of.js';
import { COMPARED, difference, headOf, slice, VIEWS } from './slice.js';
import { fromPage } from './untrusted.js';
import { differentValues } from './whole-values.js';

// What slice.js reads: the events of the chosen pages, and digests of what was sent.
export function sliceSource(opened, page) {
  const { chosen, items, totals, leftOut } = choosePages(opened, page);
  const uploads = new Map();
  for (const i of items) {
    const { upload } = (i.kind === 'send' && opened.session.bodies.get(i.id)) || {};
    if (upload?.length) uploads.set(i.id, createHash('sha256').update(upload).digest('hex'));
  }
  const numbered = items.map((i) => ({ ...i, event: opened.eventOf(i) }));
  const { least, untold } = opened.session;
  const different = (list) => differentValues(opened.session, list);
  return {
    items: numbered,
    totals,
    least,
    untold,
    site: chosen[0].url,
    uploads,
    zero: opened.started,
    different,
    leftOut,
  };
}

// The rows of one question: a slice, or a difference when a second stretch or recording is named.
export function sliceOf(open, { recording, view, page, from_ms, to_ms, against, from_ms_b, to_ms_b }) {
  const source = sliceSource(open(recording), page);
  const first = slice(source, view, { from: from_ms, to: to_ms });
  const { leftOut } = source;
  if (against === undefined && from_ms_b === undefined && to_ms_b === undefined) return { ...first, ...leftOut };
  const other = against === undefined ? source : sliceSource(open(against));
  return { ...difference(first, slice(other, view, { from: from_ms_b, to: to_ms_b })), ...leftOut };
}

// For a model, what a page wrote is kept in an object of its own in every row.
function marked(result) {
  const { page } = VIEWS[result.view];
  const split = (row) => {
    const [ours, theirs] = [{}, {}];
    for (const [k, v] of Object.entries(row)) (page.includes(k) ? theirs : ours)[k] = v;
    for (const k of ['before', 'after']) if (ours[k]) ours[k] = split(ours[k]);
    return { ...ours, ...(Object.keys(theirs).length && { data: fromPage('data', theirs) }) };
  };
  return result.rows.map(split);
}

export function sliceVerbs({ str, int, open, recording }) {
  return {
    slice: {
      about:
        'Exact rows of one view of a recording for a stretch of time, in a fixed order: the same question always gives the same rows. With a second stretch (from_ms_b, to_ms_b) or a second recording (against) only what differs: added, gone, changed with before and after. units says what each number counts.',
      args: ['recording', 'view'],
      need: ['recording', 'view'],
      props: {
        recording,
        view: {
          type: 'string',
          enum: Object.keys(VIEWS),
          description: `What to list. Comparable: ${COMPARED.join(', ')}`,
        },
        page: int('Only this page, by its number'),
        from_ms: int('Milliseconds since the start, included. Default 0', 0),
        to_ms: int('Milliseconds since the start, not included. Default the end', 0),
        against: str('Compare with this recording'),
        from_ms_b: int('Second stretch: from', 0),
        to_ms_b: int('Second stretch: to', 0),
        limit: int('Maximum rows, default 100', 1, 2000),
        after: int('Leave out this many rows, to read on', 0),
      },
      run({ limit = 100, after = 0, ...o }) {
        const result = sliceOf(open, o);
        const { c1, written_by_the_page: _, rows: total, ...head } = headOf(result);
        const rows = marked(result);
        const end = after + limit;
        return { ...head, total, rows: rows.slice(after, end), ...(total > end && { more: `after: ${end}` }) };
      },
    },
  };
}
