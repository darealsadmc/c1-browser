// Ordinary code to protect with other people's obfuscators and to make readable again. Every program defines
// `globalThis.f`, which gives a text; `calls` are inputs for it, the first of them runs in the recording.
export const PROGRAMS = {
  sums: {
    source: `
function check(list, limit) {
  let sum = 0;
  let note = 'none';
  for (let i = 0; i < list.length; i++) {
    if (list[i] > limit) {
      sum += list[i] * 2;
      note = 'big';
    } else {
      sum -= 1;
    }
  }
  sum = sum ^ 0x55;
  const parts = [note, sum];
  return parts.join(':');
}
function hash(text) {
  let h = 2166136261;
  for (const c of text.split('')) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return 'hash ' + (h >>> 0).toString(16);
}
globalThis.f = (x) => check([1, 9, x], 5) + '|' + hash('salt-' + x);`,
    calls: ['f(7)', 'f(3)', 'f("a")', 'f(99)', 'f("a longer text")'],
  },
  shop: {
    source: `
class Basket {
  #items = new Map();
  static limit = 5;
  add({ name, price = 1 }, ...tags) {
    if (this.#items.size >= Basket.limit) throw new RangeError('basket is full');
    this.#items.set(name, { price, tags });
    return this;
  }
  get total() {
    let total = 0;
    for (const { price } of this.#items.values()) total += price;
    return total;
  }
  *names() {
    for (const [name, { tags }] of this.#items) yield tags.length ? name + '(' + tags.join('/') + ')' : name;
  }
}
const kinds = { apple: 'fruit', pear: 'fruit', leek: 'vegetable' };
function describe(names) {
  const basket = new Basket();
  const counted = {};
  let failed = 0;
  outer: for (const name of names) {
    switch (kinds[name]) {
      case 'fruit':
        counted.fruit = (counted.fruit ?? 0) + 1;
        break;
      case 'vegetable':
        counted.vegetable = (counted.vegetable ?? 0) + 1;
        break;
      default:
        if (name === 'stop') break outer;
        failed++;
        continue;
    }
    try {
      basket.add({ name: name + basket.total, price: name.length }, ...(name === 'pear' ? ['green', 'ripe'] : []));
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      failed += 10;
    } finally {
      counted.seen = (counted.seen || 0) + 1;
    }
  }
  return JSON.stringify(counted) + ' ' + [...basket.names()] + ' total ' + basket.total + ' failed ' + failed;
}
globalThis.f = (text) => describe(text.split(' '));`,
    calls: [
      'f("apple pear leek")',
      'f("apple stone apple")',
      'f("pear pear pear pear pear pear leek")',
      'f("leek stop pear")',
      'f("")',
    ],
  },
  readings: {
    source: `
var state = 7;
function next() {
  state = (state * 48271) % 2147483647;
  return state;
}
function mix(a, b) {
  var i = 0;
  while (i < 4) {
    a = (a << 5) - a + b;
    a |= 0;
    if (a % 3 === 0) a ^= 0x5bd1e995;
    i++;
  }
  return a >>> 0;
}
function collect(source) {
  var out = [];
  var keys = ['platform', 'language', 'cores', 'missing'];
  for (var i = 0; i < keys.length; i++) {
    var value = source[keys[i]];
    if (typeof value === 'undefined') {
      out.push('?');
    } else if (value && value.length > 5) {
      out.push(keys[i].charAt(0) + '=' + value.slice(0, 5) + '~');
    } else {
      out.push(keys[i].charAt(0) + '=' + value);
    }
  }
  return out;
}
globalThis.f = function (platform, cores) {
  state = 7;
  var fields = collect({ platform: platform, language: 'en-GB', cores: cores });
  var code = 0;
  fields.forEach(function (field, n) {
    code = mix(code ^ next(), field.length * (n + 1));
  });
  return fields.join(';') + '#' + code.toString(36);
};`,
    calls: ['f("Win32", 8)', 'f("Linux x86_64", 4)', 'f("", 0)', 'f("MacIntel", 12)', 'f("iPhone", undefined)'],
  },
};
