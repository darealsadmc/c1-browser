// The code of a page as a tree beside the view: hosts, their scripts, and the functions that led to recorded events.
import { bytes, count, el, file, fnOf, host, nameAndPlace } from './format.js';
import { grid } from './grid.js';
import { PARTIES } from './parties.js';

const INDENT = 10;
const byEvents = (a, b) => b.events - a.events;
const sum = (list) => list.reduce((n, x) => n + x.events, 0);

// Code without an address belongs to the host whose code made it.
const homeOf = (s) => host((s.url || s.maker?.url || '').replace(/^blob:/, '')) || '(no address)';

// sources: the scripts of the page. stacks: { functions: [{ key, who, steps }], scripts: [[id, events]] }.
// Gives the tree: [{ key, title, scripts: [{ key, id, events, functions: [{ key, who, events }] }] }]
export function codeTree(sources, stacks) {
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
        url: s.url,
        size: s.size,
        home: homeOf(s),
        party: s.party,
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
    scripts.get(familyOf.get(who.script))?.functions.push({ key: `f${key}`, name: key, who, events: steps });
  }
  for (const s of scripts.values()) s.functions.sort(byEvents);
  // Scripts of a host call each other, so their events cannot be added up: hosts have an order, but no number.
  const hosts = [...Map.groupBy(scripts.values(), (s) => s.home)].map(([home, own]) => ({
    key: `h${home}`,
    title: home,
    party: own.find((s) => s.party)?.party,
    scripts: own.sort((a, b) => byEvents(a, b) || a.id - b.id),
  }));
  return hosts.sort((a, b) => sum(b.scripts) - sum(a.scripts) || a.title.localeCompare(b.title));
}

// The rows to show. Hosts are open and scripts closed until `turned` says otherwise. With a text only what fits it, and
// what that is in.
export function codeRows(tree, { turned = new Set(), find = '' } = {}) {
  const wanted = find.toLowerCase();
  const fits = (text) => text.toLowerCase().includes(wanted);
  const rows = [];
  for (const h of tree) {
    const isHost = fits(h.title);
    const scripts = [];
    for (const s of h.scripts) {
      const isScript = isHost || fits(`${s.id} ${file(s.url, s.id)}`);
      const functions = s.functions.filter((f) => isScript || fits(fnOf(f.who)));
      if (!isScript && !functions.length) continue;
      const isOpen = wanted && !isScript ? true : turned.has(s.key);
      scripts.push({ type: 'script', depth: 1, isOpen, inside: s.functions.length, ...s });
      if (isOpen) scripts.push(...functions.map((f) => ({ type: 'function', depth: 2, script: s.id, ...f })));
    }
    if (!scripts.length) continue;
    const isOpen = !turned.has(h.key);
    rows.push({ type: 'host', depth: 0, isOpen, inside: h.scripts.length, ...h });
    if (isOpen) rows.push(...scripts);
  }
  return rows;
}

const words = {
  host: (r) => r.title,
  script: (r) => `${r.id} ${file(r.url, r.id)}`,
  function: (r) => `${fnOf(r.who)} ${r.who.line}:${r.who.column}`,
};
const DRAW = {
  host: (r) => [el('b', {}, r.title), r.party && el('span', { class: 'soft' }, `  ${PARTIES[r.party]}`)],
  script: (r) => [
    nameAndPlace(r.url, r.id)[0],
    el(
      'span',
      { class: 'soft' },
      `  ${r.copies > 1 ? `×${count(r.copies)}  ` : ''}${r.size === undefined ? '' : bytes(r.size)}`,
    ),
  ],
  function: (r) => [fnOf(r.who), el('span', { class: 'soft' }, `  ${r.who.line}:${r.who.column}`)],
};

// chosen: { script, function: where the function in sight begins }
export function codeNavigator(app, { tree, turned, find, chosen, turn }) {
  const rows = codeRows(tree, { turned, find });
  const line = (r) => {
    const box = el('span', { class: 'node', title: words[r.type](r) });
    box.style.paddingLeft = `${r.depth * INDENT}px`;
    const label = r.isOpen ? 'Close' : 'Open';
    if (r.inside)
      box.append(
        el('button', {
          type: 'button',
          class: 'turn',
          'aria-expanded': String(r.isOpen),
          'aria-label': label,
          'data-turn': r.key,
          onclick: () => turn(r.key),
        }),
      );
    else box.append(el('span', { class: 'turn' }));
    box.append(...DRAW[r.type](r).filter(Boolean));
    return box;
  };
  const isChosen = (r) =>
    r.type === 'script'
      ? r.id === chosen.script && chosen.function === undefined
      : r.type === 'function' && r.who.script === chosen.script && r.who.range?.[0] === chosen.function;
  return {
    rows,
    table: grid(app, 'nav', {
      rows,
      fixed: true,
      empty: find ? 'Nothing fits' : 'No scripts',
      attributes: (r) => ({ 'data-nav': r.key, 'data-type': r.type, chosen: isChosen(r) }),
      columns: [
        { key: 'name', title: 'Code', value: (r) => words[r.type](r), cell: line },
        {
          key: 'events',
          title: 'Events',
          about: 'Recorded events with this script or function on their stack',
          width: '48px',
          num: true,
          soft: true,
          value: (r) => r.events,
          text: (r) => (r.events ? count(r.events) : ''),
        },
      ],
    }),
  };
}
