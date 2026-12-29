// Where a sentence of an agent points at something in a recording, so that the C1 page can make it open with a click.
// The agent writes [event 12], [script 3:10:5], [step 400], [request 7] or [page 2]; everything else stays text. What
// an agent says can have been put into its mouth by a page, so the page draws `text` as text and never as HTML.
const POINT = /\[(event|request|script|step|page) (\d{1,12})(?::(\d{1,9}):(\d{1,9}))?\]/g;

/** [{ text }, { text, point: { event: 12 } }, …]: the texts one after the other are the whole sentence. */
export function pointsIn(said) {
  const out = [];
  let from = 0;
  for (const { 0: text, 1: kind, 2: number, 3: line, 4: column, index } of said.matchAll(POINT)) {
    if (line !== undefined && kind !== 'script') continue;
    if (index > from) out.push({ text: said.slice(from, index) });
    // A request is known by the number of its event.
    const name = kind === 'request' ? 'event' : kind;
    out.push({ text, point: { [name]: Number(number), ...(line && { line: Number(line), column: Number(column) }) } });
    from = index + text.length;
  }
  if (from < said.length) out.push({ text: said.slice(from) });
  return out;
}

export const HOW_TO_POINT =
  'When you name something in a recording, write it as [event 12], [script 3], [script 3:LINE:COLUMN], [step 400] or ' +
  '[page 2] with the numbers the tools gave you. The person can open these with a click.';
