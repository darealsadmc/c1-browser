// The Blink side of the C1 recorder. Nothing here is reachable from a page: no script object changes, and no script runs.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_

#include <optional>
#include <string>

#include "base/containers/span.h"
#include "brave/components/c1/cookie_recorder.h"
#include "brave/components/c1/record_format.h"
#include "brave/components/c1/socket_tape.h"
#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/wtf/allocator/allocator.h"
#include "third_party/blink/renderer/platform/wtf/text/wtf_string.h"
#include "third_party/blink/renderer/platform/wtf/vector.h"
#include "v8/include/v8-forward.h"
#include "v8/include/v8-inspector.h"

namespace blink {

class Element;
class ErrorEvent;
class ExecutionContext;
class KURL;
class ScriptState;
class SourceLocation;

// False in ordinary browsing. Every hook checks this first.
CORE_EXPORT bool C1Recording();

// Call when a page or worker gets its JavaScript engine, before any script runs in it.
CORE_EXPORT void C1StartApiRecording(v8::Isolate*);

// For something the browser tells a page without being called: the time a frame begins, or V8's clock for Temporal. Gives back what to say,
// which is `real` except in a replay. `api` names it in the recording; see engine/answers.h.
CORE_EXPORT double C1Answered(ExecutionContext*, const char* api, double real);

// The same for a text that a script asks for, where Blink works it out. A null text is JavaScript's null.
CORE_EXPORT String C1AnsweredText(ExecutionContext*, const char* api, const String& real);
// The style of an element hangs on the moment as soon as something in its document moves. C1Animated() says that something does. From then on
// C1ComputedStyle() is C1AnsweredText(), and before it gives `real` and writes nothing: a page that measures fonts reads thousands of styles.
CORE_EXPORT void C1Animated(ExecutionContext*);
CORE_EXPORT String C1ComputedStyle(ExecutionContext*, const Element*, const String& real);
// A property that a script read, set, deleted or looked for by its name, such as localStorage.id. Call it where Blink does the work: it finds out by
// itself whether the script called a function instead, which is recorded elsewhere.
struct C1Named {
  STACK_ALLOCATED();

 public:
  const char* api;   // "Storage"
  const char* name;  // Of the function that does the same: "getItem". There is none for "in" and "keys".
  const String& key;
  String result;               // Null is JavaScript's null
  const char* kind = nullptr;  // Instead of `result`: "undefined", "object Plugin"
  const String* set = nullptr;
  const bool* found = nullptr;  // Instead of `result`
  bool is_answer = false;  // `result` came from C1AnsweredText().
  bool is_asked = false;   // Nothing but a script that names or lists properties gets there.
};
CORE_EXPORT void C1ByName(ExecutionContext*, const C1Named&);
// In a replay the text that C1AnsweredText() is going to give for the call that is running. Null when there is none.
CORE_EXPORT String C1NextText(ExecutionContext*, const char* api);

CORE_EXPORT c1::ScriptString C1String(const String&);

// Fills in who called, then records it.
CORE_EXPORT void C1RecordCookieWrite(ExecutionContext*, c1::CookieWrite);

inline void C1RecordDocumentCookie(ExecutionContext* context, const String& value, bool accepted) {
  if (C1Recording()) C1RecordCookieWrite(context, {.api = "document.cookie", .value = C1String(value), .accepted = accepted});
}

// A page, frame or worker asks for something from the network. `id` is what the debugging interface calls the same request.
CORE_EXPORT void C1RecordRequest(ExecutionContext*, const String& id, const String& url);
// The same request has its whole answer, or failed.
CORE_EXPORT void C1RecordRequestEnd(ExecutionContext*, const String& id);

// Only in a replay: the next connection of this page or worker to that address. Its messages live as long as the thread.
CORE_EXPORT std::optional<c1::RecordedSocket> C1TakeSocket(ExecutionContext*, const String& url);

// The browser process makes the request itself, for a new document or the script of a worker, so its id is not known here. Recorded with the
// frame it is for, and only when a script asked.
CORE_EXPORT void C1RecordNavigation(ExecutionContext* asker, const String& frame, const KURL& url);

// WebRTC goes from this page straight to another computer, encrypted, so the network service never sees anything readable of it.
enum class C1PeerData { kText = 1, kBinary = 2, kDescription = 3, kCandidate = 4 };
// Tells data channels and connections apart. Not used twice in a process.
CORE_EXPORT uint64_t C1PeerNumber();
CORE_EXPORT void C1RecordPeerData(ExecutionContext*, uint64_t channel, C1PeerData type, bool sent, const String& label, base::span<const uint8_t> bytes);

struct CORE_EXPORT C1Asker {
  DISALLOW_NEW();
  C1Asker();
  C1Asker(const C1Asker&);
  C1Asker& operator=(const C1Asker&);
  ~C1Asker();
  Vector<c1::StackFrame> callers;
  uint64_t cause = 0;  // See engine/causes.h.
};
// Some requests start a moment after the script asked, such as `new Image().src = ...`. This keeps the callers until then.
class CORE_EXPORT C1Callers {
  DISALLOW_NEW();

 public:
  explicit C1Callers(ExecutionContext*);
  ~C1Callers();
  const C1Asker& asker() const { return asker_; }

 private:
  C1Asker asker_;
};
// While this exists, a request that has no callers of its own on this thread belongs to these.
class CORE_EXPORT C1OnBehalfOf {
  STACK_ALLOCATED();

 public:
  explicit C1OnBehalfOf(const C1Callers&);
  explicit C1OnBehalfOf(uint32_t kept);
  ~C1OnBehalfOf();

 private:
  const C1Asker* before_;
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
// Exists while the message is handed over: what happens then, happens because of the message. Does nothing when `number` is 0.
class CORE_EXPORT C1Received {
  STACK_ALLOCATED();

 public:
  // `sender` is the path of a worker, see turn_order.h, where several send to the same place.
  C1Received(ExecutionContext* receiver, const char* api, uint64_t number, const std::string& sender = {});
  C1Received(const C1Received&) = delete;
  C1Received& operator=(const C1Received&) = delete;
  ~C1Received();

 private:
  const bool began_;
};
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

// Errors nobody caught, as they reach the console. V8 tells about the functions of `console` itself, see v8-c1-console.h. Call it after the page was
// told; `prevented` says that a listener of the page took care of the error.
CORE_EXPORT void C1RecordError(ExecutionContext*, const ErrorEvent&, bool prevented);
// What made the code run that is running now, for a rejection that is reported later.
CORE_EXPORT uint64_t C1CauseNow();
// Gives back a number for C1RecordHandled(), which says that the promise got a handler after all.
CORE_EXPORT uint64_t C1RecordRejection(ScriptState*, const String& message, v8::Local<v8::Value> reason, const SourceLocation*, uint64_t cause, bool prevented);
CORE_EXPORT void C1RecordHandled(ScriptState*, uint64_t rejected);

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_
