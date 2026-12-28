#ifndef BRAVE_BROWSER_UI_C1_WATCHER_H_
#define BRAVE_BROWSER_UI_C1_WATCHER_H_

#include <memory>
#include <string>

#include "base/no_destructor.h"
#include "base/scoped_observation.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/profiles/profile_observer.h"

namespace content {
class BrowserContext;
class WebContents;
}

namespace c1 {

// Keeps an unseen C1 page open while there are rules to watch, so that a hit is noticed with the sidebar closed. UI thread.
class Watcher : public ProfileObserver {
 public:
  static Watcher& Get();
  // Starts or stops, as the rules say. Private windows have no part in this.
  void Update(content::BrowserContext* context);
  void Stop();
  static void Notify(content::BrowserContext* context, const std::string& text);

  void OnProfileWillBeDestroyed(Profile* profile) override;

 private:
  friend class base::NoDestructor<Watcher>;
  Watcher();
  ~Watcher() override;

  std::unique_ptr<content::WebContents> page_;
  base::ScopedObservation<Profile, ProfileObserver> observation_{this};
};

}  // namespace c1

#endif  // BRAVE_BROWSER_UI_C1_WATCHER_H_
