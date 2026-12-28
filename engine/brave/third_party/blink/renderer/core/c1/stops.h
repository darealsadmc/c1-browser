// Stops script right after it used a chosen API, without a debugger that the page could notice. The page only sees that time went by.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_STOPS_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_STOPS_H_

#include <atomic>
#include <map>
#include <string>
#include <string_view>

#include "base/functional/callback.h"
#include "base/no_destructor.h"
#include "base/synchronization/lock.h"
#include "brave/components/c1/c1.mojom-blink.h"
#include "mojo/public/cpp/bindings/pending_receiver.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "v8/include/v8-forward.h"

namespace blink {

class ExecutionContext;

class C1Stops : public c1::mojom::blink::PageControl {
 public:
  static C1Stops& Get();
  // Lives as long as the process and hears the browser on a thread of its own.
  void Listen(mojo::PendingReceiver<c1::mojom::blink::PageControl> receiver);

  bool any() const { return any_.load(std::memory_order_relaxed); }
  // Whether script has to stop here, right after it used this. `name` as V8 has it, such as "get userAgent". Runs no script.
  bool Wants(v8::Isolate* isolate, ExecutionContext* context, std::string_view interface_name, std::string_view name);
  // Returns when the browser says so. Other pages of this process stand still as well when it is the main thread.
  void Wait(ExecutionContext* context);

  // The variables of the running functions as JSON: [{"fn", "vars": [[scope, name, value], ...]}, ...]
  static std::string Locals(v8::Isolate* isolate);

  void SetStops(Vector<c1::mojom::blink::StopPtr> stops) override;
  void Continue() override;

 private:
  struct Rule {
    std::string site, script, function;
    uint32_t skip = 0;
    uint32_t seen = 0;
  };
  friend class base::NoDestructor<C1Stops>;
  C1Stops() = default;
  ~C1Stops() override = default;

  std::atomic<bool> any_{false};
  base::Lock lock_;
  std::multimap<std::string, Rule, std::less<>> rules_ ALLOW_DISCOURAGED_TYPE("used from any thread") GUARDED_BY(lock_);  // By name
  std::map<uint64_t, base::RepeatingClosure> waiting_ ALLOW_DISCOURAGED_TYPE("used from any thread") GUARDED_BY(lock_);
  uint64_t waits_ GUARDED_BY(lock_) = 0;
};

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_STOPS_H_
