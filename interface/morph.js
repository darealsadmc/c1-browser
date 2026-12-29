// Turns what is on the page into what should be there, touching only what differs. A click, an open menu or a scrolled box survives that,
// which it would not if the page were made anew each time a site does something.
const HANDLERS = ['onclick', 'ondblclick', 'oncontextmenu', 'onpointerdown', 'onchange', 'oninput', 'onsubmit'];
const keyOf = node => node.dataset?.key;

function attributes(old, next) {
  for (const { name } of [...old.attributes]) if (!next.hasAttribute(name) && name !== 'style') old.removeAttribute(name);
  // The page's own rules forbid style attributes, but not styles set from code.
  if (old.style && old.style.cssText !== next.style.cssText) old.style.cssText = next.style.cssText;
  for (const { name, value } of next.attributes) if (name !== 'style' && old.getAttribute(name) !== value) old.setAttribute(name, value);
  for (const h of HANDLERS) if (old[h] !== next[h]) old[h] = next[h];
}

export function morphChildren(old, next) {
  const byKey = new Map([...old.children].filter(keyOf).map(n => [keyOf(n), n]));
  let at = old.firstChild;
  for (const want of [...next.childNodes]) {
    const known = keyOf(want) && byKey.get(keyOf(want));
    if (known && known !== at) old.insertBefore(known, at);
    const have = known || at;
    // What has a name is never made out of something else.
    if (!have || (!known && (keyOf(have) || keyOf(want)))) {
      old.insertBefore(want, at);
      continue;
    }
    at = have.nextSibling;
    morph(have, want);
  }
  while (at) {
    const after = at.nextSibling;
    at.remove();
    at = after;
  }
}

// An element with `data-own` looks after its own contents.
export function morph(old, next) {
  if (old.nodeName !== next.nodeName) {
    old.replaceWith(next);
    return;
  }
  if (old.nodeType === Node.TEXT_NODE) {
    if (old.data !== next.data) old.data = next.data;
    return;
  }
  const busy = old === document.activeElement && ['SELECT', 'INPUT'].includes(old.nodeName);
  if (busy) return;
  attributes(old, next);
  if (old.dataset.own !== undefined) return;
  morphChildren(old, next);
  // A menu that says nothing about its choice is part of a form somebody fills in.
  if (old.nodeName === 'SELECT' && next.querySelector('[selected]') && old.value !== next.value) old.value = next.value;
  // What was typed is not an attribute. It only gives way to a rule that changed.
  if (old.nodeName === 'INPUT' && next.hasAttribute('value') && old.defaultValue === next.defaultValue && old.value !== next.value) old.value = next.value;
}
