// What the recorder leaves out and how long a session is kept. The browser holds the choice, see docs/RECORDING.md,
// "Settings".
import { card, choice, siteList } from './agents.js';
import { count, el, plural } from './format.js';

const LEAST = 128; // Megabytes. A part has 64, and the oldest can only go when there is another
const MOST = 1048576;
const SIZES = `${count(LEAST)} to ${MOST.toLocaleString('en')} MB`;

const onOff = (app, name, now) => {
  const choose = (value) => () => app.setSettings({ [name]: value });
  return [
    ['Off', !now[name], choose(false)],
    ['On', now[name], choose(true)],
  ];
};
const megabytes = (app, name, label, now) =>
  el('label', { class: 'megabytes' }, el('input', {
    name, type: 'number', min: LEAST, max: MOST, step: 1, value: now[name], 'aria-label': label, title: SIZES, autocomplete: 'off',
    onchange: (e) => app.setSettings({ [name]: e.target.valueAsNumber }),
  }), ' MB'); // prettier-ignore

/** now: `settings` in the state of the browser. Gives cards for the view of recordings. */
export function settingsView(app, now) {
  const all = now.every_call === true;
  const sites = all ? [] : now.every_call;
  const row = (label, about, control) =>
    el('tr', { 'data-key': label }, el('td', { title: about }, label), el('td', {}, control));
  const chosen = (label, choices) => el('div', { class: 'levels', role: 'radiogroup', 'aria-label': label }, ...choices.map(([title, isOn, choose]) => choice(title, isOn, { onclick: choose }))); // prettier-ignore
  const size = (name, label, about) => row(label, about, megabytes(app, name, label, now));
  const pick = (label, about, choices) => row(label, about, chosen(label, choices));
  const every = [
    ['Sites', !all, () => app.setSettings({ every_call: [] })],
    ['All sites', all, () => app.setSettings({ every_call: true })],
  ];
  return [
    card('Recorder', now.restart ? 'changed: holds from the next start' : '',
      el('table', { class: 'rules settings' }, el('tbody', {},
        pick('Private windows', 'Private, guest and Tor windows. Their contents then lie on the disk. Agents never see them', onOff(app, 'private', now)),
        size('session_mb', 'Session, at most', 'The oldest parts of a session go first'),
        pick('Keep each session', 'Off: a session is removed when the browser closes, unless it was kept', onOff(app, 'keep', now)),
        size('kept_mb', 'Kept sessions, at most', 'All that "Keep each session" kept. The oldest go first; what was kept by hand is never removed'),
        pick('Every call', 'No limit on calls with a line and a value. Slower, and large', every))),
      app.unset && el('p', { class: 'bad', role: 'alert' }, app.unset)),
    !all && siteList(app, sites, { key: 'every_call', title: 'Sites with every call', about: plural(sites.length, 'site'), verb: 'Add', change: (list) => app.setSettings({ every_call: list }) }),
  ].filter(Boolean); // prettier-ignore
}
export const notTaken = `Rejected by the browser: a size is ${SIZES}, a site a host name. Nothing changed.`;
