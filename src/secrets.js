// Keeps passwords and card numbers of the person from a model. Fields are known by their names, so what a page has encrypted, packed or
// named in a way nobody would expect is not found. A value that was found once is hidden wherever it turns up afterwards.
const NAME = String.raw`[\w.$\-\[\]%]*(?:passw(?:or)?d|passphrase|passcode|pwd|cvv|cvc|card[_-]?num(?:ber)?)[\w\-\]%]*`;
const KEYED = new RegExp(`^(?:.*[ .])?${NAME}$`, 'i'); // "body user.password"
const PLACES = [
  // "password":"..." also inside a text that is JSON itself
  new RegExp(String.raw`(\\*"${NAME}\\*"\s*:\s*\\*")((?:[^"\\]|\\+[^"\\])*)`, 'gi'),
  // password=... in an address or a form
  new RegExp(String.raw`((?:^|[?&;\s"])${NAME}=)([^&\s"]+)`, 'gi'),
  // A part of a multipart form
  new RegExp(String.raw`(name=\\*"${NAME}\\*"(?:\\r\\n|\r?\n){2})([^\r\n\\]+)`, 'gi'),
];
const SHORTEST = 4; // Hiding every "123" would make answers useless.
const HIDDEN = '<hidden: a password or card number; C1_SECRETS=1 shows it>';

const plain = (x) => x && typeof x === 'object' && !Array.isArray(x);

export class Secrets {
  #known = new Set();

  #learn(value) {
    if (value.length < SHORTEST || value === HIDDEN) return;
    this.#known.add(value);
    // The same value as a form or an address writes it.
    this.#known.add(encodeURIComponent(value));
    try {
      this.#known.add(decodeURIComponent(value));
    } catch {}
  }
  #text(text) {
    let out = text;
    for (const place of PLACES) {
      out = out.replace(place, (all, before, value) => {
        if (!value) return all;
        this.#learn(value);
        return before + HIDDEN;
      });
    }
    return out;
  }
  #strings(x) {
    if (typeof x === 'string') return this.#text(x);
    if (Array.isArray(x)) return x.map((v) => this.#strings(v));
    if (!plain(x)) return x;
    // { field: 'body password', text: '...' }: the name stands beside the value.
    const beside = [x.field, x.at, x.name].map((n) => n?.text ?? n).some((n) => typeof n === 'string' && KEYED.test(n));
    return Object.fromEntries(Object.entries(x).map(([key, v]) => {
      const holds = KEYED.test(key) || (beside && ['text', 'value', 'values', 'data'].includes(key));
      return [key, holds ? this.#whole(v) : this.#strings(v)];
    }));
  }
  #whole(x) {
    if (typeof x === 'string') {
      this.#learn(x);
      return HIDDEN;
    }
    if (Array.isArray(x)) return x.map((v) => this.#whole(v));
    if (plain(x)) return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'source' ? v : this.#whole(v)]));
    return typeof x === 'number' ? HIDDEN : x;
  }
  #again(x) {
    if (typeof x === 'string') return [...this.#known].reduce((s, value) => s.replaceAll(value, HIDDEN), x);
    if (Array.isArray(x)) return x.map((v) => this.#again(v));
    return plain(x) ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, this.#again(v)])) : x;
  }

  hide(result) {
    const first = this.#strings(result);
    return this.#known.size ? this.#again(first) : first;
  }
}
