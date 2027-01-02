// How things are said on the C1 page, and the one way elements are made: always from text, never from HTML, because
// nearly every text here was written by the site being studied. Each has a lane in the timeline.
export const KINDS = { run: 'CPU', take: 'API', send: 'Network', store: 'Cookies', message: 'Messages' };
// These are only events.
export const OTHER_KINDS = { wasm: 'WASM', pause: 'Breaks', crash: 'Crashes', agent: 'Agent', console: 'Console' };

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on'))
      node[name] = value; // A property, so that morph.js can hand it on
    else if (name === 'width') node.style.width = value;
    else if (name === 'left') node.style.marginLeft = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(
    ...children
      .filter((c) => c !== undefined && c !== null && c !== false)
      .map((c) => (c instanceof Node ? c : String(c))),
  );
  return node;
}

export const clock = (ms) => {
  const d = new Date(ms);
  return `${d.toLocaleTimeString([], { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};

export * from './names.js';
