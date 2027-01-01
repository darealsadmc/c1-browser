// The panes around the view: which are open and how large, remembered on this computer.
const KEY = 'c1 layout';
const fromBelow = (e) => document.querySelector('body > footer').getBoundingClientRect().top - e.clientY;
// name -> [CSS variable, least, most as a share of the window, how a pointer becomes a size]
const SIZES = {
  aside: ['--aside', 280, 0.7, (e) => innerWidth - e.clientX],
  below: ['--below', 160, 0.8, fromBelow],
  dock: ['--dock', 90, 0.8, fromBelow],
  nav: ['--nav', 140, 0.4, (e) => e.clientX - document.getElementById('tabs').offsetWidth],
};
const isHigh = (name) => name === 'dock' || name === 'below';

export class Layout {
  #store;
  // { nav: open or not, dock: open or not, folded: whether the list of views is, below: whether a request opens below
  // its list, sizes: { name: pixels } }
  #now = {};
  constructor(store) {
    this.#store = store;
    try {
      const { nav, dock, folded, below, sizes } = JSON.parse(store.getItem(KEY)) ?? {};
      const known = Object.entries(sizes ?? {}).filter(([name, n]) => name in SIZES && Number.isFinite(n));
      this.#now = {
        nav: nav === true,
        dock: dock === true,
        folded: folded === true,
        below: below !== false,
        sizes: Object.fromEntries(known),
      };
    } catch {
      // Written by another version
    }
    this.#now = { nav: false, dock: false, folded: false, below: true, sizes: {}, ...this.#now };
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
    const [, least, share] = SIZES[name];
    const wanted = this.#now.sizes[name];
    const most = (isHigh(name) ? innerHeight : innerWidth) * share;
    return wanted === undefined ? undefined : Math.round(Math.max(least, Math.min(most, wanted)));
  }
  resize(name, pixels) {
    this.#put({ sizes: { ...this.#now.sizes, [name]: pixels } });
  }
  apply() {
    for (const [name, [variable]] of Object.entries(SIZES)) {
      const size = this.sizeOf(name);
      if (size === undefined) document.body.style.removeProperty(variable);
      else document.body.style.setProperty(variable, `${size}px`);
    }
  }
  // An edge between two panes that can be dragged. A double click gives the first size back.
  edge(node, name) {
    const [, , , sizeAt] = SIZES[name];
    node.onpointerdown = (e) => {
      e.preventDefault();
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
      this.resize(name);
      this.apply();
    };
  }
}
