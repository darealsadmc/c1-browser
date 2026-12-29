#ifndef V8_API_C1_WASM_HOOK_H_
#define V8_API_C1_WASM_HOOK_H_

#include <atomic>
#include <cstdint>

#include "brave/v8/include/v8-c1.h"
#include "src/base/bit-field.h"
#include "src/common/globals.h"

// Calls between JavaScript and WebAssembly. V8 has one shared wrapper for each direction, and compiles faster ones for functions that are
// called often. Every function has a budget of calls until then. A function made while recording gets a negative budget instead: it
// keeps the shared wrapper, and that wrapper tells the recorder. The recorder can let calls pass, see LetWasmCallsPass(): then the wrapper
// only counts the budget up to -1. Without recording the wrappers only compare a number they load anyway.
namespace v8::internal {

class Isolate;
extern std::atomic<v8::c1::WasmHook> g_c1_wasm_hook;

inline bool C1WatchingWasm() { return V8_UNLIKELY(g_c1_wasm_hook.load(std::memory_order_relaxed)); }
inline int C1WrapperBudget(int budget) { return C1WatchingWasm() ? -1 : budget; }

// The data of an import does not say which import it is, so its number is kept in the free bits of WasmImportData::bit_field, after
// the one that V8 uses.
using C1ImportNumber = base::BitField<uint32_t, 1, 31>;

void C1TellWasmThrew(Isolate* isolate, Address frame);
// An exception is about to leave this frame. If it is the wrapper of a call, that call will not return.
inline void C1FrameLeft(Isolate* isolate, Address frame) {
  if (C1WatchingWasm()) C1TellWasmThrew(isolate, frame);
}

}  // namespace v8::internal

#endif  // V8_API_C1_WASM_HOOK_H_
