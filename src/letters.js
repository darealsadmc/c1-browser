// The other ways in which a server can write a letter: \xfc, \u00fc, \374 and \/ in a script, &uuml; and &#252; in
// HTML. For a whole text and one layer; src/spellings.js reads every layer of any piece.

// Names of U+00A0 to U+00FF, in their order, as HTML has them.
const LATIN =
  `nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro
  para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil
  Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave
  Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml
  igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute
  thorn yuml`.split(/\s+/);
const FIRST = 0xa0;
const OTHERS = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  euro: '€',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  bull: '•',
  trade: '™',
};
/** Name -> letter, as HTML has them. Not all: those of Latin-1 and a few signs. */
export const NAMED = new Map([
  ...LATIN.map((name, n) => [name, String.fromCharCode(FIRST + n)]),
  ...Object.entries(OTHERS),
]);
const MOST = 0x10ffff;
const letter = (code) => (code <= MOST ? String.fromCodePoint(code) : undefined);
const BEHIND = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' }; // Any other sign behind a \ is itself
const SIGN =
  /\\x([\da-f]{2})|\\u([\da-f]{4})|\\u\{([\da-f]{1,6})\}|&#(\d{1,7});|&#x([\da-f]{1,6});|&(\w{2,8});|\\([0-3][0-7]{2})|\\(["'`/\\bfnrtv])/gi;

const codeOf = (hex, decimal, octal) => (decimal ? Number(decimal) : octal ? parseInt(octal, 8) : parseInt(hex, 16));

/** The text with these letters written as themselves, or undefined when it has none. */
export function spelledOut(text) {
  let isOther = false;
  const out = text.replace(SIGN, (sign, x, u, braces, decimal, hex, name, octal, own) => {
    const made = own
      ? (BEHIND[own] ?? own)
      : name
        ? NAMED.get(name)
        : letter(codeOf(x ?? u ?? braces ?? hex, decimal, octal));
    if (made === undefined) return sign;
    isOther = true;
    return made;
  });
  return isOther ? out : undefined;
}
