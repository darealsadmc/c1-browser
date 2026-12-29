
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
