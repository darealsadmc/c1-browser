// A request as three groups: what was sent, what came back, and what only C1 knows about it. The first two stand side
// by side; the third opens beside them.
import { notRecorded } from './body-facts.js';
import { BodyView, note } from './body-view.js';
import { hideMenu, showMenu } from './column-menu.js';
import { asCurl, asFetch, plainJson } from './copy.js';
import { asCmd, asPowerShell } from './copy-windows.js';
import { isFailed } from './counts.js';
import { isInside, step } from './field-way.js';
import { answerOf, bytes, count, el } from './format.js';
import { aroundTheGap } from './frames.js';
import { cookiesSent } from './cookie-lines.js';
import { cookiesSet, timeOf } from './request-parts.js';
import { tabs } from './tabs.js';

let third = null; // The part of the third group that is open; it stays for the next request

const none = () => el('p', { class: 'soft' }, 'none');
// An answer of which nothing was recorded is not an empty one.
const lost = (item) => item.done && item.cut && (item.unfinished ? 'not ended' : notRecorded(item.missing));
const button = (text, onclick, more = {}) => el('button', { class: 'plain', type: 'button', onclick, ...more }, text);
const pairsOf = (list, open) =>
  el('dl', {}, ...list.flatMap(([k, v, events]) => [el('dt', {}, k), el('dd', {}, v, note({ events }, open))]));
const orNone = (list) => (list.length ? pairsOf(list) : none());

function address(url) {
  const u = URL.parse(url);
  if (!u?.host) return [url];
  const part = (name, text) => el('span', { class: `url-${name}` }, text);
  return [
    part('scheme', `${u.protocol}//`),
    part('host', u.host),
    part('path', u.pathname),
    part('query', `${u.search}${u.hash}`),
  ];
}

// facts, own: { title: nodes }: what the third group holds besides the times. Gives { nodes, counted(title, n),
// marked(readings) }.
export function requestView(item, { app, ask, choose, close, facts, own }) {
  const isPeer = !/^https?:/.test(item.url);
  const query = [...(URL.parse(item.url)?.searchParams ?? [])];
  const queryBox = el('div', {}, orNone(query));
  // Which form a body is shown in stands at the end of the line of its tabs.
  const forms = { upload: el('span', { class: 'forms' }), body: el('span', { class: 'forms' }) };
  const body = (half) => {
    const read = (as, wide, isMarked) => ask({ ask: 'bodyOf', id: item.id, half, as, wide, isMarked });
    return new BodyView({ app, ask: read, half, open: choose, forms: forms[half] }).node;
  };
  const [sent, got] = ['Headers', 'Cookies', 'Body', 'Raw'].reduce(
    ([a, b], title) => [
      { ...a, [title]: el('div') },
      { ...b, [title]: el('div') },
    ],
    [{}, {}],
  );
  const frames = item.messages !== undefined && el('div');
  const request = tabs(
    'request',
    { Body: [sent.Body], Headers: [sent.Headers], Query: [queryBox], Cookies: [sent.Cookies], Raw: [sent.Raw] },
    'Request',
    { Body: forms.upload },
  );
  const response = tabs(
    'response',
    {
      Body: [got.Body],
      Headers: [got.Headers],
      Cookies: [got.Cookies],
      ...(frames && { Frames: [frames] }),
      Raw: [got.Raw],
    },
    'Response',
    { Body: forms.body },
  );
  request.count('Query', query.length);
  // Known before the worker says more, so that the halves have their widths from the beginning.
  request.count('Body', item.sent ? 1 : 0);
  if (item.done) response.count('Body', item.received || lost(item) ? 1 : 0);
  // The readings that went into the address, a header or a cookie stand behind it.
  let holds = [];
  let asked = [];
  const eventsIn = (where, name) => {
    const own = { header: name.toLowerCase(), address: step(name) }[where] ?? name;
    const field = `${where} ${own}`;
    return holds.filter((h) => h.field === field || isInside(h.field, field));
  };
  const withMarks = (where, list) =>
    list.length ? pairsOf(list.map(([k, v]) => [k, v, eventsIn(where, k)]), choose) : none(); // prettier-ignore
  const mark = () => {
    queryBox.replaceChildren(withMarks('address', query));
    sent.Headers.replaceChildren(withMarks('header', asked));
    sent.Cookies.replaceChildren(withMarks('cookie', cookiesSent(asked)));
  };
  const marked = (readings) => {
    holds = readings;
    mark();
  };

  request.node.classList.add('sent');
  response.node.classList.add('got');
  const edge = el('div', { class: 'edge', role: 'separator', 'aria-orientation': 'vertical' });
  app.edgeOfHalves(edge);
  const halves = el('div', { class: 'halves' }, request.node, edge, response.node);
  const box = el('section', { class: 'third' });
  const parts = { ...own, Time: timeOf(item, app.start), General: facts };
  const buttons = Object.keys(parts).map((title) => button(title, () => openThird(third === title ? null : title)));
  function openThird(title) {
    third = title;
    buttons.forEach((b, n) => b.setAttribute('aria-pressed', String(Object.keys(parts)[n] === title)));
    box.replaceChildren(...(title ? [el('h3', {}, title), ...parts[title]] : []));
    if (title) halves.append(box);
    else box.remove();
  }
  openThird(third in parts ? third : null);

  let answer; // What was asked for the body said. Without the sent headers a command would be another request
  const copies = button('Copy as', showCopies, { class: 'plain copies', 'aria-haspopup': 'menu' });
  const side = button('', () => app.arrange(), { class: 'icon arrange', title: 'Request below the list or beside it', 'aria-label': 'Change arrangement' }); // prettier-ignore
  const { state, full } = answerOf(item);
  const head = el(
    'header',
    { class: 'request-head' },
    button('Back', close, { class: 'plain back' }),
    el(
      'span',
      { class: 'labels' },
      el('strong', {}, item.method),
      el('strong', { class: isFailed(item) ? 'bad' : undefined, 'data-state': state, title: item.beside ?? (full || undefined) }, full || 'pending'), // prettier-ignore
    ),
    el('span', { class: 'address', title: item.url }, ...address(item.url)),
    el(
      'span',
      { class: 'acts' },
      el('span', { class: 'own', role: 'group', 'aria-label': 'What C1 knows' }, ...buttons),
      copies,
    ),
    side,
    button('×', close, { class: 'plain close', title: 'Close (Esc)' }),
  );

  // The menu closes when something was copied, and its button says so. Why nothing was copied stands on the line that
  // was pressed.
  function showCopies() {
    const { left, bottom } = copies.getBoundingClientRect();
    const line = (name, act, more) => button(name, (press) => act(press.target), { 'data-copy': name, ...more });
    const copied = (text) => (node) => app.copy(text(), copies).then(hideMenu, () => app.refuse('press again', node));
    const command = (name) =>
      line(name, (node) => copyCommand(name, node), { title: titleOf(name, item, answer ?? {}), disabled: !answer });
    showMenu(
      left,
      bottom + 2,
      line(
        'URL',
        copied(() => item.url),
      ),
      ...(isPeer ? [] : Object.keys(COMMANDS).map(command)),
      line(
        'JSON',
        copied(() => plainJson(item, 2)),
        { title: 'Copy the event as JSON' },
      ),
    );
  }
  // The body in the panel can be a part of it, so all of it is asked for. Another request opened meanwhile ends it:
  // the clipboard does not change behind the back of somebody who went on.
  async function copyCommand(name, node) {
    const whole = await ask({ ask: 'upload', id: item.id });
    if (!copies.checkVisibility() || !node.checkVisibility()) return; // A closed panel is hidden, not gone
    const { make, instead } = COMMANDS[name];
    const text = whole.isCut || whole.error ? undefined : make(item, { sentHeaders: asked, upload: whole.upload });
    // A browser lets a page copy for a few seconds after a press.
    if (text !== undefined) app.copy(text, copies).then(hideMenu, () => app.refuse('press again', node));
    else if (whole.isCut)
      app.refuse(whole.missing === undefined ? 'part of the body is missing' : `${whole.missing.toLocaleString('en')} bytes missing`, node); // prettier-ignore
    else app.refuse(whole.error ?? `take ${instead}`, node);
  }
  ask({ ask: 'body', id: item.id }).then((b) => {
    const { headers: answered = [] } = b;
    asked = b.sentHeaders ?? [];
    answer = b;
    const set = cookiesSet(answered);
    mark();
    request.count('Headers', asked.length);
    request.count('Cookies', cookiesSent(asked).length);
    const put = (part, group, title, n, ...nodes) => {
      part[title].replaceChildren(...nodes);
      group.count(title, n);
    };
    put(got, response, 'Headers', answered.length, orNone(answered));
    put(
      got,
      response,
      'Cookies',
      set.length,
      orNone(set.map((c) => [c.name, [c.value, c.more].filter(Boolean).join('; ')])),
    );
    put(sent, request, 'Body', b.upload ? 1 : 0, b.upload ? body('upload') : none());
    const unopened = b.body?.packed && el('p', { class: 'soft' }, `content-encoding ${b.body.packed}: no decoder here`);
    const nothing = lost(item) ? el('p', { class: 'bad' }, lost(item)) : none();
    put(got, response, 'Body', b.body ? 1 : 0, unopened || (b.body ? body('body') : nothing));
    put(
      sent,
      request,
      'Raw',
      1,
      rawOf([`${item.method} ${item.url}`, ...asked.map(([k, v]) => `${k}: ${v}`)], b.upload),
    );
    put(
      got,
      response,
      'Raw',
      answered.length ? 1 : 0,
      rawOf([answerOf(item).full, ...answered.map(([k, v]) => `${k}: ${v}`)], b.body, lost(item)),
    );
    if (frames) {
      const list = b.messages ?? [];
      frames.replaceChildren(...(list.length ? withLeftOut(list, item.messages) : [none()]));
      response.count('Frames', Math.max(list.length, item.messages));
    }
  });
  const counted = (title, n) => {
    const b = buttons[Object.keys(parts).indexOf(title)];
    b.classList.toggle('soft-tab', !n);
    b.replaceChildren(title, ...(n ? [el('span', { class: 'soft' }, ` ${n}`)] : []));
  };
  return { nodes: [head, app.marks.lines(item), halves], counted, marked };
}

// make() gives nothing for a request that this shell cannot hold; `instead` can.
const COMMANDS = {
  'cURL (bash)': { make: asCurl },
  'cURL (cmd)': { make: asCmd, instead: 'PowerShell' },
  'cURL (PowerShell)': { make: asPowerShell, instead: 'bash' },
  fetch: { make: asFetch },
};

// Nothing keeps both kinds of cmd from reading a `!`: where delayed expansion is on, !PATH! is a variable.
export function titleOf(name, item, details) {
  const title = `Copy as ${name}`;
  const { make, instead } = COMMANDS[name];
  const isRead = make === asCmd && make(item, details)?.includes('!');
  return isRead ? `${title}. cmd /v:on replaces !NAME!; ${instead} does not` : title;
}

// Line by line as it was recorded. HTTP/2 has no such text, so the first line names no version.
function rawOf(lines, part, missing) {
  const text = part?.text ?? (part?.hex && `(${bytes(part.size)} that are not text)`);
  return el(
    'pre',
    {},
    [...lines, ...(text ? ['', text] : [])].join('\n'),
    part?.cut && el('span', { class: 'soft' }, `\n… of ${bytes(part.size)}`),
    missing && el('span', { class: 'bad' }, `\n\n${missing}`),
  );
}
function withLeftOut(list, total) {
  const { first, last, left } = aroundTheGap(list, total);
  const gap = left > 0 && el('p', { class: 'soft' }, `${count(left)} messages between these are not shown`);
  return [...first.map(frameOf), gap, ...last.map(frameOf)].filter(Boolean);
}
function frameOf(m) {
  const kind = m.what && !['text', 'binary'].includes(m.what) ? ` ${m.what}` : '';
  const stream = m.stream === undefined ? '' : ` on stream ${m.stream}`;
  const head = el('span', { class: 'soft' }, `${m.sent ? 'sent' : 'received'}${kind}${stream}, ${bytes(m.size)}`);
  return el('div', {}, head, el('pre', {}, m.text ?? m.hex));
}
