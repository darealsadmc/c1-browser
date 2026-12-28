#include "brave/third_party/blink/renderer/core/c1/look.h"

#include <algorithm>
#include <array>
#include <optional>
#include <string_view>
#include <tuple>
#include <utility>

#include "base/compiler_specific.h"
#include "base/containers/span.h"
#include "base/json/json_writer.h"
#include "base/strings/strcat.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/utf_string_conversions.h"
#include "base/values.h"
#include "brave/v8/include/v8-c1-locals.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "third_party/blink/renderer/platform/wtf/allocator/allocator.h"
#include "v8/include/v8.h"

namespace blink {
namespace {

constexpr int kLongest = 300;            // Characters of a value in a list of variables
constexpr uint32_t kMostProperties = 200;
constexpr int kLongestProperty = 200;  // Characters
constexpr int kLongestText = 20000;       // Of a string that was opened
constexpr size_t kMostBytes = 4096;

std::string Utf8(v8::Isolate* isolate, v8::Local<v8::String> s, int most) {
  std::u16string text(static_cast<size_t>(std::min(s->Length(), most)), 0);
  s->WriteV2(isolate, 0, static_cast<uint32_t>(text.size()), reinterpret_cast<uint16_t*>(text.data()));
  return base::UTF16ToUTF8(text);
}

v8::Local<v8::String> Word(v8::Isolate* isolate, std::string_view text) {
  return v8::String::NewFromUtf8(isolate, text.data(), v8::NewStringType::kNormal, static_cast<int>(text.size())).ToLocalChecked();
}

// Opens values without running code of the page: getters are named and not called, and proxies are not entered.
class Reader {
  STACK_ALLOCATED();

 public:
  explicit Reader(v8::Isolate* isolate) : isolate_(isolate), context_(isolate->GetCurrentContext()) {}

  // Something inside `value`, or nothing when it is not there or only code could tell.
  v8::Local<v8::Value> Inside(v8::Local<v8::Value> value, const std::string& name) {
    if (!value->IsObject() || value->IsProxy()) return {};
    auto o = value.As<v8::Object>();
    if (name == "[prototype]") return o->GetPrototype();
    for (const auto& [own, inside] : Hidden(o)) if (own == name) return inside;
    v8::Local<v8::Value> found;
    return Own(o, Word(isolate_, name), &found) == Sort::kValue ? found : v8::Local<v8::Value>();
  }

  base::DictValue Describe(v8::Local<v8::Value> v) {
    auto out = base::DictValue().Set("kind", KindOf(v)).Set("text", v->IsString() ? Utf8(isolate_, v.As<v8::String>(), kLongestText) : Text(v));
    if (v->IsString() && v.As<v8::String>()->Length() > kLongestText) out.Set("length", static_cast<double>(v.As<v8::String>()->Length()));
    base::ListValue properties;
    uint64_t more = 0;
    if (v->IsObject() && !v->IsProxy()) {
      if (const std::optional<std::string> hex = Bytes(v)) out.Set("hex", *hex);
      more = Properties(v.As<v8::Object>(), properties);
    }
    out.Set("properties", std::move(properties));
    out.Set("more", static_cast<double>(more));
    return out;
  }

 private:
  enum class Sort { kMissing, kValue, kGetter, kSetter };
  struct Named {
    DISALLOW_NEW();
    std::string_view name;
    v8::Local<v8::Value> value;
  };

  Sort Own(v8::Local<v8::Object> o, v8::Local<v8::Name> key, v8::Local<v8::Value>* value) {
    v8::Local<v8::Value> found;
    if (!o->GetOwnPropertyDescriptor(context_, key).ToLocal(&found) || !found->IsObject()) return Sort::kMissing;
    // An object V8 made for us. Only its own properties are read, or the page could have put something into Object.prototype.
    auto descriptor = found.As<v8::Object>();
    auto read = [&](std::string_view name, v8::Local<v8::Value>* out) {
      return descriptor->HasOwnProperty(context_, Word(isolate_, name)).FromMaybe(false) && descriptor->Get(context_, Word(isolate_, name)).ToLocal(out);
    };
    if (read("value", value)) return Sort::kValue;
    return read("get", &found) && found->IsFunction() ? Sort::kGetter : Sort::kSetter;
  }

  // What is inside an object and is no property.
  std::vector<Named> Hidden(v8::Local<v8::Object> o) {
    if (o->IsMap()) return {{"size", Number(o.As<v8::Map>()->Size())}, {"entries", Entries(o, o.As<v8::Map>()->Size())}};
    if (o->IsSet()) return {{"size", Number(o.As<v8::Set>()->Size())}, {"entries", Entries(o, o.As<v8::Set>()->Size())}};
    if (o->IsPromise()) {
      auto promise = o.As<v8::Promise>();
      if (promise->State() == v8::Promise::kPending) return {{"state", Word(isolate_, "pending")}};
      return {{"state", Word(isolate_, promise->State() == v8::Promise::kFulfilled ? "fulfilled" : "rejected")}, {"result", promise->Result()}};
    }
    if (o->IsFunction()) {
      auto function = o.As<v8::Function>();
      if (function->ScriptId() == v8::UnboundScript::kNoScriptId) return {};
      v8::Local<v8::Value> name = function->GetScriptOrigin().ResourceName();
      const std::string url = !name.IsEmpty() && name->IsString() ? Utf8(isolate_, name.As<v8::String>(), kLongestProperty) : std::string();
      return {{"[location]", Word(isolate_, base::StrCat({url, ":", base::NumberToString(function->GetScriptLineNumber() + 1), ":", base::NumberToString(function->GetScriptColumnNumber() + 1)}))}};
    }
    if (o->IsArrayBufferView()) return {{"byteLength", Number(o.As<v8::ArrayBufferView>()->ByteLength())}, {"byteOffset", Number(o.As<v8::ArrayBufferView>()->ByteOffset())}};
    if (o->IsArrayBuffer()) return {{"byteLength", Number(o.As<v8::ArrayBuffer>()->ByteLength())}};
    return {};
  }
  v8::Local<v8::Value> Number(size_t n) { return v8::Number::New(isolate_, static_cast<double>(n)); }

  // A list of the real length, of which only what is shown is filled in.
  v8::Local<v8::Value> Entries(v8::Local<v8::Object> o, size_t size) {
    bool pairs = false;
    v8::Local<v8::Array> flat;
    v8::Local<v8::Array> list = v8::Array::New(isolate_, static_cast<int>(size));
    if (!o->PreviewEntries(&pairs).ToLocal(&flat)) return list;
    for (uint32_t i = 0; i < std::min<size_t>(size, kMostProperties); i++) {
      v8::Local<v8::Value> key, value;
      if (!flat->Get(context_, pairs ? i * 2 : i).ToLocal(&key)) break;
      if (pairs) {
        if (!flat->Get(context_, i * 2 + 1).ToLocal(&value)) break;
        v8::Local<v8::Object> pair = v8::Object::New(isolate_);
        std::ignore = pair->CreateDataProperty(context_, Word(isolate_, "key"), key);
        std::ignore = pair->CreateDataProperty(context_, Word(isolate_, "value"), value);
        key = pair;
      }
      std::ignore = list->CreateDataProperty(context_, i, key);
    }
    return list;
  }

  static void Put(base::ListValue& out, std::string_view name, std::string_view text, bool opens) { out.Append(base::ListValue().Append(name).Append(text).Append(opens)); }
  void Put(base::ListValue& out, std::string_view name, v8::Local<v8::Value> v) {
    const bool cut = v->IsString() && v.As<v8::String>()->Length() > kLongestProperty;
    Put(out, name, v->IsString() ? base::StrCat({"\"", Utf8(isolate_, v.As<v8::String>(), kLongestProperty), cut ? "\" and more" : "\""}) : Text(v), cut || (v->IsObject() && !v->IsProxy()));
  }
  void Property(base::ListValue& out, v8::Local<v8::Object> o, v8::Local<v8::Name> key) {
    v8::Local<v8::Value> value;
    const Sort sort = Own(o, key, &value);
    if (sort == Sort::kMissing) return;
    std::string name;
    if (key->IsString()) {
      name = Utf8(isolate_, key.As<v8::String>(), kLongestProperty);
    } else {
      v8::Local<v8::Value> description = key.As<v8::Symbol>()->Description(isolate_);
      name = base::StrCat({"Symbol(", description->IsString() ? Utf8(isolate_, description.As<v8::String>(), kLongestProperty) : std::string(), ")"});
    }
    if (sort == Sort::kValue && key->IsString()) Put(out, name, value);
    else Put(out, name, sort == Sort::kValue ? Text(value) : sort == Sort::kGetter ? "getter" : "setter", false);  // A symbol cannot be named in a path.
  }
  // Gives how many were left out.
  uint64_t Properties(v8::Local<v8::Object> o, base::ListValue& out) {
    for (const auto& [name, value] : Hidden(o)) Put(out, name, value);
    uint64_t more = 0;
    if (o->IsArray()) {
      // Listing the names of a very long list would take long and say nothing.
      const uint32_t length = o.As<v8::Array>()->Length(), shown = std::min(length, kMostProperties);
      for (uint32_t i = 0; i < shown; i++) Property(out, o, Word(isolate_, base::NumberToString(i)));
      more = length - shown;
    } else if (v8::Local<v8::Array> names; !o->IsTypedArray() && o->GetOwnPropertyNames(context_, v8::ALL_PROPERTIES, v8::KeyConversionMode::kConvertToString).ToLocal(&names)) {
      const uint32_t shown = std::min(names->Length(), kMostProperties);
      for (uint32_t i = 0; i < shown; i++) {
        if (v8::Local<v8::Value> key; names->Get(context_, i).ToLocal(&key) && key->IsName()) Property(out, o, key.As<v8::Name>());
      }
      more = names->Length() - shown;
    }
    if (v8::Local<v8::Value> prototype = o->GetPrototype(); prototype->IsObject() && !prototype->IsProxy()) Put(out, "[prototype]", prototype);
    return more;
  }

  std::optional<std::string> Bytes(v8::Local<v8::Value> v) {
    std::array<uint8_t, kMostBytes> bytes;
    if (v->IsArrayBufferView()) return base::HexEncodeLower(base::span(bytes).first(v.As<v8::ArrayBufferView>()->CopyContents(bytes.data(), bytes.size())));
    if (!v->IsArrayBuffer()) return std::nullopt;
    auto buffer = v.As<v8::ArrayBuffer>();
    const size_t n = std::min(buffer->ByteLength(), kMostBytes);
    // SAFETY: V8 owns `ByteLength()` bytes there, and no script runs until they are copied.
    return n ? base::HexEncodeLower(UNSAFE_BUFFERS(base::span(static_cast<const uint8_t*>(buffer->Data()), n))) : std::string();
  }

  static std::string_view KindOf(v8::Local<v8::Value> v) {
    if (v->IsString()) return "string";
    if (v->IsNumber()) return "number";
    if (v->IsBoolean()) return "boolean";
    if (v->IsUndefined()) return "undefined";
    if (v->IsNull()) return "null";
    if (v->IsBigInt()) return "bigint";
    if (v->IsSymbol()) return "symbol";
    if (v->IsProxy()) return "proxy";
    if (v->IsFunction()) return "function";
    if (v->IsArray()) return "array";
    if (v->IsMap()) return "map";
    if (v->IsSet()) return "set";
    if (v->IsPromise()) return "promise";
    return v->IsArrayBufferView() || v->IsArrayBuffer() ? "bytes" : "object";
  }
  // Of anything but a string.
  std::string Text(v8::Local<v8::Value> v) {
    if (v->IsBigInt()) return v.As<v8::BigInt>()->ToString(context_).IsEmpty() ? "bigint" : Utf8(isolate_, v.As<v8::BigInt>()->ToString(context_).ToLocalChecked(), kLongestProperty) + "n";
    if (v->IsSymbol()) return "symbol";
    if (!v->IsObject()) return C1Short(isolate_, v);
    if (v->IsProxy()) return "Proxy";
    auto counted = [](std::string_view name, size_t n) { return base::StrCat({name, "(", base::NumberToString(n), ")"}); };
    if (v->IsFunction()) {
      v8::Local<v8::Value> name = v.As<v8::Function>()->GetDebugName();
      return base::StrCat({"function ", name->IsString() ? Utf8(isolate_, name.As<v8::String>(), kLongestProperty) : std::string()});
    }
    const std::string name = Utf8(isolate_, v.As<v8::Object>()->GetConstructorName(), kLongestProperty);
    if (v->IsArray()) return counted(name, v.As<v8::Array>()->Length());
    if (v->IsMap()) return counted(name, v.As<v8::Map>()->Size());
    if (v->IsSet()) return counted(name, v.As<v8::Set>()->Size());
    if (v->IsTypedArray()) return counted(name, v.As<v8::TypedArray>()->Length());
    if (v->IsArrayBuffer()) return counted(name, v.As<v8::ArrayBuffer>()->ByteLength());
    if (v->IsDate()) return base::StrCat({name, " ", base::NumberToString(v.As<v8::Date>()->ValueOf())});
    if (v->IsRegExp()) return base::StrCat({"/", Utf8(isolate_, v.As<v8::RegExp>()->GetSource(), kLongestProperty), "/"});
    return name;
  }

  v8::Isolate* const isolate_;
  const v8::Local<v8::Context> context_;
};

struct Wanted {
  STACK_ALLOCATED();

 public:
  v8::Isolate* isolate;
  uint32_t frame;
  const std::string& name;
  v8::Global<v8::Value> found;
};

}  // namespace

bool C1Opens(v8::Local<v8::Value> v) {
  if (v->IsString()) return v.As<v8::String>()->Length() > kLongest;
  return v->IsObject() && !v->IsProxy();
}

std::string C1Short(v8::Isolate* isolate, v8::Local<v8::Value> v) {
  if (v->IsString()) {
    v8::Local<v8::String> s = v.As<v8::String>();
    return "\"" + Utf8(isolate, s, kLongest) + (s->Length() > kLongest ? "\" and more" : "\"");
  }
  if (v->IsNumber()) return base::NumberToString(v.As<v8::Number>()->Value());
  if (v->IsBoolean()) return v.As<v8::Boolean>()->Value() ? "true" : "false";
  if (v->IsUndefined()) return "undefined";
  if (v->IsNull()) return "null";
  if (v->IsFunction()) return "function";
  if (v->IsArray()) return "array of " + base::NumberToString(v.As<v8::Array>()->Length());
  if (v->IsArrayBufferView()) {
    std::array<uint8_t, 48> bytes;
    const size_t n = v.As<v8::ArrayBufferView>()->CopyContents(bytes.data(), bytes.size());
    return base::NumberToString(v.As<v8::ArrayBufferView>()->ByteLength()) + " bytes: " + base::HexEncodeLower(base::span(bytes).first(n));
  }
  if (v->IsProxy()) return "proxy";
  return v->IsObject() ? "object" : "something else";
}


std::string C1Look(v8::Isolate* isolate, uint32_t frame, const std::string& name, const std::vector<std::string>& path) {
  v8::HandleScope scope(isolate);
  v8::TryCatch quiet(isolate);
  // Looking at properties counts as a call into V8, which wants to know what to do with waiting promises: leave them.
  v8::MicrotasksScope leave(isolate->GetCurrentContext(), v8::MicrotasksScope::kDoNotRunMicrotasks);
  Wanted wanted{isolate, frame, name, {}};
  v8::c1::VisitLocals(isolate, static_cast<int>(std::min(frame, 1000u)) + 1, [](void* data, const v8::c1::LocalVariable& v) {
    Wanted& wanted = *static_cast<Wanted*>(data);
    // The innermost scope comes first, and its variable hides others of the same name.
    if (!wanted.found.IsEmpty() || static_cast<uint32_t>(v.frame) != wanted.frame) return;
    const v8::String::Utf8Value name(wanted.isolate, v.name);
    if (*name && std::string_view(*name, name.length()) == wanted.name) wanted.found.Reset(wanted.isolate, v.value);
  }, &wanted);
  v8::Local<v8::Value> value = wanted.found.Get(isolate);
  Reader reader(isolate);
  for (const std::string& step : path) {
    if (value.IsEmpty()) break;
    value = reader.Inside(value, step);
  }
  base::DictValue out = value.IsEmpty() ? base::DictValue().Set("kind", "missing").Set("text", "").Set("properties", base::ListValue()).Set("more", 0) : reader.Describe(value);
  return base::WriteJson(out).value_or("{}");
}

}  // namespace blink
