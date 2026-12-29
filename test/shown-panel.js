// The page of the panel without a browser: just enough of a document to read the text that a person would see.
import vm from 'node:vm';
import { panelHtml } from '../src/panel.js';

class Node {
  constructor(tag) {
    Object.assign(this, { tag, children: [], names: {}, hidden: false });
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  setAttribute(name, value) {
    this.names[name] = String(value);
  }
  addEventListener() {}
  set textContent(text) {
    this.children = [text];
  }
  get lines() {
    const own = this.children.map((x) => (x instanceof Node ? x.lines : String(x)));
    return ['div', 'section', 'p', 'h2', 'header', 'button'].includes(this.tag) ? `${own.join('')}\n` : own.join('');
  }
}

/** What the panel says when a chat gives it this answer of a tool. */
export function shownBy(panel) {
  const places = { view: new Node('main'), note: new Node('p') };
  const parent = { postMessage() {} };
  let hear;
  const script = /<script type="module">([^]*)<\/script>/.exec(panelHtml())[1];
  vm.runInNewContext(script, {
    URL,
    parent,
    addEventListener: (_, does) => (hear = does),
    ResizeObserver: class {
      observe() {}
    },
    document: {
      getElementById: (id) => places[id],
      createElement: (tag) => new Node(tag),
      createElementNS: (_, tag) => new Node(tag),
      body: new Node('body'),
      documentElement: new Node('html'),
    },
  });
  const params = { structuredContent: JSON.parse(JSON.stringify(panel)) };
  hear({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params } });
  return places.view.lines;
}
