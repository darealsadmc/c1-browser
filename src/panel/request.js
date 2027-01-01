// One request: what is in it, which reading each field came from, and who packed it.
import { explain, VIEWS } from './chat.js';
import { bytes, el, more, plainButton, shortFile, textOf, tile, whoOf } from './parts.js';

const field = (item) =>
  el(
    'div',
    { class: 'line pair' },
    el(
      'div',
      { class: 'cut' },
      el('code', { title: textOf(item.field) }, textOf(item.field)),
      el('br'),
      el('span', { class: 'soft' }, item.how),
    ),
    el(
      'div',
      { class: 'cut' },
      el('code', { title: textOf(item.data?.value) }, item.api ?? textOf(item.data) ?? item.did),
      el('br'),
      el(
        'span',
        { class: 'soft' },
        `${item.sure ? 'exact' : 'weak match'}${whoOf(item.who) && ` · ${whoOf(item.who)}`}`,
      ),
    ),
    plainButton('Explain', () => explain(item.event)),
  );

VIEWS.request = ({ followed: f, holds, packed }) => {
  const url = textOf(f.data);
  return [
    el(
      'header',
      {},
      el('b', { class: 'cut', title: url }, `${textOf(f.method)} ${shortFile(url)}`),
      plainButton('Explain', () => explain(f.event)),
    ),
    el(
      'dl',
      { class: 'tiles' },
      tile('status', [f.status, textOf(f.error)].filter(Boolean).join(' ') || 'pending'),
      tile('up', bytes(f.sent ?? 0)),
      tile('fields traced', String(holds?.total ?? 0)),
      tile(
        'encoder',
        packed?.steps?.length ? `${packed.steps.length} step${packed.steps.length > 1 ? 's' : ''}` : 'unknown',
      ),
    ),
    el(
      'section',
      {},
      el('h2', {}, 'API values in the payload'),
      holds?.items?.length
        ? [...holds.items.map(field), more(holds.total, holds.items.length)]
        : el('p', { class: 'soft' }, 'none found (encrypted, or server data only)'),
    ),
    packed?.steps?.length &&
      el(
        'section',
        { class: 'lines' },
        el('h2', {}, packed.sure ? 'Encoded by' : packed.isNear ? 'Encoder candidates' : 'Encoded in part by'),
        packed.steps.map((s, n) =>
          el(
            'div',
            { class: 'line' },
            el('span', { class: 'soft num' }, String(n + 1)),
            el(
              'div',
              { class: 'cut' },
              el('code', {}, s.api ?? textOf(s.name)),
              el('br'),
              el('span', { class: 'soft' }, whoOf(s.who)),
            ),
            plainButton('Explain', () => explain(s.event)),
          ),
        ),
      ),
  ];
};
