// Starts V8's interpreter hook in a replay, as soon as a script arrives that somebody chose. docs/TRACER.md says how to choose.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_TRACE_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_TRACE_H_

#include <cstdint>
#include <set>
#include <string>
#include <string_view>

#include "brave/components/c1/made_scripts.h"
#include "brave/components/c1/record_format.h"
#include "brave/v8/include/v8-c1-trace.h"
#include "brave/v8/include/v8-c1.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"

namespace blink {

// One per thread.
class C1Trace {
 public:
  using RealmOf = uint32_t (*)(v8::Isolate*, v8::Local<v8::Context>);
  C1Trace(c1::StreamWriter& writer, RealmOf realm);
  ~C1Trace();
  C1Trace(const C1Trace&) = delete;
  C1Trace& operator=(const C1Trace&) = delete;

  // Whether anything was chosen for this process.
  static bool On();
  // Before a new script runs, and after its own record. `known` has already met it. `maker` is the script that made it, or 0. `address` is
  // where it was loaded from, or what stands for that.
  void OnScript(const v8::c1::ReadyScript& script, uint32_t realm, const c1::MadeScripts& known, uint32_t maker, const std::string& address);
  // Behind a call of the browser that did not throw. A watched script can give its text away: as a blob:, as a data: address or as the HTML of a
  // frame. What runs there, in this thread or in a worker, does not say who wrote it.
  void OnCall(v8::Isolate* isolate, std::string_view name, const v8::FunctionCallbackInfo<v8::Value>& info);
  // While V8 is there. The destructor can come after it.
  void Flush();

 private:
  void Start(v8::Isolate* isolate);

  C1_RAW c1::StreamWriter& writer_;  // Of the same thread, which ends the trace first
  const RealmOf realm_;
  bool running_ = false;
  std::set<uint32_t> watched_ ALLOW_DISCOURAGED_TYPE("0 is a valid key here");
};

// Waits until a large record fits into the ring, or for some seconds when nobody empties it. Only where the page cannot notice, or was told
// to be slow.
void C1WaitForRoom(const c1::StreamWriter& writer);

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_TRACE_H_
