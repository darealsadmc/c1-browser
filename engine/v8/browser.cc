// What the page process uses of the hook, see brave/v8/include/v8-c1-trace.h. Not part of the test program.
#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers  // Reads bytecode where V8 keeps it.
#endif

#include <algorithm>
#include <memory>
#include <utility>
#include <vector>

#include "brave/v8/include/v8-c1-trace.h"
#include "build_name.h"
#include "src/api/api-inl.h"
#include "src/execution/isolate.h"
#include "tracer.h"
#include "wasm_trace.h"

namespace v8::c1 {
namespace {
// Each page or worker thread has one isolate and so one trace.
thread_local ::c1::Tracer* tracer = nullptr;
thread_local ::c1::WasmTrace* wasm = nullptr;
thread_local std::vector<::c1::Tracer::Part>* wasm_parts = nullptr;
thread_local Isolate* traced = nullptr;
thread_local uint32_t (*realm_of)(Isolate*, Local<Context>) = nullptr;

uint32_t RealmOf(internal::Isolate* isolate, internal::Address native_context) {
  Isolate* const outside = reinterpret_cast<Isolate*>(isolate);
  HandleScope scope(outside);
  auto context = internal::direct_handle(internal::Cast<internal::NativeContext>(internal::Tagged<internal::Object>(native_context)), isolate);
  return realm_of(outside, Utils::ToLocal(context));
}
}  // namespace

bool BeginTrace(Isolate* isolate, ::c1::StreamWriter& writer, const TraceHost& host, const TraceOptions& options) {
  if (tracer || wasm) return false;
  if (options.level == TraceOptions::kWasm) {
    if (!internal::v8_flags.trace_wasm || internal::v8_flags.wasm_tier_up) return false;
    traced = isolate;
    realm_of = host.realm;
    wasm_parts = new std::vector<::c1::Tracer::Part>();
    wasm = new ::c1::WasmTrace(writer, {.realm = RealmOf, .now = host.now, .wait = host.wait}, options.limit,
                               [everything = options.everything](int script, int function) {
                                 return everything || std::ranges::any_of(*wasm_parts, [&](const auto& p) {
                                          return p.script == script && p.start <= function && function < p.end;
                                        });
                               });
    ::c1::WriteBuild(writer, {.now = host.now}, "liftoff");
    internal::c1_wasm_trace_hook = [](internal::Isolate* i, internal::C1WasmStep step, internal::Address detail) {
      if (wasm && reinterpret_cast<Isolate*>(i) == traced) wasm->On(i, step, detail);
    };
    return true;
  }
  if ( internal::v8_flags.sparkplug || internal::v8_flags.maglev || internal::v8_flags.turbofan) return false;
  traced = isolate;
  realm_of = host.realm;
  tracer = new ::c1::Tracer(isolate, writer,
                            {.level = static_cast<::c1::Tracer::Level>(options.level),
                             .everything = options.everything,
                             .limit = options.limit,
                             .fetch = {options.fetch_start, options.fetch_offset},
                             .host = {.realm = RealmOf, .now = host.now, .wait = host.wait}});
  return true;
}
void TracePart(Isolate* isolate, int script, int start, int end) {
  if (tracer) tracer->Add({script, start, end});
  if (wasm_parts) wasm_parts->push_back({script, start, end});
}
void TraceFetch(Isolate* isolate, int script, int start) {
  if (tracer) tracer->FetchIn(script, start);
}
void FlushTrace() {
  if (tracer) {
    tracer->CopyPrograms();
    tracer->Flush();
  }
  if (wasm) wasm->Flush();
}
void EndTrace(Isolate* isolate) {
  if (isolate && isolate != traced) return;
  // Not FlushTrace(): V8's objects are gone by now.
  if (tracer) tracer->Flush();
  if (wasm) wasm->Flush();
  delete std::exchange(tracer, nullptr);
  delete std::exchange(wasm, nullptr);
  delete std::exchange(wasm_parts, nullptr);
  traced = nullptr;
}

}  // namespace v8::c1
