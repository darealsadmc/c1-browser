// What the code that print.rs writes needs beside itself. It takes the functions of the language before a page can
// change them. Each says what it does as the specification of JavaScript has it.
/* eslint no-unused-vars: off -- the printed code uses them */
const { apply, construct, defineProperty, getOwnPropertyDescriptor, getPrototypeOf, ownKeys } = Reflect;
const { setPrototypeOf, freeze } = Object;
const NOT_YET = {}; // What a slot holds before its declaration ran
const isObject = (x) => x !== null && (typeof x === 'object' || typeof x === 'function');

/** The program came to something that it does not know. No handler of the program sees this. */
class Stop extends Error {}
const stop = (why) => {
  throw new Stop(why);
};
const own = (object, key, value, enumerable = true, writable = true, configurable = true) => {
  if (!defineProperty(object, key, { __proto__: null, value, enumerable, writable, configurable }))
    throw new TypeError('Cannot define property');
};
const accessor = (object, key, enumerable, configurable, get, set) => {
  const both = { __proto__: null, enumerable, configurable };
  if (get) both.get = get;
  if (set) both.set = set;
  if (!defineProperty(object, key, both)) throw new TypeError('Cannot define property');
};
const more = (list, rest) => {
  for (let i = 0, n = list.length; i < rest.length; i++) own(list, n + i, rest[i]);
  return list;
};
const append = (list, iterable) => {
  for (const one of iterable) own(list, list.length, one);
};
const copy = (to, from, ...except) => {
  if (from === null || from === undefined) return;
  const left = Object(from);
  for (const key of ownKeys(left))
    if (!except.includes(key) && getOwnPropertyDescriptor(left, key)?.enumerable) own(to, key, from[key]);
};
const toKey = (x) => ownKeys({ [x]: 0 })[0];
const toObject = (x) => {
  if (x === null || x === undefined) throw new TypeError('Cannot convert undefined or null to object');
  return Object(x);
};
const strictly = (() => {
  'use strict';
  return { set: (o, k, x) => void (o[k] = x), delete: (o, k) => delete o[k] };
})();
const loosely = { set: (o, k, x) => void (o[k] = x), delete: (o, k) => delete o[k] };
const setFor = (o, k, x, receiver, isStrict) => {
  if (!Reflect.set(o, k, x, receiver) && isStrict) throw new TypeError('Cannot assign to read only property');
};
const slotGet = (slot, name) => {
  if (slot.v === NOT_YET) throw new ReferenceError(`Cannot access '${name}' before initialization`);
  return slot.v;
};
const slotSet = (slot, x, isFirst, name) => {
  if (!isFirst) slotGet(slot, name);
  slot.v = x;
};

/** A private name: which objects have it, and what they hold there */
const privateGet = (object, name) => {
  const one = isObject(object) ? name.of.get(object) : undefined;
  if (!one)
    throw new TypeError(`Cannot read private member ${name.name} from an object whose class did not declare it`);
  if (one.kind !== 'accessor') return one.value;
  if (!one.get) throw new TypeError(`'${name.name}' was defined without a getter`);
  return apply(one.get, object, []);
};
const privateSet = (object, name, x) => {
  const one = isObject(object) ? name.of.get(object) : undefined;
  if (!one) throw new TypeError(`Cannot write private member ${name.name} to an object whose class did not declare it`);
  if (one.kind === 'method') throw new TypeError(`Private method '${name.name}' is not writable`);
  if (one.kind === 'field') one.value = x;
  else if (one.set) apply(one.set, object, [x]);
  else throw new TypeError(`'${name.name}' was defined without a setter`);
};
const privateDefine = (object, name, kind, value, get, set) => {
  if (name.of.has(object)) throw new TypeError('Cannot initialize private members twice on the same object');
  name.of.set(object, { kind, value, get, set });
};
const privateHas = (object, name) => {
  if (!isObject(object)) throw new TypeError("Cannot use 'in' operator to search for a private member in a value");
  return name.of.has(object);
};

const sites = new Map();
const template = (site, strings, raw) => {
  if (!sites.has(site)) {
    own(strings, 'raw', freeze(raw), false, false, false);
    sites.set(site, freeze(strings));
  }
  return sites.get(site);
};

const record = (iterator) => {
  if (!isObject(iterator)) throw new TypeError('Result of the Symbol.iterator method is not an object');
  return { iterator, next: iterator.next, isAsync: false };
};
const methodOf = (object, key) => {
  const method = object[key];
  if (method === undefined || method === null) return undefined;
  if (typeof method !== 'function') throw new TypeError('it is not a function');
  return method;
};
const open = (iterable, isAsync) => {
  const own = isAsync ? methodOf(iterable, Symbol.asyncIterator) : undefined;
  if (own) return { ...record(apply(own, iterable, [])), isAsync };
  const method = methodOf(iterable, Symbol.iterator);
  if (!method) throw new TypeError('it is not iterable');
  const sync = record(apply(method, iterable, []));
  return isAsync ? { ...record(waiting(sync)), isAsync } : sync;
};
/** CreateAsyncFromSyncIterator: each answer waits for its value */
const waiting = (sync) => {
  const answer = async (result, closes) => {
    if (!isObject(result)) throw new TypeError(`Iterator result ${String(result)} is not an object`);
    const { done } = result;
    const value = result.value;
    try {
      return { done: !!done, value: await value };
    } catch (error) {
      if (!done && closes) close(sync, true);
      throw error;
    }
  };
  return {
    next: async (...x) => answer(apply(sync.next, sync.iterator, x), true),
    return: async (...x) => {
      const method = methodOf(sync.iterator, 'return');
      return method ? answer(apply(method, sync.iterator, x), false) : { done: true, value: x[0] };
    },
    throw: async (...x) => {
      const method = methodOf(sync.iterator, 'throw');
      if (method) return answer(apply(method, sync.iterator, x), true);
      close(sync, false);
      throw new TypeError('The iterator does not provide a throw method');
    },
  };
};
const result = (x) => {
  if (!isObject(x)) throw new TypeError(`Iterator result ${String(x)} is not an object`);
  const done = !!x.done;
  return [done, done ? undefined : x.value];
};
const close = (of, isAfterThrow) => {
  try {
    const method = methodOf(of.iterator, 'return');
    if (!method) return undefined;
    const x = apply(method, of.iterator, []);
    if (!of.isAsync && !isObject(x)) throw new TypeError(`${String(x)} is not an object`);
    return x;
  } catch (error) {
    if (!isAfterThrow) throw error;
    return undefined;
  }
};
const names = function* (object) {
  for (const name in object) yield name;
};
const step = (all) => {
  const { done, value } = all.next();
  return [done, value];
};

const isConstructor = (x) => {
  try {
    construct(Object, [], x);
    return true;
  } catch {
    return false;
  }
};
const TESTS = {
  there: (slot, name) => void slotGet(slot, name),
  'written once': () => {
    throw new TypeError('Assignment to constant variable.');
  },
  object: (x) => isObject(x) || 'it is not an object',
  iterator: (x) => isObject(x) || 'Result of the Symbol.iterator method is not an object',
  'iterator result': (x) => isObject(x) || `Iterator result ${String(x)} is not an object`,
  constructor: (x) => isConstructor(x) || 'Super constructor is not a constructor',
  'super called': (slot) => {
    if (slot.v === NOT_YET)
      throw new ReferenceError("Must call super constructor in derived class before accessing 'this'");
  },
  'super not called': (slot) => {
    if (slot.v !== NOT_YET) throw new ReferenceError('Super constructor may only be called once');
  },
  'not nullish': (x) => (x !== null && x !== undefined) || `Cannot destructure '${x}' as it is ${x}.`,
  'no static prototype': (x) => x !== 'prototype' || "Classes may not have a static property named 'prototype'",
};
const check = (is, x, name) => {
  const answer = TESTS[is](x, name);
  if (typeof answer === 'string') throw new TypeError(answer);
};
/** Gives a function the name and the length that the program says */
const dressed = (it, name, length, isClass) => {
  own(it, 'length', length, false, false);
  own(it, 'name', name, false, false);
  if (isClass) defineProperty(it, 'prototype', { writable: false });
  return it;
};
