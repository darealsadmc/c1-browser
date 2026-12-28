#include "brave/third_party/blink/renderer/core/c1/recorder.h"

#include <array>
#include <atomic>
#include <cmath>
#include <list>
#include <map>
#include <set>
#include <string>
#include <tuple>
#include <type_traits>
#include <variant>
#include <vector>

#include "base/auto_reset.h"
#include "base/command_line.h"
#include "base/compiler_specific.h"
#include "base/memory/unsafe_shared_memory_region.h"
#include "base/hash/hash.h"
#include "base/no_destructor.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/trace_event/trace_id_helper.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "base/unguessable_token.h"
#include "brave/components/c1/api_calls.h"
#include "brave/components/c1/c1.mojom-blink.h"
#include "brave/components/c1/record_format.h"
#include "brave/components/c1/switches.h"
#include "brave/components/c1/telemetry_ring.h"
#include "brave/v8/include/v8-c1.h"
#include "mojo/public/cpp/bindings/shared_remote.h"
#include "third_party/blink/public/common/thread_safe_browser_interface_broker_proxy.h"
#include "third_party/blink/public/platform/platform.h"
#include "third_party/blink/renderer/bindings/core/v8/v8_binding_for_core.h"
#include "third_party/blink/renderer/core/execution_context/execution_context.h"
#include "third_party/blink/renderer/core/frame/local_dom_window.h"
#include "third_party/blink/renderer/core/frame/frame.h"
#include "third_party/blink/renderer/core/frame/local_frame.h"
#include "third_party/blink/renderer/core/page/frame_tree.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "third_party/blink/renderer/platform/bindings/dom_wrapper_world.h"
#include "third_party/blink/renderer/platform/bindings/script_state.h"
#include "third_party/blink/renderer/platform/bindings/v8_per_isolate_data.h"
#include "third_party/blink/renderer/platform/weborigin/kurl.h"
#include "third_party/blink/renderer/platform/weborigin/security_origin.h"
#include "third_party/blink/renderer/platform/wtf/thread_specific.h"
#include "third_party/blink/renderer/platform/wtf/threading.h"
#include "v8/include/v8-microtask-queue.h"
#include "v8/include/v8.h"

namespace blink {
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
  if (v8_name == "IntlSupportedValuesOf") return {"Intl", "supportedValuesOf"};
  if (v8_name == "DateTimeFormatInternalFormat") return {"Intl.DateTimeFormat", "format"};
  const size_t at = v8_name.find("Prototype");
  if (at == v8_name.npos) return {"", std::string(v8_name)};
  const std::string owner(v8_name.substr(0, at));
  return {owner == "Date" ? owner : "Intl." + owner, lower(v8_name.substr(at + 9))};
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
  void Fit(c1::ApiCalls::Api& api) {
    std::visit([&](auto& x) {
      using T = std::decay_t<decltype(x)>;
      if constexpr (!std::is_same_v<T, std::monostate> && !std::is_same_v<T, double>) {
        const size_t whole = x.size(), unit = sizeof(typename T::value_type);
        if (c1::ApiCalls::KeepWhole(api, whole * unit)) return;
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

// One per thread. A worker's ends with its thread; the main thread's ends with the process.
const Vector<c1::StackFrame>*& Behalf() {
  thread_local const Vector<c1::StackFrame>* callers = nullptr;
  return callers;
}

class Stream {
 public:
  Stream() : writer_(Ring::Get().writer(), Ring::Get().NextStream()) {
    writer_.Begin(Kind::kStreamBegin, 0, Now()).U64(Id::kVersion, c1::kFormatVersion).Latin1(Id::kType, IsMainThread() ? "page" : "worker").U64(Id::kResult, g_every_call).Commit();
  }
  ~Stream() { writer_.Begin(Kind::kStreamEnd, 0, Now()).Commit(); }

  static Stream& Current() {
    static ThreadSpecific<Stream>& streams = *new ThreadSpecific<Stream>;
    return *streams;
  }

  c1::StreamWriter& writer() { return writer_; }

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
    const auto key = std::pair(context->GetExecutionContextToken().value(), world ? world->GetWorldId() : 0);
    auto [it, added] = realms_.try_emplace(key, static_cast<uint32_t>(realms_.size() + 1));
    if (added) {
      auto r = writer_.Begin(Kind::kRealmBegin, it->second, Now());
      PutText(r, Id::kUrl, context->Url().GetString());
      if (const SecurityOrigin* origin = context->GetSecurityOrigin()) PutText(r, Id::kOrigin, origin->ToString());
      // The same frame number the debugging interface uses, so records and pages can be matched.
      if (auto* window = DynamicTo<LocalDOMWindow>(context); window && window->GetFrame())
        r.Latin1(Id::kFrame, window->GetFrame()->GetDevToolsFrameToken().ToString()).Latin1(Id::kTop, window->GetFrame()->Tree().Top().GetDevToolsFrameToken().ToString());
      if (world) {
        r.U64(Id::kWorld, static_cast<uint64_t>(world->GetWorldId()));
        PutText(r, Id::kName, world->IsIsolatedWorld() ? world->NonMainWorldHumanReadableName() : String());
      }
      r.Commit();
    }
    return it->second;
  }

  // Innermost first. Scripts and functions seen for the first time are named here, because a frame only carries numbers.
  size_t Stack(v8::Isolate* isolate, uint32_t realm, std::span<c1::StackFrame> frames) {
    if (!isolate || !isolate->InContext()) return 0;
    v8::HandleScope scope(isolate);
    v8::Local<v8::StackTrace> trace = v8::StackTrace::CurrentStackTrace(isolate, static_cast<int>(frames.size()));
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
      }
      r.Commit();
    }
    return n;
  }

  void OnScript(const v8::c1::ReadyScript& script) {
    if (inside_ || !compiled_.insert(script.id).second) return;
    base::AutoReset<bool> guard(&inside_, true);
    v8::Isolate* isolate = script.isolate;
    v8::HandleScope scope(isolate);
    uint32_t realm = 0, maker = 0;
    if (isolate->InContext()) {
      ExecutionContext* context = CurrentExecutionContext(isolate);
      realm = Realm(context);
      // Shields and extensions can put a script into the page's own world. V8 leaves them off the page's stack, but knows whose
      // code is running, and a page cannot change that.
      const DOMWrapperWorld* world = SeparateWorld(isolate, isolate->GetIncumbentContext());
      if (world && context && !SeparateWorld(isolate, isolate->GetCurrentContext())) maker = Realm(context, world);
    }
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = Stack(isolate, realm, frames);  // Who made it, for code made while running.
    scripts_.insert(static_cast<uint32_t>(script.id));
    auto r = writer_.Begin(Kind::kScriptCompiled, realm, Now());
    r.U64(Id::kScript, static_cast<uint64_t>(script.id)).U64(Id::kType, script.kind);
    if (!script.name.IsEmpty()) PutV8(r, Id::kUrl, isolate, script.name);
    if (!script.source_url.IsEmpty()) PutV8(r, Id::kName, isolate, script.source_url);
    r.U64(Id::kLine, static_cast<uint64_t>(script.line)).U64(Id::kColumn, static_cast<uint64_t>(script.column));
    if (maker) r.U64(Id::kParentRealm, maker);
    else if (!depth && C1OutsideCode::Running()) r.U64(Id::kNative, 1);
    if (script.failed) r.U64(Id::kResult, 0);
    r.Stack(std::span(frames).first(depth));
    if (script.kind == v8::c1::ReadyScript::kWasm) r.Bytes(Id::kSource, {script.wasm, script.wasm_size});
    else if (!script.source.IsEmpty()) PutV8(r, Id::kSource, isolate, script.source);
    r.Commit();
  }

  void OnApiCall(const v8::c1::ApiCall& call) {
    if (inside_) return;
    // Blink runs a constructor whenever it makes an object to hand out; the page did not call that.
    if (call.info->IsConstructCall() && V8PerIsolateData::From(call.isolate)->InWrapperConstructor()) return;
    base::AutoReset<bool> guard(&inside_, true);
    v8::Isolate* isolate = call.isolate;
    c1::ApiCalls::Api* api = calls_.Find(call.key);
    if (!api) {
      v8::HandleScope scope(isolate);
      api = calls_.Add(call.key, c1::Watched(Latin1(isolate, call.interface_name), Latin1(isolate, call.name)));
    }
    const bool close = c1::ApiCalls::LookClosely(*api);
    if (!close && !c1::ApiCalls::Write(api->calls)) return;

    v8::HandleScope scope(isolate);
    const auto& info = *call.info;
    const std::string name = Latin1(isolate, call.name);
    if (name.empty()) return;  // V8's own getter for error stacks; OnBuiltin has it under its real name.
    Plain result = call.threw ? Plain{"threw", {}} : info.IsConstructCall() ? Plain{"object " + name, {}} : Plain::Read(isolate, info.GetReturnValue().Get(), true);
    uint64_t what = result.Hash();
    // One line often listens for many kinds of events; each kind counts by itself.
    if (close && name == "addEventListener" && info.Length()) what = c1::ApiCalls::Mix(what, Plain::Read(isolate, info[0]).Hash());
    uint64_t count = 0;
    if (!Due(isolate, *api, call.key, close, !call.threw, what, count)) return;

    const uint32_t realm = Realm(CurrentExecutionContext(isolate));
    std::array<c1::StackFrame, 32> frames;
    // V8 must not be asked for a stack while an exception is on its way out.
    const size_t depth = call.threw ? 0 : Stack(isolate, realm, frames);
    // The answer of a promise comes later; the number links it to this call.
    const uint64_t question = close && !call.threw && info.GetReturnValue().Get()->IsPromise() ? Await(isolate, info.GetReturnValue().Get().As<v8::Promise>(), realm) : 0;
    result.Fit(*api);
    auto r = writer_.Begin(Kind::kApiCall, realm, Now());
    r.Latin1(Id::kApi, Latin1(isolate, call.interface_name)).Latin1(Id::kName, name).U64(Id::kTotal, api->calls);
    if (count) r.U64(Id::kCount, count);
    if (question) r.U64(Id::kEdge, question);
    r.Stack(std::span(frames).first(depth));
    result.Put(r, Id::kValue);
    // After the call, so that a buffer the call filled is seen filled.
    for (int i = 0; i < std::min(info.Length(), 8); i++) {
      Plain argument = Plain::Read(isolate, info[i]);
      argument.Fit(*api);
      argument.Put(r, Id::kArgument);
    }
    if (info.Length() > 8) r.U64(Id::kOffset, static_cast<uint64_t>(info.Length()));
    r.Commit();
  }

  // What V8 itself told the page, recorded like an API call.
  void OnBuiltin(const v8::c1::BuiltinRead& read) {
    v8::Isolate* isolate = read.isolate;
    if (inside_ || !isolate->InContext()) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint64_t key = c1::ApiCalls::Mix(1, reinterpret_cast<uintptr_t>(read.name));
    c1::ApiCalls::Api* api = calls_.Find(key);
    if (!api) api = calls_.Add(key, true);
    const bool close = c1::ApiCalls::LookClosely(*api);
    if (!close && !c1::ApiCalls::Write(api->calls)) return;
    v8::HandleScope scope(isolate);
    const Plain result = read.value.IsEmpty() ? Plain{"", read.number} : Plain::Read(isolate, read.value, true);
    uint64_t count = 0;
    if (!Due(isolate, *api, key, close, read.can_look_around, result.Hash(), count)) return;
    const uint32_t realm = Realm(CurrentExecutionContext(isolate));
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = read.can_look_around ? Stack(isolate, realm, frames) : 0;
    if (read.can_look_around && !depth) return;  // The browser asked, not a script.
    const auto [owner, name] = PageName(read.name);
    auto r = writer_.Begin(Kind::kApiCall, realm, Now());
    r.Latin1(Id::kApi, owner).Latin1(Id::kName, name).U64(Id::kTotal, api->calls);
    if (count) r.U64(Id::kCount, count);
    r.Stack(std::span(frames).first(depth));
    result.Put(r, Id::kValue);
    r.Commit();
  }

  void OnRequest(ExecutionContext* context, const String& id, const String& url) {
    if (inside_ || !context) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context);
    std::array<c1::StackFrame, 32> frames;
    const size_t depth = Stack(context->GetIsolate(), realm, frames);  // Empty when the HTML or the browser asked for it.
    auto r = writer_.Begin(Kind::kRequestStart, realm, Now());
    std::span<const c1::StackFrame> callers = std::span(frames).first(depth);
    if (!depth && Behalf()) callers = *Behalf();
    r.Latin1(Id::kName, id.Latin1()).Latin1(Id::kUrl, url.Utf8()).Stack(callers).Commit();
  }

  void OnNavigation(ExecutionContext* context, const String& frame, const String& url) {
    if (inside_ || !context) return;
    base::AutoReset<bool> guard(&inside_, true);
    const uint32_t realm = Realm(context);
    std::array<c1::StackFrame, 32> frames;
    std::span<const c1::StackFrame> callers = std::span(frames).first(Stack(context->GetIsolate(), realm, frames));
    if (callers.empty() && Behalf()) callers = *Behalf();
    if (callers.empty()) return;
    auto r = writer_.Begin(Kind::kRequestStart, realm, Now());
    r.Latin1(Id::kUrl, url.Utf8());
    if (!frame.empty()) r.Latin1(Id::kFrame, frame.Latin1());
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
  }

  uint32_t Keep(Vector<c1::StackFrame> callers) {
    if (callers.empty()) return 0;
    if (++kept_count_ == 0) ++kept_count_;
    kept_[kept_count_ % kKept] = {kept_count_, std::move(callers)};
    return kept_count_;
  }
  const Vector<c1::StackFrame>* Kept(uint32_t number) const {
    const auto& [found, callers] = kept_[number % kKept];
    return number && found == number ? &callers : nullptr;
  }

  Vector<c1::StackFrame> Callers(ExecutionContext* context) {
    Vector<c1::StackFrame> out;
    if (inside_ || !context) return out;
    base::AutoReset<bool> guard(&inside_, true);
    std::array<c1::StackFrame, 32> frames;
    out.append_range(std::span(frames).first(Stack(context->GetIsolate(), Realm(context), frames)));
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
    if (message && !message->IsEmpty()) Plain::Read(isolate, *message, true).Put(r, Id::kValue);
    r.Commit();
  }

  // Looks at the promises whose answers are awaited. Runs between tasks, after the page's own code; the page's promise is not touched.
  void OnTasksDone(v8::Isolate* isolate) {
    if (inside_ || waiting_.empty()) return;
    base::AutoReset<bool> guard(&inside_, true);
    for (auto it = waiting_.begin(); it != waiting_.end();) {
      v8::HandleScope scope(isolate);
      auto promise = it->promise.Get(isolate);
      if (promise->State() == v8::Promise::kPending) { ++it; continue; }
      v8::Local<v8::Context> context;
      if (promise->GetCreationContext(isolate).ToLocal(&context)) {
        v8::Context::Scope in(context);
        const Plain answer = Plain::Read(isolate, promise->Result(), true);
        auto r = writer_.Begin(Kind::kApiAnswer, it->realm, Now());
        r.U64(Id::kEdge, it->question).U64(Id::kResult, promise->State() == v8::Promise::kFulfilled);
        answer.Put(r, Id::kValue);
        r.Commit();
      }
      it->promise.Reset();
      it = waiting_.erase(it);
    }
  }

 private:
  static constexpr uint32_t kKept = 2048;
  std::vector<std::pair<uint32_t, Vector<c1::StackFrame>>> kept_ ALLOW_DISCOURAGED_TYPE("fixed size") = std::vector<std::pair<uint32_t, Vector<c1::StackFrame>>>(kKept);
  uint32_t kept_count_ = 0;
  struct Waiting {
    // Not reset by its destructor: a worker's engine is gone before this is.
    v8::Persistent<v8::Promise> promise;
    uint64_t question;
    uint32_t realm;
  };
  uint64_t Await(v8::Isolate* isolate, v8::Local<v8::Promise> promise, uint32_t realm) {
    static constexpr size_t kMost = 1000;  // Some promises never end; they must not pile up.
    if (waiting_.size() >= kMost) return 0;
    auto& w = waiting_.emplace_back();
    w.promise.Reset(isolate, promise);
    w.question = ++questions_;
    w.realm = realm;
    // Adding it again does nothing.
    isolate->GetCurrentContext()->GetMicrotaskQueue()->AddMicrotasksCompletedCallback([](v8::Isolate* i, void*) { Current().OnTasksDone(i); }, nullptr);
    return w.question;
  }

  // Counts a call by its line and result, and says whether to write it down.
  bool Due(v8::Isolate* isolate, const c1::ApiCalls::Api& api, uint64_t key, bool close, bool can_look_around, uint64_t what, uint64_t& count) {
    if (close) {
      uint64_t place = 0;
      if (can_look_around) {
        auto top = v8::StackTrace::CurrentStackTrace(isolate, 1);
        if (top->GetFrameCount()) {
          auto f = top->GetFrame(isolate, 0);
          place = c1::ApiCalls::Mix(static_cast<uint64_t>(f->GetScriptId()) << 32 | static_cast<uint32_t>(f->GetLineNumber()), static_cast<uint64_t>(f->GetColumn()));
        }
      }
      count = calls_.Count(key, place, what);
      return count ? c1::ApiCalls::Write(count) : c1::ApiCalls::Write(api.calls);
    }
    return true;
  }

  std::list<Waiting> waiting_ ALLOW_DISCOURAGED_TYPE("handles that must not move, and there are few");
  uint64_t questions_ = 0;
  c1::ApiCalls calls_;
  bool inside_ = false;
  c1::StreamWriter writer_;
  static constexpr size_t kMaxPlaces = 100000;
  std::map<std::pair<base::UnguessableToken, int32_t>, uint32_t> realms_ ALLOW_DISCOURAGED_TYPE("tokens have no blink hash traits, and there are few");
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
  if (C1Recording() && url.ProtocolIsInHttpFamily()) Stream::Current().OnNavigation(asker, frame, url.GetString());
}

void C1RecordRequest(ExecutionContext* context, const String& id, const String& url) {
  if (C1Recording()) Stream::Current().OnRequest(context, id, url);
}

C1Callers::C1Callers(ExecutionContext* context) {
  if (C1Recording()) frames_ = Stream::Current().Callers(context);
}
C1Callers::~C1Callers() = default;
C1OnBehalfOf::C1OnBehalfOf(const C1Callers& callers) : before_(Behalf()) { Behalf() = &callers.frames(); }
C1OnBehalfOf::C1OnBehalfOf(uint32_t kept) : before_(Behalf()) {
  if (!kept || !C1Recording()) return;
  if (const auto* callers = Stream::Current().Kept(kept)) Behalf() = callers;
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
  return Stream::Current().Keep({c1::StackFrame{static_cast<uint32_t>(script), static_cast<uint32_t>(line), static_cast<uint32_t>(column)}});
}
C1OnBehalfOf::~C1OnBehalfOf() { Behalf() = before_; }

C1Sending::C1Sending(v8::Local<v8::Value> message) { Outgoing() = message; }
C1Sending::~C1Sending() { Outgoing() = {}; }
void C1Sent(ExecutionContext* sender, const char* api, uint64_t number) {
  if (C1Recording()) Stream::Current().OnMessage(sender, api, number, &Outgoing());
}
void C1Received(ExecutionContext* receiver, const char* api, uint64_t number) {
  if (C1Recording()) Stream::Current().OnMessage(receiver, api, number, nullptr);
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

bool C1Recording() {
  static const bool on = base::CommandLine::ForCurrentProcess()->HasSwitch(c1::kRecordSwitch);
  return on;
}

void C1StartApiRecording(v8::Isolate* isolate) {
  if (!C1Recording()) return;
  v8::c1::SetScriptHook([](const v8::c1::ReadyScript& script) { Stream::Current().OnScript(script); });
  v8::c1::SetBuiltinHook([](const v8::c1::BuiltinRead& read) { Stream::Current().OnBuiltin(read); });
  if (!v8::c1::SetApiHook(isolate, [](const v8::c1::ApiCall& call) { Stream::Current().OnApiCall(call); })) g_every_call = false;
}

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
  c1::RecordCookieWrite(stream.writer(), realm, Now(), write);
}

}  // namespace blink
