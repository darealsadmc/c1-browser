// Turns what is on the page into what should be there, touching only what differs. A click, an open menu or a scrolled
// box survives that, which it would not if the page were made anew each time a site does something.
const HANDLERS = ['onclick', 'ondblclick', 'oncontextmenu', 'onpointerdown', 'onchange', 'oninput', 'onsubmit'];
const keyOf = (node) => node.dataset?.key;

function attributes(old, next) {
  for (const { name } of [...old.attributes])
    if (!next.hasAttribute(name) && name !== 'style') old.removeAttribute(name);
  // The page's own rules forbid style attributes, but not styles set from code.
  if (old.style && old.style.cssText !== next.style.cssText) old.style.cssText = next.style.cssText;
  for (const { name, value } of next.attributes)
    if (name !== 'style' && old.getAttribute(name) !== value) old.setAttribute(name, value);
  for (const h of HANDLERS) if (old[h] !== next[h]) old[h] = next[h];
}

// Puts `node` in front of `at`. A field that is typed in loses the cursor when it is moved, so then the others make
// room.
function bring(old, node, at) {
  if (node.parentNode !== old || !node.contains(document.activeElement)) return old.insertBefore(node, at);
  while (at !== node) {
    const after = at.nextSibling;
    old.insertBefore(at, node.nextSibling);
    at = after;
  }
}

// `next` holds what should be in `old`. A list of nodes can name elements that are there already and stay: to put them
// into a new element first would take them off the page, and with that the cursor from the field somebody types in.
export function morphChildren(old, next) {
  const wanted = Array.isArray(next)
    ? next.filter((n) => n !== undefined && n !== null && n !== false).map((n) => (n instanceof Node ? n : new Text(n)))
    : [...next.childNodes];
  const staying = new Set(wanted.filter((n) => n.parentNode === old));
  const byKey = new Map([...old.children].filter(keyOf).map((n) => [keyOf(n), n]));
  let at = old.firstChild;
  for (const want of wanted) {
    const isThere = want.parentNode === old;
    const known = isThere ? want : keyOf(want) && byKey.get(keyOf(want));
    if (known && known !== at) bring(old, known, at);
    if (isThere) {
      at = want.nextSibling;
      continue;
    }
    const have = known || at;
    // What has a name is never made out of something else, nor is an element that stays.
    if (!have || (!known && (keyOf(have) || keyOf(want) || staying.has(have)))) {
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
  if (
    old.nodeName === 'INPUT' &&
    next.hasAttribute('value') &&
    old.defaultValue === next.defaultValue &&
    old.value !== next.value
  )
    old.value = next.value;
}
