#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers  // Reads bytecode where V8 keeps it.
#endif

#include "calls.h"

#include <algorithm>
#include <bit>
#include <cmath>
#include <map>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "src/codegen/source-position-table.h"
#include "src/execution/frame-constants.h"
#include "src/execution/frames.h"
#include "src/interpreter/bytecode-register.h"
#include "src/objects/bytecode-array-inl.h"
#include "src/objects/js-array-inl.h"
#include "src/objects/js-function-inl.h"
#include "src/objects/js-generator-inl.h"
#include "src/objects/oddball-inl.h"
#include "src/objects/script-inl.h"
#include "src/objects/shared-function-info-inl.h"
#include "src/objects/string-inl.h"

namespace c1 {
namespace {
namespace i = v8::internal;
using i::Address;
using i::Tagged;

constexpr int kMostArguments = 8;
constexpr uint32_t kMostCallText = 100;

uint64_t Zigzag(int64_t v) { return static_cast<uint64_t>(v) << 1 ^ static_cast<uint64_t>(v >> 63); }
Address At(Address frame, int offset) { return *reinterpret_cast<Address*>(frame + offset); }

void PutText(Packer& to, Tagged<i::String> s, uint32_t most) {
  std::u16string text(std::min<uint32_t>(s->length(), most), u'\0');
  if (!text.empty()) i::String::WriteToFlat(s, reinterpret_cast<uint16_t*>(text.data()), 0, static_cast<uint32_t>(text.size()));
  to.Varint(s->length());
  to.Varint(text.size());
  for (const char16_t c : text) to.Varint(c);
}
void PutName(Packer& to, Tagged<i::SharedFunctionInfo> shared) {
  Tagged<i::String> name = shared->Name();
  // `x = function() {}` in an object or a longer path has no name of its own, but V8 knows where it was put.
  if (!name->length()) name = shared->inferred_name();
  PutText(to, name, kMostCallText);
}
void PutValue(Packer& to, Tagged<i::Object> o) {
  if (i::IsNumber(o)) {
    const double v = i::Object::NumberValue(o);
    const int64_t whole = std::abs(v) < 1e15 ? static_cast<int64_t>(v) : 0;
    if (static_cast<double>(whole) == v && !(v == 0 && std::signbit(v))) {
      to.Varint(4);
      to.Varint(Zigzag(whole));
      return;
    }
    to.Varint(5);
    to.Varint(std::bit_cast<uint64_t>(v) >> 32);
    to.Varint(std::bit_cast<uint64_t>(v) & 0xffffffff);
  } else if (i::IsUndefined(o)) {
    to.Varint(0);
  } else if (i::IsNull(o)) {
    to.Varint(1);
  } else if (i::IsFalse(o)) {
    to.Varint(2);
  } else if (i::IsTrue(o)) {
    to.Varint(3);
  } else if (i::IsString(o)) {
    to.Varint(6);
    PutText(to, i::Cast<i::String>(o), kMostCallText);
  } else if (i::IsJSFunction(o)) {
    Tagged<i::SharedFunctionInfo> shared = i::Cast<i::JSFunction>(o)->shared();
    to.Varint(7);
    if (i::IsScript(shared->script())) {
      to.Varint(static_cast<uint64_t>(i::Cast<i::Script>(shared->script())->id()) + 1);
      to.Varint(static_cast<uint64_t>(shared->StartPosition()));
    } else {
      to.Varint(0);
      PutName(to, shared);
    }
  } else if (i::IsJSArray(o)) {
    to.Varint(8);
    to.Varint(static_cast<uint64_t>(i::Object::NumberValue(i::Cast<i::JSArray>(o)->length())));
  } else {
    to.Varint(i::IsJSReceiver(o) ? 9 : 10);
  }
}

bool Constructs(Address frame) {
  const Address marker = At(frame, i::CommonFrameConstants::kContextOrFrameTypeOffset);
  if (!i::StackFrame::IsTypeMarker(marker)) return false;
  const i::StackFrame::Type type = i::StackFrame::MarkerToType(static_cast<intptr_t>(marker));
  return type == i::StackFrame::CONSTRUCT || type == i::StackFrame::FAST_CONSTRUCT;
}
// The frame that `frame` came from, or 0 below the first one. C++ between two frames keeps no chain of its own: there V8
// notes in the entry frame which frame it left.
Address Below(Address frame) {
  const Address marker = At(frame, i::CommonFrameConstants::kContextOrFrameTypeOffset);
  if (i::StackFrame::IsTypeMarker(marker)) {
    const i::StackFrame::Type type = i::StackFrame::MarkerToType(static_cast<intptr_t>(marker));
    if (type == i::StackFrame::ENTRY || type == i::StackFrame::CONSTRUCT_ENTRY) return At(frame, i::EntryFrameConstants::kNextExitFrameFPOffset);
  }
  return At(frame, i::CommonFrameConstants::kCallerFPOffset);
}
// A built-in function may have taken the place of one that an error ended.
bool RunsScript(Address frame) {
  if (i::StackFrame::IsTypeMarker(At(frame, i::CommonFrameConstants::kContextOrFrameTypeOffset))) return false;
  const Tagged<i::Object> function(At(frame, i::StandardFrameConstants::kFunctionOffset));
  return i::IsJSFunction(function) && i::IsScript(i::Cast<i::JSFunction>(function)->shared()->script());
}
}  // namespace

struct CallRecorder::Impl {
  Impl(StreamWriter& writer, const TraceHost& host, uint64_t limit) : host(host), out(writer, host, Kind::kCalls, limit) {}

  struct Code {
    uint32_t number = 0;
    std::vector<std::pair<int, int>> positions;  // Offset of a bytecode and where it stands in the script, rising
  };
  struct Running {
    Address frame;  // For a built-in function: of the one that called it
    const Code* code;
    int next;  // Of a built-in function: where its caller goes on. Otherwise -1.
  };

  static uint64_t Where(const Code& code, int offset) {
    auto after = std::ranges::upper_bound(code.positions, offset, {}, &std::pair<int, int>::first);
    return after == code.positions.begin() ? 0 : static_cast<uint64_t>(std::prev(after)->second) + 1;
  }
  const Code* CodeOf(i::Isolate* isolate, Tagged<i::JSFunction> function, Tagged<i::BytecodeArray> array) {
    Tagged<i::SharedFunctionInfo> shared = function->shared();
    const int script = i::Cast<i::Script>(shared->script())->id(), start = shared->StartPosition();
    const uint32_t realm = host.realm ? host.realm(isolate, function->native_context().ptr()) : 0;
    const auto [found, fresh] = codes.try_emplace({script, start, realm});
    Code& code = found->second;
    if (fresh) {
      code.number = static_cast<uint32_t>(codes.size());
      if (array->HasSourcePositionTable()) {
        for (i::SourcePositionTableIterator it(array->SourcePositionTable()); !it.done(); it.Advance())
          code.positions.emplace_back(it.code_offset(), it.source_position().ScriptOffset());
      }
      Packer& to = out.out();
      to.Varint(uint64_t{code.number} << 2 | 2);
      to.Varint(static_cast<uint64_t>(script));
      to.Varint(static_cast<uint64_t>(start));
      to.Varint(static_cast<uint64_t>(shared->EndPosition()));
      to.Varint(realm);
      PutName(to, shared);
    }
    return &code;
  }
  // A function begins at `frame`. Ends all that an error has ended before: they are not on the stack below it. Only built-in frames lie
  // between it and the function that is still running, so this is short however deep the stack is.
  void Begin(Address frame) {
    while (!frames.empty() && frames.back() <= frame) frames.pop_back();
    Address at = frame;
    while (!frames.empty()) {
      const Address next = Below(at);
      if (next && next <= at) break;  // Another stack, as WebAssembly has them to wait for a promise: only the address tells.
      at = next ? next : ~Address{0};
      while (!frames.empty() && frames.back() < at) frames.pop_back();
      if (frames.empty() || (frames.back() == at && RunsScript(at))) {
        Gone(at, false);
        break;
      }
    }
    Gone(frame, true);
    frames.push_back(frame);
  }
  // Those that are deeper than `frame` left without returning. With `itself`, whatever had this place on the stack did too.
  void Gone(Address frame, bool itself) {
    while (!running.empty() && (running.back().frame < frame || (itself && running.back().frame == frame))) {
      const bool native = running.back().next >= 0;
      uint64_t count = 0;
      while (!running.empty() && (running.back().next >= 0) == native &&
             (running.back().frame < frame || (itself && running.back().frame == frame))) {
        running.pop_back();
        count++;
      }
      out.out().Varint(2 << 2 | (native ? 3 : 1));
      out.out().Varint(count);
    }
  }
  void MaybeFlush() {
    if (out.size() >= TraceOut::kPiece) out.Flush();
  }

  const TraceHost host;
  TraceOut out;
  std::vector<Running> running;
  std::vector<Address> frames;  // Of every function that began, also of those that were not chosen. One that ended may still be here.
  std::map<std::tuple<int, int, uint32_t>, Code> codes;
};

CallRecorder::CallRecorder(StreamWriter& writer, const TraceHost& host, uint64_t limit) : impl_(std::make_unique<Impl>(writer, host, limit)) {}
CallRecorder::~CallRecorder() = default;
void CallRecorder::Flush() { impl_->out.Flush(); }
bool CallRecorder::full() { return impl_->out.full(); }

void CallRecorder::Enter(i::Isolate* isolate, Tagged<i::JSFunction> function, Tagged<i::BytecodeArray> array, Address frame, bool chosen) {
  impl_->out.Turn();
  impl_->Begin(frame);
  if (!chosen) return;
  const Impl::Code* code = impl_->CodeOf(isolate, function, array);
  uint64_t flags = 0, where = 0;
  Address caller = At(frame, i::CommonFrameConstants::kCallerFPOffset);
  if (Constructs(caller)) {
    flags |= 4;
    caller = At(caller, i::CommonFrameConstants::kCallerFPOffset);
  }
  if (!impl_->running.empty()) {
    const Impl::Running& by = impl_->running.back();
    if (by.next < 0 && by.frame == caller) flags |= 1;
    auto from = std::ranges::find_if(impl_->running.rbegin(), impl_->running.rend(), [](const Impl::Running& r) { return r.next < 0; });
    if (from != impl_->running.rend()) {
      const Tagged<i::Object> at(At(from->frame, i::InterpreterFrameConstants::kBytecodeOffsetFromFp));
      if (i::IsSmi(at)) where = Impl::Where(*from->code, i::Smi::ToInt(at) - (i::BytecodeArray::kHeaderSize - i::kHeapObjectTag));
    }
  }
  const auto* first = reinterpret_cast<const uint8_t*>(array->GetFirstBytecodeAddress());
  if (i::interpreter::Bytecodes::FromByte(*first) == i::interpreter::Bytecode::kSwitchOnGeneratorState) {
    const i::interpreter::Register generator = array->incoming_new_target_or_generator_register();
    if (generator.is_valid() && i::IsJSGeneratorObject(Tagged<i::Object>(At(frame, generator.ToOperand() * i::kSystemPointerSize)))) flags |= 2;
  }
  const int slots = static_cast<int>(At(frame, i::StandardFrameConstants::kArgCOffset));  // With the receiver
  const int values = flags & 2 ? 0 : std::clamp(slots, 0, kMostArguments + 1);
  Packer& to = impl_->out.out();
  to.Varint(uint64_t{code->number} << 2);
  to.Varint(flags);
  to.Varint(where);
  to.Varint(static_cast<uint64_t>(flags & 2 ? 0 : std::max(slots - 1, 0)));
  to.Varint(static_cast<uint64_t>(values));
  for (int n = 0; n < values; n++)
    PutValue(to, Tagged<i::Object>(At(frame, i::interpreter::Register::FromParameterIndex(n).ToOperand() * i::kSystemPointerSize)));
  impl_->running.push_back({frame, code, -1});
  impl_->MaybeFlush();
}

void CallRecorder::Leave(Address frame, bool suspends, Tagged<i::Object> value) {
  impl_->out.Turn();
  impl_->Gone(frame, false);
  if (impl_->running.empty() || impl_->running.back().frame != frame) return;  // It began before the trace did.
  impl_->running.pop_back();
  impl_->out.out().Varint((suspends ? 1 : 0) << 2 | 1);
  PutValue(impl_->out.out(), value);
  impl_->MaybeFlush();
}

void CallRecorder::Native(Address frame, int offset, int next, Tagged<i::JSFunction> callee, std::span<const Address> given, uint64_t arguments) {
  if (impl_->running.empty() || impl_->running.back().frame != frame) return;
  const Impl::Code* code = impl_->running.back().code;
  impl_->out.Turn();
  Packer& to = impl_->out.out();
  to.Varint(3);
  to.Varint(Impl::Where(*code, offset));
  PutName(to, callee->shared());
  to.Varint(arguments);
  to.Varint(given.size());
  for (const Address value : given) PutValue(to, Tagged<i::Object>(value));
  impl_->running.push_back({frame, code, next});
}

void CallRecorder::Next(Address frame, int offset, Tagged<i::Object> accumulator) {
  if (impl_->running.empty() || impl_->running.back().frame > frame) return;
  if (impl_->running.back().frame == frame && impl_->running.back().next < 0) return;
  impl_->out.Turn();
  impl_->Gone(frame, false);
  if (impl_->running.empty() || impl_->running.back().frame != frame || impl_->running.back().next < 0) return;
  // V8 may run a short register store after the call inline, without a dispatch.
  if (const int expected = impl_->running.back().next; offset != expected && offset != expected + 1) {
    impl_->out.out().Varint(2 << 2 | 3);
    impl_->out.out().Varint(1);
  } else {
    impl_->out.out().Varint(1 << 2 | 3);
    PutValue(impl_->out.out(), accumulator);
  }
  impl_->running.pop_back();
  impl_->MaybeFlush();
}

}  // namespace c1
