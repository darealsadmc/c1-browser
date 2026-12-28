#ifndef V8_API_C1_SCRIPT_HOOK_H_
#define V8_API_C1_SCRIPT_HOOK_H_

#include <atomic>

#include "brave/v8/include/v8-c1.h"
#include "src/common/globals.h"
#include "src/handles/handles.h"

namespace v8::internal {

class Script;
extern std::atomic<v8::c1::ScriptHook> g_c1_script_hook;
void C1TellScript(Isolate* isolate, DirectHandle<Script> script, bool failed);

// Costs one load when nothing is recorded.
inline void C1ScriptReady(Isolate* isolate, DirectHandle<Script> script, bool failed = false) {
  if (V8_UNLIKELY(g_c1_script_hook.load(std::memory_order_relaxed))) C1TellScript(isolate, script, failed);
}

}  // namespace v8::internal

#endif  // V8_API_C1_SCRIPT_HOOK_H_
