#include "brave/third_party/blink/renderer/core/c1/stops.h"

#include <algorithm>
#include <array>
#include <memory>
#include <optional>
#include <utility>

#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/functional/function_ref.h"
#include "base/json/json_writer.h"
#include "base/memory/raw_ptr.h"
#include "base/run_loop.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/utf_string_conversions.h"
#include "base/synchronization/waitable_event.h"
#include "base/task/thread_pool.h"
#include "base/values.h"
#include "brave/third_party/blink/renderer/core/c1/look.h"
#include "brave/third_party/blink/renderer/core/c1/replay.h"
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
  if (all.size() < kVariables) all.Append(base::ListValue().Append(v.scope).Append(text(v.name)).Append(C1Short(isolate, v.value)).Append(C1Opens(v.value)));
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

std::string C1Place::Json() const {
  // JSON numbers are doubles. No page lives long enough for more calls than those can count.
  return base::WriteJson(base::DictValue().Set("tape", static_cast<int>(tape)).Set("api", api).Set("call", static_cast<double>(call))).value_or("{}");
}

bool C1Stops::Wants(v8::Isolate* isolate, ExecutionContext* context, std::string_view interface_name, std::string_view name, const C1Place* call) {
  if (name.starts_with("get ") || name.starts_with("set ")) name.remove_prefix(4);
  const std::string owner = std::string(interface_name) + ".";
  v8::HandleScope scope(isolate);
  Place place(isolate, context);
  bool wanted = false;
  base::AutoLock lock(lock_);
  for (const std::string& key : {owner + std::string(name), owner + "*"}) {
    for (auto [it, end] = rules_.equal_range(key); it != end; ++it) {
      Rule& rule = it->second;
      if (rule.tape && (!call || call->tape != rule.tape || call->call != rule.call)) continue;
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
  const bool none = stops.empty();
  {
    base::AutoLock lock(lock_);
    // Told again, such as by the browser to a process that already asked. What was counted for `skip` still holds.
    if (std::ranges::equal(given_, stops, [](const auto& a, const auto& b) { return a.Equals(b); })) return;
    rules_.clear();
    for (const auto& s : stops) {
      std::string name = s->name.Utf8();
      // Tapes name a property as V8 does.
      if (const size_t at = name.find(".get "); at != name.npos) name.erase(at + 1, 4);
      rules_.emplace(std::move(name), Rule{.site = s->site.Utf8(), .script = s->script.Utf8(), .function = s->function.Utf8(), .skip = s->skip, .tape = s->tape, .call = s->call});
    }
    given_ = std::move(stops);
    any_.store(!rules_.empty(), std::memory_order_relaxed);
  }
  // Nobody is looking any more. A replay stands still for the tools, which say themselves when to go on.
  if (none && !C1Replaying()) Continue(false);
}

void C1Stops::Continue(bool step) {
  base::AutoLock lock(lock_);
  for (auto& [number, waiting] : waiting_) {
    waiting.go_on = true;
    waiting.step = step;
    waiting.wake.Run();
  }
}

void C1Stops::Look(uint32_t id, uint32_t frame, const String& name, const Vector<String>& path) {
  Asked asked{id, frame, name.Utf8(), {}};
  for (const String& step : path) asked.path.push_back(step.Utf8());
  base::AutoLock lock(lock_);
  for (auto& [number, waiting] : waiting_) {
    waiting.asked.push_back(asked);
    waiting.wake.Run();
  }
}

bool C1Stops::Wait(ExecutionContext* context, base::RepeatingCallback<void(const Asked&)> look) {
  uint64_t number;
  {
    base::AutoLock lock(lock_);
    if (rules_.empty() && !C1Replaying()) return false;  // The browser lost interest a moment ago and will not say so again.
    number = ++waits_;
    waiting_[number].wake = base::DoNothing();
  }
  // Waits once, unless there is something to do already. Gives what to look at; nothing when it goes on.
  auto next = [&](base::RepeatingClosure wake, base::FunctionRef<void()> wait) -> std::optional<std::vector<Asked>> {
    bool told;
    {
      base::AutoLock lock(lock_);
      Waiting& waiting = waiting_.at(number);
      waiting.wake = std::move(wake);
      told = waiting.go_on || !waiting.asked.empty();
    }
    if (!told) wait();
    base::AutoLock lock(lock_);
    Waiting& waiting = waiting_.at(number);
    waiting.wake = base::DoNothing();
    if (waiting.go_on) return std::nullopt;
    return std::exchange(waiting.asked, {});
  };
  auto until_told = [&](base::FunctionRef<std::optional<std::vector<Asked>>()> once) {
    while (std::optional<std::vector<Asked>> all = once()) for (const Asked& asked : *all) look.Run(asked);
  };
  if (!IsMainThread()) {
    base::WaitableEvent event(base::WaitableEvent::ResetPolicy::AUTOMATIC);
    until_told([&] { return next(base::BindRepeating(&base::WaitableEvent::Signal, base::Unretained(&event)), [&] { event.Wait(); }); });
  } else if (LocalDOMWindow* window = DynamicTo<LocalDOMWindow>(context); window && window->GetFrame() && window->GetFrame()->GetPage()) {
    // The same as an alert() box: the browser stays alive, the page does not.
    Page* page = window->GetFrame()->GetPage();
    NoInput no_input(page->BrowsingContextGroupToken());
    ScopedPagePauser pauser(page);
    until_told([&] {
      base::RunLoop loop(base::RunLoop::Type::kNestableTasksAllowed);
      return next(loop.QuitClosure(), [&] { loop.Run(); });
    });
  }
  base::AutoLock lock(lock_);
  const bool step = waiting_.at(number).step;
  waiting_.erase(number);
  return step;
}

std::string C1Stops::Locals(v8::Isolate* isolate) {
  Collected all{isolate, {}};
  v8::c1::VisitLocals(isolate, kFrames, &Collect, &all);
  return base::WriteJson(all.frames).value_or("[]");
}

}  // namespace blink
