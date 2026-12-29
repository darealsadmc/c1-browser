
(function() {
var __krak_throw = function(e) { throw e; };
if (typeof globalThis !== 'undefined') globalThis.__krak_throw = __krak_throw;
else if (typeof window !== 'undefined') window.__krak_throw = __krak_throw;
else if (typeof global !== 'undefined') global.__krak_throw = __krak_throw;

var _err = [];
_err.push([0x4d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x20, 0x45, 0x78, 0x68, 0x61, 0x75, 0x73, 0x74, 0x65, 0x64, 0x20, 0x79, 0x67, 0x70, 0x33]);
_err.push([0x53, 0x74, 0x61, 0x63, 0x6b, 0x20, 0x42, 0x6f, 0x75, 0x6e, 0x64, 0x73, 0x20, 0x45, 0x78, 0x63, 0x65, 0x65, 0x64, 0x65, 0x64, 0x20, 0x63, 0x34, 0x34, 0x71]);
_err.push([0x49, 0x6c, 0x6c, 0x65, 0x67, 0x61, 0x6c, 0x20, 0x49, 0x6e, 0x73, 0x74, 0x72, 0x75, 0x63, 0x74, 0x69, 0x6f, 0x6e, 0x20, 0x77, 0x73, 0x30, 0x65]);
_err.push([0x41, 0x63, 0x63, 0x65, 0x73, 0x73, 0x20, 0x56, 0x69, 0x6f, 0x6c, 0x61, 0x74, 0x69, 0x6f, 0x6e, 0x20, 0x75, 0x6c, 0x70, 0x76]);

function _s(b) { var r = ''; for (var i = 0; i < b.length; i++) r += String.fromCharCode(b[i]); return r; }

function crash(ctx) {
    if (ctx) {
        ctx._9d6de2 = null;
        if (ctx._67cfba) ctx._67cfba.fill(0);
        if (ctx._c8d745) ctx._c8d745.length = 0;
        if (ctx._917492) ctx._917492.fill(0);
    }
    throw new Error(_s(_err[(Math.random() * _err.length) | 0]));
}

function check(addr, max) {
    return addr >= 0 && addr < max;
}

var _h1 = 0, _h2 = 0;

function _hash(m) {
    if (!m) return 0;
    var c = 0;
    for (var i = 0; i < m.length; i++) c = ((c << 5) - c + m[i]) | 0;
    return c;
}

function _fnh(fn) {
    var s = fn.toString(), h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

function _ss(m, arr) {
    _h1 = _hash(m);
}

function _ver(ctx, arr) {
    if (_hash(ctx._9d6de2) !== _h1) crash(ctx);
}

var ctx = {
    _917492: new Array(65536).fill(0),
    _c8d745: [],
    _9d6de2: null,
    _67cfba: new Array(256).fill(0),
    _646389: (typeof window !== 'undefined') ? window : global,
    _b72794: (-1070 + 1249),
    _df38d2: [],
    _c260fb: 0
};

var LCG_MUL = (144903321 - 23190);
var MAX_FRAMES = (-456205 + 469197);
var LCG_INC = (3445033068 - 295655);
var MAX_STACK = (20872 + 102541);

function readByte() {
    if (ctx._9d6de2.length <= ctx._c260fb) crash(ctx);
    var raw = ctx._9d6de2[ctx._c260fb++];
    var dec = (~(~raw ^ ctx._b72794)) & 0xFF;
    ctx._b72794 = (ctx._b72794 * LCG_MUL + LCG_INC) & 0xFF;
    return dec;
}

function readInt32() {
    var m = ctx._9d6de2, p = ctx._c260fb, k = ctx._b72794;
    if (p + 4 > m.length) crash(ctx);
    var b1 = (~(~k ^ m[p])) & 0xFF; k = (k * LCG_MUL + LCG_INC) & 0xFF;
    var b2 = (m[p + 1] ^ k) & 0xFF; k = (k * LCG_MUL + LCG_INC) & 0xFF;
    var b3 = (m[p + 2] ^ k) & 0xFF; k = (k * LCG_MUL + LCG_INC) & 0xFF;
    var b4 = (m[p + 3] ^ k) & 0xFF; k = (k * LCG_MUL + LCG_INC) & 0xFF;
    ctx._c260fb = p + 4;
    ctx._b72794 = k;
    return (b1 | (b2 << 8) | (b3 << 16) | (b4 << 24));
}

function readStr() {
    var len = readInt32();
    var c = [];
    for (var i = 0; i < len; i++) c.push(String.fromCharCode(readByte()));
    return c.join('');
}

var ops = new Array(256);
for (var i = 0; i < 256; i++) {
    ops[i] = function () { crash(ctx); };
}
var _browser = typeof window !== 'undefined' || typeof process !== 'undefined';

function _init(b64) {
    var raw = atob(b64);
    ctx._9d6de2 = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) ctx._9d6de2[i] = raw.charCodeAt(i);
    ctx._c260fb = 0;
    ctx._b72794 = (-1070 + 1249);
    ctx._67cfba.fill(0);
    ctx._917492.fill(0);
    ctx._c8d745 = [];
    ctx._df38d2 = [];
    _ss(ctx._9d6de2, ops);
}

function _chunk(ms, max) {
    var start = Date.now();
    var c = 0;
    var l = ctx._9d6de2.length;
    while (ctx._c260fb < l) {
        var op = readByte();
        var h = ops[op];
        if (!h) crash(ctx);
        h();
        if (++c >= max) {
            c = 0;
            if (Date.now() - start > ms) return 0;
        }
    }
    return 1;
}

function runVM(b64) {
    _init(b64);
    if (_browser) {
        var TIME = 15;
        var MAX = 2000;
        var _n = 0;
        function step() {
            try {
                if (_chunk(TIME, MAX)) {
                    _ver(ctx, ops);
                    return;
                }
                if (++_n % 10 === 0) _ver(ctx, ops);
                setTimeout(step, 0);
            } catch (e) {
                if (typeof window !== 'undefined' && window.__krak_throw) window.__krak_throw(e);
                else throw e;
            }
        }
        step();
    } else {
        throw new Error('KrakVM only supports browser execution.');
    }
}


ops[192] = function getProp() {
    var p = readByte();
    var o = readByte();
    var d = readByte();
    var obj = ctx._67cfba[o];
    var key = ctx._67cfba[p];
    ctx._67cfba[d] = (obj == null) ? undefined : obj[key];
}

ops[227] = function callRegInternal() {
    var f = readByte();
    var n = readByte();
    var fn = ctx._67cfba[f];
    var args = new Array(n);
    for (var i = n - 1; i >= 0; i--) args[i] = ctx._c8d745.pop();

    var addr = (fn >> 8) & 0xFFFFFF;
    var key = fn & 0xFF;
    for (var i = 0; i < args.length; i++) ctx._c8d745.push(args[i]);
    ctx._c8d745.push(undefined);
    if (ctx._df38d2.length >= MAX_FRAMES) crash(ctx);
    ctx._df38d2.push(ctx._c260fb, ctx._b72794);
    ctx._c260fb = addr;
    ctx._b72794 = key;
}

ops[111] = function movr() {
    var s = readByte();
    ctx._67cfba[readByte()] = ctx._67cfba[s];
}

ops[81] = function _eval() {
    var s = readStr();
    eval(s);
}

ops[204] = function calle() {
    var c = readByte();
    var o = readByte();
    var fn = ctx._67cfba[o];
    var args = new Array(c);
    for (var i = c - 1; i >= 0; i--) args[i] = ctx._c8d745.pop();
    ctx._67cfba[0] = fn.apply(null, args);
}

ops[225] = function jz() {
    var k = readByte();
    var r = readByte();
    var t = readInt32();
    if (t < 0 || t >= ctx._9d6de2.length) crash(ctx);
    if (!ctx._67cfba[r]) {
        ctx._c260fb = t;
        ctx._b72794 = k;
    }
}

ops[223] = function dec() {
    ctx._67cfba[readByte()]--;
}

ops[41] = function sub() {
    var s = readByte();
    var d = readByte();
    ctx._67cfba[d] = ctx._67cfba[d] - ctx._67cfba[s];
}

ops[240] = function callRegExternal() {
    var d = readByte();
    var n = readByte();
    var f = readByte();
    var fn = ctx._67cfba[f];
    var args = new Array(n);
    for (var i = n - 1; i >= 0; i--) args[i] = ctx._c8d745.pop();
    ctx._67cfba[d] = fn.apply(undefined, args);
}

ops[14] = function setProp() {
    var o = readByte();
    var p = readByte();
    var v = readByte();
    var obj = ctx._67cfba[o];
    if (obj != null) obj[ctx._67cfba[p]] = ctx._67cfba[v];
}

ops[76] = function not() {
    var r = readByte();
    ctx._67cfba[r] = ~ctx._67cfba[r];
}

ops[40] = function cmp() {
    var b = readByte();
    var a = readByte();
    var v1 = ctx._67cfba[a];
    var v2 = ctx._67cfba[b];
    if (v1 === v2) ctx._67cfba[255] = 0;
    else if (v1 < v2) ctx._67cfba[255] = -1;
    else ctx._67cfba[255] = 1;
}

ops[86] = function jgt() {
    var k = readByte();
    var t = readInt32();
    if (t < 0 || t >= ctx._9d6de2.length) crash(ctx);
    if (ctx._67cfba[255] > 0) {
        ctx._c260fb = t;
        ctx._b72794 = k;
    }
}

ops[84] = function toBool() {
    var d = readByte();
    var v = readByte();
    ctx._67cfba[d] = v !== 0;
}

ops[208] = function str() {
    ctx._67cfba[readByte()] = readStr();
}

ops[110] = function pop() {
    var v = ctx._c8d745.pop();
    ctx._67cfba[readByte()] = (v !== undefined) ? v : 0;
}

ops[123] = function callMethod() {
    var c = readByte();
    var m = readByte();
    var d = readByte();
    var o = readByte();
    var obj = ctx._67cfba[o];
    var name = ctx._67cfba[m];
    var args = new Array(c);
    for (var i = c - 1; i >= 0; i--) args[i] = ctx._c8d745.pop();
    ctx._67cfba[d] = obj[name].apply(obj, args);
}

ops[73] = function load() {
    var d = readByte();
    var a = readByte();
    if (!check(ctx._67cfba[a], 65536)) crash(ctx);
    ctx._67cfba[d] = ctx._917492[ctx._67cfba[a] & 0xFFFF];
}

ops[50] = function jmp() {
    var t = readInt32();
    var k = readByte();
    if (t < 0 || t >= ctx._9d6de2.length) crash(ctx);
    ctx._b72794 = k;
    ctx._c260fb = t;
}

ops[165] = function callAddr() {
    var k = readByte();
    var t = readInt32();
    if (ctx._df38d2.length >= MAX_FRAMES) crash(ctx);
    if (t < 0 || t >= ctx._9d6de2.length) crash(ctx);
    ctx._df38d2.push(ctx._c260fb, ctx._b72794);
    ctx._c260fb = t;
    ctx._b72794 = k;
}

ops[133] = function jlt() {
    var t = readInt32();
    var k = readByte();
    if (t < 0 || t >= ctx._9d6de2.length) crash(ctx);
    if (ctx._67cfba[255] < 0) {
        ctx._c260fb = t;
        ctx._b72794 = k;
    }
}

ops[218] = function calli() {
    var c = readByte();
    var o = readByte();
    var fn = ctx._67cfba[o];
    var args = new Array(c);
    for (var i = c - 1; i >= 0; i--) args[i] = ctx._c8d745.pop();

    var addr = (fn >> 8) & 0xFFFFFF;
    var key = fn & 0xFF;
    for (var i = 0; i < args.length; i++) ctx._c8d745.push(args[i]);
    ctx._c8d745.push(null);
    if (ctx._df38d2.length >= MAX_FRAMES) crash(ctx);
    ctx._df38d2.push(ctx._c260fb, ctx._b72794);
    ctx._c260fb = addr;
    ctx._b72794 = key;
}

ops[83] = function newFunc() {
    var k = readByte();
    var n = readByte();
    var a = readInt32();
    var d = readByte();
    ctx._67cfba[d] = ((a & 0xFFFFFF) << 8) | (k & 0xFF);
}

ops[17] = function add() {
    var d = readByte();
    ctx._67cfba[d] = ctx._67cfba[d] + ctx._67cfba[readByte()];
}

ops[254] = function shiftRightArith() {
    var s = readByte();
    var d = readByte();
    ctx._67cfba[d] = ctx._67cfba[d] >> ctx._67cfba[s];
}

ops[243] = function getGlobal() {
    var d = readByte();
    var n = readByte();
    ctx._67cfba[d] = ctx._646389[ctx._67cfba[n]];
}



var bytecode = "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";

runVM(bytecode);
})();
