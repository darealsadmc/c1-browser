// The agent inside: the model, the conversation with its steps, and the field for questions.
import { Conversation, listen, tell } from './conversation.js';
import { count, el, plural } from './format.js';
import { icon } from './icons.js';
import { pointsIn } from './points.js';
import { prose } from './prose.js';
import { Speech } from './speech.js';

const OTHER = 'other';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const NAMES = { anthropic: 'Anthropic', openai: 'OpenAI', openrouter: 'OpenRouter', ollama: 'Ollama (this computer)', lmstudio: 'LM Studio (this computer)' }; // prettier-ignore
// What can be asked of any recording. A press writes it into the field.
const QUESTIONS = [
  'What does this site read about me?',
  'Which script made the largest request, and out of what?',
  'Is there a VM, and what does it compute?',
  'Where does each cookie come from?',
];
const button = (text, onclick, more = {}) => el('button', { type: 'button', class: 'plain', onclick, ...more }, text);
const option = (value, text = value, more = {}) => el('option', { value, ...more }, text);
const money = (dollars) => `$${dollars < 1 ? dollars.toFixed(3) : dollars.toFixed(2)}`;
const seconds = (ms) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
// `{"recording":"live","kind":"send"}` -> `recording live  kind send`
function inputSaid(about) {
  try {
    return Object.entries(JSON.parse(about)).map(([name, value]) => `${name} ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('  '); // prettier-ignore
  } catch {
    return about; // It was cut.
  }
}

export class ChatView {
  #app;
  #talk = new Conversation();
  #hears = false;
  #missing = false;
  #ended = '';
  #adding = false;
  #top = 0;
  #isAtEnd = true; // Then it goes along with what comes in
  #drawn = []; // The element of each entry
  #model = el('select', { 'aria-label': 'Model', onchange: () => this.#choose() });
  #right = el('select', { 'aria-label': 'Rights', title: 'What it may do. A change begins a new conversation', onchange: () => tell({ new: { act: this.#right.value === 'act' } }) }, option('read', 'Reads only'), option('act', 'May use the browser')); // prettier-ignore
  #new = button('New', () => tell({ new: { act: this.#right.value === 'act' } }), { title: 'New conversation' });
  #facts = el('span', { class: 'facts soft' });
  #log = el('div', { class: 'talk-log', role: 'log', 'aria-label': 'Conversation', onscroll: () => this.#scrolled() });
  #live = el('div', { class: 'live' });
  #form = el('form', { class: 'model-form', onsubmit: (e) => this.#add(e) });
  #field = el('textarea', { rows: 2, placeholder: 'Ask about this recording', 'aria-label': 'Question', onkeydown: (e) => this.#key(e) }); // prettier-ignore
  #speech = new Speech(this.#field, () => this.#draw());
  #about = el('label', { class: 'soft cut' });
  #send = el('button', { type: 'button', class: 'round main', onclick: () => (this.#talk.isBusy ? tell({ stop: true }) : this.#ask()) }); // prettier-ignore
  #empty = el('div', { class: 'empty', hidden: true }, icon('Chat'), ...QUESTIONS.map((text) => button(text, () => this.#suggest(text)))); // prettier-ignore
  #bar = el('div', { class: 'bar' }, this.#speech.devices, this.#about, this.#speech.button, this.#send);
  #box = el('div', { class: 'box' }, this.#field, this.#speech.recorder, this.#bar);
  #note = el('p', { class: 'bad', role: 'alert' });

  constructor(app) {
    this.#app = app;
    this.node = el('div', { class: 'whole talk', 'data-own': true, 'data-key': 'chat' },
      el('div', { class: 'toolbar' }, this.#model, this.#right, this.#facts, this.#new),
      this.#form, this.#log, this.#note,
      el('div', { class: 'ask' }, this.#speech.question, this.#box)); // prettier-ignore
    this.#log.append(this.#empty, this.#live);
  }

  /** Called when the view is there again: an element that was taken out comes back at its top. */
  back() {
    this.#log.scrollTop = this.#isAtEnd ? this.#log.scrollHeight : this.#top;
  }
  /** Called whenever the page is drawn with this view in sight. */
  draw(isThere) {
    this.#missing = !isThere;
    if (isThere && !this.#hears) {
      this.#hears = true;
      tell({ models: true });
      tell({ voice: true });
      listen({
        heard: (lines, isNew) => {
          if (isNew) this.#clear();
          this.#missing = false;
          this.#ended = '';
          for (const line of lines) this.#take(line);
          this.#draw();
        },
        lost: () => {
          this.#missing = true;
          this.#draw();
        },
        ended: (why) => {
          this.#ended = why;
          this.#speech.lost();
          this.#talk.isBusy = false;
          this.#draw();
        },
      });
    }
    this.#draw();
  }

  #scrolled() {
    const { scrollTop, scrollHeight, clientHeight } = this.#log;
    if (!this.#log.isConnected) return;
    this.#top = scrollTop;
    this.#isAtEnd = scrollHeight - scrollTop - clientHeight < 40;
  }
  #clear() {
    this.#talk.clear();
    for (const node of this.#drawn.splice(0)) node.remove();
  }
  #take(line) {
    if (line.is === 'new') this.#clear();
    if (this.#speech.take(line)) return;
    this.#talk.take(line);
    if (line.is === 'models') this.#adding = this.#adding && !line.models.length;
  }

  #draw() {
    const talk = this.#talk;
    for (const [n, entry] of talk.entries.entries()) {
      const have = this.#drawn[n];
      if (have && (entry.is !== 'step' || have.dataset.ok !== undefined)) continue;
      const node = this.#entry(entry);
      if (have) have.replaceWith(node);
      else this.#live.before(node);
      this.#drawn[n] = node;
    }
    const { thinks = '', text = '' } = talk.live ?? {};
    const shown = text || thinks;
    this.#live.hidden = !talk.isBusy;
    this.#live.classList.toggle('soft', !text);
    if (this.#live.textContent !== (shown || '…')) this.#live.textContent = shown || '…';
    if (this.#isAtEnd) this.#log.scrollTop = this.#log.scrollHeight;

    this.#drawModels();
    this.#right.value = talk.mayAct ? 'act' : 'read';
    this.#right.disabled = this.#model.disabled = this.#new.disabled = talk.isBusy || this.#missing;
    const { read, cached, written, cost } = talk.spent;
    this.#facts.textContent = read + cached ? [`${count(read + cached)} tokens in`, `${count(written)} out`, cost > 0 && money(cost)].filter(Boolean).join('  ') : ''; // prettier-ignore
    const does = talk.isBusy ? 'Stop' : 'Send';
    if (this.#send.ariaLabel !== does) this.#send.replaceChildren(icon(does));
    this.#send.ariaLabel = does;
    this.#send.title = talk.isBusy ? 'Stop (Esc)' : 'Send (Enter). Shift+Enter begins a new line';
    this.#empty.hidden = talk.entries.length > 0 || talk.isBusy || !talk.model;
    this.#send.disabled = this.#missing || (!talk.isBusy && !talk.model);
    this.#field.disabled = this.#missing;
    this.#speech.draw(this.#missing);
    this.#bar.hidden = this.#speech.isOpen;
    this.#box.dataset.is = this.#speech.isListening ? 'hears' : talk.isBusy ? 'answers' : '';
    this.#drawAbout();
    this.#note.textContent = this.#missing ? 'This browser has no agent inside: it needs engine build 55 and the program in service/' : this.#ended || talk.refused || this.#speech.why; // prettier-ignore
    this.#note.hidden = !this.#note.textContent;
  }

  #entry(entry) {
    const open = (point) => this.#open(point);
    if (entry.is === 'asked') return el('div', { class: 'asked' }, ...prose(pointsIn(entry.text), open));
    if (entry.is === 'said') return el('div', { class: 'said' }, ...prose(entry.pieces, open));
    if (entry.is === 'thinks')
      return el('details', { class: 'thinks' }, el('summary', { class: 'soft' }, 'Thinking'), el('p', { class: 'soft' }, entry.text)); // prettier-ignore
    if (entry.is === 'waits')
      return el('p', { class: 'soft' }, `${entry.why}. Again in ${plural(entry.seconds, 'second')}`);
    if (entry.is === 'step') {
      const { tool, about, ok, letters, ms, why } = entry;
      const isOver = ok !== undefined;
      return el('div', { class: 'step', 'data-ok': isOver && String(ok), title: about },
        el('b', {}, tool), el('span', { class: 'cut soft' }, inputSaid(about)),
        el('span', { class: ok === false ? 'bad' : 'soft' }, isOver ? `${ok ? `${count(letters)} letters` : 'refused'}  ${seconds(ms)}` : '…'),
        why && el('p', { class: 'bad' }, why)); // prettier-ignore
    }
    const { how, why, steps, ms, cost } = entry;
    const facts = [steps > 0 && plural(steps, 'step'), seconds(ms ?? 0), cost > 0 && money(cost)].filter(Boolean);
    if (how === 'done') return el('p', { class: 'end soft' }, facts.join('  '));
    if (how === 'began')
      return el('p', { class: 'end' }, 'The agent was started again and does not know what stands above');
    const said = how === 'limit' ? `Limit reached: ${why}. Ask to go on` : how === 'stopped' ? 'Stopped' : why;
    return el('p', { class: how === 'failed' ? 'end bad' : 'end' }, [said, ...facts].join('  '));
  }

  #open({ event, script, line, column, step, page }) {
    if (event !== undefined && this.#app.item(event)) this.#app.event(event);
    else if (script !== undefined) this.#app.code({ script, ...(line && { line, column }) });
    else if (step !== undefined) this.#app.open('VM');
    else if (page !== undefined) this.#app.set({ page });
  }

  // The row that is open goes along with the question, unless the person takes it out.
  #drawAbout() {
    const { chosen } = this.#app.state;
    const isRow = typeof chosen === 'number';
    const was = this.#about.dataset.event;
    if (!isRow) this.#about.replaceChildren();
    else if (was !== String(chosen)) this.#about.replaceChildren(el('input', { type: 'checkbox', checked: true }), ` about event ${chosen}`); // prettier-ignore
    if (isRow) this.#about.dataset.event = chosen;
    else delete this.#about.dataset.event;
  }
  #ask() {
    const text = this.#field.value.trim();
    if (!text || this.#send.disabled) return;
    const isAbout = this.#about.querySelector('input')?.checked;
    tell({ ask: isAbout ? `${text}\n\nOpen in front of me: [event ${this.#about.dataset.event}] of "live".` : text });
    this.#field.value = '';
  }
  #suggest(text) {
    this.#field.value = text;
    this.#field.focus();
  }
  #key(e) {
    if (e.key === 'Escape') {
      if (this.#speech.isListening) this.#speech.drop();
      else if (this.#talk.isBusy) tell({ stop: true });
    }
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (this.#speech.isOpen) this.#speech.end();
    else if (!this.#talk.isBusy) this.#ask();
  }

  #drawModels() {
    const { models, model } = this.#talk;
    const names = models?.map((one) => one.name) ?? [];
    const signature = JSON.stringify([names, model?.name]);
    if (this.#model.dataset.is !== signature) {
      this.#model.dataset.is = signature;
      this.#model.replaceChildren(...names.map((name) => option(name)), option('\n', models?.length ? 'Add a model…' : 'No model'), ...(model ? [option('\r', `Remove ${model.name}`)] : [])); // prettier-ignore
      this.#model.value = model?.name ?? '\n';
    }
    const isOpen = this.#adding || (!!models && !models.length);
    if (isOpen && !this.#form.childElementCount) this.#fillForm();
    if (!isOpen) this.#form.replaceChildren();
    this.#form.hidden = !isOpen;
  }
  #choose() {
    const { value } = this.#model;
    const { model } = this.#talk;
    this.#model.value = model?.name ?? '\n';
    this.#adding = value === '\n';
    if (value === '\r') tell({ remove: model.name });
    else if (value !== '\n') {
      tell({ choose: value });
      // A conversation belongs to the model it began with.
      tell({ new: { act: this.#right.value === 'act' } });
    }
    this.#draw();
  }

  #fillForm() {
    const field = (title, name, more = {}) => el('label', { 'data-field': name }, el('span', {}, title), el('input', { name, autocomplete: 'off', spellcheck: 'false', ...more })); // prettier-ignore
    const provider = el('select', { name: 'provider', onchange: () => this.#fit() }, ...this.#talk.providers.map(({ name }) => option(name, NAMES[name] ?? name)), option(OTHER, 'Another address')); // prettier-ignore
    this.#form.replaceChildren(
      el('label', {}, el('span', {}, 'Provider'), provider),
      field('Address', 'address', { placeholder: 'https://…/v1' }),
      el('label', { 'data-field': 'format' }, el('span', {}, 'Format'), el('select', { name: 'format' }, option('openai', 'OpenAI'), option('anthropic', 'Anthropic'))),
      field('Model', 'model', { required: true }),
      field('Key', 'key', { type: 'password', autocomplete: 'new-password' }),
      el('label', {}, el('span', {}, 'Effort'), el('select', { name: 'effort' }, option('', 'as the provider sets it'), ...EFFORTS.map((level) => option(level)))),
      el('p', { class: 'soft' }, 'The key stays in the store of Windows. What the agent reads, also of pages, goes to this provider.'),
      el('div', { class: 'bar' }, el('button', { class: 'plain' }, 'Add'), this.#talk.models?.length > 0 && button('Cancel', () => this.#cancel()))); // prettier-ignore
    this.#fit();
  }
  #cancel() {
    this.#adding = false;
    this.#draw();
  }
  // Only what the chosen provider needs is in sight.
  #fit() {
    const { provider, model } = this.#form.elements;
    const isOther = provider.value === OTHER;
    for (const name of ['address', 'format']) this.#form.querySelector(`[data-field=${name}]`).hidden = !isOther;
    const needsKey = this.#talk.providers.find((one) => one.name === provider.value)?.needs_key ?? true;
    this.#form.querySelector('[data-field=key]').hidden = !needsKey;
    model.placeholder = provider.value === 'anthropic' ? 'claude-opus-5-6' : 'as the provider calls it';
  }
  #add(e) {
    e.preventDefault();
    const given = Object.fromEntries([...new FormData(this.#form)].filter(([, value]) => value));
    if (given.provider === OTHER) delete given.provider;
    else {
      delete given.address;
      delete given.format;
    }
    tell({ add: given });
  }
}
