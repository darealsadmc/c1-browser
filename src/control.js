// Drives the tabs of a running browser: what a person could do with mouse and keyboard, and running script on top.
//
// Reading a page this way asks the browser, not the page: no script of ours runs for `look`. A tab that is acted in
// does not say so in navigator.webdriver: the user wants to see what a site does with an ordinary visitor.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WAIT = 15000; // For a page to load
const RESIZED =
  'The page can have noticed this picture: it is longer than its window, so it got another size for a moment, and a resize event';
const DRAWS = 4000; // For a tab to draw itself. One in front takes less than half a second.
const MOST = 400; // Lines of an outline
const SHOWN = 200; // Characters of one line

// What somebody can press or fill in.
const USABLE = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'listbox',
  'treeitem',
  'Iframe',
]);
const SAID = new Set(['heading', 'StaticText', 'image', 'alert', 'dialog', 'status', 'LabelText', 'cell', 'paragraph']);

const KEYS = {
  Enter: { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { code: 'Delete', windowsVirtualKeyCode: 46 },
  ArrowUp: { code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  PageUp: { code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { code: 'PageDown', windowsVirtualKeyCode: 34 },
  Home: { code: 'Home', windowsVirtualKeyCode: 36 },
  End: { code: 'End', windowsVirtualKeyCode: 35 },
  Space: { code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
};
export const KEY_NAMES = Object.keys(KEYS);

const hostOf = (url) => (URL.canParse(url) ? new URL(url).host : '');

export class Control {
  #cdp;
  #may;
  #opened;
  #isHiding;
  #tabs = new Map(); // Target id -> { number, session, elements, dialog }
  #numbers = 0;

  // `may(host, what)` throws when an agent has no right to act on this site.
  // `opened(host)` is told about tabs that were there already or that somebody else opened.
  // `isHiding()` is true when the person has hidden a site: then a tab can go out of sight without being closed.
  constructor(cdp, { may = () => {}, opened, isHiding = () => false } = {}) {
    this.#cdp = cdp;
    this.#may = may;
    this.#opened = opened;
    this.#isHiding = isHiding;
    cdp.onEvent((method, params, session) => this.#happened(method, params, session));
  }

  #happened(method, params, session) {
    if (method === 'Target.detachedFromTarget') {
      for (const t of this.#tabs.values())
        if (t.session === params.sessionId) Object.assign(t, { session: null, elements: [], dialog: null });
      return;
    }
    const tab = [...this.#tabs.values()].find((t) => t.session === session);
    if (!tab) return;
    if (method === 'Page.javascriptDialogOpening') tab.dialog = { kind: params.type, text: params.message };
    if (method === 'Page.javascriptDialogClosed') tab.dialog = null;
    if (method === 'Page.lifecycleEvent' && params.name === 'load') tab.loads++;
    // The numbers of the last look belong to the page that was there then.
    if (method === 'Page.frameNavigated' && !params.frame.parentId) {
      tab.elements = [];
      // Such a page was kept as it was, so it does not load again.
      if (params.type === 'BackForwardCacheRestore') tab.loads++;
    }
  }

  async #targets() {
    const { targetInfos } = await this.#cdp.send('Target.getTargets');
    // C1's own pages and Brave's settings are not the agent's to use.
    return targetInfos.filter(
      (t) => t.type === 'page' && !/^(devtools|chrome-extension|chrome:\/\/c1|brave:\/\/c1)/.test(t.url),
    );
  }
  #known(id) {
    if (!this.#tabs.has(id))
      this.#tabs.set(id, { number: ++this.#numbers, session: null, elements: [], dialog: null, loads: 0 });
    return this.#tabs.get(id);
  }

  // C1's own tools, with the orders its page gives. The answer is what the browser holds afterwards.
  async order(name, what) {
    const order = what === undefined ? name : `${name}/${what}`;
    return JSON.parse((await this.#cdp.send('C1.order', { order })).state);
  }

  async tabs() {
    const open = await this.#targets();
    for (const t of open) if (!this.#tabs.has(t.targetId)) this.#opened?.(hostOf(t.url));
    for (const id of this.#tabs.keys()) if (!open.some((t) => t.targetId === id)) this.#tabs.delete(id);
    return open.map((t) => {
      const { number, dialog } = this.#known(t.targetId);
      return { tab: number, url: t.url, title: t.title, ...(dialog && { dialog }) };
    });
  }

  // The tab with this number, ready to be asked. Without a number it has to be the only one.
  async #tab(number) {
    const open = await this.#targets();
    const target =
      number === undefined && open.length === 1 ? open[0] : open.find((t) => this.#known(t.targetId).number === number);
    if (!target)
      throw new Error(
        number === undefined
          ? `${open.length} tabs are open; say which one, see tabs`
          : `There is no tab ${number}; see tabs`,
      );
    const tab = this.#known(target.targetId);
    if (!tab.session) {
      const { sessionId } = await this.#cdp
        .send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
        .catch(() => {
          throw new Error(
            `Tab ${tab.number} is a page of the browser itself, which agents may not use. Open the address in a new tab`,
          );
        });
      tab.session = sessionId;
      await this.#cdp.send('Page.enable', {}, sessionId);
      await this.#cdp.send('Page.setLifecycleEventsEnabled', { enabled: true }, sessionId);
    }
    // A tab that goes out of sight takes its connection along, and with it every answer.
    const send = (method, params) =>
      this.#cdp.send(method, params, tab.session).catch((e) => {
        throw tab.session ? e : new Error(this.#gone(tab).why ?? `Tab ${tab.number} was closed`);
      });
    return { ...target, tab, send };
  }
  async #acting(number, what) {
    const open = await this.#tab(number);
    this.#may(hostOf(open.url), what);
    return open;
  }

  async open(url) {
    this.#may(hostOf(url), 'open');
    const { targetId } = await this.#cdp.send('Target.createTarget', { url: 'about:blank' });
    const { number } = this.#known(targetId);
    return this.go(number, url);
  }
  async go(number, url) {
    this.#may(hostOf(url), 'open');
    const { tab, send } = await this.#tab(number);
    const { loads } = tab;
    const { errorText } = await send('Page.navigate', { url });
    if (errorText) return { tab: tab.number, failed: errorText };
    return this.#settled(tab, loads);
  }
  async #settled(tab, loads) {
    const end = Date.now() + WAIT;
    for (let n = 1; ; n++) {
      const isOver = tab.loads > loads || tab.dialog || Date.now() > end;
      if (isOver || n % 5 === 0) {
        const now = await this.#now(tab);
        if (!now) return this.#gone(tab);
        if (tab.loads > loads || tab.dialog) return { ...now, loaded: tab.loads > loads };
        if (isOver)
          return {
            ...now,
            loaded: false,
            why: `It was still loading after ${WAIT / 1000} seconds. look shows what is there so far`,
          };
      }
      await sleep(50);
    }
  }
  #now = async (tab) => (await this.tabs()).find((t) => t.tab === tab.number);
  // From here a hidden tab and a closed one look the same. Which site it is about is not told.
  #gone(tab) {
    if (!this.#isHiding()) return { closed: tab.number };
    return {
      tab: tab.number,
      loaded: false,
      why: `You cannot see tab ${tab.number} any more: its page holds something of a site that the person has hidden from agents, or somebody closed it. Go on without this page, or ask the person, who chooses what is hidden in C1 under Agents`,
    };
  }
  async history(number, step) {
    const { tab, url, send } = await this.#tab(number);
    this.#may(hostOf(url), 'move');
    const { loads } = tab;
    if (step === 0) await send('Page.reload');
    else {
      const { currentIndex, entries } = await send('Page.getNavigationHistory');
      const entry = entries[currentIndex + step];
      if (!entry) throw new Error(step < 0 ? 'There is no earlier page' : 'There is no later page');
      this.#may(hostOf(entry.url), 'open');
      await send('Page.navigateToHistoryEntry', { entryId: entry.id });
    }
    return this.#settled(tab, loads);
  }
  async front(number) {
    const { targetId, tab } = await this.#tab(number);
    await this.#cdp.send('Target.activateTarget', { targetId });
    return { tab: tab.number };
  }
  async close(number) {
    const { targetId, url, tab } = await this.#tab(number);
    this.#may(hostOf(url), 'close');
    await this.#cdp.send('Target.closeTarget', { targetId });
    this.#tabs.delete(targetId);
    return { closed: tab.number };
  }

  // The page as an outline. What can be used gets a number, which stays valid until the next look or the next page.
  async look(number, { all = false } = {}) {
    const { tab, url, title, send } = await this.#tab(number);
    if (tab.dialog) return { tab: tab.number, url, title, dialog: tab.dialog };
    const { nodes } = await send('Accessibility.getFullAXTree');
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    tab.elements = [];
    tab.names = []; // What each of them says
    const lines = [];
    let left = 0;
    const add = (line) => (lines.length < MOST || all ? lines.push(line) : left++);
    const visit = (node, depth) => {
      const role = node.role?.value;
      const name = String(node.name?.value ?? '').trim();
      let below = depth;
      if (!node.ignored && (USABLE.has(role) || (SAID.has(role) && name))) {
        const line = { role, depth, text: name.slice(0, SHOWN) };
        const value = node.value?.value;
        if (value !== undefined && value !== '') line.value = String(value).slice(0, SHOWN);
        for (const p of node.properties ?? [])
          if (
            ['checked', 'disabled', 'expanded', 'selected'].includes(p.name) &&
            p.value.value !== false &&
            p.value.value !== 'false'
          )
            line[p.name] = true;
        if (USABLE.has(role)) {
          line.element = tab.elements.push(node.backendDOMNodeId);
          tab.names.push(line.text || role);
        }
        add(line);
        below++;
        // The text inside a link or button is its name again.
        if (name && (USABLE.has(role) || role === 'heading'))
          return node.childIds?.forEach((id) => byId.has(id) && onlyUsable(byId.get(id), below));
      }
      node.childIds?.forEach((id) => byId.has(id) && visit(byId.get(id), below));
    };
    const onlyUsable = (node, depth) => {
      if (!node.ignored && USABLE.has(node.role?.value)) return visit(node, depth);
      node.childIds?.forEach((id) => byId.has(id) && onlyUsable(byId.get(id), depth));
    };
    if (nodes[0]) visit(nodes[0], 0);
    return { tab: tab.number, url, title, lines, left };
  }

  #element(tab, element) {
    const id = tab.elements[element - 1];
    if (id === undefined)
      throw new Error(
        `There is no element ${element}; look at the page first, numbers end with the page they belong to`,
      );
    return id;
  }
  async #middle(tab, send, element) {
    const backendNodeId = this.#element(tab, element);
    await send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
    const { quads } = await send('DOM.getContentQuads', { backendNodeId }).catch(() => ({ quads: [] }));
    const quad = quads.find((q) => Math.abs((q[2] - q[0]) * (q[5] - q[1])) > 1);
    if (!quad) throw new Error(`Element ${element} cannot be seen, so it cannot be pressed`);
    return { x: (quad[0] + quad[4]) / 2, y: (quad[1] + quad[5]) / 2, quad };
  }
  async click(number, { element, x, y, button = 'left', count = 1 }) {
    const { tab, send } = await this.#acting(number, 'click');
    if (element === undefined && (x === undefined || y === undefined))
      throw new Error('Say an element of look, or x and y');
    const at =
      element === undefined ? { x, y } : await this.#middle(tab, send, element).then((m) => ({ x: m.x, y: m.y }));
    const { loads } = tab;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    for (let i = 1; i <= count; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button, clickCount: i });
      // A dialog holds the answer back until somebody closes it.
      await Promise.race([
        send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button, clickCount: i }),
        sleep(2000),
      ]);
    }
    return this.#after(tab, loads);
  }
  // What came of it: often nothing, sometimes another page or a dialog.
  async #after(tab, loads) {
    await sleep(300);
    const now = await this.#now(tab);
    return now ? { ...now, loaded: tab.loads > loads } : this.#gone(tab);
  }
  async type(number, { element, text, clear = false, enter = false }) {
    const { tab, send } = await this.#acting(number, 'type');
    if (element !== undefined) await send('DOM.focus', { backendNodeId: this.#element(tab, element) });
    if (clear) {
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'a',
        code: 'KeyA',
        windowsVirtualKeyCode: 65,
        modifiers: 2,
        commands: ['selectAll'],
      });
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'a',
        code: 'KeyA',
        windowsVirtualKeyCode: 65,
        modifiers: 2,
      });
      if (!text) await this.#key(send, 'Delete');
    }
    const { loads } = tab;
    if (text) await send('Input.insertText', { text });
    if (enter) await this.#key(send, 'Enter');
    return this.#after(tab, loads);
  }
  async #key(send, key) {
    const { text, ...rest } = KEYS[key];
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, text, ...rest });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, ...rest });
  }
  async press(number, key) {
    const { tab, send } = await this.#acting(number, 'type');
    const { loads } = tab;
    await this.#key(send, key);
    return this.#after(tab, loads);
  }
  async scroll(number, { by, element }) {
    const { tab, send } = await this.#acting(number, 'scroll');
    if (element !== undefined) await this.#middle(tab, send, element);
    else {
      const { cssVisualViewport: v } = await send('Page.getLayoutMetrics');
      await send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: v.clientWidth / 2,
        y: v.clientHeight / 2,
        deltaX: 0,
        deltaY: by,
      });
    }
    await sleep(200);
    const { cssVisualViewport: v, cssContentSize: size } = await send('Page.getLayoutMetrics');
    return {
      tab: tab.number,
      top: Math.round(v.pageY),
      seen: Math.round(v.clientHeight),
      height: Math.round(size.height),
    };
  }
  async dialog(number, { accept, text }) {
    const { tab, send } = await this.#acting(number, 'answer');
    if (!tab.dialog) throw new Error('No dialog is open');
    await send('Page.handleJavaScriptDialog', { accept, promptText: text });
    tab.dialog = null;
    return { tab: tab.number };
  }
  // Where an element is on the part of the page in sight, as parts of its width and height, and a picture of it.
  async aim(number, element) {
    const { tab, url, title, send } = await this.#acting(number, 'show');
    const { quad } = await this.#middle(tab, send, element);
    const { cssVisualViewport: v } = await send('Page.getLayoutMetrics');
    const { data } = await this.#drawn(tab, send, { quality: 70 });
    const [xs, ys] = [quad.filter((_, i) => i % 2 === 0), quad.filter((_, i) => i % 2)];
    const [left, top] = [Math.min(...xs), Math.min(...ys)];
    return {
      tab: tab.number,
      url,
      title,
      picture: data,
      frame: {
        x: left / v.clientWidth,
        y: top / v.clientHeight,
        width: (Math.max(...xs) - left) / v.clientWidth,
        height: (Math.max(...ys) - top) / v.clientHeight,
      },
      about: tab.names[element - 1],
    };
  }
  async picture(number, { whole = false } = {}) {
    const { tab, send } = await this.#tab(number);
    const inSight = await this.#drawn(tab, send, { quality: 75 });
    if (!whole) return { picture: inSight.data, mime: 'image/jpeg' };
    const { cssContentSize: size, cssLayoutViewport: seen } = await send('Page.getLayoutMetrics');
    if (size.height <= seen.clientHeight && size.width <= seen.clientWidth)
      return { picture: inSight.data, mime: 'image/jpeg' };
    // A model cannot read a picture that is longer than this, and it would be very large.
    const clip = { x: 0, y: 0, width: size.width, height: Math.min(size.height, 6000), scale: 1 };
    try {
      const { data } = await this.#drawn(tab, send, { quality: 75, clip, captureBeyondViewport: true });
      return { picture: data, mime: 'image/jpeg', note: RESIZED };
    } catch (e) {
      // The browser gave the page another size for the picture. Without a picture it gives the old one back only when
      // this connection to the tab ends. The next question makes a new one.
      const sessionId = tab.session;
      if (sessionId) await this.#cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
      Object.assign(tab, { session: null, elements: [], dialog: null });
      throw e;
    }
  }
  // Chromium takes a picture when the tab draws the next time. One that nobody can see may not draw for minutes.
  async #drawn(tab, send, how) {
    // What was asked before still waits, and is as good: it shows the page as it is when it draws.
    tab.drawing ??= send('Page.captureScreenshot', { format: 'jpeg', ...how }).finally(() => {
      tab.drawing = null;
    });
    const drawing = tab.drawing;
    drawing.catch(() => {}); // It can also fail when nobody waits for it any more.
    const drawn = await Promise.race([drawing, sleep(DRAWS)]);
    if (drawn) return drawn;
    throw new Error(
      `Tab ${tab.number} drew nothing in ${DRAWS / 1000} seconds. That happens when it is behind another tab, or its window is minimised or covered. look reads it as it is. For a picture it has to be in front: move with how "front" does that, and the person sees it, so ask first when they work in that window`,
    );
  }
  // Runs as if the page had it in its own script.
  async run(number, code) {
    const { tab, send } = await this.#acting(number, 'run');
    const { result, exceptionDetails: e } = await send('Runtime.evaluate', {
      expression: code,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
      timeout: 10000,
    });
    if (e) return { tab: tab.number, threw: e.exception?.description ?? e.text };
    return {
      tab: tab.number,
      type: result.type,
      value:
        result.value === undefined ? (result.unserializableValue ?? result.description) : JSON.stringify(result.value),
    };
  }
  // Until a text can be read on the page, or gone.
  async wait(number, { text, gone = false, seconds = 10 }) {
    const end = Date.now() + seconds * 1000;
    for (;;) {
      const { lines = [], tab } = await this.look(number, { all: true });
      const found = lines.some((l) => l.text.includes(text));
      if (found !== gone) return { tab, found: true };
      if (Date.now() > end) return { tab, found: false };
      await sleep(300);
    }
  }
}
