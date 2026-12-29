#ifndef V8_API_C1_WASM_CALLS_H_
#define V8_API_C1_WASM_CALLS_H_

#include <algorithm>
#include <bit>
#include <optional>

#include "src/api/c1-wasm-hook.h"
#include "src/base/atomicops.h"
#include "src/execution/arguments-inl.h"
#include "src/handles/global-handles-inl.h"
#include "src/numbers/conversions-inl.h"
#include "src/objects/bigint.h"
#include "src/objects/cell-inl.h"
#include "src/objects/fixed-array-inl.h"
#include "src/objects/js-array-inl.h"
#include "src/objects/oddball-inl.h"
#include "src/wasm/wasm-linkage.h"
#include "src/wasm/wasm-module.h"
#include "src/wasm/wasm-objects-inl.h"

// What the wrappers tell the recorder. Only runtime-wasm.cc includes this: the wrappers get here through the runtime functions that would
// otherwise compile a faster wrapper, because a runtime function of our own would mean compiling nearly all of V8 again.
namespace v8::internal {

std::atomic<v8::c1::WasmHook> g_c1_wasm_hook{nullptr};

// One moment of a call, with what is needed to answer questions about it. WasmCall::inside points here.
struct C1WasmMoment {
  DirectHandle<WasmTrustedInstanceData> instance;
  const wasm::CanonicalSig* sig;
  const uint8_t* params;        // Arguments already turned into WASM's own numbers, or null
  DirectHandle<Object> values;  // JavaScript values: a single one, or a FixedArray of them
  DirectHandle<Cell> budget;    // Below 0 while recording. -1 tells the hook; a lower number only counts up by one with each call.
  uint32_t skip = 0;            // How many of that list do not count: the receiver
};

namespace c1_wasm {

using Value = v8::c1::WasmValue;

// A JavaScript value as WASM will see it. Objects are left alone: turning one into a number runs script.
inline Value FromJS(wasm::CanonicalValueType type, std::optional<Tagged<Object>> found) {
  if (!found) return {Value::kUnread};
  Tagged<Object> v = *found;
  if (type.is_ref()) return {Value::kReference, 0, IsNull(v) || IsWasmNull(v)};
  if (type == wasm::kWasmI64) {
    return IsBigInt(v) ? Value{Value::kI64, static_cast<uint64_t>(Cast<BigInt>(v)->AsInt64())} : Value{Value::kUnread};
  }
  if (IsOddball(v)) v = Cast<Oddball>(v)->to_number();
  if (!IsNumber(v)) return {Value::kUnread};
  const double number = Object::NumberValue(Cast<Number>(v));
  if (type == wasm::kWasmI32) return {Value::kI32, static_cast<uint64_t>(int64_t{DoubleToInt32(number)})};
  if (type == wasm::kWasmF32) return {Value::kF32, std::bit_cast<uint64_t>(double{DoubleToFloat32(number)})};
  if (type == wasm::kWasmF64) return {Value::kF64, std::bit_cast<uint64_t>(number)};
  return {Value::kUnread};
}

inline Value FromSlot(wasm::CanonicalValueType type, const uint8_t* slot) {
  const Address at = reinterpret_cast<Address>(slot);
  if (type == wasm::kWasmI32) return {Value::kI32, static_cast<uint64_t>(int64_t{base::ReadUnalignedValue<int32_t>(at)})};
  if (type == wasm::kWasmI64) return {Value::kI64, base::ReadUnalignedValue<uint64_t>(at)};
  if (type == wasm::kWasmF32) return {Value::kF32, std::bit_cast<uint64_t>(double{base::ReadUnalignedValue<float>(at)})};
  if (type == wasm::kWasmF64) return {Value::kF64, base::ReadUnalignedValue<uint64_t>(at)};
  return {Value::kUnread};
}

// Reads the buffer that js-to-wasm.tq fills: integer registers, then floating point registers, then the stack. References come last there.
class ParamSlots {
 public:
  explicit ParamSlots(const uint8_t* buffer) : integers_(buffer), floats_(integers_ + kIntegers * kSlot), stack_(floats_ + kFloats * kSlot) {}
  const uint8_t* Next(wasm::CanonicalValueType type) {
    const bool is_float = type == wasm::kWasmF32 || type == wasm::kWasmF64;
    int& used = is_float ? used_floats_ : used_integers_;
    if (used < (is_float ? kFloats : kIntegers)) return (is_float ? floats_ : integers_) + kSlot * used++;
    return stack_ + kSlot * used_stack_++;
  }

 private:
  static_assert(kSystemPointerSize == 8, "On 32 bits an i64 takes two slots");
  static constexpr int kSlot = 8, kIntegers = arraysize(wasm::kGpParamRegisters) - 1, kFloats = arraysize(wasm::kFpParamRegisters);
  const uint8_t* const integers_;
  const uint8_t* const floats_;
  const uint8_t* const stack_;
  int used_integers_ = 0, used_floats_ = 0, used_stack_ = 0;
};

// Nothing when there should be several values and they are not in a plain list. V8 then asks the object for them, which runs script.
inline std::optional<Tagged<Object>> ValueAt(const C1WasmMoment& m, size_t i, size_t count) {
  Tagged<Object> v = *m.values;
  if (count > 1 && IsJSArray(v)) v = Cast<JSArray>(v)->elements();  // Several results come in one array.
  Tagged<FixedArray> list;
  if (!TryCast<FixedArray>(v, &list)) return count > 1 ? std::nullopt : std::optional(v);
  const uint32_t at = m.skip + static_cast<uint32_t>(i);
  return at < list->ulength().value() ? std::optional(list->get(at)) : std::nullopt;
}

}  // namespace c1_wasm

// `at` is null when an exception is on its way; then only `frame` is known.
inline bool C1TellWasm(Isolate* isolate, v8::c1::WasmCall::Phase phase, Address frame, bool into, int function, const C1WasmMoment* at) {
  const auto hook = g_c1_wasm_hook.load(std::memory_order_relaxed);
  if (!hook) return false;
  const int script = at && at->instance->has_instance_object() ? at->instance->module_object()->script()->id() : 0;
  return hook({reinterpret_cast<v8::Isolate*>(isolate), phase, frame, into, script, static_cast<uint32_t>(function), at});
}

void C1TellWasmThrew(Isolate* isolate, Address frame) { C1TellWasm(isolate, v8::c1::WasmCall::kThrew, frame, false, 0, nullptr); }

// The wrappers in js-to-wasm.tq and wasm-to-js.tq give: their data, their frame, then for the beginning of a call something that is not 0
// and the arguments, and for its end 0 and the result. Addresses travel as small integers, which the garbage collector leaves alone.
inline v8::c1::WasmCall::Phase C1PhaseOf(const RuntimeArguments& args) {
  return args[2].ptr() ? v8::c1::WasmCall::kBegin : v8::c1::WasmCall::kReturned;
}

// The third argument is the buffer with the converted arguments, the fourth holds the references among them.
inline Tagged<Object> C1JSToWasmCall(Isolate* isolate, const RuntimeArguments& args) {
  HandleScope scope(isolate);
  auto data = SbxCast<WasmExportedFunctionData>(TrustedCast<TrustedObject>(args[0]));
  const C1WasmMoment at{direct_handle(data->instance_data(), isolate), data->internal()->sig(), reinterpret_cast<const uint8_t*>(args[2].ptr()),
                        direct_handle(args[3], isolate), direct_handle(data->wrapper_budget(), isolate)};
  return isolate->heap()->ToBoolean(C1TellWasm(isolate, C1PhaseOf(args), args[1].ptr(), true, data->function_index(), &at));
}

inline Tagged<Object> C1WasmToJSCall(Isolate* isolate, const RuntimeArguments& args) {
  HandleScope scope(isolate);
  auto data = SbxCast<WasmImportData>(TrustedCast<TrustedObject>(args[0]));
  // A function made with `new WebAssembly.Function`, which is still behind a flag, belongs to no module.
  if (!data->has_importing_instance_data()) return ReadOnlyRoots(isolate).false_value();
  const auto phase = C1PhaseOf(args);
  const C1WasmMoment at{direct_handle(data->importing_instance_data(), isolate), data->sig(), nullptr, direct_handle(args[3], isolate),
                        direct_handle(data->wrapper_budget(), isolate), phase == v8::c1::WasmCall::kBegin ? 1u : 0u};
  const int import = static_cast<int>(C1ImportNumber::decode(data->bit_field()));
  return isolate->heap()->ToBoolean(C1TellWasm(isolate, phase, args[1].ptr(), false, import, &at));
}

}  // namespace v8::internal

namespace v8::c1 {

bool SetWasmHook(WasmHook hook) {
  namespace i = v8::internal;
  i::g_c1_wasm_hook.store(hook, std::memory_order_relaxed);
  return !i::v8_flags.turbo_inline_js_wasm_calls && !i::v8_flags.wasm_in_js_inlining_wrapper && !i::v8_flags.wasm_jitless;
}

static v8::internal::Tagged<v8::internal::Cell> CellOf(WasmCounter counter) {
  namespace i = v8::internal;
  return i::Cast<i::Cell>(i::Tagged<i::Object>(*reinterpret_cast<i::Address*>(counter)));
}
WasmCounter NewWasmCounter(const WasmCall& call) {
  namespace i = v8::internal;
  auto* isolate = reinterpret_cast<i::Isolate*>(call.isolate);
  return reinterpret_cast<WasmCounter>(isolate->global_handles()->Create(*static_cast<const i::C1WasmMoment*>(call.inside)->budget).location());
}
bool IsWasmCounterOf(WasmCounter counter, const WasmCall& call) {
  return CellOf(counter) == *static_cast<const v8::internal::C1WasmMoment*>(call.inside)->budget;
}
void LetWasmCallsPass(WasmCounter counter, uint32_t calls) { CellOf(counter)->set_value(v8::internal::Smi::FromInt(-1 - static_cast<int>(calls))); }
uint32_t WasmCallsLeft(WasmCounter counter) { return static_cast<uint32_t>(-1 - v8::internal::Smi::ToInt(CellOf(counter)->value())); }
void DropWasmCounter(WasmCounter counter) { v8::internal::GlobalHandles::Destroy(reinterpret_cast<v8::internal::Address*>(counter)); }

size_t WasmValues(const WasmCall& call, std::span<WasmValue> out) {
  namespace i = v8::internal;
  const auto& at = *static_cast<const i::C1WasmMoment*>(call.inside);
  const bool begins = call.phase == WasmCall::kBegin;
  const size_t count = begins ? at.sig->parameter_count() : at.sig->return_count();
  i::c1_wasm::ParamSlots slots(at.params);
  for (size_t n = 0; n < std::min(count, out.size()); n++) {
    const auto type = begins ? at.sig->GetParam(n) : at.sig->GetReturn(n);
    out[n] = at.params && !type.is_ref() ? i::c1_wasm::FromSlot(type, slots.Next(type)) : i::c1_wasm::FromJS(type, i::c1_wasm::ValueAt(at, n, count));
  }
  return count;
}

std::span<const uint8_t> WasmBytes(const WasmCall& call) {
  const auto bytes = static_cast<const v8::internal::C1WasmMoment*>(call.inside)->instance->native_module()->wire_bytes();
  return {bytes.begin(), bytes.size()};
}

WasmNames NamesOf(const WasmCall& call) {
  namespace i = v8::internal;
  auto* native_module = static_cast<const i::C1WasmMoment*>(call.inside)->instance->native_module();
  const i::wasm::WasmModule* module = native_module->module();
  const i::wasm::ModuleWireBytes bytes(native_module->wire_bytes());
  auto text = [&](i::wasm::WireBytesRef ref) {
    const i::wasm::WasmName name = bytes.GetNameOrNull(ref);
    return std::string_view(name.begin(), name.size());
  };
  if (!call.into) {
    for (const auto& import : module->import_table) {
      if (import.kind == i::wasm::kExternalFunction && import.index == call.function) return {text(import.module_name), text(import.field_name)};
    }
  }
  for (const auto& e : module->export_table) {
    if (e.kind == i::wasm::kExternalFunction && e.index == call.function) return {{}, text(e.name)};
  }
  return {{}, text(module->lazily_generated_names.LookupFunctionName(bytes, call.function))};
}

size_t CopyWasmMemory(const WasmCall& call, uint64_t address, uint64_t length, std::span<uint8_t> out) {
  namespace i = v8::internal;
  const auto& instance = static_cast<const i::C1WasmMoment*>(call.inside)->instance;
  if (instance->module()->memories.empty()) return 0;
  // Memory never shrinks and shared memory never moves, so what fits now stays readable. Another thread can be writing to it.
  const size_t size = instance->memory_size(0);
  if (address > size || length > size - address) return 0;
  const size_t n = std::min<uint64_t>(out.size(), length);
  v8::base::Relaxed_Memcpy(reinterpret_cast<v8::base::Atomic8*>(out.data()), reinterpret_cast<const v8::base::Atomic8*>(instance->memory_base(0) + address), n);
  return n;
}

}  // namespace v8::c1

#endif  // V8_API_C1_WASM_CALLS_H_
