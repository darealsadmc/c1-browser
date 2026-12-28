// The Blink side of the C1 recorder. Nothing here is reachable from a page: no script object changes, and no script runs.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_

#include "brave/components/c1/cookie_recorder.h"
#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/wtf/allocator/allocator.h"
#include "third_party/blink/renderer/platform/wtf/text/wtf_string.h"
#include "v8/include/v8-forward.h"
#include "v8/include/v8-inspector.h"

namespace blink {

class ExecutionContext;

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
