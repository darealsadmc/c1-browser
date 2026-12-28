#include "brave/third_party/blink/renderer/core/c1/stops.h"

#include <algorithm>
#include <array>
#include <memory>
#include <optional>
#include <utility>

#include "base/functional/bind.h"
#include "base/json/json_writer.h"
#include "base/memory/raw_ptr.h"
#include "base/run_loop.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/utf_string_conversions.h"
#include "base/synchronization/waitable_event.h"
#include "base/task/thread_pool.h"
#include "base/values.h"
#include "brave/v8/include/v8-c1-locals.h"
#include "mojo/public/cpp/bindings/receiver.h"
#include "third_party/blink/renderer/core/execution_context/security_context.h"
#include "third_party/blink/renderer/core/frame/local_dom_window.h"
#include "third_party/blink/renderer/core/frame/local_frame.h"
#include "third_party/blink/renderer/core/frame/web_frame_widget_impl.h"
#include "third_party/blink/renderer/core/page/page.h"
#include "third_party/blink/renderer/core/page/scoped_page_pauser.h"
#include "third_party/blink/renderer/platform/weborigin/security_origin.h"
#include "third_party/blink/renderer/platform/wtf/threading.h"
#include "v8/include/v8.h"

namespace blink {
namespace {

constexpr int kFrames = 6;
constexpr size_t kVariables = 60;  // Of one function
constexpr int kLongest = 300;      // Characters of a value

// A value in a few words, without running script.
std::string Short(v8::Isolate* isolate, v8::Local<v8::Value> v) {
  if (v->IsString()) {
    v8::Local<v8::String> s = v.As<v8::String>();
    std::u16string text(static_cast<size_t>(std::min(s->Length(), static_cast<decltype(s->Length())>(kLongest))), 0);
    s->WriteV2(isolate, 0, static_cast<uint32_t>(text.size()), reinterpret_cast<uint16_t*>(text.data()));
    return "\"" + base::UTF16ToUTF8(text) + (static_cast<size_t>(s->Length()) > text.size() ? "\" and more" : "\"");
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
    return base::NumberToString(v.As<v8::ArrayBufferView>()->ByteLength()) + " bytes: " + base::HexEncode(base::span(bytes).first(n));
  }
  if (v->IsProxy()) return "proxy";
  return v->IsObject() ? "object" : "something else";
}

struct Collected {
  raw_ptr<v8::Isolate> isolate;
  base::ListValue frames;
};

void Collect(void* data, const v8::c1::LocalVariable& v) {
  Collected& all_frames = *static_cast<Collected*>(data);
  v8::Isolate* isolate = all_frames.isolate;
  base::ListValue& frames = all_frames.frames;
  auto text = [&](v8::Local<v8::String> s) {
    const v8::String::Utf8Value utf8(isolate, s);
    return *utf8 ? std::string(*utf8, utf8.length()) : std::string();
  };
  while (frames.size() <= static_cast<size_t>(v.frame)) frames.Append(base::DictValue().Set("fn", text(v.function)).Set("vars", base::ListValue()));
  base::ListValue& all = *frames[static_cast<size_t>(v.frame)].GetDict().FindList("vars");
  if (all.size() < kVariables) all.Append(base::ListValue().Append(v.scope).Append(text(v.name)).Append(Short(isolate, v.value)));
}

std::string HostOf(const SecurityContext* context) {
  const SecurityOrigin* origin = context ? context->GetSecurityOrigin() : nullptr;
  return origin ? origin->Host().Utf8() : std::string();
}

// Who uses it and where, which is only looked up when a rule asks for it.
class Place {
 public:
  Place(v8::Isolate* isolate, ExecutionContext* context) : isolate_(isolate), context_(context) {}

  bool OnSite(const std::string& site) const {
    if (site == HostOf(&context_->GetSecurityContext())) return true;
    // The page around this frame can live in another process, which still knows its origin.
    const LocalDOMWindow* window = DynamicTo<LocalDOMWindow>(context_);
    return window && window->GetFrame() && site == HostOf(window->GetFrame()->Tree().Top().GetSecurityContext());
  }
  bool InScript(const std::string& part) { return Look() && script_.find(part) != std::string::npos; }
  bool InFunction(const std::string& name) { return Look() && function_ == name; }

 private:
  bool Look() {
    if (looked_) return found_;
    looked_ = true;
    v8::Local<v8::StackTrace> stack = v8::StackTrace::CurrentStackTrace(isolate_, 1, v8::StackTrace::kDetailed);
    if (stack.IsEmpty() || !stack->GetFrameCount()) return false;
    v8::Local<v8::StackFrame> frame = stack->GetFrame(isolate_, 0);
    auto text = [&](v8::Local<v8::String> s) {
      if (s.IsEmpty()) return std::string();
      const v8::String::Utf8Value utf8(isolate_, s);
      return *utf8 ? std::string(*utf8, utf8.length()) : std::string();
    };
    script_ = text(frame->GetScriptNameOrSourceURL());
    function_ = text(frame->GetFunctionName());
    return found_ = true;
  }

  STACK_ALLOCATED();
  v8::Isolate* const isolate_;
  ExecutionContext* const context_;
  bool looked_ = false, found_ = false;
  std::string script_, function_;
};

// A stopped page must not handle clicks and keys, or its script would run while it is stopped.
class NoInput {
 public:
  explicit NoInput(const base::UnguessableToken& group) : group_(group) { WebFrameWidgetImpl::SetIgnoreInputEvents(group_, true); }
  ~NoInput() { WebFrameWidgetImpl::SetIgnoreInputEvents(group_, false); }

 private:
  const base::UnguessableToken group_;
};

}  // namespace

C1Stops& C1Stops::Get() {
  static base::NoDestructor<C1Stops> stops;
  return *stops;
}

void C1Stops::Listen(mojo::PendingReceiver<c1::mojom::blink::PageControl> receiver) {
  base::ThreadPool::CreateSequencedTaskRunner({})->PostTask(FROM_HERE, base::BindOnce(
      [](mojo::PendingReceiver<c1::mojom::blink::PageControl> receiver) {
        static base::NoDestructor<mojo::Receiver<c1::mojom::blink::PageControl>> listening(&C1Stops::Get());
        listening->Bind(std::move(receiver));
      }, std::move(receiver)));
}

bool C1Stops::Wants(v8::Isolate* isolate, ExecutionContext* context, std::string_view interface_name, std::string_view name) {
  if (name.starts_with("get ") || name.starts_with("set ")) name.remove_prefix(4);
  const std::string owner = std::string(interface_name) + ".";
  v8::HandleScope scope(isolate);
  Place place(isolate, context);
  bool wanted = false;
  base::AutoLock lock(lock_);
  for (const std::string& key : {owner + std::string(name), owner + "*"}) {
    for (auto [it, end] = rules_.equal_range(key); it != end; ++it) {
      Rule& rule = it->second;
      if (!rule.site.empty() && !place.OnSite(rule.site)) continue;
      if (!rule.script.empty() && !place.InScript(rule.script)) continue;
      if (!rule.function.empty() && !place.InFunction(rule.function)) continue;
      // Every rule counts, also when another one already decided.
      if (rule.seen < rule.skip) rule.seen++;
      else wanted = true;
    }
  }
  return wanted;
}

void C1Stops::SetStops(Vector<c1::mojom::blink::StopPtr> stops) {
  {
    base::AutoLock lock(lock_);
    rules_.clear();
    for (const auto& s : stops) {
      rules_.emplace(s->name.Utf8(), Rule{.site = s->site.Utf8(), .script = s->script.Utf8(), .function = s->function.Utf8(), .skip = s->skip});
    }
    any_.store(!rules_.empty(), std::memory_order_relaxed);
  }
  if (stops.empty()) Continue();
}

void C1Stops::Continue() {
  base::AutoLock lock(lock_);
  for (const auto& [number, go_on] : waiting_) go_on.Run();
}

void C1Stops::Wait(ExecutionContext* context) {
  auto until = [this](base::RepeatingClosure go_on, base::OnceClosure wait) {
    uint64_t number;
    {
      base::AutoLock lock(lock_);
      if (rules_.empty()) return;  // The browser lost interest a moment ago and will not say so again.
      number = ++waits_;
      waiting_.emplace(number, std::move(go_on));
    }
    std::move(wait).Run();
    base::AutoLock lock(lock_);
    waiting_.erase(number);
  };
  if (!IsMainThread()) {
    base::WaitableEvent event;
    until(base::BindRepeating(&base::WaitableEvent::Signal, base::Unretained(&event)), base::BindOnce([](base::WaitableEvent* e) { e->Wait(); }, base::Unretained(&event)));
    return;
  }
  // The same as an alert() box: the browser stays alive, the page does not.
  LocalDOMWindow* window = DynamicTo<LocalDOMWindow>(context);
  Page* page = window && window->GetFrame() ? window->GetFrame()->GetPage() : nullptr;
  if (!page) return;
  NoInput no_input(page->BrowsingContextGroupToken());
  ScopedPagePauser pauser(page);
  base::RunLoop loop(base::RunLoop::Type::kNestableTasksAllowed);
  until(loop.QuitClosure(), base::BindOnce([](base::RunLoop* l) { l->Run(); }, base::Unretained(&loop)));
}

std::string C1Stops::Locals(v8::Isolate* isolate) {
  Collected all{isolate, {}};
  v8::c1::VisitLocals(isolate, kFrames, &Collect, &all);
  return base::WriteJson(all.frames).value_or("[]");
}

}  // namespace blink
