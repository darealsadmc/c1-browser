// Speaking instead of typing: the microphone, the recorder that shows the voice, and the question whether the program
// for it may be fetched. What was said goes into the field and is never sent by itself.
import { tell } from './conversation.js';
import { el } from './format.js';
import { icon } from './icons.js';
import { Wave } from './voice-wave.js';

const CHOSEN = 'microphone'; // The names under which the choices of the person are kept
const SPOKEN = 'spoken';
const NAMES = new Intl.DisplayNames('en', { type: 'language' });
const MOST = 300; // Seconds. The service ends by itself then
const SIGNS = { headset: 'Headset', headphones: 'Headphones' };
const button = (text, onclick) => el('button', { type: 'button', class: 'plain', onclick }, text);
const round = (sign, onclick, more) => el('button', { type: 'button', class: 'round', onclick, ...more }, icon(sign));
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export class Speech {
  why = '';
  question = el('div', { class: 'bar', hidden: true });
  button = round('Microphone', () => this.#press(), { class: 'round speak' });
  #wave = new Wave();
  #time = el('span', { class: 'time' });
  #said = el('span', { class: 'soft', role: 'status' });
  #drop = round('Delete', () => this.drop(), { title: 'Throw away (Esc)', 'aria-label': 'Throw away' });
  #done = round('Done', () => this.end(), { class: 'round main', title: 'Write it down (Enter)', 'aria-label': 'Write it down' }); // prettier-ignore
  recorder = el('div', { class: 'recorder', role: 'group', 'aria-label': 'Recording', hidden: true },
    this.#drop, el('span', { class: 'dot' }), this.#time, this.#said, this.#wave.node, this.#done); // prettier-ignore
  /** Which microphone is used, and where sound goes */
  devices = el('div', { class: 'devices soft', hidden: true });
  #select = el('select', { 'aria-label': 'Microphone', onchange: () => this.#choose() });
  #language = el('select', {
    'aria-label': 'Language that is spoken',
    onchange: () => this.#speak(this.#language.value),
  });
  #spoken = localStorage.getItem(SPOKEN) ?? new Intl.Locale(navigator.language).language;
  #field;
  #changed;
  #state = ''; // missing, loading, ready, busy for another page, and here also listening and writing
  #size = 0;
  #percent = 0;
  #microphones = [];
  #output = null;
  #begun = 0;
  #clock = 0;
  #before = null; // What the field held, and where the words go
  // The lines of earlier recordings come again when the page is opened. Only what this page began counts.
  #isAsked = false;

  /** `changed` is called when something outside of a line from the service has to be drawn. */
  constructor(field, changed) {
    this.#field = field;
    this.#changed = changed;
    // Nobody could see any more that the microphone is open.
    addEventListener('pagehide', () => this.drop());
    this.#done.prepend(this.#wave.ring);
  }
  /** Asks how it stands with the language that is spoken. */
  look() {
    tell({ voice: true, language: this.#spoken });
  }
  get isListening() {
    return this.#state === 'listening';
  }
  get isOpen() {
    return this.isListening || this.#state === 'writing';
  }
  get #microphone() {
    const chosen = localStorage.getItem(CHOSEN);
    return this.#microphones.find((one) => one.id === chosen) ?? this.#microphones[0];
  }
  // Whether the line was for it
  take(line) {
    if (line.is === 'voice') {
      // The answer to another page, which was opened meanwhile
      if (line.state === 'busy' && this.#isAsked) return true;
      if (this.#size !== line.size) this.question.replaceChildren(); // It names the size
      this.#size = line.size;
      this.#percent = line.percent ?? 0;
      this.#rest(line.state, line.why);
    } else if (line.is === 'languages') {
      const named = line.languages.map((value) => ({ value, name: NAMES.of(value) }));
      named.sort((a, b) => a.name.localeCompare(b.name));
      this.#language.replaceChildren(...named.map(({ value, name }) => el('option', { value }, name)));
      if (!line.languages.includes(this.#spoken)) this.#speak('en');
      this.#language.value = this.#spoken;
    } else if (line.is === 'devices') {
      this.#microphones = line.microphones;
      this.#output = line.output;
      this.#drawDevices();
    } else if (line.is === 'heard') {
      if (this.#isAsked) this.#write(line.text, true);
      this.#rest('ready', this.#isAsked && !line.text ? 'Nothing was heard. Is this the right microphone, and is it on?' : ''); // prettier-ignore
    } else if (line.is === 'writes') {
      if (this.#isAsked && this.isListening) this.#write(line.text);
    } else if (line.is === 'hears') {
      if (!this.#isAsked || !this.isListening) return true;
      this.#begun ||= performance.now();
      this.#wave.add(line.level / 100);
      if (!this.recorder.isConnected) this.drop();
    } else return false;
    return true;
  }
  #rest(state, why = '') {
    Object.assign(this, { why });
    this.#state = state;
    this.#isAsked = false;
    this.#putBack();
    clearInterval(this.#clock);
    this.#wave.clear();
  }
  drop() {
    if (this.#isAsked) tell({ listen: 'drop' });
  }
  end() {
    if (!this.isListening) return;
    this.#state = 'writing';
    clearInterval(this.#clock);
    this.#wave.send();
    this.#field.focus(); // The button is off now, and the words come into the field
    tell({ listen: false });
    this.#changed();
  }
  /** The program ended. */
  lost() {
    this.#rest('');
  }

  #press() {
    if (this.#state === 'missing') this.question.hidden = !this.question.hidden;
    else if (this.#state === 'ready') {
      this.#isAsked = true;
      const { value, selectionStart: from, selectionEnd: to } = this.#field;
      this.#before = { value, from, to };
      this.#field.readOnly = true;
      this.#state = 'listening';
      this.why = '';
      this.#begun = 0;
      this.#wave.clear();
      this.#clock = setInterval(() => this.#tick(), 200);
      tell({ listen: true, ...(this.#microphone && { microphone: this.#microphone.id }) });
    }
    this.#changed();
    this.#field.focus();
  }
  #tick() {
    const seconds = this.#begun ? (performance.now() - this.#begun) / 1000 : 0;
    this.#time.textContent = clock(seconds);
    const left = MOST - seconds;
    this.#said.textContent = this.#begun ? (left < 30 ? `${Math.max(0, Math.ceil(left))} s left` : '') : 'Opening…';
  }
  // Where the cursor stood, with a space to the words around it. `isAll`: nothing more comes.
  #write(text, isAll = false) {
    const field = this.#field;
    const { value, from, to } = this.#before;
    const before = from > 0 && !/\s/.test(value[from - 1]) ? ' ' : '';
    const after = to < value.length && !/\s/.test(value[to]) ? ' ' : '';
    const words = text && before + text + after;
    field.value = value.slice(0, from) + (words || value.slice(from, to)) + value.slice(to);
    const end = words ? from + words.length : to;
    field.setSelectionRange(end, end);
    if (!isAll) return;
    this.#before = null;
    if (!text) return;
    field.classList.add('said');
    field.onanimationend = () => field.classList.remove('said');
  }
  // While somebody speaks the field belongs to the words. After that it can be written in again, and what was thrown
  // away is gone.
  #putBack() {
    const { value, from, to } = this.#before ?? {};
    if (this.#before) {
      this.#field.value = value;
      this.#field.setSelectionRange(from, to);
    }
    this.#before = null;
    this.#field.readOnly = false;
  }

  #choose() {
    localStorage.setItem(CHOSEN, this.#select.value);
    this.#drawDevices();
  }
  #speak(language) {
    this.#spoken = language;
    localStorage.setItem(SPOKEN, language);
    this.look();
  }
  #drawDevices() {
    const used = this.#microphone;
    const output = this.#output;
    this.#select.replaceChildren(...this.#microphones.map((one) => el('option', { value: one.id }, one.name)));
    if (used) this.#select.value = used.id;
    // The button for speaking has the microphone already.
    const sign = used?.kind === 'headset' && icon('Headset');
    this.devices.replaceChildren(
      el('label', { title: used ? `Records with ${used.name}` : '' }, sign, used ? this.#select : 'No microphone is connected'),
      this.#language,
      ...(output ? [el('span', { class: 'output', title: `Sound goes to ${output.name}` }, icon(SIGNS[output.kind] ?? 'Speakers'), el('span', { class: 'cut' }, output.name))] : [])); // prettier-ignore
  }

  draw(isMissing) {
    const { isListening, isOpen } = this;
    const has = this.#microphones.length > 0;
    const sign = has ? 'Microphone' : 'No microphone';
    if (this.button.dataset.sign !== sign) {
      this.button.dataset.sign = sign;
      this.button.replaceChildren(icon(sign));
    }
    const isLoading = this.#state === 'loading';
    const isBusy = this.#state === 'busy';
    this.button.hidden = this.devices.hidden = !this.#state || isOpen;
    this.button.disabled = isMissing || isLoading || isBusy || !has;
    const title = has ? 'Speak. The sound stays on this computer' : 'No microphone is connected';
    Object.assign(this.button, { title, ariaLabel: 'Speak' });
    if (isOpen && this.recorder.hidden) {
      this.#time.textContent = '0:00';
      this.#said.textContent = 'Opening…';
    }
    this.recorder.hidden = !isOpen;
    this.recorder.dataset.is = this.#state;
    if (this.#state === 'writing') this.#said.textContent = 'Writing…';
    this.#drop.disabled = this.#done.disabled = !isListening;
    this.#drawQuestion(isLoading);
  }
  #drawQuestion(isLoading) {
    const isMissing = this.#state === 'missing';
    if (!isMissing && !isLoading) {
      this.question.hidden = true;
      this.question.replaceChildren();
    } else if (isLoading) {
      this.question.hidden = false;
      this.question.replaceChildren(el('progress', { max: 100, value: this.#percent, 'aria-label': 'Loading' }), el('span', { class: 'soft' }, `Loading ${this.#percent} %`)); // prettier-ignore
    } else if (!this.question.querySelector('button')) {
      const size = Math.round(this.#size / 1e6);
      this.question.replaceChildren(
        el('span', { class: 'cut soft' }, `Speech becomes text on this computer, with TinyASR: ${size} MB from huggingface.co`),
        button('Install', () => tell({ install_voice: true })),
        button('Cancel', () => (this.question.hidden = true))); // prettier-ignore
    }
  }
}
