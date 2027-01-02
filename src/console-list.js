// The console of a recording for an agent: a list of lines, and nothing that was not written there.
import { LEVELS } from './console-lines.js';
import { gapsOf, heading, itemLine, pageAt } from './follow.js';

const SHOWN = 50;

/** `script` is part of an address, `text` part of a line. Both without regard to capital letters. */
export function consoleOf(opened, { level, text, script, page, after = 0, limit = SHOWN }) {
  const wanted = page === undefined ? undefined : pageAt(opened, page).id;
  const has = (whole, part) => part === undefined || (whole ?? '').toLowerCase().includes(part.toLowerCase());
  const all = opened.session.items.filter(
    (i) =>
      i.kind === 'console' &&
      !i.own &&
      (wanted === undefined || i.page === wanted) &&
      has(i.value, text) &&
      has(i.who?.url, script),
  );
  const levels = Map.groupBy(all, (i) => i.level);
  const list = level === undefined ? all : (levels.get(level) ?? []);
  const rest = list.filter((i) => opened.eventOf(i) > after);
  const shown = rest.slice(0, limit);
  return {
    ...heading(opened),
    total: list.length,
    levels: Object.fromEntries(LEVELS.filter((l) => levels.has(l)).map((l) => [l, levels.get(l).length])),
    lines: shown.toSorted((a, b) => a.at - b.at).map((i) => itemLine(opened, i)),
    ...(rest.length > limit && { more: `after: ${opened.eventOf(shown.at(-1))}` }),
    gaps: gapsOf(opened),
  };
}
