// The panes around the view: which are open and how large, remembered on this computer.
const KEY = 'c1 layout';
const fromBelow = (e) => document.querySelector('body > footer').getBoundingClientRect().top - e.clientY;
// What was sent and what came back share a line: how wide each is when the edge between them is at the pointer.
const halvesAt = (e) => {
  const [sent, got] = ['sent', 'got'].map((half) =>
    document.querySelector(`.halves > .${half}`).getBoundingClientRect(),
  );
  return [Math.max(1, e.clientX - sent.left), Math.max(1, got.right - e.clientX)];
};
// Whether the part in sight has nothing in it, as in style.css.
const isEmpty = (half) => !!document.querySelector(`.halves > .${half} .soft-tab[aria-selected="true"]`);
/** Which size the edge between the halves of a request changes: a half with nothing in it has one of its own. */
export const halfNow = () => (isEmpty('sent') === isEmpty('got') ? 'half' : 'empty');
const widthOf = (node) => node?.offsetWidth ?? 0;
// name -> [CSS variable, least, most as a share of the window, how a pointer becomes a size]
const SIZES = {
  aside: ['--aside', 280, 0.7, (e) => innerWidth - e.clientX],
  below: ['--below', 160, 0.8, fromBelow],
  dock: ['--dock', 90, 0.8, fromBelow],
  // Folded, the views stand beside the sources and not above them.
  sources: ['--sources', 180, 0.4, (e) => e.clientX - widthOf(document.querySelector('#tabs.folded'))],
};
// The same for what is no number of pixels but how many times as wide as the other half, so it fits any window.
const SHARES = {
  half: ['--half', 0.2, 5, (e) => halvesAt(e).reduce((sent, got) => sent / got)],
  empty: ['--empty', 0.1, 5, (e) => halvesAt(e).reduce((sent, got) => (isEmpty('sent') ? sent / got : got / sent))],
};
const ALL = { ...SIZES, ...SHARES };
const isHigh = (name) => name === 'dock' || name === 'below';

export class Layout {
  #store;
  // { sources: open or not, dock: open or not, folded: whether the list of views is, below: whether a request opens
  // below its list, sizes: { name: pixels } }
  #now = {};
  constructor(store) {
    this.#store = store;
    try {
      const { sources, dock, folded, below, sizes } = JSON.parse(store.getItem(KEY)) ?? {};
      const known = Object.entries(sizes ?? {}).filter(([name, n]) => name in ALL && Number.isFinite(n));
      this.#now = {
        sources: sources !== false,
        dock: dock === true,
        folded: folded === true,
        below: below !== false,
        sizes: Object.fromEntries(known),
      };
    } catch {
      // Written by another version
    }
    this.#now = { sources: true, dock: false, folded: false, below: true, sizes: {}, ...this.#now };
  }
  isOpen(name) {
    return this.#now[name];
  }
  open(name, isOpen) {
    this.#put({ [name]: isOpen });
  }
  #put(more) {
    Object.assign(this.#now, more);
    this.#store.setItem(KEY, JSON.stringify(this.#now));
  }
  // A window can be smaller than the last one.
  sizeOf(name) {
    const [, least, share] = ALL[name];
    const wanted = this.#now.sizes[name];
    if (name in SHARES) return wanted && Math.max(least, Math.min(share, wanted));
    const most = (isHigh(name) ? innerHeight : innerWidth) * share;
    return wanted === undefined ? undefined : Math.round(Math.max(least, Math.min(most, wanted)));
  }
  resize(name, pixels) {
    this.#put({ sizes: { ...this.#now.sizes, [name]: pixels } });
  }
  apply() {
    for (const [name, [variable]] of Object.entries(ALL)) {
      const size = this.sizeOf(name);
      if (size === undefined) document.body.style.removeProperty(variable);
      else document.body.style.setProperty(variable, name in SHARES ? String(size) : `${size}px`);
    }
  }
  // An edge between two panes that can be dragged. A double click gives the first size back. nameNow() says which size
  // it is at the moment.
  edge(node, nameNow) {
    node.onpointerdown = (e) => {
      e.preventDefault();
      const name = nameNow();
      const [, , , sizeAt] = ALL[name];
      node.setPointerCapture(e.pointerId);
      node.onpointermove = (m) => {
        this.resize(name, sizeAt(m));
        this.apply();
      };
    };
    node.onpointerup = () => {
      node.onpointermove = null;
    };
    node.ondblclick = () => {
      this.resize(nameNow());
      this.apply();
    };
  }
}
