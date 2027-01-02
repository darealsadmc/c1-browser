// One item, one API or one script, completely: its facts, what brought it about, its code, and what was sent and
// answered.
import { dump } from './copy.js';
import { callsIn, callsOf } from './counts.js';
import { ON, inWords, stopNames, stopRule, subject } from './rules.js';
import {
  answerOf,
  bytes,
  clock,
  codeName,
  count,
  el,
  file,
  fnOf,
  host,
  millis,
  opOf,
  place,
  plural,
  reading,
  resultOf,
  say,
  since,
  spot,
  targetOf,
  valueOf,
} from './format.js';
import { BodyView } from './body-view.js';
import { showLogged } from './console-view.js';
import { headOf, packedFields } from './packed-fields.js';
import { requestView } from './request-view.js';
import { KIND } from './tokens.js';

const facts = (item, start) => ({
  url: item.url && item.kind === 'send' ? item.url.slice(0, 2000) : undefined,
  value: ['store', 'console'].includes(item.kind) ? undefined : valueOf(item),
  level: item.level,
  args: item.args?.length ? item.args.map(String).join(', ') : undefined,
  category: item.group,
  module: item.module,
  calls: item.kind === 'wasm' ? count(item.total) : item.count > 1 ? count(item.count) : undefined,
  'memory at pointer': item.memory && (item.memory.text ?? item.memory.hex),
  status: item.kind === 'send' ? answerOf(item).full || 'pending' : undefined,
  closed: item.closed && [item.closed.code || '', item.closed.reason].filter(Boolean).join(' '),
  type: item.type,
  content: item.kind === 'send' ? item.holds : undefined,
  up: item.sent ? `${bytes(item.sent)} (${item.sent})` : undefined,
  down: item.received ? `${item.cut && !item.missing ? '≥' : ''}${bytes(item.received)} (${item.received})` : undefined,
  'not recorded': item.missing ? `${count(item.missing)} B` : undefined,
  duration: item.took === undefined ? undefined : millis(item.took),
  frames: item.messages,
  'local candidates': item.ownAddresses?.join(', '),
  'remote candidates': item.otherAddresses?.join(', '),
  domain: item.domain,
  size: item.kind === 'store' ? `${item.size} B` : undefined,
  rules:
    item.rules &&
    Object.entries(item.rules)
      .map(([name, value]) => (value ? `${name}=${value}` : name))
      .join('; '),
  flags: item.httpOnly && !Object.hasOwn(item.rules ?? {}, 'httponly') ? 'HttpOnly' : undefined,
  rejected: item.refused && (item.because ?? 'yes'),
  cpu: item.kind === 'run' ? millis(item.ms) : undefined,
  caller: item.who && `${fnOf(item.who)} ${spot(item.who)}`,
  offsets: item.who?.range?.join('–'),
  script: item.who?.script,
  worker: item.worker,
  world: item.world,
  pid: item.pid,
  reason: item.because,
  'exit code': item.kind === 'crash' ? item.code : undefined,
  t: `${since(item.at, start)} s  ${clock(item.at)}`,
  event: item.id,
});

export const section = (title, ...children) => [el('h3', {}, title), ...children.filter(Boolean)];

// Why there is no answer. Without it an empty section looks as if nothing had been found.
const fault = (why) => el('p', { class: 'soft' }, why);

function chainOf({ why, stack }, showCode) {
  const steps = why?.length ? why : (stack ?? []).map((who) => ({ what: '', who }));
  return el(
    'ol',
    { class: 'chain' },
    ...steps.map((s) =>
      s.gap
        ? el('li', { class: 'gap soft' }, s.gap)
        : el(
            'li',
            {},
            s.what && el('span', { class: 'soft' }, `${s.what} `),
            s.who &&
              (s.who.script === undefined
                ? el(
                    'div',
                    { title: s.who.url },
                    `${file(s.who.url)}${s.who.line ? `:${s.who.line}:${s.who.column}` : ''}`,
                  )
                : el(
                    'button',
                    { type: 'button', title: s.who.url, onclick: () => showCode(s.who) },
                    `${fnOf(s.who)} `,
                    el('span', { class: 'soft' }, spot(s.who)),
                  )),
          ),
    ),
  );
}

// Break and watch, as buttons that show whether they are on.
function orders(item, app) {
  const box = el('div', { class: 'orders' });
  const draw = () => {
    const { watch, stop } = app.rules;
    const buttons = [];
    const names = stopNames(item);
    if (names.length) {
      const on = names.every((n) => stop.some((s) => s.name === n));
      const others = stop.filter((s) => !names.includes(s.name));
      buttons.push([
        on,
        on ? 'Remove breakpoint' : 'Break on access',
        { watch, stop: on ? others : [...others, ...names.map((name) => stopRule({ name }))] },
      ]);
      const here = { site: host(app.siteOf(item)), script: item.who?.url?.split('?')[0] };
      if (!on && here.site)
        buttons.push([
          false,
          'Break here only',
          { watch, stop: [...others, ...names.map((name) => stopRule({ name, ...here }))] },
        ]);
    }
    if (item.who?.script !== undefined)
      buttons.push([undefined, 'Show in execution', () => app.execute(item.who.script)]);
    if (app.canReplay?.(item)) buttons.push([undefined, 'Replay to here', () => app.replayTo(item.id)]);
    if (subject(item) && item.kind in ON) {
      const rule = { on: item.kind, what: subject(item), site: host(app.siteOf(item)) };
      const on = watch.some((r) => inWords(r) === inWords(rule));
      buttons.push([
        on,
        on ? 'Unwatch' : 'Watch',
        { stop, watch: on ? watch.filter((r) => inWords(r) !== inWords(rule)) : [...watch, rule] },
      ]);
    }
    buttons.push([undefined, 'Mark', (e) => app.markMenu(item, e)]);
    box.replaceChildren(
      ...buttons.map(([on, text, next]) =>
        el(
          'button',
          {
            class: 'plain',
            type: 'button',
            'aria-pressed': on === undefined ? undefined : String(on),
            onclick: (e) => {
              typeof next === 'function' ? next(e) : app.setRules(next);
              draw();
            },
          },
          text,
        ),
      ),
    );
  };
  draw();
  return box;
}

// The variables of the functions that were running when the page was stopped.
const variables = (item, app) =>
  section(
    'Scope',
    ...(item.vars.length ? item.vars : [{ fn: '', vars: [] }]).map((f, n) =>
      el(
        'details',
        { open: n === 0 },
        el('summary', {}, f.fn || '(anonymous)'),
        f.vars.length
          ? el(
              'div',
              { class: 'tree' },
              ...f.vars.map(([scope, name, value, opens]) =>
                branch(item, app, [n, name], { name, value, scope, opens }),
              ),
            )
          : el('p', { class: 'soft' }, 'none (optimised out or empty)'),
      ),
    ),
  );
// One variable or property. What is in it is asked for when it is opened, as long as the page stands still.
function branch(item, app, path, { name, value, scope, opens }) {
  const row = [el('span', { class: 'soft', title: scope }, name), ': ', value];
  if (!opens || item.over) return el('div', { class: 'leaf' }, ...row);
  const inside = el('div', { class: 'tree' });
  const node = el('details', { class: 'branch' }, el('summary', {}, ...row), inside);
  node.addEventListener('toggle', async () => {
    if (!node.open || inside.childElementCount) return;
    const { properties = [], more, hex, error } = await app.look(item.pid, path).catch((e) => ({ error: e.message }));
    inside.replaceChildren(
      ...[
        error && el('p', { class: 'bad' }, error),
        ...properties.map(([key, text, deeper]) =>
          branch(item, app, [...path, key], { name: key, value: text, opens: deeper }),
        ),
        hex && el('pre', { class: 'code' }, dump(hex)),
        more > 0 && el('p', { class: 'soft' }, `${count(more)} more`),
        !error && !hex && !properties.length && el('p', { class: 'soft' }, 'empty'),
      ].filter(Boolean),
    );
  });
  return node;
}

// Not what ended it, only the last thing that was recorded.
const lastDeed = (last, maybe, choose) =>
  last
    ? section(
        maybe ? 'Among the last events' : 'Last event',
        el(
          'ol',
          { class: 'chain plainlist' },
          el(
            'li',
            {},
            el(
              'button',
              { type: 'button', onclick: () => choose(last.id) },
              say(last),
              el('span', { class: 'soft' }, ` ${clock(last.at)}`),
            ),
          ),
        ),
        el(
          'p',
          { class: 'soft' },
          `${maybe ? `${maybe} other calls went on and are only counted; any of them can be later. ` : ''}This can be the reason or only the moment.`,
        ),
      )
    : [];

const FORM = { JSON: 'JSON', form: 'form fields' };
const FIELDS = 20; // Names in a line
// A short value beside others stands there to be read, so only a body in which nothing else is says that it is short.
const undecidedTitle = ({ isAllUndecided, undecided, plain }) =>
  isAllUndecided
    ? `Too short to tell (${plural(Math.max(...undecided.map((u) => u.length ?? u.digits)), 'character')})`
    : `Written as ${FORM[plain?.as] ?? 'text'}`;
// Where a value went, or which readings a request holds and how it was put together.
function flows({ into, holds, packed }, { item, choose }) {
  const link = (id, text, note) =>
    el(
      'li',
      {},
      el('button', { type: 'button', onclick: () => choose(id) }, text, el('span', { class: 'soft' }, ` ${note}`)),
    );
  const list = (rows) => el('ol', { class: 'chain plainlist' }, ...rows);
  const out = [];
  if (into.length)
    out.push(...section('Value also in', list(into.map((i) => link(i.to, say(item(i.to)), `${i.field}, ${i.how}`)))));
  if (holds.length)
    out.push(...section('Contains API values', list(holds.map((h) => link(h.from, h.name, `${h.field}, ${h.how}`)))));
  if (packed) {
    // Without proof that their output is what was sent, they are only the calls just before it in the same functions.
    const { plain, steps: found } = packed;
    const isPart = found.length > 0 && !packed.isNear;
    const title = packed.sure
      ? 'Encoded by'
      : packed.state === 'readable'
        ? `Not encoded: ${FORM[plain?.as] ?? 'text'}`
        : packed.state === 'undecided' && !isPart
          ? undecidedTitle(packed)
          : isPart
            ? 'Encoded in part by'
            : found.length
              ? 'Encoder candidates'
              : 'Encoder unknown (no built-in used)';
    const steps = found.map((s) => link(s.id, s.name, place(s.who)));
    const closed = plain?.closed.slice(0, FIELDS).join(', ');
    const fields = packedFields(packed, { nameOf: (id) => say(item(id)), open: choose });
    if (fields.length) out.push(...section(headOf(packed), ...fields));
    else if (closed)
      out.push(
        ...section(
          `${FORM[plain.as]} with opaque values (${count(plain.closed.length)})`,
          el('p', { class: 'mono' }, closed),
        ),
      );
    out.push(
      ...section(
        title,
        list([
          ...steps,
          ...(packed.busy
            ? [link(packed.busy.id, place(packed.busy.who), `longest run before send, ${millis(packed.busy.ms)}`)]
            : []),
        ]),
      ),
    );
  }
  return out;
}

export const back = (close) => el('button', { class: 'plain back', type: 'button', onclick: close }, 'Back');
export const pairs = (all) =>
  el(
    'dl',
    {},
    ...Object.entries(all)
      .filter(([, v]) => v !== undefined && v !== false && v !== '' && v !== null)
      .flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]),
  );
const MOST = 200; // Rows of a list in here
// heads: a title, or [title, width]; rows: [cells, id of the event it opens]
export const list = (heads, rows, choose) => [
  el(
    'table',
    {},
    el(
      'thead',
      {},
      el('tr', {}, ...heads.map((h) => (Array.isArray(h) ? el('th', { width: h[1] }, h[0]) : el('th', {}, h)))),
    ),
    el(
      'tbody',
      {},
      ...rows
        .slice(0, MOST)
        .map(([cells, id]) =>
          el(
            'tr',
            { 'data-item': id, onclick: id && (() => choose(id)) },
            ...cells.map((c) => el('td', { class: 'cut', title: String(c ?? '') }, c ?? '')),
          ),
        ),
    ),
  ),
  rows.length > MOST && el('p', { class: 'soft' }, `${count(rows.length - MOST)} more`),
];
const most = (map) => [...map].sort((a, b) => b[1].n - a[1].n);
function tally(items, key) {
  const all = new Map();
  for (const i of items) {
    const k = key(i);
    const row = all.get(k) ?? { n: 0, last: i };
    row.n += callsOf(i);
    row.last = i;
    all.set(k, row);
  }
  return most(all);
}

// One API: every value it gave and every place that used it.
export function apiDetail(box, name, { items, app, choose, close }) {
  const mine = items.filter((i) => i.kind === 'take' && reading(i) === name);
  const last = mine.at(-1);
  const counted = app.counts?.has(name) ? `≥${count(app.counts.get(name).n)}` : undefined;
  if (!last) {
    box.replaceChildren(back(close), el('h2', {}, name), pairs({ calls: counted, 'calls with caller': '0' }));
    return;
  }
  const values = tally(mine, (i) => resultOf(i));
  const sites = tally(mine, (i) => `${opOf(i)}\n${fnOf(i.who)}\n${spot(i.who)}\n${i.who?.script}`);
  box.replaceChildren(
    back(close),
    el('h2', {}, name),
    pairs({
      category: last.group,
      calls: counted,
      'calls with caller': `≥${count(callsIn(mine))}`,
      events: count(mine.length),
      first: `${since(mine[0].at, app.start)} s`,
      last: `${since(last.at, app.start)} s`,
    }),
    orders(last, app),
    ...section(
      `Values (${count(values.length)})`,
      ...list(
        ['Result', 'Calls ≥'],
        values.map(([v, { n, last: i }]) => [[v, count(n)], i.id]),
        choose,
      ),
    ),
    ...section(
      `Call sites (${count(sites.length)})`,
      ...list(
        ['Function', 'Location', 'Calls ≥'],
        sites.map(([k, { n, last: i }]) => [[k.split('\n')[1], k.split('\n')[2], count(n)], i.id]),
        choose,
      ),
    ),
  );
  box.scrollTop = 0;
}

// The same code compiled again: every copy with the values that are its own, and what else differs.
const OWN = 3; // Values shown beside each copy
const TEXTS = 40;
async function showFamily(box, copies, { items, app, ask }) {
  if (copies.length < 2) return;
  const ids = [...new Set(copies.map((s) => s.text))];
  const took = Map.groupBy(
    items.filter((i) => i.kind === 'run'),
    (i) => i.who?.script,
  );
  const cost = (s) => (took.has(s.id) ? millis(took.get(s.id).reduce((n, i) => n + i.ms, 0)) : '');
  const show = (rows = []) =>
    section(
      `Compiled ${count(copies.length)} times, ${count(ids.length)} different texts`,
      ...list(
        [['Id', '40px'], ['t', '76px'], ['CPU', '62px'], ...rows.map((r) => `${r.line}:${r.column}`)],
        copies.map((s) => [
          [s.id, `${since(s.at, app.start)} s`, cost(s), ...rows.map((r) => r.values[ids.indexOf(s.text)] ?? '')],
          s.id,
        ]),
        app.script,
      ),
    );
  box.replaceChildren(...show());
  if (ids.length < 2) return;
  const found = await ask({ ask: 'differences', ids: ids.slice(0, TEXTS) });
  if (!box.isConnected) return;
  if (found.error) {
    box.replaceChildren(...show(), fault(found.error));
    return;
  }
  // Values say more than names that were made up anew.
  const telling = found.rows.toSorted((a, b) => (a.kind === KIND.name) - (b.kind === KIND.name));
  const ends = [ids[0], ids.slice(0, TEXTS).at(-1)];
  box.replaceChildren(
    ...show(telling.slice(0, OWN)),
    ...section(
      `Differences (${count(found.total)} in ${count(found.tokens)} tokens)`,
      ...list(
        [['Line:column', '84px'], ['Uses', '40px'], ...ends.map((id) => `Id ${id}`)],
        found.rows.map((r) => [[`${r.line}:${r.column}`, count(r.uses), r.values[0], r.values.at(-1)]]),
      ),
    ),
  );
}

// One script: what it cost, used and sent, and its text.
export function scriptDetail(box, id, { items, app, ask, choose, close }) {
  const key = (i) => i.who && (i.who.script ?? `?${i.who.url}`);
  const mine = items.filter((i) => String(key(i)) === String(id));
  const of = (kind) => mine.filter((i) => i.kind === kind);
  const known = app.sources.find((s) => s.id === id);
  const url = known?.url ?? mine[0]?.who.url;
  const source = el('div');
  const compiled = el('div');
  const meta = el('div');
  const used = tally(of('take'), reading);
  const functions = tally(mine, (i) => `${fnOf(i.who)}\n${i.who.line}:${i.who.column}`);
  box.replaceChildren(
    back(close),
    el('h2', { title: url }, known ? codeName(known).join('  ') : file(url, id)),
    ...(typeof id === 'number' ? [app.marks.lines({ script: id })] : []),
    meta,
    pairs({
      cpu: app.isSampled ? millis(of('run').reduce((n, i) => n + i.ms, 0)) : 'not sampled',
      apis: used.length || undefined,
      requests: of('send').length || undefined,
      cookies: of('store').length || undefined,
    }),
    el(
      'div',
      { class: 'orders' },
      el(
        'button',
        {
          class: 'plain',
          type: 'button',
          onclick: () => app.open('Trace', `script:${typeof id === 'number' ? id : url}`),
        },
        'Show in trace',
      ),
      ...[
        ['Execution tree', 'tree'],
        ['Call graph', 'graph'],
        ['Stacks', 'stacks'],
      ].map(([title, how]) =>
        el(
          'button',
          { class: 'plain', type: 'button', onclick: () => app.execute(typeof id === 'number' ? id : url, how) },
          title,
        ),
      ),
    ),
    ...(of('send').length
      ? section(
          'Requests',
          ...list(
            ['URL', 'Status'],
            of('send').map((i) => [[`${i.method} ${file(i.url)}`, i.status], i.id]),
            choose,
          ),
        )
      : []),
    ...(used.length
      ? section(
          `APIs (${count(used.length)})`,
          ...list(
            ['API', 'Last result', 'Calls ≥'],
            used.map(([n, { n: calls, last }]) => [[n, resultOf(last), count(calls)], last.id]),
            choose,
          ),
        )
      : []),
    ...(functions.length
      ? section(
          `Active functions (${count(functions.length)})`,
          ...list(
            ['Function', 'Line:column', 'Events'],
            functions.slice(0, 60).map(([k, { n, last }]) => [[...k.split('\n'), count(n)], last.id]),
            choose,
          ),
        )
      : []),
    compiled,
    source,
  );
  box.scrollTop = 0;
  if (known?.family !== undefined)
    showFamily(
      compiled,
      app.sources.filter((s) => s.family === known.family),
      { items, app, ask },
    );
  if (typeof id !== 'number') {
    source.replaceChildren(el('p', { class: 'soft' }, 'Source not recorded: compiled before recording began.'));
    return;
  }
  const text = app.small({ script: id });
  source.replaceChildren(...(text.length ? section('Source', ...text) : []));
  ask({ ask: 'script', id }).then((s) => {
    if (s.error) {
      meta.replaceChildren(fault(s.error));
      return;
    }
    meta.replaceChildren(
      pairs({
        url: s.url,
        id,
        kind: s.kind,
        size: s.size === undefined ? undefined : `${bytes(s.size)} (${s.size})`,
        'sha-256': s.sha256,
        'compiled t': `${since(s.at, app.start)} s`,
        'compiled by': s.maker && place(s.maker),
        offset: s.line || s.column ? `${s.line}:${s.column}` : undefined,
      }),
    );
    if (s.hex) source.replaceChildren(...section('Bytes', el('pre', { class: 'dump' }, dump(s.hex))));
  });
}

export function detail(box, item, { app, ask, choose, item: byId, close }) {
  const code = el('div');
  // Nothing to put here when the pane below the table shows it.
  const showCode = (who) => {
    const shown = app.small(who);
    code.replaceChildren(...(shown.length ? section(`${fnOf(who)}  ${spot(who)}`, ...shown) : []));
  };
  const went = el('div');
  const held = el('div', { class: 'held-file' });
  const chain = el('div');
  const isSend = item.kind === 'send';
  const request =
    isSend &&
    requestView(item, {
      app,
      ask,
      choose,
      close,
      facts: [pairs(facts(item, app.start)), orders(item, app)],
      own: { Values: [went], Caller: [chain, code] },
    });
  const copy = el(
    'button',
    { class: 'plain', type: 'button', onclick: (e) => app.copy(JSON.stringify(item, null, 2), e.target) },
    'Copy JSON',
  );
  box.replaceChildren(
    ...(request
      ? request.nodes
      : [
          back(close),
          el('h2', { title: targetOf(item) }, say(item)),
          el('div', { class: 'orders' }, copy),
          app.marks.lines(item),
          pairs(facts(item, app.start)),
          orders(item, app),
          ...(item.kind === 'pause'
            ? [
                !item.over &&
                  el(
                    'button',
                    {
                      class: 'plain',
                      type: 'button',
                      onclick: (e) => {
                        app.goOn(item.pid);
                        e.target.remove();
                      },
                    },
                    'Resume',
                  ),
                ...variables(item, app),
              ].filter(Boolean)
            : []),
          held,
          went,
          chain,
          code,
        ]),
  );
  box.scrollTop = 0;
  if (item.who?.script !== undefined) showCode(item.who);
  ask({ ask: 'why', id: item.id }).then((w) => {
    if (w.error) {
      chain.replaceChildren(fault(w.error));
      return;
    }
    chain.replaceChildren(...section(w.why?.length ? 'Cause' : 'Stack', chainOf(w, showCode)));
    if (!item.who && w.stack?.[0]?.script !== undefined) showCode(w.stack[0]);
  });
  // A picture of a canvas, or another file that a call got or gave.
  const readFile = (as, wide) => ask({ ask: 'fileOfCall', id: item.id, as, wide });
  if (item.kind === 'take')
    readFile().then(
      (file) =>
        file &&
        !file.error &&
        held.replaceChildren(
          ...section('File', new BodyView({ app, ask: readFile, half: 'value', open: choose }).node),
        ),
    );
  if (item.kind === 'crash') went.replaceChildren(...lastDeed(byId(item.last), item.maybeLater, choose));
  if (item.kind === 'console') showLogged(went, item, { app, ask, section });
  if (['run', 'pause', 'wasm', 'crash', 'console'].includes(item.kind)) return;
  ask({ ask: 'flows', id: item.id }).then((f) => {
    if (f.error) {
      went.replaceChildren(fault(f.error));
      return;
    }
    const found = flows(f, { item: byId, choose });
    went.replaceChildren(
      ...(found.length || !isSend ? found : [el('p', { class: 'soft' }, 'No value of a browser API recognised in it')]),
    );
    if (!request) return;
    request.counted('Values', f.total.holds);
    request.marked(f.holds);
  });
}
