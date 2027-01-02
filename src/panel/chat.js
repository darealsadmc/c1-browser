// The panel in a chat. It talks to the chat by messages, as the MCP Apps extension describes, and loads nothing from
// anywhere.
//
// Everything a site wrote is shown as text and never becomes markup. What the panel says to the model on somebody's
// behalf holds only numbers: a site must not be able to put words into the mouth of the person.
import { $, textOf } from './parts.js';

let asked = 0;
const waiting = new Map();
export const say = (message) => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
export const ask = (method, params) =>
  new Promise((yes, no) => {
    waiting.set(++asked, { yes, no });
    say({ id: asked, method, params });
  });
export let shown = null;
let given = {};

export function dress({ theme, styles } = {}) {
  if (theme) document.documentElement.style.colorScheme = theme;
  for (const [name, v] of Object.entries(styles?.variables ?? {}))
    if (name.startsWith('--') && v) document.documentElement.style.setProperty(name, v);
}
// Without the names every object has, such as `constructor`: the names come from the chat.
const heard = {
  __proto__: null,
  'ui/notifications/tool-input': (p) => {
    given = p.arguments ?? {};
  },
  'ui/notifications/tool-result': (p) => take(p),
  'ui/notifications/tool-cancelled': () => tell('This was cancelled.'),
  'ui/notifications/host-context-changed': dress,
};
addEventListener('message', ({ source, data: m }) => {
  if (source !== parent || m?.jsonrpc !== '2.0') return;
  if (m.method) {
    heard[m.method]?.(m.params ?? {});
    if (m.id !== undefined) say({ id: m.id, result: {} });
    return;
  }
  const call = waiting.get(m.id);
  waiting.delete(m.id);
  if (m.error) call?.no(new Error(m.error.message));
  else call?.yes(m.result);
});

export function tell(text) {
  $('note').textContent = text;
  $('note').hidden = !text;
}
export const VIEWS = { __proto__: null }; // Name of a view -> what draws it
function take({ structuredContent, isError, content, _meta: meta }) {
  if (isError || !structuredContent) {
    tell(isError ? 'C1 could not answer. The chat says why.' : textOf(content?.[0]) || 'There is nothing to show.');
    return;
  }
  shown = structuredContent;
  tell('');
  $('view').replaceChildren(...VIEWS[shown.view ?? 'site'](shown, meta).filter(Boolean));
}
// Asks the tool that made this view again, with something else in its question.
export async function again(more) {
  document.body.setAttribute('aria-busy', 'true');
  try {
    take(
      await ask('tools/call', {
        name: 'show_site',
        arguments: { recording: given.recording ?? 'live', page: shown?.page, ...more },
      }),
    );
  } catch (e) {
    tell(e.message);
  }
  document.body.removeAttribute('aria-busy');
}
// Numbers only, see above.
export const explain = (event) =>
  ask('ui/message', {
    role: 'user',
    content: {
      type: 'text',
      text: `Explain event ${Number(event)} of this recording: who did it, why, and what it is for.`,
    },
  }).catch(() => tell('This chat does not take questions from a panel. Ask about the event number instead.'));
