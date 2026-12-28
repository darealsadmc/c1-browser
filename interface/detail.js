// One item, completely: its facts, what brought it about, the code that did it, and what was sent and answered.
import { ON, inWords, stopNames, stopRule, subject } from './rules.js';
import { bytes, clock, count, el, failure, file, host, millis, nameAndPlace, place, plural, reading, say, valueOf } from './format.js';

const facts = item => ({
  Address: item.url && item.kind === 'send' ? item.url.split('?')[0].slice(0, 500) : undefined,
  Value: item.kind === 'store' ? undefined : valueOf(item),
  Arguments: item.args?.length ? item.args.map(String).join(', ') : undefined,
  Topic: item.group,
  'Module digest': item.module,
  'Calls so far': item.kind === 'wasm' ? count(item.total) : undefined,
  'Perhaps the memory it was given': item.memory && (item.memory.text ?? item.memory.hex),
  Status: failure(item) ?? item.status,
  Type: item.type,
  Sent: item.sent ? bytes(item.sent) : undefined,
  Received: item.received ? bytes(item.received) : undefined,
  Took: item.took === undefined ? undefined : millis(item.took),
  Messages: item.messages,
  'Own addresses': item.ownAddresses?.join(', '),
  'Addresses of the other side': item.otherAddresses?.join(', '),
  Domain: item.domain,
  Refused: item.refused && (item.because ?? 'yes'),
  Times: item.count > 1 ? count(item.count) : undefined,
  'Script time': item.kind === 'run' ? millis(item.ms) : undefined,
  Worker: item.worker,
  'Run by': item.world && `${item.world}, not the page`,
  Process: item.pid,
  Because: item.because,
  'Exit code': item.kind === 'crash' ? item.code : undefined,
  At: clock(item.at),
});

const section = (title, ...children) => [el('h3', {}, title), ...children.filter(Boolean)];
const headers = list => el('dl', {}, ...list.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));
function fieldsOf(url) {
  try {
    return [...new URL(url).searchParams];
  } catch {
    return [];
  }
}
const shown = part => el('pre', {}, part.text ?? (part.packed ? `Packed with ${part.packed}; this browser cannot unpack it here.` : part.hex));

function chainOf({ why, stack }, showCode) {
  const steps = why?.length ? why : (stack ?? []).map((who, i) => ({ what: i ? 'called from' : 'done by', who }));
  return el('ol', { class: 'chain' }, ...steps.map(s => (s.gap
    ? el('li', { class: 'gap soft' }, s.gap)
    : el('li', {}, el('span', { class: 'soft' }, s.what), s.who && (s.who.script === undefined
      ? el('div', {}, file(s.who.url))
      : el('button', { type: 'button', onclick: () => showCode(s.who) }, `${s.who.fn ?? ''} `, el('span', { class: 'soft' }, `${file(s.who.url)}:${s.who.line}:${s.who.column}`)))))));
}

// "Tell me" and "stop here", as buttons that show whether they are on.
function orders(item, app) {
  const box = el('div', { class: 'orders' });
  const draw = () => {
    const { watch, stop } = app.rules;
    const buttons = [];
    const names = stopNames(item);
    if (names.length) {
      const on = names.every(n => stop.some(s => s.name === n));
      const others = stop.filter(s => !names.includes(s.name));
      buttons.push([on, on ? 'Do not stop here any more' : 'Stop when this is used again', { watch, stop: on ? others : [...others, ...names.map(name => stopRule({ name }))] }]);
      const here = { site: host(app.siteOf(item)), script: item.who?.url?.split('?')[0] };
      if (!on && here.site) buttons.push([false, 'Only for this site and script', { watch, stop: [...others, ...names.map(name => stopRule({ name, ...here }))] }]);
    }
    if (subject(item) && item.kind in ON) {
      const rule = { on: item.kind, what: subject(item), site: host(app.siteOf(item)) };
      const on = watch.some(r => inWords(r) === inWords(rule));
      buttons.push([on, on ? 'Do not tell me any more' : 'Tell me when this happens again', { stop, watch: on ? watch.filter(r => inWords(r) !== inWords(rule)) : [...watch, rule] }]);
    }
    box.replaceChildren(...buttons.map(([on, text, next]) => el('button', { class: 'plain', type: 'button', 'aria-pressed': String(on), onclick: () => { app.setRules(next); draw(); } }, text)));
  };
  draw();
  return box;
}

// The variables of the functions that were running when the page was stopped.
const variables = item => section('Variables', ...(item.vars.length ? item.vars : [{ fn: '', vars: [] }]).map((f, n) => el('details', { open: n === 0 }, el('summary', {}, f.fn || '(no name)'),
  f.vars.length ? el('dl', {}, ...f.vars.flatMap(([scope, name, value]) => [el('dt', { title: scope }, name), el('dd', {}, value)])) : el('p', { class: 'soft' }, 'None are left. The code was optimised, or it has none.'))));

// Not what ended it, only the last thing that was recorded.
const lastDeed = (last, choose) => (last ? section('The last thing it did', el('ol', { class: 'chain plainlist' }, el('li', {}, el('button', { type: 'button', onclick: () => choose(last.id) }, say(last), el('span', { class: 'soft' }, ` ${clock(last.at)}`)))), el('p', { class: 'soft' }, 'This can be the reason or only the moment.')) : []);

// Where a value went, or which readings a request holds and how it was put together.
function flows({ into, holds, packed }, { item, choose }) {
  const link = (id, text, note) => el('li', {}, el('button', { type: 'button', onclick: () => choose(id) }, text, el('span', { class: 'soft' }, ` ${note}`)));
  const list = rows => el('ol', { class: 'chain plainlist' }, ...rows);
  const out = [];
  if (into.length) out.push(...section('The same value is in', list(into.map(i => link(i.to, say(item(i.to)), `${i.field}, ${i.how}`)))));
  if (holds.length) out.push(...section('Holds what the site read', list(holds.map(h => link(h.from, h.name, `${h.field}, ${h.how}`)))));
  if (packed) {
    const title = packed.sure ? 'Packed by' : packed.steps.length ? 'Probably packed by' : 'How it was packed is not known';
    const steps = packed.steps.map(s => link(s.id, `${s.name}`, `in ${place(s.who)}`));
    const why = packed.sure ? undefined : packed.steps.length ? 'These ran just before in one of the same functions, but what they made is not what was sent.' : 'The site used code of its own, not what the browser offers for this.';
    out.push(...section(title, why && el('p', { class: 'soft' }, why), list([...steps, ...(packed.busy ? [link(packed.busy.id, place(packed.busy.who), `ran longest just before, ${millis(packed.busy.ms)}. A first place to look.`)] : [])])));
  }
  return out;
}

const back = close => el('button', { class: 'plain back', type: 'button', onclick: close }, 'Back');

// One script: what it cost, read and sent, and its text.
export function scriptDetail(box, url, { items, ask, choose, close }) {
  const mine = items.filter(i => i?.who && (i.who.url ?? '') === url);
  const of = kind => mine.filter(i => i.kind === kind);
  const [name, from] = nameAndPlace(url);
  const names = [...Map.groupBy(of('take'), reading)].sort((a, b) => b[1].length - a[1].length);
  const link = (i, text, note) => el('li', {}, el('button', { type: 'button', onclick: () => choose(i.id) }, text, el('span', { class: 'soft' }, ` ${note}`)));
  const list = rows => el('ol', { class: 'chain plainlist' }, ...rows);
  const source = el('div', {}, el('p', { class: 'soft' }, 'Reading the code'));
  box.replaceChildren(back(close), el('h2', {}, name), el('p', { class: 'soft cut', title: url }, from),
    el('dl', {}, ...Object.entries({
      'Script time': millis(of('run').reduce((n, i) => n + i.ms, 0)), Reads: plural(names.length, 'thing'), Sends: plural(of('send').length, 'request'), Cookies: of('store').length || undefined,
    }).filter(([, v]) => v !== undefined).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
    ...(of('send').length ? section('Sends', list(of('send').slice(-20).map(i => link(i, `${i.method} ${nameAndPlace(i.url)[0].slice(0, 60)}`, `${host(i.url)} ${i.status ?? ''}`)))) : []),
    ...(names.length ? section('Reads', list(names.slice(0, 30).map(([n, all]) => link(all.at(-1), n, valueOf(all.at(-1)).slice(0, 60))))) : []),
    source);
  box.scrollTop = 0;
  ask({ ask: 'script', url }).then(s => source.replaceChildren(...section(s.pieces > 1 ? `Code, the longest of ${count(s.pieces)} pieces` : `Code, ${bytes(s.size ?? 0)}${s.cut ? ', first part' : ''}`,
    s.text === undefined ? el('p', { class: 'soft' }, s.pieces ? 'This is WebAssembly; it has no text.' : 'This script was not recorded: it was loaded before the recording began.') : el('pre', {}, s.text))));
}

export function detail(box, item, { app, ask, choose, item: byId, close }) {
  const code = el('div');
  const showCode = async who => {
    const c = await ask({ ask: 'code', frame: who });
    if (c.error) {
      code.replaceChildren(el('p', { class: 'soft' }, c.error));
      return;
    }
    const word = /^[\w$]+|^./.exec(c.text.slice(c.at))?.[0] ?? '';
    const mark = el('mark', {}, word);
    const pre = el('pre', {}, el('span', { class: 'soft' }, c.before), c.text.slice(0, c.at), mark, c.text.slice(c.at + word.length), el('span', { class: 'soft' }, c.after));
    code.replaceChildren(...section(`Code of ${who.fn || '(no name)'}`), pre);
    pre.scrollTop = mark.offsetTop - pre.offsetTop - pre.clientHeight / 2;
  };
  const rest = el('div');
  const went = el('div');
  const chain = el('div');
  box.replaceChildren(
    back(close),
    el('h2', {}, say(item)),
    el('dl', {}, ...Object.entries(facts(item)).filter(([, v]) => v !== undefined && v !== false && v !== '').flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
    orders(item, app),
    ...(item.kind === 'pause' ? [!item.over && el('button', { class: 'plain', type: 'button', onclick: e => { app.goOn(item.pid); e.target.remove(); } }, 'Continue'), ...variables(item)].filter(Boolean) : []),
    went, chain, code, rest,
  );
  box.scrollTop = 0;
  if (item.who?.script !== undefined) showCode(item.who);
  ask({ ask: 'why', id: item.id }).then(w => {
    chain.replaceChildren(...section('Why it happened', chainOf(w, showCode)));
    if (!item.who && w.stack?.[0]?.script !== undefined) showCode(w.stack[0]);
  });
  if (item.kind === 'crash') went.replaceChildren(...lastDeed(byId(item.last), choose));
  if (!['run', 'pause', 'wasm', 'crash'].includes(item.kind)) ask({ ask: 'flows', id: item.id }).then(f => f.error || went.replaceChildren(...flows(f, { item: byId, choose })));
  if (item.kind === 'send') {
    const fields = fieldsOf(item.url);
    if (fields.length) code.before(...section('Sent in the address', headers(fields)));
    ask({ ask: 'body', id: item.id }).then(b => rest.replaceChildren(
      ...(b.upload ? section(`Sent, ${bytes(b.upload.size)}`, shown(b.upload)) : []),
      ...(b.messages ? section('Messages', ...b.messages.map(m => el('div', {}, el('span', { class: 'soft' }, `${m.sent ? 'sent' : 'received'}${m.what && !['text', 'binary'].includes(m.what) ? ` ${m.what}` : ''}${m.stream === undefined ? '' : ` on stream ${m.stream}`}, ${bytes(m.size)}`), shown(m)))) : []),
      ...(b.body ? section(`Answer, ${bytes(b.body.size)}${b.body.cut ? ', first part' : ''}`, shown(b.body)) : []),
      ...(b.sentHeaders?.length ? section('Request headers', headers(b.sentHeaders)) : []),
      ...(b.headers?.length ? section('Answer headers', headers(b.headers)) : []),
    ));
  }
}
