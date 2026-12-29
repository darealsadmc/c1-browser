// The box that goes everywhere: views, actions, sites and what the recording holds, by any part of the name.
import { best, wordsOf } from './finder.js';
import { count, el } from './format.js';

const WAIT = 90; // Milliseconds after the last key

export class Palette {
  #find; // text -> groups of what the recording holds
  #own; // () -> [{ kind, rows: [{ name, about, run }] }]: what the page itself knows
  #open; // (kind, row)
  #where; // () -> the site that is looked through, or nothing for all
  #rows = [];
  #at = 0;
  #asked = 0;
  #timer;
  #list = el('div', { class: 'found', role: 'listbox', id: 'found' });
  #input = el('input', {
    type: 'text',
    role: 'combobox',
    placeholder: 'View, action, site, request, script, function, API, cookie, opcode',
    'aria-label': 'Go to',
    'aria-controls': 'found',
    'aria-expanded': 'true',
    autocomplete: 'off',
    spellcheck: 'false',
  });

  constructor({ find, own, open, where }) {
    this.#find = find;
    this.#own = own;
    this.#open = open;
    this.#where = where;
    this.node = el('dialog', { id: 'palette', 'aria-label': 'Go to' }, this.#input, this.#list);
    this.#input.oninput = () => this.#look();
    this.#input.onkeydown = (e) => this.#key(e);
    // A press beside the box closes it.
    this.node.onclick = (e) => e.target === this.node && this.node.close();
  }
  show() {
    if (this.node.open) return;
    this.#input.value = '';
    this.node.showModal();
    this.#look();
  }

  async #look() {
    const mine = ++this.#asked;
    const words = wordsOf(this.#input.value);
    const own = this.#own().flatMap(({ kind, rows, isFirst }) => {
      if (!words.length) return isFirst ? [{ kind, rows, total: rows.length }] : [];
      const found = best(rows, words, (r) => `${r.name} ${r.about ?? ''}`);
      return found.total ? [{ kind, ...found }] : [];
    });
    this.#show(own, words.length > 0);
    clearTimeout(this.#timer);
    if (!words.length) return;
    await new Promise((done) => {
      this.#timer = setTimeout(done, WAIT);
    });
    const more = await this.#find(this.#input.value);
    if (mine !== this.#asked) return;
    // Nobody chose anything else in the meantime, so the first row stays chosen.
    this.#show([...own, ...(more.error ? [] : more)], false, this.#at);
  }

  #show(groups, isLooking, at = 0) {
    this.#rows = groups.flatMap(({ kind, rows }) => rows.map((row) => ({ kind, row })));
    let n = 0;
    const line = (row) => {
      const mine = n++;
      const more = { onclick: () => this.#go(mine), onpointermove: () => this.#choose(mine, false) };
      const name = el('span', { class: 'cut' }, row.name);
      const about = el('span', { class: 'cut soft' }, row.about ?? '');
      return el(
        'div',
        { role: 'option', id: `found-${mine}`, title: `${row.name}\n${row.about ?? ''}`, ...more },
        name,
        about,
      );
    };
    const part = ({ kind, rows, total }) => {
      const more = total > rows.length ? `${count(rows.length)} of ${count(total)}` : '';
      const head = el('h3', {}, kind, el('span', { class: 'soft' }, more));
      return el('section', { role: 'group', 'aria-label': kind }, head, ...rows.map(line));
    };
    const none =
      !groups.length && el('p', { class: 'soft' }, isLooking ? 'Reading names…' : this.#nothing());
    this.#list.replaceChildren(...groups.map(part), ...(none ? [none] : []));
    this.#choose(Math.min(at, Math.max(0, this.#rows.length - 1)));
  }

  #nothing() {
    const where = this.#where();
    return `Nothing ${where ? `on ${where} ` : ''}has this in its name`;
  }
  #choose(at, isSeen = true) {
    this.#at = at;
    const all = [...this.#list.querySelectorAll('[role="option"]')];
    all.forEach((node, n) => node.setAttribute('aria-selected', String(n === at)));
    this.#input.setAttribute('aria-activedescendant', all[at] ? `found-${at}` : '');
    if (isSeen) all[at]?.scrollIntoView({ block: 'nearest' });
  }
  #key(e) {
    const way = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const { length } = this.#rows;
    if (way && length) this.#choose((this.#at + way + length) % length);
    else if (e.key === 'Enter') this.#go(this.#at);
    else return;
    e.preventDefault();
  }
  #go(at) {
    const chosen = this.#rows[at];
    if (!chosen) return;
    this.node.close();
    if (chosen.row.run) chosen.row.run();
    else this.#open(chosen.kind, chosen.row);
  }
}
