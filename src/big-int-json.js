// Formulas are compared as JSON, and JSON.stringify() throws an error for a BigInt. With this it writes one as
// {"bigint":"3"}, which is not the number 3.
Object.defineProperty(BigInt.prototype, 'toJSON', {
  value() {
    return { bigint: String(this) };
  },
  configurable: true,
  writable: true,
});

const toBigInt = (key, v) => (typeof v?.bigint === 'string' ? BigInt(v.bigint) : v);
/** What was written that way. */
export const fromJson = (text) => JSON.parse(text, text.includes('{"bigint":') ? toBigInt : undefined);
