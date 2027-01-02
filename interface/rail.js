// The list of views at the side: what was recorded, and the tools. It folds to icons, and in a side panel it always is.
import { el } from './format.js';
import { icon } from './icons.js';

// What belongs together stands together, with a small space between.
export const GROUPS = {
  Evidence: [
    ['Overview'],
    ['Network', 'Scripts', 'Code', 'Execution', 'Trace', 'Timeline', 'VM'],
    ['API', 'Fingerprint', 'Console'],
    ['Diff', 'Search'],
    ['Recordings'],
  ],
  Tools: [['Chat', 'Bytes', 'Breakpoints', 'Agents']],
};
export const VIEWS = Object.values(GROUPS).flat(2);

// What the list holds. open(view), fold()
export function rail({ open, fold }) {
  const entry = (name) => {
    const key = VIEWS.indexOf(name) + 1;
    const title = key < 10 ? `${name} (${key})` : name;
    return el('button', { type: 'button', title, onclick: () => open(name) }, icon(name), el('span', {}, name));
  };
  const part = (names) => el('div', { class: 'part' }, ...names.map(entry));
  // What the first group is needs no words.
  const groups = Object.entries(GROUPS).map(([title, parts], n) =>
    el('div', { role: 'group', 'aria-label': title }, n > 0 && el('h2', {}, title), ...parts.map(part)),
  );
  const button = { type: 'button', id: 'fold', title: 'Fold (m)', 'aria-label': 'Fold the list', onclick: fold };
  return [...groups, el('button', button, icon('Fold'))];
}
export function markView(node, name) {
  for (const b of node.querySelectorAll('[role=group] button')) {
    if (b.textContent === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
}
