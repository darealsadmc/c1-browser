var CONSTANTS = [/* 0 */"INPUT", /* 1 */0, /* 2 */1, /* 3 */"OUTPUT", /* 4 */undefined, /* 5 */"length", /* 6 */31, /* 7 */"charCodeAt", /* 8 */65521, /* 9 */"", /* 10 */"split", /* 11 */",", /* 12 */"H", /* 13 */2, /* 14 */"e", /* 15 */7];
var BYTECODE = "LyQAAEmfAAAEAAAAIgAAAAEAAAAIAAAAAAAAAAAAAABCEQAASZ8AAAQAAABbAAAAAgAAAAsAAAABAAAAAAAAAAEAAAACAAAAAk0AAPSsAADEpgAA6R0AABeCAADyhQAAOzYAAOK5AAAEAAAAAwAAAAIAAAAGAAAABwAAAM3KAACZQAAA3f0AADn0AAC43gAA8gAAAJ8TAAAAAAAAAQAAAAUAAADXLgAAnxMAAAAAAAAFAAAABQAAAEEHAAD3+wAAaFQAAJ8TAAAAAAAABgAAAAUAAAB+uAAAnxMAAAAAAAAHAAAABQAAAIvdAACLkwAABQAAAAAAAAAHAAAAAQAAAAQAAAAGGAAAnxMAAAAAAAAIAAAABQAAACdAAAAcYwAABgAAAAMAAABU7gAABQAAAAQAAAAGAAAAAgAAAAAAAACp3gAAHGMAAAUAAAAEAAAAk8sAALTKAACfEwAAAAAAAAQAAAAFAAAAhjgAAKQYAABb9wAACAAAAAkAAAAAAAAABAAAAAgAAADsKAAACAAAAAoAAAAAAAAACQAAAAAAAAAIAAAAnxMAAAAAAAALAAAACAAAAIuTAAAKAAAAAAAAAAkAAAABAAAACAAAAFTuAAAFAAAACgAAAAgAAAABAAAAAAAAABxjAAAIAAAABgAAAOwoAAAIAAAABQAAAAAAAAAJAAAABQAAAAgAAAAtJgAAnmgAAOSKAAD+JQAABQAAAAkAAAAGAAAA4rkAAAoAAAAIAAAAAQAAAAkAAAAcYwAACgAAAAcAAACMSQAAcOIAAJ8TAAAAAAAADAAAAAgAAADsTwAAHGMAAAkAAAAEAAAAu+gAAJ8TAAAAAAAADQAAAAgAAACc3AAAnxMAAAAAAAABAAAACAAAAAqiAABHqwAAnxMAAAAAAAAOAAAACAAAAAs8AAAcYwAACQAAAAQAAAA2YgAAnxMAAAAAAAAPAAAACAAAALlOAABkVAAACAAAAAQAAAAJAAAABAAAAAgAAABU7gAACAAAAAYAAAAJAAAAAgAAAAAAAABkVAAACAAAAAYAAAAJAAAABgAAAAgAAABhNAAA00MAAJ8TAAAAAAAABAAAAAgAAAB25AAACAAAAA==";
var MAIN_START_PC = 0;
var MAIN_REG_COUNT = 8;
var ENCODE_BYTECODE = true;
var TIMING_CHECKS = false;
var OP = {
  LOAD_CONST: 41095,
  LOAD_INT: 179,
  LOAD_GLOBAL: 34566,
  LOAD_UPVALUE: 64294,
  LOAD_THIS: 63463,
  MOVE: 18422,
  STORE_GLOBAL: 40163,
  STORE_UPVALUE: 47234,
  GET_PROP: 27905,
  SET_PROP: 65196,
  DELETE_PROP: 29836,
  ADD: 32033,
  SUB: 9105,
  MUL: 26459,
  DIV: 16221,
  MOD: 10124,
  EXP: 32056,
  BAND: 4415,
  BOR: 25861,
  BXOR: 50273,
  SHL: 18734,
  SHR: 12509,
  USHR: 2800,
  LT: 28008,
  GT: 38691,
  LTE: 52342,
  GTE: 19324,
  EQ: 13465,
  NEQ: 43131,
  LOOSE_EQ: 35788,
  LOOSE_NEQ: 49705,
  IN: 12636,
  INSTANCEOF: 47248,
  UNARY_NEG: 29762,
  UNARY_POS: 50489,
  UNARY_NOT: 65177,
  UNARY_BITNOT: 15684,
  TYPEOF: 49610,
  VOID: 10044,
  TYPEOF_SAFE: 21189,
  JUMP: 27079,
  JUMP_IF_FALSE: 16332,
  JUMP_IF_TRUE: 9967,
  CALL: 47586,
  CALL_METHOD: 37771,
  NEW: 8336,
  RETURN: 17344,
  THROW: 3193,
  MAKE_CLOSURE: 40777,
  BUILD_ARRAY: 56739,
  BUILD_OBJECT: 15629,
  DEFINE_GETTER: 64839,
  DEFINE_SETTER: 47074,
  FOR_IN_SETUP: 26364,
  FOR_IN_NEXT: 19816,
  TRY_SETUP: 44381,
  TRY_END: 62431,
  PATCH: 60511,
  DEBUGGER: 45399,
  JUMP_REG: 60219,
  FINALLY_SETUP: 54684
};
var SENTINELS = {
  CALL_SPREAD: 4010809240
};
var SLOTS = {
  THIS: 6,
  CLOSURE: 8,
  HANDLERS: 13,
  REG_BASE: 0,
  PC: 4,
  NOISE_PARAMS: 3,
  FRAME_SIZE: 14,
  NOISE_PC: 10,
  CALLER: 7,
  RET_DST: 5,
  NOISE_ACC: 1,
  NOISE_ARGS: 11
};
var HEADER_SIZE = 15;
var FRAME_START = 2;
function base64ToBytes(s) {
  return typeof Buffer !== "undefined" ? Buffer.from(s, "base64") : Uint8Array.from(atob(s), function (c) {
    return c.charCodeAt(0);
  });
}
function decodeBytecode(s) {
  if (!ENCODE_BYTECODE) return s;
  var b = base64ToBytes(s);
  // Each slot is a u32 stored as 4 little-endian bytes.
  var r = new Uint32Array(b.length / 4);
  for (var i = 0; i < r.length; i++) r[i] = (b[i * 4] | b[i * 4 + 1] << 8 | b[i * 4 + 2] << 16 | b[i * 4 + 3] << 24) >>> 0;
  return r;
}

// Closure map
// Maps shell functions -> inner Closure so the VM can fast-path instead of going through a sub-VM on internal calls.
// A WeakMap is used over a Symbol to prevent leaking information to debuggers
var CLOSURE_MAP = new WeakMap();

// Upvalue (Lua style)
// While the outer frame is alive: reads/writes go to vm._regs[_absSlot].
// After the outer frame returns (closed): reads/writes hit this._value.
// (_absSlot is an absolute index into the flat slot array, so it stays valid
// no matter where the owning frame's block sits.)
function Upvalue(regs, absSlot) {
  this._regs = regs; // shared reference to VM._regs flat array
  this._absSlot = absSlot; // absolute index; stable as long as frame is alive
  this._closed = false;
  this._value = undefined;
}
Upvalue.prototype._read = function () {
  return this._closed ? this._value : this._regs[this._absSlot];
};
Upvalue.prototype._write = function (v) {
  if (this._closed) this._value = v;else this._regs[this._absSlot] = v;
};
Upvalue.prototype._close = function () {
  this._value = this._regs[this._absSlot];
  this._closed = true;
};

// Closure & Frame
function Closure(fn) {
  this.fn = fn;
  this.upvalues = [];
  this.prototype = {}; // <- default prototype object for `new`
}

// VM
// There is no Frame object and no frame stack. A frame is a block of slots in
// the flat array `_regs`: HEADER_SIZE header slots (see utils/frame-layout.ts) followed
// by the frame's registers. `_f` — the only piece of live execution state the VM
// object exposes — is the current frame's base offset, and each frame's CALLER
// slot points at the one that called it, so the call stack is an implicit linked
// list with nothing to enumerate.
function VM(bytecode, constants, globals) {
  this.bytecode = bytecode;
  this.constants = constants;
  this.globals = globals;
  // Open upvalues, keyed by absolute slot; created on the first capture so a
  // closure-free program never allocates it. See captureUpvalue().
  this._openUpvalues = null;

  // Flat slot array (Lua-style register file, with the frame headers folded in).
  // _regsTop is the next free slot (= base of the hypothetical next frame).
  // On CALL:   newBase = _regsTop; _regsTop += HEADER_SIZE + fn.regCount
  // On RETURN: _regsTop = <returning frame's base>   (pop the whole block)
  // Slot 0 is never part of a frame: it holds the value run() hands back, and
  // doubles as the "no frame" sentinel for _f / CALLER.
  this._regs = [];
  this._regsTop = FRAME_START;
  this._f = 0;
}

// Consume the next slot from the flat bytecode stream and advance the PC.
// Called by opcode handlers to read each of their operands in order.
// The PC is a header slot, so no object anywhere holds a property containing it.
VM.prototype._operand = function () {
  return this.bytecode[this._regs[this._f + SLOTS.PC]++];
};

// Push a new frame block on top of the slot array and make it current.
// retDst encodes the caller's destination register as (reg << 1), with bit 0 set
// for a constructor call (`new`) — RETURN uses it to decide whether to hand back
// the THIS slot instead of the returned value.
// args === null skips parameter setup (used for the root frame).
VM.prototype._pushFrame = function (closure, args, thisVal, retDst) {
  var fn = closure.fn;
  var regs = this._regs;
  var fp = this._regsTop;
  var size = HEADER_SIZE + fn.regCount;
  var end = fp + size;
  while (regs.length < end) regs.push(undefined);
  for (var i = fp; i < end; i++) regs[i] = undefined;
  var base = fp + HEADER_SIZE;
  regs[fp + SLOTS.PC] = fn.startPc;
  regs[fp + SLOTS.CALLER] = this._f;
  regs[fp + SLOTS.RET_DST] = retDst;
  regs[fp + SLOTS.THIS] = thisVal;
  regs[fp + SLOTS.CLOSURE] = closure;
  regs[fp + SLOTS.FRAME_SIZE] = size;
  regs[fp + SLOTS.REG_BASE] = base;

  // Seeds for the decoy header slots this build happens to have (see utils/frame-layout.ts)
  /* @NOISE */
  if (typeof SLOTS.NOISE_END === "number") regs[fp + SLOTS.NOISE_END] = end;
  if (typeof SLOTS.NOISE_PARAMS === "number") regs[fp + SLOTS.NOISE_PARAMS] = fn.paramCount;
  if (typeof SLOTS.NOISE_ARGS === "number") regs[fp + SLOTS.NOISE_ARGS] = args;
  if (typeof SLOTS.NOISE_PC === "number") regs[fp + SLOTS.NOISE_PC] = fn.startPc;
  if (typeof SLOTS.NOISE_COUNTER === "number") regs[fp + SLOTS.NOISE_COUNTER] = 0;
  this._regsTop = end;
  if (args) {
    if (fn.hasRest) {
      var restSlot = fn.paramCount - 1;
      for (var p = 0; p < restSlot; p++) regs[base + p] = p < args.length ? args[p] : undefined;
      regs[base + restSlot] = args.slice(restSlot);
    } else {
      for (var a = 0; a < args.length && a < fn.regCount; a++) regs[base + a] = args[a];
    }
    if (fn.paramCount < fn.regCount) regs[base + fn.paramCount] = args;
  }
  this._f = fp;
};
VM.prototype.captureUpvalue = function (fp, slot) {
  // Dedup by absolute slot — two closures capturing the same local share one
  // Upvalue. _openUpvalues is keyed BY absolute slot rather than being a list of
  // live captures, so this is a direct lookup instead of a scan, and closing a
  // frame's captures costs a walk of that frame's own window (below) instead of
  // a filter over every capture in the program. Entries are removed on close, so
  // anything found here is open by construction.
  var absSlot = this._regs[fp + SLOTS.REG_BASE] + slot;
  var uvs = this._openUpvalues || (this._openUpvalues = []);
  return uvs[absSlot] || (uvs[absSlot] = new Upvalue(this._regs, absSlot));
};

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
VM.prototype._constant = function (idxIn, keyIn) {
  var idx = idxIn ?? this._operand();
  var key = keyIn ?? this._operand();
  var v = this.constants[idx];
  if (!key) return v;
  if (typeof v === "number") return v ^ key;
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
  return out;
};
VM.prototype._closeUpvaluesFor = function (fp) {
  // Called on RETURN — close every upvalue captured from this frame's register
  // window [REG_BASE, end of the frame block) and free its table entry, so a
  // later frame reusing those slots starts with no captures.
  var uvs = this._openUpvalues;
  if (!uvs) return; // nothing in this program ever captured a local
  var regs = this._regs;
  var hi = fp + regs[fp + SLOTS.FRAME_SIZE];
  for (var i = regs[fp + SLOTS.REG_BASE]; i < hi; i++) {
    var uv = uvs[i];
    if (uv) {
      uv._close();
      uvs[i] = undefined;
    }
  }
};

// Executes `closure` to completion and returns its return value.
// The root frame's CALLER slot is 0 (the sentinel), so its RETURN parks the
// value in slot 0 and clears _f, which stops the loop below.
VM.prototype.run = function (closure, thisVal, args) {
  var now = () => {
    return performance.now();
  };
  var lastTime = now();
  this._pushFrame(closure, args, thisVal, 0);
  while (true) {
    var fp = this._f;
    var regs = this._regs;
    var bc = this.bytecode;
    var pc = regs[fp + SLOTS.PC];
    if (pc >= bc.length) break;
    regs[fp + SLOTS.PC] = pc + 1;
    var op = this.bytecode[pc];
    // var opcode = this.bytecode[pc];
    // console.log(`[run] pc=${pc}, opcode=${opcode}, name=${Object.keys(OP).find((key) => OP[key] === opcode)}`);

    // Churn the decoy header slots so the real PC isn't the only slot moving
    /* @NOISE */
    if (typeof SLOTS.NOISE_PC === "number") regs[fp + SLOTS.NOISE_PC] = (regs[fp + SLOTS.NOISE_PC] + 1) % bc.length;
    if (typeof SLOTS.NOISE_COUNTER === "number") regs[fp + SLOTS.NOISE_COUNTER]++;
    if (typeof SLOTS.NOISE_MIRROR === "number") regs[fp + SLOTS.NOISE_MIRROR] = op;
    if (typeof SLOTS.NOISE_ACC === "number") regs[fp + SLOTS.NOISE_ACC] = regs[fp + SLOTS.NOISE_ACC] ^ pc | 0;

    // Debugging protection: Detects debugger by checking for >1s pauses which can only happen from debugger; or extremely slow sync tasks
    if (TIMING_CHECKS) {
      var currentTime = now();
      var isTamper = currentTime - lastTime > TIMING_CHECKS;
      lastTime = currentTime;
      if (isTamper) {
        // Poison the bytecode
        for (var i = 0; i < this.bytecode.length; i++) this.bytecode[i] = 0;
        // Break the current state
        for (var i2 = fp; i2 < this._regsTop; i2++) this._regs[i2] = undefined;
        op = OP.JUMP;
        regs[fp + SLOTS.PC] = this.bytecode.length; // jump past end to halt
      }
    }
    try {
      var base = regs[fp + SLOTS.REG_BASE];

      /* @SWITCH */
      this[op]();
    } catch (err) {
      // Exception handler unwinding
      // Walk the CALLER chain from the current frame until we find one holding an open exception handler (TRY_SETUP without a matching TRY_END).
      // For every frame we abandon along the way, close its captured upvalues and release its block.
      var handledFrame = 0;
      var searchFrame = this._f;
      while (searchFrame) {
        var handlers = regs[searchFrame + SLOTS.HANDLERS];
        if (handlers && handlers.length > 0) {
          handledFrame = searchFrame;
          break;
        }
        // No handler in this frame — abandon it and walk up.
        this._closeUpvaluesFor(searchFrame);
        this._regsTop = searchFrame;
        searchFrame = regs[searchFrame + SLOTS.CALLER];
        this._f = searchFrame;
      }
      if (!handledFrame) throw err; // if there's no handler, propagate back to host

      var h = regs[handledFrame + SLOTS.HANDLERS].pop();
      var hBase = regs[handledFrame + SLOTS.REG_BASE];
      if (h.exceptionReg !== undefined) {
        // catch region — deliver the exception to the catch binding and run it.
        regs[hBase + h.exceptionReg] = err;
        regs[handledFrame + SLOTS.PC] = h.handlerPc;
      } else {
        // finally region: run the finalizer with the exception pending, then
        // resume at its throw pad (which re-raises and continues unwinding).
        regs[hBase + h.contReg] = h.throwPad;
        regs[hBase + h.payloadReg] = err;
        regs[handledFrame + SLOTS.PC] = h.finallyPc;
      }
      // Walking the chain already released every frame pushed inside the
      // protected region; the handling frame is now the top of the stack again.
      this._regsTop = handledFrame + regs[handledFrame + SLOTS.FRAME_SIZE];
      this._f = handledFrame;
    }

    // RETURN of the root frame cleared _f — stop the loop and hand the value
    // back to run()'s caller (host code, or the sub-VM shell) from slot 0.
    if (!this._f) return this._regs[0];
  }
};

/* @BOOT */ // <- This comment can't be removed!
var VMPrototype = VM.prototype;
VMPrototype[OP.JUMP_IF_FALSE] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  var src = this._operand();
  var target = this._operand();
  if (!regs[base + src]) regs[fp + SLOTS.PC] = target;
};
VMPrototype[OP.TYPEOF] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  regs[base + dst] = typeof regs[base + this._operand()];
};
VMPrototype[9726] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // ALIAS_GET_PROP_1_0_2 (order: [1,0,2])
  let _unsortedOperands = [this._operand(), this._operand(), this._operand()];
  let _operands = [_unsortedOperands[1], _unsortedOperands[0], _unsortedOperands[2]];
  // dst = regs[obj][regs[key]]
  var dst = _operands[0];
  var obj = regs[base + _operands[1]];
  var key = regs[base + _operands[2]];
  regs[base + dst] = obj[key];
};
VMPrototype[OP.JUMP_REG] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // Indirect jump: allows VM to jump based on runtime values.
  regs[fp + SLOTS.PC] = regs[base + this._operand()];
};
VMPrototype[21608] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // JUMP_IF_FALSE_5_85 (specialized)
  var src = 5;
  var target = 85;
  if (!regs[base + src]) regs[fp + SLOTS.PC] = target;
};
VMPrototype[17363] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // RETURN_4 (specialized)
  var retVal = regs[base + 4];
  this._closeUpvaluesFor(fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + SLOTS.CALLER];
  var retDst = regs[fp + SLOTS.RET_DST];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + SLOTS.THIS];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + SLOTS.FRAME_SIZE];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this._regsTop = fp;
  this._f = caller;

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
  regs[caller ? regs[caller + SLOTS.REG_BASE] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[OP.EQ] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a === regs[base + this._operand()];
};
VMPrototype[OP.LOAD_UPVALUE] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  var dst = this._operand();
  regs[base + dst] = regs[fp + SLOTS.CLOSURE].upvalues[this._operand()]._read();
};
VMPrototype[OP.PATCH] = function () {
  // destPc, sliceStart, sliceEnd, key
  var destPc = this._operand();
  var sliceStart = this._operand();
  var sliceEnd = this._operand();
  var pk = this._operand() ^ destPc | 0;
  for (var pi = sliceStart; pi < sliceEnd; pi++) {
    pk = pk + 0x9e3779b9 | 0;
    // >>> 0: a negative slot would never match a case in the switch.
    this.bytecode[destPc + (pi - sliceStart)] = (this.bytecode[pi] ^ (pk ^ pk >>> 13)) >>> 0;
  }
};
VMPrototype[61012] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // MOVE,LOAD_CONST (macro)
  // MOVE
  var dst = this._operand();
  regs[base + dst] = regs[base + this._operand()];
  // LOAD_CONST
  var dst = this._operand();
  regs[base + dst] = this._constant();
};
VMPrototype[51917] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // STORE_GLOBAL_3_0_4 (specialized)
  // globals[globalName] = regs[src]
  this.globals[this._constant(3, 0)] = regs[base + 4];
};
VMPrototype[OP.BUILD_OBJECT] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // dst, pairCount, [keyReg, valReg, ...]
  var dst = this._operand();
  var pairCount = this._operand();
  var o = {};
  for (var i = 0; i < pairCount; i++) {
    var key = regs[base + this._operand()];
    var val = regs[base + this._operand()];
    o[key] = val;
  }
  regs[base + dst] = o;
};
VMPrototype[OP.SET_PROP] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // regs[obj][regs[key]] = regs[val]
  var obj = regs[base + this._operand()];
  var key = regs[base + this._operand()];
  var val = regs[base + this._operand()];
  // Reflect.set performs [[Set]] without throwing on failure (non-strict mode behavior)
  // Reflect.set performs [[Set]] without throwing on failure (non-strict mode behavior)
  Reflect.set(obj, key, val);
};
VMPrototype[15371] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // ADD_9_4_8 (specialized)
  var dst = 9;
  var a = regs[base + 4];
  regs[base + dst] = a + regs[base + 8];
};
VMPrototype[OP.VOID] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  this._operand(); // consumes argument (intended)
  // consumes argument (intended)
  regs[base + dst] = undefined;
};
VMPrototype[OP.MOD] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a % regs[base + this._operand()];
};
VMPrototype[13409] = function () {
  var fp = this._f;
  var regs = this._regs;
  // JUMP_124 (specialized)
  regs[fp + SLOTS.PC] = 124;
};
VMPrototype[OP.CALL] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // dst, calleeReg, argc, [argReg...]  (argc=-1 means next operand is spread-args array reg)
  var dst = this._operand();
  var callee = regs[base + this._operand()];
  var argc = this._operand();
  var args;
  if (argc === SENTINELS.CALL_SPREAD) {
    args = regs[base + this._operand()];
  } else {
    args = new Array(argc);
    for (var i = 0; i < argc; i++) args[i] = regs[base + this._operand()];
  }
  var closure = callee && CLOSURE_MAP.get(callee);
  if (closure) {
    this._pushFrame(closure, args, this.globals, dst << 1);
  } else {
    regs[base + dst] = callee.apply(null, args);
  }
};
VMPrototype[OP.USHR] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a >>> regs[base + this._operand()];
};
VMPrototype[56715] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // GET_PROP_7_0_5 (specialized)
  // dst = regs[obj][regs[key]]
  var dst = 7;
  var obj = regs[base + 0];
  var key = regs[base + 5];
  regs[base + dst] = obj[key];
};
VMPrototype[21604] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // ADD,MOVE (macro)
  // ADD
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a + regs[base + this._operand()];
  // MOVE
  var dst = this._operand();
  regs[base + dst] = regs[base + this._operand()];
};
VMPrototype[42692] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // LOAD_CONST_5_1_0 (specialized)
  var dst = 5;
  regs[base + dst] = this._constant(1, 0);
};
VMPrototype[OP.FOR_IN_SETUP] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // dst, src — build iterator object from enumerable keys of regs[src]
  var dst = this._operand();
  var obj = regs[base + this._operand()];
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
    _keys: keys,
    i: 0
  };
};
VMPrototype[64989] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // RETURN_4 (specialized)
  var retVal = regs[base + 4];
  this._closeUpvaluesFor(fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + SLOTS.CALLER];
  var retDst = regs[fp + SLOTS.RET_DST];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + SLOTS.THIS];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + SLOTS.FRAME_SIZE];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this._regsTop = fp;
  this._f = caller;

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
  regs[caller ? regs[caller + SLOTS.REG_BASE] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[OP.SHR] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a >> regs[base + this._operand()];
};
VMPrototype[OP.LTE] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a <= regs[base + this._operand()];
};
VMPrototype[OP.MUL] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a * regs[base + this._operand()];
};
VMPrototype[OP.FOR_IN_NEXT] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // dst, iterReg, exitTarget
  // Advances iterator; writes next key to dst, or jumps to exitTarget when done.
  var dst = this._operand();
  var iter = regs[base + this._operand()];
  var exitTarget = this._operand();
  if (iter.i >= iter._keys.length) {
    regs[fp + SLOTS.PC] = exitTarget;
  } else {
    regs[base + dst] = iter._keys[iter.i++];
  }
};
VMPrototype[OP.CALL_METHOD] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // dst, receiverReg, calleeReg, argc, [argReg...]  (argc=SENTINELS.CALL_SPREAD means spread-args array reg)
  var dst = this._operand();
  var receiver = regs[base + this._operand()];
  var callee = regs[base + this._operand()];
  var argc = this._operand();
  var args;
  if (argc === SENTINELS.CALL_SPREAD) {
    args = regs[base + this._operand()];
  } else {
    args = new Array(argc);
    for (var i = 0; i < argc; i++) args[i] = regs[base + this._operand()];
  }
  var closure = callee && CLOSURE_MAP.get(callee);
  if (closure) {
    this._pushFrame(closure, args, receiver, dst << 1);
  } else {
    regs[base + dst] = callee.apply(receiver, args);
  }
};
VMPrototype[57968] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // JUMP_IF_FALSE_8_157 (specialized)
  var src = 8;
  var target = 157;
  if (!regs[base + src]) regs[fp + SLOTS.PC] = target;
};
VMPrototype[OP.DEFINE_GETTER] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // obj, key, fn
  var obj = regs[base + this._operand()];
  var key = regs[base + this._operand()];
  var getterFn = regs[base + this._operand()];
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
VMPrototype[OP.MOVE] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  regs[base + dst] = regs[base + this._operand()];
};
VMPrototype[47230] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // MUL_6_3_5 (specialized)
  var dst = 6;
  var a = regs[base + 3];
  regs[base + dst] = a * regs[base + 5];
};
VMPrototype[OP.UNARY_POS] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  regs[base + dst] = +regs[base + this._operand()];
};
VMPrototype[20153] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // BAND_9_7_8 (specialized)
  var dst = 9;
  var a = regs[base + 7];
  regs[base + dst] = a & regs[base + 8];
};
VMPrototype[43847] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // JUMP_IF_FALSE_10_177 (specialized)
  var src = 10;
  var target = 177;
  if (!regs[base + src]) regs[fp + SLOTS.PC] = target;
};
VMPrototype[63323] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // LOAD_CONST,MOVE (macro)
  // LOAD_CONST
  var dst = this._operand();
  regs[base + dst] = this._constant();
  // MOVE
  var dst = this._operand();
  regs[base + dst] = regs[base + this._operand()];
};
VMPrototype[OP.NEW] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // dst, calleeReg, argc, [argReg...]  (argc=SENTINELS.CALL_SPREAD means spread-args array reg)
  var dst = this._operand();
  var callee = regs[base + this._operand()];
  var argc = this._operand();
  var args;
  if (argc === SENTINELS.CALL_SPREAD) {
    args = regs[base + this._operand()];
  } else {
    args = new Array(argc);
    for (var i = 0; i < argc; i++) args[i] = regs[base + this._operand()];
  }
  var closure = callee && CLOSURE_MAP.get(callee);
  if (closure) {
    // The new object doubles as the frame's THIS; bit 0 of RET_DST marks
    // the frame as a constructor call so RETURN can fall back to it.
    this._pushFrame(closure, args, Object.create(closure.prototype || null), dst << 1 | 1);
  } else {
    // Reflect.construct is required - Object.create+apply does NOT set
    // internal slots ([[NumberData]], [[StringData]], etc.) for built-ins.
    regs[base + dst] = Reflect.construct(callee, args);
  }
};
VMPrototype[1857] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // GET_PROP_6_0_5 (specialized)
  // dst = regs[obj][regs[key]]
  var dst = 6;
  var obj = regs[base + 0];
  var key = regs[base + 5];
  regs[base + dst] = obj[key];
};
VMPrototype[13883] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // GET_PROP_7_4_5 (specialized)
  // dst = regs[obj][regs[key]]
  var dst = 7;
  var obj = regs[base + 4];
  var key = regs[base + 5];
  regs[base + dst] = obj[key];
};
VMPrototype[19714] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // MOVE_3_4 (specialized)
  var dst = 3;
  regs[base + dst] = regs[base + 4];
};
VMPrototype[26782] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // JUMP_IF_FALSE_8_201 (specialized)
  var src = 8;
  var target = 201;
  if (!regs[base + src]) regs[fp + SLOTS.PC] = target;
};
VMPrototype[44276] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // LOAD_GLOBAL_4_0_0 (specialized)
  var dst = 4;
  var globalName = this._constant(0, 0);
  if (!(globalName in this.globals)) {
    throw new ReferenceError(`${globalName} is not defined`);
  }
  regs[base + dst] = this.globals[globalName];
};
VMPrototype[OP.LT] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a < regs[base + this._operand()];
};
VMPrototype[14470] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // RETURN_5 (specialized)
  var retVal = regs[base + 5];
  this._closeUpvaluesFor(fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + SLOTS.CALLER];
  var retDst = regs[fp + SLOTS.RET_DST];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + SLOTS.THIS];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + SLOTS.FRAME_SIZE];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this._regsTop = fp;
  this._f = caller;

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
  regs[caller ? regs[caller + SLOTS.REG_BASE] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[51892] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // RETURN_3 (specialized)
  var retVal = regs[base + 3];
  this._closeUpvaluesFor(fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + SLOTS.CALLER];
  var retDst = regs[fp + SLOTS.RET_DST];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + SLOTS.THIS];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + SLOTS.FRAME_SIZE];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this._regsTop = fp;
  this._f = caller;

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
  regs[caller ? regs[caller + SLOTS.REG_BASE] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[9263] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // LOAD_THIS_1 (specialized)
  var dst = 1;
  regs[base + dst] = regs[fp + SLOTS.THIS];
};
VMPrototype[OP.TYPEOF_SAFE] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // regs[dst] = typeof window[name]
  // Never throws ReferenceError, instead returns undefined for undeclared variables
  var dst = this._operand();
  var name = this._constant();
  var val = Object.prototype.hasOwnProperty.call(this.globals, name) ? this.globals[name] : undefined;
  regs[base + dst] = typeof val;
};
VMPrototype[OP.DIV] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a / regs[base + this._operand()];
};
VMPrototype[OP.LOAD_GLOBAL] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var globalName = this._constant();
  if (!(globalName in this.globals)) {
    throw new ReferenceError(`${globalName} is not defined`);
  }
  regs[base + dst] = this.globals[globalName];
};
VMPrototype[OP.UNARY_NEG] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  regs[base + dst] = -regs[base + this._operand()];
};
VMPrototype[OP.DELETE_PROP] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // regs[dst] = delete regs[obj][regs[key]]
  // The delete operator returns true if successful which is most cases
  var dst = this._operand();
  var obj = regs[base + this._operand()];
  var key = regs[base + this._operand()];
  regs[base + dst] = delete obj[key];
};
VMPrototype[OP.BUILD_ARRAY] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // dst, count, [elemReg...]
  var dst = this._operand();
  var count = this._operand();
  var elems = new Array(count);
  for (var i = 0; i < count; i++) elems[i] = regs[base + this._operand()];
  regs[base + dst] = elems;
};
VMPrototype[11991] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // MOVE_4_5 (specialized)
  var dst = 4;
  regs[base + dst] = regs[base + 5];
};
VMPrototype[OP.JUMP_IF_TRUE] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // || short-circuit: if truthy, jump over RHS.
  var src = this._operand();
  var target = this._operand();
  if (regs[base + src]) regs[fp + SLOTS.PC] = target;
};
VMPrototype[OP.BAND] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a & regs[base + this._operand()];
};
VMPrototype[56476] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // MOD_9_7_8 (specialized)
  var dst = 9;
  var a = regs[base + 7];
  regs[base + dst] = a % regs[base + 8];
};
VMPrototype[OP.SHL] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a << regs[base + this._operand()];
};
VMPrototype[OP.LOOSE_NEQ] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a != regs[base + this._operand()];
};
VMPrototype[16537] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // LOAD_CONST_4_4_0 (specialized)
  var dst = 4;
  regs[base + dst] = this._constant(4, 0);
};
VMPrototype[OP.LOAD_INT] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  regs[base + dst] = this._operand();
};
VMPrototype[59579] = function () {
  var fp = this._f;
  var regs = this._regs;
  // JUMP_188 (specialized)
  regs[fp + SLOTS.PC] = 188;
};
VMPrototype[58486] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // ALIAS_RETURN_0 (order: [0])
  let _unsortedOperands = [this._operand()];
  let _operands = [_unsortedOperands[0]];
  var retVal = regs[base + _operands[0]];
  this._closeUpvaluesFor(fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + SLOTS.CALLER];
  var retDst = regs[fp + SLOTS.RET_DST];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + SLOTS.THIS];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + SLOTS.FRAME_SIZE];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this._regsTop = fp;
  this._f = caller;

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
  regs[caller ? regs[caller + SLOTS.REG_BASE] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[OP.RETURN] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  var retVal = regs[base + this._operand()];
  this._closeUpvaluesFor(fp); // must happen before frame is abandoned

  // must happen before frame is abandoned

  var caller = regs[fp + SLOTS.CALLER];
  var retDst = regs[fp + SLOTS.RET_DST];

  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  // NewExpression: When invoking from the 'new' keyword, the newly constructed object is returned instead (if the original function doesn't return an object)
  if (retDst & 1 && (typeof retVal !== "object" || retVal === null)) retVal = regs[fp + SLOTS.THIS];

  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  // Zero out the callee's whole block (header included) to limit
  // exposing runtime values, then hand the slots back.
  var hi = fp + regs[fp + SLOTS.FRAME_SIZE];
  for (var i = fp; i < hi; i++) regs[i] = undefined;
  this._regsTop = fp;
  this._f = caller;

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
  regs[caller ? regs[caller + SLOTS.REG_BASE] + (retDst >> 1) : 0] = retVal;
};
VMPrototype[OP.DEFINE_SETTER] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // obj, key, fn
  var obj = regs[base + this._operand()];
  var key = regs[base + this._operand()];
  var setterFn = regs[base + this._operand()];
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
VMPrototype[25142] = function () {
  var fp = this._f;
  var regs = this._regs;
  // JUMP_188 (specialized)
  regs[fp + SLOTS.PC] = 188;
};
VMPrototype[4418] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // MOVE_2_4 (specialized)
  var dst = 2;
  regs[base + dst] = regs[base + 4];
};
VMPrototype[18828] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // GT_8_7_1 (specialized)
  var dst = 8;
  var a = regs[base + 7];
  regs[base + dst] = a > regs[base + 1];
};
VMPrototype[OP.UNARY_NOT] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  regs[base + dst] = !regs[base + this._operand()];
};
VMPrototype[OP.THROW] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  throw regs[base + this._operand()];
};
VMPrototype[OP.INSTANCEOF] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // regs[dst] = regs[obj] instanceof regs[ctor]
  // Since VM closures are wrapped in native function shells (MAKE_CLOSURE), the native operator works
  var dst = this._operand();
  var obj = regs[base + this._operand()];
  regs[base + dst] = obj instanceof regs[base + this._operand()];
};
VMPrototype[OP.LOAD_CONST] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  regs[base + dst] = this._constant();
};
VMPrototype[9773] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // LT_8_6_9 (specialized)
  var dst = 8;
  var a = regs[base + 6];
  regs[base + dst] = a < regs[base + 9];
};
VMPrototype[16423] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // MOD_6_7_5 (specialized)
  var dst = 6;
  var a = regs[base + 7];
  regs[base + dst] = a % regs[base + 5];
};
VMPrototype[52115] = function () {
  var fp = this._f;
  var regs = this._regs;
  // JUMP_42 (specialized)
  regs[fp + SLOTS.PC] = 42;
};
VMPrototype[10476] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // LOAD_CONST,GET_PROP (macro)
  // LOAD_CONST
  var dst = this._operand();
  regs[base + dst] = this._constant();
  // GET_PROP
  // dst = regs[obj][regs[key]]
  var dst = this._operand();
  var obj = regs[base + this._operand()];
  var key = regs[base + this._operand()];
  regs[base + dst] = obj[key];
};
VMPrototype[OP.JUMP] = function () {
  var fp = this._f;
  var regs = this._regs;
  regs[fp + SLOTS.PC] = this._operand();
};
VMPrototype[20460] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // ADD_9_4_8 (specialized)
  var dst = 9;
  var a = regs[base + 4];
  regs[base + dst] = a + regs[base + 8];
};
VMPrototype[OP.GT] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a > regs[base + this._operand()];
};
VMPrototype[OP.NEQ] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a !== regs[base + this._operand()];
};
VMPrototype[OP.SUB] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a - regs[base + this._operand()];
};
VMPrototype[25372] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // ALIAS_MOVE_1_0 (order: [1,0])
  let _unsortedOperands = [this._operand(), this._operand()];
  let _operands = [_unsortedOperands[1], _unsortedOperands[0]];
  var dst = _operands[0];
  regs[base + dst] = regs[base + _operands[1]];
};
VMPrototype[33303] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // LOAD_GLOBAL_4_0_0 (specialized)
  var dst = 4;
  var globalName = this._constant(0, 0);
  if (!(globalName in this.globals)) {
    throw new ReferenceError(`${globalName} is not defined`);
  }
  regs[base + dst] = this.globals[globalName];
};
VMPrototype[OP.DEBUGGER] = function () {
  debugger;
};
VMPrototype[OP.GET_PROP] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // dst = regs[obj][regs[key]]
  var dst = this._operand();
  var obj = regs[base + this._operand()];
  var key = regs[base + this._operand()];
  regs[base + dst] = obj[key];
};
VMPrototype[OP.EXP] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // Math.pow instead of `**`
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = Math.pow(a, regs[base + this._operand()]);
};
VMPrototype[OP.FINALLY_SETUP] = function () {
  var fp = this._f;
  var regs = this._regs;
  // finallyPc, contReg, payloadReg, throwPad
  // Arm a finalizer for the current region.  Unlike a catch record this
  // carries no exceptionReg; instead the continuation register (contReg)
  // receives the resume PC and payloadReg carries the in-flight value.
  var hs = regs[fp + SLOTS.HANDLERS];
  if (!hs) regs[fp + SLOTS.HANDLERS] = hs = [];
  hs.push({
    finallyPc: this._operand(),
    contReg: this._operand(),
    payloadReg: this._operand(),
    throwPad: this._operand()
  });
};
VMPrototype[OP.STORE_GLOBAL] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // globals[globalName] = regs[src]
  this.globals[this._constant()] = regs[base + this._operand()];
};
VMPrototype[OP.TRY_SETUP] = function () {
  var fp = this._f;
  var regs = this._regs;
  // handlerPc, exceptionReg — push exception handler record onto current
  // frame. The handler stack lives in a header slot and is created on
  // first use, so frames that never try/catch carry nothing.
  var hs = regs[fp + SLOTS.HANDLERS];
  if (!hs) regs[fp + SLOTS.HANDLERS] = hs = [];
  hs.push({
    handlerPc: this._operand(),
    exceptionReg: this._operand()
  });
};
VMPrototype[OP.BXOR] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a ^ regs[base + this._operand()];
};
VMPrototype[57001] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // ADD_5_4_6 (specialized)
  var dst = 5;
  var a = regs[base + 4];
  regs[base + dst] = a + regs[base + 6];
};
VMPrototype[OP.MAKE_CLOSURE] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // dst, startPc, paramCount, regCount, uvCount, hasRest, [isLocal, idx, ...]
  var dst = this._operand();
  var startPc = this._operand();
  var paramCount = this._operand();
  var regCount = this._operand();
  var uvCount = this._operand();
  var hasRest = this._operand(); // 1 if last param is a rest element

  // 1 if last param is a rest element

  var uvDescs = new Array(uvCount);
  for (var i = 0; i < uvCount; i++) {
    var isLocalRaw = this._operand();
    var uvIndex = this._operand();
    uvDescs[i] = {
      isLocal: isLocalRaw,
      _index: uvIndex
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
    paramCount: paramCount,
    regCount: regCount,
    startPc: startPc,
    hasRest: hasRest
  };
  var closure = new Closure(fn);
  for (var i = 0; i < uvDescs.length; i++) {
    var uvd = uvDescs[i];
    if (uvd.isLocal) {
      closure.upvalues.push(this.captureUpvalue(fp, uvd._index));
    } else {
      closure.upvalues.push(regs[fp + SLOTS.CLOSURE].upvalues[uvd._index]);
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
      return new VM(self.bytecode, self.constants, self.globals).run(c, this == null ? self.globals : this, Array.prototype.slice.call(arguments));
    };
  }(closure);
  CLOSURE_MAP.set(shell, closure);
  shell.prototype = closure.prototype; // unified prototype for new/instanceof
  // unified prototype for new/instanceof
  regs[base + dst] = shell;
};
VMPrototype[6308] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // LOAD_THIS_3 (specialized)
  var dst = 3;
  regs[base + dst] = regs[fp + SLOTS.THIS];
};
VMPrototype[OP.IN] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a in regs[base + this._operand()];
};
VMPrototype[OP.TRY_END] = function () {
  var fp = this._f;
  var regs = this._regs;
  // Normal exit from a try block — disarm the top handler record
  // (works for both catch and finally regions; they share the stack).
  regs[fp + SLOTS.HANDLERS].pop();
};
VMPrototype[OP.UNARY_BITNOT] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  regs[base + dst] = ~regs[base + this._operand()];
};
VMPrototype[OP.ADD] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a + regs[base + this._operand()];
};
VMPrototype[OP.LOAD_THIS] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  var dst = this._operand();
  regs[base + dst] = regs[fp + SLOTS.THIS];
};
VMPrototype[35556] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // LOAD_UPVALUE_8_0 (specialized)
  var dst = 8;
  regs[base + dst] = regs[fp + SLOTS.CLOSURE].upvalues[0]._read();
};
VMPrototype[242] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // MOVE_3_5 (specialized)
  var dst = 3;
  regs[base + dst] = regs[base + 5];
};
VMPrototype[6150] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // ADD_7_6_5 (specialized)
  var dst = 7;
  var a = regs[base + 6];
  regs[base + dst] = a + regs[base + 5];
};
VMPrototype[OP.GTE] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a >= regs[base + this._operand()];
};
VMPrototype[5023] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // ALIAS_LOAD_CONST_2_1_0 (order: [2,1,0])
  let _unsortedOperands = [this._operand(), this._operand(), this._operand()];
  let _operands = [_unsortedOperands[2], _unsortedOperands[1], _unsortedOperands[0]];
  var dst = _operands[0];
  regs[base + dst] = this._constant(_operands[1], _operands[2]);
};
VMPrototype[OP.STORE_UPVALUE] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  var uvIdx = this._operand();
  regs[fp + SLOTS.CLOSURE].upvalues[uvIdx]._write(regs[base + this._operand()]);
};
VMPrototype[64503] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // LT_5_4_6 (specialized)
  var dst = 5;
  var a = regs[base + 4];
  regs[base + dst] = a < regs[base + 6];
};
VMPrototype[OP.BOR] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a | regs[base + this._operand()];
};
VMPrototype[62521] = function () {
  var fp = this._f;
  var regs = this._regs;
  var base = regs[fp + SLOTS.REG_BASE];
  // LOAD_THIS_2 (specialized)
  var dst = 2;
  regs[base + dst] = regs[fp + SLOTS.THIS];
};
VMPrototype[34290] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // LOAD_CONST_5_2_0 (specialized)
  var dst = 5;
  regs[base + dst] = this._constant(2, 0);
};
VMPrototype[57016] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // LOAD_CONST_5_1_0 (specialized)
  var dst = 5;
  regs[base + dst] = this._constant(1, 0);
};
VMPrototype[41482] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // EQ_10_9_8 (specialized)
  var dst = 10;
  var a = regs[base + 9];
  regs[base + dst] = a === regs[base + 8];
};
VMPrototype[7657] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  // GET_PROP_6_4_5 (specialized)
  // dst = regs[obj][regs[key]]
  var dst = 6;
  var obj = regs[base + 4];
  var key = regs[base + 5];
  regs[base + dst] = obj[key];
};
VMPrototype[OP.LOOSE_EQ] = function () {
  var regs = this._regs;
  var base = regs[this._f + SLOTS.REG_BASE];
  var dst = this._operand();
  var a = regs[base + this._operand()];
  regs[base + dst] = a == regs[base + this._operand()];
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
var vm = new VM(decodeBytecode(BYTECODE), CONSTANTS, globals);
vm.run(new Closure({
  paramCount: 0,
  regCount: MAIN_REG_COUNT,
  startPc: MAIN_START_PC
}), undefined, null // no arguments object / parameter setup for the root frame
);
