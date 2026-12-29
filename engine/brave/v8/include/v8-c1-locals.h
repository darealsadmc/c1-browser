// The variables of the functions that are running right now, without V8's debugger being on.
#ifndef BRAVE_V8_INCLUDE_V8_C1_LOCALS_H_
#define BRAVE_V8_INCLUDE_V8_C1_LOCALS_H_

#include "v8/include/v8-isolate.h"
#include "v8/include/v8-local-handle.h"
#include "v8/include/v8-primitive.h"

namespace v8::c1 {

struct LocalVariable {
  int frame;               // 0 is the innermost function.
  Local<String> function;
  const char* scope;       // "local", "block", "catch", "closure" or "module"
  Local<String> name;
  Local<Value> value;      // Undefined as well when optimised code has thrown it away.
};
using LocalVisitor = void (*)(void* data, const LocalVariable&);

// Tells `visit` about the variables of the innermost `frames` functions. Runs no script. Call only while script is running.
V8_EXPORT void VisitLocals(Isolate* isolate, int frames, LocalVisitor visit, void* data);

// False when certainly no function is running. Quick, unlike asking for a stack.
V8_EXPORT bool MayBeRunning(Isolate* isolate);

}  // namespace v8::c1

#endif  // BRAVE_V8_INCLUDE_V8_C1_LOCALS_H_
