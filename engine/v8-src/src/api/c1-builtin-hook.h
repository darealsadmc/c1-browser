#ifndef V8_API_C1_BUILTIN_HOOK_H_
#define V8_API_C1_BUILTIN_HOOK_H_

#include <atomic>
#include <string_view>

#include "brave/v8/include/v8-c1-replay.h"
#include "brave/v8/include/v8-c1.h"
#include "src/common/globals.h"
#include "src/handles/handles.h"

// Some things a page can learn about the machine come from V8 itself and not from a browser API. Each costs one load when nothing is
// recorded.
namespace v8::internal {

extern std::atomic<v8::c1::BuiltinHook> g_c1_builtin_hook;
// Both give back what script is to be told: the same, except in a replay.
DirectHandle<Object> C1TellBuiltin(Isolate* isolate, const char* name, DirectHandle<Object> value);
double C1TellBuiltinNumber(Isolate* isolate, const char* name, double value, bool can_look_around);
// The same for the seed of Math.random, which has a hook of its own.
extern std::atomic<v8::c1::SeedAnswer> g_c1_seed_answer;
uint64_t C1TellSeed(Isolate* isolate, Tagged<Context> native_context, uint64_t seed);

inline bool C1WatchingBuiltins() { return V8_UNLIKELY(g_c1_builtin_hook.load(std::memory_order_relaxed)); }

// Time zone and language, as V8's own names for the functions that show them. And JSON.stringify: what a page sends is often still readable
// there for the last time.
constexpr bool C1Reveals(std::string_view name) {
  return name.find("PrototypeResolvedOptions") != name.npos || name.starts_with("DatePrototypeToLocale") || name == "DatePrototypeToString" ||
         name == "DatePrototypeToTimeString" || name == "DateTimeFormatInternalFormat" || name == "IntlSupportedValuesOf" || name == "JsonStringify";
}
}  // namespace v8::internal

// In a file with BUILTINs, include this after builtins-utils-inl.h, and they are looked at.
#ifdef BUILTIN
namespace v8::internal {
inline Tagged<Object> C1BuiltinDone(Isolate* isolate, const char* name, Tagged<Object> result) {
  if (!C1WatchingBuiltins() || isolate->has_exception()) return result;
  HandleScope scope(isolate);
  DirectHandle<Object> kept(result, isolate);  // The hook can cause a collection, which moves objects.
  return *C1TellBuiltin(isolate, name, kept);
}
}  // namespace v8::internal
#undef BUILTIN
#ifdef V8_RUNTIME_CALL_STATS
#define C1_PLAIN_BUILTIN(name) BUILTIN_RCS(name)
#else
#define C1_PLAIN_BUILTIN(name) BUILTIN_NO_RCS(name)
#endif
#define BUILTIN(name)                                                                               \
  V8_WARN_UNUSED_RESULT static Tagged<Object> C1_Impl_##name(BuiltinArguments args, Isolate* isolate); \
  C1_PLAIN_BUILTIN(name) {                                                                          \
    Tagged<Object> result = C1_Impl_##name(args, isolate);                                          \
    if constexpr (C1Reveals(#name)) return C1BuiltinDone(isolate, #name, result);                   \
    return result;                                                                                  \
  }                                                                                                 \
  V8_WARN_UNUSED_RESULT static Tagged<Object> C1_Impl_##name(BuiltinArguments args, Isolate* isolate)
#endif  // BUILTIN

#endif  // V8_API_C1_BUILTIN_HOOK_H_
