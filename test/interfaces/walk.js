// Runs in a page, a frame or a worker of the test. Uses every member of every interface that this browser has:
// getters, setters, functions, constructors and access by name. The names come from the browser itself, so what a new
// Chromium brings is used too. How to get an object of an interface and what a function wants is found out by trying:
// every object that an answer holds is kept, and an error names the type that was wanted.
'use strict';

self.walkInterfaces = async function walkInterfaces({ language, avoided, tags }, tellStep) {
  const uses = new Map(); // `${interface} ${member}` -> the best that came of it
  const fresh = new Map(); // Name of an interface -> makes an object of it, where one can be used only for a moment
  const objects = new Map(); // Name of an interface -> objects of it, the first is the one that is used
  const isLanguage = new Set(language);
  const isAvoided = (name) => avoided.some((pattern) => new RegExp(`^(?:${pattern})$`).test(name));
  const inPage = typeof document === 'object';
  const pause = (ms = 0) => new Promise((go) => setTimeout(go, ms));
  const { getOwnPropertyDescriptor, getOwnPropertyNames, getPrototypeOf } = Object;
  // document.all says that it is undefined, and is an object all the same.
  const isObject = (x) => x !== undefined && x !== null && ['object', 'function', 'undefined'].includes(typeof x);
  const global = globalThis;
  const OURS = ['constructor', 'walkInterfaces', 'interfaceSeeds'];

  const interfaces = getOwnPropertyNames(global)
    .filter((name) => /^[A-Z]|^webkit[A-Z]/.test(name) && !isLanguage.has(name) && !isAvoided(name))
    .map((name) => [name, getOwnPropertyDescriptor(global, name)?.value])
    .filter(([, value]) => typeof value === 'function' && value.prototype);
  // One interface can have several names: webkitURL is URL, and Image makes an HTMLImageElement.
  const isAlias = ([name, value]) => value.prototype.constructor !== value || value.name !== name;
  const nameOf = new Map(interfaces.filter((x) => !isAlias(x)).map(([name, value]) => [value.prototype, name]));
  const walked = interfaces.filter((x) => !isAlias(x));
  const factories = interfaces.filter(([, value]) => value.prototype.constructor !== value);

  // Keeps an object under its own interface and under those that it inherits from.
  function keep(object, isFirst = false) {
    if (!isObject(object)) return;
    try {
      if (object === global || object === global.top || object === global.parent) return;
      for (let proto = getPrototypeOf(object); proto; proto = getPrototypeOf(proto)) {
        const name = nameOf.get(proto);
        if (!name) continue;
        if (!objects.has(name)) objects.set(name, []);
        const list = objects.get(name);
        if (list.length > 3 || list.includes(object)) continue;
        if (isFirst) list.unshift(object);
        else list.push(object);
      }
    } catch {
      // A window of another site lets nobody look.
    }
  }
  const promises = [];
  const late = new Set(); // Answers that did not come yet. Some never will.
  async function resultOf(request) {
    const done = new Promise((ok) => {
      request.onsuccess = ok;
      request.onerror = ok;
    });
    await Promise.race([done, pause(400)]);
    try {
      take(request.result);
    } catch {
      // It has none.
    }
  }
  function take(answer) {
    if (!isObject(answer)) return;
    if (typeof answer.then === 'function') {
      const taken = answer.then(take, () => {}).then(() => late.delete(taken));
      late.add(taken);
      promises.push(Promise.race([taken, pause(400)]));
      return;
    }
    keep(answer);
    if (Array.isArray(answer)) answer.slice(0, 3).forEach(take);
    // A request tells its result with an event.
    if (nameOf.has(getPrototypeOf(answer)) && 'onsuccess' in answer) promises.push(resultOf(answer));
  }

  // One use. `run` gives the answer. A use that ended without an error is worth more than one with an error.
  let sinceRest = 0;
  function use(api, name, run) {
    const key = `${api} ${name}`;
    sinceRest++;
    try {
      const answer = run();
      uses.set(key, 'ok');
      take(answer);
      return { answer };
    } catch (error) {
      if (!uses.has(key)) uses.set(key, String(error?.name ?? error));
      return { error };
    }
  }
  const rest = async () => {
    if (sinceRest < 40) return;
    sinceRest = 0;
    await pause();
  };

  // What an error says that is wanted in place of what was given.
  const plain = () => 'c1';
  const kindsOf = (type) => (type ?? '').replace(/[()]/g, '').split(' or ');
  const bytesFor = (message) =>
    /Float32/.test(message) ? new Float32Array(16) : /Int32/.test(message) ? new Int32Array(16) : new Uint8Array(16);
  function better(args, message) {
    const next = [...args];
    const few = /(\d+) arguments? required/.exec(message);
    if (few) {
      while (next.length < Number(few[1])) next.push(plain());
      return next;
    }
    const [, place = 1] = /parameter (\d+)/.exec(message) ?? [];
    const at = place - 1;
    const [, type] = /(?:not of type|convert value to) '([^']+)'/.exec(message) ?? [];
    const has = kindsOf(type).flatMap((kind) => objects.get(kind) ?? [])[0];
    if (has) next[at] = has;
    else if (/ArrayBuffer|TypedArray|Uint8|Int32|Float32/.test(message)) next[at] = bytesFor(message);
    else if (type === 'Function' || /callback|not a function/i.test(message)) next[at] = () => {};
    else if (/sequence|iterable|array|iterator/i.test(message)) next[at] = [];
    else if (/non-finite/.test(message)) next.forEach((x, k) => typeof x === 'string' && (next[k] = 1));
    else if (/double|float|integer|finite|long|number/i.test(message)) next[at] = 1;
    else if (/dictionary|object|type '/i.test(message)) next[at] = {};
    else if (/URL/i.test(message)) next[at] = new URL('/c1', global.location.href).href;
    else return undefined;
    return next;
  }
  // When an error names nothing that helps, arguments of one kind are tried.
  const KINDS = [() => 1, () => new Uint8Array(16), () => ({})];
  function call(api, name, length, run) {
    const kinds = [...KINDS];
    let args = Array.from({ length }, plain);
    for (let n = 0; n < 12; n++) {
      const { error } = use(api, name, () => run(args));
      if (!error) return;
      const next = better(args, String(error.message));
      if (next && (next.length !== args.length || next.some((x, k) => x !== args[k]))) args = next;
      else if (args.length && kinds.length) args = args.map(kinds.shift());
      else return;
    }
  }

  // The first objects. Everything else is found in them.
  function begin() {
    if (inPage) {
      const apart = document.implementation.createHTMLDocument('c1');
      const box = document.createElement('div');
      apart.body.append(box);
      for (const tag of tags.html) keep(box.appendChild(apart.createElement(tag)));
      for (const tag of tags.svg) keep(box.appendChild(apart.createElementNS('http://www.w3.org/2000/svg', tag)));
      keep(box.appendChild(apart.createElementNS('http://www.w3.org/1998/Math/MathML', 'mi')));
      keep(apart);
      for (const node of ['createTextNode', 'createComment', 'createAttribute']) keep(apart[node]('c1'));
      keep(new Document().createCDATASection('c1'));
      keep(apart.createProcessingInstruction('a', 'b'));
      const style = document.createElement('style');
      style.textContent = tags.css;
      document.head.append(style);
      const rules = (list) => {
        for (const rule of list) {
          keep(rule);
          keep(rule.style);
          if (rule.cssRules) rules(rule.cssRules);
        }
      };
      rules(style.sheet.cssRules);
      const live = document.body.appendChild(document.createElement('div'));
      live.innerHTML = '<form><input name="c1"><select><option>a</select></form><p style="color:red">text</p>';
      live.append(document.createElement('canvas'), document.createElement('video'), document.createElement('audio'));
      keep(live.animate({ opacity: [0, 1] }, 1000));
      keep(live.querySelector('p').style);
      for (const kind of tags.events) use('Document', 'createEvent', () => apart.createEvent(kind));
      getSelection().selectAllChildren(live.querySelector('p'));
      keep(document, false);
    }
    for (const kind of ['2d', 'webgl', 'webgl2', 'bitmaprenderer', 'webgpu']) {
      if (inPage) use('HTMLCanvasElement', 'getContext', () => document.createElement('canvas').getContext(kind));
      use('OffscreenCanvas', 'getContext', () => new OffscreenCanvas(8, 8).getContext(kind));
    }
    use('Response', 'Response', () => new Response('c1'));
    use('Blob', 'Blob', () => new Blob(['c1']));
    use(inPage ? 'Window' : 'WorkerGlobalScope', 'fetch', () => fetch('/c1.json'));
    for (const seed of self.interfaceSeeds(keep, fresh)) {
      try {
        const answer = seed();
        if (Array.isArray(answer)) answer.forEach(take);
        else take(answer);
      } catch {
        // Not in this place.
      }
    }
  }

  function useStatic(name, made) {
    if (!isAvoided(`${name}.constructor`)) call(name, 'constructor', made.length, (args) => new made(...args));
    for (const member of getOwnPropertyNames(made)) {
      if (['length', 'name', 'prototype', 'arguments', 'caller'].includes(member)) continue;
      const { value, get } = getOwnPropertyDescriptor(made, member);
      if (isAvoided(`${name}.${member}`)) continue;
      if (get) use(name, `static get ${member}`, () => made[member]);
      else if (typeof value === 'function')
        call(name, `static ${member}`, value.length, (args) => made[member](...args));
    }
  }
  async function useMembers(name, prototype, first) {
    // A live document answers what one apart does not know.
    const live = name === 'Document' && inPage ? document : first;
    const now = () => fresh.get(name)?.() ?? first;
    const setters = [];
    // What a page may not change, such as the address, is on the object itself.
    const isFixed = ({ get, configurable } = {}) => !!get && !configurable;
    const own = getOwnPropertyNames(first).filter((member) => isFixed(getOwnPropertyDescriptor(first, member)));
    for (const member of [...getOwnPropertyNames(prototype), ...own]) {
      if (member === 'constructor' || isAvoided(`${name}.${member}`)) continue;
      const { value, get, set } = getOwnPropertyDescriptor(own.includes(member) ? first : prototype, member);
      // The engine names those by the class of the object, not by the one that declares them.
      const api = own.includes(member) ? nameOf.get(getPrototypeOf(first)) : name;
      const had = get && use(api, `get ${member}`, () => get.call(live)).answer;
      const same = isObject(had) && !nameOf.has(getPrototypeOf(had)) ? null : (had ?? null);
      if (set && !isAvoided(`${name}.set ${member}`)) setters.push([member, () => set.call(now(), same)]);
      if (typeof value === 'function') call(name, member, value.length, (args) => value.apply(now(), args));
      await rest();
    }
    for (const [member, run] of setters) use(name, `set ${member}`, run);
  }
  async function useInterface(name, made) {
    const { prototype } = made;
    tellStep(name);
    useStatic(name, made);
    const list = objects.get(name) ?? [];
    if (!list.length) return false;
    const [first] = list;
    await useMembers(name, prototype, first);
    const isList = getOwnPropertyDescriptor(prototype, 'length') && Symbol.iterator in prototype;
    // The engine names those by the class of the object: a RadioNodeList is a NodeList as well.
    const own = nameOf.get(getPrototypeOf(first)) ?? name;
    if (isList || tags.named.includes(name)) use(own, 'by name', () => [first[0], first.c1]);
    return true;
  }

  // Functions and values that the global object has itself.
  async function useGlobal() {
    const setters = [];
    const own = [global];
    for (let p = getPrototypeOf(global); p && p !== Object.prototype; p = getPrototypeOf(p)) own.push(p);
    for (const holder of own)
      for (const member of getOwnPropertyNames(holder)) {
        if (isLanguage.has(member) || OURS.includes(member) || /^[A-Z]/.test(member)) continue;
        if (isAvoided(`Window.${member}`) || global[member]?.prototype?.constructor === global[member]) continue;
        const { value, get, set } = getOwnPropertyDescriptor(holder, member);
        const api = nameOf.get(holder) ?? nameOf.get(getPrototypeOf(global));
        if (get) {
          const { answer } = use(api, `get ${member}`, () => get.call(global));
          if (set) setters.push([api, member, () => set.call(global, answer)]);
        } else if (typeof value === 'function') call(api, member, value.length, (args) => value.apply(global, args));
        else if (isObject(value))
          for (const [inner, { value: f }] of Object.entries(Object.getOwnPropertyDescriptors(value)))
            if (typeof f === 'function' && !isAvoided(`${member}.${inner}`))
              call(member, inner, f.length, (args) => f.apply(value, args));
        await rest();
      }
    return () => setters.forEach(([api, member, run]) => use(api, `set ${member}`, run));
  }

  begin();
  await Promise.all(promises.splice(0));
  tellStep('the global object');
  const setGlobals = await useGlobal();
  for (const [name, made] of factories) call(name, 'constructor', made.length, (args) => new made(...args));
  // The global object was used just now, with everything it inherits.
  const left = new Map(walked.filter(([, made]) => !(global instanceof made)));
  // Every round can bring objects of interfaces that had none before. A service worker takes seconds to start when the
  // computer has much to do, so what is late has some time as well.
  let over;
  for (let round = 0; round < 12 && left.size; round++) {
    const before = left.size;
    for (const [name, made] of [...left]) if (await useInterface(name, made)) left.delete(name);
    await Promise.all(promises.splice(0));
    if (left.size < before) continue;
    if (!late.size) break;
    over ??= pause(8000).then(() => late.clear());
    await Promise.race([over, ...late]);
  }
  setGlobals();
  await pause(300);
  return { uses: [...uses], unreached: [...left.keys()], interfaces: walked.length };
};
