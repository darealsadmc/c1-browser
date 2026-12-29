// The same code compiled again, for an agent: which scripts belong together, and what differs between them. The same
// rows as the Scripts view. Part of the harness in verbs.js.
import { scriptAt } from './execution-verbs.js';
import { by } from './overview.js';
import { choosePages } from './pages-of.js';
import { Places } from './places.js';
import { KIND } from './tokens.js';
import { fromPage } from './untrusted.js';
import { differences, Variants } from './variants.js';

const COMPARED = 12; // Texts whose values are listed
const WORDS = Object.fromEntries(Object.entries(KIND).map(([word, n]) => [n, word]));

function familiesOf(opened, page) {
  const pages = new Set(choosePages(opened, page).chosen.map((p) => p.id));
  const variants = new Variants();
  const mine = opened.session.scripts.filter(
    (s) => pages.has(s.page) && !s.world && !s.veiled && s.source !== undefined,
  );
  return Map.groupBy(
    mine.map((s) => ({ script: s, ...variants.of(s) })),
    (s) => s.family,
  );
}
const numberOf = (opened, script) => opened.scriptOf(script).script;

function overviewOf(opened, { page, limit, after }) {
  const all = [...familiesOf(opened, page).values()].filter((list) => list.length > 1);
  const rows = all.slice(after, after + limit).map((list) => {
    const { script } = list[0];
    return {
      script: numberOf(opened, script),
      kind: script.kind,
      url: script.url,
      size: script.source.length,
      times: list.length,
      texts: new Set(list.map((s) => s.text)).size,
      ms: Math.round(script.at - opened.started),
      last_ms: Math.round(list.at(-1).script.at - opened.started),
      ...(script.maker && { made_by: by(script.maker) }),
    };
  });
  return { total: all.length, items: rows, ...(all.length > after + limit && { more: `after: ${after + limit}` }) };
}

function familyOf(opened, { script: number, page, limit, after }) {
  const wanted = scriptAt(opened, number);
  const list = [...familiesOf(opened, page).values()].find((f) => f.some((s) => s.script === wanted));
  if (!list) throw new Error(`Script ${number} has no recorded text on these pages`);
  const texts = [...new Set(list.map((s) => s.text))].slice(0, COMPARED).map((id) => opened.session.scripts[id]);
  const { rows, total, tokens } = differences(texts.map((s) => s.source));
  const places = new Places(texts[0].source, texts[0]);
  const spot = (at) => Object.values(places.placeOf(at)).join(':');
  return {
    times: list.length,
    texts: new Set(list.map((s) => s.text)).size,
    scripts: list.slice(0, 200).map((s) => numberOf(opened, s.script)),
    compared: texts.map((s) => numberOf(opened, s)),
    changed_tokens: tokens,
    total,
    items: rows.slice(after, after + limit).map((r) => ({
      at: spot(r.at),
      token: WORDS[r.kind],
      uses: r.uses,
      data: fromPage('script', { values: r.values }),
    })),
    ...(rows.length > after + limit && { more: `after: ${after + limit}` }),
  };
}

export function variantVerbs({ int, open, recording }) {
  return {
    variants: {
      about:
        'The same code compiled again, with other names, numbers or keys in it. Without a script: every group of such scripts, with times compiled and texts that differ. With a script: the scripts of its group and each token that changes, with its value in every script of compared, in that order. at is line:column in the first one.',
      args: ['recording', 'script'],
      need: ['recording'],
      props: {
        recording,
        script: int('Script, by its number from scripts'),
        page: int('Only this page, by its number'),
        limit: int('Maximum rows, default 40', 1, 300),
        after: int('Leave out this many rows, to read on', 0),
      },
      run({ recording: source, limit = 40, after = 0, ...o }) {
        return (o.script === undefined ? overviewOf : familyOf)(open(source), { limit, after, ...o });
      },
    },
  };
}
