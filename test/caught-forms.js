// Instructions in which something fails for one input and not for another, and the handler catches it.
// The instruction runs for y = 6 and for y = 11: one of them throws and the other does not.
export const caught = (does, after = 'e.name + y') => `try { r[t] = ${does}; } catch (e) { r[t] = ${after}; }`;
export const FORMS = {
  'a field of nothing': `const o = [x, null][y & 1]; ${caught('o[0]')}`,
  'a field of nothing, and its message': `const o = [x, undefined][y & 1]; ${caught('o[0]', 'e.message')}`,
  'a call of what is no function': `const f = [Math.sqrt, 5][y & 1]; ${caught('f(y)')}`,
  'a call of a field that is not there': `const o = [x, y][y & 1]; ${caught('o.join()')}`,
  'a constructor that is none': `const F = [Set, 5][y & 1]; ${caught('new F([y]).size')}`,
  'a length that no list has': caught('new Array(y - 8).length'),
  'a text that is no JSON': `const o = ['[1, 2]', '[1,']; ${caught('JSON.parse(o[y & 1])[1]')}`,
  'in, for what is no object': `const o = [x, y][y & 1]; ${caught('0 in o')}`,
  'instanceof, for what is no function': `const F = [Array, y][y & 1]; ${caught('x instanceof F')}`,
  'in a function of the interpreter': `const at = (o) => o[0], o = [x, null][y & 1]; ${caught('at(o)')}`,
  'behind something that was written': `const o = [x, null][y & 1]; x.push(y); ${caught('o.length')} r[t] += x.join();`,
  'behind a call': `const o = [x, null][y & 1]; const n = x.push(7); ${caught('o[0] + n', 'e.name + n')}`,
  'the first of two': `const o = [null, x][y & 1]; ${caught('o[0] + JSON.parse(y)')}`,
  'the second of two': `const o = [x, null][y & 1]; ${caught('JSON.parse(y) + o[0]')}`,
  'with something that is done in any case': `const o = [x, null][y & 1]; let n = 0; try { n = o[0]; } catch { n = -1; } finally { n += y; } r[t] = n;`,
  'whether there was one': `const o = [x, null][y & 1]; let is = false; try { o[0]; } catch (e) { is = e instanceof TypeError; } r[t] = is;`,
  'nothing that is taken apart': `const o = [x, null][y & 1]; try { const [a] = o; r[t] = a; } catch (e) { r[t] = e.name; }`,
  'nothing that is spread': `const o = [x, null][y & 1]; ${caught('[...o, y].join()')}`,
  'thrown on, and caught further out': `const o = [x, null][y & 1]; try { try { r[t] = o[0]; } catch (e) { x.push(9); throw e; } } catch (f) { r[t] = f.name + x.length; }`,
  'kept in a list': `const o = [x, null][y & 1]; try { x.push(o[0]); } catch (e) { x.push(e); } r[t] = String(x.at(-1)?.message ?? x.at(-1));`,
  'in a loop': `let n = 0; for (const v of [x, null, y]) { try { n += v.length > 2 ? 10 : 1; } catch { n += 100; } } r[t] = n;`,
};
