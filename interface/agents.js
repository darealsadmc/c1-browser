// What agents such as Claude may do with this browser. The browser itself keeps the choice and opens or closes the way in.
import { clock, el, host, plural } from './format.js';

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
const button = (text, onclick, more = {}) => el('button', { class: 'plain', type: 'button', onclick, ...more }, text);
const MOST = 40; // Deeds that are shown

// A list of sites with a field to add one. `key` is its name in the rights.
function siteList(app, now, key, { title, about, verb }) {
  const sites = now[key] ?? [];
  const add = site => site && !sites.includes(site) && app.setAgents({ ...app.rights(), [key]: [...sites, site] });
  const here = host(app.siteNow());
  const submit = e => {
    e.preventDefault();
    const site = siteName(new FormData(e.target).get('site'));
    if (!site) return;
    e.target.reset();
    document.activeElement?.blur();
    add(site);
  };
  return card(title, plural(sites.length, 'site'),
    el('p', { class: 'soft' }, about),
    sites.length > 0 && el('table', {}, el('tbody', {}, ...sites.map(site => el('tr', { 'data-key': site }, el('td', { class: 'cut' }, site),
      el('td', { class: 'act' }, button('Remove', () => app.setAgents({ ...app.rights(), [key]: sites.filter(s => s !== site) }))))))),
    el('form', { class: 'add', 'data-list': key, onsubmit: submit }, el('input', { name: 'site', placeholder: 'example.com', 'aria-label': title, autocomplete: 'off', spellcheck: 'false' }), el('button', { class: 'plain' }, verb)),
    here && !sites.includes(here) && button(`${verb} ${here}`, () => add(here), { class: 'plain cut' }));
}

function connection(app, claude) {
  const by = claude && [
    el('p', { role: 'status', 'data-claude': claude.doing ? 'doing' : claude.ok ? 'on' : 'off' }, claude.doing ? 'One moment' : claude.text),
    el('div', { class: 'bar' }, claude.ok ? button('Disconnect', () => app.connect('off'), { disabled: claude.doing }) : button('Connect Claude', () => app.connect('on'), { disabled: claude.doing })),
  ];
  // A browser without its project folder beside it cannot do it by itself.
  return card('Claude', claude?.ok ? 'connected' : 'once', ...(by ?? [
    el('p', {}, 'Run this in the C1 project folder. Claude then has C1 in every new conversation.'),
    el('div', { class: 'bar' }, el('code', { class: 'cut' }, CONNECT), button('Copy', e => { navigator.clipboard.writeText(CONNECT); e.target.textContent = 'Copied'; })),
  ]), el('p', { class: 'soft' }, 'Then say in a new conversation: start with C1.'));
}

// Newest first. What an agent only looked at is told in a quieter way than what it did.
function deeds(app, list) {
  if (!list.length) return card('What agents did', 'nothing yet', el('p', { class: 'soft' }, 'Every step an agent takes in this browser appears here and stays in the recording.'));
  return card('What agents did', plural(list.length, 'step'), el('ol', { class: 'deeds' }, ...list.slice(-MOST).reverse().map(i => el('li', { 'data-key': i.id, class: i.step ? 'soft' : undefined },
    el('span', { class: 'num soft' }, clock(i.at)), el('span', { class: 'cut', title: i.value }, `${i.name[0].toUpperCase()}${i.name.slice(1)}${i.value ? `: ${i.value}` : ''}`)))));
}

export function agents(app, now, { claude, did = [] } = {}) {
  const { level, connected } = now;
  return el('div', { class: 'cards' },
    card('What agents may do', connected ? `${plural(connected, 'agent')} connected` : 'none connected',
      el('div', { class: 'levels', role: 'radiogroup', 'aria-label': 'What agents may do' }, ...LEVELS.map(([name, title, about]) => el('button', {
        type: 'button', role: 'radio', 'aria-checked': String(level === name), 'data-level': name, onclick: () => app.setAgents({ ...app.rights(), level: name }),
      }, el('b', {}, title), el('span', { class: 'soft' }, about)))),
      el('p', { class: 'soft' }, 'A tab that an agent acts in tells its site that it is automated. Agents never reach settings, passwords, the wallet or this page.')),
    connection(app, claude),
    deeds(app, did),
    level === 'ask' && siteList(app, now, 'sites', { title: 'Allowed sites', about: 'Where agents may act, besides the sites you opened yourself.', verb: 'Allow' }),
    level !== 'off' && siteList(app, now, 'hidden', { title: 'Hidden sites', about: 'Agents see nothing of these, on any level. Your own view still shows them.', verb: 'Hide' }));
}
