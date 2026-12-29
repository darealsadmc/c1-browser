function decodeBytecode(s) {
  if (!true) return s;
  var b = base64ToBytes(s);
  // Each slot is a u32 stored as 4 little-endian bytes.
  var r = new Uint32Array(b.length / 4);
  for (var i = 0; i < r.length; i++) r[i] = (b[i * 4] | b[i * 4 + 1] << 8 | b[i * 4 + 2] << 16 | b[i * 4 + 3] << 24) >>> 0;
  return r;
}

// Closure map
// Maps shell functions -> inner Closure so the VM can fast-path instead of going through a sub-VM on internal calls.
// A WeakMap is used over a Symbol to prevent leaking information to debuggers
var CONSTANTS = [/* 0 */"lRopj1g7YId/DUr9D2U=", /* 1 */-1026907674, /* 2 */1560886103, /* 3 */1860918670, /* 4 */1970523740, /* 5 */267683791, /* 6 */1426063117, /* 7 */-1941002927, /* 8 */"hHQp36ZLEreq3Ott", /* 9 */-626287488, /* 10 */-1848815940, /* 11 */27525344, /* 12 */"Oe6EekaWVA5Sgg==", /* 13 */1959301759, /* 14 */377729905, /* 15 */"ctyFRGn0RlzlJBak", /* 16 */544774722, /* 17 */-744211638, /* 18 */"LceYQwT/xFI5pQ==", /* 19 */undefined, /* 20 */"YD4OSnfGc3p+0g==", /* 21 */-250249495, /* 22 */-1419944868, /* 23 */1564560742, /* 24 */-1897002365, /* 25 */1964705416, /* 26 */-257912521, /* 27 */"G0u5xDldrs0=", /* 28 */-34974502, /* 29 */"NdGqWTfhkWg=", /* 30 */-1901001433, /* 31 */1300311856, /* 32 */-1603505098, /* 33 */-737341824, /* 34 */222617613, /* 35 */-265406593, /* 36 */1634870272, /* 37 */"c75aUjvW", /* 38 */1027822309, /* 39 */1276341359, /* 40 */"g8d2TEj8eGR7pAw8", /* 41 */-2074635239, /* 42 */"2M//wuRG2tHOeQ==", /* 43 */-390551199, /* 44 */"WT9F01tnav1sbViV", /* 45 */320523973];
function base64ToBytes(s) {
  return typeof Buffer !== "undefined" ? Buffer.from(s, "base64") : Uint8Array.from(atob(s), function (c) {
    return c.charCodeAt(0);
  });
}
// VM
// There is no Frame object and no frame stack. A frame is a block of slots in
// the flat array `_regs`: HEADER_SIZE header slots (see utils/frame-layout.ts) followed
// by the frame's registers. `_f` — the only piece of live execution state the VM
// object exposes — is the current frame's base offset, and each frame's CALLER
// slot points at the one that called it, so the call stack is an implicit linked
// list with nothing to enumerate.
function VM(fake_16, fake_17, globals, constants, bytecode) {
  this.A = bytecode;
  this.N = fake_16 && fake_17;
  this.p = constants;
  this.n = globals;
  // Open upvalues, keyed by absolute slot; created on the first capture so a
  // closure-free program never allocates it. See captureUpvalue().
  this.C = null;

  // Flat slot array (Lua-style register file, with the frame headers folded in).
  // _regsTop is the next free slot (= base of the hypothetical next frame).
  // On CALL:   newBase = _regsTop; _regsTop += HEADER_SIZE + fn.regCount
  // On RETURN: _regsTop = <returning frame's base>   (pop the whole block)
  // Slot 0 is never part of a frame: it holds the value run() hands back, and
  // doubles as the "no frame" sentinel for _f / CALLER.
  this.k = [];
  this.w = 2;
  this.ac = 0;
}

// Consume the next slot from the flat bytecode stream and advance the PC.
// Called by opcode handlers to read each of their operands in order.
// The PC is a header slot, so no object anywhere holds a property containing it.
// Closure & Frame
function Closure(fn, fake_14, fake_15, fake_12, fake_13) {
  this.o = fn;
  this.r = fake_15;
  this.j = fake_12 && fake_13;
  this.i = [];
  this.g = fake_14;
  this.prototype = {}; // <- default prototype object for `new`
}
var CLOSURE_MAP = new WeakMap();

// Upvalue (Lua style)
// While the outer frame is alive: reads/writes go to vm._regs[_absSlot].
// After the outer frame returns (closed): reads/writes hit this._value.
// (_absSlot is an absolute index into the flat slot array, so it stays valid
// no matter where the owning frame's block sits.)
function Upvalue(absSlot, fake_1, fake_3, regs, fake_2) {
  this.ad = fake_3;
  this.c = fake_2;
  this.k = regs; // shared reference to VM._regs flat array
  this.Q = absSlot; // absolute index; stable as long as frame is alive
  this.Z = false;
  this.X = undefined;
  this.f = fake_1;
}
// Reads and decodes a constant from the pool.
// idx: pool index (first operand of the constant pair emitted by resolveConstants).
// key: conceal key (second operand). 0 means no concealment.
//
// For integers:  stored value is (original ^ key) with the full u32 key; XOR
//                again to recover (JS `^` is int32, so this is symmetric).
// For strings:   stored value is a base64 string containing u16 LE byte pairs.
//                Mirrors decodeBytecode: base64 → bytes → u16 LE → XOR with a
//                position-based Weyl keystream seeded by the full u32 key.
// idxIn, keyIn are passed in from specializedOpcodes when the operands are determined at compile time.
VM.prototype.x = function (keyIn, fake_26, fake_27, idxIn, fake_28, fake_25) {
  var idx = idxIn ?? this.t(19, undefined, [], null);
  var key = keyIn ?? this.t(undefined, "y", 98, "z");
  var v = this.p[idx];
  if (!key) return v;
  if (typeof v === "number") return v ^ key;
  this.b = [fake_28, fake_25];
  if (typeof v !== "string") return v;

  // String: base64-decode to u16 LE byte pairs, then XOR each code with a
  // 16-bit keystream word derived from the full 32-bit key + position.
  var b = base64ToBytes(v);
  var out = "";
  var k = key;
  for (var i = 0; i < b.length / 2; i++) {
    k = k + 0x9e3779b9 | 0; // 32-bit Weyl step (position-based)
    var ks = (k ^ k >>> 13) & 0xffff; // 16-bit keystream word
    var code = b[i * 2] | b[i * 2 + 1] << 8; // u16 LE
    out += String.fromCharCode(code ^ ks);
  }
  this.H = fake_26;
  return out;
  this.s = fake_27;
};
VM.prototype.R = function (fake_29, fp) {
  // Called on RETURN — close every upvalue captured from this frame's register
  // window [REG_BASE, end of the frame block) and free its table entry, so a
  // later frame reusing those slots starts with no captures.
  var uvs = this.C;
  if (!uvs) return; // nothing in this program ever captured a local
  var regs = this.k;
  this.J = fake_29;
  var hi = fp + regs[fp + 14];
  for (var i = regs[fp + 0]; i < hi; i++) {
    var uv = uvs[i];
    if (uv) {
      uv.u(undefined, null, "k", {});
      uvs[i] = undefined;
    }
  }
};

// Executes `closure` to completion and returns its return value.
// The root frame's CALLER slot is 0 (the sentinel), so its RETURN parks the
// value in slot 0 and clears _f, which stops the loop below.
Upvalue.prototype.u = function (fake_11, fake_9, fake_8, fake_10) {
  this.X = this.k[this.Q];
  this.a = fake_11;
  this.Z = true;
  this.aa = fake_10;
  this.h = fake_8 || fake_9;
};
VM.prototype.D = function (slot, fake_24, fake_23, fp) {
  this.d = fake_23 && fake_24;
  // Dedup by absolute slot — two closures capturing the same local share one
  // Upvalue. _openUpvalues is keyed BY absolute slot rather than being a list of
  // live captures, so this is a direct lookup instead of a scan, and closing a
  // frame's captures costs a walk of that frame's own window (below) instead of
  // a filter over every capture in the program. Entries are removed on close, so
  // anything found here is open by construction.
  var absSlot = this.k[fp + 0] + slot;
  var uvs = this.C || (this.C = []);
  return uvs[absSlot] || (uvs[absSlot] = new Upvalue(absSlot, "q", null, this.k, 84));
};
VM.prototype.t = function (fake_21, fake_18, fake_19, fake_20) {
  this.P = fake_18;
  return this.A[this.k[this.ac + 4]++];
  this.W = fake_19 && fake_20;
  this.ag = fake_21;
};

// Push a new frame block on top of the slot array and make it current.
// retDst encodes the caller's destination register as (reg << 1), with bit 0 set
// for a constructor call (`new`) — RETURN uses it to decide whether to hand back
// the THIS slot instead of the returned value.
// args === null skips parameter setup (used for the root frame).
Upvalue.prototype.M = function (fake_4) {
  return this.Z ? this.X : this.k[this.Q];
  this.O = fake_4;
};
Upvalue.prototype.l = function (fake_5, fake_6, v, fake_7) {
  this.V = [fake_6, fake_7];
  this.F = fake_5;
  if (this.Z) this.X = v;else this.k[this.Q] = v;
};
VM.prototype.T = function (fake_22, closure, retDst, args, thisVal) {
  var fn = closure.o;
  var regs = this.k;
  var fp = this.w;
  var size = 15 + fn.ah;
  this.e = fake_22;
  var end = fp + size;
  while (regs.length < end) regs.push(undefined);
  for (var i = fp; i < end; i++) regs[i] = undefined;
  var base = fp + 15;
  regs[fp + 4] = fn.q;
  regs[fp + 7] = this.ac;
  regs[fp + 5] = retDst;
  regs[fp + 6] = thisVal;
  regs[fp + 8] = closure;
  regs[fp + 14] = size;
  regs[fp + 0] = base;

  // Seeds for the decoy header slots this build happens to have (see utils/frame-layout.ts)
  /* @NOISE */
  if (typeof void 0 === "number") regs[fp + void 0] = end;
  if (typeof 3 === "number") regs[fp + 3] = fn.S;
  if (typeof 11 === "number") regs[fp + 11] = args;
  if (typeof 10 === "number") regs[fp + 10] = fn.q;
  if (typeof void 0 === "number") regs[fp + void 0] = 0;
  this.w = end;
  if (args) {
    if (fn.U) {
      var restSlot = fn.S - 1;
      for (var p = 0; p < restSlot; p++) regs[base + p] = p < args.length ? args[p] : undefined;
      regs[base + restSlot] = args.slice(restSlot);
    } else {
      for (var a = 0; a < args.length && a < fn.ah; a++) regs[base + a] = args[a];
    }
    if (fn.S < fn.ah) regs[base + fn.S] = args;
  }
  this.ac = fp;
};
VM.prototype.B = function (closure, args, fake_30, fake_32, fake_33, fake_31, thisVal) {
  this.L = fake_33;
  var now = () => {
    return performance.now();
  };
  var lastTime = now();
  this.G = fake_31 && fake_30;
  this.T(null, closure, 0, args, thisVal);
  while (true) {
    var fp = this.ac;
    var regs = this.k;
    var bc = this.A;
    var pc = regs[fp + 4];
    if (pc >= bc.length) break;
    regs[fp + 4] = pc + 1;
    var op = this.A[pc];
    // var opcode = this.bytecode[pc];
    // console.log(`[run] pc=${pc}, opcode=${opcode}, name=${Object.keys(OP).find((key) => OP[key] === opcode)}`);

    // Churn the decoy header slots so the real PC isn't the only slot moving
    /* @NOISE */
    if (typeof 10 === "number") regs[fp + 10] = (regs[fp + 10] + 1) % bc.length;
    if (typeof void 0 === "number") regs[fp + void 0]++;
    if (typeof void 0 === "number") regs[fp + void 0] = op;
    if (typeof 1 === "number") regs[fp + 1] = regs[fp + 1] ^ pc | 0;

    // Debugging protection: Detects debugger by checking for >1s pauses which can only happen from debugger; or extremely slow sync tasks
    if (false) {
      var currentTime = now();
      var isTamper = currentTime - lastTime > false;
      lastTime = currentTime;
      if (isTamper) {
        // Poison the bytecode
        for (var i = 0; i < this.A.length; i++) this.A[i] = 0;
        // Break the current state
        for (var i2 = fp; i2 < this.w; i2++) this.k[i2] = undefined;
        op = 27079;
        regs[fp + 4] = this.A.length; // jump past end to halt
      }
    }
    try {
      var base = regs[fp + 0];

      /* @SWITCH */
      this[op]();
    } catch (err) {
      // Exception handler unwinding
      // Walk the CALLER chain from the current frame until we find one holding an open exception handler (TRY_SETUP without a matching TRY_END).
      // For every frame we abandon along the way, close its captured upvalues and release its block.
      var handledFrame = 0;
      var searchFrame = this.ac;
      while (searchFrame) {
        var handlers = regs[searchFrame + 13];
        if (handlers && handlers.length > 0) {
          handledFrame = searchFrame;
          break;
        }
        // No handler in this frame — abandon it and walk up.
        this.R(null, searchFrame);
        this.w = searchFrame;
        searchFrame = regs[searchFrame + 7];
        this.ac = searchFrame;
      }
      if (!handledFrame) throw err; // if there's no handler, propagate back to host

      var h = regs[handledFrame + 13].pop();
      var hBase = regs[handledFrame + 0];
      if (h.y !== undefined) {
        // catch region — deliver the exception to the catch binding and run it.
        regs[hBase + h.y] = err;
        regs[handledFrame + 4] = h.Y;
      } else {
        // finally region: run the finalizer with the exception pending, then
        // resume at its throw pad (which re-raises and continues unwinding).
        regs[hBase + h.E] = h.z;
        regs[hBase + h.af] = err;
        regs[handledFrame + 4] = h.ae;
      }
      // Walking the chain already released every frame pushed inside the
      // protected region; the handling frame is now the top of the stack again.
      this.w = handledFrame + regs[handledFrame + 14];
      this.ac = handledFrame;
    }

    // RETURN of the root frame cleared _f — stop the loop and hand the value
    // back to run()'s caller (host code, or the sub-VM shell) from slot 0.
    if (!this.ac) return this.k[0];
  }
  this.v = fake_32;
};

/* @BOOT */ // <- This comment can't be removed!
var VMPrototype = VM.prototype;
VMPrototype[35012] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ALIAS_LOAD_CONST_2_0_1 (order: [2,0,1])
  let _unsortedOperands = [this.t({}, {}, "q", "z"), this.t("z", [], {}, "z"), this.t(5, "z", "y", undefined)];
  let _operands = [_unsortedOperands[1], _unsortedOperands[2], _unsortedOperands[0]];
  var dst = _operands[0];
  regs[base + dst] = this.x(_operands[2], undefined, 41, _operands[1], undefined, []);
};
VMPrototype[37771] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // dst, receiverReg, calleeReg, argc, [argReg...]  (argc=SENTINELS.CALL_SPREAD means spread-args array reg)
  var dst = this.t({}, null, [], null);
  var receiver = regs[base + this.t(undefined, {}, {}, null)];
  var callee = regs[base + this.t({}, [], [], 36)];
  var argc = this.t("k", 7, "k", {});
  var args;
  if (argc === 4010809240) {
    args = regs[base + this.t(30, 92, null, undefined)];
  } else {
    args = new Array(argc);
    for (var i = 0; i < argc; i++) args[i] = regs[base + this.t([], [], undefined, undefined)];
  }
  var closure = callee && CLOSURE_MAP.get(callee);
  if (closure) {
    this.T(undefined, closure, dst << 1, args, receiver);
  } else {
    regs[base + dst] = callee.apply(receiver, args);
  }
};
VMPrototype[47248] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // regs[dst] = regs[obj] instanceof regs[ctor]
  // Since VM closures are wrapped in native function shells (MAKE_CLOSURE), the native operator works
  var dst = this.t(null, 17, 11, null);
  var obj = regs[base + this.t(null, null, "y", {})];
  regs[base + dst] = obj instanceof regs[base + this.t(48, "y", undefined, 74)];
};
VMPrototype[60511] = function () {
  // destPc, sliceStart, sliceEnd, key
  var destPc = this.t(null, {}, 70, "y");
  var sliceStart = this.t({}, null, "z", null);
  var sliceEnd = this.t("y", "y", {}, null);
  var pk = this.t("k", [], {}, "x") ^ destPc | 0;
  for (var pi = sliceStart; pi < sliceEnd; pi++) {
    pk = pk + 0x9e3779b9 | 0;
    // >>> 0: a negative slot would never match a case in the switch.
    this.A[destPc + (pi - sliceStart)] = (this.A[pi] ^ (pk ^ pk >>> 13)) >>> 0;
  }
};
VMPrototype[13164] = function () {
  var fp = this.ac;
  var regs = this.k;
  // JUMP_1716 (specialized)
  regs[fp + 4] = 1716;
};
VMPrototype[13982] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // GET_PROP_10_8_9 (specialized)
  // dst = regs[obj][regs[key]]
  var dst = 10;
  var obj = regs[base + 8];
  var key = regs[base + 9];
  regs[base + dst] = obj[key];
};
VMPrototype[15453] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // RETURN_49 (specialized)
  var retVal = regs[base + 49];
  this.R("k", fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + 7];
  var retDst = regs[fp + 5];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + 6];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + 14];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this.w = fp;
  this.ac = caller;

  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  regs[caller ? regs[caller + 0] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[60629] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_INT,LOAD_INT (macro)
  // LOAD_INT
  var dst = this.t("z", {}, "q", []);
  regs[base + dst] = this.t(null, [], undefined, 93);
  // LOAD_INT
  var dst = this.t(null, [], undefined, 68);
  regs[base + dst] = this.t(null, [], {}, {});
};
VMPrototype[25861] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t([], undefined, [], 66);
  var a = regs[base + this.t(64, null, [], [])];
  regs[base + dst] = a | regs[base + this.t("x", 83, 43, "q")];
};
VMPrototype[40163] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // globals[globalName] = regs[src]
  this.n[this.x()] = regs[base + this.t(undefined, null, [], undefined)];
};
VMPrototype[43433] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_CONST_4_40_2684927037 (specialized)
  var dst = 4;
  regs[base + dst] = this.x(2684927037, [], [], 40, undefined, undefined);
};
VMPrototype[179] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(undefined, null, 67, null);
  regs[base + dst] = this.t({}, null, 6, {});
};
VMPrototype[12224] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // LOAD_THIS_3 (specialized)
  var dst = 3;
  regs[base + dst] = regs[fp + 6];
};
VMPrototype[63901] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // LOAD_THIS_1 (specialized)
  var dst = 1;
  regs[base + dst] = regs[fp + 6];
};
VMPrototype[59297] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_CONST_5_41_2220356497 (specialized)
  var dst = 5;
  regs[base + dst] = this.x(2220356497, "k", null, 41, undefined, []);
};
VMPrototype[40777] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // dst, startPc, paramCount, regCount, uvCount, hasRest, [isLocal, idx, ...]
  var dst = this.t(null, "y", [], {});
  var startPc = this.t(undefined, [], undefined, null);
  var paramCount = this.t(undefined, [], {}, "x");
  var regCount = this.t(null, 15, [], null);
  var uvCount = this.t({}, [], [], {});
  var hasRest = this.t(null, {}, undefined, undefined); // 1 if last param is a rest element

  // 1 if last param is a rest element

  var uvDescs = new Array(uvCount);
  for (var i = 0; i < uvCount; i++) {
    var isLocalRaw = this.t({}, {}, 48, 11);
    var uvIndex = this.t("y", [], null, {});
    uvDescs[i] = {
      I: isLocalRaw,
      ab: uvIndex
    };
  }

  // uvDescs is consumed by the capture loop below and then dropped — it
  // is deliberately NOT kept on the descriptor. A closure that carries
  // its capture plan around spells out the closure graph ("captures
  // local 2 of the parent frame") to anything that gets hold of it.
  // uvDescs is consumed by the capture loop below and then dropped — it
  // is deliberately NOT kept on the descriptor. A closure that carries
  // its capture plan around spells out the closure graph ("captures
  // local 2 of the parent frame") to anything that gets hold of it.
  var fn = {
    S: paramCount,
    ah: regCount,
    q: startPc,
    U: hasRest
  };
  var closure = new Closure(fn, undefined, "z", {}, 73);
  for (var i = 0; i < uvDescs.length; i++) {
    var uvd = uvDescs[i];
    if (uvd.I) {
      closure.i.push(this.D(uvd.ab, null, 21, fp));
    } else {
      closure.i.push(regs[fp + 8].i[uvd.ab]);
    }
  }

  // Wrap in a native callable shell so host code (array methods,
  // test assertions, setTimeout, etc.) can invoke VM closures.
  // CLOSURE_MAP lets VM-internal CALL/NEW bypass the sub-VM entirely.
  // Wrap in a native callable shell so host code (array methods,
  // test assertions, setTimeout, etc.) can invoke VM closures.
  // CLOSURE_MAP lets VM-internal CALL/NEW bypass the sub-VM entirely.
  var self = this;
  var shell = function (c) {
    return function () {
      return new VM(87, 57, self.n, self.p, self.A).B(c, Array.prototype.slice.call(arguments), null, null, {}, undefined, this == null ? self.n : this);
    };
  }(closure);
  CLOSURE_MAP.set(shell, closure);
  shell.prototype = closure.prototype; // unified prototype for new/instanceof
  // unified prototype for new/instanceof
  regs[base + dst] = shell;
};
VMPrototype[12636] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(61, {}, "q", null);
  var a = regs[base + this.t("y", null, "k", undefined)];
  regs[base + dst] = a in regs[base + this.t(undefined, 82, 0, null)];
};
VMPrototype[9544] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_LT_1_12_9_8_3_7_2_11_4_10_6_0_5 (order: [1,12,9,8,3,7,2,11,4,10,6,0,5])
  let _unsortedOperands = [this.t(undefined, undefined, null, null), this.t(null, [], undefined, []), this.t(40, "z", "k", []), this.t(undefined, 39, undefined, null), this.t(30, {}, [], []), this.t(undefined, {}, 21, null), this.t(undefined, "x", null, undefined), this.t({}, [], "x", 61), this.t(54, [], null, {}), this.t([], {}, [], {}), this.t(3, null, null, null), this.t("y", 17, 81, "y"), this.t({}, 11, undefined, null)];
  let _operands = [_unsortedOperands[11], _unsortedOperands[0], _unsortedOperands[6], _unsortedOperands[4], _unsortedOperands[8], _unsortedOperands[12], _unsortedOperands[10], _unsortedOperands[5], _unsortedOperands[3], _unsortedOperands[2], _unsortedOperands[9], _unsortedOperands[7], _unsortedOperands[1]];
  // LT
  var dst = _operands[0];
  var a = regs[base + _operands[1]];
  regs[base + dst] = a < regs[base + _operands[2]];
  // LT
  var dst = _operands[3];
  var a = regs[base + _operands[4]];
  regs[base + dst] = a < regs[base + _operands[5]];
  // LOOSE_NEQ
  var dst = _operands[6];
  var a = regs[base + _operands[7]];
  regs[base + dst] = a != regs[base + _operands[8]];
  // BUILD_OBJECT
  // dst, pairCount, [keyReg, valReg, ...]
  var dst = _operands[9];
  var pairCount = _operands[10];
  var o = {};
  for (var i = 0; i < pairCount; i++) {
    var key = regs[base + _operands[11]];
    var val = regs[base + _operands[12]];
    o[key] = val;
  }
  regs[base + dst] = o;
};
VMPrototype[50273] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(23, 37, [], "z");
  var a = regs[base + this.t([], "x", {}, "y")];
  regs[base + dst] = a ^ regs[base + this.t({}, "z", undefined, 37)];
};
VMPrototype[8336] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // dst, calleeReg, argc, [argReg...]  (argc=SENTINELS.CALL_SPREAD means spread-args array reg)
  var dst = this.t({}, [], "q", undefined);
  var callee = regs[base + this.t(3, "x", [], undefined)];
  var argc = this.t("x", "y", undefined, "y");
  var args;
  if (argc === 4010809240) {
    args = regs[base + this.t(undefined, null, [], {})];
  } else {
    args = new Array(argc);
    for (var i = 0; i < argc; i++) args[i] = regs[base + this.t({}, "q", undefined, "x")];
  }
  var closure = callee && CLOSURE_MAP.get(callee);
  if (closure) {
    // The new object doubles as the frame's THIS; bit 0 of RET_DST marks
    // the frame as a constructor call so RETURN can fall back to it.
    this.T("k", closure, dst << 1 | 1, args, Object.create(closure.prototype || null));
  } else {
    // Reflect.construct is required - Object.create+apply does NOT set
    // internal slots ([[NumberData]], [[StringData]], etc.) for built-ins.
    regs[base + dst] = Reflect.construct(callee, args);
  }
};
VMPrototype[56739] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // dst, count, [elemReg...]
  var dst = this.t(5, null, null, null);
  var count = this.t(57, [], "z", 44);
  var elems = new Array(count);
  for (var i = 0; i < count; i++) elems[i] = regs[base + this.t(undefined, {}, [], "z")];
  regs[base + dst] = elems;
};
VMPrototype[21189] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // regs[dst] = typeof window[name]
  // Never throws ReferenceError, instead returns undefined for undeclared variables
  var dst = this.t(null, undefined, {}, "x");
  var name = this.x();
  var val = Object.prototype.hasOwnProperty.call(this.n, name) ? this.n[name] : undefined;
  regs[base + dst] = typeof val;
};
VMPrototype[4415] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t("x", undefined, "q", []);
  var a = regs[base + this.t({}, null, null, {})];
  regs[base + dst] = a & regs[base + this.t(81, undefined, 29, null)];
};
VMPrototype[26364] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // dst, src — build iterator object from enumerable keys of regs[src]
  var dst = this.t(93, "z", undefined, "x");
  var obj = regs[base + this.t([], 83, undefined, [])];
  var keys = [];
  if (obj !== null && obj !== undefined) {
    var seen = Object.create(null);
    var cur = Object(obj); // box primitives
    while (cur !== null) {
      var ownNames = Object.getOwnPropertyNames(cur);
      for (var i = 0; i < ownNames.length; i++) {
        var k = ownNames[i];
        if (!(k in seen)) {
          seen[k] = true;
          var propDesc = Object.getOwnPropertyDescriptor(cur, k);
          if (propDesc && propDesc.enumerable) {
            keys.push(k);
          }
        }
      }
      cur = Object.getPrototypeOf(cur);
    }
  }
  regs[base + dst] = {
    m: keys,
    K: 0
  };
};
VMPrototype[55954] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ALIAS_LOAD_INT_1_0 (order: [1,0])
  let _unsortedOperands = [this.t({}, undefined, 54, 32), this.t(63, "y", undefined, {})];
  let _operands = [_unsortedOperands[1], _unsortedOperands[0]];
  var dst = _operands[0];
  regs[base + dst] = _operands[1];
};
VMPrototype[23568] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // ALIAS_RETURN_0 (order: [0])
  let _unsortedOperands = [this.t([], 85, null, "z")];
  let _operands = [_unsortedOperands[0]];
  var retVal = regs[base + _operands[0]];
  this.R("q", fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + 7];
  var retDst = regs[fp + 5];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + 6];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + 14];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this.w = fp;
  this.ac = caller;

  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  regs[caller ? regs[caller + 0] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[9967] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // || short-circuit: if truthy, jump over RHS.
  var src = this.t({}, {}, "z", "k");
  var target = this.t({}, [], null, {});
  if (regs[base + src]) regs[fp + 4] = target;
};
VMPrototype[16034] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // GET_PROP_39_39_42 (specialized)
  // dst = regs[obj][regs[key]]
  var dst = 39;
  var obj = regs[base + 39];
  var key = regs[base + 42];
  regs[base + dst] = obj[key];
};
VMPrototype[16332] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  var src = this.t(null, {}, [], "z");
  var target = this.t(17, 61, {}, 15);
  if (!regs[base + src]) regs[fp + 4] = target;
};
VMPrototype[26765] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // ANTI_EQ_7_9_5_1_6_8_3_11_2_13_0_10_4_12 (order: [7,9,5,1,6,8,3,11,2,13,0,10,4,12])
  let _unsortedOperands = [this.t(null, null, null, []), this.t(undefined, "q", [], null), this.t("k", null, null, 37), this.t(29, undefined, "k", 5), this.t(null, null, [], []), this.t([], [], [], "q"), this.t(83, null, "k", undefined), this.t("k", [], null, []), this.t({}, 9, null, undefined), this.t(80, "k", [], []), this.t(undefined, {}, "z", null), this.t(80, [], [], null), this.t([], "k", undefined, null), this.t([], [], undefined, [])];
  let _operands = [_unsortedOperands[10], _unsortedOperands[3], _unsortedOperands[8], _unsortedOperands[6], _unsortedOperands[12], _unsortedOperands[2], _unsortedOperands[4], _unsortedOperands[0], _unsortedOperands[5], _unsortedOperands[1], _unsortedOperands[11], _unsortedOperands[7], _unsortedOperands[13], _unsortedOperands[9]];
  // UNARY_NEG
  var dst = _operands[0];
  regs[base + dst] = -regs[base + _operands[1]];
  // BUILD_OBJECT
  // dst, pairCount, [keyReg, valReg, ...]
  var dst = _operands[2];
  var pairCount = _operands[3];
  var o = {};
  for (var i = 0; i < pairCount; i++) {
    var key = regs[base + _operands[4]];
    var val = regs[base + _operands[5]];
    o[key] = val;
  }
  regs[base + dst] = o;
  // GTE
  var dst = _operands[6];
  var a = regs[base + _operands[7]];
  regs[base + dst] = a >= regs[base + _operands[8]];
  // JUMP_IF_FALSE
  var src = _operands[9];
  var target = _operands[10];
  if (!regs[base + src]) regs[fp + 4] = target;
  // EQ
  var dst = _operands[11];
  var a = regs[base + _operands[12]];
  regs[base + dst] = a === regs[base + _operands[13]];
};
VMPrototype[46035] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_UNARY_NOT_3_7_0_1_5_2_4_6 (order: [3,7,0,1,5,2,4,6])
  let _unsortedOperands = [this.t([], 6, null, null), this.t({}, {}, {}, null), this.t("k", 53, undefined, undefined), this.t("q", 37, undefined, null), this.t(93, "q", 91, []), this.t(null, undefined, "q", null), this.t(undefined, [], undefined, "z"), this.t("x", {}, "k", undefined)];
  let _operands = [_unsortedOperands[2], _unsortedOperands[3], _unsortedOperands[5], _unsortedOperands[0], _unsortedOperands[6], _unsortedOperands[4], _unsortedOperands[7], _unsortedOperands[1]];
  // UNARY_NOT
  var dst = _operands[0];
  regs[base + dst] = !regs[base + _operands[1]];
  // BUILD_ARRAY
  // dst, count, [elemReg...]
  var dst = _operands[2];
  var count = _operands[3];
  var elems = new Array(count);
  for (var i = 0; i < count; i++) elems[i] = regs[base + _operands[4]];
  regs[base + dst] = elems;
  // LOAD_CONST
  var dst = _operands[5];
  regs[base + dst] = this.x(_operands[7], null, [], _operands[6], undefined, undefined);
};
VMPrototype[47586] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // dst, calleeReg, argc, [argReg...]  (argc=-1 means next operand is spread-args array reg)
  var dst = this.t("y", 65, undefined, null);
  var callee = regs[base + this.t([], undefined, undefined, {})];
  var argc = this.t({}, [], undefined, 93);
  var args;
  if (argc === 4010809240) {
    args = regs[base + this.t([], undefined, {}, [])];
  } else {
    args = new Array(argc);
    for (var i = 0; i < argc; i++) args[i] = regs[base + this.t({}, 49, [], null)];
  }
  var closure = callee && CLOSURE_MAP.get(callee);
  if (closure) {
    this.T([], closure, dst << 1, args, this.n);
  } else {
    regs[base + dst] = callee.apply(null, args);
  }
};
VMPrototype[37138] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_CONST,LOAD_CONST (macro)
  // LOAD_CONST
  var dst = this.t(6, null, undefined, {});
  regs[base + dst] = this.x();
  // LOAD_CONST
  var dst = this.t([], 9, "k", {});
  regs[base + dst] = this.x();
};
VMPrototype[21842] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_CONST,LOAD_CONST,LOAD_CONST (macro)
  // LOAD_CONST
  var dst = this.t(null, [], null, "x");
  regs[base + dst] = this.x();
  // LOAD_CONST
  var dst = this.t({}, undefined, "k", null);
  regs[base + dst] = this.x();
  // LOAD_CONST
  var dst = this.t({}, [], [], []);
  regs[base + dst] = this.x();
};
VMPrototype[52378] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // ANTI_MOD_2_10_5_7_0_1_4_8_6_3_9 (order: [2,10,5,7,0,1,4,8,6,3,9])
  let _unsortedOperands = [this.t(undefined, 9, [], {}), this.t(undefined, undefined, null, "y"), this.t(undefined, 21, "k", "y"), this.t(null, undefined, [], "z"), this.t({}, [], 11, "y"), this.t(undefined, {}, [], 93), this.t(null, [], undefined, {}), this.t(82, "z", undefined, undefined), this.t([], [], "k", null), this.t(undefined, null, {}, {}), this.t(undefined, null, null, undefined)];
  let _operands = [_unsortedOperands[4], _unsortedOperands[5], _unsortedOperands[0], _unsortedOperands[9], _unsortedOperands[6], _unsortedOperands[2], _unsortedOperands[8], _unsortedOperands[3], _unsortedOperands[7], _unsortedOperands[10], _unsortedOperands[1]];
  // JUMP_IF_TRUE
  // || short-circuit: if truthy, jump over RHS.
  var src = _operands[0];
  var target = _operands[1];
  if (regs[base + src]) regs[fp + 4] = target;
  // BXOR
  var dst = _operands[2];
  var a = regs[base + _operands[3]];
  regs[base + dst] = a ^ regs[base + _operands[4]];
  // ADD
  var dst = _operands[5];
  var a = regs[base + _operands[6]];
  regs[base + dst] = a + regs[base + _operands[7]];
  // MOD
  var dst = _operands[8];
  var a = regs[base + _operands[9]];
  regs[base + dst] = a % regs[base + _operands[10]];
};
VMPrototype[38691] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(18, "k", undefined, "z");
  var a = regs[base + this.t([], "z", null, [])];
  regs[base + dst] = a > regs[base + this.t(null, {}, [], [])];
};
VMPrototype[32033] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(undefined, undefined, 34, []);
  var a = regs[base + this.t(undefined, [], {}, 63)];
  regs[base + dst] = a + regs[base + this.t("k", undefined, [], "q")];
};
VMPrototype[65177] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(58, 64, undefined, []);
  regs[base + dst] = !regs[base + this.t({}, 22, {}, 79)];
};
VMPrototype[41095] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t([], null, null, 34);
  regs[base + dst] = this.x();
};
VMPrototype[29762] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(null, undefined, null, []);
  regs[base + dst] = -regs[base + this.t(null, 81, undefined, 52)];
};
VMPrototype[47234] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  var uvIdx = this.t(undefined, [], null, {});
  regs[fp + 8].i[uvIdx].l([], 16, regs[base + this.t({}, "q", null, "k")], []);
};
VMPrototype[33499] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_BXOR_0_9_4_7_1_2_8_6_3_5 (order: [0,9,4,7,1,2,8,6,3,5])
  let _unsortedOperands = [this.t([], null, {}, null), this.t([], undefined, undefined, "x"), this.t(null, [], null, null), this.t(86, {}, "q", {}), this.t([], 88, null, undefined), this.t(null, 1, "z", {}), this.t("y", {}, [], "y"), this.t("x", "x", 95, {}), this.t("y", "z", "x", undefined), this.t(9, {}, "q", "q")];
  let _operands = [_unsortedOperands[0], _unsortedOperands[4], _unsortedOperands[5], _unsortedOperands[8], _unsortedOperands[2], _unsortedOperands[9], _unsortedOperands[7], _unsortedOperands[3], _unsortedOperands[6], _unsortedOperands[1]];
  // UNARY_POS
  var dst = _operands[0];
  regs[base + dst] = +regs[base + _operands[1]];
  // USHR
  var dst = _operands[2];
  var a = regs[base + _operands[3]];
  regs[base + dst] = a >>> regs[base + _operands[4]];
  // BXOR
  var dst = _operands[5];
  var a = regs[base + _operands[6]];
  regs[base + dst] = a ^ regs[base + _operands[7]];
  // LOAD_INT
  var dst = _operands[8];
  regs[base + dst] = _operands[9];
};
VMPrototype[15684] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t("q", [], 87, "q");
  regs[base + dst] = ~regs[base + this.t(undefined, null, [], {})];
};
VMPrototype[62431] = function () {
  var fp = this.ac;
  var regs = this.k;
  // Normal exit from a try block — disarm the top handler record
  // (works for both catch and finally regions; they share the stack).
  regs[fp + 13].pop();
};
VMPrototype[14984] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_INT_39_2848924764 (specialized)
  var dst = 39;
  regs[base + dst] = 2848924764;
};
VMPrototype[21968] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // LOAD_THIS_3 (specialized)
  var dst = 3;
  regs[base + dst] = regs[fp + 6];
};
VMPrototype[14419] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_USHR_5_3_12_13_1_11_2_10_0_9_7_8_4_6 (order: [5,3,12,13,1,11,2,10,0,9,7,8,4,6])
  let _unsortedOperands = [this.t(null, {}, {}, undefined), this.t([], {}, 39, "k"), this.t(16, [], "k", {}), this.t({}, "x", undefined, {}), this.t([], null, {}, undefined), this.t(9, [], [], []), this.t(undefined, null, {}, 91), this.t([], "y", "y", []), this.t([], {}, 88, undefined), this.t({}, undefined, "y", []), this.t(15, "q", "k", "x"), this.t([], 72, undefined, "z"), this.t("q", "x", 9, "k"), this.t(undefined, undefined, {}, undefined)];
  let _operands = [_unsortedOperands[8], _unsortedOperands[4], _unsortedOperands[6], _unsortedOperands[1], _unsortedOperands[12], _unsortedOperands[0], _unsortedOperands[13], _unsortedOperands[10], _unsortedOperands[11], _unsortedOperands[9], _unsortedOperands[7], _unsortedOperands[5], _unsortedOperands[2], _unsortedOperands[3]];
  // USHR
  var dst = _operands[0];
  var a = regs[base + _operands[1]];
  regs[base + dst] = a >>> regs[base + _operands[2]];
  // MOD
  var dst = _operands[3];
  var a = regs[base + _operands[4]];
  regs[base + dst] = a % regs[base + _operands[5]];
  // SHR
  var dst = _operands[6];
  var a = regs[base + _operands[7]];
  regs[base + dst] = a >> regs[base + _operands[8]];
  // MOVE
  var dst = _operands[9];
  regs[base + dst] = regs[base + _operands[10]];
  // LTE
  var dst = _operands[11];
  var a = regs[base + _operands[12]];
  regs[base + dst] = a <= regs[base + _operands[13]];
};
VMPrototype[43131] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(null, 3, undefined, undefined);
  var a = regs[base + this.t("x", [], null, null)];
  regs[base + dst] = a !== regs[base + this.t(undefined, undefined, 10, [])];
};
VMPrototype[36896] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_CONST_3_39_1276347615 (specialized)
  var dst = 3;
  regs[base + dst] = this.x(1276347615, [], null, 39, "z", undefined);
};
VMPrototype[11058] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // RETURN_6 (specialized)
  var retVal = regs[base + 6];
  this.R("q", fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + 7];
  var retDst = regs[fp + 5];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + 6];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + 14];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this.w = fp;
  this.ac = caller;

  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  regs[caller ? regs[caller + 0] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[19816] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // dst, iterReg, exitTarget
  // Advances iterator; writes next key to dst, or jumps to exitTarget when done.
  var dst = this.t({}, "z", "q", undefined);
  var iter = regs[base + this.t(null, [], "x", {})];
  var exitTarget = this.t(undefined, {}, undefined, {});
  if (iter.K >= iter.m.length) {
    regs[fp + 4] = exitTarget;
  } else {
    regs[base + dst] = iter.m[iter.K++];
  }
};
VMPrototype[54684] = function () {
  var fp = this.ac;
  var regs = this.k;
  // finallyPc, contReg, payloadReg, throwPad
  // Arm a finalizer for the current region.  Unlike a catch record this
  // carries no exceptionReg; instead the continuation register (contReg)
  // receives the resume PC and payloadReg carries the in-flight value.
  var hs = regs[fp + 13];
  if (!hs) regs[fp + 13] = hs = [];
  hs.push({
    ae: this.t(null, "y", undefined, {}),
    E: this.t(74, {}, [], 81),
    af: this.t({}, null, null, []),
    z: this.t({}, null, undefined, "z")
  });
};
VMPrototype[9105] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(undefined, {}, undefined, {});
  var a = regs[base + this.t(null, "k", {}, 2)];
  regs[base + dst] = a - regs[base + this.t(null, "k", undefined, null)];
};
VMPrototype[29836] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // regs[dst] = delete regs[obj][regs[key]]
  // The delete operator returns true if successful which is most cases
  var dst = this.t("q", {}, undefined, {});
  var obj = regs[base + this.t({}, undefined, null, 90)];
  var key = regs[base + this.t("y", "k", null, undefined)];
  regs[base + dst] = delete obj[key];
};
VMPrototype[26459] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t([], {}, undefined, null);
  var a = regs[base + this.t({}, 9, 14, 66)];
  regs[base + dst] = a * regs[base + this.t([], {}, "k", 91)];
};
VMPrototype[34566] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(null, null, undefined, []);
  var globalName = this.x();
  if (!(globalName in this.n)) {
    throw new ReferenceError(`${globalName} is not defined`);
  }
  regs[base + dst] = this.n[globalName];
};
VMPrototype[17344] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  var retVal = regs[base + this.t(null, {}, 40, [])];
  this.R([], fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + 7];
  var retDst = regs[fp + 5];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + 6];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + 14];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this.w = fp;
  this.ac = caller;

  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  regs[caller ? regs[caller + 0] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[61498] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_UNARY_POS_6_7_5_8_4_1_3_0_2 (order: [6,7,5,8,4,1,3,0,2])
  let _unsortedOperands = [this.t(93, {}, [], undefined), this.t({}, [], null, {}), this.t(null, [], {}, undefined), this.t("x", undefined, "z", "y"), this.t({}, [], undefined, "y"), this.t(null, null, "x", []), this.t({}, null, 29, {}), this.t([], undefined, 81, "q"), this.t("k", "q", null, "y")];
  let _operands = [_unsortedOperands[7], _unsortedOperands[5], _unsortedOperands[8], _unsortedOperands[6], _unsortedOperands[4], _unsortedOperands[2], _unsortedOperands[0], _unsortedOperands[1], _unsortedOperands[3]];
  // UNARY_NEG
  var dst = _operands[0];
  regs[base + dst] = -regs[base + _operands[1]];
  // SUB
  var dst = _operands[2];
  var a = regs[base + _operands[3]];
  regs[base + dst] = a - regs[base + _operands[4]];
  // UNARY_NEG
  var dst = _operands[5];
  regs[base + dst] = -regs[base + _operands[6]];
  // UNARY_POS
  var dst = _operands[7];
  regs[base + dst] = +regs[base + _operands[8]];
};
VMPrototype[29560] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // STORE_GLOBAL_44_1897778179_6 (specialized)
  // globals[globalName] = regs[src]
  this.n[this.x(1897778179, [], 60, 44, undefined, 45)] = regs[base + 6];
};
VMPrototype[10825] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_CONST,LOAD_CONST,LOAD_CONST,LOAD_CONST (macro)
  // LOAD_CONST
  var dst = this.t("k", {}, null, 5);
  regs[base + dst] = this.x();
  // LOAD_CONST
  var dst = this.t([], "x", undefined, null);
  regs[base + dst] = this.x();
  // LOAD_CONST
  var dst = this.t([], undefined, null, "y");
  regs[base + dst] = this.x();
  // LOAD_CONST
  var dst = this.t(null, 72, "q", null);
  regs[base + dst] = this.x();
};
VMPrototype[32056] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // Math.pow instead of `**`
  var dst = this.t({}, null, {}, 43);
  var a = regs[base + this.t(null, "x", undefined, null)];
  regs[base + dst] = Math.pow(a, regs[base + this.t("y", 33, [], {})]);
};
VMPrototype[2236] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_ADD_4_0_6_2_7_8_1_5_3 (order: [4,0,6,2,7,8,1,5,3])
  let _unsortedOperands = [this.t([], [], undefined, "k"), this.t("y", {}, undefined, {}), this.t({}, null, {}, []), this.t({}, {}, null, 32), this.t({}, 9, undefined, {}), this.t(null, null, undefined, undefined), this.t(5, [], "z", "y"), this.t("q", [], [], "q"), this.t(null, {}, [], {})];
  let _operands = [_unsortedOperands[1], _unsortedOperands[6], _unsortedOperands[3], _unsortedOperands[8], _unsortedOperands[0], _unsortedOperands[7], _unsortedOperands[2], _unsortedOperands[4], _unsortedOperands[5]];
  // SUB
  var dst = _operands[0];
  var a = regs[base + _operands[1]];
  regs[base + dst] = a - regs[base + _operands[2]];
  // ADD
  var dst = _operands[3];
  var a = regs[base + _operands[4]];
  regs[base + dst] = a + regs[base + _operands[5]];
  // SHR
  var dst = _operands[6];
  var a = regs[base + _operands[7]];
  regs[base + dst] = a >> regs[base + _operands[8]];
};
VMPrototype[32794] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // GET_PROP_9_6_7 (specialized)
  // dst = regs[obj][regs[key]]
  var dst = 9;
  var obj = regs[base + 6];
  var key = regs[base + 7];
  regs[base + dst] = obj[key];
};
VMPrototype[5455] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_INT_44_1935273525 (specialized)
  var dst = 44;
  regs[base + dst] = 1935273525;
};
VMPrototype[15629] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // dst, pairCount, [keyReg, valReg, ...]
  var dst = this.t(undefined, 4, undefined, "k");
  var pairCount = this.t(73, {}, "q", 72);
  var o = {};
  for (var i = 0; i < pairCount; i++) {
    var key = regs[base + this.t([], 56, "x", [])];
    var val = regs[base + this.t("q", null, 56, undefined)];
    o[key] = val;
  }
  regs[base + dst] = o;
};
VMPrototype[12509] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(undefined, {}, {}, undefined);
  var a = regs[base + this.t(null, null, undefined, {})];
  regs[base + dst] = a >> regs[base + this.t("k", null, "x", [])];
};
VMPrototype[64839] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // obj, key, fn
  var obj = regs[base + this.t("z", undefined, undefined, {})];
  var key = regs[base + this.t(null, "x", 34, undefined)];
  var getterFn = regs[base + this.t("x", {}, "q", "x")];
  var existingDesc = Object.getOwnPropertyDescriptor(obj, key);
  var getDesc = {
    get: getterFn,
    configurable: true,
    enumerable: true
  };
  if (existingDesc && typeof existingDesc.set === "function") {
    getDesc.set = existingDesc.set;
  }
  Object.defineProperty(obj, key, getDesc);
};
VMPrototype[28008] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(undefined, [], undefined, undefined);
  var a = regs[base + this.t({}, 62, {}, undefined)];
  regs[base + dst] = a < regs[base + this.t("z", undefined, 9, {})];
};
VMPrototype[47074] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // obj, key, fn
  var obj = regs[base + this.t(undefined, "y", 94, null)];
  var key = regs[base + this.t({}, [], "q", null)];
  var setterFn = regs[base + this.t(35, 92, "z", {})];
  var existingDesc = Object.getOwnPropertyDescriptor(obj, key);
  var setDesc = {
    set: setterFn,
    configurable: true,
    enumerable: true
  };
  if (existingDesc && typeof existingDesc.get === "function") {
    setDesc.get = existingDesc.get;
  }
  Object.defineProperty(obj, key, setDesc);
};
VMPrototype[35788] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(undefined, "y", null, []);
  var a = regs[base + this.t("z", [], {}, "q")];
  regs[base + dst] = a == regs[base + this.t("k", undefined, "k", [])];
};
VMPrototype[23878] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // ANTI_UNARY_BITNOT_7_6_9_8_10_11_1_5_2_4_3_0 (order: [7,6,9,8,10,11,1,5,2,4,3,0])
  let _unsortedOperands = [this.t(null, null, [], undefined), this.t("q", [], "q", "k"), this.t(null, undefined, {}, 5), this.t([], {}, {}, null), this.t([], "z", "x", undefined), this.t("x", 61, undefined, []), this.t(66, [], {}, {}), this.t("x", null, [], {}), this.t(null, null, [], undefined), this.t(undefined, {}, undefined, 75), this.t([], [], [], {}), this.t(null, 29, undefined, {})];
  let _operands = [_unsortedOperands[11], _unsortedOperands[6], _unsortedOperands[8], _unsortedOperands[10], _unsortedOperands[9], _unsortedOperands[7], _unsortedOperands[1], _unsortedOperands[0], _unsortedOperands[3], _unsortedOperands[2], _unsortedOperands[4], _unsortedOperands[5]];
  // MOVE
  var dst = _operands[0];
  regs[base + dst] = regs[base + _operands[1]];
  // DIV
  var dst = _operands[2];
  var a = regs[base + _operands[3]];
  regs[base + dst] = a / regs[base + _operands[4]];
  // USHR
  var dst = _operands[5];
  var a = regs[base + _operands[6]];
  regs[base + dst] = a >>> regs[base + _operands[7]];
  // UNARY_BITNOT
  var dst = _operands[8];
  regs[base + dst] = ~regs[base + _operands[9]];
  // JUMP_IF_TRUE
  // || short-circuit: if truthy, jump over RHS.
  var src = _operands[10];
  var target = _operands[11];
  if (regs[base + src]) regs[fp + 4] = target;
};
VMPrototype[25699] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // ANTI_MUL_2_11_12_10_3_4_7_0_9_6_8_1_5 (order: [2,11,12,10,3,4,7,0,9,6,8,1,5])
  let _unsortedOperands = [this.t([], {}, 46, {}), this.t([], undefined, 38, null), this.t([], [], "z", {}), this.t(85, null, undefined, []), this.t([], {}, "x", "x"), this.t(50, {}, 42, {}), this.t(91, [], "x", []), this.t({}, {}, {}, null), this.t("z", undefined, "x", undefined), this.t(null, 89, 65, 20), this.t(undefined, [], 81, undefined), this.t("y", "y", null, undefined), this.t(null, 78, {}, 41)];
  let _operands = [_unsortedOperands[7], _unsortedOperands[11], _unsortedOperands[0], _unsortedOperands[4], _unsortedOperands[5], _unsortedOperands[12], _unsortedOperands[9], _unsortedOperands[6], _unsortedOperands[10], _unsortedOperands[8], _unsortedOperands[3], _unsortedOperands[1], _unsortedOperands[2]];
  // MUL
  var dst = _operands[0];
  var a = regs[base + _operands[1]];
  regs[base + dst] = a * regs[base + _operands[2]];
  // BXOR
  var dst = _operands[3];
  var a = regs[base + _operands[4]];
  regs[base + dst] = a ^ regs[base + _operands[5]];
  // JUMP_IF_FALSE
  var src = _operands[6];
  var target = _operands[7];
  if (!regs[base + src]) regs[fp + 4] = target;
  // EXP
  // Math.pow instead of `**`
  var dst = _operands[8];
  var a = regs[base + _operands[9]];
  regs[base + dst] = Math.pow(a, regs[base + _operands[10]]);
  // TYPEOF
  var dst = _operands[11];
  regs[base + dst] = typeof regs[base + _operands[12]];
};
VMPrototype[31609] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_INT_39_3610142374 (specialized)
  var dst = 39;
  regs[base + dst] = 3610142374;
};
VMPrototype[19324] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t([], undefined, "q", undefined);
  var a = regs[base + this.t(null, 7, 51, null)];
  regs[base + dst] = a >= regs[base + this.t({}, null, "z", undefined)];
};
VMPrototype[10124] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t("k", [], 49, []);
  var a = regs[base + this.t(null, undefined, "x", undefined)];
  regs[base + dst] = a % regs[base + this.t(undefined, {}, [], "y")];
};
VMPrototype[60219] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // Indirect jump: allows VM to jump based on runtime values.
  regs[fp + 4] = regs[base + this.t([], "x", 81, null)];
};
VMPrototype[52342] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(null, 93, undefined, null);
  var a = regs[base + this.t({}, 43, [], 32)];
  regs[base + dst] = a <= regs[base + this.t("y", null, null, 90)];
};
VMPrototype[545] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // RETURN_9 (specialized)
  var retVal = regs[base + 9];
  this.R(null, fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + 7];
  var retDst = regs[fp + 5];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + 6];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + 14];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this.w = fp;
  this.ac = caller;

  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  regs[caller ? regs[caller + 0] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[27796] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_UNARY_NEG_7_6_4_1_0_2_3_5 (order: [7,6,4,1,0,2,3,5])
  let _unsortedOperands = [this.t(null, [], undefined, null), this.t(undefined, null, "k", []), this.t(undefined, [], [], "z"), this.t(null, [], null, "z"), this.t(null, null, {}, null), this.t(undefined, null, null, "k"), this.t("k", undefined, "k", "k"), this.t("z", 88, "k", {})];
  let _operands = [_unsortedOperands[4], _unsortedOperands[3], _unsortedOperands[5], _unsortedOperands[6], _unsortedOperands[2], _unsortedOperands[7], _unsortedOperands[1], _unsortedOperands[0]];
  // UNARY_NEG
  var dst = _operands[0];
  regs[base + dst] = -regs[base + _operands[1]];
  // LOOSE_EQ
  var dst = _operands[2];
  var a = regs[base + _operands[3]];
  regs[base + dst] = a == regs[base + _operands[4]];
  // LOOSE_EQ
  var dst = _operands[5];
  var a = regs[base + _operands[6]];
  regs[base + dst] = a == regs[base + _operands[7]];
};
VMPrototype[2456] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_BAND_9_7_10_8_2_4_1_11_0_5_6_3 (order: [9,7,10,8,2,4,1,11,0,5,6,3])
  let _unsortedOperands = [this.t(undefined, {}, "z", null), this.t(null, null, undefined, []), this.t(null, "y", undefined, undefined), this.t(65, [], undefined, {}), this.t("z", null, {}, null), this.t(null, 60, [], undefined), this.t([], 94, [], "y"), this.t({}, 66, undefined, "k"), this.t(86, null, undefined, 96), this.t(null, 78, null, 95), this.t({}, [], undefined, null), this.t([], undefined, undefined, {})];
  let _operands = [_unsortedOperands[8], _unsortedOperands[6], _unsortedOperands[4], _unsortedOperands[11], _unsortedOperands[5], _unsortedOperands[9], _unsortedOperands[10], _unsortedOperands[1], _unsortedOperands[3], _unsortedOperands[0], _unsortedOperands[2], _unsortedOperands[7]];
  // USHR
  var dst = _operands[0];
  var a = regs[base + _operands[1]];
  regs[base + dst] = a >>> regs[base + _operands[2]];
  // LOOSE_NEQ
  var dst = _operands[3];
  var a = regs[base + _operands[4]];
  regs[base + dst] = a != regs[base + _operands[5]];
  // BOR
  var dst = _operands[6];
  var a = regs[base + _operands[7]];
  regs[base + dst] = a | regs[base + _operands[8]];
  // BAND
  var dst = _operands[9];
  var a = regs[base + _operands[10]];
  regs[base + dst] = a & regs[base + _operands[11]];
};
VMPrototype[49705] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(null, null, null, undefined);
  var a = regs[base + this.t("x", [], undefined, [])];
  regs[base + dst] = a != regs[base + this.t({}, {}, "z", 28)];
};
VMPrototype[16221] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(null, {}, null, "z");
  var a = regs[base + this.t({}, undefined, undefined, null)];
  regs[base + dst] = a / regs[base + this.t({}, [], undefined, 0)];
};
VMPrototype[3193] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  throw regs[base + this.t([], "y", {}, {})];
};
VMPrototype[47351] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_CONST_7_17_3550755658 (specialized)
  var dst = 7;
  regs[base + dst] = this.x(3550755658, null, null, 17, [], undefined);
};
VMPrototype[41495] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_SUB_0_1_6_5_3_2_8_4_7 (order: [0,1,6,5,3,2,8,4,7])
  let _unsortedOperands = [this.t("k", undefined, 53, null), this.t(73, [], undefined, []), this.t("k", 52, undefined, null), this.t("x", [], [], null), this.t(undefined, undefined, undefined, 4), this.t(null, [], undefined, "z"), this.t("k", undefined, [], null), this.t([], undefined, {}, "x"), this.t({}, undefined, undefined, {})];
  let _operands = [_unsortedOperands[0], _unsortedOperands[1], _unsortedOperands[5], _unsortedOperands[4], _unsortedOperands[7], _unsortedOperands[3], _unsortedOperands[2], _unsortedOperands[8], _unsortedOperands[6]];
  // BUILD_OBJECT
  // dst, pairCount, [keyReg, valReg, ...]
  var dst = _operands[0];
  var pairCount = _operands[1];
  var o = {};
  for (var i = 0; i < pairCount; i++) {
    var key = regs[base + _operands[2]];
    var val = regs[base + _operands[3]];
    o[key] = val;
  }
  regs[base + dst] = o;
  // LOAD_INT
  var dst = _operands[4];
  regs[base + dst] = _operands[5];
  // SUB
  var dst = _operands[6];
  var a = regs[base + _operands[7]];
  regs[base + dst] = a - regs[base + _operands[8]];
};
VMPrototype[65196] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // regs[obj][regs[key]] = regs[val]
  var obj = regs[base + this.t(75, 57, [], {})];
  var key = regs[base + this.t(94, 2, [], [])];
  var val = regs[base + this.t(null, {}, 18, null)];
  // Reflect.set performs [[Set]] without throwing on failure (non-strict mode behavior)
  // Reflect.set performs [[Set]] without throwing on failure (non-strict mode behavior)
  Reflect.set(obj, key, val);
};
VMPrototype[27905] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // dst = regs[obj][regs[key]]
  var dst = this.t({}, "x", undefined, []);
  var obj = regs[base + this.t("k", 66, {}, "k")];
  var key = regs[base + this.t("z", undefined, {}, null)];
  regs[base + dst] = obj[key];
};
VMPrototype[44381] = function () {
  var fp = this.ac;
  var regs = this.k;
  // handlerPc, exceptionReg — push exception handler record onto current
  // frame. The handler stack lives in a header slot and is created on
  // first use, so frames that never try/catch carry nothing.
  var hs = regs[fp + 13];
  if (!hs) regs[fp + 13] = hs = [];
  hs.push({
    Y: this.t("k", null, undefined, "q"),
    y: this.t(undefined, {}, "y", undefined)
  });
};
VMPrototype[46831] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_GLOBAL_6_42_4217145720 (specialized)
  var dst = 6;
  var globalName = this.x(4217145720, "y", 95, 42, "q", {});
  if (!(globalName in this.n)) {
    throw new ReferenceError(`${globalName} is not defined`);
  }
  regs[base + dst] = this.n[globalName];
};
VMPrototype[28755] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // GET_PROP_8_6_7 (specialized)
  // dst = regs[obj][regs[key]]
  var dst = 8;
  var obj = regs[base + 6];
  var key = regs[base + 7];
  regs[base + dst] = obj[key];
};
VMPrototype[64294] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  var dst = this.t(13, [], undefined, []);
  regs[base + dst] = regs[fp + 8].i[this.t([], 23, "z", undefined)].M(99);
};
VMPrototype[21674] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // LOAD_THIS_5 (specialized)
  var dst = 5;
  regs[base + dst] = regs[fp + 6];
};
VMPrototype[4414] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_MOVE_3_1_2_0_5_6_4 (order: [3,1,2,0,5,6,4])
  let _unsortedOperands = [this.t({}, null, undefined, null), this.t(undefined, null, null, undefined), this.t({}, "y", null, 11), this.t({}, 12, [], 46), this.t([], {}, [], "z"), this.t({}, undefined, {}, "y"), this.t("z", [], 73, undefined)];
  let _operands = [_unsortedOperands[3], _unsortedOperands[1], _unsortedOperands[2], _unsortedOperands[0], _unsortedOperands[6], _unsortedOperands[4], _unsortedOperands[5]];
  // MOVE
  var dst = _operands[0];
  regs[base + dst] = regs[base + _operands[1]];
  // UNARY_BITNOT
  var dst = _operands[2];
  regs[base + dst] = ~regs[base + _operands[3]];
  // GT
  var dst = _operands[4];
  var a = regs[base + _operands[5]];
  regs[base + dst] = a > regs[base + _operands[6]];
};
VMPrototype[55468] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_GLOBAL_8_27_2536924800 (specialized)
  var dst = 8;
  var globalName = this.x(2536924800, [], undefined, 27, undefined, {});
  if (!(globalName in this.n)) {
    throw new ReferenceError(`${globalName} is not defined`);
  }
  regs[base + dst] = this.n[globalName];
};
VMPrototype[18734] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t([], undefined, "y", 46);
  var a = regs[base + this.t(27, {}, null, {})];
  regs[base + dst] = a << regs[base + this.t(null, {}, "y", null)];
};
VMPrototype[38722] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // RETURN_0 (specialized)
  var retVal = regs[base + 0];
  this.R(undefined, fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + 7];
  var retDst = regs[fp + 5];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + 6];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + 14];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this.w = fp;
  this.ac = caller;

  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  // A caller of 0 is the root frame returning to the host: park the
  // value in slot 0 for run() to hand back. A bare `return retVal`
  // would only exit an extracted VM.prototype[op] handler function
  // (handlerTable option), not the loop. Keeping the sole `break`
  // trailing (no mid-body break/return) also lets the handlerTable
  // transform lift this body verbatim.
  regs[caller ? regs[caller + 0] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[10044] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(98, {}, undefined, 30);
  this.t(60, "y", "q", undefined); // consumes argument (intended)
  // consumes argument (intended)
  regs[base + dst] = undefined;
};
VMPrototype[14271] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_BOR_4_6_3_5_13_11_1_9_10_7_12_2_0_8 (order: [4,6,3,5,13,11,1,9,10,7,12,2,0,8])
  let _unsortedOperands = [this.t(undefined, null, {}, {}), this.t(undefined, undefined, [], undefined), this.t(undefined, {}, null, undefined), this.t("q", {}, {}, {}), this.t(null, "z", 25, {}), this.t({}, 63, undefined, null), this.t(null, null, 97, {}), this.t(undefined, "x", null, 41), this.t(undefined, 31, [], {}), this.t({}, null, "k", "x"), this.t([], undefined, null, []), this.t(null, {}, {}, []), this.t("k", undefined, [], []), this.t(undefined, 30, 82, [])];
  let _operands = [_unsortedOperands[12], _unsortedOperands[6], _unsortedOperands[11], _unsortedOperands[2], _unsortedOperands[0], _unsortedOperands[3], _unsortedOperands[1], _unsortedOperands[9], _unsortedOperands[13], _unsortedOperands[7], _unsortedOperands[8], _unsortedOperands[5], _unsortedOperands[10], _unsortedOperands[4]];
  // SUB
  var dst = _operands[0];
  var a = regs[base + _operands[1]];
  regs[base + dst] = a - regs[base + _operands[2]];
  // MOVE
  var dst = _operands[3];
  regs[base + dst] = regs[base + _operands[4]];
  // BOR
  var dst = _operands[5];
  var a = regs[base + _operands[6]];
  regs[base + dst] = a | regs[base + _operands[7]];
  // LOAD_GLOBAL
  var dst = _operands[8];
  var globalName = this.x(_operands[10], {}, [], _operands[9], null, {});
  if (!(globalName in this.n)) {
    throw new ReferenceError(`${globalName} is not defined`);
  }
  regs[base + dst] = this.n[globalName];
  // BXOR
  var dst = _operands[11];
  var a = regs[base + _operands[12]];
  regs[base + dst] = a ^ regs[base + _operands[13]];
};
VMPrototype[49610] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t("q", [], undefined, 69);
  regs[base + dst] = typeof regs[base + this.t(undefined, undefined, "z", 60)];
};
VMPrototype[2800] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t({}, 95, [], []);
  var a = regs[base + this.t({}, {}, [], 93)];
  regs[base + dst] = a >>> regs[base + this.t(undefined, {}, 52, 93)];
};
VMPrototype[50489] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(61, "z", [], null);
  regs[base + dst] = +regs[base + this.t(undefined, undefined, "q", undefined)];
};
VMPrototype[1731] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_NEQ_6_2_12_9_4_1_11_3_0_13_5_10_8_14_7 (order: [6,2,12,9,4,1,11,3,0,13,5,10,8,14,7])
  let _unsortedOperands = [this.t(undefined, {}, undefined, "x"), this.t([], "z", "z", undefined), this.t("k", [], "z", 44), this.t(undefined, {}, 78, 81), this.t({}, undefined, "q", {}), this.t(null, {}, 51, null), this.t(23, [], [], {}), this.t(null, [], null, "k"), this.t(undefined, undefined, {}, null), this.t({}, 54, {}, []), this.t(86, 8, {}, "k"), this.t([], [], "y", null), this.t(null, null, {}, "x"), this.t([], 50, undefined, null), this.t(86, 18, 73, null)];
  let _operands = [_unsortedOperands[8], _unsortedOperands[5], _unsortedOperands[1], _unsortedOperands[7], _unsortedOperands[4], _unsortedOperands[10], _unsortedOperands[0], _unsortedOperands[14], _unsortedOperands[12], _unsortedOperands[3], _unsortedOperands[11], _unsortedOperands[6], _unsortedOperands[2], _unsortedOperands[9], _unsortedOperands[13]];
  // LT
  var dst = _operands[0];
  var a = regs[base + _operands[1]];
  regs[base + dst] = a < regs[base + _operands[2]];
  // DIV
  var dst = _operands[3];
  var a = regs[base + _operands[4]];
  regs[base + dst] = a / regs[base + _operands[5]];
  // LOOSE_EQ
  var dst = _operands[6];
  var a = regs[base + _operands[7]];
  regs[base + dst] = a == regs[base + _operands[8]];
  // LOOSE_NEQ
  var dst = _operands[9];
  var a = regs[base + _operands[10]];
  regs[base + dst] = a != regs[base + _operands[11]];
  // NEQ
  var dst = _operands[12];
  var a = regs[base + _operands[13]];
  regs[base + dst] = a !== regs[base + _operands[14]];
};
VMPrototype[27638] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  // JUMP_REG_39 (specialized)
  // Indirect jump: allows VM to jump based on runtime values.
  regs[fp + 4] = regs[base + 39];
};
VMPrototype[45399] = function () {
  debugger;
};
VMPrototype[18422] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t(undefined, [], "y", {});
  regs[base + dst] = regs[base + this.t(null, "x", "y", {})];
};
VMPrototype[35067] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_GLOBAL_6_42_4217145720 (specialized)
  var dst = 6;
  var globalName = this.x(4217145720, "k", 75, 42, "y", []);
  if (!(globalName in this.n)) {
    throw new ReferenceError(`${globalName} is not defined`);
  }
  regs[base + dst] = this.n[globalName];
};
VMPrototype[25425] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // ANTI_SHL_2_0_1_9_4_5_7_6_3_10_8 (order: [2,0,1,9,4,5,7,6,3,10,8])
  let _unsortedOperands = [this.t(undefined, [], 25, undefined), this.t(null, null, undefined, {}), this.t("z", null, {}, undefined), this.t([], 51, null, 29), this.t(undefined, {}, 33, []), this.t(undefined, 14, [], "q"), this.t(null, 49, {}, undefined), this.t(undefined, undefined, undefined, "z"), this.t(null, 25, undefined, null), this.t({}, [], undefined, []), this.t({}, [], null, [])];
  let _operands = [_unsortedOperands[1], _unsortedOperands[2], _unsortedOperands[0], _unsortedOperands[8], _unsortedOperands[4], _unsortedOperands[5], _unsortedOperands[7], _unsortedOperands[6], _unsortedOperands[10], _unsortedOperands[3], _unsortedOperands[9]];
  // MUL
  var dst = _operands[0];
  var a = regs[base + _operands[1]];
  regs[base + dst] = a * regs[base + _operands[2]];
  // SHL
  var dst = _operands[3];
  var a = regs[base + _operands[4]];
  regs[base + dst] = a << regs[base + _operands[5]];
  // LOOSE_NEQ
  var dst = _operands[6];
  var a = regs[base + _operands[7]];
  regs[base + dst] = a != regs[base + _operands[8]];
  // UNARY_POS
  var dst = _operands[9];
  regs[base + dst] = +regs[base + _operands[10]];
};
VMPrototype[27079] = function () {
  var fp = this.ac;
  var regs = this.k;
  regs[fp + 4] = this.t(null, [], null, undefined);
};
VMPrototype[10508] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  // LOAD_INT_40_896046297 (specialized)
  var dst = 40;
  regs[base + dst] = 896046297;
};
VMPrototype[13465] = function () {
  var regs = this.k;
  var base = regs[this.ac + 0];
  var dst = this.t([], [], "x", undefined);
  var a = regs[base + this.t(undefined, "x", null, [])];
  regs[base + dst] = a === regs[base + this.t(undefined, [], [], 11)];
};
VMPrototype[63463] = function () {
  var fp = this.ac;
  var regs = this.k;
  var base = regs[fp + 0];
  var dst = this.t({}, "y", "z", "z");
  regs[base + dst] = regs[fp + 6];
};
var globals = globalThis;
if (typeof window !== "undefined") {
  globals.window = window;
  globals.document = typeof document !== "undefined" ? document : undefined;
}
if (typeof module !== "undefined") {
  globals.module = module;
  globals.exports = typeof exports !== "undefined" ? exports : undefined;
}
var vm = new VM("q", [], globals, CONSTANTS, decodeBytecode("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"));
vm.B(new Closure({
  S: 0,
  ah: 10,
  q: 0
}, {}, "z", {}, null), null // no arguments object / parameter setup for the root frame
, {}, [], 59, undefined, undefined);
