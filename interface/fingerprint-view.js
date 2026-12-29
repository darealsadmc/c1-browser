// What a page asked the browser, by surface: each question once, what it was given, and which requests, cookies and
// messages the answer went into. Pictures a canvas gave stand above, with the recorded calls before them.
import { KINDS, bytes, count, el, fnOf, plural, since, spot } from './format.js';
import { grid } from './grid.js';
import { viewBar } from './views.js';

const DRAWN = 3; // Calls in sight for each picture
const FEW = 6; // Pictures in sight until somebody wants all
let isWhole = false;
const LONG = 1500; // Milliseconds after which it says that it is still at work
const CALLS =
  'Calls that are recorded: text and measures. Lines and shapes are not, and which canvas a call drew on is not known, so these are all since the last time a picture was read';

const NOT_COMPARED = 'not all answers compared';

const goalsOf = (into) => [...Map.groupBy(into, (w) => `${w.kind} ${w.to}`).values()];
const sayGoal = (list) => `${list[0].to || KINDS[list[0].kind]}${list.some((w) => w.sure) ? '' : ' ?'}`;
const goalText = (into) => goalsOf(into).map(sayGoal).join(', ');
const goalTitle = (into) =>
  goalsOf(into).map((list) => `${sayGoal(list)}: ${[...new Set(list.map((w) => w.field))].slice(0, 8).join(', ')}`).join('\n'); // prettier-ignore

// Buttons that lead to the request, cookie or message an answer went into.
const goals = (app, into) =>
  goalsOf(into).map((list) =>
    el(
      'button',
      { type: 'button', class: 'plain', title: goalTitle(list), onclick: () => app.event(list[0].id) },
      sayGoal(list),
    ),
  );

async function draw(canvas, url) {
  const [, type, data] = /^data:(image\/[\w+.-]+);base64,(.*)$/s.exec(url) ?? [];
  if (!data) return;
  try {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type }));
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d').drawImage(image, 0, 0);
  } catch {
    canvas.replaceWith(el('p', { class: 'soft' }, 'Cut in the recording, or no picture'));
  }
}
function card(app, picture) {
  const { id, api, url, width, height, calls, at, who, drawn, into, isMissed } = picture;
  const canvas = el('canvas');
  draw(canvas, url);
  const type = /^data:image\/([\w+.-]+)/.exec(url)?.[1].toUpperCase();
  const facts = [type, width && `${width} × ${height}`, bytes(url.length), calls > 1 && `${count(calls)} times`];
  const call = (c) =>
    el(
      'button',
      { type: 'button', class: 'cut', title: `${c.name} ${c.args}`, onclick: () => app.event(c.id) },
      el('span', { class: 'soft' }, `${c.name.split('.').at(-1)} `),
      c.args,
    );
  return el('article', { class: 'picture-card' },
    el('button', { type: 'button', class: 'picture-box', title: api, onclick: () => app.event(id) }, canvas),
    el('div', {},
      el('p', {}, facts.filter(Boolean).join('  ')),
      el('p', { class: 'soft cut', title: `${fnOf(who)} ${spot(who)}` }, `t ${since(at, app.start)}  ${fnOf(who)} ${spot(who)}`),
      into.length ? el('p', { class: 'goals' }, '→ ', ...goals(app, into)) : el('p', { class: 'soft' }, isMissed ? NOT_COMPARED : 'not recognised in anything sent or stored'),
      drawn.length > 0 && el('h3', { title: CALLS }, plural(drawn.length, 'call'), ' before it'),
      ...drawn.slice(0, DRAWN).map(call),
      drawn.length > DRAWN && el('p', { class: 'soft', title: drawn.slice(DRAWN).map((c) => `${c.name} ${c.args}`).join('\n') }, `+${count(drawn.length - DRAWN)}`))); // prettier-ignore
}

// The pictures look after themselves: they are drawn once, and not again with every new event.
export function hangPictures(app, box, pictures) {
  const key = `${pictures.map((p) => `${p.id}:${p.calls}:${p.into.length}`)} ${app.start} ${isWhole}`;
  if (!box || box.dataset.shown === key) return;
  box.dataset.shown = key;
  const turn = () => {
    isWhole = !isWhole;
    app.set({});
  };
  const more = el('button', { type: 'button', class: 'plain all-pictures', onclick: turn }, isWhole ? `Show ${FEW} pictures` : `Show all ${count(pictures.length)} pictures`); // prettier-ignore
  const shown = isWhole ? pictures : pictures.slice(0, FEW);
  box.replaceChildren(...shown.map((p) => card(app, p)), ...(pictures.length > FEW ? [more] : []));
}

// Answers that cannot all be true, one row for each topic, as src/identity.js gives them.
const SIDES = 4; // Answers in sight for each side
function contradictionRow(app, { topic, sure, why = '', sides }) {
  const answer = ({ api, where, id }) =>
    el(
      'button',
      { type: 'button', class: 'plain', title: `${api}  ${where}`, onclick: () => app.event(id) },
      where === 'page' ? api : `${api} (${where.split(' ')[0]})`,
    );
  const side = ({ says, answers }) =>
    el(
      'span',
      { class: 'side' },
      el('b', { class: 'cut', title: says }, says),
      ...answers.slice(0, SIDES).map(answer),
      answers.length > SIDES && el('span', { class: 'soft' }, `+${count(answers.length - SIDES)}`),
    );
  return el('li', { title: why }, el('span', { class: 'soft' }, sure ? topic : `${topic} ?`), ...sides.map(side));
}

// asked: the Latest with what src/surfaces.js gives, and the contradictions of src/identity.js.
export function fingerprint(app, asked) {
  const { surfaces = [], pictures = [], contradictions = [], isCut } = asked.data ?? {};
  const { surface } = app.state;
  const chosen = surfaces.some((s) => s.name === surface) ? surface : '';
  const all = surfaces.flatMap((s) => s.questions.map((q) => ({ ...q, surface: s.name })));
  const rows = all.filter((q) => !chosen || q.surface === chosen);
  const chip = (name, title, n) => [title, name === chosen, () => app.set({ surface: name }), n];
  const chips = [chip('', 'All', all.length), ...surfaces.map((s) => chip(s.name, s.name, s.questions.length))];
  const out = rows.filter((q) => q.into.length).length;
  const missed = rows.filter((q) => q.isMissed).length;
  const waits = asked.isAsking && Date.now() - asked.since > LONG;
  const facts = [
    plural(new Set(rows.map((q) => q.name)).size, 'API'),
    `${count(out)} of ${count(rows.length)} answers went out`,
    missed > 0 && `${count(missed)} of APIs with answers that were not compared`,
    isCut && 'something sent holds more values than are compared',
    contradictions.length > 0 && plural(contradictions.length, 'contradiction'),
    waits && 'comparing with what was sent…',
  ];
  const hasPictures = pictures.length > 0 && (!chosen || chosen === 'Canvas');
  const columns = [
    { key: 'surface', title: 'Surface', width: '150px', from: 1000, soft: true, value: (q) => q.surface },
    { key: 'api', title: 'API', width: 'minmax(0, 1.2fr)', value: (q) => q.api, apart: (q) => q.api },
    { key: 'args', title: 'Asked for', about: 'Arguments of the call', width: 'minmax(0, 0.8fr)', from: 640, value: (q) => q.args },
    { key: 'value', title: 'Given', about: 'What the browser answered', width: 'minmax(0, 1.4fr)', value: (q) => q.value ?? '' },
    { key: 'calls', title: 'Calls', width: '56px', num: true, from: 520, value: (q) => q.calls, text: (q) => `≥${count(q.calls)}` },
    { key: 'into', title: 'Went into', about: 'Hosts, cookies and messages that hold the answer. ? = it could be there by accident. An answer the page packed or encrypted itself is not recognised', width: 'minmax(0, 0.9fr)', from: 420, value: (q) => goalText(q.into) || null, text: (q) => goalText(q.into) || (q.isMissed ? NOT_COMPARED : '') },
    { key: 'src', title: 'Location', width: 'minmax(0, 170px)', from: 900, soft: true, value: (q) => spot(q.who) },
    { key: 't', title: 'First t', width: '76px', num: true, soft: true, from: 760, value: (q) => q.at, text: (q) => since(q.at, app.start) },
  ]; // prettier-ignore
  return el('div', { class: 'whole fingerprint' },
    viewBar(app, 'questions', chips, facts.filter(Boolean).join('  ')),
    !chosen && contradictions.length > 0 && el('ul', { class: 'contradictions', 'data-key': 'contradictions' }, ...contradictions.map((c) => contradictionRow(app, c))),
    hasPictures && el('div', { class: 'pictures', 'data-own': true, 'data-key': 'pictures' }),
    grid(app, 'questions', {
      columns, rows, empty: asked.data ? 'No question about the computer' : asked.error || 'Comparing with what was sent…',
      attributes: (q) => ({ 'data-id': q.first, chosen: app.state.chosen === q.first }),
    })); // prettier-ignore
}
