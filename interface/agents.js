// What agents such as Claude may do with this browser. The browser itself keeps the choice and opens or closes the way in.
import { el, host, plural } from './format.js';

const LEVELS = [
  ['off', 'Off', 'Agents get nothing from the browser that is open.'],
  ['read', 'Read only', 'They see what C1 records: requests, scripts, readings, cookies. They cannot touch a page.'],
  ['ask', 'Act on allowed sites', 'They can also click, type and open addresses, on the sites listed below and where you already are.'],
  ['act', 'Act anywhere', 'They can use every site without asking you.'],
];
const CONNECT = 'node src/cli.js connect';

// "https://Shop.example/login" and "shop.example" are the same site.
export function siteName(text) {
  const words = text.trim();
  const url = URL.parse(words.includes('://') ? words : `https://${words}`);
  return /^https?:$/.test(url?.protocol ?? '') ? url.host : '';
}

const card = (title, note, ...children) => el('section', { class: 'card', 'data-key': title }, el('header', {}, el('h2', {}, title), el('span', { class: 'soft' }, note)), ...children);

export function agents(app, now) {
  const { level, sites, connected } = now;
  const allow = site => site && !sites.includes(site) && app.setAgents({ level, sites: [...sites, site] });
  const here = host(app.siteNow());
  const add = e => {
    e.preventDefault();
    const site = siteName(new FormData(e.target).get('site'));
    if (!site) return;
    e.target.reset();
    document.activeElement?.blur();
    allow(site);
  };
  return el('div', { class: 'cards' },
    card('What agents may do', connected ? `${plural(connected, 'agent')} connected` : 'none connected',
      el('div', { class: 'levels', role: 'radiogroup', 'aria-label': 'What agents may do' }, ...LEVELS.map(([name, title, about]) => el('button', {
        type: 'button', role: 'radio', 'aria-checked': String(level === name), 'data-level': name, onclick: () => app.setAgents({ level: name, sites }),
      }, el('b', {}, title), el('span', { class: 'soft' }, about)))),
      el('p', { class: 'soft' }, 'A tab that an agent acts in tells its site that it is automated. Agents never reach settings, passwords, the wallet or this page.')),
    level === 'ask' && card('Allowed sites', plural(sites.length, 'site'),
      sites.length > 0 && el('table', {}, el('tbody', {}, ...sites.map(site => el('tr', { 'data-key': site }, el('td', { class: 'cut' }, site),
        el('td', { class: 'act' }, el('button', { class: 'plain', type: 'button', onclick: () => app.setAgents({ level, sites: sites.filter(s => s !== site) }) }, 'Remove')))))),
      el('form', { class: 'add', onsubmit: add }, el('input', { name: 'site', placeholder: 'example.com', 'aria-label': 'Site', autocomplete: 'off', spellcheck: 'false' }), el('button', { class: 'plain', type: 'submit' }, 'Allow')),
      here && !sites.includes(here) && el('button', { class: 'plain cut', type: 'button', onclick: () => allow(here) }, `Allow ${here}`)),
    card('Connect Claude', 'once',
      el('p', {}, 'Run this in the C1 project folder. Claude Code then has C1 in every new conversation.'),
      el('div', { class: 'bar' }, el('code', { class: 'cut' }, CONNECT), el('button', { class: 'plain', type: 'button', onclick: e => { navigator.clipboard.writeText(CONNECT); e.target.textContent = 'Copied'; } }, 'Copy'))));
}
