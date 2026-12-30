// Errors, getters, generators, callbacks, long texts and jumps in all directions.
export const MIXED = `
  let out = 0;
  const box = { get now() { return ++out; }, set now(v) { out = v; }, valueOf() { return 7; } };
  function* count(n) { let sum = 0; for (let i = 0; i < n; i++) sum += yield i * 2; return sum; }
  function risky(n) {
    try { if (n % 3 === 0) throw new Error('x' + n); return null.x; }
    catch (e) { return e.message.length; }
    finally { out++; }
  }
  for (let i = 0; i < 30; i++) {
    out += risky(i) + box.now + box * 2;
    box.now = out % 1000;
    const g = count(3);
    let r = g.next();
    while (!r.done) r = g.next(r.value + 1);
    out += r.value;
    [3, 1, 2].sort((a, b) => a - b).forEach((n) => { out ^= n << (i & 7); });
    for (const key in { a: 1, b: 2 }) out += key.charCodeAt(0);
    const { a = 5, ...rest } = { b: i, c: -i };
    out += a + rest.b;
    out += 'x'.repeat(1500 + (i % 2)).length + JSON.stringify({ toJSON() { return i; } }).length;
    out = (out * 1.5) | 0;
    out += -0 === 0 ? 1 : 2;
    out += NaN ? 1 : 0;
    switch (i % 5) { case 0: out++; break; case 1: out--; case 2: out ^= 1; break; default: out += typeof out === 'number'; }
  }
  out`;
