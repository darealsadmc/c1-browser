#include "tracer.h"

#include <map>
#include <set>
#include <unordered_map>

#include "../access_trace.h"
#include "steps.h"
#include "src/execution/frame-constants.h"
#include "src/execution/isolate-inl.h"
#include "src/handles/handles-inl.h"
#include "src/interpreter/bytecode-decoder.h"
#include "src/interpreter/bytecodes.h"
#include "src/interpreter/interpreter.h"
#include "src/numbers/conversions-inl.h"
#include "src/objects/bytecode-array-inl.h"
#include "src/objects/js-array-buffer-inl.h"
#include "src/objects/js-function-inl.h"
#include "src/objects/script-inl.h"
#include "src/objects/shared-function-info-inl.h"
#include "src/objects/string-inl.h"
#include "src/utils/identity-map.h"

namespace i = v8::internal;
using i::Address;
using i::Tagged;
using i::interpreter::Bytecode;
using i::interpreter::Bytecodes;
using i::interpreter::BytecodeDecoder;
using i::interpreter::OperandScale;

// What the dispatch table points to while tracing. V8 enters a handler with the accumulator in rax, the bytecode offset in r9,
// the bytecode array in r12, the table in r15 and the frame in rbp. All of them must reach the real handler unchanged.
// C1OnDispatch returns that handler, and may replace the accumulator where the stub saved it. One stub per operand width, because the width is only known from the table slot.
#define C1_STUB(NAME, SCALE)                                                                                      \
  ".globl " NAME "\n" NAME ":\n"                                                                                  \
  "push rax\npush r9\npush rbx\nmov rbx, rsp\nsub rsp, 48\nand rsp, -16\nmov dword ptr [rsp + 32], " SCALE "\n" \
  "lea rcx, [rbx + 16]\nmov [rsp + 40], rcx\n"                                                                      \
  "mov rcx, rax\nmov rdx, r9\nmov r8, r12\nmov r9, rbp\ncall C1OnDispatch\n"                                     \
  "mov rcx, rax\nmov rsp, rbx\npop rbx\npop r9\npop rax\njmp rcx\n"
__asm__(".intel_syntax noprefix\n.text\n.p2align 4\n" C1_STUB("C1DispatchStub1", "1") C1_STUB("C1DispatchStub2", "2") C1_STUB("C1DispatchStub4", "4"));
extern "C" {
void C1DispatchStub1();
void C1DispatchStub2();
void C1DispatchStub4();
Address C1OnDispatch(Address accumulator, intptr_t offset, Address bytecode_array, Address frame, int scale, Address* saved_accumulator);
}

namespace c1 {
namespace {
constexpr int kPerScale = 256, kTableSize = 3 * kPerScale;
thread_local Tracer::Impl* current = nullptr;
}  // namespace

struct Tracer::Impl {
  Impl(i::Isolate* isolate, StreamWriter& writer) : isolate(isolate), writer(writer), trace(writer), ids(isolate->heap()) {}

  // Nothing here may allocate on V8's heap: the hook runs between two bytecodes, where no garbage collection is expected.
  uint32_t IdOf(Tagged<i::Object> o) {
    if (!i::IsHeapObject(o)) return 0;
    auto found = ids.FindOrInsert(o);
    if (!found.already_exists) *found.entry = ++last_id;
    return *found.entry;
  }
  Value Read(Tagged<i::Object> o) {
    Value v;
    if (i::IsNumber(o)) { v.type = Value::kNumber; v.number = i::Object::NumberValue(o); return v; }
    if (i::IsString(o)) {
      v.type = Value::kString;
      Tagged<i::String> s = i::Cast<i::String>(o);
      if (s->IsOneByteRepresentation()) { v.latin1.resize(s->length()); i::String::WriteToFlat(s, reinterpret_cast<uint8_t*>(v.latin1.data()), 0, s->length()); }
      else { v.utf16.resize(s->length()); i::String::WriteToFlat(s, reinterpret_cast<uint16_t*>(v.utf16.data()), 0, s->length()); }
      return v;
    }
    if (i::IsJSReceiver(o)) { v.type = i::IsJSFunction(o) ? Value::kFunction : Value::kObject; v.id = IdOf(o); }
    return v;
  }
  // A typed array converts what is stored in it, after the hook has seen the value.
  static void ConvertForStore(Tagged<i::Object> target, Value& v) {
    if (v.type != Value::kNumber || !i::IsJSTypedArray(target)) return;
    const int32_t n = i::DoubleToInt32(v.number);
    switch (i::Cast<i::JSTypedArray>(target)->GetElementsKind()) {
      case i::INT8_ELEMENTS: case i::RAB_GSAB_INT8_ELEMENTS: v.number = static_cast<int8_t>(n); break;
      case i::UINT8_ELEMENTS: case i::RAB_GSAB_UINT8_ELEMENTS: v.number = static_cast<uint8_t>(n); break;
      case i::UINT8_CLAMPED_ELEMENTS: case i::RAB_GSAB_UINT8_CLAMPED_ELEMENTS: v.number = std::nearbyint(v.number > 0 ? std::min(v.number, 255.0) : 0.0);
        break;
      case i::INT16_ELEMENTS: case i::RAB_GSAB_INT16_ELEMENTS: v.number = static_cast<int16_t>(n); break;
      case i::UINT16_ELEMENTS: case i::RAB_GSAB_UINT16_ELEMENTS: v.number = static_cast<uint16_t>(n); break;
      case i::INT32_ELEMENTS: case i::RAB_GSAB_INT32_ELEMENTS: v.number = n; break;
      case i::UINT32_ELEMENTS: case i::RAB_GSAB_UINT32_ELEMENTS: v.number = static_cast<uint32_t>(n); break;
      case i::FLOAT32_ELEMENTS: case i::RAB_GSAB_FLOAT32_ELEMENTS: v.number = static_cast<float>(v.number); break;
      default: break;
    }
  }
  void OnDispatch(Tagged<i::Object> accumulator, int offset, Tagged<i::BytecodeArray> array, Address frame, int scale, Address* saved_accumulator);

  struct Seen { std::vector<uint32_t> hits; };
  i::Isolate* const isolate;
  StreamWriter& writer;
  AccessTrace trace;
  i::IdentityMap<uint32_t, i::FreeStoreAllocationPolicy> ids;
  uint32_t last_id = 0;
  uint64_t steps = 0, loads = 0, steps_after = 0, stop_at = 0;
  std::map<uint64_t, int> overrides;
  std::unique_ptr<StepRecorder> every_step;
  Address saved[kTableSize];
  std::unordered_map<uint64_t, Seen> seen;            // Script and function start -> how often each bytecode ran.
  std::map<int, i::IndirectHandle<i::Script>> scripts;  // Global handles, so WriteCoverage() can list every function.
};

void Tracer::Impl::OnDispatch(Tagged<i::Object> accumulator, int offset, Tagged<i::BytecodeArray> array, Address frame, int scale, Address* saved_accumulator) {
  steps++;
  if (stop_at && steps == stop_at) reinterpret_cast<v8::Isolate*>(isolate)->TerminateExecution();
  auto slot = [&](int from_frame) { return Tagged<i::Object>(*reinterpret_cast<Address*>(frame + from_frame)); };
  Tagged<i::JSFunction> function = i::Cast<i::JSFunction>(slot(i::StandardFrameConstants::kFunctionOffset));
  Tagged<i::SharedFunctionInfo> shared = function->shared();
  if (!i::IsScript(shared->script())) return;
  Tagged<i::Script> script = i::Cast<i::Script>(shared->script());
  const Site site{static_cast<uint32_t>(script->id()), static_cast<uint32_t>(shared->StartPosition()), static_cast<uint32_t>(offset)};
  const uint64_t code = uint64_t{site.script} << 32 | site.function;
  if (trace.Arrive(frame, code, site.offset)) {
    if (trace.waiting_kind() == Kind::kPropertyLoad) {
      if (auto found = overrides.find(loads++); found != overrides.end()) {
        accumulator = i::Smi::FromInt(found->second);
        *saved_accumulator = accumulator.ptr();
        // V8 may already have copied the real value to a register, in a store it ran inline.
        const Bytecode before = Bytecodes::FromByte(reinterpret_cast<const uint8_t*>(array->GetFirstBytecodeAddress())[offset - 1]);
        if (trace.passed_star(site.offset)) *reinterpret_cast<Address*>(frame + i::interpreter::Register::FromShortStar(before).ToOperand() * i::kSystemPointerSize) = accumulator.ptr();
        if (loads > overrides.rbegin()->first) stop_at = steps + steps_after;
      }
    }
    trace.Complete(Read(accumulator));
  }

  if (scale == 1) {
    auto& hits = seen[code].hits;
    if (hits.empty()) {
      hits.resize(array->length());
      if (!scripts.contains(script->id())) scripts.emplace(script->id(), isolate->global_handles()->Create(script));
    }
    if (hits.size() > site.offset) hits[site.offset]++;
  }

  if (every_step) {
    if (!every_step->full()) every_step->OnDispatch(accumulator, offset, array, function, frame, scale);
    return;
  }

  const uint8_t* at = reinterpret_cast<const uint8_t*>(array->GetFirstBytecodeAddress()) + offset;
  const Bytecode bytecode = Bytecodes::FromByte(*at);
  if (Bytecodes::IsPrefixScalingBytecode(bytecode)) return;  // Its operands come with the next dispatch.
  const OperandScale width = static_cast<OperandScale>(scale);
  auto operand = [&](int n) { return reinterpret_cast<Address>(at) + Bytecodes::GetOperandOffset(bytecode, n, width); };
  auto reg = [&](int n) {
    return slot(BytecodeDecoder::DecodeRegisterOperand(operand(n), Bytecodes::GetOperandType(bytecode, n), width).ToOperand() * i::kSystemPointerSize);
  };
  auto number = [&](int n) { return BytecodeDecoder::DecodeUnsignedOperand(operand(n), Bytecodes::GetOperandType(bytecode, n), width); };
  auto realm = [&] { return IdOf(function->native_context()); };
  const uint32_t next = site.offset + Bytecodes::Size(bytecode, width);
  auto wait = [&](Kind kind, Tagged<i::Object> target, Value key, Value value) {
    const bool star = next < static_cast<uint32_t>(array->length()) && Bytecodes::IsShortStar(Bytecodes::FromByte(at[next - site.offset]));
    trace.Wait(frame, code, next, star ? next + 1 : next, {kind, realm(), site, IdOf(target), std::move(key), std::move(value)});
  };
  auto store = [&](Tagged<i::Object> target, Value key) {
    Value v = Read(accumulator);
    ConvertForStore(target, v);
    wait(Kind::kPropertyStore, target, std::move(key), std::move(v));
  };
  auto call = [&](uint64_t arguments) {
    Tagged<i::Object> callee = reg(0);
    if (!i::IsJSFunction(callee)) { trace.Call(realm(), site, Read(callee), true, "", arguments); return; }
    Tagged<i::SharedFunctionInfo> target = i::Cast<i::JSFunction>(callee)->shared();
    trace.Call(realm(), site, Read(callee), !i::IsScript(target->script()), Read(target->Name()).latin1, arguments);
  };

  switch (bytecode) {
    case Bytecode::kGetKeyedProperty:
    case Bytecode::kGetEnumeratedKeyedProperty: wait(Kind::kPropertyLoad, reg(0), Read(accumulator), {}); break;
    case Bytecode::kGetNamedProperty: wait(Kind::kPropertyLoad, reg(0), Read(array->constant_pool()->get(number(1))), {}); break;
    case Bytecode::kSetKeyedProperty:
    case Bytecode::kDefineKeyedOwnProperty:
    case Bytecode::kStaInArrayLiteral: store(reg(0), Read(reg(1))); break;
    case Bytecode::kSetNamedProperty:
    case Bytecode::kDefineNamedOwnProperty: store(reg(0), Read(array->constant_pool()->get(number(1)))); break;
    case Bytecode::kCallAnyReceiver:
    case Bytecode::kCallProperty:
    case Bytecode::kCallWithSpread: call(number(2) ? number(2) - 1 : 0); break;  // The list starts with the receiver.
    case Bytecode::kCallUndefinedReceiver: call(number(2)); break;
    case Bytecode::kCallProperty0:
    case Bytecode::kCallUndefinedReceiver0: call(0); break;
    case Bytecode::kCallProperty1:
    case Bytecode::kCallUndefinedReceiver1: call(1); break;
    case Bytecode::kCallProperty2:
    case Bytecode::kCallUndefinedReceiver2: call(2); break;
    case Bytecode::kSwitchOnSmiNoFeedback: trace.Branch(realm(), site, "switch", i::Object::NumberValue(accumulator), 0); break;
    case Bytecode::kTestEqualStrict: {
      Tagged<i::Object> left = reg(0);
      if (i::IsNumber(left) && i::IsNumber(accumulator)) trace.Branch(realm(), site, "equal", i::Object::NumberValue(left), i::Object::NumberValue(accumulator));
      break;
    }
    default: break;
  }
}

Tracer::Tracer(v8::Isolate* isolate, StreamWriter& writer) : impl_(std::make_unique<Impl>(reinterpret_cast<i::Isolate*>(isolate), writer)) {
  CHECK(!i::v8_flags.sparkplug && !i::v8_flags.maglev && !i::v8_flags.turbofan);
  CHECK_NULL(current);
  current = impl_.get();
  Address* table = reinterpret_cast<Address*>(impl_->isolate->interpreter()->dispatch_table_address());
  void (*const stubs[])() = {C1DispatchStub1, C1DispatchStub2, C1DispatchStub4};
  for (int n = 0; n < kTableSize; n++) { impl_->saved[n] = table[n]; table[n] = reinterpret_cast<Address>(stubs[n / kPerScale]); }
}
Tracer::~Tracer() {
  std::copy(impl_->saved, impl_->saved + kTableSize, reinterpret_cast<Address*>(impl_->isolate->interpreter()->dispatch_table_address()));
  for (auto& [id, script] : impl_->scripts) i::GlobalHandles::Destroy(script.location());
  current = nullptr;
}
void Tracer::Override(std::map<uint64_t, int> loads, uint64_t steps) { impl_->overrides = std::move(loads); impl_->steps_after = steps; }
void Tracer::RecordSteps(uint64_t limit, bool every_value) {
  impl_->every_step = std::make_unique<StepRecorder>(impl_->writer, [impl = impl_.get()](Tagged<i::Object> o) { return impl->IdOf(o); }, limit, every_value);
}
bool Tracer::complete() const { return !impl_->every_step || !impl_->every_step->full(); }
uint64_t Tracer::steps() const { return impl_->steps; }
uint64_t Tracer::lost() const { return impl_->trace.lost(); }

void Tracer::WriteCoverage() {
  if (impl_->every_step) impl_->every_step->Flush();
  i::HandleScope scope(impl_->isolate);
  for (auto& [id, script] : impl_->scripts) {
    i::SharedFunctionInfo::ScriptIterator functions(impl_->isolate, *script);
    for (auto shared = functions.Next(); !shared.is_null(); shared = functions.Next()) {
      const uint32_t start = shared->StartPosition();
      const auto found = impl_->seen.find(uint64_t(id) << 32 | start);
      uint64_t total = 0, ran = 0, entries = 0;
      if (shared->HasBytecodeArray()) {
        Tagged<i::BytecodeArray> array = shared->GetBytecodeArray(impl_->isolate);
        const uint8_t* code = reinterpret_cast<const uint8_t*>(array->GetFirstBytecodeAddress());
        for (int at = 0; at < array->length();) {
          Bytecode b = Bytecodes::FromByte(code[at]);
          OperandScale width = OperandScale::kSingle; int prefix = 0;
          if (Bytecodes::IsPrefixScalingBytecode(b)) { width = Bytecodes::PrefixBytecodeToOperandScale(b); prefix = 1; b = Bytecodes::FromByte(code[at + 1]); }
          // V8 runs short register stores inline, so the hook cannot count them.
          if (!Bytecodes::IsShortStar(b)) { total++; if (found != impl_->seen.end() && found->second.hits[at]) ran++; }
          at += prefix + Bytecodes::Size(b, width);
        }
        if (found != impl_->seen.end()) entries = found->second.hits[0];
      }
      auto r = impl_->writer.Begin(Kind::kCoverage, 0, 0);
      r.U64(Id::kScript, id).U64(Id::kFunction, start).U64(Id::kEnd, shared->EndPosition()).U64(Id::kRan, ran).U64(Id::kTotal, total).U64(Id::kCount, entries).Latin1(Id::kName, impl_->Read(shared->Name()).latin1);
      r.Commit();
    }
  }
}

}  // namespace c1

extern "C" Address C1OnDispatch(Address accumulator, intptr_t offset, Address bytecode_array, Address frame, int scale, Address* saved_accumulator) {
  c1::Tracer::Impl* t = c1::current;
  i::DisallowGarbageCollection no_gc;
  const Address first = bytecode_array + offset;
  const int slot = (scale == 1 ? 0 : scale == 2 ? 1 : 2) * c1::kPerScale + *reinterpret_cast<uint8_t*>(first);
  t->OnDispatch(Tagged<i::Object>(accumulator), static_cast<int>(offset - (i::BytecodeArray::kHeaderSize - i::kHeapObjectTag)),
                i::TrustedCast<i::BytecodeArray>(Tagged<i::Object>(bytecode_array)), frame, scale, saved_accumulator);
  return t->saved[slot];
}
