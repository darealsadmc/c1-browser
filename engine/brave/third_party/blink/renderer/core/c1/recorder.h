// The Blink side of the C1 recorder. Nothing here is reachable from a page: no script object changes, and no script runs.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_

#include "brave/components/c1/cookie_recorder.h"
#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/wtf/text/wtf_string.h"
#include "v8/include/v8-forward.h"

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

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_RECORDER_H_
