// The name of a function or a VM handler, with what it does: who gave it, who agrees, and a form for another one.
import { el } from './format.js';
import { NAME_STATES } from './known-names.js';
import { isName, LONGEST_NOTE } from './name-lines.js';

const RULE = 'Up to 60 letters, digits, spaces and . _ $ -, beginning with a letter';
const day = (created) => created.slice(0, 16).replace('T', ' ');
const said = (e) => `${e.by}${e.person ? ' (a person)' : ''}`;

function known(names, entry, fault) {
  const check = async (agrees) => {
    fault.textContent = (await names.check(entry.id, agrees)) ? '' : names.error;
  };
  const press = (text, agrees, title) =>
    el('button', { type: 'button', class: 'plain', title, onclick: () => check(agrees) }, text);
  return [
    el(
      'p',
      {},
      el('strong', {}, entry.name),
      el('span', { class: 'soft', title: NAME_STATES[entry.state] }, `  ${entry.state}  ${said(entry)}, ${day(entry.created)}`),
    ),
    entry.note && el('p', {}, entry.note),
    ...entry.refs.map((r) => el('p', { class: 'soft' }, r)),
    ...entry.checks.map((c) => el('p', { class: 'soft' }, `${said(c)} ${c.agrees ? 'agrees' : 'does not agree'}${c.why ? `: ${c.why}` : ''}`)),
    ...entry.earlier.map((e) => el('p', { class: 'soft' }, `other name: ${e.name}, ${said(e)}, ${day(e.created)}`)),
    !entry.person && el('p', {}, press('Agree', true, 'A person looked at it and agrees'), press('Disagree', false, 'A person looked at it and does not agree')),
  ].filter(Boolean); // prettier-ignore
}

/** names: given-names.js. thing: { kind, script, start, end | opcode }. saved() is called when the browser took it. */
export function nameForm(names, thing, saved = () => {}) {
  const entry = names.of(thing);
  const key = `name ${thing.start} ${thing.opcode ?? thing.end} ${entry?.id ?? ''} ${entry?.state ?? ''}`;
  const name = el('input', {
    class: 'name',
    value: entry?.name ?? '',
    placeholder: 'name',
    title: RULE,
    'aria-label': 'Name',
    spellcheck: 'false',
    autocomplete: 'off',
  });
  const note = el('textarea', {
    rows: 2,
    maxlength: LONGEST_NOTE,
    placeholder: 'what it does',
    'aria-label': 'What it does',
    spellcheck: 'false',
  });
  note.value = entry?.note ?? '';
  const fault = el('span', { class: 'bad' });
  const save = el('button', { type: 'submit', class: 'plain' }, 'Save name');
  const onsubmit = async (e) => {
    e.preventDefault();
    const text = name.value.trim();
    fault.textContent = isName(text) ? '' : RULE;
    if (!isName(text)) return;
    save.disabled = true;
    if (await names.name(thing, text, note.value.trim())) saved();
    else fault.textContent = names.error;
    save.disabled = false;
  };
  return el(
    'div',
    { 'data-key': key, 'data-own': true },
    ...(entry ? known(names, entry, fault) : []),
    el('form', { class: 'name-form', onsubmit }, name, note, save, fault),
  );
}
