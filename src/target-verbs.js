// The verb that asks the index of all targets: is this code known from another recording, under which name, who has
// worked on it, and what is new since the last version. src/target-index.js keeps the digests.
import { scriptAt } from './execution-verbs.js';
import { Places } from './places.js';
import { TargetIndex } from './target-index.js';
import { fromPage } from './untrusted.js';

const PATIENCE = 10_000; // Milliseconds in which one question adds recordings to the index
const SHORTEST = 200; // Characters of a script that is worth a line
const SCRIPTS = 15;
const PLACES = 5;
const CHANGED = 10;
const PARTS = 3;
const SAME = 0.9; // Share of a script that makes it a version of another one
const LONG = 200;

const percent = (share) => Math.round(share * 100);
const cut = (text) => (text.length > LONG ? `${text.slice(0, LONG)}…` : text);

export function targetVerbs(store, { str, int, open, held, book }) {
  const index = new TargetIndex(store);
  const placesOf = (hash) => index.places(hash).filter(({ page }) => held.mayName(page));
  const place = ({ recording, script, url, started }) => ({
    recording: String(recording),
    script,
    started,
    data: fromPage('script', { url }),
  });
  const placed = (hash) => placesOf(hash).slice(0, PLACES).map(place);

  // The texts of a recording that its own page has: [{ script, hash }]. Equal texts once, the largest first.
  function textsIn(opened) {
    const own = opened.session.scripts.filter((s) => !s.world && s.kind !== 'wasm' && typeof s.source === 'string');
    const byHash = new Map();
    for (const script of own.filter((s) => s.source.length >= SHORTEST)) {
      const hash = book.digest(script);
      if (byHash.has(hash)) continue;
      byHash.set(hash, script);
      index.give(hash, script.source);
    }
    const all = [...byHash].map(([hash, script]) => ({ hash, script }));
    return all.sort((a, b) => b.script.source.length - a.script.source.length);
  }
  const elsewhere = (opened) => (p) => opened.instance === undefined || p.recording !== opened.instance;
  const summaryOf = (opened, { hash, script }) => {
    const same = placesOf(hash).filter(elsewhere(opened));
    const [like] = same.length ? [] : index.like(hash).filter((l) => placesOf(l.hash).some(elsewhere(opened)));
    const known = same.length ? 'same' : like ? (like.share >= SAME ? 'version' : 'parts') : 'new';
    const [first] = same.length ? same : like ? placesOf(like.hash) : [];
    return {
      script: opened.scriptOf(script).script,
      known,
      ...(like && { share: percent(like.share) }),
      size: script.source.length,
      data: fromPage('script', { url: script.url }),
      ...(first && { last_seen: place(first) }),
      ...(same.length > 1 && { recordings: new Set(same.map((p) => p.recording)).size }),
    };
  };

  // Functions of `hash` that the text `before` does not have, with what each was made from if that can be told.
  function changes(script, hash, before) {
    const all = index.newSince(hash, before);
    const [here, there] = [new Places(script.source, script), new Places(index.text(before))];
    const items = all.slice(0, CHANGED).map((f) => {
      const near = index.nearest(hash, f, before);
      const says = (list) => ({
        total: list.length,
        data: fromPage('script', { structure: list.slice(0, PARTS).map((p) => cut(p.says)) }),
      });
      return {
        ...here.placeOf(f.start),
        size: f.size,
        ...(near && {
          like: { ...there.placeOf(near.start), share: percent(near.share), same: near.same },
          ...(near.share === 1 && { note: 'The same statements, but the variables go other ways between them' }),
          added: says(near.onlyFirst),
          gone: says(near.onlySecond),
        }),
      };
    });
    return { total: all.length, items };
  }

  function detailsOf(opened, script) {
    const hash = book.digest(script);
    index.give(hash, script.source);
    const failed = index.failed(hash);
    const like = index.like(hash).filter((l) => placesOf(l.hash).length);
    const functions = index.functions(hash);
    const [closest] = like;
    const doings = index.sameDoings(hash).filter((d) => placesOf(d.hash).length);
    const vms = store
      .all('SELECT DISTINCT start FROM vm_shapes WHERE script=?', hash)
      .flatMap(({ start }) => index.sameVms({ script: hash, start }))
      .filter((v) => placesOf(v.script).length);
    const near = (other) => placed(other).slice(0, 2);
    const known = (l) => ({
      share: percent(l.share),
      functions: { same: l.form, with_constants: l.exact, of: functions.length, there: l.functions },
      places: near(l.hash),
    });
    const alike = (d) => ({
      share: percent(d.share),
      readings: {
        same: d.same.length,
        only_here: d.onlyHere.slice(0, CHANGED),
        only_there: d.onlyThere.slice(0, CHANGED),
      },
      does: d.does,
      places: near(d.hash),
    });
    const sameVm = (v) => ({ handlers: { same: v.common, of: v.of }, places: near(v.script) });
    return {
      functions: functions.length,
      ...(failed && { note: `Its functions could not be compared: ${failed}` }),
      same_text: { total: placesOf(hash).length, items: placed(hash) },
      like: like.slice(0, PLACES).map(known),
      ...(closest && { new_here: changes(script, hash, closest.hash) }),
      same_readings: doings.slice(0, PLACES).map(alike),
      ...(vms.length && { same_vm: vms.slice(0, PLACES).map(sameVm) }),
      names: namesIn([hash, ...like.map((l) => l.hash)]),
    };
  }
  // Names somebody gave in this text or in one that is like it.
  const namesIn = (hashes) => {
    const wanted = new Set(hashes);
    const all = book.known.all().filter((n) => wanted.has(n.script));
    return { total: all.length, items: all.slice(0, CHANGED).map((n) => book.told(n)) };
  };

  return {
    seen_before: {
      about:
        'Is this code known? Compares every function of a recording with all saved recordings, whatever the variables are called and however it was minified. Without script: each script as same text, version, parts or new, with where it was seen last. With script: where else it is, what is new since the closest version, scripts that read the same from the browser although their code is another, VMs with the same handlers, and names others gave in it. Ask this before you work on a script.',
      args: ['recording', 'script'],
      need: ['recording'],
      props: {
        recording: str('live, the number of a saved session, or the name or path of a recording'),
        script: int('One script, by its number'),
        limit: int(`Maximum scripts, default ${SCRIPTS}, the largest first`, 1, 500),
      },
      run({ recording, script, limit = SCRIPTS }) {
        const opened = open(recording);
        const left = index.catchUp(PATIENCE);
        const note = left && `${left} scripts of older recordings are not in the index yet. Ask again to add more`;
        const others = store.all('SELECT id FROM instances').filter(({ id }) => String(id) !== String(opened.instance));
        const about = { ...(note && { note }), ...held.sessionsLeft(others.map(({ id }) => id)) };
        if (script !== undefined) return { ...detailsOf(opened, scriptAt(opened, script)), ...about };
        const texts = textsIn(opened);
        const items = texts.slice(0, limit).map((t) => summaryOf(opened, t));
        return { total: texts.length, items, ...about };
      },
    },
  };
}
