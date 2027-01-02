#include "brave/third_party/blink/renderer/core/c1/recorder.h"

#include <array>
#include <atomic>
#include <cmath>
#include <list>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <tuple>
#include <type_traits>
#include <unordered_map>
#include <variant>
#include <vector>

#include "base/auto_reset.h"
#include "base/containers/lru_cache.h"
#include "base/command_line.h"
#include "base/compiler_specific.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/unsafe_shared_memory_region.h"
#include "base/hash/hash.h"
#include "base/no_destructor.h"
#include "base/strings/strcat.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/synchronization/lock.h"
#include "base/task/sequenced_task_runner.h"
#include "base/trace_event/trace_id_helper.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "base/unguessable_token.h"
#include "brave/components/c1/answer_tape.h"
#include "brave/components/c1/answers.h"
#include "brave/components/c1/api_calls.h"
#include "brave/components/c1/c1.mojom-blink.h"
#include "brave/components/c1/causes.h"
#include "brave/components/c1/console_calls.h"
#include "brave/components/c1/record_format.h"
#include "brave/components/c1/record_sites.h"
#include "brave/components/c1/socket_tape.h"
#include "brave/components/c1/switches.h"
#include "brave/components/c1/telemetry_ring.h"
#include "brave/components/c1/turns.h"
#include "brave/components/c1/wasm_calls.h"
#include "brave/third_party/blink/renderer/core/c1/body_read.h"
#include "brave/third_party/blink/renderer/core/c1/cause_scopes.h"
#include "brave/third_party/blink/renderer/core/c1/console_preview.h"
#include "brave/third_party/blink/renderer/core/c1/look.h"
#include "brave/third_party/blink/renderer/core/c1/replay.h"
#include "brave/third_party/blink/renderer/core/c1/stops.h"
#include "brave/third_party/blink/renderer/core/c1/style_changes.h"
#include "brave/third_party/blink/renderer/core/c1/trace.h"
#include "brave/third_party/blink/renderer/core/c1/turn_order.h"
#include "brave/v8/include/v8-c1-caller.h"
#include "brave/v8/include/v8-c1-console.h"
#include "brave/v8/include/v8-c1-locals.h"
#include "brave/v8/include/v8-c1-replay.h"
#include "brave/v8/include/v8-c1.h"
#include "mojo/public/cpp/bindings/shared_remote.h"
#include "third_party/blink/public/common/thread_safe_browser_interface_broker_proxy.h"
#include "third_party/blink/public/platform/platform.h"
#include "third_party/blink/renderer/bindings/core/v8/v8_binding_for_core.h"
#include "third_party/blink/renderer/bindings/core/v8/v8_blob.h"
#include "third_party/blink/renderer/bindings/core/v8/v8_request.h"
#include "third_party/blink/renderer/bindings/core/v8/v8_response.h"
#include "third_party/blink/renderer/core/execution_context/execution_context.h"
#include "third_party/blink/renderer/core/workers/worker_global_scope.h"
#include "third_party/blink/renderer/core/dom/document.h"
#include "third_party/blink/renderer/core/dom/element.h"
#include "third_party/blink/renderer/core/dom/events/event_target.h"
#include "third_party/blink/renderer/core/dom/node.h"
#include "third_party/blink/renderer/core/events/error_event.h"
#include "third_party/blink/renderer/core/fetch/body_stream_buffer.h"
#include "third_party/blink/renderer/core/fetch/fetch_response_data.h"
#include "third_party/blink/renderer/core/fetch/request.h"
#include "third_party/blink/renderer/core/fetch/response.h"
#include "third_party/blink/renderer/core/fileapi/blob.h"
#include "third_party/blink/renderer/core/fileapi/file_reader_client.h"
#include "third_party/blink/renderer/core/fileapi/file_reader_loader.h"
#include "third_party/blink/renderer/core/frame/local_dom_window.h"
#include "third_party/blink/renderer/core/frame/frame.h"
#include "third_party/blink/renderer/core/frame/local_frame.h"
#include "third_party/blink/renderer/core/page/frame_tree.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "third_party/blink/renderer/platform/bindings/dom_wrapper_world.h"
#include "third_party/blink/renderer/platform/bindings/exception_context.h"
#include "third_party/blink/renderer/platform/bindings/script_state.h"
#include "third_party/blink/renderer/platform/bindings/source_location.h"
#include "third_party/blink/renderer/platform/bindings/v8_per_isolate_data.h"
#include "third_party/blink/renderer/platform/weborigin/kurl.h"
#include "third_party/blink/renderer/platform/weborigin/security_origin.h"
#include "third_party/blink/renderer/platform/wtf/thread_specific.h"
#include "third_party/blink/renderer/platform/wtf/threading.h"
#include "v8/include/v8-microtask-queue.h"
#include "v8/include/v8.h"

namespace blink {

// Reads a blob that came out of a cache once more, for the record. The page reads it when it likes and in many ways, or hands it on.
class C1BlobRead final : public GarbageCollected<C1BlobRead>, public FileReaderAccumulator {
 public:
  C1BlobRead(ExecutionContext* context, const Blob* blob, uint64_t question, uint32_t realm)
      : read_{.question = question, .realm = realm, .kind = "object Blob"},
        whole_(blob->size()),
        loader_(MakeGarbageCollected<FileReaderLoader>(this, context->GetTaskRunner(TaskType::kFileReading))),
        keep_alive_({}, this) {
    if (whole_ > C1BodyRead::kMost) blob = blob->slice(0, C1BodyRead::kMost, String(), ASSERT_NO_EXCEPTION);
    loader_->Start(blob->GetBlobDataHandle());
  }
  void DidFinishLoading(FileReaderData data) override {
    const ArrayBufferContents contents = std::move(data).AsArrayBufferContents();
    Done(contents.ByteSpan());
  }
  void DidFail(FileErrorCode error) override {
    FileReaderAccumulator::DidFail(error);
    Done({});
  }
  void Trace(Visitor* visitor) const override {
    visitor->Trace(loader_);
    FileReaderAccumulator::Trace(visitor);
  }

 private:
  void Done(base::span<const uint8_t> bytes) {
    C1BodyGiven(read_, bytes, /*more=*/false, whole_);
    keep_alive_.Clear();
    loader_ = nullptr;
  }
  C1BodyRead read_;
  const uint64_t whole_;
  Member<FileReaderLoader> loader_;
  SelfKeepAlive<C1BlobRead> keep_alive_;
};

namespace {

using c1::Id;
using c1::Kind;

uint64_t Now() {
  return (base::TimeTicks::Now() - base::TimeTicks()).InNanoseconds();
}

// One per process, made at the first record and kept until the process dies. The browser process reads it even after a
// crash, and records written before the browser has received it are already inside it.
class Ring {
 public:
  static Ring& Get() {
    static base::NoDestructor<Ring> ring;
    return *ring;
  }
  c1::RingWriter writer() { return {mapping_.data(), c1::kRingCapacity}; }
  uint32_t NextStream() { return ++streams_; }
  // Waits for the browser process. It happens once for a page, frame or worker, and only in a replay.
  C1Tape TakeTape(const String& address, bool worker, const std::string& path) {
    C1Tape tape;
    if (!host_->TakeTape(address, worker, String(path), &tape.answers, &tape.order, &tape.number, &tape.similar)) return {};
    return tape;
  }
  std::optional<mojo_base::BigBuffer> TakeScripts(const String& address, bool worker, const std::string& path) {
    std::optional<mojo_base::BigBuffer> scripts;
    if (!host_->TakeScripts(address, worker, String(path), &scripts)) return std::nullopt;
    return scripts;
  }
  std::optional<mojo_base::BigBuffer> TakeSockets(const String& address, bool worker, const std::string& path) {
    std::optional<mojo_base::BigBuffer> sockets;
    if (!host_->TakeSockets(address, worker, String(path), &sockets)) return std::nullopt;
    return sockets;
  }

 private:
  friend class base::NoDestructor<Ring>;
  Ring() {
    auto region = base::UnsafeSharedMemoryRegion::Create(sizeof(c1::RingHeader) + c1::kRingCapacity);
    mapping_ = region.Map();
    CHECK(mapping_.IsValid());
    mojo::PendingRemote<c1::mojom::blink::RecorderHost> host;
    Platform::Current()->GetBrowserInterfaceBroker()->GetInterface(host.InitWithNewPipeAndPassReceiver());
    // Not bound to the current thread: that may be a worker's, and the browser takes a closed pipe for a dead process.
    host_ = mojo::SharedRemote<c1::mojom::blink::RecorderHost>(std::move(host), base::ThreadPool::CreateSequencedTaskRunner({}));
    host_->AddRing(std::move(region));
    if (Vector<c1::mojom::blink::StopPtr> stops; C1Replaying() && host_->GetStops(&stops)) C1Stops::Get().SetStops(std::move(stops));
    mojo::PendingRemote<c1::mojom::blink::PageControl> control;
    C1Stops::Get().Listen(control.InitWithNewPipeAndPassReceiver());
    host_->SetControl(std::move(control));
  }
  base::WritableSharedMemoryMapping mapping_;
  mojo::SharedRemote<c1::mojom::blink::RecorderHost> host_;
  std::atomic<uint32_t> streams_{0};
};

void PutText(c1::StreamWriter::Record& r, Id id, const String& s) {
  c1::PutString(r, id, C1String(s));
}

std::string Latin1(v8::Isolate* isolate, v8::Local<v8::String> s) {
  if (s.IsEmpty()) return {};
  std::string text(s->Length(), 0);
  s->WriteOneByteV2(isolate, 0, s->Length(), reinterpret_cast<uint8_t*>(text.data()));
  return text;
}

// Straight from V8's memory into the record, so a large source is copied once.
void PutV8(c1::StreamWriter::Record& r, Id id, v8::Isolate* isolate, v8::Local<v8::String> s, size_t most = SIZE_MAX) {
  v8::String::ValueView view(isolate, s);
  const size_t n = std::min<size_t>(static_cast<size_t>(view.length()), most);
  if (view.is_one_byte()) r.Latin1(id, {reinterpret_cast<const char*>(view.data8()), n});
  else r.Utf16(id, {reinterpret_cast<const char16_t*>(view.data16()), n});
}

// A plain object or list as JSON text, without running script: properties that would call a function are left out.
class Inside {
 public:
  static constexpr size_t kMax = 64 * 1024;
  static bool Can(v8::Isolate* isolate, v8::Local<v8::Value> v) {
    if (!v->IsObject() || v->IsProxy() || v->IsFunction() || !isolate->InContext()) return false;
    return v->IsArray() || Latin1(isolate, v.As<v8::Object>()->GetConstructorName()) == "Object";
  }
  static std::u16string Read(v8::Isolate* isolate, v8::Local<v8::Value> v) {
    // Looking at properties counts as a call into V8, which wants to know what to do with waiting promises: leave them.
    v8::MicrotasksScope leave(isolate->GetCurrentContext(), v8::MicrotasksScope::kDoNotRunMicrotasks);
    Inside in(isolate);
    in.Add(v, 0);
    return std::move(in.out_);
  }

 private:
  explicit Inside(v8::Isolate* isolate) : isolate_(isolate), context_(isolate->GetCurrentContext()) {}
  void Quote(v8::Local<v8::String> s) {
    v8::String::ValueView view(isolate_, s);
    const size_t n = std::min<size_t>(static_cast<size_t>(view.length()), kMax);
    out_ += u'"';
    if (view.is_one_byte()) Escape(std::string_view(reinterpret_cast<const char*>(view.data8()), n));
    else Escape(std::u16string_view(reinterpret_cast<const char16_t*>(view.data16()), n));
    out_ += u'"';
  }
  template <typename Text>
  void Escape(Text text) {
    static constexpr std::u16string_view kHex = u"0123456789abcdef";
    for (const auto unit : text) {
      const char16_t c = static_cast<std::make_unsigned_t<std::conditional_t<sizeof(unit) == 1, char, uint16_t>>>(unit);
      if (c == u'"' || c == u'\\') { out_ += u'\\'; out_ += c; }
      else if (c < 32) { out_ += u"\\u00"; out_ += kHex[c >> 4]; out_ += kHex[c & 15]; }
      else out_ += c;
    }
  }
  void Text(std::string_view s) { out_.append(s.begin(), s.end()); }
  void Property(v8::Local<v8::Object> o, v8::Local<v8::Name> key, bool name, int depth) {
    v8::Local<v8::Value> found, value;
    auto word = v8::String::NewFromUtf8Literal(isolate_, "value");
    if (!o->GetOwnPropertyDescriptor(context_, key).ToLocal(&found) || !found->IsObject() || !found.As<v8::Object>()->HasOwnProperty(context_, word).FromMaybe(false) ||
        !found.As<v8::Object>()->Get(context_, word).ToLocal(&value)) {
      if (!name) Text("null");
      return;
    }
    if (name) { if (out_.back() != u'{') out_ += u','; Quote(key.As<v8::String>()); out_ += u':'; }
    Add(value, depth + 1);
  }
  void Add(v8::Local<v8::Value> v, int depth) {
    if (out_.size() > kMax || depth > 6) { Text("\"...\""); return; }
    if (v->IsString()) { Quote(v.As<v8::String>()); return; }
    if (v->IsNumber()) { const double n = v.As<v8::Number>()->Value(); Text(std::isfinite(n) ? base::NumberToString(n) : "null"); return; }
    if (v->IsBoolean()) { Text(v.As<v8::Boolean>()->Value() ? "true" : "false"); return; }
    if (v->IsNullOrUndefined()) { Text("null"); return; }
    if (!Can(isolate_, v)) {
      Text("\"[");
      Text(v->IsObject() && !v->IsProxy() ? "object" : "other");
      Text("]\"");
      return;
    }
    auto o = v.As<v8::Object>();
    if (v->IsArray()) {
      const uint32_t n = v.As<v8::Array>()->Length();
      out_ += u'[';
      for (uint32_t i = 0; i < std::min(n, 200u); i++) {
        if (i) out_ += u',';
        Property(o, v8::String::NewFromUtf8(isolate_, base::NumberToString(i).c_str()).ToLocalChecked(), false, depth);
      }
      if (n > 200) Text(",\"...\"");
      out_ += u']';
      return;
    }
    out_ += u'{';
    v8::Local<v8::Array> names;
    if (o->GetOwnPropertyNames(context_, static_cast<v8::PropertyFilter>(v8::ONLY_ENUMERABLE | v8::SKIP_SYMBOLS), v8::KeyConversionMode::kConvertToString).ToLocal(&names))
      for (uint32_t i = 0; i < std::min(names->Length(), 200u); i++)
        if (v8::Local<v8::Value> key; names->Get(context_, i).ToLocal(&key) && key->IsString()) Property(o, key.As<v8::Name>(), true, depth);
    out_ += u'}';
  }
  v8::Isolate* const isolate_;
  const v8::Local<v8::Context> context_;
  std::u16string out_;
  STACK_ALLOCATED();
};

// V8's names for its functions, as a page knows them.
std::pair<std::string, std::string> PageName(std::string_view v8_name) {
  auto lower = [](std::string_view s) { std::string out(s); out[0] = base::ToLowerASCII(out[0]); return out; };
  if (v8_name == "DateNow") return {"Date", "now"};
  if (v8_name == "ErrorStack") return {"Error", "stack"};
  if (v8_name == "JsonStringify") return {"JSON", "stringify"};
  if (v8_name == "IntlSupportedValuesOf") return {"Intl", "supportedValuesOf"};
  if (v8_name == "DateTimeFormatInternalFormat") return {"Intl.DateTimeFormat", "format"};
  const size_t at = v8_name.find("Prototype");
  if (at == v8_name.npos) return {"", std::string(v8_name)};
  const std::string owner(v8_name.substr(0, at));
  return {owner == "Date" ? owner : "Intl." + owner, lower(v8_name.substr(at + 9))};
}

// The interface and the name of an API. A function that hides its name from the page has both in one: "chrome.loadTimes".
std::pair<std::string, std::string> NamesOf(const v8::c1::ApiCall& call) {
  std::string owner = Latin1(call.isolate, call.interface_name), name = Latin1(call.isolate, call.name);
  if (const size_t dot = owner.find('.'); name.empty() && dot != owner.npos) {
    name = owner.substr(dot + 1);
    owner.resize(dot);
  }
  return {std::move(owner), std::move(name)};
}

// Of a request or an answer. It tells which answer of the network a page puts into a cache.
String AddressOf(v8::Isolate* isolate, v8::Local<v8::Value> v) {
  if (const Response* response = V8Response::ToWrappable(isolate, v)) return response->url();
  if (const Request* request = V8Request::ToWrappable(isolate, v)) return request->url();
  return String();
}

// Whether an earlier visit can have put values there. Code and pictures lie in caches too, and nobody asks what these were.
bool IsKeptValue(v8::Isolate* isolate, v8::Local<v8::Value> v) {
  v8::HandleScope scope(isolate);
  const Response* response = V8Response::ToWrappable(isolate, v);
  if (!response || response->GetResponse()->ResponseSource() != network::mojom::FetchResponseSource::kCacheStorage) return false;
  const String type = response->GetResponse()->InternalMIMEType();
  return type.empty() || type.contains("json") || type == "text/plain";
}

// A JavaScript value copied out without running any script: no getters, no conversions, no toString.
struct Plain {
  static constexpr uint32_t kMaxText = 256 * 1024;
  static constexpr size_t kMaxBytes = 64 * 1024;

  std::string kind;  // Empty for numbers and strings, which speak for themselves
  std::variant<std::monostate, double, std::string, std::u16string, std::vector<uint8_t>> value ALLOW_DISCOURAGED_TYPE("copied straight into a record");

  // `inside` also copies the contents of plain objects and lists.
  static Plain Read(v8::Isolate* isolate, v8::Local<v8::Value> v, bool inside = false) {
    if (v.IsEmpty() || v->IsUndefined()) return {"undefined", {}};
    if (v->IsNull()) return {"null", {}};
    if (v->IsBoolean()) return {"boolean", v.As<v8::Boolean>()->Value() ? 1.0 : 0.0};
    if (v->IsNumber()) return {"", v.As<v8::Number>()->Value()};
    if (v->IsString()) {
      auto s = v.As<v8::String>();
      const uint32_t whole = s->Length(), n = std::min(whole, kMaxText);
      Plain out;
      if (n < whole) out.kind = "first part of " + base::NumberToString(whole) + " characters";
      if (s->ContainsOnlyOneByte()) {
        std::string text(n, 0);
        s->WriteOneByteV2(isolate, 0, n, reinterpret_cast<uint8_t*>(text.data()));
        out.value = std::move(text);
      } else {
        std::u16string text(n, 0);
        s->WriteV2(isolate, 0, n, reinterpret_cast<uint16_t*>(text.data()));
        out.value = std::move(text);
      }
      return out;
    }
    if (v->IsFunction()) return {"function", {}};
    if (v->IsSymbol()) return {"symbol", {}};
    if (v->IsBigInt()) return {"bigint", {}};
    if (!v->IsObject()) return {"unknown", {}};
    if (v->IsProxy()) return {"object Proxy", {}};
    if (inside && Inside::Can(isolate, v)) return {"json", Inside::Read(isolate, v)};
    // The name is only a hint: a page can rename its own objects.
    Plain out{"object " + Latin1(isolate, v.As<v8::Object>()->GetConstructorName()), {}};
    if (v->IsArrayBufferView()) {
      auto view = v.As<v8::ArrayBufferView>();
      std::vector<uint8_t> bytes(std::min(view->ByteLength(), kMaxBytes));
      bytes.resize(view->CopyContents(bytes.data(), bytes.size()));
      if (view->ByteLength() > bytes.size()) out.kind += ", first part of " + base::NumberToString(view->ByteLength()) + " bytes";
      out.value = std::move(bytes);
    } else if (v->IsArrayBuffer()) {  // What encrypting and hashing give back
      auto buffer = v.As<v8::ArrayBuffer>();
      const size_t whole = buffer->ByteLength(), n = std::min(whole, kMaxBytes);
      if (n) {
        // SAFETY: V8 owns `ByteLength()` bytes there, and no script runs until they are copied.
        const auto bytes = UNSAFE_BUFFERS(base::span(static_cast<const uint8_t*>(buffer->Data()), n));
        out.value = std::vector<uint8_t>(bytes.begin(), bytes.end());
      }
      if (whole > n) out.kind += ", first part of " + base::NumberToString(whole) + " bytes";
    } else if (const String address = AddressOf(isolate, v); address.length()) {  // One that the page made with `new Response` has none.
      out.value = Of(address).value;
    }
    return out;
  }

  // For the console. Takes no longer for a large value than for a small one.
  static Plain Logged(v8::Isolate* isolate, v8::Local<v8::Value> v, C1PreviewRoom& room) {
    if (v->IsNullOrUndefined() || v->IsBoolean() || v->IsNumber()) return Read(isolate, v);
    if (!v->IsString()) return {"preview", Narrow(C1Preview(isolate, v, room))};
    const size_t whole = static_cast<size_t>(v.As<v8::String>()->Length());
    std::u16string text = v8::c1::Beginning(isolate, v.As<v8::String>(), room.characters);
    room.characters -= text.size();
    const bool cut = text.size() < whole;
    return {cut ? "first part of " + base::NumberToString(whole) + " characters" : std::string(), Narrow(std::move(text))};
  }
  // Half the room, for the many texts that allow it.
  static decltype(value) Narrow(std::u16string text) {
    if (std::ranges::any_of(text, [](char16_t c) { return c > 0xFF; })) return text;
    return std::string(text.begin(), text.end());
  }
  size_t Bytes() const {
    return std::visit([](const auto& x) -> size_t {
      using T = std::decay_t<decltype(x)>;
      if constexpr (std::is_same_v<T, std::monostate> || std::is_same_v<T, double>) return sizeof(double);
      else return x.size() * sizeof(typename T::value_type);
    }, value);
  }

  static Plain Of(const String& s) {
    if (s.IsNull()) return {"null", {}};
    const wtf_size_t whole = s.length(), n = std::min<wtf_size_t>(whole, kMaxText);
    Plain out;
    if (n < whole) out.kind = "first part of " + base::NumberToString(whole) + " characters";
    if (s.Is8Bit()) {
      const auto text = base::as_chars(s.Span8().first(n));
      out.value = std::string(text.begin(), text.end());
    } else {
      const auto text = s.Span16().first(n);
      out.value = std::u16string(text.begin(), text.end());
    }
    return out;
  }

  uint64_t Hash() const {
    const uint64_t h = c1::ApiCalls::Mix(value.index(), std::hash<std::string>()(kind));
    return c1::ApiCalls::Mix(h, std::visit([](const auto& x) -> uint64_t {
      using T = std::decay_t<decltype(x)>;
      if constexpr (std::is_same_v<T, std::monostate>) return 0;
      else if constexpr (std::is_same_v<T, std::vector<uint8_t>>) return base::FastHash(x);
      else return std::hash<T>()(x);
    }, value));
  }

  // Leaves only the start of a long value once its API has used up its share.
  void Fit(c1::ApiCalls::Api& api, bool keep_all) {
    std::visit([&](auto& x) {
      using T = std::decay_t<decltype(x)>;
      if constexpr (!std::is_same_v<T, std::monostate> && !std::is_same_v<T, double>) {
        const size_t whole = x.size(), unit = sizeof(typename T::value_type);
        if (keep_all || c1::ApiCalls::KeepWhole(api, whole * unit)) return;
        x.resize(c1::ApiCalls::kShort / unit);
        // A value that was cut before already names its real size.
        if (kind.find("first part of") != std::string::npos) return;
        if (!kind.empty()) kind += ", ";
        kind += "first part of " + base::NumberToString(whole) + (std::is_same_v<T, std::vector<uint8_t>> ? " bytes" : " characters");
      }
    }, value);
  }

  // The kind follows its value directly; see recording.js.
  void Put(c1::StreamWriter::Record& r, Id id) const {
    if (auto* n = std::get_if<double>(&value)) r.F64(id, *n);
    else if (auto* s = std::get_if<std::string>(&value)) r.Latin1(id, *s);
    else if (auto* w = std::get_if<std::u16string>(&value)) r.Utf16(id, *w);
    else if (auto* b = std::get_if<std::vector<uint8_t>>(&value)) r.Bytes(id, *b);
    else r.Bytes(id, {});
    if (!kind.empty()) r.Latin1(Id::kValueKind, kind);
  }
};

// True unless V8 was started in a way that lets optimised code skip the API hook.
std::atomic<bool> g_every_call{true};

// Workers by their token, for what turn_order.h calls a path. The page that makes one and the worker itself are different threads.
class WorkerPaths {
 public:
  static WorkerPaths& Get() {
    static base::NoDestructor<WorkerPaths> paths;
    return *paths;
  }
  void Put(const base::UnguessableToken& worker, std::string path) {
    base::AutoLock lock(lock_);
    paths_.insert_or_assign(worker, std::move(path));
  }
  std::string Of(const base::UnguessableToken& worker) {
    base::AutoLock lock(lock_);
    auto it = paths_.find(worker);
    return it == paths_.end() ? std::string() : it->second;
  }

 private:
  base::Lock lock_;
  std::map<base::UnguessableToken, std::string> paths_ ALLOW_DISCOURAGED_TYPE("used from any thread") GUARDED_BY(lock_);
};

// An address as order.js compares it: the number in a blob's address and the query of any other differ from visit to visit.
std::string WithoutNonce(std::string url) {
  url.resize(std::min(url.size(), url.starts_with("blob:") ? url.rfind('/') : url.find_first_of("?#")));
  return url;
}

// How long the timer that is being set will wait, in milliseconds.
std::optional<double>& TimerDelay() {
  thread_local std::optional<double> delay;
  return delay;
}

const C1Asker*& Behalf() {
  thread_local const C1Asker* asker = nullptr;
  return asker;
}

// A script or function the browser started, and why.
struct RunPlace {
  uint32_t realm = 0;
  uint64_t cause = 0, script = 0, line = 0, column = 0;
  bool first = false;    // The script itself, not one of its functions
  bool outside = false;  // Started by the browser or an extension, not by the page
  std::string name;
};

// All pages of a process are of one profile, so this holds for everything in it.
bool InPrivateWindow() {
  static const bool yes = base::CommandLine::ForCurrentProcess()->GetSwitchValueASCII(c1::kRecordSwitch) == c1::kPrivateWindow;
  return yes;
}

// One per thread. A worker's ends with its thread; the main thread's ends with the process.
class Stream : public C1Answers::Recorder {
 public:
  Stream() : ring_(Ring::Get().writer()), writer_(ring_, Ring::Get().NextStream()) {
    // Flag 1: no counter ends with the last record that happened to say it, see WriteCounts(). Flag 2: a private window. The first record
    // of a thread always fits, so this is known also when that of a page is lost.
    writer_.Begin(Kind::kStreamBegin, 0, Now()).U64(Id::kVersion, c1::kFormatVersion).Latin1(Id::kType, IsMainThread() ? "page" : "worker").U64(Id::kResult, g_every_call).U64(Id::kFlags, InPrivateWindow() ? 3 : 1).Commit();
    Existing() = this;
    order_.OnGiveUp(blink::BindRepeating(&Stream::OnOrderGivenUp, blink::Unretained(this)));
  }
  ~Stream() override {
    Existing() = nullptr;
    trace_.reset();
    answers_.Flush();
    WriteTurns();
    WriteCounts();
    writer_.Begin(Kind::kStreamEnd, 0, Now()).Commit();
  }

  static Stream& Current() {
    static ThreadSpecific<Stream>& streams = *new ThreadSpecific<Stream>;
    return *streams;
  }

  // Null when nothing was recorded on this thread yet, or when the thread is on its way out.
  static Stream*& Existing() {
    thread_local Stream* stream = nullptr;
    return stream;
  }

  c1::StreamWriter& writer() override { return writer_; }
  c1::Causes& causes() { return causes_; }
  uint64_t causes_now() const { return causes_.Now(); }

  uint32_t Realm(ExecutionContext* context) {
    if (!context) return 0;
    // Extensions and Brave itself run code on a page in worlds of their own, with separate globals. That is not the page's doing.
    v8::Isolate* isolate = context->GetIsolate();
    if (!isolate || !isolate->InContext()) return Realm(context, nullptr);
    v8::HandleScope scope(isolate);
    return Realm(context, SeparateWorld(isolate, isolate->GetCurrentContext()));
  }
  static const DOMWrapperWorld* SeparateWorld(v8::Isolate* isolate, v8::Local<v8::Context> context) {
    ScriptState* state = context.IsEmpty() ? nullptr : ScriptState::MaybeFrom(isolate, context);
    return state && !state->World().IsMainWorld() && !state->World().IsWorkerOrWorkletWorld() ? &state->World() : nullptr;
  }
  uint32_t Realm(ExecutionContext* context, const DOMWrapperWorld* world) {
    // A worker made from a module has no address until its script arrives, and asking for one then ends the process.
    if (auto* worker = DynamicTo<WorkerGlobalScope>(context); worker && !worker->IsUrlValid()) return 0;
    const auto key = std::pair(context->GetExecutionContextToken().value(), world ? world->GetWorldId() : 0);
    // Asked with every call, and nearly always for the same one.
    if (last_realm_ && key == last_realm_key_) return last_realm_;
    auto [it, added] = realms_.try_emplace(key, static_cast<uint32_t>(realms_.size() + 1));
    if (added) WriteRealm(context, world, it->second);
    last_realm_key_ = key;
    return last_realm_ = it->second;
  }
  // For the V8 hook, which may write nothing about a realm that is new here.
  static uint32_t KnownRealm(v8::Isolate* isolate, v8::Local<v8::Context> of) {
    ExecutionContext* context = Existing() ? ToExecutionContext(of) : nullptr;
    if (!context) return 0;
    const DOMWrapperWorld* world = SeparateWorld(isolate, of);
    const auto found = Existing()->realms_.find(std::pair(context->GetExecutionContextToken().value(), world ? world->GetWorldId() : 0));
    return found == Existing()->realms_.end() ? 0 : found->second;
  }
  // Where script is running now, 0 for nowhere.
  uint32_t RealmHere(v8::Isolate* isolate) {
    if (!isolate->InContext()) return 0;
    v8::HandleScope scope(isolate);
    return Realm(CurrentExecutionContext(isolate));
  }
  void WriteRealm(ExecutionContext* context, const DOMWrapperWorld* world, uint32_t realm) {
    SetWhole(context, world, realm);
    auto r = writer_.Begin(Kind::kRealmBegin, realm, Now());
    if (InPrivateWindow()) r.U64(Id::kFlags, 1);
    PutText(r, Id::kUrl, context->Url().GetString());
    if (const SecurityOrigin* origin = context->GetSecurityOrigin()) PutText(r, Id::kOrigin, origin->ToString());
    // The same frame number the debugging interface uses, so records and pages can be matched.
    if (auto* window = DynamicTo<LocalDOMWindow>(context); window && window->GetFrame())
      r.Latin1(Id::kFrame, window->GetFrame()->GetDevToolsFrameToken().ToString()).Latin1(Id::kTop, window->GetFrame()->Tree().Top().GetDevToolsFrameToken().ToString());
    if (const std::string path = world ? std::string() : PathOf(context); !path.empty()) {
      r.Latin1(Id::kPath, path);
      if (C1Replaying() && path != "0" && context->IsWindow()) inside_of_.insert_or_assign(realm, " in " + path);
    }
    if (world) {
      r.U64(Id::kWorld, static_cast<uint64_t>(world->GetWorldId()));
      PutText(r, Id::kName, world->IsIsolatedWorld() ? world->NonMainWorldHumanReadableName() : String());
    }
    r.Commit();
  }
  // Whether every call of a realm is recorded, because its site or that of the page around it was named.
  bool Whole(uint32_t realm) const { return !whole_.empty() && whole_.contains(realm); }
  void SetWhole(ExecutionContext* context, const DOMWrapperWorld* world, uint32_t realm) {
    static const base::NoDestructor<std::string> sites(base::CommandLine::ForCurrentProcess()->GetSwitchValueASCII(c1::kRecordAllSwitch));
    if (sites->empty() || world) return;
    auto named = [](const SecurityOrigin* origin) {
      if (origin) origin = origin->GetOriginOrPrecursorOriginIfOpaque();
      return origin && c1::IsAmongSites(*sites, origin->Host().Utf8(), origin->Port());
    };
    auto* window = DynamicTo<LocalDOMWindow>(context);
    const Frame* frame = window ? window->GetFrame() : nullptr;
    const SecurityContext* top = frame ? frame->Tree().Top().GetSecurityContext() : nullptr;
    if (named(context->GetSecurityOrigin()) || (top && named(top->GetSecurityOrigin()))) whole_.insert(realm);
    else whole_.erase(realm);
  }
  // The first document of a frame and the one after it can share one window. The realm then says its new address under its old number.
  void OnDocument(LocalDOMWindow* window) {
    if (inside_) return;
    base::AutoReset<bool> guard(&inside_, true);
    const size_t known = realms_.size();
    const uint32_t realm = Realm(window, nullptr);
    if (realms_.size() == known) WriteRealm(window, nullptr, realm);
  }

  // Gives a reason its number and writes it down when it is new. Call it before a record is begun, never in between.
  uint64_t Cause(c1::CauseType type, uint32_t realm, std::string_view name, std::span<const c1::StackFrame> callers, uint64_t because, uint64_t message = 0, uint32_t script = 0, std::string_view sender = {}) {
    uint64_t what = c1::ApiCalls::Mix(static_cast<uint64_t>(type) << 32 | realm, std::hash<std::string_view>()(name));
    what = c1::ApiCalls::Mix(c1::ApiCalls::Mix(what, message), script);
    if (!sender.empty()) what = c1::ApiCalls::Mix(what, std::hash<std::string_view>()(sender));
    for (const auto& f : callers) what = c1::ApiCalls::Mix(c1::ApiCalls::Mix(what, static_cast<uint64_t>(f.script) << 32 | f.line), f.column);
    const auto [number, fresh] = causes_.Add(what, because);
    if (!fresh) return number;
    if (C1Replaying()) {
      Describe(number, realm, type, name, callers, script, sender, because);
      if (cause_places_.size() >= c1::Causes::kMost) cause_places_.clear();
      if (const auto place = callers.empty() ? PlaceOfCause(because) : callers[0]) cause_places_.insert_or_assign(number, *place);
    }
    auto r = writer_.Begin(Kind::kCause, realm, Now());
    r.U64(Id::kTask, number).U64(Id::kType, static_cast<uint64_t>(type)).Latin1(Id::kName, name);
    if (message) r.U64(Id::kEdge, message);
    if (script) r.U64(Id::kScript, script);
    if (!sender.empty()) r.Latin1(Id::kPath, sender);
    // Of the first time only. It does not tell reasons apart, or a page that waits a random time would never repeat itself.
    if (type == c1::CauseType::kTask && TimerDelay()) r.F64(Id::kValue, *TimerDelay());
    PutCause(r, because);
    if (!callers.empty()) r.Stack(callers);
    r.Commit();
    return number;
  }
  // Keeps a reason as the same text that OrderBook in order.js makes of its record, because the recorded order is told in those.
  void Describe(uint64_t number, uint32_t realm, c1::CauseType type, std::string_view name, std::span<const c1::StackFrame> callers, uint32_t script, std::string_view sender, uint64_t because) {
    static constexpr auto kTypes = std::to_array<std::string_view>({"", "task", "event", "callback", "answer", "message", "several answers", "script", "parser", "network", "answered"});
    auto address = [this](uint32_t id) { auto it = addresses_.find(id); return it == addresses_.end() ? std::string() : it->second; };
    std::string text(kTypes[static_cast<size_t>(type)]);
    if (!name.empty()) text += " " + std::string(name);
    // The event that hands over a message: the message says more, because it names its sender.
    const bool hands_over = type == c1::CauseType::kEvent && TextOf(because).starts_with("message ");
    if (hands_over) text = TextOf(because);
    if (type == c1::CauseType::kAnswered && TextOf(because).starts_with("answer ")) text += TextOf(because).substr(std::string_view("answer").size());
    if (!callers.empty()) {
      const c1::StackFrame place = made_.Recorded(callers[0]).value_or(callers[0]);
      text += " from " + address(callers[0].script) + ":" + base::NumberToString(place.line) + ":" + base::NumberToString(place.column);
    }
    else if (script) text += " " + address(script);
    else if (!sender.empty()) text += " of " + std::string(sender);
    if (!hands_over) text += PlaceOf(realm);
    if (texts_.size() >= c1::Causes::kMost) texts_.clear();  // Those are not waited for any more.
    texts_.insert_or_assign(number, std::move(text));
  }
  // Where the script stood that brought this about, directly or not.
  std::optional<c1::StackFrame> PlaceOfCause(uint64_t cause) const {
    auto it = cause_places_.find(cause);
    return it == cause_places_.end() ? std::nullopt : std::optional(it->second);
  }
  // Frames of one page can run the same script. This tells them apart; the outermost page goes without.
  std::string PlaceOf(uint32_t realm) const {
    auto it = inside_of_.find(realm);
    return it == inside_of_.end() ? std::string() : it->second;
  }
  // From here on nothing waits any more.
  void OnOrderGivenUp(const std::string& next, const std::string& instead) {
    writer_.Begin(Kind::kDivergence, 0, Now()).U64(Id::kType, static_cast<uint64_t>(c1::Match::kOrderGivenUp)).Latin1(Id::kName, next).Latin1(Id::kPath, instead).Commit();
  }
  // Takes the recorded answers and the order of a page before its first turn. Otherwise it is only known when the page asks for its
  // first answer, and what comes before that is not held.
  void Prepare(ExecutionContext* context) {
    if (inside_ || !context) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context, nullptr);
    if (!realm || !prepared_.insert(realm).second) return;
    order_.Knows(context);
    answers_.Prepare({context->GetIsolate(), context, realm, 0, false});
  }
  bool ScriptMustWait(ExecutionContext* context, const KURL& url, const void* script) {
    if (!IsMoment(context)) return false;
    Prepare(context);
    const std::string address = WithoutNonce(url.GetString().Utf8());
    return !address.empty() && order_.MustWait(context, base::StrCat({"script ", address, PlaceOf(Realm(context))}), Address(script));
  }
  bool MessageMustWait(ExecutionContext* context, const char* api, const std::string& from) {
    return order_.MustWait(context, base::StrCat({"message ", api, from.empty() ? "" : " of ", from, PlaceOf(Realm(context))}), 0);
  }
  std::string TextOf(uint64_t cause) const {
    auto it = texts_.find(cause);
    return it == texts_.end() ? std::string() : it->second;
  }
  void KnowAddress(uint32_t script, std::string address) {
    if (C1Replaying()) addresses_.insert_or_assign(script, WithoutNonce(std::move(address)));
  }
  static void PutCause(c1::StreamWriter::Record& r, uint64_t cause) {
    if (cause) r.U64(Id::kCause, cause);
  }

  void OnSchedule(ExecutionContext* context, const StringView& name, const void* task) {
    if (inside_) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context);
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = Stack(context->GetIsolate(), realm, frames);
    asked_.Put(task, Cause(c1::CauseType::kTask, realm, name.ToString().Utf8(), std::span(frames).first(depth), causes_.Now()));
  }
  void OnTaskBegin(const void* task) {
    auto it = asked_.Get(task);
    causes_.Begin(it == asked_.end() ? causes_.Now() : it->second);
  }
  static uintptr_t Address(const void* task) { return reinterpret_cast<uintptr_t>(task); }
  bool TimerMustWait(ExecutionContext* context, const void* task) {
    auto it = asked_.Peek(task);
    return it != asked_.end() && order_.MustWait(context, TextOf(it->second), Address(task));
  }
  bool FrameMustWait(const void* task) {
    auto it = asked_.Peek(task);
    return it != asked_.end() && order_.NotYet(TextOf(it->second));
  }
  void SetTimer(const void* task, C1Hurry hurry) {
    if (auto it = asked_.Peek(task); it != asked_.end()) order_.SetTimer(Address(task), TextOf(it->second), std::move(hurry));
  }
  C1TurnOrder& order() { return order_; }

  void Forget(const void* task) {
    if (C1Replaying()) order_.Forget(Address(task));
    if (auto it = asked_.Peek(task); it != asked_.end()) asked_.Erase(it);
  }

  // An address can be used again, so a promise nobody can be named for must not inherit the one before it.
  void OnPromise(ScriptState* state, const ExceptionContext& api, const void* resolver) {
    ExecutionContext* context = ExecutionContext::From(state);
    if (inside_ || !context) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context);
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = Stack(state->GetIsolate(), realm, frames);
    promised_.erase(resolver);
    // Some do not say what they are for, such as those of SubtleCrypto. The call that returns the promise does; see OnApiCall().
    unnamed_ = api.GetClassName() ? 0 : reinterpret_cast<uintptr_t>(resolver);
    if (!depth) { Forget(resolver); return; }
    if (api.GetClassName() && api.GetPropertyName() && c1::Promised(api.GetClassName(), api.GetPropertyName())) Expect(realm, base::StrCat({api.GetClassName(), ".", api.GetPropertyName()}), resolver);
    std::string name = api.GetClassName() ? api.GetClassName() : "";
    if (api.GetPropertyName()) name += (name.empty() ? "" : ".") + std::string(api.GetPropertyName());
    asked_.Put(resolver, Cause(c1::CauseType::kAnswer, realm, name, std::span(frames).first(depth), causes_.Now()));
  }
  // Several questions can be open at once and be answered in any order, so each has a name of its own.
  void Expect(uint32_t realm, const std::string& api, const void* resolver) {
    static constexpr uint64_t kMostAsked = 2000;
    const uint64_t number = promises_asked_[{realm, api}]++;
    if (number < kMostAsked && promised_.size() < kMostAsked) promised_.emplace(resolver, base::StrCat({api, " result ", base::NumberToString(number)}));
  }
  v8::Local<v8::Value> OnPromiseResult(ScriptState* state, const void* resolver, v8::Local<v8::Value> value, bool kept) {
    if (unnamed_ == reinterpret_cast<uintptr_t>(resolver)) unnamed_ = 0;
    auto it = promised_.find(resolver);
    if (inside_ || it == promised_.end()) return value;
    const std::string api = std::move(it->second);
    promised_.erase(it);
    base::AutoReset<bool> guard(&inside_, true);
    v8::Context::Scope in(state->GetContext());
    v8::MicrotasksScope leave(state->GetContext(), v8::MicrotasksScope::kDoNotRunMicrotasks);
    const auto asked = Ask(state->GetIsolate(), state->GetContext(), c1::HashText(api), false);
    if (!asked) return value;
    const v8::Local<v8::Value> given = answers_.OnResult(*asked, api, value, kept);
    answers_.Forget();
    return given.IsEmpty() ? value : given;
  }
  void OnPromiseKept(ScriptState* state, const void* resolver, bool is_awaited) {
    auto it = asked_.Peek(resolver);
    if (it == asked_.end()) return;
    const uint64_t cause = it->second;
    asked_.Erase(it);
    if (ScriptRunning(state->GetIsolate())) return;  // What waited runs after that script and because of it.
    const uint64_t before = causes_.answer();
    causes_.Answer(before && before != cause ? Cause(c1::CauseType::kSeveral, 0, "", {}, 0) : cause);
    WatchTasks(state->GetIsolate(), state->GetContext());
    ExecutionContext* context = ExecutionContext::From(state);
    if (!is_awaited || !IsMoment(context)) return;  // No code starts when nothing waits for the answer.
    base::AutoReset<bool> guard(&inside_, true);
    // The code runs without BeginRun(). The recorded order has no such entry, see packTurns() in order.js: it is only compared.
    AddMoment(c1::CauseType::kAnswered, 0, "", true, cause);
  }

  static bool ScriptRunning(v8::Isolate* isolate) {
    if (!isolate || !isolate->InContext() || !v8::c1::MayBeRunning(isolate)) return false;
    v8::HandleScope scope(isolate);
    return v8::StackTrace::CurrentStackTrace(isolate, 1)->GetFrameCount() > 0;
  }
  bool BeginCause(c1::CauseType type, ExecutionContext* context, std::string_view name) {
    if (inside_ || !context || ScriptRunning(context->GetIsolate())) return false;
    // A task already says more than the kind of function it calls.
    if (type == c1::CauseType::kCallback && causes_.Now()) return false;
    base::AutoReset<bool> guard(&inside_, true);
    causes_.Begin(Cause(type, Realm(context), name, {}, causes_.Now()));
    return true;
  }

  // What the answers need; see replay.h.
  uint64_t CauseNow() override { return causes_.Now(); }
  size_t Callers(v8::Isolate* isolate, uint32_t realm, std::span<c1::StackFrame> frames) override { return Stack(isolate, realm, frames); }
  bool Contents(v8::Isolate* isolate, v8::Local<v8::Value> v, std::u16string& out) override {
    if (!Inside::Can(isolate, v)) return false;
    out = Inside::Read(isolate, v);
    return true;
  }
  void WatchTasks(ExecutionContext* context) override {
    if (v8::MicrotaskQueue* queue = context->GetMicrotaskQueue()) WatchTasks(queue);
  }
  C1Tape TakeTape(const String& address, bool worker, const std::string& path) override { return Ring::Get().TakeTape(address, worker, path); }
  void TakeOrder(const mojo_base::BigBuffer& order) override { order_.Load(order); }
  const c1::MadeScripts& Scripts() override { return made_; }
  std::string PathOf(ExecutionContext* context) override {
    if (!IsA<LocalDOMWindow>(context)) return WorkerPaths::Get().Of(context->GetExecutionContextToken().value());
    return FramePath(To<LocalDOMWindow>(context)->GetFrame());
  }
  static std::string FramePath(const Frame* frame) {
    if (!frame) return {};
    std::string path;
    for (; const Frame* parent = frame->Tree().Parent(); frame = parent) {
      int number = 0;
      for (const Frame* f = parent->Tree().FirstChild(); f && f != frame; f = f->Tree().NextSibling()) number++;
      path = "/" + base::NumberToString(number) + path;
    }
    return "0" + path;
  }
  // Counted among those of the same place in the code, because two scripts can come in another order. No code made a port that came with a
  // message, so those are counted by themselves.
  static constexpr size_t kMostPorts = 20000;  // Also of messages that are on their way
  void AddPort(ExecutionContext* owner, const void* port) {
    if (ports_.size() >= kMostPorts && !ports_.contains(Address(port))) return;
    std::string place = PlaceInCode(owner->GetIsolate());
    // It came with a message: other messages bring ports as well, and those can come in another order.
    if (place.empty() && !delivered_by_.empty()) place = base::StrCat({" in ", delivered_by_.back()});
    const int number = ++port_numbers_[{owner->GetExecutionContextToken().value(), place}];
    ports_[Address(port)] = base::StrCat({"port ", base::NumberToString(number), place});
  }
  std::string PortName(const void* port) const {
    auto it = ports_.find(Address(port));
    return it == ports_.end() ? std::string() : it->second;
  }
  // " from <address>:<line>:<column>" of the running code, as the recording has it. Empty when none runs. One function can work for
  // several scripts, which then count by themselves: " for <address>" names the script that called it.
  std::string PlaceInCode(v8::Isolate* isolate) const {
    static constexpr size_t kLongest = 200;  // Every message over a port repeats its name, and a data: address has no end.
    if (!isolate || !isolate->InContext()) return {};
    v8::HandleScope scope(isolate);
    static constexpr int kCallers = 16;
    v8::Local<v8::StackTrace> trace = v8::StackTrace::CurrentStackTrace(isolate, kCallers);
    if (!trace->GetFrameCount()) return {};
    v8::Local<v8::StackFrame> frame = trace->GetFrame(isolate, 0);
    const c1::StackFrame here{static_cast<uint32_t>(frame->GetScriptId()), static_cast<uint32_t>(frame->GetLineNumber()), static_cast<uint32_t>(frame->GetColumn())};
    const c1::StackFrame place = made_.Recorded(here).value_or(here);
    const auto address_of = [&](v8::Local<v8::StackFrame> one) {
      std::string address = WithoutNonce(Latin1(isolate, one->GetScriptNameOrSourceURL()));
      address.resize(std::min(address.size(), kLongest));
      return address;
    };
    std::string asked_by;
    for (int n = 1; n < trace->GetFrameCount() && asked_by.empty(); n++) {
      v8::Local<v8::StackFrame> caller = trace->GetFrame(isolate, n);
      if (caller->GetScriptId() != frame->GetScriptId()) asked_by = base::StrCat({" for ", address_of(caller)});
    }
    return base::StrCat({" from ", address_of(frame), ":", base::NumberToString(place.line), ":", base::NumberToString(place.column), asked_by});
  }
  void AddWorker(ExecutionContext* maker, const base::UnguessableToken& worker) {
    const std::string path = PathOf(maker);
    if (!path.empty()) WorkerPaths::Get().Put(worker, base::StrCat({path, "/w", base::NumberToString(++workers_[maker->GetExecutionContextToken().value()])}));
  }

  // Null when what is told is not for a page: extensions and Brave itself run code beside it, and the recording leaves their answers out.
  std::optional<C1Answers::Asked> Ask(v8::Isolate* isolate, v8::Local<v8::Context> context, uint64_t key, bool can_look_around) {
    ExecutionContext* page = context.IsEmpty() ? nullptr : ToExecutionContext(context);
    if (!page || SeparateWorld(isolate, context)) return std::nullopt;
    const uint32_t realm = Realm(page, nullptr);
    if (!realm) return std::nullopt;
    return C1Answers::Asked{isolate, page, realm, key, can_look_around};
  }
  static uint64_t BuiltinKey(const char* name) { return c1::ApiCalls::Mix(1, reinterpret_cast<uintptr_t>(name)); }
  void OnBuiltinAnswer(v8::c1::BuiltinRead& read) {
    v8::Isolate* isolate = read.isolate;
    if (inside_ || !isolate->InContext()) return;
    answers_.Forget();
    // These follow from what the page did itself.
    const std::string_view v8_name(read.name);
    if (v8_name == "ErrorStack" || v8_name == "JsonStringify") return;
    base::AutoReset<bool> guard(&inside_, true);
    v8::EscapableHandleScope scope(isolate);
    v8::Local<v8::Context> context = isolate->GetCurrentContext();
    v8::MicrotasksScope leave(context, v8::MicrotasksScope::kDoNotRunMicrotasks);
    const auto asked = Ask(isolate, context, BuiltinKey(read.name), read.can_look_around);
    if (!asked) return;
    const auto [owner, name] = PageName(v8_name);
    answers_.OnBuiltin(*asked, owner.empty() ? name : owner + "." + name, read);
    if (!read.value.IsEmpty()) read.value = scope.Escape(read.value);
  }
  double OnNumber(ExecutionContext* context, const char* api, double real) {
    if (inside_ || !context) return real;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context, nullptr);
    const double given = realm ? answers_.OnNumber({context->GetIsolate(), context, realm, c1::HashText(api), false}, api, real) : real;
    answers_.Forget();
    return given;
  }
  // Only what a script asks for: the browser reads the same things for itself.
  std::optional<C1Answers::Asked> AskText(ExecutionContext* context, const char* api) {
    v8::Isolate* isolate = context ? context->GetIsolate() : nullptr;
    if (!isolate || !isolate->InContext() || !ScriptRunning(isolate)) return std::nullopt;
    return Ask(isolate, isolate->GetCurrentContext(), c1::HashText(api), true);
  }
  String OnText(ExecutionContext* context, const char* api, const String& real) {
    if (inside_) return real;
    answers_.Forget();
    base::AutoReset<bool> guard(&inside_, true);
    const auto asked = AskText(context, api);
    return asked ? answers_.OnText(*asked, api, real) : real;
  }
  // For as long as the document is there and not only while it moves: in a replay something can come to rest a moment earlier than it did then.
  void Animated(ExecutionContext* context) {
    if (inside_) return;
    base::AutoReset<bool> guard(&inside_, true);
    animated_.insert(Realm(context));
  }
  String OnStyle(ExecutionContext* context, ExecutionContext* of, const String& real) {
    if (inside_ || animated_.empty()) return real;
    {
      base::AutoReset<bool> guard(&inside_, true);
      if (!animated_.contains(Realm(of))) return real;
    }
    return OnText(context, c1::kComputedStyle, real);
  }
  String NextText(ExecutionContext* context, const char* api) {
    if (inside_) return {};
    base::AutoReset<bool> guard(&inside_, true);
    const auto asked = AskText(context, api);
    return asked ? answers_.Next(*asked, api) : String();
  }
  uint64_t OnSeed(v8::Isolate* isolate, v8::Local<v8::Context> context, uint64_t seed) {
    if (inside_) return seed;
    base::AutoReset<bool> guard(&inside_, true);
    const auto asked = Ask(isolate, context, c1::HashText("Math.random"), false);
    if (asked) seed = answers_.OnSeed(*asked, seed);
    answers_.Forget();
    return seed;
  }

  // The time a run began, or 0 when it is inside another.
  uint64_t BeginRun(ExecutionContext* context, int script) {
    uint64_t cause = causes_.Now();
    if (script && !running_ && !inside_ && context) {
      base::AutoReset<bool> guard(&inside_, true);
      cause = Cause(c1::CauseType::kScript, Realm(context), "", {}, cause, 0, static_cast<uint32_t>(script));
    }
    if (C1Replaying() && !running_) Prepare(context);
    causes_.Begin(cause);
    if (running_++) return 0;
    if (C1Replaying()) order_.Began(TextOf(cause));
    const uint64_t now = Now();
    if (turns_.Add(cause, now)) WriteTurns();
    else WriteTurnsLater();
    return now;
  }
  void WriteTurns() {
    turns_later_ = false;
    turns_.Flush([this](uint64_t first, std::span<const uint8_t> packed) { writer_.Begin(Kind::kTurns, 0, Now()).U64(Id::kOffset, first).Bytes(Id::kValue, packed).Commit(); });
  }
  // What is still waiting is lost when the browser ends this process, so it does not wait long.
  void WriteTurnsLater() {
    if (turns_later_ || !base::SequencedTaskRunner::HasCurrentDefault()) return;
    turns_later_ = true;
    base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(FROM_HERE, base::BindOnce([] {
      if (Stream* stream = Existing()) stream->WriteTurns();
    }), base::Milliseconds(250));
  }
  void EndRun(ExecutionContext* context, v8::Local<v8::Function> function, int script, uint64_t began) {
    causes_.End();
    running_--;
    if (C1Replaying() && !running_) order_.Ended();
    if (!began || inside_ || !context) return;
    base::AutoReset<bool> guard(&inside_, true);
    v8::Isolate* isolate = context->GetIsolate();
    v8::HandleScope scope(isolate);
    RunPlace place{.realm = Realm(context), .cause = causes_.Now(), .script = static_cast<uint64_t>(script), .line = 1, .column = 1, .first = function.IsEmpty(), .outside = C1OutsideCode::Running()};
    if (!place.first) {
      for (int i = 0; i < 8 && function->GetBoundFunction()->IsFunction(); i++) function = function->GetBoundFunction().As<v8::Function>();
      if (function->ScriptId() == v8::UnboundScript::kNoScriptId) return;  // One of the browser's own functions
      place.script = static_cast<uint64_t>(function->ScriptId());
      place.line = static_cast<uint64_t>(function->GetScriptLineNumber() + 1);
      place.column = static_cast<uint64_t>(function->GetScriptColumnNumber() + 1);
    }
    uint64_t key = c1::ApiCalls::Mix(place.cause, static_cast<uint64_t>(place.realm) << 32 | place.script);
    key = c1::ApiCalls::Mix(c1::ApiCalls::Mix(key, place.line << 32 | place.column), place.first);
    const uint64_t now = Now();
    runs_.Add(key, now - began, now, [&] {
      if (v8::Local<v8::Value> name; !place.first && (name = function->GetDebugName())->IsString()) place.name = *v8::String::Utf8Value(isolate, name);
      place.name.resize(std::min<size_t>(place.name.size(), 200));
      return place;
    }, [this](const RunPlace& p, uint64_t count, uint64_t ns) { WriteRun(p, count, ns); });
    CountsChanged();
  }
  void WriteRun(const RunPlace& place, uint64_t count, uint64_t ns) {
    auto r = writer_.Begin(Kind::kRun, place.realm, Now());
    r.U64(Id::kScript, place.script).U64(Id::kLine, place.line).U64(Id::kColumn, place.column).U64(Id::kType, place.first).U64(Id::kCount, count).U64(Id::kTotal, ns);
    if (!place.name.empty()) r.Bytes(Id::kName, base::as_byte_span(place.name));
    if (place.outside) r.U64(Id::kNative, 1);
    PutCause(r, place.cause);
    r.Commit();
  }

  // Innermost first. Scripts and functions seen for the first time are named here, because a frame only carries numbers.
  size_t Stack(v8::Isolate* isolate, uint32_t realm, std::span<c1::StackFrame> frames) {
    if (!isolate || !isolate->InContext()) return 0;
    v8::HandleScope scope(isolate);
    return Stack(isolate, realm, v8::StackTrace::CurrentStackTrace(isolate, static_cast<int>(frames.size())), frames);
  }
  size_t Stack(v8::Isolate* isolate, uint32_t realm, v8::Local<v8::StackTrace> trace, std::span<c1::StackFrame> frames) {
    const size_t n = std::min<size_t>(trace->GetFrameCount(), frames.size());
    for (size_t i = 0; i < n; i++) {
      v8::Local<v8::StackFrame> f = trace->GetFrame(isolate, static_cast<uint32_t>(i));
      const v8::c1::TextRange range = v8::c1::FunctionRange(f);
      frames[i] = {static_cast<uint32_t>(f->GetScriptId()), static_cast<uint32_t>(f->GetLineNumber()), static_cast<uint32_t>(f->GetColumn())};
      const auto& [script, line, column] = frames[i];
      if (places_.size() < kMaxPlaces && places_.emplace(script, line, column).second) {
        v8::Local<v8::String> name = f->GetFunctionName();
        if (range.end || (!name.IsEmpty() && name->Length())) {
          auto r = writer_.Begin(Kind::kFunctionSeen, realm, Now());
          r.U64(Id::kScript, script).U64(Id::kLine, line).U64(Id::kColumn, column);
          if (range.end) r.U64(Id::kOffset, static_cast<uint64_t>(range.start)).U64(Id::kEnd, static_cast<uint64_t>(range.end));
          if (name.IsEmpty()) r.Latin1(Id::kName, "");
          else PutV8(r, Id::kName, isolate, name, 1000);
          r.Commit();
        }
      }
      if (!scripts_.insert(script).second) continue;
      auto r = writer_.Begin(Kind::kScriptSeen, realm, Now());
      r.U64(Id::kScript, frames[i].script).U64(Id::kType, f->IsEval());
      if (v8::Local<v8::String> name = f->GetScriptNameOrSourceURL(); !name.IsEmpty()) {
        PutV8(r, Id::kUrl, isolate, name);
        KnowAddress(script, Latin1(isolate, name));
      }
      r.Commit();
    }
    return n;
  }

  // Which recorded script this one is, see made_scripts.h. ScriptBook in src/script-table.js takes the same place and address for it.
  void Meet(const v8::c1::ReadyScript& script, uint32_t realm, ExecutionContext* context, const std::string& address, const std::optional<c1::StackFrame>& call) {
    if (realm && context && tables_.insert(realm).second) {
      const auto rows = Ring::Get().TakeScripts(context->Url().GetString(), !IsMainThread(), PathOf(context));
      if (rows && !made_.Load(base::span(*rows), realm)) writer_.Begin(Kind::kDivergence, realm, Now()).Latin1(Id::kReason, "a table of scripts is damaged").Commit();
    }
    c1::ScriptText text;
    if (script.kind == v8::c1::ReadyScript::kWasm) {
      text.whole = text.core = c1::KeyOf(std::span(script.wasm, script.wasm_size));
    } else if (!script.source.IsEmpty()) {
      v8::String::ValueView view(script.isolate, script.source);
      const size_t length = static_cast<size_t>(view.length());
      text = view.is_one_byte() ? c1::Measure(std::span(view.data8(), length)) : c1::Measure(std::span(view.data16(), length));
    }
    const std::string plain(WithoutNonce(address));
    const uint32_t id = static_cast<uint32_t>(script.id);
    made_.Add(id, call, plain.empty() ? 0 : c1::KeyOf(std::span(plain.data(), plain.size())).hash, text, realm);
    if (const std::vector<uint8_t> told = made_.Told(id); !told.empty()) writer_.Begin(Kind::kScriptMatch, realm, Now()).U64(Id::kScript, id).Bytes(Id::kValue, told).Commit();
  }

  void OnScript(const v8::c1::ReadyScript& script) {
    if (inside_ || !compiled_.insert(script.id).second) return;
    base::AutoReset<bool> guard(&inside_, true);
    v8::Isolate* isolate = script.isolate;
    v8::HandleScope scope(isolate);
    uint32_t realm = 0, maker = 0;
    ExecutionContext* context = nullptr;
    if (isolate->InContext()) {
      context = CurrentExecutionContext(isolate);
      realm = Realm(context);
      // Shields and extensions can put a script into the page's own world. V8 leaves them off the page's stack, but knows whose
      // code is running, and a page cannot change that.
      // Nobody's code is running when WASM was compiled in the background, and V8 must not be asked for it then.
      const DOMWrapperWorld* world = isolate->GetEnteredOrMicrotaskContext().IsEmpty() ? nullptr : SeparateWorld(isolate, isolate->GetIncumbentContext());
      if (world && context && !SeparateWorld(isolate, isolate->GetCurrentContext())) maker = Realm(context, world);
    }
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = Stack(isolate, realm, frames);  // Who made it, for code made while running.
    scripts_.insert(static_cast<uint32_t>(script.id));
    auto r = writer_.Begin(Kind::kScriptCompiled, realm, Now());
    r.U64(Id::kScript, static_cast<uint64_t>(script.id)).U64(Id::kType, script.kind);
    if (!script.name.IsEmpty()) PutV8(r, Id::kUrl, isolate, script.name);
    if (!script.source_url.IsEmpty()) PutV8(r, Id::kName, isolate, script.source_url);
    std::string address = C1Replaying() ? Latin1(isolate, script.name) : std::string();
    if (C1Replaying() && address.empty()) address = Latin1(isolate, script.source_url);
    if (C1Replaying()) KnowAddress(static_cast<uint32_t>(script.id), address);
    r.U64(Id::kLine, static_cast<uint64_t>(script.line)).U64(Id::kColumn, static_cast<uint64_t>(script.column));
    if (maker) r.U64(Id::kParentRealm, maker);
    else if (!depth && C1OutsideCode::Running()) r.U64(Id::kNative, 1);
    if (script.failed) r.U64(Id::kResult, 0);
    PutCause(r, causes_.Now());
    r.Stack(std::span(frames).first(depth));
    if (script.kind == v8::c1::ReadyScript::kWasm) r.Bytes(Id::kSource, {script.wasm, script.wasm_size});
    else if (!script.source.IsEmpty()) PutV8(r, Id::kSource, isolate, script.source);
    r.Commit();
    if (!C1Replaying()) return;
    const auto place = depth ? std::optional(frames[0]) : PlaceOfCause(causes_.Now());
    // One with an address of its own was loaded. Who asked for it does not say which one it is.
    Meet(script, realm, context, address, depth || address.empty() ? place : std::nullopt);
    if (C1Trace::On()) {
      if (!trace_) trace_.emplace(writer_, KnownRealm);
      const bool loaded = script.kind != v8::c1::ReadyScript::kWasm && script.kind != v8::c1::ReadyScript::kEval && !address.empty() && !address.starts_with("about:") &&
                          !(context && address == context->Url().GetString().Utf8());
      trace_->OnScript(script, realm, made_, place && !loaded ? place->script : 0, address);
    }
  }

  void OnApiCall(const v8::c1::ApiCall& call) {
    C1StyleCallOver();
    if (inside_) return;
    // Blink runs a constructor whenever it makes an object to hand out; the page did not call that.
    if (call.info->IsConstructCall() && V8PerIsolateData::From(call.isolate)->InWrapperConstructor()) return;
    base::AutoReset<bool> guard(&inside_, true);
    v8::Isolate* isolate = call.isolate;
    c1::ApiCalls::Api* api = calls_.Find(call.key);
    if (!api) {
      v8::HandleScope scope(isolate);
      const auto [interface_name, name] = NamesOf(call);
      api = calls_.Add(call.key, c1::LevelOf(interface_name, name));
      api->asks_database = c1::AsksDatabase(interface_name, name);
      api->database_answer = c1::AnswersOfDatabase(interface_name, name);
      api->answered = c1::Answered(interface_name, name);
      api->at_source = c1::AnsweredAtSource(interface_name, name);
      api->promised = c1::Promised(interface_name, name);
      api->reads_body = c1::ReadsBody(interface_name, name);
    }
    if (const uintptr_t resolver = std::exchange(unnamed_, 0); resolver && api->promised && !call.threw && call.info->GetReturnValue().Get()->IsPromise()) {
      v8::HandleScope scope(isolate);
      Expect(Realm(CurrentExecutionContext(isolate)), base::StrCat({Latin1(isolate, call.interface_name), ".", Latin1(isolate, call.name)}), reinterpret_cast<const void*>(resolver));
    }
    if (!api->at_source) answers_.Forget();
    if (trace_ && !call.threw && isolate->InContext()) {
      v8::HandleScope scope(isolate);
      trace_->OnCall(isolate, NamesOf(call).second, *call.info);
    }
    uint32_t realm = 0;
    if (isolate->InContext()) {
      v8::HandleScope scope(isolate);
      v8::Local<v8::Context> context = isolate->GetCurrentContext();
      ExecutionContext* page = ToExecutionContext(context);
      const DOMWrapperWorld* world = SeparateWorld(isolate, context);
      realm = page ? Realm(page, world) : 0;
      // First, so that a replay also records what the page was really told. Not for code of another world, see Ask().
      if (api->answered && realm && !world) answers_.OnCall({isolate, page, realm, call.key, !call.threw}, call);
    }
    if (api->asks_database && !call.threw) {
      v8::HandleScope scope(isolate);
      if (auto old = database_asked_.Peek(WrappedIn(isolate, call.info->GetReturnValue().Get())); old != database_asked_.end()) database_asked_.Erase(old);
    }
    calls_.CountIn(realm, call.key, *api);
    CountsChanged();
    // The error of a call that threw waits while this runs, unless it ends the script.
    const bool can_look = !call.threw || !isolate->IsExecutionTerminating();
    const bool kept_value = api->reads_body && !call.threw && IsKeptValue(isolate, call.info->This());
    const bool whole = kept_value || Whole(realm), close = LooksAt(isolate, call.key, *api, whole, can_look);
    if (!close && !c1::ApiCalls::Write(api->calls)) return;

    v8::HandleScope scope(isolate);
    const auto& info = *call.info;
    const auto [interface_name, name] = NamesOf(call);
    if (name.empty()) return;  // V8's own getter for error stacks; OnBuiltin has it under its real name.
    Plain result = call.threw ? Plain{"threw", {}} : info.IsConstructCall() ? Plain{"object " + name, {}} : Plain::Read(isolate, info.GetReturnValue().Get(), true);
    // After the call, so that a buffer the call filled is seen filled.
    std::vector<Plain> arguments ALLOW_DISCOURAGED_TYPE("short, and holds nothing of Blink's");
    for (int i = 0; i < (whole ? info.Length() : std::min(info.Length(), 8)); i++) arguments.push_back(Plain::Read(isolate, info[i], !call.threw));
    // One line often listens for many kinds of events, or stores many things; each counts by itself.
    uint64_t what = result.Hash();
    if (close) for (const Plain& argument : arguments) what = c1::ApiCalls::Mix(what, argument.Hash());
    c1::ApiCalls::Place* place = nullptr;
    if (!Due(isolate, *api, call.key, realm, close, can_look, what, place) && !kept_value) return;

    std::array<c1::StackFrame, 32> frames;
    const size_t depth = can_look ? Stack(isolate, realm, frames) : 0;
    // The answer of a promise or of a database comes later; the number links it to this call.
    uint64_t question = 0;
    if (close && !call.threw) {
      const v8::Local<v8::Value> given = info.GetReturnValue().Get();
      if (given->IsPromise()) question = Await(isolate, given.As<v8::Promise>(), realm, *api, whole, kept_value);
      else if (kept_value) question = AwaitBody(isolate, info.This(), realm);
      else if (api->asks_database) question = AwaitDatabase(isolate, given);
    }
    result.Fit(*api, whole);
    auto r = writer_.Begin(Kind::kApiCall, realm, Now());
    r.Latin1(Id::kApi, interface_name).Latin1(Id::kName, name).U64(Id::kTotal, api->calls);
    PutCount(r, place);
    if (const C1Place* here = answers_.current()) r.U64(Id::kCall, here->call);
    if (question) r.U64(Id::kEdge, question);
    PutCause(r, causes_.Now());
    r.Stack(std::span(frames).first(depth));
    result.Put(r, Id::kValue);
    for (Plain& argument : arguments) {
      argument.Fit(*api, whole);
      argument.Put(r, Id::kArgument);
    }
    if (static_cast<size_t>(info.Length()) > arguments.size()) r.U64(Id::kOffset, static_cast<uint64_t>(info.Length()));
    if (const uint64_t flags = (api->level == c1::Level::kBusy ? 2 : 0) | (kept_value ? 4 : 0)) r.U64(Id::kFlags, flags);
    Finish(r, *api, place);
    if (!api->database_answer || result.kind == "null") return;
    const auto asked = database_asked_.Peek(WrappedIn(isolate, info.This()));
    if (asked != database_asked_.end()) WriteAnswer(realm, asked->second, name == "get result", result);
  }

  // What a page read, set or deleted by naming it: localStorage.id. `api` and `name` are those of the function that does the same.
  void OnByName(ExecutionContext* context, const C1Named& named) {
    v8::Isolate* isolate = context->GetIsolate();
    if (inside_ || !isolate->InContext() || !(named.is_asked || v8::c1::IsAskedByName(isolate))) return;
    base::AutoReset<bool> guard(&inside_, true);
    v8::HandleScope scope(isolate);
    // One place in Blink asks for each, so the addresses of the two names stand for them.
    const uint64_t id = c1::ApiCalls::Mix(BuiltinKey(named.api), reinterpret_cast<uintptr_t>(named.name));
    if (!named.is_answer) answers_.Forget();
    c1::ApiCalls::Api* api = calls_.Find(id);
    if (!api) api = calls_.Add(id, c1::LevelOf(named.api, named.name));
    OnProperty(isolate, id, *api, named.api, named.name, [&](Plain& answer, std::vector<Plain>& arguments) {
      answer = named.found ? Plain{"boolean", *named.found ? 1.0 : 0.0} : named.kind ? Plain{named.kind, {}} : Plain::Of(named.result);
      arguments.push_back(Plain::Of(named.key));
      if (named.set) arguments.push_back(Plain::Of(*named.set));
    });
  }

  // What a script got from an object by an index or a name, where Blink does not tell it itself. Returns whether it is recorded here.
  bool OnListed(const v8::c1::ListRead& read) {
    v8::Isolate* isolate = read.isolate;
    if (inside_ || !isolate->InContext()) return false;
    base::AutoReset<bool> guard(&inside_, true);
    const auto pick = static_cast<c1::Pick>(read.key & 3);
    const uint64_t id = c1::ApiCalls::Mix(read.key, 0x11575);  // Apart from the functions, whose keys are made of two hashes as well
    c1::ApiCalls::Api* api = calls_.Find(id);
    if (!api) {
      v8::HandleScope scope(isolate);
      const std::string owner = Latin1(isolate, read.owner);
      api = calls_.Add(id, c1::LevelOf(owner, c1::NameOf(pick)));
      api->told_elsewhere = c1::ToldInBlink(owner, pick);
    }
    if (api->told_elsewhere) return false;
    answers_.Forget();
    v8::HandleScope scope(isolate);
    OnProperty(isolate, id, *api, {}, c1::NameOf(pick), [&](Plain& answer, std::vector<Plain>& arguments) {
      answer = Plain::Read(isolate, read.value);
      if (!read.asked.IsEmpty()) arguments.push_back(Plain::Read(isolate, read.asked));
    }, read.owner);
    return true;
  }

  // Both of the above. `read` copies the answer and what was asked for, only when they are written.
  template <typename Read>
  void OnProperty(v8::Isolate* isolate, uint64_t id, c1::ApiCalls::Api& api, std::string_view owner, std::string_view name, Read read, v8::Local<v8::String> owner_in_v8 = {}) {
    const uint32_t realm = RealmHere(isolate);
    calls_.CountIn(realm, id, api);
    CountsChanged();
    const bool whole = Whole(realm), close = LooksAt(isolate, id, api, whole);
    if (!close && !c1::ApiCalls::Write(api.calls)) return;
    Plain answer;
    std::vector<Plain> arguments ALLOW_DISCOURAGED_TYPE("one or two, and holds nothing of Blink's");
    read(answer, arguments);
    c1::ApiCalls::Place* place = nullptr;
    // One line often goes through many names, and gives them many values.
    uint64_t what = answer.Hash();
    for (const Plain& argument : arguments) what = c1::ApiCalls::Mix(what, argument.Hash());
    if (!Due(isolate, api, id, realm, close, true, what, place)) return;
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = Stack(isolate, realm, frames);
    if (!depth) {  // The browser asked, such as the developer tools, not a script.
      c1::ApiCalls::Uncount(api, place);
      return;
    }
    answer.Fit(api, whole);
    auto r = writer_.Begin(Kind::kApiCall, realm, Now());
    r.Latin1(Id::kApi, owner_in_v8.IsEmpty() ? std::string(owner) : Latin1(isolate, owner_in_v8)).Latin1(Id::kName, name).U64(Id::kFlags, api.level == c1::Level::kBusy ? 3 : 1).U64(Id::kTotal, api.calls);
    PutCount(r, place);
    if (const C1Place* here = answers_.current()) r.U64(Id::kCall, here->call);
    PutCause(r, causes_.Now());
    r.Stack(std::span(frames).first(depth));
    answer.Put(r, Id::kValue);
    for (Plain& argument : arguments) {
      argument.Fit(api, whole);
      argument.Put(r, Id::kArgument);
    }
    Finish(r, api, place);
  }

  // What V8 itself told the page, recorded like an API call.
  void OnBuiltin(const v8::c1::BuiltinRead& read) {
    v8::Isolate* isolate = read.isolate;
    if (inside_ || !isolate->InContext()) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint64_t key = BuiltinKey(read.name);
    c1::ApiCalls::Api* api = calls_.Find(key);
    if (!api) api = calls_.Add(key, c1::Level::kWatched);
    const uint32_t realm = RealmHere(isolate);
    calls_.CountIn(realm, key, *api);
    CountsChanged();
    const bool whole = Whole(realm), close = LooksAt(isolate, key, *api, whole, read.can_look_around);
    if (!close && !c1::ApiCalls::Write(api->calls)) return;
    v8::HandleScope scope(isolate);
    Plain result = read.value.IsEmpty() ? Plain{"", read.number} : Plain::Read(isolate, read.value, true);
    c1::ApiCalls::Place* place = nullptr;
    if (!Due(isolate, *api, key, realm, close, read.can_look_around, result.Hash(), place)) return;
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = read.can_look_around ? Stack(isolate, realm, frames) : 0;
    if (read.can_look_around && !depth) {  // The browser asked, not a script.
      c1::ApiCalls::Uncount(*api, place);
      return;
    }
    const auto [owner, name] = PageName(read.name);
    result.Fit(*api, whole);
    auto r = writer_.Begin(Kind::kApiCall, realm, Now());
    r.Latin1(Id::kApi, owner).Latin1(Id::kName, name).U64(Id::kTotal, api->calls);
    PutCount(r, place);
    if (const C1Place* here = answers_.current()) r.U64(Id::kCall, here->call);
    PutCause(r, causes_.Now());
    r.Stack(std::span(frames).first(depth));
    result.Put(r, Id::kValue);
    Finish(r, *api, place);
  }

  // Calls between JavaScript and WASM. Says whether to tell the end of this call too.
  bool OnWasmCall(const v8::c1::WasmCall& call) {
    if (call.phase != v8::c1::WasmCall::kBegin) { EndWasmCall(call); return false; }
    v8::Isolate* isolate = call.isolate;
    if (inside_ || !isolate->InContext()) return false;
    base::AutoReset<bool> guard(&inside_, true);
    v8::HandleScope scope(isolate);
    c1::WasmCalls::Function* function = wasm_.Count(static_cast<uint32_t>(call.script), call.function, call.into, [&](auto& f) {
      f.realm = Realm(CurrentExecutionContext(isolate));
      f.module = WasmModule(call);
      const v8::c1::WasmNames names = v8::c1::NamesOf(call);
      f.from = c1::WasmCalls::Short(names.module);
      f.name = c1::WasmCalls::Short(names.name);
    }, v8::c1::WasmCallsLeft);
    if (!function) return false;
    CountsChanged();
    const bool whole = Whole(function->realm), wanted = function->Wanted() || whole;
    if (whole) C1WaitForRoom(writer_);
    else wasm_.LetPass(*function, [&](uintptr_t counter) { return v8::c1::IsWasmCounterOf(counter, call); },
                  [&] { return v8::c1::NewWasmCounter(call); }, v8::c1::LetWasmCallsPass);
    if (!wanted) return false;

    // A call that suspends WASM and never comes back stays here.
    if (wasm_open_.size() >= kMostOpen) wasm_open_.erase(wasm_open_.begin(), wasm_open_.begin() + kMostOpen / 2);
    WasmOpen& open = wasm_open_.emplace_back(WasmOpen{.frame = call.frame, .function = function, .close = function->Close(), .whole = whole, .cause = causes_.Now()});
    open.realm = Realm(CurrentExecutionContext(isolate));
    open.depth = Stack(isolate, open.realm, open.frames);
    open.arguments = AddWasmValues(call, open);
    open.memory_at = c1::WasmCalls::FindMemory(std::span<const v8::c1::WasmValue>(open.values), [&](uint32_t address, uint32_t length) {
      std::array<uint8_t, 256> bytes;
      const size_t n = v8::c1::CopyWasmMemory(call, address, length, bytes);
      open.memory.append_range(std::span(bytes).first(n));
      return n > 0;
    });
    return true;
  }

  // Before the next call, which may be one that has no place of its own.
  void ForgetCall() {
    if (!inside_) answers_.Forget();
  }
  bool MayStop() const { return stepping_ || C1Stops::Get().any(); }
  // Stops here when somebody asked for that. Never called while V8 cannot be looked at.
  void MaybeStop(v8::Isolate* isolate, std::string_view owner, std::string_view name) {
    if (inside_ || stopped_ || !isolate->InContext()) return;
    v8::HandleScope scope(isolate);
    ExecutionContext* context = CurrentExecutionContext(isolate);
    const C1Place* here = answers_.current();
    // Asked in any case, because rules count.
    if (!context || (!C1Stops::Get().Wants(isolate, context, owner, name, here) && !(stepping_ && here))) return;
    const uint64_t number = ++stops_;
    {
      base::AutoReset<bool> guard(&inside_, true);
      const uint32_t realm = Realm(context);
      std::array<c1::StackFrame, 32> frames;
      const size_t depth = Stack(isolate, realm, frames);
      if (!depth) return;
      const std::string locals = C1Stops::Locals(isolate);
      auto r = writer_.Begin(Kind::kPause, realm, Now());
      r.U64(Id::kType, 1).U64(Id::kTask, number).Latin1(Id::kApi, owner).Latin1(Id::kName, name);
      if (here) r.U64(Id::kOffset, here->call);
      if (here && here->tape) r.U64(Id::kCount, here->tape);
      if (const C1Place* before = answers_.before()) r.Latin1(Id::kReason, before->Json());
      PutCause(r, causes_.Now());
      r.Stack(std::span(frames).first(depth)).Bytes(Id::kLocals, base::as_byte_span(locals)).Commit();
    }
    base::AutoReset<bool> once(&stopped_, true);
    order_.StandStill(true);
    stepping_ = C1Stops::Get().Wait(context, blink::BindRepeating(&Stream::OnLook, blink::Unretained(this), blink::Unretained(isolate)));
    order_.StandStill(false);
    writer_.Begin(Kind::kPause, 0, Now()).U64(Id::kType, 2).U64(Id::kTask, number).Commit();
  }

  void OnLook(v8::Isolate* isolate, const C1Stops::Asked& asked) {
    base::AutoReset<bool> guard(&inside_, true);
    const std::string found = C1Look(isolate, asked.frame, asked.name, asked.path);
    writer_.Begin(Kind::kLooked, 0, Now()).U64(Id::kTask, asked.id).Bytes(Id::kValue, base::as_byte_span(found)).Commit();
  }

  std::optional<c1::RecordedSocket> TakeSocket(ExecutionContext* context, const String& url) {
    if (!context) return std::nullopt;
    const uint32_t realm = Realm(context);
    const auto [found, is_new] = sockets_.try_emplace(realm);
    Sockets& sockets = found->second;
    if (is_new) sockets.table = Ring::Get().TakeSockets(context->Url().GetString(), !IsMainThread(), PathOf(context));
    if (is_new && sockets.table && !sockets.tape.Load(base::span(*sockets.table))) {
      writer_.Begin(Kind::kDivergence, realm, Now()).Latin1(Id::kReason, "a table of WebSockets is damaged").Commit();
    }
    return sockets.tape.Take(url.Utf8());
  }

  void OnRequest(ExecutionContext* context, const String& id, const String& url) {
    if (inside_ || !context) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context);
    const std::optional<C1StyleAuthor> style = C1WhoStyled(Behalf());
    const bool is_style = style && style->sure != C1StyleAuthor::Sure::kNoStyle;
    std::array<c1::StackFrame, 32> frames;
    // Empty when the HTML or the browser asked for it. When a style asks, the code that runs now only measured something.
    const size_t depth = is_style ? 0 : Stack(context->GetIsolate(), realm, frames);
    auto r = writer_.Begin(Kind::kRequestStart, realm, Now());
    const C1Asker* asker = is_style ? &style->asker : depth ? nullptr : Behalf();
    r.Latin1(Id::kName, id.Latin1()).Latin1(Id::kUrl, url.Utf8()).Stack(asker ? std::span<const c1::StackFrame>(asker->callers) : std::span(frames).first(depth));
    if (style) r.U64(Id::kFlags, static_cast<uint64_t>(style->sure));
    if (is_style) r.U64(Id::kCount, style->lines);
    PutCause(r, asker ? asker->cause : causes_.Now());
    r.Commit();
    // Until it ends. An address in the text of the page has no answer that arrives.
    constexpr size_t kMostRequests = 5000, kLongestAddress = 500;
    if (url.starts_with("data:")) return;
    if (open_requests_.size() >= kMostRequests) open_requests_.clear();  // Most of those never say that they ended.
    std::string address = WithoutNonce(url.Latin1());
    address.resize(std::min(address.size(), kLongestAddress));
    open_requests_.insert_or_assign(id.Latin1(), std::move(address));
  }

  // Something that does not go through BeginRun(), but has its place among the turns.
  // `is_ticked`: the recorded order knows of it already, or never does.
  void AddMoment(c1::CauseType type, uint32_t realm, std::string_view name, bool is_ticked = false, uint64_t because = 0) {
    const uint64_t cause = Cause(type, realm, name, {}, because);
    if (C1Replaying() && !is_ticked) order_.Began(TextOf(cause));
    if (turns_.Add(cause, Now())) WriteTurns();
    else WriteTurnsLater();
    if (C1Replaying()) order_.Ended();
  }
  // Inside of a script it is a request that the script waits for, and no turn.
  bool IsMoment(ExecutionContext* context) const { return context && !inside_ && !running_; }
  void OnRequestEnd(ExecutionContext* context, const String& id) {
    auto it = open_requests_.find(id.Latin1());
    if (it == open_requests_.end()) return;
    const std::string address = std::move(it->second);
    open_requests_.erase(it);
    if (!IsMoment(context)) return;
    base::AutoReset<bool> guard(&inside_, true);
    AddMoment(c1::CauseType::kNetwork, Realm(context), address);
  }
  bool AnswerMustWait(ExecutionContext* context, const String& id, base::OnceClosure again) {
    auto it = open_requests_.find(id.Latin1());
    if (it == open_requests_.end() || !IsMoment(context)) return false;
    return order_.AnswerMustWait(context, base::StrCat({"network ", it->second, PlaceOf(Realm(context))}), std::move(again));
  }
  void OnParserStopped(ExecutionContext* context, uint64_t read) {
    if (!IsMoment(context)) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context);
    const std::optional<uint64_t> recorded = C1Replaying() ? order_.ParserStopped(PlaceOf(realm), read) : read;
    if (recorded) AddMoment(c1::CauseType::kParser, realm, "stops " + base::NumberToString(*recorded), C1Replaying() && order_.FollowsParser());
  }
  void OnParserGoesOn(ExecutionContext* context) {
    if (!IsMoment(context)) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context);
    if (!C1Replaying() || !order_.ParserIsFree(PlaceOf(realm))) AddMoment(c1::CauseType::kParser, realm, "goes on");
  }
  bool ParserMustWait(ExecutionContext* context) {
    if (!IsMoment(context)) return false;
    const std::string where = PlaceOf(Realm(context));
    return !order_.ParserIsFree(where) && order_.MustWait(context, "parser goes on" + where, 0);
  }
  std::optional<bool> ParserStops(ExecutionContext* context, uint64_t read) {
    if (!IsMoment(context)) return std::nullopt;
    Prepare(context);
    return order_.ParserStops(PlaceOf(Realm(context)), read);
  }
  bool EventMustWait(ExecutionContext* context, std::string_view type) {
    return IsMoment(context) && order_.MustWait(context, base::StrCat({"event ", type, PlaceOf(Realm(context))}), 0);
  }

  void OnPeerData(ExecutionContext* context, uint64_t channel, C1PeerData type, bool sent, const String& label, base::span<const uint8_t> bytes) {
    // A page can send whole files this way. The size is always recorded, the content up to here.
    constexpr size_t kLongest = 64 * 1024;
    if (inside_ || !context) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context);
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = Stack(context->GetIsolate(), realm, frames);
    auto r = writer_.Begin(Kind::kPeerData, realm, Now());
    r.U64(Id::kChannel, channel).U64(Id::kType, static_cast<uint64_t>(type)).U64(Id::kFlags, sent).U64(Id::kTotal, bytes.size());
    PutText(r, Id::kName, label);
    PutCause(r, causes_.Now());
    r.Stack(std::span(frames).first(depth)).Bytes(Id::kValue, bytes.first(std::min(kLongest, bytes.size()))).Commit();
  }

  void OnNavigation(ExecutionContext* context, const String& frame, const String& url) {
    if (inside_ || !context) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context);
    std::array<c1::StackFrame, 32> frames;
    std::span<const c1::StackFrame> callers = std::span(frames).first(Stack(context->GetIsolate(), realm, frames));
    uint64_t cause = causes_.Now();
    if (callers.empty() && Behalf()) { callers = Behalf()->callers; cause = Behalf()->cause; }
    if (callers.empty()) return;
    auto r = writer_.Begin(Kind::kRequestStart, realm, Now());
    r.Latin1(Id::kUrl, url.Utf8());
    if (!frame.empty()) r.Latin1(Id::kFrame, frame.Latin1());
    PutCause(r, cause);
    r.Stack(callers).Commit();
  }

  void Introduce(ExecutionContext* context, uint32_t script, const String& url) {
    if (inside_ || compiled_.contains(static_cast<int>(script)) || !scripts_.insert(script).second) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context);
    auto r = writer_.Begin(Kind::kScriptSeen, realm, Now());
    r.U64(Id::kScript, script).U64(Id::kType, 0);
    PutText(r, Id::kUrl, url);
    r.Commit();
    KnowAddress(script, url.Latin1());
  }

  uint32_t Keep(C1Asker asker) {
    if (asker.callers.empty()) return 0;
    if (++kept_count_ == 0) ++kept_count_;
    kept_[kept_count_ % kKept] = {kept_count_, std::move(asker)};
    return kept_count_;
  }
  const C1Asker* Kept(uint32_t number) const {
    const auto& [found, asker] = kept_[number % kKept];
    return number && found == number ? &asker : nullptr;
  }

  C1Asker Callers(ExecutionContext* context) {
    C1Asker out;
    if (inside_ || !context) return out;
    base::AutoReset<bool> guard(&inside_, true);
    std::array<c1::StackFrame, 32> frames;
    out.callers.append_range(std::span(frames).first(Stack(context->GetIsolate(), Realm(context), frames)));
    out.cause = causes_.Now();
    return out;
  }

  // Every message is recorded, with its contents.
  void OnMessage(ExecutionContext* context, const char* api, uint64_t number, const v8::Local<v8::Value>* message) {
    if (inside_ || !context) return;
    base::AutoReset<bool> guard(&inside_, true);
    v8::Isolate* isolate = context->GetIsolate();
    v8::HandleScope scope(isolate);
    const uint32_t realm = Realm(context);
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = message ? Stack(isolate, realm, frames) : 0;
    auto r = writer_.Begin(message ? Kind::kMessageSend : Kind::kMessageReceive, realm, Now());
    // 53 bits, which is what a JavaScript number can hold.
    r.Latin1(Id::kApi, api).U64(Id::kEdge, number & ((uint64_t{1} << 53) - 1)).Stack(std::span(frames).first(depth));
    if (message) PutCause(r, causes_.Now());
    if (message && sent_from_.size() < kMostPorts) sent_from_[number] = PlaceInCode(isolate);
    if (message && !message->IsEmpty()) Plain::Read(isolate, *message, true).Put(r, Id::kValue);
    r.Commit();
  }
  void BeginDelivery(ExecutionContext* context, const char* api, uint64_t number, std::string_view sender) {
    const auto sent = sent_from_.extract(number);
    delivered_by_.push_back(base::StrCat({api, sender.empty() ? "" : " ", sender, sent ? sent.mapped() : std::string()}));
    causes_.Begin(context ? Cause(c1::CauseType::kMessage, Realm(context), api, {}, 0, number & ((uint64_t{1} << 53) - 1), 0, sender) : 0);
  }

  void EndDelivery() {
    causes_.End();
    if (!delivered_by_.empty()) delivered_by_.pop_back();
  }

  // Looks at the promises whose answers are awaited. Runs between tasks, after the page's own code; the page's promise is not touched.
  void OnTasksDone(v8::Isolate* isolate) {
    causes_.AnswersDone();
    if (inside_) return;
    base::AutoReset<bool> guard(&inside_, true);
    answers_.Flush();
    for (auto it = waiting_.begin(); it != waiting_.end();) {
      v8::HandleScope scope(isolate);
      auto promise = it->promise.Get(isolate);
      if (promise->State() == v8::Promise::kPending) { ++it; continue; }
      v8::Local<v8::Context> context;
      if (promise->GetCreationContext(isolate).ToLocal(&context)) {
        v8::Context::Scope in(context);
        ExecutionContext* page = ToExecutionContext(context);
        if (const Blob* blob = it->kept && page ? V8Blob::ToWrappable(isolate, promise->Result()) : nullptr) {
          MakeGarbageCollected<C1BlobRead>(page, blob, it->question, it->realm);
        } else {
          Plain answer = Plain::Read(isolate, promise->Result(), true);
          answer.Fit(*it->api, it->whole || Whole(it->realm));
          WriteAnswer(it->realm, it->question, promise->State() == v8::Promise::kFulfilled, answer);
        }
      }
      it->promise.Reset();
      it = waiting_.erase(it);
    }
  }

  // In pieces of what a record holds, all with the number of the call.
  void OnBodyGiven(C1BodyRead& read, base::span<const uint8_t> bytes, bool more, std::optional<uint64_t> whole) {
    const size_t room = C1BodyRead::kMost - read.kept;
    const bool cut = bytes.size() > room || whole.value_or(0) > C1BodyRead::kMost;
    bytes = bytes.first(std::min(bytes.size(), room));
    more = more && !cut;
    // text() after `body` empties it without a word of it going through the stream.
    if (bytes.empty() && !cut && !more && !read.kept && !whole) { read.question = 0; return; }
    do {
      const auto part = bytes.first(std::min(bytes.size(), Plain::kMaxBytes));
      bytes = bytes.subspan(part.size());
      read.kept += part.size();
      const bool last = bytes.empty() && !more;
      Plain answer{read.kind, std::vector<uint8_t>(part.begin(), part.end())};
      if (last && cut) answer.kind += whole ? ", first part of " + base::NumberToString(*whole) + " bytes" : ", the rest is left out";
      C1WaitForRoom(writer_);
      WriteAnswer(read.realm, read.question, true, answer, !last);
      if (last) read.question = 0;
    } while (!bytes.empty());
  }

 private:
  static constexpr size_t kMostOpen = 1000, kMostWasmValues = 16;
  // A call that has begun. What it was given is copied now, because the call can change it and no stack can be had after a throw.
  struct WasmOpen {
    uintptr_t frame;
    raw_ptr<c1::WasmCalls::Function> function;
    bool close, whole;
    uint64_t cause;
    uint32_t realm = 0;
    size_t depth = 0, arguments = 0, memory_at = SIZE_MAX;
    bool cut = false;  // It has more values than are kept.
    std::array<c1::StackFrame, 32> frames = {};
    // The arguments, then the results.
    std::vector<v8::c1::WasmValue> values ALLOW_DISCOURAGED_TYPE("short, and handed on as a std::span") = {};
    std::vector<uint8_t> memory ALLOW_DISCOURAGED_TYPE("short, and handed on as a std::span") = {};
  };
  static size_t AddWasmValues(const v8::c1::WasmCall& call, WasmOpen& open) {
    std::array<v8::c1::WasmValue, kMostWasmValues> values;
    const size_t whole = v8::c1::WasmValues(call, values), n = std::min(whole, values.size());
    open.values.append_range(std::span(values).first(n));
    open.cut |= n < whole;
    return n;
  }
  // The same bytes have the same number on every page and every visit.
  uint32_t WasmModule(const v8::c1::WasmCall& call) {
    auto [it, added] = wasm_modules_.try_emplace(call.script, 0);
    if (added) it->second = base::PersistentHash(v8::c1::WasmBytes(call));
    return it->second;
  }
  void EndWasmCall(const v8::c1::WasmCall& call) {
    auto it = std::ranges::find(wasm_open_.rbegin(), wasm_open_.rend(), call.frame, &WasmOpen::frame);
    if (it == wasm_open_.rend()) return;
    WasmOpen open = std::move(*it);
    wasm_open_.erase(std::next(it).base());
    const bool threw = call.phase == v8::c1::WasmCall::kThrew;
    if (!threw) AddWasmValues(call, open);

    c1::WasmCalls::Function& function = *open.function;
    uint64_t count = 0;
    if (open.close) {
      const c1::StackFrame top = open.depth ? open.frames[0] : c1::StackFrame{};
      uint64_t values = threw;
      for (const auto& v : open.values) values = c1::ApiCalls::Mix(c1::ApiCalls::Mix(values, v.type), v.is_null ? 1 : v.bits);
      const auto [same, due] = wasm_.Same(function, c1::ApiCalls::Mix(static_cast<uint64_t>(top.script) << 32 | top.line, top.column), values);
      if (!due && !open.whole) return;
      count = same;
    }
    const uint64_t now = Now();
    if (!open.whole && !wasm_.Afford(200 + open.depth * sizeof(c1::StackFrame) + open.values.size() * 20 + open.memory.size(), now)) return;
    auto r = BeginWasmRecord(function, open.realm, now);
    if (count) r.U64(Id::kCount, count);
    if (threw) r.U64(Id::kResult, 0);
    if (open.cut) r.U64(Id::kFlags, 1);
    PutCause(r, open.cause);
    r.Stack(std::span(open.frames).first(open.depth)).U64(Id::kEnd, open.arguments);
    for (const auto& v : open.values) PutWasmValue(r, v);
    if (!open.memory.empty()) r.U64(Id::kOffset, open.memory_at).Bytes(Id::kMemory, open.memory);
    r.Commit();
  }
  static void PutWasmValue(c1::StreamWriter::Record& r, const v8::c1::WasmValue& v) {
    using Value = v8::c1::WasmValue;
    static constexpr auto kNames = std::to_array<std::string_view>({"i32", "i64", "f32", "f64", "reference", "other"});
    if (v.type == Value::kI32) r.F64(Id::kArgument, static_cast<int32_t>(v.bits));
    else if (v.type == Value::kI64) r.U64(Id::kArgument, v.bits);
    else if (v.type == Value::kF32 || v.type == Value::kF64) r.F64(Id::kArgument, std::bit_cast<double>(v.bits));
    else r.Bytes(Id::kArgument, {});
    r.Latin1(Id::kValueKind, v.is_null ? "null" : kNames[v.type]);
  }
  // Every record of a function says how often it was called so far.
  c1::StreamWriter::Record BeginWasmRecord(c1::WasmCalls::Function& f, uint32_t realm, uint64_t now) {
    auto r = writer_.Begin(Kind::kWasmCall, realm, now);
    r.U64(Id::kType, f.into ? 1 : 2).U64(Id::kModule, f.module).U64(Id::kScript, f.script).U64(Id::kFunction, f.number).U64(Id::kTotal, f.calls);
    if (!f.into) r.Bytes(Id::kApi, base::as_byte_span(f.from));
    if (!f.name.empty()) r.Bytes(Id::kName, base::as_byte_span(f.name));
    f.written = f.calls;
    return r;
  }
  // Counts change with nearly every call, so they are written together, within a second. Until then the ring says that numbers are missing,
  // which the browser process still finds there when this process was ended.
  void CountsChanged() {
    if (counting_) return;
    counting_ = true;
    counting_since_ = Now();
    ring_.Counting(true);
    WriteCountsLater();
  }
  static void WriteCountsLater() {
    if (!base::SequencedTaskRunner::HasCurrentDefault()) return;
    base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(FROM_HERE, base::BindOnce([] {
      if (Stream* stream = Existing()) stream->WriteCounts();
    }), base::Seconds(1));
  }

 public:
  // The page or worker goes, and V8 perhaps with it. Its counters cannot be asked after that.
  void WriteLastCounts() {
    if (trace_) trace_->Flush();
    wasm_.StopPassing(v8::c1::WasmCallsLeft, v8::c1::LetWasmCallsPass, v8::c1::DropWasmCounter);
    WriteCounts();
  }
  void WriteCounts() {
    if (!counting_) return;
    // A destructor comes after V8 is gone.
    const bool more = Existing() && wasm_.Look(v8::c1::WasmCallsLeft, v8::c1::LetWasmCallsPass);
    runs_.Flush([this](const RunPlace& place, uint64_t count, uint64_t ns) { WriteRun(place, count, ns); });
    wasm_.Totals([this](c1::WasmCalls::Function& f) { BeginWasmRecord(f, f.realm, Now()).Commit(); });
    WriteConsoleCounts();

    // By realm. The numbers of one API, then those of one line with one result, each after the number of a record that names it.
    std::map<uint32_t, std::pair<c1::Packer, c1::Packer>> changed;
    auto put = [](c1::Packer& out, uint64_t record, uint64_t count) {
      out.Varint(record);
      out.Varint(count);
    };
    calls_.Changed([&](uint32_t realm, uint64_t record, uint64_t count) { put(changed[realm].first, record, count); },
                   [&](uint32_t realm, uint64_t record, uint64_t count) { put(changed[realm].second, record, count); });
    const uint64_t now = Now();
    for (auto& [realm, packed] : changed) {
      auto r = writer_.Begin(Kind::kCounts, realm, now);
      r.U64(Id::kOffset, now - counting_since_);
      if (auto& calls = packed.first.out(); !calls.empty()) r.Bytes(Id::kTotal, calls);
      if (auto& places = packed.second.out(); !places.empty()) r.Bytes(Id::kCount, places);
      r.Commit();
    }
    // Calls of WASM can pass without a word, so while there are some the numbers stay unfinished.
    if (more) {
      counting_since_ = now;
      WriteCountsLater();
      return;
    }
    counting_ = false;
    ring_.Counting(false);
  }

 private:
  static void PutCount(c1::StreamWriter::Record& r, const c1::ApiCalls::Place* place) {
    if (!place) return;
    r.U64(Id::kCount, place->count);
    if (place->told) r.U64(Id::kBefore, place->told);
  }
  // A record that got lost has told nothing.
  void Finish(c1::StreamWriter::Record& r, c1::ApiCalls::Api& api, c1::ApiCalls::Place* place) {
    if (r.Commit()) {
      api.record = writer_.last();
      if (place) c1::ApiCalls::Told(*place, api.record);
    } else if (place) {
      calls_.TellLater(*place);
    }
  }
  bool counting_ = false;
  uint64_t counting_since_ = 0;

  c1::WasmCalls wasm_;
  std::vector<WasmOpen> wasm_open_ ALLOW_DISCOURAGED_TYPE("innermost last; used while V8 must not collect garbage");
  std::map<int, uint32_t> wasm_modules_ ALLOW_DISCOURAGED_TYPE("few, and 0 is a valid key");

  static constexpr uint32_t kKept = 2048;
  std::vector<std::pair<uint32_t, C1Asker>> kept_ ALLOW_DISCOURAGED_TYPE("fixed size") = std::vector<std::pair<uint32_t, C1Asker>>(kKept);
  uint32_t kept_count_ = 0;
  struct Waiting {
    // Not reset by its destructor: a worker's engine is gone before this is.
    v8::Persistent<v8::Promise> promise;
    uint64_t question;
    uint32_t realm;
    raw_ptr<c1::ApiCalls::Api> api;  // Stays where it is as long as `calls_`
    bool whole = false;
    bool kept = false;  // See IsKeptValue().
  };
  uint64_t Await(v8::Isolate* isolate, v8::Local<v8::Promise> promise, uint32_t realm, c1::ApiCalls::Api& api, bool whole = false, bool kept = false) {
    // Some promises never end; they must not pile up. All are looked at after each task, and those of any API must leave room for the others.
    if (waiting_.size() >= (api.level == c1::Level::kWatched || whole ? 1000u : 100u)) return 0;
    auto& w = waiting_.emplace_back();
    w.promise.Reset(isolate, promise);
    w.question = ++questions_;
    w.realm = realm;
    w.api = &api;
    w.whole = whole;
    w.kept = kept;
    WatchTasks(isolate, isolate->GetCurrentContext());
    return w.question;
  }
  // A page often asks for `body` twice: whether there is one, and then for it. The first call gets all that is read.
  uint64_t AwaitBody(v8::Isolate* isolate, v8::Local<v8::Value> response, uint32_t realm) {
    BodyStreamBuffer* body = V8Response::ToWrappable(isolate, response)->BodyBuffer();
    if (!body || body->c1_read().question) return 0;
    body->c1_read() = {.question = ++questions_, .realm = realm};
    return questions_;
  }
  // Adding it again does nothing.
  static void WatchTasks(v8::Isolate* isolate, v8::Local<v8::Context> context) {
    WatchTasks(context->GetMicrotaskQueue());
  }
  static void WatchTasks(v8::MicrotaskQueue* queue) {
    queue->AddMicrotasksCompletedCallback([](v8::Isolate* i, void*) { Current().OnTasksDone(i); }, nullptr);
  }

  // What the page wrote to the console. See engine/console_calls.h for what is written down and what is only counted.
 public:
  void OnConsole(const v8::c1::ConsoleCall& call) {
    if (inside_) return;
    base::AutoReset<bool> guard(&inside_, true);
    v8::Isolate* isolate = call.isolate;
    const uint64_t now = Now(), cause = causes_.Now();
    const uint32_t realm = RealmHere(isolate);
    if (console_.CanRepeat(realm, call.method, cause) && IsLoggedAgain(call) && console_.Repeats(v8::c1::CallerNow(isolate), now)) {
      CountsChanged();
      return;
    }
    console_.Again([&](auto... again) { WriteAgain(now, again...); });
    const bool whole = Whole(realm);
    if (whole) C1WaitForRoom(writer_);
    if (!whole && !console_.Affords(now)) {
      console_.LeaveOut(realm, call.method);
      CountsChanged();
      return;
    }
    console_.Forget();
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = Stack(isolate, realm, frames);
    const auto values = Logged(isolate, call.values);
    auto r = BeginLine(realm, now, call.method, cause, std::span(frames).first(depth));
    r.U64(Id::kTotal, static_cast<uint64_t>(call.count));
    for (const Plain& value : values) value.Put(r, Id::kArgument);
    if (!r.Commit()) console_.LeaveOut(realm, call.method);
    else if (KeepLogged(call)) console_.Wrote({realm, call.method, v8::c1::CallerNow(isolate), cause}, writer_.last(), now);
    console_.Paid(Now() - now, Size(values, depth));
  }

  // `prevented`: a listener of the page took care of it, so that the browser says nothing.
  void OnError(ExecutionContext* context, const ErrorEvent& event, bool prevented) {
    // The page that made a worker is told of its errors too. The worker itself has written them down.
    if (inside_ || !event.World()) return;
    ScriptState* state = ToScriptState(context, *event.World());
    if (!state || !state->ContextIsValid()) return;
    ScriptState::Scope scope(state);
    WriteError(state, c1::kUncaught, event.MessageForConsole(), event.error(state).V8Value(), event.Location(), causes_.Now(), prevented);
  }
  // Gives back the number of the record and one, or 0.
  uint64_t OnRejected(ScriptState* state, const String& message, v8::Local<v8::Value> reason, const SourceLocation* location, uint64_t cause, bool prevented) {
    return inside_ ? 0 : WriteError(state, c1::kRejected, message, reason, location, cause, prevented);
  }
  void OnHandled(ScriptState* state, uint64_t rejected) {
    if (inside_) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(ExecutionContext::From(state));
    writer_.Begin(Kind::kConsole, realm, Now()).U64(Id::kType, static_cast<uint64_t>(c1::ConsoleType::kHandled)).U64(Id::kEdge, rejected - 1).Commit();
  }

 private:
  // Nothing that is called while this exists can run script: V8 would throw, and the error ends here.
  class NoScript {
    STACK_ALLOCATED();

   public:
    explicit NoScript(v8::Isolate* isolate)
        : caught_(isolate), leave_(isolate->GetCurrentContext(), v8::MicrotasksScope::kDoNotRunMicrotasks), no_script_(isolate, v8::Isolate::DisallowJavascriptExecutionScope::THROW_ON_FAILURE) {}

   private:
    v8::TryCatch caught_;
    v8::MicrotasksScope leave_;
    v8::Isolate::DisallowJavascriptExecutionScope no_script_;
  };
  std::vector<Plain> Logged(v8::Isolate* isolate, std::span<v8::Local<v8::Value>> logged) {
    const NoScript no_script(isolate);
    C1PreviewRoom room;
    std::vector<Plain> values;
    for (v8::Local<v8::Value> v : logged) values.push_back(Plain::Logged(isolate, v, room));
    return values;
  }
  static size_t Size(const std::vector<Plain>& values, size_t depth) {
    size_t bytes = 100 + depth * sizeof(c1::StackFrame);
    for (const Plain& value : values) bytes += 20 + value.Bytes();
    return bytes;
  }
  c1::StreamWriter::Record BeginLine(uint32_t realm, uint64_t now, std::string_view method, uint64_t cause, std::span<const c1::StackFrame> frames) {
    auto r = writer_.Begin(Kind::kConsole, realm, now);
    r.U64(Id::kType, static_cast<uint64_t>(c1::ConsoleType::kLine)).Latin1(Id::kName, method);
    PutCause(r, cause);
    r.Stack(frames);
    return r;
  }

  // Values that stay the same while nobody looks. An object can change between two calls.
  static constexpr size_t kMostAgain = 8;
  static constexpr int kLongestAgain = 1000;
  bool KeepLogged(const v8::c1::ConsoleCall& call) {
    // The others change something: a counter, a timer or the depth of a group. A reader has to see each of them.
    static constexpr auto kOnlyWrite = std::to_array<std::string_view>({"log", "debug", "info", "warn", "error", "trace", "assert", "dir", "dirxml", "table"});
    if (!std::ranges::contains(kOnlyWrite, std::string_view(call.method)) || call.values.size() > kMostAgain || call.values.size() != static_cast<size_t>(call.count)) return false;
    for (v8::Local<v8::Value> v : call.values) {
      const bool is_plain = v->IsNullOrUndefined() || v->IsBoolean() || v->IsNumber() || (v->IsString() && v.As<v8::String>()->Length() <= kLongestAgain);
      if (!is_plain) return false;
    }
    logged_count_ = call.values.size();
    for (size_t i = 0; i < logged_count_; i++) logged_[i].Reset(call.isolate, call.values[i]);
    return true;
  }
  bool IsLoggedAgain(const v8::c1::ConsoleCall& call) const {
    if (call.values.size() != logged_count_ || call.values.size() != static_cast<size_t>(call.count)) return false;
    for (size_t i = 0; i < logged_count_; i++) {
      const v8::Local<v8::Value> before = logged_[i].Get(call.isolate), now = call.values[i];
      if (now->IsObject()) return false;
      if (before->IsNumber() && now->IsNumber()) {
        // For === there is no difference between 0 and -0, and NaN is never the same.
        if (std::bit_cast<uint64_t>(before.As<v8::Number>()->Value()) != std::bit_cast<uint64_t>(now.As<v8::Number>()->Value())) return false;
      } else if (!before->StrictEquals(now)) {
        return false;
      }
    }
    return true;
  }

  uint64_t WriteError(ScriptState* state, std::string_view name, const String& message, v8::Local<v8::Value> value, const SourceLocation* location, uint64_t cause, bool prevented) {
    v8::Isolate* isolate = state->GetIsolate();
    ExecutionContext* context = ExecutionContext::From(state);
    if (location && location->ScriptId()) Introduce(context, static_cast<uint32_t>(location->ScriptId()), location->Url());
    base::AutoReset<bool> guard(&inside_, true);
    const uint64_t now = Now();
    const uint32_t realm = Realm(context);
    if (!errors_.Affords(now)) {
      errors_.LeaveOut(realm, name);
      CountsChanged();
      return 0;
    }
    std::array<c1::StackFrame, 32> frames;
    size_t depth = 0;
    if (!value.IsEmpty() && value->IsObject() && !value->IsProxy()) {
      if (auto trace = v8::Exception::GetStackTrace(value); !trace.IsEmpty()) depth = Stack(isolate, realm, trace, frames);
    }
    // Where it was thrown, for a value that is no Error and for a script that could not be read.
    if (!depth && location && location->ScriptId()) {
      frames[0] = {static_cast<uint32_t>(location->ScriptId()), location->LineNumber(), location->ColumnNumber()};
      depth = 1;
    }
    std::array<v8::Local<v8::Value>, 1> thrown = {value.IsEmpty() ? v8::Undefined(isolate).As<v8::Value>() : value};
    const auto values = Logged(isolate, thrown);
    const String text = message.substr(0, 8192);
    auto r = BeginLine(realm, now, name, cause, std::span(frames).first(depth));
    r.U64(Id::kTotal, 1).U64(Id::kFlags, prevented);
    PutText(r, Id::kReason, text);
    values[0].Put(r, Id::kArgument);
    const bool is_written = r.Commit();
    if (!is_written) errors_.LeaveOut(realm, name);
    errors_.Paid(Now() - now, Size(values, depth) + text.length() * 2);
    return is_written ? writer_.last() + 1 : 0;
  }

  void WriteAgain(uint64_t now, uint32_t realm, uint64_t record, uint64_t count, uint64_t ns) {
    writer_.Begin(Kind::kConsole, realm, now).U64(Id::kType, static_cast<uint64_t>(c1::ConsoleType::kAgain)).U64(Id::kEdge, record).U64(Id::kCount, count).U64(Id::kOffset, ns).Commit();
  }
  void WriteConsoleCounts() {
    const uint64_t now = Now();
    console_.Again([&](auto... again) { WriteAgain(now, again...); });
    for (c1::ConsoleCalls* calls : {&console_, &errors_}) {
      calls->LeftOut([&](uint32_t realm, std::string_view method, uint64_t total) {
        writer_.Begin(Kind::kConsole, realm, now).U64(Id::kType, static_cast<uint64_t>(c1::ConsoleType::kLeftOut)).Latin1(Id::kName, method).U64(Id::kTotal, total).Commit();
      });
    }
  }

  c1::ConsoleCalls console_, errors_;  // A flood of lines leaves room for the errors.
  // Not reset by their destructor: a worker's engine is gone before this is.
  std::array<v8::Persistent<v8::Value>, kMostAgain> logged_;
  size_t logged_count_ = 0;

  // The object of Blink behind one of a script, only compared.
  static uintptr_t WrappedIn(v8::Isolate* isolate, v8::Local<v8::Value> v) {
    return v->IsObject() && v.As<v8::Object>()->IsApiWrapper() ? reinterpret_cast<uintptr_t>(ToAnyScriptWrappable(isolate, v.As<v8::Object>())) : 0;
  }
  // An address can be used again after its object is gone. So every new request first ends what was known about it.
  uint64_t AwaitDatabase(v8::Isolate* isolate, v8::Local<v8::Value> request) {
    const uintptr_t address = WrappedIn(isolate, request);
    if (!address) return 0;
    database_asked_.Put(address, ++questions_);
    return questions_;
  }
  void WriteAnswer(uint32_t realm, uint64_t question, bool good, const Plain& answer, bool more = false) {
    auto r = writer_.Begin(Kind::kApiAnswer, realm, Now());
    r.U64(Id::kEdge, question).U64(Id::kResult, good);
    if (more) r.U64(Id::kFlags, 1);
    answer.Put(r, Id::kValue);
    r.Commit();
  }

  // Counts a call and says whether its line and values are looked at. With `whole` they always are, and nothing may get lost: the page then
  // waits for the browser process where it otherwise would not.
  bool LooksAt(v8::Isolate* isolate, uint64_t key, c1::ApiCalls::Api& api, bool whole, bool can_look_around = true) {
    const bool close = c1::ApiCalls::LookClosely(api);
    if (whole) C1WaitForRoom(writer_);
    return whole || close || (can_look_around && calls_.LookAtLine(key, api, [&] { return v8::c1::CallerNow(isolate); }));
  }
  // Counts a call by its line and result, and says whether to write it down.
  bool Due(v8::Isolate* isolate, const c1::ApiCalls::Api& api, uint64_t key, uint32_t realm, bool close, bool can_look_around, uint64_t what, c1::ApiCalls::Place*& place) {
    if (close) {
      uint64_t line = 0;
      if (can_look_around) {
        auto top = v8::StackTrace::CurrentStackTrace(isolate, 1);
        if (top->GetFrameCount()) {
          auto f = top->GetFrame(isolate, 0);
          line = c1::ApiCalls::Mix(static_cast<uint64_t>(f->GetScriptId()) << 32 | static_cast<uint32_t>(f->GetLineNumber()), static_cast<uint64_t>(f->GetColumn()));
        }
      }
      place = calls_.Count(key, line, what, realm);
      if (Whole(realm)) return true;
      if (!place) return c1::ApiCalls::Write(api.calls);
      if (c1::ApiCalls::Write(place->count)) return true;
      calls_.TellLater(*place);
      return false;
    }
    return true;
  }

  c1::ApiCalls calls_;
  std::list<Waiting> waiting_ ALLOW_DISCOURAGED_TYPE("handles that must not move, and there are few");
  uint64_t questions_ = 0;
  base::LRUCache<uintptr_t, uint64_t> database_asked_ ALLOW_DISCOURAGED_TYPE("needs a limit, and its keys are never followed"){20000};
  c1::Causes causes_;
  c1::Runs<RunPlace> runs_;
  // What was asked for, by the address of the task or promise. The oldest are forgotten first; what they start then has no reason.
  base::LRUCache<const void*, uint64_t> asked_ ALLOW_DISCOURAGED_TYPE("needs a limit and is never traced"){20000};
  // Promises whose results are recorded, by address, and how many were asked for.
  uintptr_t unnamed_ = 0;  // Address of a resolver, only compared.
  std::map<const void*, std::string> promised_ ALLOW_DISCOURAGED_TYPE("addresses only, never traced");
  std::map<std::pair<uint32_t, std::string>, uint64_t> promises_asked_ ALLOW_DISCOURAGED_TYPE("few, and 0 is a valid key");
  std::map<std::pair<base::UnguessableToken, std::string>, int> port_numbers_ ALLOW_DISCOURAGED_TYPE("as workers_");
  std::vector<std::string> delivered_by_ ALLOW_DISCOURAGED_TYPE("as workers_");  // The messages that are handed over now, the innermost last
  // Number of a message of this thread -> the place in the code that sent it, until it arrives
  std::map<uint64_t, std::string> sent_from_ ALLOW_DISCOURAGED_TYPE("as texts_");
  std::map<uintptr_t, std::string> ports_ ALLOW_DISCOURAGED_TYPE("addresses that may be used again, compared and never followed");
  std::map<base::UnguessableToken, int> workers_ ALLOW_DISCOURAGED_TYPE("tokens have no blink hash traits, and there are few");
  // Only in a replay: the addresses of scripts and the texts of reasons.
  std::map<uint32_t, std::string> addresses_ ALLOW_DISCOURAGED_TYPE("0 is a valid key here: code with no script");
  std::map<uint32_t, std::string> inside_of_ ALLOW_DISCOURAGED_TYPE("as addresses_");
  std::map<uint64_t, std::string> texts_ ALLOW_DISCOURAGED_TYPE("keys use all 64 bits");
  std::map<uint64_t, c1::StackFrame> cause_places_ ALLOW_DISCOURAGED_TYPE("as texts_");
  std::set<uint32_t> tables_ ALLOW_DISCOURAGED_TYPE("as addresses_");  // Realms whose scripts were asked for
  c1::MadeScripts made_;
  struct Sockets {
    std::optional<mojo_base::BigBuffer> table;
    c1::SocketTape tape;  // Points into `table`
  };
  std::map<uint32_t, Sockets> sockets_ ALLOW_DISCOURAGED_TYPE("as addresses_, and what is in it never moves");
  C1TurnOrder order_;
  std::unordered_map<std::string, std::string> open_requests_ ALLOW_DISCOURAGED_TYPE("std::string has no blink hash traits");  // Number of a request -> its address
  std::set<uint32_t> whole_ ALLOW_DISCOURAGED_TYPE("as addresses_");  // Realms of which every call is recorded
  std::set<uint32_t> prepared_ ALLOW_DISCOURAGED_TYPE("as addresses_");
  int running_ = 0;
  std::set<uint32_t> animated_ ALLOW_DISCOURAGED_TYPE("as addresses_");  // Realms in which something moved
  bool inside_ = false;
  bool stopped_ = false;
  bool stepping_ = false;  // Stops at the next recorded call.
  uint64_t stops_ = 0;
  c1::RingWriter ring_;
  c1::StreamWriter writer_;
  C1Answers answers_{*this};
  c1::Turns turns_;
  bool turns_later_ = false;
  static constexpr size_t kMaxPlaces = 100000;
  using RealmKey = std::pair<base::UnguessableToken, int32_t>;
  RealmKey last_realm_key_;
  uint32_t last_realm_ = 0;
  std::optional<C1Trace> trace_;  // Only in a replay that somebody wants to see from inside
  std::map<RealmKey, uint32_t> realms_ ALLOW_DISCOURAGED_TYPE("tokens have no blink hash traits, and there are few");
  std::set<uint32_t> scripts_ ALLOW_DISCOURAGED_TYPE("0 is a valid key here: code with no script");
  std::set<int> compiled_ ALLOW_DISCOURAGED_TYPE("filled while V8 is compiling; must not touch the garbage collector");
  std::set<std::tuple<uint32_t, uint32_t, uint32_t>> places_ ALLOW_DISCOURAGED_TYPE("three plain numbers, used like the sets above");
};

thread_local int g_outside = 0;
constexpr int64_t kOurNumber = 0x4331;  // In the debugger's half of a stack id: this is a message number and no stack.
v8::Local<v8::Value>& Outgoing() {
  static thread_local v8::Local<v8::Value> message;
  return message;
}

}  // namespace

C1OutsideCode::C1OutsideCode() { g_outside++; }
C1OutsideCode::~C1OutsideCode() { g_outside--; }
bool C1OutsideCode::Running() { return g_outside > 0; }

void C1RecordNavigation(ExecutionContext* asker, const String& frame, const KURL& url) {
  // A blob is made by the page itself; workers often come from one.
  if (C1Recording() && (url.ProtocolIsInHttpFamily() || url.ProtocolIs("blob"))) Stream::Current().OnNavigation(asker, frame, url.GetString());
}

void C1RecordRequest(ExecutionContext* context, const String& id, const String& url) {
  if (C1Recording()) Stream::Current().OnRequest(context, id, url);
}
std::optional<c1::RecordedSocket> C1TakeSocket(ExecutionContext* context, const String& url) {
  return C1Replaying() ? Stream::Current().TakeSocket(context, url) : std::nullopt;
}
void C1RecordRequestEnd(ExecutionContext* context, const String& id) {
  if (C1Recording()) Stream::Current().OnRequestEnd(context, id);
}

void C1BodyGiven(C1BodyRead& read, base::span<const uint8_t> bytes, bool more, std::optional<uint64_t> whole) {
  if (!read.question) return;
  if (Stream* stream = Stream::Existing()) stream->OnBodyGiven(read, bytes, more, whole);
}

uint64_t C1PeerNumber() {
  static std::atomic<uint64_t> last{0};
  return ++last;
}

void C1RecordPeerData(ExecutionContext* context, uint64_t channel, C1PeerData type, bool sent, const String& label, base::span<const uint8_t> bytes) {
  if (C1Recording()) Stream::Current().OnPeerData(context, channel, type, sent, label, bytes);
}

C1Asker::C1Asker() = default;
C1Asker::C1Asker(const C1Asker&) = default;
C1Asker& C1Asker::operator=(const C1Asker&) = default;
C1Asker::~C1Asker() = default;

C1Callers::C1Callers(ExecutionContext* context) {
  if (C1Recording()) asker_ = Stream::Current().Callers(context);
}
C1Callers::~C1Callers() = default;
C1OnBehalfOf::C1OnBehalfOf(const C1Callers& callers) : before_(Behalf()) { Behalf() = &callers.asker(); }
C1OnBehalfOf::C1OnBehalfOf(uint32_t kept) : before_(Behalf()) {
  if (!kept || !C1Recording()) return;
  if (const auto* asker = Stream::Current().Kept(kept)) Behalf() = asker;
}
uint32_t C1KeepCallers() {
  if (!C1Recording()) return 0;
  // Styles are also parsed on threads that have no JavaScript.
  v8::Isolate* isolate = v8::Isolate::TryGetCurrent();
  if (!isolate || !isolate->InContext()) return 0;
  v8::HandleScope scope(isolate);
  ExecutionContext* context = ToExecutionContext(isolate->GetCurrentContext());
  return context ? Stream::Current().Keep(Stream::Current().Callers(context)) : 0;
}
uint32_t C1KeepPlace(ExecutionContext* context, int script, const KURL& url, int line, int column) {
  if (!C1Recording() || !context) return 0;
  Stream::Current().Introduce(context, static_cast<uint32_t>(script), url.GetString());
  C1Asker asker;
  asker.callers.push_back(c1::StackFrame{static_cast<uint32_t>(script), static_cast<uint32_t>(line), static_cast<uint32_t>(column)});
  return Stream::Current().Keep(std::move(asker));
}
C1OnBehalfOf::~C1OnBehalfOf() { Behalf() = before_; }

C1Sending::C1Sending(v8::Local<v8::Value> message) { Outgoing() = message; }
C1Sending::~C1Sending() { Outgoing() = {}; }
void C1Sent(ExecutionContext* sender, const char* api, uint64_t number) {
  if (C1Recording()) Stream::Current().OnMessage(sender, api, number, &Outgoing());
}
C1Received::C1Received(ExecutionContext* receiver, const char* api, uint64_t number, const std::string& sender) : began_(number && C1Recording()) {
  if (!began_) return;
  Stream::Current().OnMessage(receiver, api, number, nullptr);
  Stream::Current().BeginDelivery(receiver, api, number, sender);
}
C1Received::~C1Received() {
  if (Stream* stream = Stream::Existing(); began_ && stream) stream->EndDelivery();
}

void C1TaskScheduled(ExecutionContext* context, const StringView& name, const void* task) {
  if (C1Recording() && context) Stream::Current().OnSchedule(context, name, task);
}
C1TimerDelay::C1TimerDelay(double milliseconds) { TimerDelay() = milliseconds; }
C1TimerDelay::~C1TimerDelay() { TimerDelay().reset(); }
// Tasks also run on threads and at times where nothing is recorded, so these must not start a recording of their own.
void C1TaskBegin(const void* task) {
  if (Stream* stream = Stream::Existing()) stream->OnTaskBegin(task);
}
void C1TaskEnd() {
  if (Stream* stream = Stream::Existing()) stream->causes().End();
}
void C1TaskCanceled(const void* task) {
  if (Stream* stream = Stream::Existing()) stream->Forget(task);
}
void C1PromiseMade(ScriptState* state, const ExceptionContext& api, const void* resolver) {
  if (C1Recording()) Stream::Current().OnPromise(state, api, resolver);
}
void C1PromiseKept(ScriptState* state, const void* resolver, v8::Local<v8::Promise::Resolver> promise) {
  if (Stream* stream = Stream::Existing()) stream->OnPromiseKept(state, resolver, promise->GetPromise()->HasHandler());
}

v8::Local<v8::Value> C1PromiseResult(ScriptState* state, const void* resolver, v8::Local<v8::Value> value, bool kept) {
  Stream* stream = Stream::Existing();
  return stream ? stream->OnPromiseResult(state, resolver, value, kept) : value;
}

bool C1TimerMustWait(ExecutionContext* context, const void* task) { return Stream::Current().TimerMustWait(context, task); }
bool C1MessageMustWait(ExecutionContext* context, const char* api, const std::string& from) {
  return Stream::Current().MessageMustWait(context, api, from);
}
bool C1ScriptMustWait(ExecutionContext* context, const KURL& url, const void* script) { return Stream::Current().ScriptMustWait(context, url, script); }
bool C1AnswerMustWait(ExecutionContext* context, const String& id, base::OnceClosure again) { return Stream::Current().AnswerMustWait(context, id, std::move(again)); }
bool C1EventMustWait(EventTarget& target, const AtomicString& type) {
  // On the way down to a node, those above it hear the event too when they asked for that.
  bool is_heard = target.HasEventListeners(type);
  if (Node* node = target.ToNode(); node && !is_heard) {
    for (Node* above = node->parentNode(); above && !is_heard; above = above->parentNode()) is_heard = above->HasCapturingEventListeners(type);
    if (LocalDOMWindow* window = node->GetDocument().domWindow()) is_heard |= window->HasCapturingEventListeners(type);
  }
  return is_heard && Stream::Current().EventMustWait(target.GetExecutionContext(), type.GetString().Utf8());
}
void C1ParserStopped(ExecutionContext* context, uint64_t read) {
  if (C1Recording()) Stream::Current().OnParserStopped(context, read);
}
void C1ParserGoesOn(ExecutionContext* context) {
  if (C1Recording()) Stream::Current().OnParserGoesOn(context);
}
bool C1ParserMustWait(ExecutionContext* context) { return Stream::Current().ParserMustWait(context); }
std::optional<bool> C1ParserStops(ExecutionContext* context, uint64_t read) { return Stream::Current().ParserStops(context, read); }
bool C1FrameMustWait(const void* task) { return Stream::Current().FrameMustWait(task); }
void C1WhenItsTurn(base::OnceClosure again) { Stream::Current().order().WhenItsTurn(std::move(again)); }
void C1TimerSet(const void* task, C1Hurry hurry) { Stream::Current().SetTimer(task, std::move(hurry)); }
void C1WorkerMade(ExecutionContext* maker, const base::UnguessableToken& worker) {
  if (C1Recording() && maker) Stream::Current().AddWorker(maker, worker);
}
std::string C1FramePath(const Frame* frame) { return C1Recording() ? Stream::FramePath(frame) : std::string(); }
void C1PortMade(ExecutionContext* owner, const void* port) {
  if (C1Recording()) Stream::Current().AddPort(owner, port);
}
std::string C1PortName(const void* port) { return C1Recording() ? Stream::Current().PortName(port) : std::string(); }
std::string C1WorkerPath(const base::UnguessableToken& worker) { return C1Recording() ? WorkerPaths::Get().Of(worker) : std::string(); }

C1Because::C1Because(ExecutionContext* context, const AtomicString& event) {
  if (C1Recording()) began_ = Stream::Current().BeginCause(c1::CauseType::kEvent, context, event.GetString().Utf8());
}
C1Because::C1Because(ExecutionContext* context, const char* callback) {
  if (C1Recording()) began_ = Stream::Current().BeginCause(c1::CauseType::kCallback, context, callback);
}
C1Because::~C1Because() {
  if (Stream* stream = Stream::Existing(); began_ && stream) stream->causes().End();
}

C1Run::C1Run(ExecutionContext* context, v8::Local<v8::Function> function) : context_(context), function_(function) { Begin(); }
C1Run::C1Run(ExecutionContext* context, int script) : context_(context), script_(script) { Begin(); }
void C1Run::Begin() {
  C1StyleCallOver();
  if (C1Recording()) began_ = Stream::Current().BeginRun(context_, script_);
}
C1Run::~C1Run() {
  C1StyleCallOver();
  if (Stream* stream = Stream::Existing()) stream->EndRun(context_, function_, script_, began_);
}

void C1FrameGone() {
  if (Stream* stream = Stream::Existing()) stream->WriteLastCounts();
}
void C1DocumentOpened(LocalDOMWindow* window) {
  if (C1Recording() && window) Stream::Current().OnDocument(window);
}
uint64_t C1PutNumber(v8_inspector::V8StackTraceId& id) {
  if (!C1Recording()) return 0;
  if (id.IsInvalid()) id = v8_inspector::V8StackTraceId(static_cast<uintptr_t>(base::trace_event::GetNextGlobalTraceId()), {kOurNumber, 0});
  return c1::ApiCalls::Mix(c1::ApiCalls::Mix(id.id, id.debugger_id.first), id.debugger_id.second);
}
uint64_t C1TakeNumber(v8_inspector::V8StackTraceId& id) {
  if (!C1Recording() || id.IsInvalid()) return 0;
  const uint64_t number = C1PutNumber(id);
  if (id.debugger_id.first == kOurNumber) id = v8_inspector::V8StackTraceId();
  return number;
}

void C1RecordError(ExecutionContext* context, const ErrorEvent& event, bool prevented) {
  if (C1Recording()) Stream::Current().OnError(context, event, prevented);
}
uint64_t C1CauseNow() {
  const Stream* stream = Stream::Existing();
  return stream ? stream->causes_now() : 0;
}
uint64_t C1RecordRejection(ScriptState* state, const String& message, v8::Local<v8::Value> reason, const SourceLocation* location, uint64_t cause, bool prevented) {
  return C1Recording() ? Stream::Current().OnRejected(state, message, reason, location, cause, prevented) : 0;
}
void C1RecordHandled(ScriptState* state, uint64_t rejected) {
  if (C1Recording() && rejected) Stream::Current().OnHandled(state, rejected);
}

bool C1Recording() {
  static const bool on = base::CommandLine::ForCurrentProcess()->HasSwitch(c1::kRecordSwitch);
  return on;
}

void C1StartApiRecording(v8::Isolate* isolate) {
  if (!C1Recording()) return;
  v8::c1::SetConsoleHook([](const v8::c1::ConsoleCall& call) { Stream::Current().OnConsole(call); });
  v8::c1::SetScriptHook([](const v8::c1::ReadyScript& script) { Stream::Current().OnScript(script); });
  v8::c1::SetBuiltinAnswer([](v8::c1::BuiltinRead& read) { Stream::Current().OnBuiltinAnswer(read); });
  v8::c1::SetSeedAnswer([](v8::Isolate* i, v8::Local<v8::Context> context, uint64_t seed) { return Stream::Current().OnSeed(i, context, seed); });
  v8::c1::SetBuiltinHook([](const v8::c1::BuiltinRead& read) {
    Stream& stream = Stream::Current();
    stream.OnBuiltin(read);
    if (stream.MayStop() && read.can_look_around) {
      const auto [owner, name] = PageName(read.name);
      stream.MaybeStop(read.isolate, owner, name);
    }
    stream.ForgetCall();
  });
  if (!v8::c1::SetApiHook(isolate, [](const v8::c1::ApiCall& call) {
        Stream& stream = Stream::Current();
        stream.OnApiCall(call);
        if (stream.MayStop() && !call.threw) {
          const auto [owner, name] = NamesOf(call);
          if (owner + "." + name != c1::kStorageItem) stream.MaybeStop(call.isolate, owner, name);  // That one has stopped at its source.
        }
        stream.ForgetCall();
      })) g_every_call = false;
  v8::c1::SetListHook([](const v8::c1::ListRead& read) {
    Stream& stream = Stream::Current();
    if (stream.OnListed(read) && stream.MayStop()) stream.MaybeStop(read.isolate, Latin1(read.isolate, read.owner), c1::NameOf(static_cast<c1::Pick>(read.key & 3)));
  });
  if (!v8::c1::SetWasmHook([](const v8::c1::WasmCall& call) { return Stream::Current().OnWasmCall(call); })) g_every_call = false;
}

double C1Answered(ExecutionContext* context, const char* api, double real) {
  return C1Recording() ? Stream::Current().OnNumber(context, api, real) : real;
}

String C1AnsweredText(ExecutionContext* context, const char* api, const String& real) {
  if (!C1Recording()) return real;
  Stream& stream = Stream::Current();
  const String given = stream.OnText(context, api, real);
  // Reading a property of localStorage comes by here and nowhere else.
  if (std::string_view(api) == c1::kStorageItem && stream.MayStop() && context) stream.MaybeStop(context->GetIsolate(), "Storage", "getItem");
  return given;
}
void C1Animated(ExecutionContext* context) {
  if (C1Recording() && context) Stream::Current().Animated(context);
}
String C1ComputedStyle(ExecutionContext* context, const Element* element, const String& real) {
  ExecutionContext* const of = element ? element->GetExecutionContext() : nullptr;
  return C1Recording() && context && of ? Stream::Current().OnStyle(context, of, real) : real;
}
void C1ByName(ExecutionContext* context, const C1Named& named) {
  if (!C1Recording() || !context) return;
  Stream& stream = Stream::Current();
  stream.OnByName(context, named);
  // One that C1AnsweredText() gave has stopped there.
  if (!named.is_answer && stream.MayStop() && (named.is_asked || v8::c1::IsAskedByName(context->GetIsolate()))) stream.MaybeStop(context->GetIsolate(), named.api, named.name);
}
String C1NextText(ExecutionContext* context, const char* api) { return C1Replaying() ? Stream::Current().NextText(context, api) : String(); }

c1::ScriptString C1String(const String& s) {
  if (s.IsNull()) return {};
  if (s.empty()) return {"", 0, true};
  if (s.Is8Bit()) return {s.Span8().data(), s.length(), true};
  return {s.Span16().data(), s.length(), false};
}

void C1RecordCookieWrite(ExecutionContext* context, c1::CookieWrite write) {
  if (!context) return;
  Stream& stream = Stream::Current();
  // Realm and scripts write records of their own, so they come before this one starts.
  const uint32_t realm = stream.Realm(context);
  std::array<c1::StackFrame, c1::kMaxCookieFrames + 1> frames;  // One over the limit, to see that there were more.
  write.stack_depth = stream.Stack(context->GetIsolate(), realm, frames);
  write.stack = std::span(frames).first(write.stack_depth);
  write.cause = stream.causes().Now();
  c1::RecordCookieWrite(stream.writer(), realm, Now(), write);
}

}  // namespace blink
