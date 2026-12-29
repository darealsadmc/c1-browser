// Opens in this view what an agent looks at, while somebody wants that. An agent names it with each question
// (src/deeds.js): { recording, event, script, line, column, page }.
const LIVE = 'live';

/** What to open for it: { event } or { script, line, column }, or nothing. */
export function targetOf(look, { items, sources }) {
  if (look?.recording !== LIVE) return undefined;
  if (look.event !== undefined) return items[look.event - 1] && { event: look.event };
  if (!sources.some((s) => s.id === look.script)) return undefined;
  return { script: look.script, ...(look.line !== undefined && { line: look.line, column: look.column ?? 1 }) };
}

export class FollowAgent {
  isOn = false;
  #seen = 0; // The step that was opened last

  turn(isOn) {
    this.isOn = isOn;
    this.#seen = 0;
  }
  /** The newest step with something to open that was not opened yet. */
  next({ items, sources }) {
    if (!this.isOn) return undefined;
    const step = items.findLast((i) => i?.kind === 'agent' && i.look?.recording === LIVE);
    if (!step || step.id === this.#seen) return undefined;
    const target = targetOf(step.look, { items, sources });
    if (target) this.#seen = step.id;
    return target;
  }
}
