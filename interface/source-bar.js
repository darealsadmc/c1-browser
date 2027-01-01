// Pinned sources as buttons above the view while the list of sources is closed, and how much the muted ones hide. The
// lists are in pins.js.
import { showMenu } from './column-menu.js';
import { count, el, file } from './format.js';
import { termFor } from './pins.js';

const WORDS = { host: 'host', script: 'script', function: 'function' };
const button = (text, onclick, more = {}) => el('button', { type: 'button', class: 'plain', onclick, ...more }, text);
export function nameOf({ kind, value }) {
  if (kind === 'host') return value;
  if (kind === 'script') return file(value);
  const at = value.indexOf(' ');
  return `${value.slice(0, at)}  ${file(value.slice(at + 1))}`;
}

// app: { state, set }, toggle(list, source). `app.state.source` is the word of the filter for the one that was pressed.
export function sourceBar(app, { pinned }, { toggle }) {
  const { source: chosen } = app.state;
  const pin = (source) => {
    const term = termFor(source);
    const isOn = chosen === term;
    return el(
      'span',
      { class: 'pin', 'data-key': term },
      button(nameOf(source), () => app.set({ source: isOn ? '' : term }), { 'aria-pressed': String(isOn), title: `Only this ${WORDS[source.kind]}: ${source.value}` }), // prettier-ignore
      button('×', () => toggle('pinned', source), { class: 'plain off', title: 'Unpin', 'aria-label': `Unpin ${nameOf(source)}` }), // prettier-ignore
    );
  };
  const isPinned = pinned.some((source) => termFor(source) === chosen);
  const only = () =>
    button(`${chosen} ×`, () => app.set({ source: '' }), { 'data-key': 'only', title: 'Show all sources' });
  return [...pinned.map(pin), ...(chosen && !isPinned ? [only()] : [])];
}
// hidden: events that only the muted sources keep out of sight.
export function mutedButton({ muted }, { toggle, hidden }) {
  const list = (e) => {
    const { left, bottom } = e.target.getBoundingClientRect();
    const row = (source) =>
      button(`${WORDS[source.kind]}  ${nameOf(source)}`, () => {
        toggle('muted', source);
        document.getElementById('menu').hidden = true;
      }, { title: `Show again: ${source.value}` }); // prettier-ignore
    showMenu(left, bottom + 2, el('p', { class: 'soft' }, 'Show again'), ...muted.map(row));
  };
  return button(`${count(muted.length)} muted, ${count(hidden)} events hidden`, list, { 'data-key': 'muted', 'aria-haspopup': 'menu', title: muted.map(nameOf).join('\n') }); // prettier-ignore
}

// The menu of a row: what it comes from can be pinned or muted. `first` stands above that.
export function sourceMenu({ pinned, muted }, sources, { toggle, x, y, first }) {
  const isIn = (list, source) => list.some((s) => s.kind === source.kind && s.value === source.value);
  const act = (list, source, words) =>
    button(`${words[Number(isIn(list === 'pinned' ? pinned : muted, source))]} ${WORDS[source.kind]}  ${nameOf(source)}`, () => {
      toggle(list, source);
      document.getElementById('menu').hidden = true;
    }, { title: source.value }); // prettier-ignore
  const rows = sources.flatMap((s) => [act('pinned', s, ['Pin', 'Unpin']), act('muted', s, ['Mute', 'Show again:'])]);
  showMenu(x, y, ...[first, ...rows].filter(Boolean));
}
