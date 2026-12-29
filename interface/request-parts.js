// What the tabs of a request show beside its bodies: cookies in both directions, and where its time went.
import { el, millis, since } from './format.js';

// "a=1; b=2" of a request -> [[name, value]]
export const cookiesSent = (headers = []) =>
  headers
    .filter(([name]) => name.toLowerCase() === 'cookie')
    .flatMap(([, line]) => line.split('; '))
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf('=');
      return at < 0 ? ['', pair] : [pair.slice(0, at), pair.slice(at + 1)];
    });

// Every Set-Cookie of an answer: { name, value, more }, `more` as the server wrote it.
export const cookiesSet = (headers = []) =>
  headers
    .filter(([name]) => name.toLowerCase() === 'set-cookie')
    .map(([, line]) => {
      const [pair, ...more] = line.split(';');
      const at = pair.indexOf('=');
      return {
        name: pair.slice(0, Math.max(0, at)).trim(),
        value: pair.slice(at + 1).trim(),
        more: more.join(';').trim(),
      };
    });

// Begin, first byte and end of a request, as rows and as a bar.
export function timeOf(item, start) {
  const { at, waited, took } = item;
  const row = (title, value) => (value === undefined ? [] : [el('dt', {}, title), el('dd', {}, value)]);
  const moment = (ms) => (ms === undefined ? undefined : `${since(at + ms, start)} s`);
  const bar =
    took > 0 &&
    waited !== undefined &&
    el(
      'div',
      { class: 'time-bar' },
      el('i', { class: 'wait', width: `${(waited / took) * 100}%`, title: `until the headers ${millis(waited)}` }),
      el('i', { width: `${(1 - waited / took) * 100}%`, title: `body ${millis(took - waited)}` }),
    );
  return [
    ...(bar ? [bar] : []),
    el(
      'dl',
      {},
      ...row('start', moment(0)),
      ...row('headers', moment(waited)),
      ...row('end', moment(took)),
      ...row('until the headers', waited === undefined ? undefined : millis(waited)),
      ...row('body', waited === undefined || took === undefined ? undefined : millis(took - waited)),
      ...row('duration', took === undefined ? 'not ended' : millis(took)),
      ...row('cache', item.cached ? 'hit' : undefined),
    ),
  ];
}
