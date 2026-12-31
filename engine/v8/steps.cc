#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers  // Reads bytecode where V8 keeps it.
#endif

#include "steps.h"

#include <algorithm>
#include <cstdio>
#include <map>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "../answers.h"
#include "known_objects.h"
#include "src/api/api-inl.h"
#include "src/execution/frame-constants.h"
#include "src/interpreter/bytecode-decoder.h"
#include "src/interpreter/bytecode-register.h"
#include "src/objects/bytecode-array-inl.h"
#include "src/objects/contexts-inl.h"
#include "src/objects/elements-kind.h"
#include "src/objects/js-array-buffer-inl.h"
#include "src/objects/js-array-inl.h"
#include "src/objects/js-function-inl.h"
#include "src/objects/oddball-inl.h"
#include "src/objects/scope-info-inl.h"
#include "src/objects/script-inl.h"
#include "src/objects/shared-function-info-inl.h"
#include "src/objects/string-inl.h"

namespace c1 {
namespace i = v8::internal;
using i::Address;
using i::Tagged;
using i::interpreter::Bytecode;
using i::interpreter::BytecodeDecoder;
using i::interpreter::Bytecodes;
using i::interpreter::OperandScale;
using i::interpreter::OperandType;
using i::interpreter::Register;

namespace {
constexpr int kMostText = 1024;           // Of a text a script makes while it runs. How long it really is, is always said.
constexpr int kMostConstant = 4 << 20;    // Of a text written in the script: a VM can keep its whole program there.

constexpr int kMostWords = 256;           // Of a BigInt, with 64 bits each. One that is longer counts as not kept.

uint64_t ZigZag(int64_t v) { return static_cast<uint64_t>(v) << 1 ^ static_cast<uint64_t>(v >> 63); }

std::u16string TextOf(Tagged<i::String> s, int most) {
  std::u16string out(std::min<int>(s->length(), most), u'\0');
  if (!out.empty()) i::String::WriteToFlat(s, reinterpret_cast<uint16_t*>(out.data()), 0, static_cast<uint32_t>(out.size()));
  return out;
}
void AppendJson(std::string& out, std::u16string_view text) {
  out += '"';
  for (const char16_t c : text) {
    if (c >= 32 && c < 127 && c != '"' && c != '\\') { out += static_cast<char>(c); continue; }
    char escaped[8];
    std::snprintf(escaped, sizeof(escaped), "\\u%04x", c);
    out += escaped;
  }
  out += '"';
}
void AppendNumber(std::string& out, double v) {
  char text[40];
  std::snprintf(text, sizeof(text), "%.17g", v);
  // JSON has no word for these.
  if (std::isfinite(v) && !(v == 0 && std::signbit(v))) out += text;
  else out += std::isnan(v) ? "{\"number\":\"NaN\"}" : v == 0 ? "{\"number\":\"-0\"}" : v > 0 ? "{\"number\":\"Infinity\"}" : "{\"number\":\"-Infinity\"}";
}

// A BigInt without its sign, the lowest word first. Nothing when it is too long.
struct Words { bool is_negative = false; std::vector<uint64_t> all; };
std::optional<Words> WordsOf(Tagged<i::Object> o) {
  i::Isolate* const isolate = i::Isolate::Current();
  i::HandleScope scope(isolate);
  const v8::Local<v8::BigInt> big = v8::Utils::ToLocal(i::direct_handle(i::Cast<i::BigInt>(o), isolate));
  int count = big->WordCount(), sign = 0;
  if (count > kMostWords) return std::nullopt;
  Words words;
  words.all.resize(count);
  big->ToWordsArray(&sign, &count, words.all.data());
  words.is_negative = sign != 0;
  return words;
}
void AppendBigInt(std::string& out, const Words& words) {
  out += words.is_negative ? "{\"bigint\":\"-0x" : "{\"bigint\":\"0x";
  if (words.all.empty()) out += '0';
  for (size_t n = words.all.size(); n > 0; n--) {
    char digits[20];
    std::snprintf(digits, sizeof(digits), n == words.all.size() ? "%llx" : "%016llx", static_cast<unsigned long long>(words.all[n - 1]));
    out += digits;
  }
  out += "\"}";
}

// What a typed array makes of a number that is stored in it.
const char* ElementOf(i::ElementsKind kind) {
  switch (kind) {
    case i::INT8_ELEMENTS: case i::RAB_GSAB_INT8_ELEMENTS: return "i8";
    case i::UINT8_ELEMENTS: case i::RAB_GSAB_UINT8_ELEMENTS: return "u8";
    case i::UINT8_CLAMPED_ELEMENTS: case i::RAB_GSAB_UINT8_CLAMPED_ELEMENTS: return "clamped";
    case i::INT16_ELEMENTS: case i::RAB_GSAB_INT16_ELEMENTS: return "i16";
    case i::UINT16_ELEMENTS: case i::RAB_GSAB_UINT16_ELEMENTS: return "u16";
    case i::INT32_ELEMENTS: case i::RAB_GSAB_INT32_ELEMENTS: return "i32";
    case i::UINT32_ELEMENTS: case i::RAB_GSAB_UINT32_ELEMENTS: return "u32";
    case i::FLOAT32_ELEMENTS: case i::RAB_GSAB_FLOAT32_ELEMENTS: return "f32";
    case i::FLOAT64_ELEMENTS: case i::RAB_GSAB_FLOAT64_ELEMENTS: return "f64";
    default: return "";
  }
}

enum class Slot { kNone, kNamed, kCurrent };  // Which context a bytecode uses: the one in its first operand, or the frame's own
Slot ContextOf(Bytecode b) {
  switch (b) {
    case Bytecode::kLdaContextSlotNoCell: case Bytecode::kLdaContextSlot: case Bytecode::kLdaImmutableContextSlot:
    case Bytecode::kStaContextSlotNoCell: case Bytecode::kStaContextSlot: return Slot::kNamed;
    case Bytecode::kLdaCurrentContextSlotNoCell: case Bytecode::kLdaCurrentContextSlot: case Bytecode::kLdaImmutableCurrentContextSlot:
    case Bytecode::kStaCurrentContextSlotNoCell: case Bytecode::kStaCurrentContextSlot: return Slot::kCurrent;
    default: return Slot::kNone;
  }
}
// Whether what this bytecode gives follows from its inputs. Calculations with numbers do, and so do constants and copies.
enum class Gives { kKnown, kKnownForNumbers, kUnknown };
Gives WhatItGives(Bytecode b) {
  if (Bytecodes::IsShortStar(b) || Bytecodes::IsJump(b) || Bytecodes::IsSwitch(b)) return Gives::kKnown;
  switch (b) {
    case Bytecode::kLdar: case Bytecode::kLdaZero: case Bytecode::kLdaSmi: case Bytecode::kLdaUndefined: case Bytecode::kLdaNull: case Bytecode::kLdaTheHole:
    case Bytecode::kLdaTrue: case Bytecode::kLdaFalse: case Bytecode::kStar: case Bytecode::kMov: case Bytecode::kPushContext: case Bytecode::kPopContext:
    case Bytecode::kStaContextSlotNoCell: case Bytecode::kStaContextSlot: case Bytecode::kStaCurrentContextSlotNoCell: case Bytecode::kStaCurrentContextSlot:
    case Bytecode::kToBoolean: case Bytecode::kToBooleanLogicalNot: case Bytecode::kLogicalNot: case Bytecode::kTestNull: case Bytecode::kTestUndefined:
    case Bytecode::kTestEqualStrict: case Bytecode::kTestReferenceEqual: case Bytecode::kThrowReferenceErrorIfTdzHole:
      return Gives::kKnown;
    case Bytecode::kAdd: case Bytecode::kSub: case Bytecode::kMul: case Bytecode::kDiv: case Bytecode::kMod: case Bytecode::kExp: case Bytecode::kBitwiseOr:
    case Bytecode::kBitwiseXor: case Bytecode::kBitwiseAnd: case Bytecode::kShiftLeft: case Bytecode::kShiftRight: case Bytecode::kShiftRightLogical:
    case Bytecode::kTestEqual: case Bytecode::kTestLessThan: case Bytecode::kTestGreaterThan: case Bytecode::kTestLessThanOrEqual:
    case Bytecode::kTestGreaterThanOrEqual:
    case Bytecode::kAddSmi: case Bytecode::kSubSmi: case Bytecode::kMulSmi: case Bytecode::kDivSmi: case Bytecode::kModSmi: case Bytecode::kExpSmi:
    case Bytecode::kBitwiseOrSmi: case Bytecode::kBitwiseXorSmi: case Bytecode::kBitwiseAndSmi: case Bytecode::kShiftLeftSmi: case Bytecode::kShiftRightSmi:
    case Bytecode::kShiftRightLogicalSmi: case Bytecode::kInc: case Bytecode::kDec: case Bytecode::kNegate: case Bytecode::kBitwiseNot:
    case Bytecode::kToNumber: case Bytecode::kToNumeric:
      return Gives::kKnownForNumbers;
    default: return Gives::kUnknown;
  }
}
}  // namespace

struct StepRecorder::Impl {
  Impl(StreamWriter& writer, IdOf id_of, uint64_t limit, bool every_value, const TraceHost& host)
      : writer(writer), id_of(std::move(id_of)), every_value(every_value), host(host), blocks(writer, host, Kind::kSteps, limit) {}

  struct Frame { Address address; uint32_t code; int next; Bytecode last; bool wants; };

  void PutValue(Packer& to, Tagged<i::Object> o) {
    if (i::IsNumber(o)) {
      const double v = i::Object::NumberValue(o);
      const int64_t whole = std::abs(v) < 1e15 ? static_cast<int64_t>(v) : 0;
      if (static_cast<double>(whole) == v && !(v == 0 && std::signbit(v))) { to.Varint(4); to.Varint(ZigZag(whole)); return; }
      to.Varint(5);
      to.Varint(std::bit_cast<uint64_t>(v) >> 32);
      to.Varint(std::bit_cast<uint64_t>(v) & 0xffffffff);
      return;
    }
    if (i::IsUndefined(o)) { to.Varint(0); return; }
    if (i::IsNull(o)) { to.Varint(1); return; }
    if (i::IsFalse(o)) { to.Varint(2); return; }
    if (i::IsTrue(o)) { to.Varint(3); return; }
    if (i::IsBigInt(o)) { PutBigInt(to, o); return; }
    const bool text = i::IsString(o);
    if (!text && !i::IsJSReceiver(o)) { to.Varint(9); return; }
    const uint32_t id = id_of(o);
    if (IsFirst(defined, id)) Define(id, o);
    to.Varint(text ? 6 : 7);
    to.Varint(id);
  }
  // How many pieces of 32 bits times 2, and 1 more for one below 0; then the pieces, the lowest first.
  void PutBigInt(Packer& to, Tagged<i::Object> o) {
    const std::optional<Words> words = WordsOf(o);
    if (!words) { to.Varint(9); return; }
    to.Varint(8);
    to.Varint(words->all.size() * 2 << 1 | (words->is_negative ? 1 : 0));
    for (const uint64_t word : words->all) { to.Varint(word & 0xffffffff); to.Varint(word >> 32); }
  }
  void Text(std::u16string_view text) {
    out.Varint(text.size());
    for (const char16_t c : text) out.Varint(c);
  }
  void Define(uint32_t id, Tagged<i::Object> o) {
    out.Varint(3);
    if (i::IsString(o)) {
      Tagged<i::String> s = i::Cast<i::String>(o);
      out.Varint(1); out.Varint(id); out.Varint(s->length());
      Text(TextOf(s, kMostText));
      return;
    }
    out.Varint(0); out.Varint(id);
    std::string what = "object", about;
    if (i::IsJSFunction(o)) {
      Tagged<i::SharedFunctionInfo> shared = i::Cast<i::JSFunction>(o)->shared();
      if (i::IsScript(shared->script())) {
        what = "function";
        about = std::to_string(i::Cast<i::Script>(shared->script())->id()) + ":" + std::to_string(shared->StartPosition());
      } else {
        what = "native";
        for (const char16_t c : TextOf(shared->Name(), 100)) about += static_cast<char>(c);
      }
    } else if (i::IsJSBoundFunction(o)) {
      // f.bind(x, ...): the function that runs in the end, and how many arguments were bound on the way.
      what = "bound";
      int bound = 0;
      Tagged<i::Object> target = o;
      while (i::IsJSBoundFunction(target)) {
        bound += static_cast<int>(i::Cast<i::JSBoundFunction>(target)->bound_arguments()->length().value());
        target = i::Cast<i::JSBoundFunction>(target)->bound_target_function();
      }
      if (i::IsJSFunction(target)) {
        Tagged<i::SharedFunctionInfo> shared = i::Cast<i::JSFunction>(target)->shared();
        if (i::IsScript(shared->script())) {
          about = std::to_string(i::Cast<i::Script>(shared->script())->id()) + ":" + std::to_string(shared->StartPosition());
          if (bound) about += "+" + std::to_string(bound);
        }
      }
    } else if (i::IsJSArray(o)) {
      what = "Array";
      about = std::to_string(static_cast<uint64_t>(i::Object::NumberValue(i::Cast<i::JSArray>(o)->length())));
    } else if (i::IsJSTypedArray(o)) {
      what = "typed";
      about = ElementOf(i::Cast<i::JSTypedArray>(o)->GetElementsKind());
    } else if (i::IsJSReceiver(o)) {
      // An object of the browser goes by its interface, such as Navigator.
      Tagged<i::Object> made = i::Cast<i::JSReceiver>(o)->map()->GetConstructor();
      if (i::IsJSFunction(made) && i::Cast<i::JSFunction>(made)->shared()->IsApiFunction())
        for (const char16_t c : TextOf(i::Cast<i::JSFunction>(made)->shared()->Name(), 100)) about += static_cast<char>(c);
    }
    out.Text(what);
    out.Text(about);
  }

  // Whether `id` was not in the list. The numbers are given one after the other, so a bit for each is small.
  static bool IsFirst(std::vector<bool>& seen, uint32_t id) {
    if (id >= seen.size()) seen.resize(std::max<size_t>(id + 1, seen.size() * 2));
    if (seen[id]) return false;
    seen[id] = true;
    return true;
  }

  uint32_t NumberOf(Tagged<i::BytecodeArray> array, Tagged<i::JSFunction> function) {
    if (!isolate) isolate = i::Isolate::Current();
    if (const uint32_t* number = numbers.Find(isolate, function)) return *number;
    Tagged<i::SharedFunctionInfo> shared = function->shared();
    Tagged<i::Script> script = i::Cast<i::Script>(shared->script());
    // Pages of one process can share a script, and then each has its own functions made of the same code.
    const uint32_t realm = host.realm ? host.realm(isolate, function->native_context().ptr()) : 0;
    // Not by its position: the constructor of a class, what sets its fields and its private methods can begin at the same place.
    const uint64_t key = static_cast<uint64_t>(script->id()) << 32 | static_cast<uint32_t>(shared->function_literal_id(v8::kRelaxedLoad));
    const auto [found, fresh] = codes.try_emplace({key, realm}, static_cast<uint32_t>(codes.size() + 1));
    if (fresh) blocks.Beside([&] { WriteCode(found->second, realm, script->id(), shared, array); });
    if (realm || !host.realm) numbers.Keep(function, found->second);  // A page that has no number yet can get one
    return found->second;
  }
  void WriteCode(uint32_t number, uint32_t realm, int script, Tagged<i::SharedFunctionInfo> shared, Tagged<i::BytecodeArray> array);

  template <typename Read>
  void Step(Tagged<i::Object> accumulator, int offset, Tagged<i::BytecodeArray> array, Tagged<i::JSFunction> function, Address address, int width, Read slot) {
    const uint8_t* at = reinterpret_cast<const uint8_t*>(array->GetFirstBytecodeAddress()) + offset;
    const Bytecode b = Bytecodes::FromByte(*at);
    if (Bytecodes::IsPrefixScalingBytecode(b)) return;  // The next dispatch brings its operands.
    blocks.Turn();
    const OperandScale scale = static_cast<OperandScale>(width);
    const int start = width == 1 ? offset : offset - 1;  // With its prefix, which is also where jumps go to
    const uint32_t code = NumberOf(array, function);
    uint64_t ended = 0;
    while (!frames.empty() && frames.back().address < address) { frames.pop_back(); ended++; }
    // A function that a built-in calls again and again gets the same place on the stack each time.
    const bool first = start == 0 && (frames.empty() || frames.back().address != address || frames.back().last != Bytecode::kJumpLoop);
    if (first || frames.empty() || frames.back().address != address || frames.back().code != code) {
      if (!frames.empty() && frames.back().address == address) { frames.pop_back(); ended++; }
      Packer& body = Empty();
      const int count = array->parameter_count();
      for (int n = 0; n < count; n++) PutValue(body, slot(Register::FromParameterIndex(n).ToOperand() * i::kSystemPointerSize));
      out.Varint(ended << 2 | 1);
      out.Varint(code);
      out.Varint(count);
      Append(body);
      frames.push_back({address, code, 0, Bytecode::kIllegal, false});
      ended = 0;
    }
    Frame& frame = frames.back();
    const int moved = start - frame.next;
    // Somewhere else without a jump: an error was caught here, and it is in the accumulator.
    const bool caught = frame.last != Bytecode::kIllegal && moved != 0 && moved != 1 && !Bytecodes::IsJump(frame.last) && !Bytecodes::IsSwitch(frame.last);
    const bool value = frame.wants || caught;
    Packer& body = Empty();
    if (value) PutValue(body, accumulator);
    const Slot context = ContextOf(b);
    auto operand = [&](int n) { return reinterpret_cast<Address>(at) + Bytecodes::GetOperandOffset(b, n, scale); };
    auto reg = [&](int n) { return slot(BytecodeDecoder::DecodeRegisterOperand(operand(n), Bytecodes::GetOperandType(b, n), scale).ToOperand() * i::kSystemPointerSize); };
    if (context != Slot::kNone) {
      Tagged<i::Object> where = context == Slot::kNamed ? reg(0) : slot(Register::current_context().ToOperand() * i::kSystemPointerSize);
      if (i::IsContext(where)) {
        Tagged<i::Context> c = i::Cast<i::Context>(where);
        if (context == Slot::kNamed) for (uint32_t depth = BytecodeDecoder::DecodeUnsignedOperand(operand(2), Bytecodes::GetOperandType(b, 2), scale); depth; depth--) c = c->previous();
        const uint32_t id = id_of(c);
        body.Varint(id);
        if (host.now && IsFirst(named, id)) blocks.Beside([&] { WriteNames(id, c); });
      } else {
        body.Varint(0);
      }
    }
    if (ended) out.Varint(ended << 2 | 2);
    out.Varint((ZigZag(moved) << 1 | (value ? 1 : 0)) << 2);
    Append(body);

    frame.next = offset + Bytecodes::Size(b, scale);
    frame.last = b;
    const Gives gives = WhatItGives(b);
    frame.wants = every_value || gives == Gives::kUnknown;
    if (gives == Gives::kKnownForNumbers && !every_value) {
      const bool two = Bytecodes::NumberOfOperands(b) && Bytecodes::GetOperandType(b, 0) == OperandType::kReg;
      frame.wants = !i::IsNumber(accumulator) || (two && !i::IsNumber(reg(0)));
    }
    if (blocks.size() >= TraceOut::kPiece) Flush();
  }
  // What the script calls the variables that closures share. V8 forgets the names of all others.
  void WriteNames(uint32_t id, Tagged<i::Context> context) {
    i::DisallowGarbageCollection no_gc;
    Tagged<i::ScopeInfo> scope = context->scope_info();
    std::string json = "[";
    for (auto it : i::ScopeInfo::IterateLocalNames(scope, no_gc)) {
      if (json.size() > 1) json += ',';
      json += "[" + std::to_string(scope->ContextHeaderLength() + it->index()) + ",";
      AppendJson(json, TextOf(it->name(), 200));
      json += "]";
    }
    if (json.size() == 1) return;
    writer.Begin(Kind::kContextNames, 0, host.now()).U64(Id::kObject, id).Latin1(Id::kValue, json + "]").Commit();
  }
  // What belongs behind the head of an entry. Definitions that it needs go out before, so it has a place of its own.
  Packer& Empty() {
    behind.out().clear();
    return behind;
  }
  void Append(Packer& body) { out.out().insert(out.out().end(), body.out().begin(), body.out().end()); }
  void Flush() { blocks.Flush(); }

  StreamWriter& writer;
  IdOf id_of;
  const bool every_value;
  const TraceHost host;
  TraceOut blocks;
  Packer& out = blocks.out();
  std::vector<Frame> frames;
  std::map<std::pair<uint64_t, uint32_t>, uint32_t> codes;
  std::vector<bool> defined;  // Objects and texts
  std::vector<bool> named;    // Contexts
  KnownObjects<uint32_t, 256> numbers;  // Of functions
  i::Isolate* isolate = nullptr;
  Packer behind;
};

// The bytecode of one function as JSON: {"params", "length", "code": [[offset, name, operands...]], "constants"}. Registers are texts such as "r1",
// "a0" or "<this>"; a row of registers is its first and how many. A jump ends with its target.
void StepRecorder::Impl::WriteCode(uint32_t number, uint32_t realm, int script, Tagged<i::SharedFunctionInfo> shared, Tagged<i::BytecodeArray> array) {
  std::string json = "{\"params\":" + std::to_string(array->parameter_count()) + ",\"length\":" + std::to_string(array->length()) + ",\"code\":[";
  const uint8_t* first = reinterpret_cast<const uint8_t*>(array->GetFirstBytecodeAddress());
  Tagged<i::TrustedFixedArray> pool = array->constant_pool();
  for (int at = 0; at < array->length();) {
    const int start = at;
    OperandScale scale = OperandScale::kSingle;
    Bytecode b = Bytecodes::FromByte(first[at]);
    if (Bytecodes::IsPrefixScalingBytecode(b)) { scale = Bytecodes::PrefixBytecodeToOperandScale(b); b = Bytecodes::FromByte(first[++at]); }
    if (json.back() == ']') json += ',';
    json += "[" + std::to_string(start) + ",\"" + Bytecodes::ToString(b) + "\"";
    uint32_t unsigned_first = 0;
    for (int n = 0; n < Bytecodes::NumberOfOperands(b); n++) {
      const OperandType type = Bytecodes::GetOperandType(b, n);
      const Address operand = reinterpret_cast<Address>(first + at) + Bytecodes::GetOperandOffset(b, n, scale);
      json += ',';
      if (Bytecodes::IsRegisterOperandType(type)) json += "\"" + BytecodeDecoder::DecodeRegisterOperand(operand, type, scale).ToString() + "\"";
      else if (type == OperandType::kImm) json += std::to_string(BytecodeDecoder::DecodeSignedOperand(operand, type, scale));
      else {
        const uint32_t v = BytecodeDecoder::DecodeUnsignedOperand(operand, type, scale);
        if (n == 0) unsigned_first = v;
        json += std::to_string(v);
      }
    }
    if (Bytecodes::IsJump(b)) {
      int distance = Bytecodes::IsJumpConstant(b) ? i::Smi::ToInt(i::Cast<i::Smi>(pool->get(unsigned_first))) : static_cast<int>(unsigned_first);
      if (b == Bytecode::kJumpLoop) distance = -distance;
      json += "," + std::to_string(at + distance);
    }
    json += ']';
    at += Bytecodes::Size(b, scale);
  }
  json += "],\"constants\":[";
  for (uint32_t n = 0; n < pool->length().value(); n++) {
    if (n) json += ',';
    Tagged<i::Object> c = pool->get(n);
    if (i::IsNumber(c)) AppendNumber(json, i::Object::NumberValue(c));
    else if (i::IsString(c)) AppendJson(json, TextOf(i::Cast<i::String>(c), kMostConstant));
    else if (const auto words = i::IsBigInt(c) ? WordsOf(c) : std::nullopt) AppendBigInt(json, *words);
    else if (i::IsSharedFunctionInfo(c)) json += "{\"function\":" + std::to_string(i::Cast<i::SharedFunctionInfo>(c)->StartPosition()) + "}";
    else json += "null";
  }
  json += "]}";
  std::string name;
  for (const char16_t c : TextOf(shared->Name(), 200)) name += c < 128 ? static_cast<char>(c) : '?';
  if (host.wait) host.wait();
  writer.Begin(Kind::kFunctionCode, realm, host.now ? host.now() : 0).U64(Id::kObject, number).U64(Id::kScript, script).U64(Id::kFunction, shared->StartPosition())
      .U64(Id::kEnd, shared->EndPosition()).Latin1(Id::kName, name).Latin1(Id::kValue, json).Commit();
}

StepRecorder::StepRecorder(StreamWriter& writer, IdOf id_of, uint64_t limit, bool every_value, const TraceHost& host)
    : impl_(std::make_unique<Impl>(writer, std::move(id_of), limit, every_value, host)) {}
StepRecorder::~StepRecorder() = default;
void StepRecorder::Flush() { impl_->Flush(); }
bool StepRecorder::full() { return impl_->blocks.full(); }
void StepRecorder::OnDispatch(Tagged<i::Object> accumulator, int offset, Tagged<i::BytecodeArray> array, Tagged<i::JSFunction> function, Address frame, int width) {
  impl_->Step(accumulator, offset, array, function, frame, width, [frame](int from) { return Tagged<i::Object>(*reinterpret_cast<Address*>(frame + from)); });
}

}  // namespace c1
