// The addresses that HTML or a style sheet makes a browser fetch, and where each stands. Reads a page once from
// beginning to end, so that a hostile one cannot make it slow. Links, comments and the text of scripts fetch nothing.
const FETCHES = new Set('src href data poster background srcset imagesrcset xlink:href'.split(' '));
const LISTS = new Set(['srcset', 'imagesrcset']);
const ONLY_LINKS = new Set(['a', 'area', 'base', 'form']);
const IN_STYLE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"'()]+))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/dgi;
const TAG = /<(?:(!--)|([a-z][^\s/>]*))/gi;
const NAME = /[\s/]*([^\s/>=]+)\s*(=?)\s*/y;
const BARE = /[^\s>]*/y;

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescaped = (text) =>
  text.replace(/&(?:(amp|lt|gt|quot|apos)|#(\d{1,7})|#x([\da-f]{1,6}));/gi, (all, name, tens, hex) => {
    if (name) return NAMED[name.toLowerCase()];
    const code = tens ? Number(tens) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

const plain = (url) => url.split('#')[0];

function* inStyle(text, offset = 0) {
  for (const m of text.matchAll(IN_STYLE)) {
    const k = m.findIndex((part, i) => i && part !== undefined);
    yield { address: m[k], at: offset + m.indices[k][0] };
  }
}

// The attributes of a tag, from the end of its name: { list: [{ name, value, at }], end }. A quote that never ends
// takes the rest of the page, as in a browser.
function attributesAt(text, start) {
  const list = [];
  let end = start;
  for (;;) {
    NAME.lastIndex = end;
    const [all, name, has] = NAME.exec(text) ?? [];
    if (!all) return { list, end };
    end = NAME.lastIndex;
    if (!has) continue;
    const quote = text[end];
    if (quote === '"' || quote === "'") {
      const close = text.indexOf(quote, end + 1);
      if (close < 0) return { list, end: text.length };
      list.push({ name: name.toLowerCase(), value: text.slice(end + 1, close), at: end + 1 });
      end = close + 1;
    } else {
      BARE.lastIndex = end;
      const [value] = BARE.exec(text);
      list.push({ name: name.toLowerCase(), value, at: end });
      end += value.length;
    }
  }
}

function* inHtml(text) {
  const tag = new RegExp(TAG);
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    if (m[1]) {
      const close = text.indexOf('-->', tag.lastIndex);
      if (close < 0) return;
      tag.lastIndex = close;
      continue;
    }
    const element = m[2].toLowerCase();
    const { list, end } = attributesAt(text, tag.lastIndex);
    for (const { name, value, at } of list) {
      if (name === 'style') yield* inStyle(value, at);
      else if (element === 'base' && name === 'href') yield { address: value, at, isBase: true };
      else if (LISTS.has(name))
        for (const part of value.matchAll(/[^\s,]\S*/g))
          yield { address: part[0].replace(/,+$/, ''), at: at + part.index };
      else if (FETCHES.has(name) && !ONLY_LINKS.has(element)) yield { address: value, at };
    }
    tag.lastIndex = end;
    if (element !== 'script' && element !== 'style') continue;
    const over = element === 'script' ? /<\/script/gi : /<\/style/gi;
    over.lastIndex = end;
    const close = over.exec(text)?.index ?? text.length;
    if (element === 'style') yield* inStyle(text.slice(end, close), end);
    tag.lastIndex = close;
  }
}

// Whole address without its fragment -> the offset of the first place that has it.
export function addressesIn(text, url, isStyle) {
  const out = new Map();
  let base = url;
  let hasBase = false;
  for (const { address, at, isBase } of isStyle ? inStyle(text) : inHtml(text)) {
    const whole = URL.parse((isStyle ? address : unescaped(address)).trim(), isBase ? url : base)?.href;
    if (!whole) continue;
    if (!isBase) {
      if (!out.has(plain(whole))) out.set(plain(whole), at);
    } else if (!hasBase) {
      base = whole;
      hasBase = true;
    }
  }
  return out;
}
