// Names that a script finds in every page and that no script made.

// Of the language itself: they say nothing about the browser.
export const LANGUAGE = new Set(
  `Array ArrayBuffer BigInt BigInt64Array BigUint64Array Boolean DataView Date Error EvalError Float32Array Float64Array
  Function Int16Array Int32Array Int8Array JSON Map Math Number Object Promise Proxy RangeError ReferenceError Reflect
  RegExp Set String Symbol SyntaxError TypeError URIError Uint16Array Uint32Array Uint8Array Uint8ClampedArray WeakMap
  WeakRef WeakSet parseInt parseFloat isNaN isFinite escape unescape encodeURI encodeURIComponent decodeURI
  decodeURIComponent`.split(/\s+/),
);
// Of the language too, but an older browser has some of them not, and a page only has SharedArrayBuffer when it is
// isolated. So reading one can fail.
const NOT_EVERYWHERE = new Set(
  `AggregateError AsyncDisposableStack Atomics DisposableStack FinalizationRegistry Float16Array Iterator
  SharedArrayBuffer SuppressedError Temporal`.split(/\s+/),
);
// Of the browser.
export const BROWSER = new Set(
  `window self top parent frames document navigator location screen history localStorage sessionStorage indexedDB caches
  performance crypto visualViewport speechSynthesis chrome console fetch atob btoa matchMedia getComputedStyle postMessage
  requestAnimationFrame addEventListener setTimeout setInterval queueMicrotask Intl WebAssembly XMLHttpRequest WebSocket
  Worker SharedWorker Blob URL URLSearchParams Headers Request Response FormData FileReader TextEncoder TextDecoder
  AudioContext OfflineAudioContext webkitAudioContext OffscreenCanvas Image Audio Path2D RTCPeerConnection Notification
  MutationObserver IntersectionObserver ResizeObserver PerformanceObserver MediaSource MediaRecorder EventSource`.split(
    /\s+/,
  ),
);
// Names that no page is without, so reading one never fails.
const ALWAYS = new Set(['undefined', 'NaN', 'Infinity', 'window', 'self', 'document', 'navigator', 'location']);
export const isAlwaysThere = (name) => LANGUAGE.has(name) || ALWAYS.has(name);
export const STANDARD = new Set([...LANGUAGE, ...NOT_EVERYWHERE, ...BROWSER]);
export const isStandard = (name) => STANDARD.has(name);
// Words of the language, also those that only strict code keeps for itself.
export const RESERVED = new Set(
  `await break case catch class const continue debugger default delete do else enum export extends false finally for
  function if implements import in instanceof interface let new null package private protected public return static super
  switch this throw true try typeof var void while with yield`.split(/\s+/),
);
