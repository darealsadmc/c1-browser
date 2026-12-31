// What agents such as Claude may do with this browser. The browser itself keeps the choice and opens or closes the way
// in.
import { clock, el, host, plural } from './format.js';
import { grid } from './grid.js';

const LEVELS = [
  ['off', 'Off', 'No access to the live session'],
  [
    'structure',
    'Structure',
    'Recorder data without contents: causes, counts, sizes and digests. Every text, body and value is held back',
  ],
  ['read', 'Read', 'Recorder data only: requests, scripts, API calls, cookies'],
  ['ask', 'Allowed sites', 'Read, plus input, script and navigation on the sites below and where you already are'],
  ['act', 'All sites', 'Read, plus input, script and navigation everywhere'],
];
const REDACTS = [
  [true, 'On'],
  [false, 'Off'],
];
const REDACTED = 'Cookies, tokens, stored values, passwords and card numbers in answers to agents';
const CONNECT = 'node src/cli.js connect';

// "https://Shop.example/login" and "shop.example" are the same site.
export function siteName(text) {
  const words = text.trim().replace(/^[*.]+(?=[^*.])/, '');
  const url = URL.parse(words.includes('://') ? words : `https://${words}`);
  return /^https?:$/.test(url?.protocol ?? '') ? url.host.replace(/\.+(?=:|$)/, '') : '';
}

const card = (title, note, ...children) =>
  el(
    'section',
    { class: 'block', 'data-key': title },
    el('header', {}, el('h2', {}, title), el('span', { class: 'soft' }, note)),
    ...children,
  );
const button = (text, onclick, more = {}) => el('button', { class: 'plain', type: 'button', onclick, ...more }, text);

// A browser from before this choice does not name it. It redacts always, and its buttons would do nothing.
export function redaction(app, now) {
  const isKnown = typeof now.redact === 'boolean';
  const isOn = now.redact ?? true;
  const choice = ([value, title]) =>
    el(
      'button',
      {
        type: 'button',
        role: 'radio',
        'aria-checked': String(isOn === value),
        'data-redact': String(value),
        title: isKnown ? REDACTED : `${REDACTED}. This build cannot change it`,
        disabled: !isKnown,
        onclick: () => app.setAgents({ ...app.rights(), redact: value }),
      },
      title,
    );
  const choices = REDACTS.map(choice);
  return card(
    'Redact secrets',
    '',
    el('div', { class: 'levels', role: 'radiogroup', 'aria-label': 'Redact secrets' }, ...choices),
  );
}

// A list of sites with a field to add one. `key` is its name in the rights.
function siteList(app, now, key, { title, about, verb }) {
  const sites = now[key] ?? [];
  const add = (site) => site && !sites.includes(site) && app.setAgents({ ...app.rights(), [key]: [...sites, site] });
  const here = host(app.siteNow());
  const submit = (e) => {
    e.preventDefault();
    const site = siteName(new FormData(e.target).get('site'));
    if (!site) return;
    e.target.reset();
    document.activeElement?.blur();
    add(site);
  };
  return card(
    title,
    about ?? plural(sites.length, 'site'),
    sites.length > 0 &&
      el(
        'table',
        { class: 'rules' },
        el(
          'tbody',
          {},
          ...sites.map((site) =>
            el(
              'tr',
              { 'data-key': site },
              el('td', { class: 'cut mono' }, site),
              el(
                'td',
                { class: 'act' },
                button('Remove', () => app.setAgents({ ...app.rights(), [key]: sites.filter((s) => s !== site) })),
              ),
            ),
          ),
        ),
      ),
    el(
      'form',
      { class: 'add', 'data-list': key, onsubmit: submit },
      el('input', {
        name: 'site',
        placeholder: 'example.com',
        'aria-label': title,
        autocomplete: 'off',
        spellcheck: 'false',
      }),
      el('button', { class: 'plain' }, verb),
    ),
    here && !sites.includes(here) && button(`${verb} ${here}`, () => add(here), { class: 'plain cut' }),
  );
}

function connection(app, claude) {
  const by = claude && [
    el(
      'p',
      { role: 'status', 'data-claude': claude.doing ? 'doing' : claude.ok ? 'on' : 'off' },
      claude.doing ? '…' : claude.text,
    ),
    el(
      'div',
      { class: 'bar' },
      claude.ok
        ? button('Disconnect', () => app.connect('off'), { disabled: claude.doing })
        : button('Connect Claude', () => app.connect('on'), { disabled: claude.doing }),
    ),
  ];
  // A browser without its project folder beside it cannot do it by itself.
  return card(
    'Claude',
    claude?.ok ? 'connected' : 'not connected',
    ...(by ?? [
      el(
        'div',
        { class: 'bar' },
        el('code', { class: 'cut' }, CONNECT),
        button('Copy', (e) => {
          navigator.clipboard.writeText(CONNECT);
          e.target.textContent = 'Copied';
        }),
      ),
    ]),
  );
}

const deeds = (app, list) =>
  card(
    'Agent activity',
    plural(list.length, 'step'),
    grid(app, 'deeds', {
      rows: list,
      sort: ['t', true],
      most: 500,
      empty: 'None',
      attributes: (i) => ({ 'data-id': i.id, chosen: app.state.chosen === i.id }),
      columns: [
        { key: 't', title: 'Time', width: '96px', soft: true, value: (i) => i.at, text: (i) => clock(i.at) },
        { key: 'name', title: 'Action', width: 'minmax(0, 220px)', value: (i) => i.name },
        { key: 'value', title: 'Argument', soft: true, value: (i) => i.value },
      ],
    }),
  );

// A browser from before a level was added would refuse it.
export const levelsFor = (now) =>
  LEVELS.filter(([name]) => name !== 'structure' || name === now.level || now.levels?.includes(name));

export function agents(app, now, { claude, did = [] } = {}) {
  const { level, connected } = now;
  return el(
    'div',
    { class: 'blocks one' },
    card(
      'Access',
      connected ? `${connected} attached` : 'none attached',
      el(
        'div',
        { class: 'levels', role: 'radiogroup', 'aria-label': 'Access' },
        ...levelsFor(now).map(([name, title, about]) =>
          el(
            'button',
            {
              type: 'button',
              role: 'radio',
              'aria-checked': String(level === name),
              'data-level': name,
              title: about,
              onclick: () => app.setAgents({ ...app.rights(), level: name }),
            },
            title,
          ),
        ),
      ),
      el('p', { class: 'soft' }, LEVELS.find(([name]) => name === level)?.[2] ?? ''),
      app.refused && el('p', { class: 'bad', role: 'alert' }, app.refused),
    ),
    redaction(app, now),
    level !== 'off' &&
      siteList(app, now, 'sites', {
        title: 'Allowed sites',
        about: level === 'ask' ? undefined : 'opened without asking you, also after the agent has read a page',
        verb: 'Allow',
      }),
    level !== 'off' &&
      siteList(app, now, 'hidden', {
        title: 'Hidden sites',
        about: 'left out of every answer to an agent',
        verb: 'Hide',
      }),
    connection(app, claude),
    deeds(app, did),
  );
}
