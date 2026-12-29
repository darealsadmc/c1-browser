#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers  // Reads bytecode where V8 keeps it.
#endif

#include "tracer.h"

#include <map>
#include <set>
#include <unordered_map>
#include <utility>

#include "../access_trace.h"
#include "build_name.h"
#include "calls.h"
#include "known_objects.h"
#include "program_copies.h"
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
#include "src/objects/js-proxy-inl.h"
#include "src/objects/lookup-inl.h"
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
// C1EntryStub looks only at the first bytecode of a function and leaves all others alone, so tracing calls stays quick. The registers it
// uses belong to no handler at that moment, and a handler wants its own address in rcx.
__asm__(".intel_syntax noprefix\n.text\n.p2align 4\n" C1_STUB("C1DispatchStub1", "1") C1_STUB("C1DispatchStub2", "2") C1_STUB("C1DispatchStub4", "4")
        ".globl C1EntryStub\nC1EntryStub:\ncmp r9, qword ptr [rip + C1FirstOffset]\nje C1DispatchStub1\n"
        "movzx ecx, byte ptr [r12 + r9]\nlea r11, [rip + C1Handlers]\nmov rcx, qword ptr [r11 + rcx*8]\njmp rcx\n.att_syntax\n");
extern "C" {
void C1EntryStub();
// The handlers of V8's own table for the narrow operands. They are the same for the whole process.
Address C1Handlers[256];
extern const int64_t C1FirstOffset;
const int64_t C1FirstOffset = i::BytecodeArray::kHeaderSize - i::kHeapObjectTag;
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
  Impl(i::Isolate* isolate, StreamWriter& writer, const Options& options)
      : isolate(isolate), writer(writer), trace(writer), ids(isolate->heap()), options(options), copies(isolate, writer, options.host) {}

  // Nothing here may allocate on V8's heap: the hook runs between two bytecodes, where no garbage collection is expected.
  uint32_t IdOf(Tagged<i::Object> o) {
    if (!i::IsHeapObject(o)) return 0;
    if (const uint32_t* id = known_ids.Find(isolate, o)) return *id;
    auto found = ids.FindOrInsert(o);
    if (!found.already_exists) *found.entry = ++last_id;
    known_ids.Keep(o, *found.entry);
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

  bool Chosen(int script, int start) const {
    if (options.everything) return true;
    const auto [first, last] = parts.equal_range(script);
    return std::any_of(first, last, [&](const auto& p) { return p.second.start <= start && start < p.second.end; });
  }
  struct Place { bool chosen = false; uint32_t script = 0, start = 0; };
  Place PlaceOf(Tagged<i::SharedFunctionInfo> shared) const {
    if (!i::IsScript(shared->script())) return {};
    const int script = i::Cast<i::Script>(shared->script())->id(), start = shared->StartPosition();
    return {Chosen(script, start), static_cast<uint32_t>(script), static_cast<uint32_t>(start)};
  }
  static Tagged<i::Object> Behind(i::Isolate* isolate, Tagged<i::Object> callee, bool constructs, std::span<Address> given, uint32_t& count, uint64_t& arguments);
  void OnCall(Tagged<i::Object> accumulator, int offset, Tagged<i::BytecodeArray> array, Tagged<i::JSFunction> function, Address frame, int scale);
  void MaybeCopy(Tagged<i::Object> accumulator, int offset, Tagged<i::BytecodeArray> array, const Site& site, Address frame, int scale);
  struct Seen { std::vector<uint32_t> hits; };
  i::Isolate* const isolate;
  StreamWriter& writer;
  AccessTrace trace;
  i::IdentityMap<uint32_t, i::FreeStoreAllocationPolicy> ids;
  KnownObjects<uint32_t, 1024> known_ids;  // The ones asked for last. `ids` is right without it, and slower
  uint32_t last_id = 0;
  uint64_t steps = 0, loads = 0, steps_after = 0, stop_at = 0;
  std::map<uint64_t, int> overrides;
  std::unique_ptr<StepRecorder> every_step;
  std::unique_ptr<CallRecorder> calls;
  Address looped = 0;  // The frame whose last bytecode went back to its first
  const Options options;
  std::unordered_multimap<int, Part> parts;  // By script: one that makes much of its code with eval has hundreds
  int fetch_script = 0, fetch_start = 0;     // 0: any script
  KnownObjects<Place, 256> places;  // Of functions
  ProgramCopies copies;
  Address saved[kTableSize];
  std::unordered_map<uint64_t, Seen> seen;            // Script and function start -> how often each bytecode ran.
  uint64_t covered = 0;                               // The last function of `seen`, and
  std::vector<uint32_t>* covering = nullptr;          // its bytecodes
  std::map<int, i::IndirectHandle<i::Script>> scripts;  // Global handles, so WriteCoverage() can list every function.
};

void Tracer::Impl::OnDispatch(Tagged<i::Object> accumulator, int offset, Tagged<i::BytecodeArray> array, Address frame, int scale, Address* saved_accumulator) {
  steps++;
  if (stop_at && steps == stop_at) reinterpret_cast<v8::Isolate*>(isolate)->TerminateExecution();
  auto slot = [&](int from_frame) { return Tagged<i::Object>(*reinterpret_cast<Address*>(frame + from_frame)); };
  Tagged<i::JSFunction> function = i::Cast<i::JSFunction>(slot(i::StandardFrameConstants::kFunctionOffset));
  Tagged<i::SharedFunctionInfo> shared = function->shared();
  if (calls) {
    OnCall(accumulator, offset, array, function, frame, scale);
    return;
  }
  const Place* place = places.Find(isolate, function);
  if (!place) {
    places.Keep(function, PlaceOf(shared));
    place = places.Find(isolate, function);
  }
  if (!place->chosen) return;
  const Site site{place->script, place->start, static_cast<uint32_t>(offset)};
  const uint64_t code = uint64_t{site.script} << 32 | site.function;
  // Whoever writes every step waits for no value.
  if (!every_step && trace.Arrive(frame, code, site.offset)) {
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

  if (options.fetch.offset >= 0) MaybeCopy(accumulator, offset, array, site, frame, scale);
  if (options.level == Level::kNothing) return;

  if (scale == 1 && !options.host.now) {  // Coverage is only for the test program: it keeps every script alive.
    if (code != covered || !covering) {
      covered = code;
      covering = &seen[code].hits;
    }
    auto& hits = *covering;
    if (hits.empty()) {
      hits.resize(array->length());
      const int script = static_cast<int>(site.script);
      if (!scripts.contains(script)) scripts.emplace(script, isolate->global_handles()->Create(i::Cast<i::Script>(shared->script())));
    }
    if (hits.size() > site.offset) hits[site.offset]++;
  }

  if (every_step) {
    if (!every_step->full()) every_step->OnDispatch(accumulator, offset, array, function, frame, scale);
    return;
  }

  if (options.host.wait) options.host.wait();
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

namespace {
// Reads the operands of one bytecode.
struct Operands {
  Operands(Tagged<i::BytecodeArray> array, int offset, Address frame, int scale)
      : at(reinterpret_cast<const uint8_t*>(array->GetFirstBytecodeAddress()) + offset),
        bytecode(Bytecodes::FromByte(*at)), frame(frame), width(static_cast<OperandScale>(scale)) {}
  Address operand(int n) const { return reinterpret_cast<Address>(at) + Bytecodes::GetOperandOffset(bytecode, n, width); }
  // The slot of a register, and of the one `further` places after it in a row.
  Address slot(int n, int further = 0) const {
    const int first = BytecodeDecoder::DecodeRegisterOperand(operand(n), Bytecodes::GetOperandType(bytecode, n), width).index();
    return *reinterpret_cast<Address*>(frame + i::interpreter::Register(first + further).ToOperand() * i::kSystemPointerSize);
  }
  uint32_t number(int n) const { return BytecodeDecoder::DecodeUnsignedOperand(operand(n), Bytecodes::GetOperandType(bytecode, n), width); }
  int size() const { return Bytecodes::Size(bytecode, width); }

  const uint8_t* const at;
  const Bytecode bytecode;
  const Address frame;
  const OperandScale width;
};
}  // namespace

void Tracer::Impl::MaybeCopy(Tagged<i::Object> accumulator, int offset, Tagged<i::BytecodeArray> array, const Site& site, Address frame, int scale) {
  const Operands o(array, offset, frame, scale);
  Tagged<i::Object> object, index;
  if (o.bytecode == Bytecode::kGetKeyedProperty) {
    object = Tagged<i::Object>(o.slot(0));
    index = accumulator;
  } else if (o.bytecode == Bytecode::kCallProperty1) {  // text.charCodeAt(n)
    object = Tagged<i::Object>(o.slot(1));
    index = Tagged<i::Object>(o.slot(2));
  } else {
    return;
  }
  // A prefix belongs to the bytecode, and lists of bytecodes name the place of the prefix.
  const int start = scale == 1 ? offset : offset - 1;
  const bool fetch = options.fetch.offset == start && (fetch_script ? fetch_script == static_cast<int>(site.script) && fetch_start == static_cast<int>(site.function)
                                                                    : options.fetch.start == static_cast<int>(site.function));
  const uint32_t* known = i::IsHeapObject(object) ? ids.Find(object) : nullptr;
  if (!fetch && !known) return;
  copies.Read(IdOf(object), object, index, fetch, site.script, site.function, static_cast<uint32_t>(start));
}

// The function that runs when `callee` is called: behind a bound function, which brings its own receiver and first arguments, and behind a
// Proxy that hands the call on. A Proxy with a trap gives itself back, because then the code of the trap decides what is called.
Tagged<i::Object> Tracer::Impl::Behind(i::Isolate* isolate, Tagged<i::Object> callee, bool constructs, std::span<Address> given, uint32_t& count, uint64_t& arguments) {
  constexpr int kDeepest = 100;
  for (int depth = 0; depth < kDeepest; depth++) {
    if (i::IsJSBoundFunction(callee)) {
      const auto bound = i::Cast<i::JSBoundFunction>(callee);
      const Tagged<i::FixedArray> first = bound->bound_arguments();
      const uint32_t added = first->ulength().value();
      // From the last on, so that none is written over before it has moved.
      count = static_cast<uint32_t>(std::min<size_t>(count + added, given.size()));
      for (uint32_t n = count; n-- > added + 1;) given[n] = given[n - added];
      for (uint32_t n = 0; n < added && n + 1 < given.size(); n++) given[n + 1] = first->get(static_cast<int>(n)).ptr();
      if (!constructs) given[0] = bound->bound_this().ptr();
      arguments += added;
      callee = bound->bound_target_function();
    } else if (i::IsJSProxy(callee)) {
      const auto proxy = i::Cast<i::JSProxy>(callee);
      if (!i::IsJSObject(proxy->handler())) return callee;  // Revoked, or a Proxy is the handler and its code is asked
      i::HandleScope scope(isolate);
      const i::DirectHandle<i::Name> trap = constructs ? isolate->factory()->construct_string() : isolate->factory()->apply_string();
      const i::DirectHandle<i::JSObject> handler = i::direct_handle(i::Cast<i::JSObject>(proxy->handler()), isolate);
      i::LookupIterator found(isolate, handler, trap, handler);
      const bool is_empty = found.state() == i::LookupIterator::DATA && i::IsNullOrUndefined(*found.GetDataValue());
      if (found.state() != i::LookupIterator::NOT_FOUND && !is_empty) return callee;
      callee = proxy->target();
    } else {
      break;
    }
  }
  return callee;
}

void Tracer::Impl::OnCall(Tagged<i::Object> accumulator, int offset, Tagged<i::BytecodeArray> array, Tagged<i::JSFunction> function, Address frame, int scale) {
  if (calls->full()) return;
  Tagged<i::SharedFunctionInfo> shared = function->shared();
  const bool chosen = i::IsScript(shared->script()) && Chosen(i::Cast<i::Script>(shared->script())->id(), shared->StartPosition());
  const Operands o(array, offset, frame, scale);
  const bool leaves = o.bytecode == Bytecode::kReturn || o.bytecode == Bytecode::kSuspendGenerator;
  // Generators come by their first bytecode again each time they go on. So does a loop that a function begins with, but that is no call.
  if (offset == 0 && scale == 1 && std::exchange(looped, 0) != frame) calls->Enter(isolate, function, array, frame, chosen);
  if (o.bytecode == Bytecode::kJumpLoop && static_cast<int>(o.number(0)) == offset) looped = frame;
  if (!chosen) return;
  if (options.level == Level::kCallsAndNatives) calls->Next(frame, scale == 1 ? offset : offset - 1, accumulator);
  if (leaves) { calls->Leave(frame, o.bytecode == Bytecode::kSuspendGenerator, accumulator); return; }
  if (options.level != Level::kCallsAndNatives) return;
  const int next = offset + o.size();
  constexpr uint32_t kMost = 9;  // Receiver and eight arguments
  Address given[kMost];
  uint32_t count = 0;
  uint64_t arguments = 0;
  const Address undefined = i::ReadOnlyRoots(isolate).undefined_value().ptr();
  switch (o.bytecode) {
    case Bytecode::kCallAnyReceiver:
    case Bytecode::kCallProperty:
    case Bytecode::kCallWithSpread:
      arguments = o.number(2) ? o.number(2) - 1 : 0;
      for (; count < std::min(o.number(2), kMost); count++) given[count] = o.slot(1, static_cast<int>(count));
      break;
    case Bytecode::kCallProperty0:
    case Bytecode::kCallProperty1:
    case Bytecode::kCallProperty2:
      arguments = static_cast<uint64_t>(o.bytecode) - static_cast<uint64_t>(Bytecode::kCallProperty0);
      for (; count <= arguments; count++) given[count] = o.slot(1 + static_cast<int>(count));
      break;
    case Bytecode::kCallUndefinedReceiver:
      arguments = o.number(2);
      given[count++] = undefined;
      for (uint32_t n = 0; n < arguments && count < kMost; n++) given[count++] = o.slot(1, static_cast<int>(n));
      break;
    case Bytecode::kCallUndefinedReceiver0:
    case Bytecode::kCallUndefinedReceiver1:
    case Bytecode::kCallUndefinedReceiver2:
      arguments = static_cast<uint64_t>(o.bytecode) - static_cast<uint64_t>(Bytecode::kCallUndefinedReceiver0);
      given[count++] = undefined;
      for (uint64_t n = 0; n < arguments; n++) given[count++] = o.slot(1 + static_cast<int>(n));
      break;
    case Bytecode::kConstruct:
      arguments = o.number(2);
      given[count++] = undefined;
      for (uint32_t n = 0; n < arguments && count < kMost; n++) given[count++] = o.slot(1, static_cast<int>(n));
      break;
    default: return;
  }
  const Tagged<i::Object> callee = Behind(isolate, Tagged<i::Object>(o.slot(0)), o.bytecode == Bytecode::kConstruct, std::span(given), count, arguments);
  if (!i::IsJSFunction(callee) || i::IsScript(i::Cast<i::JSFunction>(callee)->shared()->script())) return;
  calls->Native(frame, scale == 1 ? offset : offset - 1, next, i::Cast<i::JSFunction>(callee), std::span<const Address>(given, count), arguments);
}

Tracer::Tracer(v8::Isolate* isolate, StreamWriter& writer) : Tracer(isolate, writer, Options()) {}
Tracer::Tracer(v8::Isolate* isolate, StreamWriter& writer, const Options& options)
    : impl_(std::make_unique<Impl>(reinterpret_cast<i::Isolate*>(isolate), writer, options)) {
  CHECK(!i::v8_flags.sparkplug && !i::v8_flags.maglev && !i::v8_flags.turbofan);
  CHECK_NULL(current);
  current = impl_.get();
  WriteBuild(writer, options.host, "ignition");
  if (options.level == Level::kCalls || options.level == Level::kCallsAndNatives) impl_->calls = std::make_unique<CallRecorder>(writer, options.host, options.limit);
  if (options.level == Level::kSteps) RecordSteps(options.limit);
  Address* table = reinterpret_cast<Address*>(impl_->isolate->interpreter()->dispatch_table_address());
  std::copy(table, table + kTableSize, impl_->saved);
  static const bool kept = [&] { std::copy(table, table + kPerScale, C1Handlers); return true; }();
  const bool quick = options.level == Level::kCalls && kept && std::equal(table, table + kPerScale, C1Handlers);
  void (*const stubs[])() = {quick ? C1EntryStub : C1DispatchStub1, C1DispatchStub2, C1DispatchStub4};
  for (int n = 0; n < kTableSize; n++) {
    const Bytecode b = n % kPerScale <= static_cast<int>(Bytecode::kLast) ? Bytecodes::FromByte(static_cast<uint8_t>(n % kPerScale)) : Bytecode::kIllegal;
    const bool matters = b == Bytecode::kReturn || b == Bytecode::kSuspendGenerator || b == Bytecode::kJumpLoop;
    if (quick && n >= kPerScale && !matters) continue;
    table[n] = reinterpret_cast<Address>(quick && matters && n < kPerScale ? C1DispatchStub1 : stubs[n / kPerScale]);
  }
}
void Tracer::Add(Part part) {
  impl_->parts.emplace(part.script, part);
  impl_->places.Forget();
}
void Tracer::FetchIn(int script, int start) {
  impl_->fetch_script = script;
  impl_->fetch_start = start;
}
void Tracer::CopyPrograms() { impl_->copies.Look(); }
void Tracer::Flush() {
  if (impl_->every_step) impl_->every_step->Flush();
  if (impl_->calls) impl_->calls->Flush();
}
Tracer::~Tracer() {
  std::copy(impl_->saved, impl_->saved + kTableSize, reinterpret_cast<Address*>(impl_->isolate->interpreter()->dispatch_table_address()));
  for (auto& [id, script] : impl_->scripts) i::GlobalHandles::Destroy(script.location());
  current = nullptr;
}
void Tracer::Override(std::map<uint64_t, int> loads, uint64_t steps) { impl_->overrides = std::move(loads); impl_->steps_after = steps; }
void Tracer::RecordSteps(uint64_t limit, bool every_value) {
  impl_->every_step = std::make_unique<StepRecorder>(impl_->writer, [impl = impl_.get()](Tagged<i::Object> o) { return impl->IdOf(o); }, limit, every_value, impl_->options.host);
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
