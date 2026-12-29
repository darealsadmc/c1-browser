// A picture or a font of a style sheet is asked for when Blink works out the style, and that happens when some code
// measures the page. Then the recorder names that code, although another line changed the style. Here it is decided by
// the text of the script at that place whether the code can ask for a picture or a font itself.
import { Places } from './places.js';

// Calls that load something, put something into the page or write a style.
const LOADS = new Set(
  `after append appendChild appendRule before createContextualFragment decode importNode
  insertBefore insertRule load parseFromString prepend replaceChild replaceChildren
  replaceSync replaceWith setAttribute setAttributeNS setAttributeNode setHTMLUnsafe setProperty write writeln`.split(
    /\s+/,
  ),
);
// Writing these makes Blink work out the style first, so what is asked for then belongs to an earlier change. The address
// is among them because of moves within the page. For the same reason `replace` is no call that loads: it is a move, or
// it gives a style sheet a new text, whose pictures are asked for later.
const MEASURES = /^(scroll(Top|Left)|selection(Start|End|Direction)|innerText|location|href|hash)$/;
const LONGEST = 200;

export function loadsItself(text, at) {
  // The engine points to the `=` of an assignment and to the name of a call.
  if (/^(=(?![=>])|[?|&+]{1,2}=)/.test(text.slice(at, at + 3))) {
    const name = /([\w$]+)["'`]?\]?\s*$/.exec(text.slice(Math.max(0, at - LONGEST), at))?.[1];
    return !!name && !MEASURES.test(name);
  }
  const [, name] = /^(?:\[\s*["'`])?([\w$]+)["'`]?\]?\s*(?:\?\.)?\(/.exec(text.slice(at, at + LONGEST)) ?? [];
  return LOADS.has(name) || /^insertAdjacent/.test(name);
}

const places = new WeakMap(); // Script -> its lines
function placeIn(script, who) {
  if (typeof script?.source !== 'string') return undefined;
  if (!places.has(script)) places.set(script, new Places(script.source, script));
  return places.get(script).offsetOf(who);
}

export const AFTER_STYLE = 'after a style change; which line changed the style is not recorded';
const WHILE = 'asked for while this ran, which can have made the browser work out the style';

// What to say instead when a request for a picture or a font names a script that perhaps only measured: { stack, who,
// why }, or null when the script asked itself. `script` is the one of its innermost caller: { source, line, column }.
export function afterStyle(type, stack, script) {
  if (!/^(image|font)$/i.test(type ?? '') || !stack?.length) return null;
  const at = placeIn(script, stack[0]);
  if (at !== undefined && loadsItself(script.source, at)) return null;
  const callers = stack.slice(1).map((who) => ({ what: 'called from', who }));
  return { stack: [], who: undefined, why: [{ gap: AFTER_STYLE }, { what: WHILE, who: stack[0] }, ...callers] };
}
