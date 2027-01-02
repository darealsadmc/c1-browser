#include "brave/third_party/blink/renderer/core/c1/console_preview.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <string_view>
#include <vector>

#include "base/compiler_specific.h"
#include "base/containers/span.h"
#include "base/strings/string_number_conversions.h"
#include "brave/v8/include/v8-c1-console.h"
#include "third_party/blink/renderer/bindings/core/v8/v8_binding_for_core.h"
#include "third_party/blink/renderer/bindings/core/v8/v8_node.h"
#include "third_party/blink/renderer/core/dom/element.h"
#include "third_party/blink/renderer/core/dom/node.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "v8/include/v8.h"

namespace blink {
namespace {

using v8::c1::Held;
using v8::c1::HeldCount;

constexpr size_t kLongest = 200;          // Characters of a string inside of an object
constexpr size_t kLongestName = 100;      // Of a name
constexpr size_t kMostBytes = 64;
constexpr uint32_t kMostFrames = 12;
constexpr int kMostWords = 16;            // Of a BigInt. Writing out a longer one takes time with the square of its length.
constexpr std::array<size_t, 4> kMostInside = {100, 20, 8, 0};  // Properties of an object, by how deep it lies

class Preview {
  STACK_ALLOCATED();

 public:
  Preview(v8::Isolate* isolate, C1PreviewRoom& room) : isolate_(isolate), context_(isolate->GetCurrentContext()), room_(room) {}

  std::u16string Read(v8::Local<v8::Value> v) {
    Add(v, 0);
    return std::move(out_);
  }

 private:
  void Text(std::string_view s) { out_.append(s.begin(), s.end()); }
  void Number(double n) { Text(base::NumberToString(n)); }
  void Quote(std::u16string_view s) {
    static constexpr std::u16string_view kHex = u"0123456789abcdef";
    out_ += u'"';
    for (const char16_t c : s) {
      if (c == u'"' || c == u'\\') { out_ += u'\\'; out_ += c; }
      else if (c < 32) { out_ += u"\\u00"; out_ += kHex[c >> 4]; out_ += kHex[c & 15]; }
      else out_ += c;
    }
    out_ += u'"';
  }
  std::u16string Take(v8::Local<v8::String> s, size_t most) {
    std::u16string text = v8::c1::Beginning(isolate_, s, std::min(most, room_.characters));
    room_.characters -= text.size();
    return text;
  }
  static std::u16string Wide(const String& s, unsigned most) {
    std::u16string text;
    for (unsigned i = 0; i < std::min(s.length(), most); i++) text += s[i];
    return text;
  }

  // {"k":"…" and, if it has one, "c":"its class". The caller goes on with a comma and closes it.
  void Open(std::string_view kind) {
    Text("{\"k\":\"");
    Text(kind);
    out_ += u'"';
  }
  void Open(std::string_view kind, v8::Local<v8::Object> o) {
    Open(kind);
    Text(",\"c\":");
    Quote(Take(o->GetConstructorName(), kLongestName));
  }
  void Key(std::string_view key) {
    Text(",\"");
    Text(key);
    Text("\":");
  }
  void More(size_t whole, size_t given) {
    if (whole <= given) return;
    Key("m");
    Number(static_cast<double>(whole - given));
  }

  void Add(v8::Local<v8::Value> v, size_t depth) {
    if (v.IsEmpty() || v->IsUndefined()) { Text("{\"k\":\"undefined\"}"); return; }
    if (v->IsNull()) { Text("null"); return; }
    if (v->IsBoolean()) { Text(v.As<v8::Boolean>()->Value() ? "true" : "false"); return; }
    if (v->IsNumber()) { AddNumber(v.As<v8::Number>()->Value()); return; }
    if (v->IsString()) { AddString(v.As<v8::String>()); return; }
    if (v->IsSymbol()) { Open("symbol"); Key("t"); Quote(SymbolName(v.As<v8::Symbol>())); out_ += u'}'; return; }
    if (v->IsBigInt()) { AddBigInt(v.As<v8::BigInt>()); return; }
    if (v->IsProxy()) { Text("{\"k\":\"proxy\"}"); return; }
    if (!v->IsObject()) { Text("{\"k\":\"unknown\"}"); return; }
    auto o = v.As<v8::Object>();
    if (std::ranges::any_of(open_, [&](v8::Local<v8::Object> above) { return above == o; })) { Open("again", o); out_ += u'}'; return; }
    open_.push_back(o);
    AddObject(o, depth);
    open_.pop_back();
  }
  void AddNumber(double n) {
    if (std::isfinite(n) && !(n == 0 && std::signbit(n))) { Number(n); return; }
    Open("number");
    Key("t");
    Text(std::isnan(n) ? "\"NaN\"" : n == 0 ? "\"-0\"" : n > 0 ? "\"Infinity\"" : "\"-Infinity\"");
    out_ += u'}';
  }
  void AddString(v8::Local<v8::String> s) {
    const std::u16string text = Take(s, kLongest);
    const size_t whole = static_cast<size_t>(s->Length());
    if (text.size() == whole) { Quote(text); return; }
    Open("text");
    Key("t");
    Quote(text);
    Key("n");
    Number(static_cast<double>(whole));
    out_ += u'}';
  }
  std::u16string SymbolName(v8::Local<v8::Symbol> symbol) {
    v8::Local<v8::Value> name = symbol->Description(isolate_);
    return !name.IsEmpty() && name->IsString() ? Take(name.As<v8::String>(), kLongestName) : std::u16string();
  }
  void AddBigInt(v8::Local<v8::BigInt> n) {
    Open("bigint");
    if (v8::Local<v8::String> digits; n->WordCount() <= kMostWords && n->ToString(context_).ToLocal(&digits)) {
      Key("t");
      Quote(v8::c1::Beginning(isolate_, digits, kLongest * 2));
    } else {
      Key("n");
      Number(64.0 * n->WordCount());
    }
    out_ += u'}';
  }

  void AddObject(v8::Local<v8::Object> o, size_t depth) {
    if (o->IsFunction()) { AddFunction(o.As<v8::Function>()); return; }
    // V8 calls these wrappers too.
    if (o->IsArrayBufferView() || o->IsArrayBuffer() || o->IsSharedArrayBuffer()) { AddBytes(o); return; }
    if (o->IsApiWrapper()) { AddWrapper(o); return; }
    if (o->IsDate()) { Open("date", o); Key("n"); AddNumber(o.As<v8::Date>()->ValueOf()); }
    else if (o->IsRegExp()) AddRegExp(o.As<v8::RegExp>());
    else if (o->IsNativeError()) AddError(o, depth);
    else if (o->IsPromise()) { AddPromise(o.As<v8::Promise>(), depth); return; }
    else if (o->IsMap() || o->IsSet()) AddEntries(o, depth);
    else if (o->IsNumberObject()) { Open("boxed", o); Key("v"); AddNumber(o.As<v8::NumberObject>()->ValueOf()); }
    else if (o->IsBooleanObject()) { Open("boxed", o); Key("v"); Text(o.As<v8::BooleanObject>()->ValueOf() ? "true" : "false"); }
    // Its letters are its properties too.
    else if (o->IsStringObject()) { Open("boxed", o); Key("v"); AddString(o.As<v8::StringObject>()->ValueOf()); out_ += u'}'; return; }
    else if (o->IsWeakMap() || o->IsWeakSet() || o->IsWeakRef()) Open("closed", o);
    else if (o->IsArray()) { Open("array", o); Key("n"); Number(o.As<v8::Array>()->Length()); }
    else Open("object", o);
    AddProperties(o, depth);
    out_ += u'}';
  }

  void AddFunction(v8::Local<v8::Function> f) {
    Open("function");
    Key("t");
    v8::Local<v8::Value> name = f->GetName();
    Quote(!name.IsEmpty() && name->IsString() ? Take(name.As<v8::String>(), kLongestName) : std::u16string());
    // The number of a line would have to be counted, and the script can be large.
    if (f->ScriptId() != v8::UnboundScript::kNoScriptId) {
      Key("at");
      out_ += u'[';
      Number(f->ScriptId());
      out_ += u',';
      Number(f->GetScriptStartPosition());
      out_ += u']';
    }
    out_ += u'}';
  }

  // Of the browser. What it holds is asked from Blink, and that can do work; only what an element is called is told.
  void AddWrapper(v8::Local<v8::Object> o) {
    Node* node = V8Node::ToWrappable(isolate_, o);
    Open(node ? "node" : "browser", o);
    if (node) {
      Key("t");
      std::u16string text = Wide(node->nodeName(), kLongestName);
      if (auto* element = DynamicTo<Element>(node)) {
        text = Wide(element->localName(), kLongestName);
        if (const AtomicString& id = element->GetIdAttribute(); !id.empty()) text += u"#" + Wide(id, kLongestName);
        if (const AtomicString& names = element->GetClassAttribute(); !names.empty()) {
          for (const char16_t c : u" " + Wide(names, kLongestName)) {
            if (c != u' ' && c != u'\n' && c != u'\t') text += c;
            else if (text.back() != u'.') text += u'.';
          }
          if (text.back() == u'.') text.pop_back();
        }
      }
      Quote(text);
    }
    out_ += u'}';
  }

  void AddBytes(v8::Local<v8::Object> o) {
    std::array<uint8_t, kMostBytes> bytes;
    size_t whole = 0, given = 0;
    if (o->IsArrayBufferView()) {
      whole = o.As<v8::ArrayBufferView>()->ByteLength();
      given = o.As<v8::ArrayBufferView>()->CopyContents(bytes.data(), bytes.size());
    } else if (o->IsArrayBuffer()) {
      auto buffer = o.As<v8::ArrayBuffer>();
      whole = buffer->ByteLength();
      given = std::min(whole, bytes.size());
      // SAFETY: V8 owns `ByteLength()` bytes there, and no script runs until they are copied.
      if (given) base::span(bytes).first(given).copy_from(UNSAFE_BUFFERS(base::span(static_cast<const uint8_t*>(buffer->Data()), given)));
    } else {
      whole = o.As<v8::SharedArrayBuffer>()->ByteLength();
    }
    Open("bytes", o);
    Key("n");
    Number(static_cast<double>(whole));
    Key("t");
    out_ += u'"';
    Text(base::HexEncodeLower(base::span(bytes).first(given)));
    Text("\"}");
  }

  void AddRegExp(v8::Local<v8::RegExp> r) {
    Open("regexp", r);
    Key("t");
    std::u16string text = u"/" + Take(r->GetSource(), kLongest) + u"/";
    static constexpr std::array<std::pair<int, char16_t>, 8> kFlags = {{{v8::RegExp::kHasIndices, u'd'}, {v8::RegExp::kGlobal, u'g'}, {v8::RegExp::kIgnoreCase, u'i'}, {v8::RegExp::kMultiline, u'm'},
                                                                        {v8::RegExp::kDotAll, u's'}, {v8::RegExp::kUnicode, u'u'}, {v8::RegExp::kUnicodeSets, u'v'}, {v8::RegExp::kSticky, u'y'}}};
    for (const auto& [flag, letter] : kFlags) if (r->GetFlags() & flag) text += letter;
    Quote(text);
  }

  // `stack` is made when somebody asks for it, and a page can have a say in that. So V8 is asked for the frames instead.
  void AddError(v8::Local<v8::Object> o, size_t depth) {
    Open("error", o);
    if (v8::Local<v8::Value> name = v8::c1::PlainProperty(isolate_, o, "name"); !name.IsEmpty() && name->IsString()) {
      Key("name");
      Quote(Take(name.As<v8::String>(), kLongestName));
    }
    if (v8::Local<v8::Value> message = v8::c1::PlainProperty(isolate_, o, "message"); !message.IsEmpty() && message->IsString()) {
      Key("t");
      Quote(Take(message.As<v8::String>(), kLongest * 5));
    }
    if (v8::Local<v8::StackTrace> trace = v8::Exception::GetStackTrace(o); !trace.IsEmpty() && trace->GetFrameCount()) {
      Key("s");
      out_ += u'[';
      for (uint32_t i = 0; i < std::min<uint32_t>(static_cast<uint32_t>(trace->GetFrameCount()), kMostFrames); i++) {
        v8::Local<v8::StackFrame> f = trace->GetFrame(isolate_, i);
        if (i) out_ += u',';
        out_ += u'[';
        for (const int n : {f->GetScriptId(), f->GetLineNumber(), f->GetColumn()}) { Number(n); out_ += u','; }
        v8::Local<v8::String> name = f->GetFunctionName();
        Quote(name.IsEmpty() ? std::u16string() : Take(name, kLongestName));
        out_ += u']';
      }
      out_ += u']';
    }
    if (v8::Local<v8::Value> cause = v8::c1::PlainProperty(isolate_, o, "cause"); !cause.IsEmpty() && depth + 1 < kMostInside.size() && Pays()) {
      Key("cause");
      Add(cause, depth + 1);
    }
  }

  void AddPromise(v8::Local<v8::Promise> p, size_t depth) {
    Open("promise", p);
    Key("t");
    const auto state = p->State();
    Text(state == v8::Promise::kPending ? "\"pending\"" : state == v8::Promise::kFulfilled ? "\"fulfilled\"" : "\"rejected\"");
    // Asking a rejected promise for its result does not count as handling it.
    if (state != v8::Promise::kPending && depth + 1 < kMostInside.size() && Pays()) {
      Key("v");
      Add(p->Result(), depth + 1);
    }
    out_ += u'}';
  }

  bool Pays() {
    if (!room_.values || !room_.characters) return false;
    room_.values--;
    return true;
  }
  std::vector<Held> Room(size_t depth) const {
    const size_t most = depth < kMostInside.size() ? kMostInside[depth] : 0;
    return std::vector<Held>(std::min(most, room_.characters ? room_.values : 0));
  }

  void AddEntries(v8::Local<v8::Object> o, size_t depth) {
    std::vector<Held> held = Room(depth);
    const HeldCount count = v8::c1::FirstEntries(isolate_, o, held);
    Open(o->IsMap() ? "map" : "set", o);
    Key("n");
    Number(static_cast<double>(count.whole));
    Key("e");
    out_ += u'[';
    size_t given = 0;
    for (const Held& entry : base::span(held).first(count.given)) {
      if (!Pays()) break;
      if (given++) out_ += u',';
      if (!entry.name.IsEmpty()) {
        out_ += u'[';
        Add(entry.name, depth + 1);
        out_ += u',';
      }
      Add(entry.value, depth + 1);
      if (!entry.name.IsEmpty()) out_ += u']';
    }
    out_ += u']';
  }

  // "p" holds pairs of a name and a value. The name of an index is a number, and the value of a getter is missing.
  void AddProperties(v8::Local<v8::Object> o, size_t depth) {
    std::vector<Held> held = Room(depth);
    const HeldCount count = v8::c1::FirstProperties(isolate_, o, held);
    if (!count.is_opened) { Key("closed"); out_ += u'1'; return; }
    Key("p");
    out_ += u'[';
    size_t given = 0;
    for (const Held& property : base::span(held).first(count.given)) {
      if (!Pays()) break;
      if (given++) out_ += u',';
      out_ += u'[';
      if (property.name->IsString()) Quote(Take(property.name.As<v8::String>(), kLongestName));
      else if (property.name->IsSymbol()) Quote(u"Symbol(" + SymbolName(property.name.As<v8::Symbol>()) + u")");
      else Number(property.name.As<v8::Number>()->Value());
      if (!property.is_read) Text(",{\"k\":\"getter\"}");
      else if (property.value.IsEmpty()) Text(",{\"k\":\"hole\"}");
      else { out_ += u','; Add(property.value, depth + 1); }
      out_ += u']';
    }
    out_ += u']';
    More(count.whole, given);
  }

  v8::Isolate* const isolate_;
  const v8::Local<v8::Context> context_;
  C1PreviewRoom& room_;
  std::u16string out_;
  std::vector<v8::Local<v8::Object>> open_ ALLOW_DISCOURAGED_TYPE("short, and only on the stack");
};

}  // namespace

std::u16string C1Preview(v8::Isolate* isolate, v8::Local<v8::Value> value, C1PreviewRoom& room) { return Preview(isolate, room).Read(value); }

}  // namespace blink
