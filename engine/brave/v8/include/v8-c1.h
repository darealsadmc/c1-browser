// The one place every browser API call from JavaScript passes through: page, iframe and worker, function, getter, setter and
// constructor. V8 already has a slower path for calls while it is being profiled; the recorder switches that path on, so
// ordinary browsing runs the same machine code as before.
#ifndef BRAVE_V8_INCLUDE_V8_C1_H_
#define BRAVE_V8_INCLUDE_V8_C1_H_

#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>

#include "v8/include/v8-function-callback.h"
#include "v8/include/v8-isolate.h"
#include "v8/include/v8-local-handle.h"
#include "v8/include/v8-primitive.h"

namespace v8::c1 {

struct ApiCall {
  Isolate* isolate;
  const FunctionCallbackInfo<Value>* info;  // Arguments and, unless it threw, the result.
  uint64_t key;                             // The same for the same API within a process.
  Local<String> interface_name;             // "Navigator". From the engine's own template, so a page cannot change it.
  Local<String> name;                       // "get userAgent", "toDataURL"
  bool threw;
};
using ApiHook = void (*)(const ApiCall&);

// Called after each API call of this isolate, on its thread. The hook must not run script. Returns false if optimised code may
// skip it, which happens when V8 was not started with --no-turbo-fast-api-calls.
V8_EXPORT bool SetApiHook(Isolate* isolate, ApiHook hook);

// Whether the browser's code that runs now answers a property a script named, such as localStorage.id, reads, sets or deletes it. No
// function was called then, so the hook above does not hear of it.
V8_EXPORT bool IsAskedByName(Isolate* isolate);

struct ReadyScript {
  enum Kind { kFile, kEval, kWasm };  // kEval also covers new Function and code given to a timer as text.
  Isolate* isolate;
  int id;  // The number stack frames carry. Unique within an isolate.
  Kind kind;
  Local<String> name;        // The address it was loaded from; empty for most eval code.
  Local<String> source_url;  // What the code calls itself in a sourceURL comment. The page chooses this.
  Local<String> source;      // Empty for WASM.
  const uint8_t* wasm;       // The module's bytes, valid during the call.
  size_t wasm_size;
  int line, column;          // Where it starts in its file; not 0 for a script inside HTML.
  bool failed;               // It has a syntax error and will not run.
};
using ScriptHook = void (*)(const ReadyScript&);

// Called on the isolate's thread when a script or WASM module is about to run, fresh or from the code cache. The same script can
// be reported more than once. The hook must not run script.
V8_EXPORT void SetScriptHook(ScriptHook hook);

// Where the function of a stack frame starts and ends in the text of its script; both 0 for code outside a function. Ask before
// the frame's line or column: V8 forgets the function after that.
struct TextRange { int start, end; };
V8_EXPORT TextRange FunctionRange(Local<StackFrame> frame);

struct BuiltinRead {
  Isolate* isolate;
  const char* name;       // V8's name, such as "DateTimeFormatPrototypeResolvedOptions". The same pointer for the same function.
  Local<Value> value;     // Empty when `number` is the answer.
  double number;
  bool can_look_around;   // False where V8 cannot be asked for a stack or make objects.
};
using BuiltinHook = void (*)(const BuiltinRead&);

// Called when script reads something about the machine from V8 itself: clock, time zone, language settings, error stacks. The hook
// must not run script. Math functions are not covered, and code V8 has optimised can leave out clock reads.
V8_EXPORT void SetBuiltinHook(BuiltinHook hook);

struct WasmValue {
  enum Type : uint8_t {
    kI32, kI64,  // `bits` is the number, with its sign
    kF32, kF64,  // `bits` is a double
    kReference,
    kUnread,     // Not a number yet, such as an object. Turning it into one can run script, so that is left to V8.
  };
  Type type = kUnread;
  uint64_t bits = 0;
  bool is_null = false;
};
struct WasmCall {
  enum Phase { kBegin, kReturned, kThrew };
  Isolate* isolate;
  Phase phase;
  uintptr_t frame;    // The same at the beginning and the end of a call, and no other running call has it.
  // Not known when it threw:
  bool into;          // JavaScript called WASM. Otherwise WASM called JavaScript.
  int script;         // The module, as the number stack frames carry
  uint32_t function;  // Its number in the module. Imports come first.
  const void* inside;
};
using WasmHook = bool (*)(const WasmCall&);

// Called on the isolate's thread for each call between JavaScript and WASM. At the beginning the hook says whether it wants to hear the
// end too. It may ask for a stack then, but not at the end, and it must never run script. Set it before the isolate has WASM. Returns
// false if optimised code may skip it: V8 needs --no-turbo-inline-js-wasm-calls, --no-wasm-in-js-inlining-body and
// --no-wasm-in-js-inlining-wrapper. Not covered: imports that suspend WASM (JSPI) and the interpreter used without a compiler.
V8_EXPORT bool SetWasmHook(WasmHook hook);

// V8 counts the calls of one function of one instance by itself for as long as it is told to let them pass without calling the hook. A
// counter is made during the hook, belongs to the isolate and has to be dropped before that ends.
using WasmCounter = uintptr_t;
V8_EXPORT WasmCounter NewWasmCounter(const WasmCall& call);
V8_EXPORT bool IsWasmCounterOf(WasmCounter counter, const WasmCall& call);
V8_EXPORT void LetWasmCallsPass(WasmCounter counter, uint32_t calls);  // 0 to hear of the next one. At most 1 << 28.
V8_EXPORT uint32_t WasmCallsLeft(WasmCounter counter);                 // How many of them are still to come
V8_EXPORT void DropWasmCounter(WasmCounter counter);

// These answer during the hook, not after a throw. The first gives the arguments or the results, and returns how many there are.
V8_EXPORT size_t WasmValues(const WasmCall& call, std::span<WasmValue> out);
struct WasmNames { std::string_view module, name; };  // From the module's bytes, so the page chose them. Empty when it has none.
V8_EXPORT WasmNames NamesOf(const WasmCall& call);
V8_EXPORT std::span<const uint8_t> WasmBytes(const WasmCall& call);
// Copies the start of `length` bytes in the module's first memory. Returns how many, or 0 when not all of `length` lies in that memory.
V8_EXPORT size_t CopyWasmMemory(const WasmCall& call, uint64_t address, uint64_t length, std::span<uint8_t> out);

}  // namespace v8::c1

#endif  // BRAVE_V8_INCLUDE_V8_C1_H_
