#include "brave/browser/c1/tab.h"

#include <algorithm>
#include <optional>
#include <utility>

#include "base/memory/raw_ptr.h"
#include "base/no_destructor.h"
#include "base/time/time.h"
#include "brave/browser/c1/agents.h"
#include "brave/browser/c1/recording.h"
#include "brave/browser/c1/sites.h"
#include "brave/components/c1/record_format.h"
#include "content/public/browser/global_routing_id.h"
#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/render_process_host.h"
#include "content/public/browser/site_instance.h"
#include "content/public/browser/web_contents.h"
#include "content/public/common/url_constants.h"
#include "url/gurl.h"

namespace c1 {
namespace {

std::set<raw_ptr<Tab, SetExperimental>>& Tabs() {
  static base::NoDestructor<std::set<raw_ptr<Tab, SetExperimental>>> tabs;
  return *tabs;
}

// Exactly this site, not the names under it. http and https are the same when no port is written.
std::string Exactly(const GURL& url) {
  const std::optional<Site> site = SiteOf(url);
  return site ? NameOf({site->host, url.has_port() ? site->port : 0}) : std::string();
}

}  // namespace

Tab::Tab(content::WebContents* contents) : content::WebContentsObserver(contents), content::WebContentsUserData<Tab>(*contents) { Tabs().insert(this); }
Tab::~Tab() { Tabs().erase(this); }

// static
bool Tab::PersonHas(const GURL& url) {
  const std::string site = Exactly(url);
  return !site.empty() && std::ranges::any_of(Tabs(), [&](const auto& tab) { return tab->person_ == site; });
}

// static
void Tab::Held(content::WebContents* contents) {
  // Pages that can reach each other's windows can also do things in each other's name.
  content::SiteInstance* const site = contents->GetPrimaryMainFrame()->GetSiteInstance();
  for (const auto& tab : Tabs()) {
    if (tab->web_contents()->GetPrimaryMainFrame()->GetSiteInstance()->IsRelatedSiteInstance(site)) tab->untouched_ = false;
  }
}

// static
void Tab::AgentGoes(content::WebContents* contents) {
  if (Tab* tab = FromWebContents(contents)) tab->agent_goes_ = true;
}

bool Tab::ByPerson(content::NavigationHandle* navigation) {
  if (std::exchange(agent_goes_, false) || Agents::Get().acting() || Agents::Get().Holds(web_contents())) return false;
  // The address bar, a bookmark, a link from another program.
  if (!navigation->IsRendererInitiated()) return true;
  const std::optional<blink::LocalFrameToken>& token = navigation->GetInitiatorFrameToken();
  content::RenderFrameHost* from =
      token ? content::RenderFrameHost::FromFrameToken({navigation->GetInitiatorProcessId(), *token}) : nullptr;
  if (!from) return false;  // Whoever began it is gone, so nobody can say who that was.
  const Tab* tab = FromWebContents(content::WebContents::FromRenderFrameHost(from));
  return !tab || tab->untouched_;  // Pages of the browser itself, such as a sidebar, have no Tab. Agents cannot hold those.
}

void Tab::SetPerson(std::string site) {
  if (person_ == site) return;
  person_ = std::move(site);
  // Other tabs with that site may have been open to an agent only because of this one.
  Agents::Get().LetGoOfForbidden();
}

void Tab::DidStartNavigation(content::NavigationHandle* navigation) {
  if (navigation->IsSameDocument()) return;
  // Before anything is asked of a hidden site, so that an agent sees nothing of it, not even in a frame.
  if (Agents::Get().Hides(navigation->GetURL())) Agents::Get().LetGo(web_contents());
  if (navigation->IsInPrimaryMainFrame() && !ByPerson(navigation)) by_agent_.insert(navigation->GetNavigationId());
}

void Tab::DidRedirectNavigation(content::NavigationHandle* navigation) {
  if (Agents::Get().Hides(navigation->GetURL())) Agents::Get().LetGo(web_contents());
}

void Tab::ReadyToCommitNavigation(content::NavigationHandle* navigation) {
  if (navigation->IsInPrimaryMainFrame() && !navigation->IsSameDocument() && !Agents::Get().MayShow(navigation->GetURL())) Agents::Get().LetGo(web_contents());
}

void Tab::DidFinishNavigation(content::NavigationHandle* navigation) {
  const bool by_person = !by_agent_.erase(navigation->GetNavigationId());
  if (!navigation->HasCommitted() || navigation->IsSameDocument()) return;
  if (!navigation->IsInPrimaryMainFrame()) return Agents::Get().LetGoOfForbidden();
  content::RenderFrameHost* const frame = web_contents()->GetPrimaryMainFrame();
  frame_ = frame->GetDevToolsFrameToken().ToString();
  process_ = static_cast<uint32_t>(frame->GetProcess()->GetDeprecatedID());
  untouched_ = by_person && !Agents::Get().Holds(web_contents());
  const std::string site = Recording::May(web_contents()->GetBrowserContext()) ? Exactly(OwnerOf(*frame)) : std::string();
  // An agent that stays on the site a person opened does not take it from them.
  SetPerson(untouched_ || site == person_ ? site : std::string());
  Agents::Get().LetGoOfForbidden();
}

void Tab::WebContentsDestroyed() {
  if (!frame_.empty() && Recording::May(web_contents()->GetBrowserContext()) && !web_contents()->GetLastCommittedURL().SchemeIs(content::kChromeUIScheme)) {
    if (Recording* recording = Recording::Get()) {
      recording->Add(process_, static_cast<uint32_t>(Kind::kPageClosed),
                     BrowserRecord((base::TimeTicks::Now() - base::TimeTicks()).InNanoseconds()).Latin1(Id::kFrame, frame_).Take());
    }
  }
  // Here, while there still is a tab, and not when the object goes away.
  Tabs().erase(this);
  SetPerson({});
}

WEB_CONTENTS_USER_DATA_KEY_IMPL(Tab);

}  // namespace c1
