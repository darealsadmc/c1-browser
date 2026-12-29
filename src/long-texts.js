// Whole texts for those that a trace holds only the beginning of. V8's steps have the first 1,024 characters of a text
// and its real length (engine/v8/steps.cc), but a text that is written in the script is in the constants of its
// function or in the source. One is only taken if no other has the same beginning and length.
import { parse } from './scopes.js';

const LONG = 1024;

const known = new WeakMap(); // Records -> their texts, since each recording is read several times
export function longTexts(records) {
  if (!known.has(records)) known.set(records, new LongTexts(records));
  return known.get(records);
}

class LongTexts {
  #records;
  #byLength = null;
  #fromSource = false;
  #refuted = new Set();
  constructor(records) {
    this.#records = records;
  }
  // A text of the script that was not the one that the program read after all.
  refute(text) {
    this.#byLength?.get(text.length)?.delete(text);
    this.#refuted.add(text);
  }
  // The text that begins like this and is this long, or null.
  whole(beginning, length) {
    this.#byLength ??= this.#constants();
    const found = this.#find(beginning, length);
    if (found !== undefined || this.#fromSource) return found ?? null;
    // Texts inside of literals such as { code: "..." } are in the source only.
    this.#fromSource = true;
    for (const { kind, fields } of this.#records) {
      if (kind === 'ScriptCompiled' && fields.source?.length > LONG) this.#read(fields.source);
    }
    return this.#find(beginning, length) ?? null;
  }
  // undefined if there is none, null if there are several.
  #find(beginning, length) {
    const all = [...(this.#byLength.get(length) ?? [])].filter((text) => text.startsWith(beginning));
    return all.length > 1 ? null : all[0];
  }
  #add(text) {
    if (typeof text !== 'string' || text.length <= LONG || this.#refuted.has(text)) return;
    if (!this.#byLength.has(text.length)) this.#byLength.set(text.length, new Set());
    this.#byLength.get(text.length).add(text);
  }
  #constants() {
    this.#byLength = new Map();
    for (const { kind, fields } of this.#records) {
      if (kind !== 'FunctionCode' || fields.value.length <= LONG) continue;
      JSON.parse(fields.value).constants.forEach((c) => this.#add(c));
    }
    return this.#byLength;
  }
  #read(source) {
    let tree;
    try {
      tree = parse(source);
    } catch {
      return; // A module or something else that is no plain script
    }
    const todo = [tree];
    while (todo.length) {
      const node = todo.pop();
      if (!node || typeof node !== 'object') continue;
      if (node.type === 'Literal') this.#add(node.value);
      else if (node.type === 'TemplateElement') this.#add(node.value.cooked);
      else todo.push(...Object.values(node));
    }
  }
}
