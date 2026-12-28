// One function with who called it and what it called, and one exact stack with everything it did.
import { count, el, file, fnOf, millis, opOf, bytes, place, resultOf, spot, targetOf } from './format.js';
import { back, list, pairs, section } from './detail.js';

// The text of a function, with the place inside it that is asked for.
function codeOf(ask, who) {
  const box = el('div');
  ask({ ask: 'code', frame: who }).then((c) => {
    if (c.error) {
      box.replaceChildren(el('p', { class: 'soft' }, c.error));
      return;
    }
    const word = /^[\w$]+|^./.exec(c.text.slice(c.at))?.[0] ?? '';
    const mark = el('mark', {}, word);
    const pre = el('pre', {}, c.text.slice(0, c.at), mark, c.text.slice(c.at + word.length));
    box.replaceChildren(...section(`${fnOf(who)}  ${spot(who)}${c.whole ? '' : '  (part)'}`), pre);
    pre.scrollTop = mark.offsetTop - pre.offsetTop - pre.clientHeight / 2;
  });
  return box;
}

export async function functionDetail(box, name, { app, ask, about, choose, close }) {
  const { node, callers, callees, own, ms, error } = await ask({ ask: 'function', key: name, ...about });
  if (app.state.chosen !== `function ${name}`) return; // Something else was opened meanwhile
  if (error || !node) {
    box.replaceChildren(back(close), el('p', { class: 'soft' }, error ?? 'No recorded event with this function on its stack'));
    return;
  }
  const { who } = node;
  const links = (title, rows, at) => section(`${title} (${count(rows.length)})`, ...list(['Function', at, 'Events'], rows.map((r) => [[place(r.who), r.sites.join('  '), count(r.n)], r.key]), (key) => app.function(key)));
  const events = own.map((id) => app.item(id)).filter(Boolean);
  box.replaceChildren(
    back(close),
    el('h2', { title: who.url }, `${fnOf(who)} ${spot(who)}`),
    pairs({ script: file(who.url, who.script), 'script id': who.script, offsets: who.range?.join('–'), 'events, itself or below': count(node.steps), 'events of its own': count(node.own), 'requests, itself or below': node.sends || undefined, 'cpu as entry': ms ? millis(ms) : undefined }),
    el('div', { class: 'orders' }, ...[['Execution tree', 'tree'], ['Call graph', 'graph'], ['Stacks', 'stacks']].map(([title, how]) => el('button', { class: 'plain', type: 'button', onclick: () => app.execute(who.script ?? who.url, how) }, title))),
    ...(callers.length ? links('Called by', callers, 'Called at') : []),
    ...(callees.length ? links('Calls', callees, 'Called at') : []),
    ...(events.length ? section(`Events of its own (${count(events.length)})`, ...list(['Call', 'Result', '#'], events.map((i) => [[`${opOf(i)} ${targetOf(i)}`, resultOf(i), i.id], i.id]), choose)) : []),
    codeOf(ask, who),
  );
  box.scrollTop = 0;
}

export function stackDetail(box, group, { app, ask, choose, close }) {
  if (!group) return;
  const code = el('div');
  const show = (who) => code.replaceChildren(codeOf(ask, who));
  const events = group.events.map((id) => app.item(id)).filter(Boolean);
  const uploads = new Map(group.uploads.map((u) => [u.id, u]));
  const sends = events.filter((i) => i.kind === 'send');
  const others = events.filter((i) => i.kind !== 'send');
  const text = group.stack.map((who) => `${fnOf(who)} (${who.url || `VM${who.script}`}:${who.line}:${who.column})`).join('\n');
  box.replaceChildren(
    back(close),
    el('h2', {}, `${fnOf(group.stack[0])} ${spot(group.stack[0])}`),
    pairs({ depth: group.stack.length, events: count(group.events.length), 'calls with caller': group.calls ? `≥${count(group.calls)}` : undefined, apis: group.apis.length || undefined, requests: sends.length || undefined, up: group.up ? bytes(group.up) : undefined }),
    el('div', { class: 'orders' }, el('button', { class: 'plain', type: 'button', onclick: (e) => app.copy(text, e.target) }, 'Copy stack'), el('button', { class: 'plain', type: 'button', onclick: (e) => app.copy(JSON.stringify(group, null, 2), e.target) }, 'Copy JSON')),
    ...section('Stack', el('ol', { class: 'chain' }, ...group.stack.map((who) => el('li', {}, el('button', { type: 'button', title: who.url, onclick: () => show(who) }, `${fnOf(who)} `, el('span', { class: 'soft' }, spot(who))))))),
    code,
    ...(sends.length ? section(`Requests (${count(sends.length)})`, ...list(['Request', 'Body SHA-256', 'Up'], sends.map((i) => [[`${i.method} ${file(i.url)}`, `${uploads.get(i.id)?.sha256 ?? 'no body'}${uploads.get(i.id)?.cut ? ' (first part)' : ''}`, i.sent ? bytes(i.sent) : ''], i.id]), choose)) : []),
    ...(others.length ? section(`Calls (${count(others.length)})`, ...list(['Call', 'Result', '#'], others.map((i) => [[`${opOf(i)} ${targetOf(i)}`, resultOf(i), i.id], i.id]), choose)) : []),
  );
  box.scrollTop = 0;
}
