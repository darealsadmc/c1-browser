// The code of a page for the list of sources: its scripts, and the functions that led to recorded events.
import { codeName, fnOf, host } from './format.js';

const byEvents = (a, b) => b.events - a.events;

// Code without an address belongs to the host whose code made it.
const homeOf = (s) => host((s.url || s.maker?.url || '').replace(/^blob:/, ''));

/**
 * sources: the scripts of the page. stacks: { functions: [{ key, who, steps }], scripts: [[id, events]] }.
 * Gives [{ key, id, name, url, home, events, functions: [{ key, who, url, events }] }], the busiest first. Scripts call
 * each other, so their events cannot be added up.
 */
export function scriptsOf(sources, stacks) {
  const familyOf = new Map(sources.map((s) => [s.id, s.family ?? s.id]));
  const scripts = new Map();
  for (const s of sources) {
    const id = familyOf.get(s.id);
    const row = scripts.get(id);
    if (row) row.copies++;
    else
      scripts.set(id, {
        key: `s${id}`,
        id,
        name: codeName(s),
        url: s.url,
        home: homeOf(s),
        copies: 1,
        events: 0,
        functions: [],
      });
  }
  for (const [id, events] of stacks.scripts) {
    const row = scripts.get(familyOf.get(id));
    if (row) row.events += events;
  }
  for (const { key, who, steps } of stacks.functions) {
    const row = scripts.get(familyOf.get(who.script));
    row?.functions.push({ key: `f${key}`, who, url: row.url, events: steps });
  }
  for (const s of scripts.values()) s.functions.sort(byEvents);
  return [...scripts.values()].sort((a, b) => byEvents(a, b) || a.id - b.id);
}

/** The rows to show: scripts are closed until `turned` says otherwise. With `find`, what fits and what that is in. */
export function scriptRows(scripts, { turned = new Set(), find = '' } = {}) {
  const wanted = find.toLowerCase();
  const fits = (text) => text.toLowerCase().includes(wanted);
  return scripts.flatMap((s) => {
    const isScript = fits(`${s.id} ${s.name.join(' ')} ${s.home}`);
    const functions = s.functions.filter((f) => isScript || fits(fnOf(f.who)));
    if (!isScript && !functions.length) return [];
    const isOpen = !isScript || turned.has(s.key);
    const row = { type: 'script', depth: 0, isOpen, inside: s.functions.length, ...s };
    return [row, ...(isOpen ? functions.map((f) => ({ type: 'function', depth: 1, ...f })) : [])];
  });
}
