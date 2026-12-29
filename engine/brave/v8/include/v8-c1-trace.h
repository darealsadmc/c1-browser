// The interpreter hook inside a page process, for a replay only. Nothing of it runs, and V8's own table of handlers stays as it was, until
// BeginTrace(). It needs --no-sparkplug --no-maglev --no-turbofan, because compiled code never looks at that table. For kWasm V8 needs
// --trace-wasm --trace-wasm-memory --no-wasm-tier-up instead, from the start.
#ifndef BRAVE_V8_INCLUDE_V8_C1_TRACE_H_
#define BRAVE_V8_INCLUDE_V8_C1_TRACE_H_

#include <cstdint>

#include "v8/include/v8-isolate.h"
#include "v8/include/v8-local-handle.h"

namespace c1 {
class StreamWriter;
}

namespace v8::c1 {

struct TraceHost {
  uint32_t (*realm)(Isolate*, Local<Context>);  // Must not make objects or run script.
  uint64_t (*now)();
  void (*wait)();  // Before something is written: returns when there is room for it.
};
struct TraceOptions {
  enum Level { kAccesses, kSteps, kCalls, kCallsAndNatives, kNothing, kWasm };
  Level level;
  bool everything;    // All scripts. Otherwise only what TracePart() names.
  uint64_t limit;     // How many bytes the trace may have
  int fetch_start;    // The function and the bytecode that read a VM's instructions; `fetch_offset` is -1 without one.
  int fetch_offset;
};

// On the isolate's thread. False when V8 may still compile code or a trace is running. `writer` has to live until EndTrace().
V8_EXPORT bool BeginTrace(Isolate* isolate, ::c1::StreamWriter& writer, const TraceHost& host, const TraceOptions& options);
// Functions of this script that begin from `start` to before `end`.
V8_EXPORT void TracePart(Isolate* isolate, int script, int start, int end);
// `fetch_start` is a position in this script and no other. Without this call it is one in any script.
V8_EXPORT void TraceFetch(Isolate* isolate, int script, int start);
V8_EXPORT void FlushTrace();
// Also happens by itself before the isolate is gone. Without an isolate: whichever this thread has.
V8_EXPORT void EndTrace(Isolate* isolate);

}  // namespace v8::c1

#endif  // BRAVE_V8_INCLUDE_V8_C1_TRACE_H_
