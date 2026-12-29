#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers  // Reads bytecode where V8 keeps it.
#endif

#include "program_copies.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <map>
#include <vector>

#include "src/objects/elements-kind.h"
#include "src/objects/fixed-array-inl.h"
#include "src/objects/js-array-buffer-inl.h"
#include "src/objects/js-array-inl.h"
#include "src/objects/string-inl.h"

namespace c1 {
namespace {
namespace i = v8::internal;
using i::Tagged;

// A program as numbers. What is no number, such as a hole or an object in a list, is NaN here.
struct Elements {
  const char* type = "";
  uint64_t length = 0;
  std::vector<double> values;
};

const char* TypeOf(i::ElementsKind kind, size_t& bytes) {
  switch (kind) {
    case i::INT8_ELEMENTS: bytes = 1; return "i8";
    case i::UINT8_ELEMENTS: bytes = 1; return "u8";
    case i::UINT8_CLAMPED_ELEMENTS: bytes = 1; return "clamped";
    case i::INT16_ELEMENTS: bytes = 2; return "i16";
    case i::UINT16_ELEMENTS: bytes = 2; return "u16";
    case i::INT32_ELEMENTS: bytes = 4; return "i32";
    case i::UINT32_ELEMENTS: bytes = 4; return "u32";
    case i::FLOAT32_ELEMENTS: bytes = 4; return "f32";
    case i::FLOAT64_ELEMENTS: bytes = 8; return "f64";
    default: return nullptr;
  }
}
template <typename T>
double As(const uint8_t* at) {
  T v;
  std::memcpy(&v, at, sizeof(v));
  return static_cast<double>(v);
}
double Element(i::ElementsKind kind, const uint8_t* at) {
  switch (kind) {
    case i::INT8_ELEMENTS: return As<int8_t>(at);
    case i::INT16_ELEMENTS: return As<int16_t>(at);
    case i::UINT16_ELEMENTS: return As<uint16_t>(at);
    case i::INT32_ELEMENTS: return As<int32_t>(at);
    case i::UINT32_ELEMENTS: return As<uint32_t>(at);
    case i::FLOAT32_ELEMENTS: return As<float>(at);
    case i::FLOAT64_ELEMENTS: return As<double>(at);
    default: return As<uint8_t>(at);
  }
}

// `count` elements from `first` on. False when the object is nothing a program is kept in.
bool Take(Tagged<i::Object> object, uint64_t first, uint64_t count, Elements& to) {
  if (i::IsJSTypedArray(object)) {
    Tagged<i::JSTypedArray> array = i::Cast<i::JSTypedArray>(object);
    size_t bytes = 0;
    const i::ElementsKind kind = array->GetElementsKind();
    const char* type = TypeOf(kind, bytes);
    if (!type || array->WasDetached() || array->IsVariableLength()) return false;
    to.type = type;
    to.length = array->byte_length() / bytes;
    const auto* data = static_cast<const uint8_t*>(array->DataPtr());
    for (uint64_t n = first; n < to.length && n - first < count; n++) to.values.push_back(Element(kind, data + n * bytes));
    return true;
  }
  if (i::IsJSArray(object)) {
    Tagged<i::JSArray> array = i::Cast<i::JSArray>(object);
    const i::ElementsKind kind = array->GetElementsKind();
    const double length = i::Object::NumberValue(array->length());
    to.type = "Array";
    to.length = static_cast<uint64_t>(length);
    Tagged<i::FixedArrayBase> store = array->elements();
    const uint64_t kept = std::min<uint64_t>(to.length, static_cast<uint64_t>(store->length().value()));
    if (i::IsDoubleElementsKind(kind) && i::IsFixedDoubleArray(store)) {
      Tagged<i::FixedDoubleArray> numbers = i::Cast<i::FixedDoubleArray>(store);
      for (uint64_t n = first; n < kept && n - first < count; n++)
        to.values.push_back(numbers->is_the_hole(static_cast<int>(n)) ? std::nan("") : numbers->get_scalar(static_cast<int>(n)));
      return true;
    }
    if (!i::IsSmiOrObjectElementsKind(kind) || !i::IsFixedArray(store)) return false;
    Tagged<i::FixedArray> values = i::Cast<i::FixedArray>(store);
    for (uint64_t n = first; n < kept && n - first < count; n++) {
      Tagged<i::Object> v = values->get(static_cast<int>(n));
      to.values.push_back(i::IsNumber(v) ? i::Object::NumberValue(v) : std::nan(""));
    }
    return true;
  }
  if (i::IsString(object)) {
    Tagged<i::String> text = i::Cast<i::String>(object);
    to.type = "string";
    to.length = text->length();
    if (first >= to.length) return true;
    std::u16string units(static_cast<size_t>(std::min(count, to.length - first)), u'\0');
    i::String::WriteToFlat(text, reinterpret_cast<uint16_t*>(units.data()), static_cast<uint32_t>(first), static_cast<uint32_t>(units.size()));
    to.values.assign(units.begin(), units.end());
    return true;
  }
  return false;
}
bool Same(double a, double b) { return a == b || (std::isnan(a) && std::isnan(b)); }
}  // namespace

struct ProgramCopies::Impl {
  struct Program {
    std::vector<double> values;  // The last copy
    uint32_t copies = 0;
  };
  StreamWriter& writer;
  const TraceHost host;
  std::map<uint32_t, Program> programs;
};

ProgramCopies::ProgramCopies(StreamWriter& writer, const TraceHost& host) : impl_(new Impl{writer, host, {}}) {}
ProgramCopies::~ProgramCopies() = default;
bool ProgramCopies::Knows(uint32_t id) const { return impl_->programs.contains(id); }

void ProgramCopies::Read(uint32_t id, Tagged<i::Object> object, Tagged<i::Object> index, bool fetch, uint32_t script, uint32_t function, uint32_t offset) {
  if (!i::IsNumber(index)) return;
  const double at = i::Object::NumberValue(index);
  if (!(at >= 0) || at != std::floor(at) || at >= kMostElements) return;
  auto found = impl_->programs.find(id);
  if (found == impl_->programs.end()) {
    if (!fetch) return;
    found = impl_->programs.try_emplace(id).first;
  }
  Impl::Program& program = found->second;
  if (program.copies >= kMostCopies) return;
  const uint64_t place = static_cast<uint64_t>(at);
  Elements now;
  if (program.copies) {
    if (!Take(object, place, 1, now) || now.values.empty()) return;
    if (place < program.values.size() && Same(program.values[place], now.values[0])) return;
    now = {};
  }
  if (!Take(object, 0, kMostElements, now)) return;
  Packer packed;
  for (const double v : now.values) packed.Number(v);
  if (impl_->host.wait) impl_->host.wait();
  impl_->writer.Begin(Kind::kProgram, 0, impl_->host.now ? impl_->host.now() : 0)
      .U64(Id::kObject, id).U64(Id::kCount, program.copies).U64(Id::kOffset, place).U64(Id::kTotal, now.length)
      .U64(Id::kScript, script).U64(Id::kFunction, function).U64(Id::kSite, offset).Latin1(Id::kType, now.type).Bytes(Id::kValue, packed.out()).Commit();
  program.copies++;
  program.values = std::move(now.values);
}

}  // namespace c1
