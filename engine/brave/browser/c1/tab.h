#ifndef BRAVE_BROWSER_C1_TAB_H_
#define BRAVE_BROWSER_C1_TAB_H_

#include <cstdint>
#include <set>
#include <string>

#include "content/public/browser/web_contents_observer.h"
#include "content/public/browser/web_contents_user_data.h"

class GURL;

namespace c1 {

// What C1 knows of a tab: who opened the site in it, and when it goes where an agent may not follow. UI thread.
//
// On "ask" an agent may use what a person opened. It must not be able to open something itself and have it count as the person's, so a
// document is only theirs when no agent held the tab and the page that led there was theirs and never in the hands of an agent.
class Tab : public content::WebContentsObserver, public content::WebContentsUserData<Tab> {
 public:
  ~Tab() override;
  // Whether a person opened this site in a tab that still shows it.
  static bool PersonHas(const GURL& url);
  // An agent got hold of the page: what it leads to is no longer the person's doing.
  static void Held(content::WebContents* contents);
  // An agent asked for another page here. That can begin after the agent has let go.
  static void AgentGoes(content::WebContents* contents);

 private:
  friend content::WebContentsUserData<Tab>;
  explicit Tab(content::WebContents* contents);

  bool ByPerson(content::NavigationHandle* navigation);
  void SetPerson(std::string site);

  void DidStartNavigation(content::NavigationHandle* navigation) override;
  void DidRedirectNavigation(content::NavigationHandle* navigation) override;
  void ReadyToCommitNavigation(content::NavigationHandle* navigation) override;
  void DidFinishNavigation(content::NavigationHandle* navigation) override;
  void WebContentsDestroyed() override;

  std::string person_;           // The site a person opened here, or nothing.
  bool untouched_ = false;       // A person opened this document, and no agent could do anything to it.
  bool agent_goes_ = false;
  std::set<int64_t> by_agent_;   // Navigations under way that are not a person's.
  std::string frame_;            // The outermost frame, for the recording. Unknown once the tab is closed.
  uint32_t process_ = 0;

  WEB_CONTENTS_USER_DATA_KEY_DECL();
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_TAB_H_
