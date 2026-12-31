// Where a model and a person begin: what C1 can do right now, the ways of working, and the panel.
import { compareSites } from './compare-sites.js';
import { followEvent } from './follow.js';
import { RECIPES, recipeOf, recipeText } from './recipes.js';
import { readRights, redacts } from './rights.js';
import { profileOf } from './running.js';
import { ROW_KINDS, sitePanel } from './site-panel.js';
import { fromPage } from './untrusted.js';

const LEVEL = {
  off: 'The person has turned agents off. Saved recordings can still be read.',
  structure:
    'You see structure, counts and digests: which event caused which, how many, how long. <24 characters, 5f3a9c01d2e4> stands for a text that is held back. Equal digests are equal texts. Tools that show or search contents refuse.',
  read: 'You can read what C1 records. To click, type or open sites, the person has to allow it in C1 under Agents.',
  ask: 'You can read, and act on sites that are open already or that the person allowed.',
  act: 'You can read, and act on every site.',
};

const REDACTION = {
  on: 'on: cookies, tokens, stored values, passwords and card numbers read <hidden: N characters>. Only the person can change that, in C1 under Agents.',
  off: 'off: values are shown as they are. Do not pass on what the question does not need.',
};

// Not the whole address: a page chooses the rest of it, and start is read before anything else.
const siteOf = ({ url }) => {
  const { origin, protocol } = URL.parse(url ?? '') ?? {};
  return origin && origin !== 'null' ? origin : (protocol ?? '');
};

function openNow(open, level) {
  if (level === 'off') return { note: 'C1 is not to be read' };
  try {
    const { since, name } = open.running();
    if (since === undefined)
      return { note: 'C1 is not open. The person can start C1.exe, or watch opens a page of its own' };
    if (!name) return { note: 'C1 is open but does not record' };
    const { pages } = open('live');
    return {
      note: 'C1 is open and records',
      sites: [...new Set(pages.slice(-10).map(siteOf))].map((url) => fromPage('page', { url })),
    };
  } catch (e) {
    return { note: e.message };
  }
}

export function startVerbs(store, { str, int, open, structure }) {
  return {
    start: {
      about:
        'Begin here: whether C1 is open and which sites it shows, what you are allowed to do, and the ways of working that fit common questions.',
      props: {},
      run() {
        const rights = readRights(profileOf(store));
        const { pipe } = rights;
        const level = structure && rights.level !== 'off' ? 'structure' : rights.level;
        const connected = !['ask', 'act'].includes(level) || !!pipe;
        return {
          now: openNow(open, level),
          allowed: { level, note: connected ? LEVEL[level] : 'The person allowed acting, but C1 is not open' },
          redaction: { note: REDACTION[redacts(rights) ? 'on' : 'off'] },
          recipes: RECIPES.map(({ name, title, about }) => ({ recipe: name, note: `${title} ${about}` })),
          next: 'recipe(name) gives the steps. When somebody only wants to see, show_site, show_request or show_compare.',
        };
      },
    },
    recipe: {
      about: 'The steps of one way of working. Read it before you begin a task it fits, and follow it.',
      args: ['name'],
      need: ['name'],
      props: { name: { type: 'string', enum: RECIPES.map((r) => r.name), description: 'From start' } },
      run: ({ name }) => ({ recipe: name, note: recipeText(recipeOf(name)) }),
    },
    show_site: {
      about:
        'Show the person a panel of what a site does: activity, what it reads about them, where data goes, which scripts work. Use it when they want to see or explore; use overview when only you need the facts.',
      args: ['recording'],
      panel: true,
      props: {
        recording: str('live (the default) for the C1 that is open, a saved session, or a recording'),
        page: int('Page number; the last one is the default'),
        row: { type: 'string', enum: ROW_KINDS, description: 'Open one row of the panel; with name' },
        name: str('Which one: a group, a host or the address of a script'),
      },
      run: ({ recording = 'live', ...o }) => sitePanel(open(recording), o),
    },
    show_request: {
      about:
        'Show the person a panel of one request: its fields, the reading each came from, and who packed it. follow gives you the same as text.',
      args: ['recording', 'event'],
      need: ['event'],
      panel: true,
      props: {
        recording: str('live (the default), a saved session, or a recording'),
        event: int('Event number of the request'),
      },
      async run({ recording = 'live', event }) {
        const told = await followEvent(open(recording), { event, limit: 40 });
        if (!told.followed) throw new Error(`Event ${event} is not a request; events with kind send lists them`);
        return {
          panel: { view: 'request', recording, ...told },
          told: { ...told, note: 'The person sees this as a panel' },
        };
      },
    },
    show_compare: {
      about:
        'Show the person a panel of what one recording has and the other does not. compare gives you the same as text, with more rows.',
      args: ['a', 'b'],
      need: ['a', 'b'],
      panel: true,
      props: { a: str('live, a saved session, or a recording'), b: str('The other one') },
      run({ a, b }) {
        const told = compareSites(open(a), open(b), { limit: 12 });
        return { panel: { view: 'compare', ...told }, told };
      },
    },
  };
}
