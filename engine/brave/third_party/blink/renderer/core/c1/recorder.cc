#include "brave/third_party/blink/renderer/core/c1/recorder.h"

#include <array>
#include <atomic>
#include <map>
#include <set>
#include <string>
#include <variant>
#include <vector>

#include "base/auto_reset.h"
#include "base/command_line.h"
#include "base/compiler_specific.h"
#include "base/memory/unsafe_shared_memory_region.h"
#include "base/hash/hash.h"
#include "base/no_destructor.h"
#include "base/strings/string_number_conversions.h"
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
#include "third_party/blink/renderer/core/frame/local_frame.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "third_party/blink/renderer/platform/bindings/v8_per_isolate_data.h"
#include "third_party/blink/renderer/platform/weborigin/kurl.h"
#include "third_party/blink/renderer/platform/weborigin/security_origin.h"
#include "third_party/blink/renderer/platform/wtf/thread_specific.h"
#include "third_party/blink/renderer/platform/wtf/threading.h"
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

// A JavaScript value copied out without running any script: no getters, no conversions, no toString.
struct Plain {
  static constexpr uint32_t kMaxText = 256 * 1024;
  static constexpr size_t kMaxBytes = 64 * 1024;

  std::string kind;  // Empty for numbers and strings, which speak for themselves
  std::variant<std::monostate, double, std::string, std::u16string, std::vector<uint8_t>> value ALLOW_DISCOURAGED_TYPE("copied straight into a record");

  static Plain Read(v8::Isolate* isolate, v8::Local<v8::Value> v) {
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
    auto [it, added] = realms_.try_emplace(context->GetExecutionContextToken().value(), static_cast<uint32_t>(realms_.size() + 1));
    if (added) {
      auto r = writer_.Begin(Kind::kRealmBegin, it->second, Now());
      PutText(r, Id::kUrl, context->Url().GetString());
      if (const SecurityOrigin* origin = context->GetSecurityOrigin()) PutText(r, Id::kOrigin, origin->ToString());
      // The same frame number the debugging interface uses, so records and pages can be matched.
      if (auto* window = DynamicTo<LocalDOMWindow>(context); window && window->GetFrame())
        r.Latin1(Id::kFrame, window->GetFrame()->GetDevToolsFrameToken().ToString());
      r.Commit();
    }
    return it->second;
  }

  // Innermost first. A script seen for the first time is named here, because a frame only carries its number.
  size_t Stack(v8::Isolate* isolate, uint32_t realm, std::span<c1::StackFrame> frames) {
    if (!isolate || !isolate->InContext()) return 0;
    v8::HandleScope scope(isolate);
    v8::Local<v8::StackTrace> trace = v8::StackTrace::CurrentStackTrace(isolate, static_cast<int>(frames.size()));
    const size_t n = std::min<size_t>(trace->GetFrameCount(), frames.size());
    for (size_t i = 0; i < n; i++) {
      v8::Local<v8::StackFrame> f = trace->GetFrame(isolate, static_cast<uint32_t>(i));
      frames[i] = {static_cast<uint32_t>(f->GetScriptId()), static_cast<uint32_t>(f->GetLineNumber()), static_cast<uint32_t>(f->GetColumn())};
      if (!scripts_.insert(frames[i].script).second) continue;
      auto r = writer_.Begin(Kind::kScriptSeen, realm, Now());
      r.U64(Id::kScript, frames[i].script).U64(Id::kType, f->IsEval());
      if (v8::Local<v8::String> name = f->GetScriptNameOrSourceURL(); !name.IsEmpty()) {
        std::u16string text(name->Length(), 0);
        name->WriteV2(isolate, 0, name->Length(), reinterpret_cast<uint16_t*>(text.data()));
        r.Utf16(Id::kUrl, text);
      }
      r.Commit();
    }
    return n;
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
    const Plain result = call.threw ? Plain{"threw", {}} : info.IsConstructCall() ? Plain{"object " + name, {}} : Plain::Read(isolate, info.GetReturnValue().Get());
    uint64_t count = 0;
    if (close) {
      uint64_t place = 0;
      if (!call.threw) {
        auto top = v8::StackTrace::CurrentStackTrace(isolate, 1);
        if (top->GetFrameCount()) {
          auto f = top->GetFrame(isolate, 0);
          place = c1::ApiCalls::Mix(static_cast<uint64_t>(f->GetScriptId()) << 32 | static_cast<uint32_t>(f->GetLineNumber()), static_cast<uint64_t>(f->GetColumn()));
        }
      }
      count = calls_.Count(call.key, place, result.Hash());
      if (!(count ? c1::ApiCalls::Write(count) : c1::ApiCalls::Write(api->calls))) return;
    }

    const uint32_t realm = Realm(CurrentExecutionContext(isolate));
    std::array<c1::StackFrame, 32> frames;
    // V8 must not be asked for a stack while an exception is on its way out.
    const size_t depth = call.threw ? 0 : Stack(isolate, realm, frames);
    auto r = writer_.Begin(Kind::kApiCall, realm, Now());
    r.Latin1(Id::kApi, Latin1(isolate, call.interface_name)).Latin1(Id::kName, name).U64(Id::kTotal, api->calls);
    if (count) r.U64(Id::kCount, count);
    r.Stack(std::span(frames).first(depth));
    result.Put(r, Id::kValue);
    // After the call, so that a buffer the call filled is seen filled.
    for (int i = 0; i < std::min(info.Length(), 8); i++) Plain::Read(isolate, info[i]).Put(r, Id::kArgument);
    if (info.Length() > 8) r.U64(Id::kOffset, static_cast<uint64_t>(info.Length()));
    r.Commit();
  }

 private:
  c1::ApiCalls calls_;
  bool inside_ = false;
  c1::StreamWriter writer_;
  std::map<base::UnguessableToken, uint32_t> realms_ ALLOW_DISCOURAGED_TYPE("tokens have no blink hash traits, and there are few");
  std::set<uint32_t> scripts_ ALLOW_DISCOURAGED_TYPE("0 is a valid key here: code with no script");
};

}  // namespace

bool C1Recording() {
  static const bool on = base::CommandLine::ForCurrentProcess()->HasSwitch(c1::kRecordSwitch);
  return on;
}

void C1StartApiRecording(v8::Isolate* isolate) {
  if (!C1Recording()) return;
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
