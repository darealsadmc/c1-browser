// What a page gave to the console, as far as it can be seen without running script.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_CONSOLE_PREVIEW_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_CONSOLE_PREVIEW_H_

#include <cstddef>
#include <string>

#include "third_party/blink/renderer/platform/wtf/allocator/allocator.h"
#include "v8/include/v8-forward.h"
#include "v8/include/v8-local-handle.h"

namespace blink {

// What is left for the values of one call. A large object costs as much as one of this size, whichever function of `console` it is given to.
struct C1PreviewRoom {
  DISALLOW_NEW();
  size_t values = 200;
  size_t characters = 8192;
};

// An object, function, symbol or BigInt as JSON; docs/RECORDING.md, "Console", lists the forms. Getters, proxies and objects of the browser are
// named and not read. The caller sees to it that no script can run.
std::u16string C1Preview(v8::Isolate* isolate, v8::Local<v8::Value> value, C1PreviewRoom& room);

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_CONSOLE_PREVIEW_H_
