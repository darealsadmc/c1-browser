// The five views. Each gets the items that pass the filters and gives back elements.
import { bars } from './charts.js';
import { morphChildren } from './morph.js';
import { ON, inWords, matches, stopRule } from './rules.js';
import { KINDS, OTHER_KINDS, bytes, clock, count, el, host, millis, nameAndPlace, place, plural, reading, say, shortFile, under, valueOf } from './format.js';

const times = n => `${count(n)}×`;
const sum = (list, of) => list.reduce((n, i) => n + of(i), 0);
const card = (title, note, ...children) => el('section', { class: 'card', 'data-key': title }, el('header', {}, el('h2', {}, title), note instanceof Node ? note : el('span', { class: 'soft' }, note ?? '')), ...children);
const more = (app, tab, text) => el('button', { class: 'more', type: 'button', onclick: () => app.open(tab) }, text);
const none = text => el('p', { class: 'soft' }, text);
// A list that begins short. What was opened stays open.
const folded = (app, name, rows, few = 8) => {
  const open = app.state.open.includes(name) || rows.length <= few + 2;
  return [open ? rows : rows.slice(0, few), !open && el('button', { class: 'more', type: 'button', onclick: () => app.set({ open: [...app.state.open, name] }) }, `Show all ${count(rows.length)}`)];
};
const by = (items, kind) => items.filter(i => i.kind === kind);

function scriptRows(items) {
  const all = new Map();
  for (const i of items) {
    const url = i.who?.url;
    if (url === undefined) continue;
    const row = all.get(url) ?? { url, ms: 0, takes: new Set(), sends: 0, writes: 0 };
    if (i.kind === 'run') row.ms += i.ms;
    else if (i.kind === 'take') row.takes.add(i.name);
    else if (i.kind === 'send') row.sends++;
    else if (i.kind === 'store') row.writes++;
    all.set(url, row);
  }
  return [...all.values()].sort((a, b) => b.ms - a.ms || b.takes.size - a.takes.size);
}
// Listening for the page's own events says nothing about the visitor.
const ABOUT_THE_PAGE = ['Page events', 'Packing'];
const groupRows = takes => [...Map.groupBy(takes, i => i.group)].map(([group, list]) => {
  const names = [...Map.groupBy(list, reading)].sort((a, b) => b[1].length - a[1].length);
  return { group, list, names };
}).sort((a, b) => ABOUT_THE_PAGE.indexOf(a.group) - ABOUT_THE_PAGE.indexOf(b.group) || b.names.length - a.names.length);
const hostRows = sends => [...Map.groupBy(sends, i => host(i.url))].map(([name, list]) => ({ name, list, sent: sum(list, i => i.sent), received: sum(list, i => i.received) }));

// What is new since the last visit, in at most a few lines each.
function changeCard(app) {
  const c = app.change;
  if (!c) return null;
  const NAMES = { scripts: 'script', hosts: 'host', readings: 'reading', cookies: 'cookie' };
  const HOW = { added: 'New', changed: 'Changed', gone: 'No longer seen' };
  const rows = Object.keys(NAMES).flatMap(k => Object.keys(HOW).filter(h => c[k][h]?.length).map(h => el('tr', {}, el('td', {},
    el('div', {}, `${HOW[h]}: ${plural(c[k][h].length, NAMES[k])}`),
    ...c[k][h].slice(0, 6).map(n => el('div', { class: 'cut soft', title: n }, n)),
    c[k][h].length > 6 && el('div', { class: 'soft' }, `and ${count(c[k][h].length - 6)} more`)))));
  const when = new Date(c.since).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  return card('Since your last visit', when, rows.length ? el('table', {}, el('tbody', {}, ...rows)) : none('The same scripts, hosts, readings and cookies as last time.'),
    el('button', { class: 'more', type: 'button', onclick: app.forgetVisits }, 'Forget all visits'));
}
function leftCard(app) {
  if (!app.left?.length) return null;
  return card('What it read and sent', 'the same value in both', bars('take', app.left.slice(0, 8).map(r => ({
    key: r.host, name: r.host, value: r.names.length, said: plural(r.names.length, 'reading'), under: r.names.slice(0, 6).join(', '), title: r.names.join('\n'),
  })), { pick: name => app.open('Requests', name) }));
}

export function overview(app, items) {
  const [runs, takes, sends, stores] = ['run', 'take', 'send', 'store'].map(k => by(items, k));
  const tile = (kind, tab, value, name) => el('button', { class: 'tile', type: 'button', 'data-kind': kind, onclick: () => app.open(tab) }, el('span', { class: 'name' }, el('span', { class: 'dot' }), name), el('b', {}, value));
  const hosts = hostRows(sends);
  const cookies = [...Map.groupBy(stores, i => `${i.name} ${i.domain}`).values()];
  const personal = takes.filter(i => !ABOUT_THE_PAGE.includes(i.group));
  const measure = app.state.measure;
  const pickMeasure = el('select', { 'aria-label': 'Measure', onchange: e => app.set({ measure: e.target.value }) }, ...[['sent', 'Sent'], ['received', 'Received'], ['requests', 'Requests']].map(([v, t]) => el('option', { value: v, selected: v === measure }, t)));
  const size = h => (measure === 'requests' ? h.list.length : h[measure]);
  hosts.sort((a, b) => size(b) - size(a) || b.list.length - a.list.length);
  const scripts = scriptRows(items);
  const cost = scripts.some(s => s.ms > 0);
  const timeline = el('section', { class: 'card wide', 'data-key': 'Activity' }, el('header', {}, el('h2', {}, 'Activity'), el('span', { class: 'soft' }, 'drag to pick a time')), el('div', { class: 'lanes', 'data-own': true }));
  return el('div', { class: 'cards' },
    el('div', { class: 'tiles' },
      tile('run', 'Scripts', millis(sum(runs, i => i.ms)), 'Script time'),
      tile('take', 'Readings', count(new Set(personal.map(reading)).size), 'Things read'),
      tile('send', 'Requests', count(sends.length), 'Requests'),
      tile('send', 'Requests', count(hosts.length), 'Hosts'),
      tile('send', 'Requests', bytes(sum(sends, i => i.sent)), 'Data sent'),
      tile('store', 'Events', count(cookies.length), 'Cookies')),
    timeline,
    card('What it reads about you', plural(personal.length, 'reading'), personal.length ? bars('take', groupRows(personal).map(g => ({
      key: g.group, name: g.group, value: g.names.length, said: count(g.names.length), under: g.names.slice(0, 5).map(([n]) => n).join(', '), title: g.names.map(([n]) => n).join('\n'),
    })), { pick: () => app.open('Readings') }) : none('Nothing read yet.')),
    leftCard(app),
    card('Where data goes', pickMeasure, hosts.length ? bars('send', hosts.map(h => ({
      key: h.name, name: h.name, value: size(h), said: measure === 'requests' ? count(h.list.length) : bytes(h[measure]), under: measure === 'requests' ? `${bytes(h.sent)} sent` : plural(h.list.length, 'request'),
    })), { pick: name => app.open('Requests', name) }) : none('No requests yet.')),
    card(cost ? 'Which scripts cost time' : 'Which scripts read most', plural(scripts.length, 'script'), scripts.length ? bars(cost ? 'run' : 'take', (cost ? scripts : scripts.toSorted((a, b) => b.takes.size - a.takes.size)).map(s => ({
      key: s.url, name: shortFile(s.url), value: cost ? s.ms : s.takes.size, said: cost ? millis(s.ms) : count(s.takes.size), title: s.url,
      under: [cost && s.takes.size && plural(s.takes.size, 'reading'), s.sends && plural(s.sends, 'request'), s.writes && plural(s.writes, 'cookie')].filter(Boolean).join(', '),
    })), { pick: url => app.script(url) }) : none('No scripts yet.')),
    card('Cookies written', plural(stores.length, 'write'), cookies.length ? el('table', {}, el('tbody', {}, ...cookies.slice(-7).reverse().map(list => {
      const i = list.at(-1);
      return el('tr', { 'data-id': i.id }, el('td', {}, el('div', { class: 'cut' }, i.name || '(no name)'), el('div', { class: 'cut soft' }, i.by === 'server' ? `by a server, for ${i.domain ?? ''}` : place(i.who))), el('td', { class: 'num' }, list.length > 1 && times(list.length)));
    }))) : none('No cookies written.'),
      cookies.length > 7 && more(app, 'Events', 'See all in events')),
    changeCard(app));
}

// One place to stop at, and what else has to fit.
function stopForm(app, rule, n) {
  const { rules } = app;
  const change = more => app.setRules({ ...rules, stop: rules.stop.flatMap((s, i) => (i === n ? (more ? [stopRule({ ...s, ...more })] : []) : [s])) });
  const field = (name, words, type = 'text') => el('label', {}, el('span', { class: 'soft' }, words),
    el('input', { name, type, value: rule[name] || '', min: type === 'number' ? 0 : undefined, placeholder: type === 'number' ? 'none' : 'any', autocomplete: 'off', spellcheck: 'false', onchange: e => change({ [name]: e.target.value }) }));
  return el('div', { class: 'stop', 'data-key': `stop ${rule.name}` },
    el('div', { class: 'bar' }, el('b', { class: 'cut' }, rule.name), el('button', { class: 'plain', type: 'button', onclick: () => change(null) }, 'Remove')),
    el('div', { class: 'fields' }, field('site', 'Site'), field('function', 'Function'), field('script', 'Script address has'), field('skip', 'Skip the first', 'number')));
}

export function watching(app, items) {
  const { rules } = app;
  const remove = (list, n) => el('button', { class: 'plain', type: 'button', onclick: () => app.setRules({ ...rules, [list]: rules[list].filter((_, i) => i !== n) }) }, 'Remove');
  const rows = (list, text) => el('table', {}, el('tbody', {}, ...rules[list].map((r, n) => el('tr', {}, el('td', { class: 'cut' }, text(r)), el('td', { class: 'act' }, remove(list, n))))));
  const hits = rules.watch.length ? items.filter(i => rules.watch.some(r => matches(r, i, app.siteOf(i)))) : [];
  const add = e => {
    e.preventDefault();
    const f = new FormData(e.target);
    e.target.reset();
    document.activeElement?.blur();
    app.setRules({ ...rules, watch: [...rules.watch, { on: f.get('on'), what: f.get('what').trim(), site: f.get('site').trim() }] });
  };
  return el('div', { class: 'cards' },
    card('Tell me when', 'also while this panel is closed', rules.watch.length ? rows('watch', inWords) : none('No rules yet. Add one here, or open an event and press "Tell me when this happens again".'),
      el('form', { class: 'rule', onsubmit: add },
        el('input', { name: 'site', placeholder: 'any site', 'aria-label': 'Site', autocomplete: 'off' }),
        el('select', { name: 'on', 'aria-label': 'What it does' }, ...Object.entries(ON).map(([v, t]) => el('option', { value: v }, t))),
        el('input', { name: 'what', placeholder: 'canvas, a host or a name', 'aria-label': 'What', autocomplete: 'off' }),
        el('button', { class: 'plain', type: 'submit' }, 'Add'))),
    card('Stop the page after', 'while this panel is open', rules.stop.length ? el('div', {}, ...rules.stop.map((rule, n) => stopForm(app, rule, n)), el('p', { class: 'soft' }, 'Empty fields fit everything. The page only stops where all of them fit.')) : none('Open a reading and press "Stop when this is used again". The page then stands still at that line, with its variables, until you press Continue.')),
    card('Noticed', plural(hits.length, 'event'), hits.length ? el('table', {}, el('tbody', {}, ...hits.slice(-30).reverse().map(i => el('tr', { 'data-id': i.id }, el('td', {}, el('div', { class: 'cut' }, say(i)), el('div', { class: 'cut soft' }, `${host(app.siteOf(i))} · ${place(i.who)}`)), el('td', { class: 'num' }, clock(i.at)))))) : none('Nothing matched yet.')));
}

export function requests(app, items) {
  const all = by(items, 'send');
  const SHOW = { all: ['All requests', () => true], script: ['Asked by scripts', i => i.who], sent: ['Sent something', i => i.sent > 0], bad: ['Failed', i => i.error || i.status >= 400] };
  const list = all.filter(SHOW[app.state.show][1]);
  const show = el('select', { 'aria-label': 'Which requests', onchange: e => app.set({ show: e.target.value }) }, ...Object.entries(SHOW).map(([v, [t]]) => el('option', { value: v, selected: v === app.state.show }, t)));
  if (!list.length) return el('div', { class: 'cards' }, card(all.length ? 'None of these' : 'No requests', show, none(all.length ? `There are ${count(all.length)} others.` : 'Nothing was requested in this selection.')));
  const from = Math.min(...list.map(i => i.at));
  const to = Math.max(...list.map(i => i.at + (i.took ?? 0)), from + 1);
  const rows = list.slice(-app.state.rows);
  const fall = i => el('i', { class: i.error ? 'failed' : '', left: `${(i.at - from) / (to - from) * 100}%`, width: `${(i.took ?? to - i.at) / (to - from) * 100}%`, title: i.took === undefined ? 'still open' : millis(i.took) });
  return el('div', { class: 'cards' }, el('section', { class: 'card wide' },
    el('header', {}, el('h2', {}, plural(list.length, 'request')), show),
    el('p', { class: 'soft' }, `${bytes(sum(list, i => i.sent))} sent, ${bytes(sum(list, i => i.received))} received in ${millis(to - from)}`),
    el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Request and who made it'), el('th', { class: 'num small' }, 'Status'), el('th', { class: 'num' }, 'Size'), el('th', { class: 'num when' }, 'Began'), el('th', { class: 'fall' }, `Over ${millis(to - from)}`))),
      el('tbody', {}, ...rows.map(i => el('tr', { 'data-id': i.id },
        el('td', {}, el('div', { class: 'cut' }, `${i.method === 'GET' ? '' : `${i.method} `}${nameAndPlace(i.url)[0]}`), el('div', { class: 'cut soft' }, [host(i.url), i.holds, i.who && place(i.who)].filter(Boolean).join(' · '))),
        el('td', { class: `num small${i.error || i.status >= 400 ? ' bad' : ''}` }, i.error ? 'failed' : i.status ?? '…'),
        el('td', { class: 'num' }, bytes(i.received), i.sent ? el('div', { class: 'soft' }, `${bytes(i.sent)} up`) : null),
        el('td', { class: 'num when soft' }, millis(i.at - from)), el('td', { class: 'fall' }, fall(i)))))),
    list.length > rows.length && el('button', { class: 'more', type: 'button', onclick: () => app.set({ rows: app.state.rows + 300 }) }, `Show earlier requests (${count(list.length - rows.length)})`)));
}

export function readings(app, items) {
  const takes = by(items, 'take');
  if (!takes.length) return none('Nothing was read in this selection.');
  return el('div', { class: 'cards' }, ...groupRows(takes).map(g => {
    const [names, rest] = folded(app, g.group, g.names);
    return card(g.group, plural(g.names.length, 'thing'), el('table', {}, el('tbody', {}, ...names.map(([name, list]) => {
    const last = list.at(-1);
    const readers = new Set(list.map(i => i.who?.url));
    return el('tr', { 'data-id': last.id }, el('td', {}, el('div', { class: 'cut' }, name), el('div', { class: 'cut soft' }, valueOf(last).slice(0, 120)), el('div', { class: 'cut soft' }, `${shortFile(last.who?.url)}${readers.size > 1 ? ` and ${readers.size - 1} more` : ''}`)), el('td', { class: 'num' }, times(sum(list, i => i.count ?? 1))));
    }))), rest);
  }));
}

// Totals only grow, so the last event of a function has the right one.
function wasmCard(items) {
  const calls = by(items, 'wasm');
  if (!calls.length) return null;
  const rows = [...Map.groupBy(calls, i => `${i.pid} ${i.worker} ${i.module} ${i.how} ${i.function}`).values()]
    .map(list => ({ last: list.findLast(i => i.args) ?? list.at(-1), total: Math.max(...list.map(i => i.total)) }))
    .sort((a, b) => b.total - a.total);
  return card('Calls into and out of WASM', plural(rows.length, 'function'), el('table', {}, el('tbody', {}, ...rows.slice(0, 60).map(({ last, total }) => el('tr', { 'data-id': last.id },
    el('td', {}, el('div', { class: 'cut' }, last.name), el('div', { class: 'cut soft' }, `${last.how === 'called into' ? 'from JavaScript' : 'to JavaScript'} · module ${last.module}`)), el('td', { class: 'num' }, count(total)))))));
}

export function scripts(app, items) {
  const rows = scriptRows(items);
  const wasm = wasmCard(items);
  if (!rows.length && !wasm) return none('No script did anything in this selection.');
  const functions = [...Map.groupBy(items.filter(i => i.who), i => `${i.who.fn}|${i.who.url}|${i.who.range?.[0] ?? i.who.line}`).values()]
    .map(list => ({ who: list[0].who, last: list.at(-1), ms: sum(by(list, 'run'), i => i.ms), takes: new Set(by(list, 'take').map(reading)).size, sends: by(list, 'send').length }))
    .sort((a, b) => b.takes + b.sends * 5 - a.takes - a.sends * 5 || b.ms - a.ms).slice(0, 60);
  const [few, rest] = folded(app, 'Scripts', rows, 15);
  const table = (first, body) => el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, first), el('th', { class: 'num' }, 'Time'), el('th', { class: 'num' }, 'Reads'), el('th', { class: 'num' }, 'Sends'))), el('tbody', {}, ...body));
  const cells = r => [el('td', { class: 'num' }, r.ms ? millis(r.ms) : ''), el('td', { class: 'num' }, r.takes.size ?? r.takes ? count(r.takes.size ?? r.takes) : ''), el('td', { class: 'num' }, r.sends || '')];
  return el('div', { class: 'cards' },
    card('Scripts', plural(rows.length, 'script'), table('Script', few.map(r => el('tr', { 'data-script': r.url, title: r.url }, el('td', {}, ...nameAndPlace(r.url).map((t, n) => el('div', { class: n ? 'cut soft' : 'cut' }, t))), ...cells(r)))), rest),
    wasm,
    card('Functions that read or send most', '', table('Function', functions.map(f => el('tr', { 'data-id': f.last.id }, el('td', {}, el('div', { class: 'cut' }, f.who.fn || '(no name)'), el('div', { class: 'cut soft' }, `${nameAndPlace(f.who.url)[0]}:${f.who.line ?? ''}`)), ...cells(f))))));
}

const ROW = 44;
// The same thing again and again, such as a script that asks for the time, is one row.
const again = (a, b) => a.kind === b.kind && !['send', 'store', 'pause', 'crash', 'agent'].includes(a.kind) && a.name === b.name && a.how === b.how && a.who?.url === b.who?.url && a.who?.fn === b.who?.fn;
function fold(list) {
  const rows = [];
  for (const i of list) {
    const row = rows.at(-1);
    if (row && again(row.last, i)) {
      row.last = i;
      row.times++;
    } else rows.push({ last: i, times: 1 });
  }
  return rows;
}
// Only the rows in sight exist, so a hundred thousand events scroll as easily as ten. Gives back the view, and what fills its box.
export function events(app, items, scroller) {
  const wanted = app.state.kind;
  const list = fold(wanted === 'all' ? items : items.filter(i => (wanted ? i.kind === wanted : i.kind !== 'run')));
  const box = el('div', { class: 'events', 'data-own': true });
  box.style.height = `${list.length * ROW}px`;
  const fill = live => {
    const first = Math.max(0, Math.floor((scroller.scrollTop - live.offsetTop) / ROW) - 5);
    const last = Math.min(list.length, first + Math.ceil(scroller.clientHeight / ROW) + 12);
    const rows = list.slice(first, last).map((_, k) => {
      const { last: i, times: n } = list[list.length - 1 - first - k];
      const row = el('button', { class: 'event', type: 'button', 'data-id': i.id, 'data-kind': i.kind, 'aria-current': String(app.state.chosen === i.id) }, el('span', { class: 'dot' }),
        el('span', { class: 'two' }, el('span', { class: 'cut' }, say(i), n > 1 && el('span', { class: 'soft' }, ` ${times(n)}`)), el('span', { class: 'cut soft' }, under(i))), el('time', {}, clock(i.at)));
      row.style.top = `${(first + k) * ROW}px`;
      return row;
    });
    morphChildren(live, el('div', {}, ...rows));
  };
  const { run, ...rest } = { ...KINDS, ...OTHER_KINDS };
  const option = ([k, t]) => el('option', { value: k, selected: k === wanted }, t);
  const kinds = el('select', { 'aria-label': 'Kind', onchange: e => app.set({ kind: e.target.value }) }, ...[['', 'What it did'], ...Object.entries(rest), ['run', 'Script runs'], ['all', 'Everything']].map(option));
  return [el('div', { class: 'cards' }, el('section', { class: 'card wide', 'data-key': 'Events' }, el('header', {}, el('h2', {}, 'Newest first'), kinds), list.length ? box : none('Nothing of this kind.'))), fill, list.length];
}
