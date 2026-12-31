// Which place in the code calls now, for much less than a stack costs, and what a script reads from the browser's lists. A header of its own,
// because nearly all of V8 is compiled again when v8-c1.h changes.
#ifndef BRAVE_V8_INCLUDE_V8_C1_CALLER_H_
#define BRAVE_V8_INCLUDE_V8_C1_CALLER_H_

#include <cstdint>

#include "v8/include/v8-isolate.h"
#include "v8/include/v8-local-handle.h"
#include "v8/include/v8-primitive.h"

namespace v8::c1 {

// A number for the call in the innermost function of JavaScript, or 0 when none runs. It only serves to tell places apart: V8 has another
// number for the same place each time it compiles the function again. Allocates nothing and runs no script.
V8_EXPORT uint64_t CallerNow(Isolate* isolate);

struct ListRead {
  Isolate* isolate;
  uint64_t key;          // The same for the same kind of list and of reading within a process
  Local<String> owner;   // "NodeList". From the engine's own template, so a page cannot change it.
  Local<Value> asked;    // The index or the name. Empty when the whole list was asked for, as in [...list].
  Local<Value> value;
};
using ListHook = void (*)(const ListRead&);

// Called after a script got something from an object of the browser by its index or its name: list[0], form.email. No function runs then, so
// the hook for API calls does not hear of it. An index that is not there gives undefined; such a name is not told. The hook must not run
// script.
V8_EXPORT void SetListHook(ListHook hook);

}  // namespace v8::c1

#endif  // BRAVE_V8_INCLUDE_V8_C1_CALLER_H_
