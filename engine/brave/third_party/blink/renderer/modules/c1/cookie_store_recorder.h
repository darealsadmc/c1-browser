#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_MODULES_C1_COOKIE_STORE_RECORDER_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_MODULES_C1_COOKIE_STORE_RECORDER_H_

#include "brave/third_party/blink/renderer/core/c1/recorder.h"
#include "third_party/blink/renderer/bindings/modules/v8/v8_cookie_init.h"
#include "third_party/blink/renderer/bindings/modules/v8/v8_cookie_store_delete_options.h"
#include "third_party/blink/renderer/core/execution_context/execution_context.h"
#include "third_party/blink/renderer/platform/bindings/script_state.h"

namespace blink {

// What the page asked for, before the engine checks or cleans it.
inline void C1RecordCookieStoreSet(ScriptState* state, const CookieInit* options) {
  if (!C1Recording()) return;
  c1::CookieWrite w{.api = "cookieStore.set", .name = C1String(options->name()), .value = C1String(options->value()),
                    .domain = C1String(options->domain()), .path = C1String(options->path())};
  w.expires = options->expires();
  C1RecordCookieWrite(ExecutionContext::From(state), w);
}
inline void C1RecordCookieStoreDelete(ScriptState* state, const String& name) {
  if (C1Recording()) C1RecordCookieWrite(ExecutionContext::From(state), {.api = "cookieStore.delete", .name = C1String(name)});
}
inline void C1RecordCookieStoreDelete(ScriptState* state, const CookieStoreDeleteOptions* options) {
  if (!C1Recording()) return;
  C1RecordCookieWrite(ExecutionContext::From(state), {.api = "cookieStore.delete", .name = C1String(options->name()),
                                                      .domain = C1String(options->domain()), .path = C1String(options->path())});
}

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_MODULES_C1_COOKIE_STORE_RECORDER_H_
