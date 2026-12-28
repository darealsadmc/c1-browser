// The one place every browser API call from JavaScript passes through: page, iframe and worker, function, getter, setter and
// constructor. V8 already has a slower path for calls while it is being profiled; the recorder switches that path on, so
// ordinary browsing runs the same machine code as before.
#ifndef BRAVE_V8_INCLUDE_V8_C1_H_
#define BRAVE_V8_INCLUDE_V8_C1_H_

#include <cstddef>
#include <cstdint>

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

}  // namespace v8::c1

#endif  // BRAVE_V8_INCLUDE_V8_C1_H_
