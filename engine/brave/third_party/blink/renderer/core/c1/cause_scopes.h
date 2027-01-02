// Tells the C1 recorder why code runs. Like recorder.h, nothing here is reachable from a page. The logic is in engine/causes.h.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_CAUSE_SCOPES_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_CAUSE_SCOPES_H_

#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/wtf/allocator/allocator.h"
#include "third_party/blink/renderer/platform/wtf/text/atomic_string.h"
#include "third_party/blink/renderer/platform/wtf/text/string_view.h"
#include "v8/include/v8-forward.h"

namespace blink {

class ExceptionContext;
class ExecutionContext;
class KURL;
class LocalDOMWindow;
class ScriptState;

// Work that is done later, such as a timer. `task` is only an address to tell tasks apart; it is never read.
CORE_EXPORT void C1TaskScheduled(ExecutionContext*, const StringView& name, const void* task);
CORE_EXPORT void C1TaskBegin(const void* task);
CORE_EXPORT void C1TaskEnd();
CORE_EXPORT void C1TaskCanceled(const void* task);

// Around the scheduling of a timer, to keep how long it was set for.
class CORE_EXPORT C1TimerDelay {
  STACK_ALLOCATED();

 public:
  explicit C1TimerDelay(double milliseconds);
  C1TimerDelay(const C1TimerDelay&) = delete;
  C1TimerDelay& operator=(const C1TimerDelay&) = delete;
  ~C1TimerDelay();
};

// A promise the browser makes when a script asks for something, and the moment it is kept.
CORE_EXPORT void C1PromiseMade(ScriptState*, const ExceptionContext&, const void* resolver);
CORE_EXPORT void C1PromiseKept(ScriptState*, const void* resolver, v8::Local<v8::Promise::Resolver>);
// What it is kept with, or broken when `kept` is false. Gives back what to tell the page, which is `value` except in a replay.
CORE_EXPORT v8::Local<v8::Value> C1PromiseResult(ScriptState*, const void* resolver, v8::Local<v8::Value> value, bool kept);

// Around the listener of an event, or a function the page handed over. Does nothing while a script is running: then its stack tells.
class CORE_EXPORT C1Because {
  STACK_ALLOCATED();

 public:
  C1Because(ExecutionContext*, const AtomicString& event);
  C1Because(ExecutionContext*, const char* callback);
  C1Because(const C1Because&) = delete;
  C1Because& operator=(const C1Because&) = delete;
  ~C1Because();

 private:
  bool began_ = false;
};

// Around every place where the browser starts a script or a function. Only the outermost one counts as a run.
class CORE_EXPORT C1Run {
  STACK_ALLOCATED();

 public:
  C1Run(ExecutionContext*, v8::Local<v8::Function>);
  C1Run(ExecutionContext*, int script);
  C1Run(const C1Run&) = delete;
  C1Run& operator=(const C1Run&) = delete;
  ~C1Run();

 private:
  void Begin();
  ExecutionContext* const context_;
  const v8::Local<v8::Function> function_;
  const int script_ = 0;
  uint64_t began_ = 0;  // 0 when this is not the outermost one.
};

// A new document is in its frame. Without this, a frame in which no script runs would not be known.
CORE_EXPORT void C1DocumentOpened(LocalDOMWindow*);
// A frame or worker is on its way out, and perhaps its process or V8 with it: what was counted is written now.
CORE_EXPORT void C1FrameGone();

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_CAUSE_SCOPES_H_
