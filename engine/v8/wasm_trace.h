// Every call, return and memory access inside chosen WebAssembly modules. V8's own compiler for a quick start (Liftoff) puts the calls that
// lead here into the code when it runs with --trace-wasm --trace-wasm-memory --no-wasm-tier-up.
#ifndef C1_ENGINE_V8_WASM_TRACE_H_
#define C1_ENGINE_V8_WASM_TRACE_H_

#include <functional>
#include <map>
#include <utility>
#include <vector>

#include "src/api/c1-wasm-trace.h"
#include "trace_out.h"
#include "src/execution/frames.h"

namespace c1 {

// The records hold one long row of packed numbers. The lowest three bits of an entry's first number say what it is:
//
//   0  a function begins     its number << 3
//   1  a function returns    how many results << 3, and the value when there is one: 1 i32 or 2 i64: zigzag, 3 f32 or 4 f64: two halves of a
//                            double, 0 anything else
//   2  functions ended       how many << 3, by an error or a trap
//   3  a definition          number << 3, script of the module, number in the module, realm
//   4  memory read           width in bytes << 3, position in the module, address, the bytes as they are after it
//   5  memory written        the same
class WasmTrace {
 public:
  using Chosen = std::function<bool(int script, int function)>;
  WasmTrace(StreamWriter& writer, const TraceHost& host, uint64_t limit, Chosen chosen);
  ~WasmTrace();
  void On(v8::internal::Isolate* isolate, v8::internal::C1WasmStep step, v8::internal::Address detail);
  void Flush() { out_.Flush(); }

 private:
  struct Running {
    v8::internal::Address frame;
    uint32_t function;  // Its number in `functions_`
  };
  void Begin(v8::internal::DebuggableStackFrameIterator& it);
  void Gone(v8::internal::Address frame, bool itself);

  const TraceHost host_;
  const Chosen chosen_;
  TraceOut out_;
  std::vector<Running> running_;
  std::map<std::pair<int, int>, uint32_t> functions_;
};

}  // namespace c1

#endif  // C1_ENGINE_V8_WASM_TRACE_H_
