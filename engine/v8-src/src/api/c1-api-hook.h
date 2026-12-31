#ifndef V8_API_C1_API_HOOK_H_
#define V8_API_C1_API_HOOK_H_

#include <atomic>

#include "brave/v8/include/v8-c1-caller.h"
#include "brave/v8/include/v8-c1.h"
#include "src/common/globals.h"
#include "src/handles/handles.h"

namespace v8::internal {

class FunctionTemplateInfo;
class JSObject;
class Object;
extern std::atomic<v8::c1::ApiHook> g_c1_api_hook;
extern std::atomic<v8::c1::ListHook> g_c1_list_hook;

// Tells what a script got from an object of the browser. `asked` is a name, an index as a number, or null for the whole list. Costs one load
// when nothing is recorded.
void C1TellListed(Isolate* isolate, DirectHandle<JSObject> holder, DirectHandle<Object> asked, DirectHandle<Object> value);
inline bool C1WatchingLists() { return V8_UNLIKELY(g_c1_list_hook.load(std::memory_order_relaxed)); }

// Made before an API call and told when it is done. V8 reuses the slot that names the API during the call, so the name is kept
// here. Costs one load when nothing is recorded.
class C1ApiCall {
 public:
  C1ApiCall(Isolate* isolate, Tagged<FunctionTemplateInfo> api) {
    if (V8_UNLIKELY(g_c1_api_hook.load(std::memory_order_relaxed))) Keep(isolate, api);
  }
  void Done(const v8::FunctionCallbackInfo<v8::Value>& info) {
    if (V8_UNLIKELY(!api_.is_null())) Tell(info);
  }

 private:
  void Keep(Isolate* isolate, Tagged<FunctionTemplateInfo> api);
  void Tell(const v8::FunctionCallbackInfo<v8::Value>& info);
  Isolate* isolate_ = nullptr;
  IndirectHandle<FunctionTemplateInfo> api_;
};

}  // namespace v8::internal

#endif  // V8_API_C1_API_HOOK_H_
