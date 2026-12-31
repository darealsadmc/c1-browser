// Tells the person when a site does what one of the rules names, also while no C1 page is open.
import { request } from './platform.js';
import { Reader } from './reader.js';
import { matches, parseRules, subject } from './rules.js';

const QUIET = 30000; // The same rule on the same page speaks up once in this time.
const SAY = {
  take: 'read',
  send: 'sent something to',
  store: 'wrote the cookie',
  message: 'sent a message with',
  wasm: 'called the WASM function',
};
const reader = new Reader({ light: true, question: 'state?background' });
const started = Date.now();
const spoken = new Map();
const seen = { steps: 0, said: [] };

async function tell({ state, items }) {
  const { watch } = parseRules(state.rules);
  seen.steps++;
  for (const item of items) {
    // What happened before this page was opened is old news.
    if (item.at < started) continue;
    const page = reader.session.pages.get(item.page)?.url ?? '';
    for (const rule of watch) {
      if (!matches(rule, item, page)) continue;
      const key = `${JSON.stringify(rule)} ${item.page}`;
      if (Date.now() - (spoken.get(key) ?? 0) < QUIET) continue;
      spoken.set(key, Date.now());
      const site = URL.canParse(page) ? new URL(page).host : 'A page';
      const text = `${site} ${SAY[item.kind]} ${subject(item)}`.slice(0, 200);
      seen.said = [...seen.said, text].slice(-20);
      await request(`notice/${encodeURIComponent(text)}`);
    }
  }
  postMessage(seen);
}
reader.follow(tell, () => {}, 1000);
