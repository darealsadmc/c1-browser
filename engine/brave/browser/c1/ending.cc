#include "brave/browser/c1/ending.h"

#include "base/no_destructor.h"
#include "base/process/kill.h"
#include "base/scoped_multi_source_observation.h"
#include "base/time/time.h"
#include "brave/browser/c1/recording.h"
#include "brave/components/c1/record_format.h"
#include "content/public/browser/child_process_termination_info.h"
#include "content/public/browser/render_process_host.h"
#include "content/public/browser/render_process_host_observer.h"

namespace c1 {
namespace {

class Endings : public content::RenderProcessHostObserver {
 public:
  void Watch(content::RenderProcessHost* host) {
    // Asked again when a new process takes the place of one that crashed.
    if (!hosts_.IsObservingSource(host)) hosts_.AddObservation(host);
  }

 private:
  void RenderProcessExited(content::RenderProcessHost* host, const content::ChildProcessTerminationInfo& info) override {
    if (info.status == base::TERMINATION_STATUS_NORMAL_TERMINATION || info.status == base::TERMINATION_STATUS_STILL_RUNNING) return;
    Recording* recording = Recording::Get();
    if (!recording) return;
    recording->Add(static_cast<uint32_t>(host->GetDeprecatedID()), static_cast<uint32_t>(Kind::kProcessGone),
                   BrowserRecord((base::TimeTicks::Now() - base::TimeTicks()).InNanoseconds())
                       .U64(Id::kResult, static_cast<uint64_t>(info.status))
                       .U64(Id::kValue, static_cast<uint32_t>(info.exit_code))
                       .Take());
  }
  void RenderProcessHostDestroyed(content::RenderProcessHost* host) override { hosts_.RemoveObservation(host); }

  base::ScopedMultiSourceObservation<content::RenderProcessHost, content::RenderProcessHostObserver> hosts_{this};
};

}  // namespace

void WatchEnding(content::RenderProcessHost* host) {
  static base::NoDestructor<Endings> endings;
  endings->Watch(host);
}

}  // namespace c1
