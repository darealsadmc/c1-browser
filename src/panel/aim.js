// What an agent is about to press, framed in a picture of the page. The frame is only here; the page itself is not
// touched. The person can let it happen or not.
import { ask, tell, VIEWS } from './chat.js';
import { el, plainButton, shortFile, textOf } from './parts.js';

VIEWS.aim = ({ tab, element, act, site, about, frame }, meta) => {
  const picture = meta?.['c1/picture'];
  const percent = (n) => `${n * 100}%`;
  const press = async (e) => {
    e.target.parentNode.replaceChildren(el('span', { class: 'soft' }, 'Pressing it'));
    try {
      const { isError } = await ask('tools/call', { name: 'click', arguments: { tab, element } });
      tell(isError ? 'C1 did not press it. The page may have changed; let Claude look again.' : 'Pressed.');
    } catch (error) {
      tell(error.message);
    }
    ask('ui/message', {
      role: 'user',
      content: {
        type: 'text',
        text: `I pressed element ${Number(element)} of tab ${Number(tab)} in the panel. Go on from there.`,
      },
    }).catch(() => {});
  };
  const refuse = (e) => {
    e.target.parentNode.replaceChildren(el('span', { class: 'soft' }, 'Not pressed'));
    ask('ui/message', {
      role: 'user',
      content: { type: 'text', text: `Do not press element ${Number(element)} of tab ${Number(tab)}.` },
    }).catch(() => tell('Tell Claude not to press it.'));
  };
  return [
    el(
      'header',
      {},
      el('b', { class: 'cut' }, `${act === 'click' ? 'Press' : 'Use'} "${textOf(about)}"`),
      el('span', { class: 'soft cut' }, shortFile(textOf(site))),
    ),
    picture &&
      el(
        'div',
        { class: 'picture' },
        el('img', { src: `data:image/jpeg;base64,${picture}`, alt: 'The page as it is now' }),
        frame &&
          el('i', {
            style: `left:${percent(frame.x)};top:${percent(frame.y)};width:${percent(frame.width)};height:${percent(frame.height)}`,
          }),
      ),
    el('div', { class: 'bar' }, plainButton('Press it', press), plainButton('Do not', refuse)),
  ];
};
