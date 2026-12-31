// What src/taint.js knows about functions and classes by their name. A name that is in none of these lists belongs to
// the outside: what such a function gives is a source, and what it is given has left the script.
const words = (text) => new Set(text.split(/\s+/));

// Functions of the language that ask nobody: what they give is made of what they were given.
export const PASSES = words(
  `[Symbol.iterator] abs acos acosh apply Array asin asinh assign at atan atan2 atanh atob bind Boolean btoa call cbrt ceil
  charAt charCodeAt clz32 codePointAt concat cos cosh decode decodeURI decodeURIComponent encode encodeInto encodeURI
  encodeURIComponent endsWith entries escape every exec exp expm1 filter find findIndex findLast findLastIndex flat
  flatMap floor forEach freeze from fromCharCode fromCodePoint fromEntries fround get has hasOwn hasOwnProperty hypot
  imul includes indexOf isArray isFinite isInteger isNaN isSafeInteger join keys lastIndexOf log log10 log1p log2 map
  match matchAll max min normalize Number Object of padEnd padStart parse parseFloat parseInt pow reduce reduceRight
  repeat replace replaceAll round seal search sign sin sinh slice some split sqrt startsWith String stringify subarray
  substr substring tan tanh test toFixed toLowerCase toPrecision toReversed toSorted toSpliced toString toUpperCase
  trim trimEnd trimStart trunc unescape valueOf values with`,
);
// The same for functions of Promise itself. What they are given comes out of the promise, see src/taint-promises.js.
export const PROMISES = words('all allSettled any race reject resolve try withResolvers');
// And those that change what they are called on.
export const CHANGES = words(
  'add clear copyWithin delete fill next pop push reverse set shift sort splice unshift return throw',
);
// Function -> which of its arguments say where it writes.
export const PLACES = { copyWithin: [0, 1, 2], fill: [1, 2], set: [1], splice: [0, 1] };
export const isView = (name) => /^[gs]et(Big)?(Int|Uint|Float)\d+$/.test(name); // Of a DataView
// These call a function they are given, and what that one gives goes into their result.
export const CALLS = words(
  `every filter find findIndex findLast findLastIndex flatMap from groupBy map parse reduce reduceRight replace replaceAll some
  sort stringify toSorted`,
);
// The text these give holds several things side by side.
export const JOINS = words('concat join replace replaceAll stringify toString');
// These call a function they are given with one entry of a list after the other.
export const EACH = words('every filter find findIndex flatMap forEach map some');
// These stop at the first entry for which the function says yes, or no.
export const ASKS = words('every find findIndex findLast findLastIndex some');
// What the first parameters of a function are that these call: an entry, the place of one, or what it gave before.
export const GIVES = {
  ...Object.fromEntries([...EACH, 'findLast', 'findLastIndex'].map((name) => [name, ['entry', 'at']])),
  reduce: ['before', 'entry', 'at'],
  reduceRight: ['entry', 'entry', 'at'],
  sort: ['entry', 'entry'],
  toSorted: ['entry', 'entry'],
};
// These give one entry of a list or Map, and nobody can say which one without following every entry.
export const TAKES = words('at find findLast get pop shift');
// Everything in what these give is made of the one text or list that they are given.
export const WHOLE = words('decode encode exec filter from match matchAll parse slice split toReversed toSorted');
// They write what the browser knows over all that was in a list.
export const FILLS =
  /^(getRandomValues|readPixels|get(Float|Byte)(Frequency|TimeDomain)Data|copyFromChannel|encodeInto)$/;
// Functions of Object, of Reflect and of every object. With an object of the script they ask nothing of the browser.
// toLocaleString is none of them: it shows the language of the visitor.
export const OBJECTS = words(
  `create defineProperties defineProperty deleteProperty getOwnPropertyDescriptor getOwnPropertyDescriptors
  getOwnPropertyNames getOwnPropertySymbols getPrototypeOf groupBy is isExtensible isFrozen isPrototypeOf isSealed ownKeys
  preventExtensions propertyIsEnumerable setPrototypeOf __defineGetter__ __defineSetter__ __lookupGetter__ __lookupSetter__`,
);
// Of these, those that answer with an object as it is, or whether something is so. What is in the object is no part of
// the answer.
export const ABOUT = words(
  `create deleteProperty getOwnPropertySymbols getPrototypeOf is isExtensible isFrozen isPrototypeOf isSealed
  preventExtensions propertyIsEnumerable setPrototypeOf __lookupGetter__ __lookupSetter__`,
);
export const BUILDS = /^(\w*Array|Object|Map|Set|RegExp|String|Number|Boolean|\w*Error)$/; // Out of what they are given
export const DEFINES = words('assign defineProperties defineProperty set setPrototypeOf');
export const MAPS = /^(Map|WeakMap)$/;
// Classes of the language. What they are given goes nowhere, and what they make holds nothing else.
export const PLAIN =
  /^(\w*Array|ArrayBuffer|SharedArrayBuffer|DataView|Date|\w*Error|Map|Set|WeakMap|WeakSet|WeakRef|Object|Proxy|RegExp|Promise|String|Number|Boolean|Function|Symbol|BigInt)$/;
// Functions of SubtleCrypto whose result is made of what they are given. generateKey() makes something new.
export const CIPHERS = words(
  'digest encrypt decrypt sign verify importKey exportKey deriveKey deriveBits wrapKey unwrapKey',
);
// Classes of the browser that only hold what they are given.
export const HOLDS =
  /^(Blob|CryptoKey|File|FormData|Headers|Request|Response|TextDecoder|TextEncoder|URL|URLSearchParams)$/;
// Objects of the language that hold constants.
export const SPACES = /^(Atomics|Intl|JSON|Math|Reflect)$/;
export const SHARES = /^(\w+Array|DataView)$/; // Two of these can show the same bytes
// Bytecodes that are given a row of registers: the operand with the first one. The next says how many.
export const ROWS = {
  CallJSRuntime: 1,
  CallRuntime: 1,
  CallRuntimeForPair: 1,
  Construct: 1,
  ConstructWithSpread: 1,
  InvokeIntrinsic: 1,
};
export const READS_ACCUMULATOR =
  /^(ToString|ToObject|ToName|CreateArrayFromIterable|ArrayDestructure|DeleteProperty\w+|SetPendingMessage)$/;
