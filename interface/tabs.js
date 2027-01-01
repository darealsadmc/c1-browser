// Several parts of one thing, one in sight at a time. Which one stays chosen for the next thing of the same kind.
import { el } from './format.js';

const chosen = new Map(); // Kind -> the title that was chosen last
const numbered = new Set(); // Titles that had a number once. They keep the room for one, and nothing moves

// parts: { title: [nodes] }, lead: what they are parts of, beside: { title: a node at the right end of the line while
// that part is in sight }. Gives { node, count(title, n) }. A part with nothing in it is dimmed and not taken away, so
// every title keeps its place.
export function tabs(kind, parts, lead, beside = {}) {
  const titles = Object.keys(parts);
  const panels = titles.map((title) => el('div', { role: 'tabpanel', 'aria-label': title }, ...parts[title]));
  const textOf = (title, n) => {
    if (n > 1) numbered.add(title);
    return [title, numbered.has(title) && el('span', { class: 'soft n' }, n > 1 ? ` ${n}` : '')].filter(Boolean);
  };
  const buttons = titles.map((title) => el('button', { type: 'button', role: 'tab' }, ...textOf(title, 0)));
  const choose = (title) => {
    titles.forEach((t, i) => {
      buttons[i].setAttribute('aria-selected', String(t === title));
      buttons[i].tabIndex = t === title ? 0 : -1;
      panels[i].hidden = t !== title;
    });
    for (const [t, node] of Object.entries(beside)) node.hidden = t !== title;
    chosen.set(kind, title);
  };
  buttons.forEach((button, i) => {
    button.onclick = () => choose(titles[i]);
    button.onkeydown = (e) => {
      const way = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!way) return;
      e.stopPropagation();
      const next = (i + way + titles.length) % titles.length;
      choose(titles[next]);
      buttons[next].focus();
    };
  });
  choose(titles.includes(chosen.get(kind)) ? chosen.get(kind) : titles[0]);
  const count = (title, n) => {
    const button = buttons[titles.indexOf(title)];
    button.classList.toggle('soft-tab', !n);
    button.replaceChildren(...textOf(title, n));
  };
  const strip = el(
    'div',
    { class: 'tabs' },
    lead && el('strong', {}, lead),
    el('div', { role: 'tablist', 'aria-label': lead }, ...buttons),
    ...Object.values(beside),
  );
  return { node: el('div', { class: 'tabbed' }, strip, ...panels), count };
}
