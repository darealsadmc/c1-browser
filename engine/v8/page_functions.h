// What every page has, keeps no state and says nothing about the visitor: atob, btoa, queueMicrotask, structuredClone, TextEncoder, TextDecoder
// and self. A script that unpacks its program with them can so run in the V8 test program. They are native functions, so no step of
// them stands in a trace. Nothing belongs here that a page could tell one browser or one visitor from another by, such as navigator: that needs
// a recording.
#ifndef C1_ENGINE_V8_PAGE_FUNCTIONS_H_
#define C1_ENGINE_V8_PAGE_FUNCTIONS_H_

#include <array>
#include <cstdint>
#include <initializer_list>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "v8.h"

namespace c1 {

// Texts as UTF-16 and their bytes. Half of a pair becomes U+FFFD, as the encoders and decoders of a page do it.
inline void AppendUtf8(std::vector<uint8_t>& out, char32_t c) {
  if (c < 0x80) { out.push_back(static_cast<uint8_t>(c)); return; }
  const int more = c < 0x800 ? 1 : c < 0x10000 ? 2 : 3;
  out.push_back(static_cast<uint8_t>((more == 1 ? 0xC0 : more == 2 ? 0xE0 : 0xF0) | c >> 6 * more));
  for (int n = more - 1; n >= 0; n--) out.push_back(static_cast<uint8_t>(0x80 | (c >> 6 * n & 63)));
}
// The character at `at`, which is moved behind it.
inline char32_t NextOf(std::u16string_view text, size_t& at) {
  const char32_t c = text[at++];
  if (c < 0xD800 || c > 0xDFFF) return c;
  if (c < 0xDC00 && at < text.size() && text[at] >= 0xDC00 && text[at] <= 0xDFFF) return 0x10000 + ((c - 0xD800) << 10) + (text[at++] - 0xDC00);
  return 0xFFFD;
}
inline void AppendUtf16(std::u16string& out, char32_t c) {
  if (c < 0x10000) { out += static_cast<char16_t>(c); return; }
  out += static_cast<char16_t>(0xD800 + ((c - 0x10000) >> 10));
  out += static_cast<char16_t>(0xDC00 + ((c - 0x10000) & 0x3FF));
}

// The decoder for UTF-8 of the Encoding Standard: every longest piece that could have become a character is one U+FFFD.
class Utf8Reader {
 public:
  // False when something is wrong and `is_fatal`. With `more` the beginning of a character at the end waits for the next call.
  bool Read(const uint8_t* bytes, size_t size, bool more, bool is_fatal, std::u16string& out) {
    for (size_t at = 0; at < size;) {
      const uint8_t b = bytes[at];
      if (!needed_) {
        at++;
        if (b < 0x80) { AppendUtf16(out, b); continue; }
        if (b >= 0xC2 && b <= 0xDF) { needed_ = 1; c_ = b & 0x1F; }
        else if (b >= 0xE0 && b <= 0xEF) { needed_ = 2; c_ = b & 0xF; low_ = b == 0xE0 ? 0xA0 : 0x80; high_ = b == 0xED ? 0x9F : 0xBF; }
        else if (b >= 0xF0 && b <= 0xF4) { needed_ = 3; c_ = b & 7; low_ = b == 0xF0 ? 0x90 : 0x80; high_ = b == 0xF4 ? 0x8F : 0xBF; }
        else if (is_fatal) return false;
        else out += u'\uFFFD';
        continue;
      }
      if (b < low_ || b > high_) {  // The byte is read again as the beginning of the next one.
        Forget();
        if (is_fatal) return false;
        out += u'\uFFFD';
        continue;
      }
      at++;
      low_ = 0x80; high_ = 0xBF;
      c_ = c_ << 6 | (b & 0x3F);
      if (!--needed_) AppendUtf16(out, c_);
    }
    if (more || !needed_) return true;
    Forget();
    if (is_fatal) return false;
    out += u'\uFFFD';
    return true;
  }
  void Forget() { needed_ = 0; low_ = 0x80; high_ = 0xBF; }

 private:
  int needed_ = 0;
  uint8_t low_ = 0x80, high_ = 0xBF;
  char32_t c_ = 0;
};

inline constexpr std::string_view kBase64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
// What atob() makes of a text, or nothing when it throws.
inline std::optional<std::string> FromBase64(std::u16string_view text) {
  std::string digits;
  for (const char16_t c : text) {
    if (c == ' ' || c == '\t' || c == '\n' || c == '\f' || c == '\r') continue;
    if (c > 127) return std::nullopt;
    digits += static_cast<char>(c);
  }
  if (digits.size() % 4 == 0) for (int n = 0; n < 2 && digits.ends_with('='); n++) digits.pop_back();
  if (digits.size() % 4 == 1) return std::nullopt;
  std::string out;
  uint32_t bits = 0;
  int held = 0;
  for (const char c : digits) {
    const size_t value = kBase64.find(c);
    if (value == std::string_view::npos) return std::nullopt;
    bits = bits << 6 | static_cast<uint32_t>(value);
    if ((held += 6) >= 8) out += static_cast<char>(bits >> (held -= 8) & 255);
  }
  return out;
}
inline std::string ToBase64(const std::vector<uint8_t>& bytes) {
  std::string out;
  for (size_t at = 0; at < bytes.size(); at += 3) {
    const size_t left = bytes.size() - at;
    const uint32_t bits = bytes[at] << 16 | (left > 1 ? bytes[at + 1] << 8 : 0) | (left > 2 ? bytes[at + 2] : 0);
    for (int n = 3; n >= 0; n--) out += static_cast<size_t>(3 - n) > left ? '=' : kBase64[bits >> 6 * n & 63];
  }
  return out;
}

class PageFunctions {
 public:
  using Info = v8::FunctionCallbackInfo<v8::Value>;

  // Puts them on the global object. This object has to live as long as the context.
  void Install(v8::Isolate* isolate, v8::Local<v8::Context> context) {
    const v8::Local<v8::Object> global = context->Global();
    global->Set(context, Text(isolate, "self"), global).Check();
    for (const auto& [name, function] : std::initializer_list<std::pair<const char*, v8::FunctionCallback>>{
             {"atob", Atob}, {"btoa", Btoa}, {"queueMicrotask", QueueMicrotask}, {"structuredClone", StructuredClone}}) {
      const v8::Local<v8::Function> made = v8::Function::New(context, function, {}, 1, v8::ConstructorBehavior::kThrow).ToLocalChecked();
      made->SetName(Text(isolate, name));
      global->Set(context, Text(isolate, name), made).Check();
    }
    AddClass(isolate, context, "TextEncoder", NewEncoder, {{"encode", Encode}, {"encodeInto", EncodeInto}}, {{"encoding", "utf-8"}});
    AddClass(isolate, context, "TextDecoder", NewDecoder, {{"decode", Decode}}, {});
  }

 private:
  enum class Encoding { kUtf8, kUtf16 };
  struct Decoder {
    Encoding encoding = Encoding::kUtf8;
    bool is_fatal = false, keeps_mark = false;
    bool goes_on = false, is_begun = false;  // Between calls with `stream`
    Utf8Reader utf8;
    std::vector<uint8_t> half;  // Of UTF-16: bytes that are no whole character yet
  };
  using Functions = std::initializer_list<std::pair<const char*, v8::FunctionCallback>>;

  static v8::Local<v8::String> Text(v8::Isolate* isolate, std::string_view text) {
    return v8::String::NewFromUtf8(isolate, text.data(), v8::NewStringType::kInternalized, static_cast<int>(text.size())).ToLocalChecked();
  }
  void AddClass(v8::Isolate* isolate, v8::Local<v8::Context> context, const char* name, v8::FunctionCallback constructor, Functions methods,
                std::initializer_list<std::pair<const char*, const char*>> values) {
    const auto made = v8::FunctionTemplate::New(isolate, constructor, v8::External::New(isolate, this, v8::kExternalPointerTypeTagDefault));
    made->SetClassName(Text(isolate, name));
    made->InstanceTemplate()->SetInternalFieldCount(1);
    for (const auto& [method, function] : methods)
      made->PrototypeTemplate()->Set(isolate, method, v8::FunctionTemplate::New(isolate, function, {}, v8::Signature::New(isolate, made)));
    for (const auto& [property, value] : values) made->PrototypeTemplate()->Set(isolate, property, Text(isolate, value), v8::ReadOnly);
    context->Global()->DefineOwnProperty(context, Text(isolate, name), made->GetFunction(context).ToLocalChecked(), v8::DontEnum).Check();
  }

  static void Throw(v8::Isolate* isolate, v8::Local<v8::Value> (*kind)(v8::Local<v8::String>, v8::Local<v8::Value>), std::string_view why, const char* name = nullptr) {
    const v8::Local<v8::Value> error = kind(Text(isolate, why), {});
    // A page throws a DOMException here, which V8 alone does not have. What a script can ask for is its name.
    if (name) error.As<v8::Object>()->Set(isolate->GetCurrentContext(), Text(isolate, "name"), Text(isolate, name)).Check();
    isolate->ThrowException(error);
  }
  static bool HasArgument(const Info& info, const char* function) {
    if (info.Length()) return true;
    Throw(info.GetIsolate(), v8::Exception::TypeError, "Failed to execute '" + std::string(function) + "' on 'Window': 1 argument required, but only 0 present.");
    return false;
  }
  // False when making it a text threw an error.
  static bool Units(v8::Isolate* isolate, v8::Local<v8::Value> v, std::u16string& out) {
    v8::Local<v8::String> text;
    if (!v->ToString(isolate->GetCurrentContext()).ToLocal(&text)) return false;
    out.resize(text->Length());
    text->Write(isolate, 0, static_cast<uint32_t>(out.size()), reinterpret_cast<uint16_t*>(out.data()));
    return true;
  }
  static v8::Local<v8::Uint8Array> Bytes(v8::Isolate* isolate, const std::vector<uint8_t>& bytes) {
    const auto buffer = v8::ArrayBuffer::New(isolate, bytes.size());
    if (!bytes.empty()) std::copy(bytes.begin(), bytes.end(), static_cast<uint8_t*>(buffer->Data()));
    return v8::Uint8Array::New(buffer, 0, bytes.size());
  }

  static void Atob(const Info& info) {
    std::u16string text;
    if (!HasArgument(info, "atob") || !Units(info.GetIsolate(), info[0], text)) return;
    const auto bytes = FromBase64(text);
    if (!bytes) return Throw(info.GetIsolate(), v8::Exception::Error, "Failed to execute 'atob' on 'Window': The string to be decoded is not correctly encoded.", "InvalidCharacterError");
    v8::Local<v8::String> out;
    if (v8::String::NewFromOneByte(info.GetIsolate(), reinterpret_cast<const uint8_t*>(bytes->data()), v8::NewStringType::kNormal, static_cast<int>(bytes->size())).ToLocal(&out))
      info.GetReturnValue().Set(out);
  }
  static void Btoa(const Info& info) {
    std::u16string text;
    if (!HasArgument(info, "btoa") || !Units(info.GetIsolate(), info[0], text)) return;
    std::vector<uint8_t> bytes;
    for (const char16_t c : text) {
      if (c > 255)
        return Throw(info.GetIsolate(), v8::Exception::Error, "Failed to execute 'btoa' on 'Window': The string to be encoded contains characters outside of the Latin1 range.",
                     "InvalidCharacterError");
      bytes.push_back(static_cast<uint8_t>(c));
    }
    const std::string encoded = ToBase64(bytes);
    v8::Local<v8::String> out;
    if (v8::String::NewFromUtf8(info.GetIsolate(), encoded.data(), v8::NewStringType::kNormal, static_cast<int>(encoded.size())).ToLocal(&out)) info.GetReturnValue().Set(out);
  }
  static void QueueMicrotask(const Info& info) {
    if (!HasArgument(info, "queueMicrotask")) return;
    if (!info[0]->IsFunction()) return Throw(info.GetIsolate(), v8::Exception::TypeError, "Failed to execute 'queueMicrotask' on 'Window': parameter 1 is not of type 'Function'.");
    info.GetIsolate()->EnqueueMicrotask(info[0].As<v8::Function>());
  }

  class CloneError : public v8::ValueSerializer::Delegate {
   public:
    explicit CloneError(v8::Isolate* isolate) : isolate_(isolate) {}
    void ThrowDataCloneError(v8::Local<v8::String> message) override {
      const v8::Local<v8::Value> error = v8::Exception::Error(message);
      error.As<v8::Object>()->Set(isolate_->GetCurrentContext(), Text(isolate_, "name"), Text(isolate_, "DataCloneError")).Check();
      isolate_->ThrowException(error);
    }

   private:
    v8::Isolate* const isolate_;
  };
  static void StructuredClone(const Info& info) {
    v8::Isolate* const isolate = info.GetIsolate();
    const v8::Local<v8::Context> context = isolate->GetCurrentContext();
    if (!HasArgument(info, "structuredClone")) return;
    if (info[1]->IsObject()) {
      v8::Local<v8::Value> transfer;
      if (!info[1].As<v8::Object>()->Get(context, Text(isolate, "transfer")).ToLocal(&transfer)) return;
      // Said instead of making a copy, which the script could tell from what a page gives.
      if (!transfer->IsUndefined()) return Throw(isolate, v8::Exception::Error, "structuredClone with transfer is not there in the V8 test program");
    }
    CloneError error(isolate);
    v8::ValueSerializer writer(isolate, &error);
    writer.WriteHeader();
    if (writer.WriteValue(context, info[0]).IsNothing()) return;
    const std::pair<uint8_t*, size_t> written = writer.Release();
    const std::unique_ptr<uint8_t, void (*)(void*)> bytes(written.first, std::free);
    v8::ValueDeserializer reader(isolate, bytes.get(), written.second);
    v8::Local<v8::Value> out;
    if (reader.ReadHeader(context).IsJust() && reader.ReadValue(context).ToLocal(&out)) info.GetReturnValue().Set(out);
  }

  static bool IsNew(const Info& info, const char* name) {
    if (info.IsConstructCall()) return true;
    Throw(info.GetIsolate(), v8::Exception::TypeError, "Failed to construct '" + std::string(name) + "': Please use the 'new' operator, this DOM object constructor cannot be called as a function.");
    return false;
  }
  static void NewEncoder(const Info& info) { IsNew(info, "TextEncoder"); }
  static void Encode(const Info& info) {
    std::u16string text;
    if (!info[0]->IsUndefined() && !Units(info.GetIsolate(), info[0], text)) return;
    std::vector<uint8_t> bytes;
    for (size_t at = 0; at < text.size();) AppendUtf8(bytes, NextOf(text, at));
    info.GetReturnValue().Set(Bytes(info.GetIsolate(), bytes));
  }
  static void EncodeInto(const Info& info) {
    v8::Isolate* const isolate = info.GetIsolate();
    std::u16string text;
    if (!Units(isolate, info[0], text)) return;
    if (!info[1]->IsUint8Array()) return Throw(isolate, v8::Exception::TypeError, "Failed to execute 'encodeInto' on 'TextEncoder': parameter 2 is not of type 'Uint8Array'.");
    const auto into = info[1].As<v8::Uint8Array>();
    uint8_t* const bytes = static_cast<uint8_t*>(into->Buffer()->Data()) + into->ByteOffset();
    size_t read = 0, written = 0;
    std::vector<uint8_t> one;
    for (size_t at = 0; at < text.size(); read = at) {
      one.clear();
      AppendUtf8(one, NextOf(text, at));
      if (written + one.size() > into->ByteLength()) break;
      std::copy(one.begin(), one.end(), bytes + written);
      written += one.size();
    }
    const v8::Local<v8::Context> context = isolate->GetCurrentContext();
    const v8::Local<v8::Object> out = v8::Object::New(isolate);
    out->Set(context, Text(isolate, "read"), v8::Number::New(isolate, static_cast<double>(read))).Check();
    out->Set(context, Text(isolate, "written"), v8::Number::New(isolate, static_cast<double>(written))).Check();
    info.GetReturnValue().Set(out);
  }

  // Whether an option is set. Nothing when reading it threw an error.
  static std::optional<bool> Option(const Info& info, int argument, const char* name) {
    if (!info[argument]->IsObject()) return false;
    v8::Local<v8::Value> v;
    if (!info[argument].As<v8::Object>()->Get(info.GetIsolate()->GetCurrentContext(), Text(info.GetIsolate(), name)).ToLocal(&v)) return std::nullopt;
    return v->BooleanValue(info.GetIsolate());
  }
  static void NewDecoder(const Info& info) {
    v8::Isolate* const isolate = info.GetIsolate();
    std::u16string units = u"utf-8";
    if (!IsNew(info, "TextDecoder") || (!info[0]->IsUndefined() && !Units(isolate, info[0], units))) return;
    std::string label;
    for (const char16_t c : units) if (c > ' ') label += c >= 'A' && c <= 'Z' ? static_cast<char>(c + 32) : c < 128 ? static_cast<char>(c) : '?';
    const bool is_utf8 = label == "utf-8" || label == "utf8" || label == "unicode-1-1-utf-8";
    const bool is_utf16 = label == "utf-16le" || label == "utf-16" || label == "ucs-2" || label == "unicode";
    if (!is_utf8 && !is_utf16) return Throw(isolate, v8::Exception::RangeError, "The encoding '" + label + "' is not there in the V8 test program");
    const auto is_fatal = Option(info, 1, "fatal"), keeps_mark = Option(info, 1, "ignoreBOM");
    if (!is_fatal || !keeps_mark) return;
    auto* const self = static_cast<PageFunctions*>(info.DataV2().As<v8::Value>().As<v8::External>()->Value(v8::kExternalPointerTypeTagDefault));
    self->decoders_.push_back(std::make_unique<Decoder>(Decoder{is_utf8 ? Encoding::kUtf8 : Encoding::kUtf16, *is_fatal, *keeps_mark}));
    info.This()->SetAlignedPointerInInternalField(0, self->decoders_.back().get(), v8::kEmbedderDataTypeTagDefault);
    const v8::Local<v8::Context> context = isolate->GetCurrentContext();
    const auto say = [&](const char* name, v8::Local<v8::Value> v) { info.This()->DefineOwnProperty(context, Text(isolate, name), v, v8::ReadOnly).Check(); };
    say("encoding", Text(isolate, is_utf8 ? "utf-8" : "utf-16le"));
    say("fatal", v8::Boolean::New(isolate, *is_fatal));
    say("ignoreBOM", v8::Boolean::New(isolate, *keeps_mark));
  }
  static void Decode(const Info& info) {
    v8::Isolate* const isolate = info.GetIsolate();
    const uint8_t* bytes = nullptr;
    size_t size = 0;
    if (info[0]->IsArrayBufferView()) {
      const auto view = info[0].As<v8::ArrayBufferView>();
      size = view->ByteLength();
      bytes = static_cast<const uint8_t*>(view->Buffer()->Data()) + view->ByteOffset();
    } else if (info[0]->IsArrayBuffer()) {
      size = info[0].As<v8::ArrayBuffer>()->ByteLength();
      bytes = static_cast<const uint8_t*>(info[0].As<v8::ArrayBuffer>()->Data());
    } else if (!info[0]->IsUndefined()) {
      return Throw(isolate, v8::Exception::TypeError, "Failed to execute 'decode' on 'TextDecoder': parameter 1 is not of type 'ArrayBuffer'.");
    }
    const auto more = Option(info, 1, "stream");
    if (!more) return;
    auto& d = *static_cast<Decoder*>(info.This()->GetAlignedPointerFromInternalField(0, v8::kEmbedderDataTypeTagDefault));
    if (!d.goes_on) { d.utf8.Forget(); d.half.clear(); d.is_begun = false; }
    d.goes_on = *more;
    std::u16string out;
    if (d.encoding == Encoding::kUtf8 ? !d.utf8.Read(bytes, size, *more, d.is_fatal, out) : !ReadUtf16(d, bytes, size, *more, out)) {
      d.goes_on = false;
      return Throw(isolate, v8::Exception::TypeError, "Failed to execute 'decode' on 'TextDecoder': The encoded data was not valid.");
    }
    if (!d.is_begun && !out.empty()) {
      d.is_begun = true;
      if (!d.keeps_mark && out[0] == 0xFEFF) out.erase(0, 1);
    }
    v8::Local<v8::String> text;
    if (v8::String::NewFromTwoByte(isolate, reinterpret_cast<const uint16_t*>(out.data()), v8::NewStringType::kNormal, static_cast<int>(out.size())).ToLocal(&text)) info.GetReturnValue().Set(text);
  }
  static bool ReadUtf16(Decoder& d, const uint8_t* bytes, size_t size, bool more, std::u16string& out) {
    std::vector<uint8_t> all = std::move(d.half);
    d.half.clear();
    all.insert(all.end(), bytes, bytes + size);
    std::u16string units;
    for (size_t at = 0; at + 1 < all.size(); at += 2) units += static_cast<char16_t>(all[at] | all[at + 1] << 8);
    size_t whole = units.size();
    // The first half of a pair at the end waits for the second.
    if (more && whole && units.back() >= 0xD800 && units.back() < 0xDC00) whole--;
    if (more) d.half.assign(all.begin() + static_cast<std::ptrdiff_t>(whole * 2), all.end());
    const std::u16string_view read = std::u16string_view(units).substr(0, whole);
    for (size_t at = 0; at < read.size();) {
      const bool was_wrong = read[at] == 0xFFFD;
      const char32_t c = NextOf(read, at);
      if (c == 0xFFFD && !was_wrong && d.is_fatal) return false;
      AppendUtf16(out, c);
    }
    if (more || all.size() % 2 == 0) return true;
    out += u'\uFFFD';
    return !d.is_fatal;
  }

  std::vector<std::unique_ptr<Decoder>> decoders_;  // Until the program ends
};

}  // namespace c1

#endif  // C1_ENGINE_V8_PAGE_FUNCTIONS_H_
