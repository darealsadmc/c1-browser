// The Bytes tool: a value, a chain of steps over it, and what every step made of it. See src/byte-chain.js.
import { fittingSteps, readChain, runChain, sayChain, STEP_LIST } from './byte-chain.js';
import { bytes, count, el } from './format.js';
import { bytesDrawn } from './syntax.js';
import { textOf } from './unwrap.js';

const KEPT = 'c1 byte chains'; // Where named chains are, name -> chain
const PREVIEW = 160; // Letters of a result in its row
const LETTERS = 200_000; // Of the result in sight
const DUMPED = 16_384;
const button = (text, onclick, more = {}) => el('button', { type: 'button', class: 'plain', onclick, ...more }, text);
const option = (value, text = value) => el('option', { value }, text);
const hexOf = (data) => data.toHex();
const isText = (data) => textOf(data) !== undefined;
const previewOf = (data) => {
  const text = textOf(data.subarray(0, PREVIEW * 4)) ?? hexOf(data.subarray(0, PREVIEW / 2));
  return text.slice(0, PREVIEW);
};

function keptChains() {
  try {
    const all = Object.entries(JSON.parse(localStorage.getItem(KEPT) ?? '{}'));
    return new Map(all.filter(([, chain]) => typeof chain === 'string'));
  } catch {
    return new Map();
  }
}

export class BytesView {
  #steps = []; // What runChain() gave, the value itself first
  #at = -1; // The step in sight; -1 is the last one that worked
  #asHex = false;
  #run = 0;
  #value = el('textarea', { rows: 4, placeholder: 'Value', 'aria-label': 'Value', spellcheck: 'false', oninput: () => this.#work() }); // prettier-ignore
  #chain = el('input', { class: 'chain-text', placeholder: 'base64 | xor 5a | gunzip | json', title: 'Steps with | between them', 'aria-label': 'Chain', spellcheck: 'false', autocomplete: 'off', oninput: () => this.#work() }); // prettier-ignore
  #next = el('div', { class: 'next-steps' });
  #list = el('ol', { class: 'byte-steps' });
  #result = el('pre', { class: 'byte-result', tabindex: 0 });
  #facts = el('span', { class: 'soft' });
  #form = button('', () => this.#turn(), { title: 'Text or bytes' });
  #name = el('input', { placeholder: 'name', 'aria-label': 'Name of the chain', spellcheck: 'false', autocomplete: 'off', maxlength: 60 }); // prettier-ignore
  #saved = el('select', { 'aria-label': 'Kept chains', onchange: () => this.#take() });

  constructor(app) {
    const steps = STEP_LIST.map(({ name, about, takes }) => el('option', { value: name, title: about }, [name, takes].filter(Boolean).join(' '))); // prettier-ignore
    const add = el('select', { 'aria-label': 'Add a step', title: 'Add a step' }, option('', '+ step'), ...steps);
    add.onchange = () => {
      this.#add(add.value);
      add.value = '';
    };
    const copy = button('Copy', (e) => app.copy(this.#shown(), e.target), { title: 'Copy the result as it is shown' });
    const again = button('As value', () => this.set(this.#shown(), ''), { title: 'Begin again with this result' });
    this.node = el('div', { class: 'whole bytes-tool', 'data-own': true, 'data-key': 'bytes' },
      this.#value,
      el('div', { class: 'chain-bar' }, this.#chain, add, this.#saved, this.#name, button('Keep', () => this.#keep(), { title: 'Keep this chain under the name' }), button('Forget', () => this.#forget(), { title: 'Forget the kept chain with this name' })),
      this.#next, this.#list,
      el('div', { class: 'chain-bar' }, this.#facts, this.#form, copy, again), this.#result); // prettier-ignore
    this.#fill();
    this.#work();
  }

  /** Another value to look at, with the chain that is there or a new one. */
  set(value, chain = this.#chain.value) {
    this.#value.value = value;
    this.#chain.value = chain;
    this.#at = -1;
    this.#work();
  }
  #add(name) {
    if (!name) return;
    this.#chain.value = [this.#chain.value.trim(), name].filter(Boolean).join(' | ');
    this.#at = -1;
    this.#work();
    this.#chain.focus();
  }

  async #work() {
    const mine = ++this.#run;
    const value = new TextEncoder().encode(this.#value.value);
    const chain = readChain(this.#chain.value);
    const steps = [{ name: 'value', bytes: value }, ...(await runChain(value, chain))];
    const last = steps.findLast((s) => s.bytes);
    const next = steps.at(-1).error || !last.bytes.length ? [] : await fittingSteps(last.bytes);
    if (mine !== this.#run) return; // Somebody typed on
    this.#steps = steps;
    if (this.#at >= steps.length) this.#at = -1;
    this.#next.replaceChildren(...next.map((name) => button(`+ ${name}`, () => this.#add(name), { title: STEP_LIST.find((s) => s.name === name).about }))); // prettier-ignore
    this.#draw();
  }

  get #chosen() {
    return this.#steps[this.#at]?.bytes ? this.#at : this.#steps.findLastIndex((s) => s.bytes);
  }
  #draw() {
    const chosen = this.#chosen;
    const row = (step, n) => {
      const { name, word, bytes: data, error } = step;
      const look = () => {
        this.#at = n;
        this.#draw();
      };
      const parts = [
        el('span', { class: 'soft' }, String(n)),
        el('span', { class: 'step-name' }, n ? sayChain([{ name, word }]) : 'value'),
        el('span', { class: 'soft num' }, data ? bytes(data.length) : ''),
        el('span', { class: error ? 'bad cut' : 'cut' }, error ?? previewOf(data)),
      ];
      return el('li', {}, el('button', { type: 'button', disabled: !data, 'aria-pressed': String(n === chosen), onclick: look }, ...parts)); // prettier-ignore
    };
    this.#list.replaceChildren(...this.#steps.map(row));
    const data = this.#steps[chosen].bytes;
    const canBeText = isText(data);
    this.#form.hidden = !canBeText;
    this.#form.textContent = this.#asHex ? 'Text' : 'Hex';
    const most = canBeText && !this.#asHex ? LETTERS : DUMPED;
    const text = this.#shown();
    this.#facts.textContent = `${chosen ? `after step ${chosen}` : 'the value'}, ${count(data.length)} bytes${data.length > most ? `, the first ${count(most)} in sight` : ''}`;
    const isDump = !canBeText || this.#asHex;
    this.#result.replaceChildren(...(isDump ? bytesDrawn(hexOf(data.subarray(0, DUMPED))) : [text.slice(0, LETTERS)]));
  }
  // The whole result in the form that is in sight.
  #shown() {
    const data = this.#steps[this.#chosen].bytes;
    return this.#asHex ? hexOf(data) : (textOf(data) ?? hexOf(data));
  }
  #turn() {
    this.#asHex = !this.#asHex;
    this.#draw();
  }

  // ---- Kept chains
  #fill() {
    const all = [...keptChains().keys()].sort();
    this.#saved.replaceChildren(
      option('', all.length ? 'kept chains' : 'no kept chains'),
      ...all.map((n) => option(n)),
    );
    this.#saved.disabled = !all.length;
  }
  #take() {
    const name = this.#saved.value;
    const chain = keptChains().get(name);
    if (chain === undefined) return;
    this.#name.value = name;
    this.set(this.#value.value, chain);
  }
  #change(change) {
    const name = this.#name.value.trim();
    if (!name) {
      this.#name.focus();
      return;
    }
    const all = keptChains();
    change(all, name);
    localStorage.setItem(KEPT, JSON.stringify(Object.fromEntries(all)));
    this.#fill();
  }
  #keep() {
    this.#change((all, name) => all.set(name, sayChain(readChain(this.#chain.value))));
  }
  #forget() {
    this.#change((all, name) => all.delete(name));
  }
}
