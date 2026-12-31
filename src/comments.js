// Finds the comments in a script, a style sheet or a page, so an agent gets them apart from the code.
// Only the words inside are blanked, one space each, so every position in the code stays the same.
const BEFORE_REGEX = new Set(
    'return typeof instanceof in of new delete void throw case do else yield await'.split(' '),
  ),
  HEAD = new Set(['if', 'while', 'for', 'with']);

// The [from, to] of the words inside each comment. JavaScript has one hard question: does "/" divide or start a
// pattern?
function inScript(s) {
  const out = [],
    open = [];
  let i = 0,
    regex = true,
    word = '',
    lineStart = true;
  const line = (from) => {
    const m = /[\n\r\u2028\u2029]/g;
    m.lastIndex = from;
    const e = m.exec(s)?.index ?? s.length;
    out.push([from, e]);
    i = e;
  };
  const template = () => {
    for (; i < s.length; i++) {
      if (s[i] === '\\') i++;
      else if (s[i] === '`') {
        i++;
        regex = false;
        return;
      } else if (s[i] === '$' && s[i + 1] === '{') {
        i += 2;
        open.push('`');
        regex = true;
        return;
      }
    }
  };
  if (s.startsWith('#!')) line(2);
  while (i < s.length) {
    const c = s[i],
      before = word;
    word = '';
    if (/\s/.test(c)) {
      if (/[\n\r\u2028\u2029]/.test(c)) lineStart = true;
      i++;
      word = before;
      continue;
    }
    if (c === '/' && s[i + 1] === '/') {
      line(i + 2);
      word = before;
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      const e = s.indexOf('*/', i + 2),
        to = e < 0 ? s.length : e;
      out.push([i + 2, to]);
      i = Math.min(s.length, to + 2);
      word = before;
      continue;
    }
    if (s.startsWith('<!--', i)) {
      line(i + 4);
      continue;
    }
    if (lineStart && s.startsWith('-->', i)) {
      line(i + 3);
      continue;
    }
    lineStart = false;
    if (c === '"' || c === "'") {
      for (i++; i < s.length && s[i] !== c && s[i] !== '\n'; i++) if (s[i] === '\\') i++;
      i++;
      regex = false;
      continue;
    }
    if (c === '`') {
      i++;
      template();
      continue;
    }
    if (c === '/' && regex) {
      let j = i + 1,
        set = false;
      for (; j < s.length && !/[\n\r]/.test(s[j]); j++) {
        if (s[j] === '\\') j++;
        else if (s[j] === '[') set = true;
        else if (s[j] === ']') set = false;
        else if (s[j] === '/' && !set) break;
      }
      if (s[j] === '/') {
        i = j + 1;
        while (/[\w$]/.test(s[i] ?? '')) i++;
        regex = false;
        continue;
      }
    }
    if (/[\p{ID_Start}$_\\#\d]/u.test(c) || c > '\x7f') {
      // eslint-disable-next-line no-misleading-character-class -- the joiners can stand in a name on their own
      const m = /(?:[\p{ID_Continue}$\u200c\u200d\\#]|[\ud800-\udfff])+/uy;
      m.lastIndex = i;
      const w = m.exec(s)?.[0] ?? c,
        member = s[i - 1] === '.' && s[i - 2] !== '.';
      i += w.length;
      word = member ? '.' : w;
      regex = !member && BEFORE_REGEX.has(w);
      continue;
    }
    if (c === '(') {
      open.push(HEAD.has(before) ? 'head' : '(');
      regex = true;
    } else if (c === ')') regex = open.pop() === 'head';
    else if (c === '{') {
      open.push(
        regex &&
          /[=(,:?[&|]$/.test(s.slice(Math.max(0, i - 200), i).trimEnd()) &&
          !s
            .slice(Math.max(0, i - 200), i)
            .trimEnd()
            .endsWith('=>')
          ? 'object'
          : '{',
      );
      regex = true;
    } else if (c === '}') {
      const was = open.pop();
      if (was === '`') {
        i++;
        template();
        continue;
      }
      regex = was !== 'object';
    } else if (c === ']') regex = false;
    else if ((c === '+' || c === '-') && s[i + 1] === c) {
      i += 2;
      continue;
    } else regex = true;
    i++;
  }
  return out;
}
const matches = (s, r, a, b) =>
  [...s.matchAll(r)]
    .filter((m) => m[0].startsWith(a))
    .map((m) => [
      m.index + a.length,
      m.index + m[0].length - (m[0].length >= a.length + b.length && m[0].endsWith(b) ? b.length : 0),
    ]);
const FIND = {
  script: inScript,
  html: (s) => matches(s, /<!--[^]*?(?:-->|$)/g, '<!--', '-->'),
  css: (s) => matches(s, /"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'|\/\*[^]*?(?:\*\/|$)/g, '/*', '*/'),
};

// `code` has the same length as `text`; each comment says where its words were.
export function separate(text, kind = 'script') {
  const comments = [];
  let code = '',
    at = 0;
  for (const [from, to] of FIND[kind](text)) {
    const words = text.slice(from, to);
    if (!words.trim()) continue;
    code += text.slice(at, from) + words.replace(/[^\n\r]/g, ' ');
    at = to;
    comments.push({ offset: from, text: words });
  }
  return { code: code + text.slice(at), comments };
}
