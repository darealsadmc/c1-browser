// What an agent did, in words. The browser writes each command down before it does it (AgentDid, docs/AGENTS.md).
const spot = ({ x, y }) => `${Math.round(x)} x ${Math.round(y)}`;
const cut = (text, most = 300) => String(text ?? '').slice(0, most);

// Each gives [what it did, details], or nothing for the second half of something that was told already.
const DEEDS = {
  step: ({ tool, note }) => [`asked for ${String(tool).replace(/[^\w ]/g, '').slice(0, 30)}`, note],
  'Page.navigate': (p) => ['opened an address', p.url],
  'Page.reload': () => ['loaded the page again'],
  'Page.navigateToHistoryEntry': () => ['went back or forward'],
  'Page.close': () => ['closed a tab'],
  'Page.bringToFront': () => ['brought a tab to the front'],
  'Page.handleJavaScriptDialog': (p) => [`answered a dialog with ${p.accept ? 'OK' : 'Cancel'}`, p.promptText],
  'Input.dispatchMouseEvent': (p) => (p.type === 'mousePressed' ? ['pressed the mouse', spot(p)] : p.type === 'mouseWheel' ? ['scrolled'] : undefined),
  'Input.dispatchKeyEvent': (p) => (p.type === 'keyUp' || p.type === 'char' ? undefined : ['pressed a key', p.key]),
  // The text itself can be private, and the page has it anyway.
  'Input.insertText': (p) => [`typed ${String(p.text ?? '').length} characters`],
  'Runtime.evaluate': (p) => ['ran a script', p.expression],
  'Runtime.callFunctionOn': (p) => ['ran a script', p.functionDeclaration],
  'Target.createTarget': () => ['opened a tab'],
  'Target.closeTarget': () => ['closed a tab'],
  rules: () => ['changed what C1 watches for'],
  continue: () => ['let a page go on'],
  keep: () => ['kept the recording'],
};

export function deedOf(name, value) {
  let details = {};
  try {
    details = JSON.parse(value) ?? {};
  } catch {} // Longer than what is kept
  const words = Object.hasOwn(DEEDS, name) ? DEEDS[name](details) : [`did ${name.slice(0, 60)}`];
  return words && { name: words[0], ...(words[1] && { value: cut(words[1]) }), step: name === 'step' || undefined };
}
