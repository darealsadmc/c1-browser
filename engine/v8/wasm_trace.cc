#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers  // Reads bytecode where V8 keeps it.
#endif

#include "wasm_trace.h"

#include <bit>
#include <cstring>
#include <span>

#include "src/base/memory.h"
#include "src/execution/frames-inl.h"
#include "src/execution/isolate-inl.h"
#include "src/objects/js-array-buffer-inl.h"
#include "src/objects/script-inl.h"
#include "src/wasm/wasm-code-manager.h"
#include "src/wasm/wasm-module.h"
#include "src/wasm/wasm-objects-inl.h"
#include "src/wasm/wasm-tracing.h"

namespace c1 {
namespace {
namespace i = v8::internal;

void PutDouble(Packer& to, double v) {
  to.Varint(std::bit_cast<uint64_t>(v) >> 32);
  to.Varint(std::bit_cast<uint64_t>(v) & 0xffffffff);
}
void PutWhole(Packer& to, int64_t v) { to.Varint(static_cast<uint64_t>(v) << 1 ^ static_cast<uint64_t>(v >> 63)); }
}  // namespace

WasmTrace::WasmTrace(StreamWriter& writer, const TraceHost& host, uint64_t limit, Chosen chosen)
    : host_(host), chosen_(std::move(chosen)), out_(writer, host, Kind::kWasmSteps, limit) {}
WasmTrace::~WasmTrace() = default;

void WasmTrace::Gone(i::Address frame, bool itself) {
  uint64_t count = 0;
  for (; !running_.empty() && (running_.back().frame < frame || (itself && running_.back().frame == frame)); running_.pop_back()) count++;
  if (count) out_.out().Varint(count << 3 | 2);
}

// Ends the functions that an error has ended before `it` began: they are not on the stack below it.
void WasmTrace::Begin(i::DebuggableStackFrameIterator& it) {
  Gone(it.frame()->fp(), true);
  while (!running_.empty()) {
    it.Advance();
    const i::Address frame = it.done() ? ~i::Address{0} : it.frame()->fp();
    Gone(frame, false);
    if (running_.empty() || frame < running_.back().frame) continue;
    if (it.is_wasm()) {
      i::WasmFrame* const caller = i::WasmFrame::cast(it.frame());
      const auto found = functions_.find({caller->script()->id(), static_cast<int>(caller->GetInnermostFunctionIndex())});
      if (found != functions_.end() && found->second == running_.back().function) return;
    }
    Gone(frame, true);
  }
}

void WasmTrace::On(i::Isolate* isolate, i::C1WasmStep step, i::Address detail) {
  if (out_.full()) return;
  i::wasm::WasmCodeRefScope keep;
  i::DebuggableStackFrameIterator it(isolate);
  if (it.done() || !it.is_wasm()) return;
  i::WasmFrame* const frame = i::WasmFrame::cast(it.frame());
  const int script = frame->script()->id(), index = frame->GetInnermostFunctionIndex();
  if (!chosen_(script, index)) return;
  out_.Turn();
  Packer& to = out_.out();
  if (step == i::C1WasmStep::kEnter) {
    const i::Address address = frame->fp();
    const uint32_t realm = host_.realm ? host_.realm(isolate, isolate->raw_native_context().ptr()) : 0;
    Begin(it);  // `frame` is gone after it.
    const auto [found, fresh] = functions_.try_emplace({script, index}, static_cast<uint32_t>(functions_.size() + 1));
    if (fresh) {
      to.Varint(uint64_t{found->second} << 3 | 3);
      to.Varint(static_cast<uint64_t>(script));
      to.Varint(static_cast<uint64_t>(index));
      to.Varint(realm);
    }
    to.Varint(uint64_t{found->second} << 3);
    running_.push_back({address, found->second});
  } else if (step == i::C1WasmStep::kExit) {
    Gone(frame->fp(), false);
    if (running_.empty() || running_.back().frame != frame->fp()) return;
    running_.pop_back();
    const i::wasm::FunctionSig* sig = frame->trusted_instance_data()->module()->functions[index].sig;
    to.Varint(uint64_t{sig->return_count()} << 3 | 1);
    if (sig->return_count() == 1) {
      switch (sig->GetReturn(0).kind()) {
        case i::wasm::kI32: to.Varint(1); PutWhole(to, v8::base::ReadUnalignedValue<int32_t>(detail)); break;
        case i::wasm::kI64: to.Varint(2); PutWhole(to, v8::base::ReadUnalignedValue<int64_t>(detail)); break;
        case i::wasm::kF32: to.Varint(3); PutDouble(to, v8::base::ReadUnalignedValue<float>(detail)); break;
        case i::wasm::kF64: to.Varint(4); PutDouble(to, v8::base::ReadUnalignedValue<double>(detail)); break;
        default: to.Varint(0);
      }
    }
  } else {
    const auto* info = reinterpret_cast<const i::wasm::MemoryTracingInfo*>(detail);
    const int width = i::ElementSizeInBytes(static_cast<i::MachineRepresentation>(info->mem_rep));
    const auto store = frame->trusted_instance_data()->memory_object(info->mem_index)->backing_store();
    if (width <= 0 || info->offset > store->byte_length() || static_cast<size_t>(width) > store->byte_length() - info->offset) return;
    to.Varint(static_cast<uint64_t>(width) << 3 | (info->is_store ? 5 : 4));
    to.Varint(static_cast<uint64_t>(frame->position()));
    to.Varint(info->offset);
    const std::span<const uint8_t> bytes(static_cast<const uint8_t*>(store->buffer_start()) + info->offset, static_cast<size_t>(width));
    to.out().insert(to.out().end(), bytes.begin(), bytes.end());
  }
  if (out_.size() >= TraceOut::kPiece) out_.Flush();
}

}  // namespace c1
