// The text of a model as it is meant: paragraphs, headings, lists, tables, code. It is always made from text and never
// from HTML, addresses do not become links, and nothing is loaded: a page can put words into the mouth of a model.
import { el } from './format.js';

const [OPEN, CLOSE] = ['\ue000', '\ue001']; // Around the number of a point, which has to survive the cutting below
const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^*\n]+)\*\*|\ue000(\d+)\ue001/g;
const cellsOf = (line) => line.replace(/^\s*\||\|\s*$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim()); // prettier-ignore
const isRule = (line) => /^[\s|:-]+$/.test(line ?? '') && line.includes('-') && line.includes('|');

// pieces: [{ text, point }], see src/points.js. open(point) is called for a press.
export function prose(pieces, open) {
  const points = [];
  const text = pieces.map(({ text: said, point }) => (point ? `${OPEN}${points.push({ said, point }) - 1}${CLOSE}` : said.replace(/[\ue000\ue001]/g, ''))).join(''); // prettier-ignore
  const inside = (part) => part.replace(/\ue000(\d+)\ue001/g, (_, n) => points[n].said);
  const inline = (part) => {
    const out = [];
    let from = 0;
    for (const { 0: all, 2: code, 3: strong, 4: point, index } of part.matchAll(INLINE)) {
      if (index > from) out.push(part.slice(from, index));
      if (code !== undefined) out.push(el('code', {}, inside(code)));
      else if (strong !== undefined) out.push(el('b', {}, ...inline(strong)));
      else out.push(el('button', { type: 'button', class: 'point', onclick: () => open(points[point].point) }, points[point].said.slice(1, -1))); // prettier-ignore
      from = index + all.length;
    }
    if (from < part.length) out.push(part.slice(from));
    return out;
  };

  const lines = text.split('\n');
  const out = [];
  for (let at = 0; at < lines.length;) {
    const line = lines[at];
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    const heading = /^#{1,6}\s+(.*)/.exec(line);
    const item = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)/.exec(line);
    if (!line.trim()) at++;
    else if (fence) {
      const end = lines.findIndex((l, n) => n > at && l.trim().startsWith(fence));
      const stop = end < 0 ? lines.length : end;
      out.push(el('pre', {}, inside(lines.slice(at + 1, stop).join('\n'))));
      at = stop + 1;
    } else if (heading) {
      out.push(el('h3', {}, ...inline(heading[1])));
      at++;
    } else if (line.includes('|') && isRule(lines[at + 1])) {
      const head = cellsOf(line);
      const rows = [];
      for (at += 2; lines[at]?.includes('|'); at++) rows.push(cellsOf(lines[at]));
      const row = (cells, tag) => el('tr', {}, ...head.map((_, n) => el(tag, {}, ...inline(cells[n] ?? ''))));
      out.push(el('table', {}, el('thead', {}, row(head, 'th')), el('tbody', {}, ...rows.map((r) => row(r, 'td')))));
    } else if (item) {
      const [, space, number, said] = item;
      const mark = number ? `${number}.` : '•';
      const deep = Math.min(4, Math.floor(space.length / 2));
      out.push(el('p', { class: 'item', 'data-deep': deep }, el('span', { class: 'soft' }, mark), el('span', {}, ...inline(said)))); // prettier-ignore
      at++;
    } else {
      const from = at;
      while (lines[at]?.trim() && (at === from || !/^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|`{3}|~{3})/.test(lines[at])))
        at++;
      out.push(el('p', {}, ...inline(lines.slice(from, at).join('\n'))));
    }
  }
  return out;
}
