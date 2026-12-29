// The colour and the short text on a row: the form in its menu, the line in the details and the column of a table.
import { el } from './format.js';
import { LONGEST_NOTE, MARK_COLORS } from './name-lines.js';

const said = ({ by, person, created }) =>
  `${by}${person ? ' (a person)' : ''}, ${created.slice(0, 16).replace('T', ' ')}`;
export const textOf = (marks) => marks.map((m) => m.text || m.color).join('; ');

/** What a row says of its marks. It is on every row that can have one, because the menu goes by it. */
export const markOf = ([first] = []) => (first ? first.color || 'text' : '');

/** A column that is there as soon as something is marked. marksOf(row) gives its marks. */
export const markColumn = (app, marksOf) =>
  app.marks.hasAny
    ? [{ key: 'mark', title: 'Mark', width: 'minmax(0, 0.8fr)', from: 500, value: (r) => textOf(marksOf(r)) || null, text: (r) => textOf(marksOf(r)) }]
    : []; // prettier-ignore

/** save(color, text) gives false when the browser did not take it; `fault` says why. */
export function markForm(marks, { save, fault, close }) {
  const mine = marks.find((m) => m.person);
  let color = mine?.color ?? '';
  const problem = el('span', { class: 'bad' });
  const text = el('input', { class: 'name', value: mine?.text ?? '', maxlength: LONGEST_NOTE, placeholder: 'mark', 'aria-label': 'Text of the mark', autocomplete: 'off', spellcheck: 'false' }); // prettier-ignore
  const keep = async (nextColor, nextText) => {
    if (await save(nextColor, nextText)) close();
    else problem.textContent = fault();
  };
  // One press on a colour is a mark. What was typed so far goes with it. Both stay when the browser did not take them.
  const swatch = (name) =>
    el('button', { type: 'button', class: 'swatch', 'data-mark': name, title: name, 'aria-label': name, 'aria-pressed': String(name === color), onclick: ({ currentTarget }) => {
      color = name === color ? '' : name;
      for (const s of currentTarget.parentNode.children) s.setAttribute('aria-pressed', String(s.dataset.mark === color));
      keep(color, text.value.trim());
    } }); // prettier-ignore
  const onsubmit = (e) => {
    e.preventDefault();
    keep(color, text.value.trim());
  };
  return el(
    'form',
    { class: 'mark-form', onsubmit },
    el('div', { class: 'swatches', role: 'group', 'aria-label': 'Colour' }, ...MARK_COLORS.map(swatch)),
    text,
    mine && el('button', { type: 'button', class: 'plain', onclick: () => keep('', '') }, 'Remove mark'),
    ...marks.filter((m) => !m.person).map((m) => el('p', { class: 'soft', title: said(m) }, `${m.by}: ${textOf([m])}`)),
    problem,
  );
}

/** The marks in the details, each with who made it. */
export const markLines = (marks) =>
  marks.map((m) => el('p', { class: 'mark-line', 'data-mark': markOf([m]), title: said(m) }, m.text || m.color, el('span', { class: 'soft' }, `  ${said(m)}`))); // prettier-ignore
