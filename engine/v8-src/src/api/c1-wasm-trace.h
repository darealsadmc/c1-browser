// Lets C1 take what --trace-wasm and --trace-wasm-memory see, in a replay, instead of printing it.
#ifndef V8_API_C1_WASM_TRACE_H_
#define V8_API_C1_WASM_TRACE_H_

#include <atomic>

#include "src/common/globals.h"

namespace v8::internal {

enum class C1WasmStep { kEnter, kExit, kMemory };
// `detail` is what the runtime function was given: where the result lies, or the MemoryTracingInfo.
using C1WasmTraceHook = void (*)(Isolate*, C1WasmStep, Address detail);
inline std::atomic<C1WasmTraceHook> c1_wasm_trace_hook{nullptr};

inline bool C1TraceWasm(Isolate* isolate, C1WasmStep step, Address detail) {
  const C1WasmTraceHook hook = c1_wasm_trace_hook.load(std::memory_order_relaxed);
  if (hook) hook(isolate, step, detail);
  return hook != nullptr;
}

}  // namespace v8::internal

#endif  // V8_API_C1_WASM_TRACE_H_
