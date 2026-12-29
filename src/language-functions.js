// The names of the functions of the language that give the same for the same: all but those for time and chance. What a
// function of the browser gives for the same arguments can be something else each time.
const LISTS = [[].values(), new Map().values(), new Set().values(), 'a'.matchAll(/a/g)].map(Object.getPrototypeOf);
const TYPED = Object.getPrototypeOf(Uint8Array);
const CLASSES = [
  Object,
  Function,
  Array,
  String,
  Number,
  Boolean,
  Symbol,
  BigInt,
  RegExp,
  Error,
  Proxy,
  Promise,
].concat([Map, Set, WeakMap, WeakSet, ArrayBuffer, DataView, TYPED]);
const HOLDERS = [...CLASSES, ...CLASSES.map((one) => one.prototype), ...LISTS, Math, JSON, Reflect].filter(Boolean);
const GLOBAL =
  'eval parseInt parseFloat isNaN isFinite escape unescape encodeURI decodeURI encodeURIComponent decodeURIComponent';
const NAMES = new Set([
  ...HOLDERS.flatMap((one) => Object.getOwnPropertyNames(one)),
  ...CLASSES.map((one) => one.name),
  ...GLOBAL.split(' '),
]);
const DIFFERS = /^(random|toLocale\w+|localeCompare)$/;

/** By its name only: a function of the browser that is called `get` counts as one of the language. */
export const isOfLanguage = (name) => NAMES.has(name) && !DIFFERS.test(name);
