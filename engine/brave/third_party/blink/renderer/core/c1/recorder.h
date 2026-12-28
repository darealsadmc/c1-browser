// The Blink side of the C1 recorder. Nothing here is reachable from a page: no script object changes, and no script runs.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_

#include "brave/components/c1/cookie_recorder.h"
#include "brave/components/c1/record_format.h"
#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/wtf/allocator/allocator.h"
#include "third_party/blink/renderer/platform/wtf/text/wtf_string.h"
#include "third_party/blink/renderer/platform/wtf/vector.h"
#include "v8/include/v8-forward.h"
#include "v8/include/v8-inspector.h"

namespace blink {

class ExecutionContext;
class KURL;

// False in ordinary browsing. Every hook checks this first.
CORE_EXPORT bool C1Recording();

// Call when a page or worker gets its JavaScript engine, before any script runs in it.
CORE_EXPORT void C1StartApiRecording(v8::Isolate*);

CORE_EXPORT c1::ScriptString C1String(const String&);

// Fills in who called, then records it.
CORE_EXPORT void C1RecordCookieWrite(ExecutionContext*, c1::CookieWrite);

inline void C1RecordDocumentCookie(ExecutionContext* context, const String& value, bool accepted) {
  if (C1Recording()) C1RecordCookieWrite(context, {.api = "document.cookie", .value = C1String(value), .accepted = accepted});
}

// A page, frame or worker asks for something from the network. `id` is what the debugging interface calls the same request.
CORE_EXPORT void C1RecordRequest(ExecutionContext*, const String& id, const String& url);

// The browser process makes the request itself, for a new document or the script of a worker, so its id is not known here. Recorded with the
// frame it is for, and only when a script asked.
CORE_EXPORT void C1RecordNavigation(ExecutionContext* asker, const String& frame, const KURL& url);

// Some requests start a moment after the script asked, such as `new Image().src = ...`. This keeps the callers until then.
class CORE_EXPORT C1Callers {
  DISALLOW_NEW();

 public:
  explicit C1Callers(ExecutionContext*);
  ~C1Callers();
  const Vector<c1::StackFrame>& frames() const { return frames_; }

 private:
  Vector<c1::StackFrame> frames_;
};
// While this exists, a request that has no callers of its own on this thread belongs to these.
class CORE_EXPORT C1OnBehalfOf {
  STACK_ALLOCATED();

 public:
  explicit C1OnBehalfOf(const C1Callers&);
  explicit C1OnBehalfOf(uint32_t kept);
  ~C1OnBehalfOf();

 private:
  const Vector<c1::StackFrame>* before_;
};
// The same for objects that may only hold a number, such as parsed styles. 0 when no script is running. Only the last 2048 are kept.
CORE_EXPORT uint32_t C1KeepCallers();
// An import statement asks before its script has run, so the script is introduced here.
CORE_EXPORT uint32_t C1KeepPlace(ExecutionContext*, int script, const KURL& url, int line, int column);

// The two ends of a message between windows, frames, workers and ports. Both have the same number.
class CORE_EXPORT C1Sending {
  STACK_ALLOCATED();

 public:
  // `message` is what the script wants to send. Sent() is called while this exists.
  explicit C1Sending(v8::Local<v8::Value> message);
  ~C1Sending();
};
CORE_EXPORT void C1Sent(ExecutionContext* sender, const char* api, uint64_t number);
CORE_EXPORT void C1Received(ExecutionContext* receiver, const char* api, uint64_t number);
// Where a message has no number of its own, it travels as the stack id that Chromium sends along for its debugger. An id the debugger
// did set is used as it is.
CORE_EXPORT uint64_t C1PutNumber(v8_inspector::V8StackTraceId&);
CORE_EXPORT uint64_t C1TakeNumber(v8_inspector::V8StackTraceId&);

// Put around the places where the browser runs code in a page for an extension or for itself. A script that starts inside one, with no
// other code running, was not started by the page.
class CORE_EXPORT C1OutsideCode {
  STACK_ALLOCATED();

 public:
  C1OutsideCode();
  ~C1OutsideCode();
  static bool Running();
};

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_
