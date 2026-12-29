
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
