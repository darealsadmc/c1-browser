// Runs inside a page, a frame or a worker, as source text: everything a script can look at to notice that the browser
// under it was changed. It must not use anything from outside its own body.
export function probe() {
  const global = globalThis;
  const kind = (v) => (v === null ? 'null' : typeof v);
  const plain = (v) => (kind(v) === 'object' || kind(v) === 'function' ? kind(v) : `${kind(v)} ${String(v)}`);
  const said = (f) => {
    try {
      const v = f();
      if (v instanceof Promise) v.catch(() => {});
      return `gave ${kind(v)}`;
    } catch (e) {
      const stack = String(e?.stack).split('\n');
      return `${e?.name}: ${e?.message} | ${stack.length} ${stack[1]?.trim()}`.replace(/\d+:\d+/g, '');
    }
  };

  // Every object that can be reached without calling a getter: what it is, its properties in order, how they are made.
  const surface = {};
  const seen = new Set();
  const queue = [['global', global]];
  const look = (path, value) => {
    if ((kind(value) !== 'object' && kind(value) !== 'function') || seen.has(value)) return;
    seen.add(value);
    queue.push([path, value]);
  };
  const describe = (path, object) => {
    const keys = Reflect.ownKeys(object);
    surface[path] = [Object.prototype.toString.call(object), Object.isExtensible(object), keys.map(String).join()].join(
      ' ',
    );
    if (typeof object === 'function') surface[path] += ` ${Function.prototype.toString.call(object)}`;
    for (const key of keys) {
      const at = `${path}.${String(key)}`;
      const d = Object.getOwnPropertyDescriptor(object, key);
      const flags = `${+!!d.writable}${+d.enumerable}${+d.configurable}`;
      if ('value' in d) surface[at] = `${flags} ${kind(d.value)}`;
      else surface[at] = `${flags} ${d.get ? 'get' : ''} ${d.set ? 'set' : ''}`;
      look(at, d.value);
      look(`get ${at}`, d.get);
      look(`set ${at}`, d.set);
      // What it says to somebody who is not one of its kind.
      if (d.get) surface[`${at} wrong`] = said(() => d.get.call({}));
      else if (/\.prototype$/.test(path) && typeof d.value === 'function' && key !== 'constructor')
        surface[`${at} wrong`] = said(() => d.value.call({}));
    }
    look(`${path}.__proto__`, Object.getPrototypeOf(object));
  };
  const own = new Set(['probe', 'result', 'onmessage']);
  for (let i = 0; i < queue.length && i < 60000; i++) if (!own.has(queue[i][0].slice(7))) describe(...queue[i]);

  // Plain answers that do not change between two runs on one computer.
  const values = {};
  for (const name of [
    'userAgent',
    'platform',
    'language',
    'hardwareConcurrency',
    'deviceMemory',
    'webdriver',
    'vendor',
  ])
    values[name] = plain(global.navigator[name]);
  values.zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  // How deep calls can go: plain, through a builtin, through a getter of the browser asked on the way, through an
  // event and through WebAssembly. V8 makes frames smaller while it optimises, so each is tried with fresh functions
  // several times, and what counts is the least.
  const depth = (code) => {
    const tries = Array.from({ length: 5 }, () => {
      const one = Function(`let n = 0; const down = () => { n++; ${code} }; try { down(); } catch {} return n;`);
      return one();
    });
    return [Math.min(...tries), Math.max(...tries)];
  };
  // Function g only calls what it imports.
  const calls = [
    0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 7, 1, 1, 97, 1, 97, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 103, 0, 1, 10,
    6, 1, 4, 0, 16, 0, 11,
  ];
  const module = `new WebAssembly.Module(new Uint8Array([${calls}]))`;
  const through = `new WebAssembly.Instance(${module}, { a: { a: () => down() } }).exports.g`;
  const depths = {
    plain: depth('down();'),
    builtin: depth('[0].forEach(down);'),
    reading: depth('navigator.hardwareConcurrency; down();'),
    event: depth("const t = new EventTarget(); t.addEventListener('x', down); t.dispatchEvent(new Event('x'));"),
    wasm: depth(`(down.g ??= ${through})();`),
  };

  // Millionths of a second for one call, the best of several rounds.
  const cost = (f, n) => {
    let best = Infinity;
    for (let round = 0; round < 9; round++) {
      const began = performance.now();
      for (let i = 0; i < n; i++) f(i);
      best = Math.min(best, performance.now() - began);
    }
    return (best * 1000) / n;
  };
  const wasm = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 6, 1, 4, 0, 65, 7, 11,
  ]);
  const { f } = new WebAssembly.Instance(new WebAssembly.Module(wasm)).exports;
  const costs = {
    nothing: cost((i) => i, 100000),
    reading: cost(() => global.navigator.hardwareConcurrency, 20000),
    clock: cost(() => performance.now(), 20000),
    random: cost(() => Math.random(), 100000),
    error: cost(() => new Error('x').stack, 2000),
    json: cost(() => JSON.parse('{"a":[1,2,3]}'), 20000),
    wasm: cost(() => f(), 50000),
  };

  // The order in which waiting work comes, where the rules of the web fix it.
  const order = [];
  const { port1, port2 } = new MessageChannel();
  return new Promise((done) => {
    port1.onmessage = ({ data }) => {
      order.push(`port ${data}`);
      Promise.resolve().then(() => order.push(`after port ${data}`));
      if (data === 2) setTimeout(() => done({ surface, values, depths, costs, order }), 0);
    };
    setTimeout(() => order.push('timer 1'), 1);
    for (let i = 0; i < 3; i++) port2.postMessage(i);
    Promise.resolve()
      .then(() => order.push('promise'))
      .then(() => order.push('second promise'));
    queueMicrotask(() => order.push('microtask'));
    (async () => {
      order.push('async');
      await null;
      order.push('awaited');
    })();
    order.push('end');
  }).then((result) => ({ ...result, order: result.order.filter((what) => !what.startsWith('timer')) }));
}
