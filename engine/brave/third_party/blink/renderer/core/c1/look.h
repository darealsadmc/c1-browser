// Reads the variables of code that stands still, for somebody who looks at them. Never runs code of the page.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_LOOK_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_LOOK_H_

#include <cstdint>
#include <string>
#include <vector>

#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "v8/include/v8-forward.h"

namespace blink {

// A value in a few words.
std::string C1Short(v8::Isolate*, v8::Local<v8::Value>);

// Whether C1Look() has more to say about it than those words.
bool C1Opens(v8::Local<v8::Value>);

// Opens a variable of the `frame`th running function from the innermost, and then one property after the other. JSON as docs/STEPPING.md
// says; its "kind" is "missing" when there is no such thing.
std::string C1Look(v8::Isolate*, uint32_t frame, const std::string& name, const std::vector<std::string>& path);

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_LOOK_H_
