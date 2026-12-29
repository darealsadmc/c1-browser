// The instructions of WebAssembly: number, name, what they take from the stack and what they leave there.
//
// Written down from the specification (core 3.0, with threads and relaxed SIMD). `takes` and `gives` have one letter
// for each value: i is i32, l is i64, f is f32, d is f64, v is v128. `with` names what follows the number in the
// bytes.

export const LETTERS = { i: 'i32', l: 'i64', f: 'f32', d: 'f64', v: 'v128' };

const all = new Map(); // number -> { code, name, takes, gives, with }
const byName = new Map();

function add(code, name, signature, more = 'nothing') {
  const [takes, gives] = signature === null ? [null, null] : signature.split(':');
  const op = { code, name, takes, gives, with: more };
  all.set(code, op);
  byName.set(name, op);
}
// Names in a row that share a beginning: "i32.": "clz ctz" from 0x67 on. A dash leaves a number out.
function row(first, prefix, names, signature, more) {
  for (const [n, name] of names.trim().split(/\s+/).entries())
    if (name !== '-') add(first + n, prefix + name, signature, more);
}

// Control, and everything whose signature depends on the module. `null`: see the code that reads it.
for (const [code, name, more] of [
  [0x00, 'unreachable', 'nothing'],
  [0x01, 'nop', 'nothing'],
  [0x02, 'block', 'block'],
  [0x03, 'loop', 'block'],
  [0x04, 'if', 'block'],
  [0x05, 'else', 'nothing'],
  [0x06, 'try', 'block'],
  [0x07, 'catch', 'tag'],
  [0x08, 'throw', 'tag'],
  [0x09, 'rethrow', 'label'],
  [0x0a, 'throw_ref', 'nothing'],
  [0x0b, 'end', 'nothing'],
  [0x0c, 'br', 'label'],
  [0x0d, 'br_if', 'label'],
  [0x0e, 'br_table', 'labels'],
  [0x0f, 'return', 'nothing'],
  [0x10, 'call', 'function'],
  [0x11, 'call_indirect', 'type table'],
  [0x12, 'return_call', 'function'],
  [0x13, 'return_call_indirect', 'type table'],
  [0x14, 'call_ref', 'type'],
  [0x15, 'return_call_ref', 'type'],
  [0x18, 'delegate', 'label'],
  [0x19, 'catch_all', 'nothing'],
  [0x1a, 'drop', 'nothing'],
  [0x1b, 'select', 'nothing'],
  [0x1c, 'select', 'types'],
  [0x1f, 'try_table', 'handlers'],
  [0x20, 'local.get', 'local'],
  [0x21, 'local.set', 'local'],
  [0x22, 'local.tee', 'local'],
  [0x23, 'global.get', 'global'],
  [0x24, 'global.set', 'global'],
  [0x25, 'table.get', 'table'],
  [0x26, 'table.set', 'table'],
  [0x3f, 'memory.size', 'memory'],
  [0x40, 'memory.grow', 'memory'],
  [0xd0, 'ref.null', 'heap'],
  [0xd1, 'ref.is_null', 'nothing'],
  [0xd2, 'ref.func', 'function'],
  [0xd3, 'ref.eq', 'nothing'],
  [0xd4, 'ref.as_non_null', 'nothing'],
  [0xd5, 'br_on_null', 'label'],
  [0xd6, 'br_on_non_null', 'label'],
])
  add(code, name, null, more);

add(0x41, 'i32.const', ':i', 'i32');
add(0x42, 'i64.const', ':l', 'i64');
add(0x43, 'f32.const', ':f', 'f32');
add(0x44, 'f64.const', ':d', 'f64');

row(0x28, '', 'i32.load', 'i:i', 'place');
row(0x29, '', 'i64.load', 'i:l', 'place');
row(0x2a, '', 'f32.load', 'i:f', 'place');
row(0x2b, '', 'f64.load', 'i:d', 'place');
row(0x2c, 'i32.', 'load8_s load8_u load16_s load16_u', 'i:i', 'place');
row(0x30, 'i64.', 'load8_s load8_u load16_s load16_u load32_s load32_u', 'i:l', 'place');
row(0x36, '', 'i32.store', 'ii:', 'place');
row(0x37, '', 'i64.store', 'il:', 'place');
row(0x38, '', 'f32.store', 'if:', 'place');
row(0x39, '', 'f64.store', 'id:', 'place');
row(0x3a, 'i32.', 'store8 store16', 'ii:', 'place');
row(0x3c, 'i64.', 'store8 store16 store32', 'il:', 'place');

const COMPARE = 'eq ne lt_s lt_u gt_s gt_u le_s le_u ge_s ge_u';
const CALCULATE = 'add sub mul div_s div_u rem_s rem_u and or xor shl shr_s shr_u rotl rotr';
row(0x45, 'i32.', 'eqz', 'i:i');
row(0x46, 'i32.', COMPARE, 'ii:i');
row(0x50, 'i64.', 'eqz', 'l:i');
row(0x51, 'i64.', COMPARE, 'll:i');
row(0x5b, 'f32.', 'eq ne lt gt le ge', 'ff:i');
row(0x61, 'f64.', 'eq ne lt gt le ge', 'dd:i');
row(0x67, 'i32.', 'clz ctz popcnt', 'i:i');
row(0x6a, 'i32.', CALCULATE, 'ii:i');
row(0x79, 'i64.', 'clz ctz popcnt', 'l:l');
row(0x7c, 'i64.', CALCULATE, 'll:l');
row(0x8b, 'f32.', 'abs neg ceil floor trunc nearest sqrt', 'f:f');
row(0x92, 'f32.', 'add sub mul div min max copysign', 'ff:f');
row(0x99, 'f64.', 'abs neg ceil floor trunc nearest sqrt', 'd:d');
row(0xa0, 'f64.', 'add sub mul div min max copysign', 'dd:d');

// Conversions say in their names what they take.
const KIND = { i32: 'i', i64: 'l', f32: 'f', f64: 'd' };
function conversions(first, names) {
  for (const [n, name] of names.trim().split(/\s+/).entries()) {
    const [, gives, takes] = /^(\w+)\.[a-z_]+?_([if]\d\d)/.exec(name);
    add(first + n, name, `${KIND[takes]}:${KIND[gives]}`);
  }
}
conversions(
  0xa7,
  `i32.wrap_i64 i32.trunc_f32_s i32.trunc_f32_u i32.trunc_f64_s i32.trunc_f64_u i64.extend_i32_s i64.extend_i32_u
  i64.trunc_f32_s i64.trunc_f32_u i64.trunc_f64_s i64.trunc_f64_u f32.convert_i32_s f32.convert_i32_u f32.convert_i64_s
  f32.convert_i64_u f32.demote_f64 f64.convert_i32_s f64.convert_i32_u f64.convert_i64_s f64.convert_i64_u
  f64.promote_f32 i32.reinterpret_f32 i64.reinterpret_f64 f32.reinterpret_i32 f64.reinterpret_i64`,
);
row(0xc0, 'i32.', 'extend8_s extend16_s', 'i:i');
row(0xc2, 'i64.', 'extend8_s extend16_s extend32_s', 'l:l');

// Prefixes: 0xfb for objects, 0xfc for the later numeric ones and bulk memory, 0xfd for SIMD, 0xfe for threads.
const MORE = 0x1000; // Numbers behind a prefix go up to 0x113, so a prefix is shifted by three digits.
export const PREFIXES = new Set([0xfb, 0xfc, 0xfd, 0xfe]);
export const numberOf = (prefix, n) => prefix * MORE + n;
export const partsOf = (code) => (code < MORE ? [code] : [Math.floor(code / MORE), code % MORE]);

const FB = numberOf(0xfb, 0);
for (const [n, [name, more]] of [
  ['struct.new', 'type'],
  ['struct.new_default', 'type'],
  ['struct.get', 'type field'],
  ['struct.get_s', 'type field'],
  ['struct.get_u', 'type field'],
  ['struct.set', 'type field'],
  ['array.new', 'type'],
  ['array.new_default', 'type'],
  ['array.new_fixed', 'type count'],
  ['array.new_data', 'type data'],
  ['array.new_elem', 'type element'],
  ['array.get', 'type'],
  ['array.get_s', 'type'],
  ['array.get_u', 'type'],
  ['array.set', 'type'],
  ['array.len', 'nothing'],
  ['array.fill', 'type'],
  ['array.copy', 'type type2'],
  ['array.init_data', 'type data'],
  ['array.init_elem', 'type element'],
  ['ref.test', 'heap'],
  ['ref.test null', 'heap'],
  ['ref.cast', 'heap'],
  ['ref.cast null', 'heap'],
  ['br_on_cast', 'cast'],
  ['br_on_cast_fail', 'cast'],
  ['any.convert_extern', 'nothing'],
  ['extern.convert_any', 'nothing'],
  ['ref.i31', 'nothing'],
  ['i31.get_s', 'nothing'],
  ['i31.get_u', 'nothing'],
].entries())
  add(FB + n, name, null, more);

const FC = numberOf(0xfc, 0);
conversions(
  FC,
  `i32.trunc_sat_f32_s i32.trunc_sat_f32_u i32.trunc_sat_f64_s i32.trunc_sat_f64_u i64.trunc_sat_f32_s
  i64.trunc_sat_f32_u i64.trunc_sat_f64_s i64.trunc_sat_f64_u`,
);
add(FC + 8, 'memory.init', 'iii:', 'data memory');
add(FC + 9, 'data.drop', ':', 'data');
add(FC + 10, 'memory.copy', 'iii:', 'memory memory2');
add(FC + 11, 'memory.fill', 'iii:', 'memory');
add(FC + 12, 'table.init', 'iii:', 'element table');
add(FC + 13, 'elem.drop', ':', 'element');
add(FC + 14, 'table.copy', 'iii:', 'table table2');
add(FC + 15, 'table.grow', null, 'table');
add(FC + 16, 'table.size', ':i', 'table');
add(FC + 17, 'table.fill', null, 'table');

const FD = numberOf(0xfd, 0);
row(FD, 'v128.', 'load load8x8_s load8x8_u load16x4_s load16x4_u load32x2_s load32x2_u', 'i:v', 'place');
row(FD + 0x07, 'v128.', 'load8_splat load16_splat load32_splat load64_splat', 'i:v', 'place');
add(FD + 0x0b, 'v128.store', 'iv:', 'place');
add(FD + 0x0c, 'v128.const', ':v', 'v128');
add(FD + 0x0d, 'i8x16.shuffle', 'vv:v', 'lanes');
add(FD + 0x0e, 'i8x16.swizzle', 'vv:v');
const SPLAT = { i8x16: 'i', i16x8: 'i', i32x4: 'i', i64x2: 'l', f32x4: 'f', f64x2: 'd' };
for (const [n, [shape, kind]] of Object.entries(SPLAT).entries()) add(FD + 0x0f + n, `${shape}.splat`, `${kind}:v`);
{
  let code = FD + 0x15;
  for (const [shape, kind] of Object.entries(SPLAT)) {
    for (const end of /^i(8|16)x/.test(shape) ? ['_s', '_u'] : [''])
      add(code++, `${shape}.extract_lane${end}`, `v:${kind}`, 'lane');
    add(code++, `${shape}.replace_lane`, `v${kind}:v`, 'lane');
  }
}
row(FD + 0x23, 'i8x16.', COMPARE, 'vv:v');
row(FD + 0x2d, 'i16x8.', COMPARE, 'vv:v');
row(FD + 0x37, 'i32x4.', COMPARE, 'vv:v');
row(FD + 0x41, 'f32x4.', 'eq ne lt gt le ge', 'vv:v');
row(FD + 0x47, 'f64x2.', 'eq ne lt gt le ge', 'vv:v');
add(FD + 0x4d, 'v128.not', 'v:v');
row(FD + 0x4e, 'v128.', 'and andnot or xor', 'vv:v');
add(FD + 0x52, 'v128.bitselect', 'vvv:v');
add(FD + 0x53, 'v128.any_true', 'v:i');
row(FD + 0x54, 'v128.', 'load8_lane load16_lane load32_lane load64_lane', 'iv:v', 'place lane');
row(FD + 0x58, 'v128.', 'store8_lane store16_lane store32_lane store64_lane', 'iv:', 'place lane');
row(FD + 0x5c, 'v128.', 'load32_zero load64_zero', 'i:v', 'place');
add(FD + 0x5e, 'f32x4.demote_f64x2_zero', 'v:v');
add(FD + 0x5f, 'f64x2.promote_low_f32x4', 'v:v');
// A name that ends with one of these takes one vector and gives an i32, and shifts take their count as an i32.
const vectors = (first, names) => {
  for (const [n, name] of names.trim().split(/\s+/).entries()) {
    if (name === '-') continue;
    const last = name.slice(name.indexOf('.') + 1);
    const one =
      /^(abs|neg|popcnt|ceil|floor|trunc|nearest|sqrt)$|^(extadd|extend|convert|trunc_sat|relaxed_trunc)_/.test(last);
    const signature = /^(all_true|bitmask)$/.test(last) ? 'v:i' : /^sh[lr]/.test(last) ? 'vi:v' : one ? 'v:v' : 'vv:v';
    add(FD + first + n, name, signature);
  }
};
vectors(
  0x60,
  `i8x16.abs i8x16.neg i8x16.popcnt i8x16.all_true i8x16.bitmask i8x16.narrow_i16x8_s i8x16.narrow_i16x8_u f32x4.ceil
  f32x4.floor f32x4.trunc f32x4.nearest i8x16.shl i8x16.shr_s i8x16.shr_u i8x16.add i8x16.add_sat_s i8x16.add_sat_u
  i8x16.sub i8x16.sub_sat_s i8x16.sub_sat_u f64x2.ceil f64x2.floor i8x16.min_s i8x16.min_u i8x16.max_s i8x16.max_u
  f64x2.trunc i8x16.avgr_u i16x8.extadd_pairwise_i8x16_s i16x8.extadd_pairwise_i8x16_u i32x4.extadd_pairwise_i16x8_s
  i32x4.extadd_pairwise_i16x8_u`,
);
vectors(
  0x80,
  `i16x8.abs i16x8.neg i16x8.q15mulr_sat_s i16x8.all_true i16x8.bitmask i16x8.narrow_i32x4_s i16x8.narrow_i32x4_u
  i16x8.extend_low_i8x16_s i16x8.extend_high_i8x16_s i16x8.extend_low_i8x16_u i16x8.extend_high_i8x16_u i16x8.shl
  i16x8.shr_s i16x8.shr_u i16x8.add i16x8.add_sat_s i16x8.add_sat_u i16x8.sub i16x8.sub_sat_s i16x8.sub_sat_u
  f64x2.nearest i16x8.mul i16x8.min_s i16x8.min_u i16x8.max_s i16x8.max_u - i16x8.avgr_u i16x8.extmul_low_i8x16_s
  i16x8.extmul_high_i8x16_s i16x8.extmul_low_i8x16_u i16x8.extmul_high_i8x16_u`,
);
vectors(
  0xa0,
  `i32x4.abs i32x4.neg - i32x4.all_true i32x4.bitmask - - i32x4.extend_low_i16x8_s i32x4.extend_high_i16x8_s
  i32x4.extend_low_i16x8_u i32x4.extend_high_i16x8_u i32x4.shl i32x4.shr_s i32x4.shr_u i32x4.add - - i32x4.sub - - -
  i32x4.mul i32x4.min_s i32x4.min_u i32x4.max_s i32x4.max_u i32x4.dot_i16x8_s - i32x4.extmul_low_i16x8_s
  i32x4.extmul_high_i16x8_s i32x4.extmul_low_i16x8_u i32x4.extmul_high_i16x8_u`,
);
vectors(
  0xc0,
  `i64x2.abs i64x2.neg - i64x2.all_true i64x2.bitmask - - i64x2.extend_low_i32x4_s i64x2.extend_high_i32x4_s
  i64x2.extend_low_i32x4_u i64x2.extend_high_i32x4_u i64x2.shl i64x2.shr_s i64x2.shr_u i64x2.add - - i64x2.sub - - -
  i64x2.mul i64x2.eq i64x2.ne i64x2.lt_s i64x2.gt_s i64x2.le_s i64x2.ge_s i64x2.extmul_low_i32x4_s
  i64x2.extmul_high_i32x4_s i64x2.extmul_low_i32x4_u i64x2.extmul_high_i32x4_u`,
);
vectors(
  0xe0,
  `f32x4.abs f32x4.neg - f32x4.sqrt f32x4.add f32x4.sub f32x4.mul f32x4.div f32x4.min f32x4.max f32x4.pmin f32x4.pmax
  f64x2.abs f64x2.neg - f64x2.sqrt f64x2.add f64x2.sub f64x2.mul f64x2.div f64x2.min f64x2.max f64x2.pmin f64x2.pmax
  i32x4.trunc_sat_f32x4_s i32x4.trunc_sat_f32x4_u f32x4.convert_i32x4_s f32x4.convert_i32x4_u
  i32x4.trunc_sat_f64x2_s_zero i32x4.trunc_sat_f64x2_u_zero f64x2.convert_low_i32x4_s f64x2.convert_low_i32x4_u`,
);
vectors(
  0x100,
  `i8x16.relaxed_swizzle i32x4.relaxed_trunc_f32x4_s i32x4.relaxed_trunc_f32x4_u i32x4.relaxed_trunc_f64x2_s_zero
  i32x4.relaxed_trunc_f64x2_u_zero - - - - - - - - f32x4.relaxed_min f32x4.relaxed_max f64x2.relaxed_min
  f64x2.relaxed_max i16x8.relaxed_q15mulr_s i16x8.relaxed_dot_i8x16_i7x16_s`,
);
row(FD + 0x105, '', 'f32x4.relaxed_madd f32x4.relaxed_nmadd f64x2.relaxed_madd f64x2.relaxed_nmadd', 'vvv:v');
for (const [n, shape] of ['i8x16', 'i16x8', 'i32x4', 'i64x2'].entries())
  add(FD + 0x109 + n, `${shape}.relaxed_laneselect`, 'vvv:v');
add(FD + 0x113, 'i32x4.relaxed_dot_i8x16_i7x16_add_s', 'vvv:v');

const FE = numberOf(0xfe, 0);
add(FE, 'memory.atomic.notify', 'ii:i', 'place');
add(FE + 1, 'memory.atomic.wait32', 'iil:i', 'place');
add(FE + 2, 'memory.atomic.wait64', 'ill:i', 'place');
add(FE + 3, 'atomic.fence', ':', 'zero');
const WIDTHS = [
  ['i32', ''],
  ['i64', ''],
  ['i32', '8'],
  ['i32', '16'],
  ['i64', '8'],
  ['i64', '16'],
  ['i64', '32'],
];
for (const [n, [type, width]] of WIDTHS.entries()) {
  const kind = KIND[type];
  const end = width && '_u';
  add(FE + 0x10 + n, `${type}.atomic.load${width}${end}`, `i:${kind}`, 'place');
  add(FE + 0x17 + n, `${type}.atomic.store${width}`, `i${kind}:`, 'place');
  for (const [m, does] of ['add', 'sub', 'and', 'or', 'xor', 'xchg', 'cmpxchg'].entries()) {
    const takes = does === 'cmpxchg' ? `i${kind}${kind}` : `i${kind}`;
    add(FE + 0x1e + 7 * m + n, `${type}.atomic.rmw${width}.${does}${end}`, `${takes}:${kind}`, 'place');
  }
}

export const opOf = (code) => all.get(code);
export const opNamed = (name) => byName.get(name);
export const allOps = () => [...all.values()];

// How many bytes an instruction reads or writes in memory.
export function widthOf(name) {
  const [type, rest = ''] = name.split(/\.(.*)/s);
  if (type === 'memory') return { 'atomic.notify': 4, 'atomic.wait32': 4, 'atomic.wait64': 8 }[rest] ?? 0;
  if (type === 'v128') {
    const [, bits, lanes] = /(\d+)(?:x(\d+))?/.exec(rest) ?? [];
    return bits ? (Number(bits) * Number(lanes ?? 1)) / 8 : 16;
  }
  return Number(/(?:load|store|rmw)(\d+)/.exec(rest)?.[1] ?? type.slice(1)) / 8;
}
