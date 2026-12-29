// Scripts that a script made while it ran: with eval, new Function, a timer with a text, a blob, a worker or a frame
// written from a text. Large VMs live in such code, so whoever watches a script wants to watch what it made too.

/** Who wrote the texts that become code elsewhere: a blob, and the HTML of a frame. A worker and such a frame begin
 * without saying who that was. */
export class WrittenTexts {
  #blobs = new Map(); // Address -> number of the script that made it
  #frames = []; // { html, script }

  /** `call`: the fields of an ApiCall, `script`: the number of the script that called. */
  add({ api, name, value, arguments: args = [] }, script) {
    if (script === undefined) return;
    if (api === 'URL' && name === 'createObjectURL' && typeof value === 'string') this.#blobs.set(value, script);
    const isAttribute = name === 'setAttribute' && /^srcdoc$/i.test(args[0]?.value);
    const html = args[isAttribute ? 1 : 0]?.value;
    if ((name === 'set srcdoc' || isAttribute) && typeof html === 'string')
      this.#frames.push({ html: html.replace(/\r\n?/g, '\n'), script });
  }
  blob(url) {
    return this.#blobs.get(url);
  }
  /** Who wrote a frame with this script in it. undefined when two did. */
  frame(source) {
    const makers = new Set(this.#frames.filter(({ html }) => html.includes(source)).map(({ script }) => script));
    return makers.size === 1 ? [...makers][0] : undefined;
  }
}

/** The number of the script that made this one, or undefined. `why` gives the chain of reasons, see src/cause.js,
 * `texts` are the WrittenTexts and `starter` gives the stack of who started a worker. */
export function makerOf({ kind, url, inline, stack, text }, { why, texts, starter }) {
  const isFrame = /^about:/.test(url ?? '');
  const isLoaded = kind === 'url' && !inline && !isFrame;
  if (kind === 'wasm') return stack?.[0]?.script;
  if (isLoaded) return undefined;
  if (stack?.length) return stack[0].script;
  const known = texts.blob(url) ?? (isFrame && text ? texts.frame(text) : undefined);
  if (known !== undefined) return known;
  const by = (list) => list.find((who) => who?.script !== undefined)?.script;
  return by(why().map(({ who }) => who)) ?? by(starter(url) ?? []);
}

/** Whether a session says which script made which. One of the debugging interface does not. */
export const knowsMakers = (store, instance) => !!JSON.parse(store.instance(instance).config ?? '{}').recorded;

/** Everything that script `id` of a session made, and what those made, without the script itself: rows of the store. */
export function madeBy(store, instance, id) {
  const rows = store.all(
    'SELECT id, kind, url, hash, stack, maker FROM scripts WHERE instance=? ORDER BY id',
    instance,
  );
  // Sessions of earlier versions only have the stack.
  const maker = (row) => row.maker ?? (row.stack && row.kind !== 'url' ? JSON.parse(row.stack)[0]?.script : undefined);
  const children = Map.groupBy(rows, maker);
  const seen = new Set([id]);
  for (const one of seen) for (const row of children.get(one) ?? []) seen.add(row.id);
  seen.delete(id);
  return rows.filter((row) => seen.has(row.id));
}
