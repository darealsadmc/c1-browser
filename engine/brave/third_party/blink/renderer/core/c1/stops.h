// Stops script right after it used a chosen API, without a debugger that the page could notice. The page only sees that time went by.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_STOPS_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_STOPS_H_

#include <atomic>
#include <map>
#include <string>
#include <string_view>
#include <vector>

#include "base/functional/callback.h"
#include "base/no_destructor.h"
#include "base/synchronization/lock.h"
#include "brave/components/c1/c1.mojom-blink.h"
#include "mojo/public/cpp/bindings/pending_receiver.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "v8/include/v8-forward.h"

namespace blink {

class ExecutionContext;

// One call that a replay can find again: the number of the tape (0 outside a replay), the API and which call of it, from 0.
struct C1Place {
  DISALLOW_NEW();
  uint32_t tape = 0;
  std::string_view api;  // Lives as long as the thread.
  uint64_t call = 0;
  // {"tape": 3, "api": "Date.now", "call": 41}
  std::string Json() const;
};

class C1Stops : public c1::mojom::blink::PageControl {
 public:
  static C1Stops& Get();
  // A variable of a stopped function, or something inside it.
  struct Asked {
    uint32_t id = 0, frame = 0;
    std::string name;
    std::vector<std::string> path ALLOW_DISCOURAGED_TYPE("texts that go to V8");
  };
  // Lives as long as the process and hears the browser on a thread of its own.
  void Listen(mojo::PendingReceiver<c1::mojom::blink::PageControl> receiver);

  bool any() const { return any_.load(std::memory_order_relaxed); }
  // Whether script has to stop here, right after it used this. `name` as V8 has it, such as "get userAgent". `call` is null for what is not
  // recorded call by call. Runs no script.
  bool Wants(v8::Isolate* isolate, ExecutionContext* context, std::string_view interface_name, std::string_view name, const C1Place* call);
  // Returns when the browser says so, and whether to stop again at the next call. Other pages of this process stand still as well when it
  // is the main thread. `look` is called on this thread for everything somebody wants to look at in the meantime.
  bool Wait(ExecutionContext* context, base::RepeatingCallback<void(const Asked&)> look);

  // The variables of the running functions as JSON: [{"fn", "vars": [[scope, name, value], ...]}, ...]
  static std::string Locals(v8::Isolate* isolate);

  void SetStops(Vector<c1::mojom::blink::StopPtr> stops) override;
  void Continue(bool step) override;
  void Look(uint32_t id, uint32_t frame, const String& name, const Vector<String>& path) override;

 private:
  struct Rule {
    std::string site, script, function;
    uint32_t skip = 0;
    uint32_t seen = 0;
    uint32_t tape = 0;
    uint64_t call = 0;
  };
  // A thread that stands still, and what it is told.
  struct Waiting {
    base::RepeatingClosure wake;
    std::vector<Asked> asked ALLOW_DISCOURAGED_TYPE("used from any thread");
    bool go_on = false, step = false;
  };
  friend class base::NoDestructor<C1Stops>;
  C1Stops() = default;
  ~C1Stops() override = default;

  std::atomic<bool> any_{false};
  base::Lock lock_;
  std::multimap<std::string, Rule, std::less<>> rules_ ALLOW_DISCOURAGED_TYPE("used from any thread") GUARDED_BY(lock_);  // By name
  Vector<c1::mojom::blink::StopPtr> given_ GUARDED_BY(lock_);
  std::map<uint64_t, Waiting> waiting_ ALLOW_DISCOURAGED_TYPE("used from any thread") GUARDED_BY(lock_);
  uint64_t waits_ GUARDED_BY(lock_) = 0;
};

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_STOPS_H_
