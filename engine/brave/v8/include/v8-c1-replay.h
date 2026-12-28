// Lets a replay answer for V8 itself: the clock, the time zone, the language settings and the seed of Math.random. A header of its own,
// because nearly all of V8 is compiled again when v8-c1.h changes.
#ifndef BRAVE_V8_INCLUDE_V8_C1_REPLAY_H_
#define BRAVE_V8_INCLUDE_V8_C1_REPLAY_H_

#include <cstdint>

#include "brave/v8/include/v8-c1.h"

namespace v8::c1 {

// Called with what script is about to be told, before BuiltinHook. It may put another `value` or `number` in its place, but not one where
// the other was. Must not run script.
using BuiltinAnswer = void (*)(BuiltinRead&);
V8_EXPORT void SetBuiltinAnswer(BuiltinAnswer hook);

// Called when a page's Math.random is used for the first time, and returns the number everything it gives follows from. V8 is in the
// middle of something then: no stack, no new objects.
using SeedAnswer = uint64_t (*)(Isolate*, Local<Context>, uint64_t seed);
V8_EXPORT void SetSeedAnswer(SeedAnswer hook);

}  // namespace v8::c1

#endif  // BRAVE_V8_INCLUDE_V8_C1_REPLAY_H_
