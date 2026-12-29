#include "brave/browser/c1/agent_session.h"

#include <algorithm>
#include <cstdint>
#include <utility>
#include <vector>

#include "base/auto_reset.h"
#include "base/containers/span.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/strings/strcat.h"
#include "base/strings/string_view_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "brave/browser/c1/agent_commands.h"
#include "brave/browser/c1/agents.h"
#include "brave/browser/c1/interface.h"
#include "brave/browser/c1/recording.h"
#include "brave/browser/c1/sites.h"
#include "brave/browser/c1/tab.h"
#include "brave/components/c1/record_format.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_entry.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/render_process_host.h"
#include "content/public/browser/web_contents.h"
#include "url/gurl.h"
#include "url/url_constants.h"

namespace c1 {
namespace {

constexpr int kOurs = -1;  // The number of commands we send ourselves. Those of an agent are not negative.
constexpr std::string_view kOrder = "C1.order";

using content::DevToolsAgentHost;

std::string Json(const base::DictValue& value) { return base::WriteJson(value).value_or("{}"); }

// Writes down what an agent does. `contents` is the tab it does it in, or null.
void Tell(std::string_view name, const base::DictValue& details, content::WebContents* contents) {
  Recording* recording = Recording::Get();
  if (!recording) return;
  BrowserRecord record((base::TimeTicks::Now() - base::TimeTicks()).InNanoseconds());
  record.Latin1(Id::kName, name).Utf16(Id::kValue, base::UTF8ToUTF16(DetailsOf(details)));
  uint32_t process = 0;
  if (contents) {
    content::RenderFrameHost* frame = contents->GetPrimaryMainFrame();
    record.Latin1(Id::kFrame, frame->GetDevToolsFrameToken().ToString());
    process = static_cast<uint32_t>(frame->GetProcess()->GetDeprecatedID());
  }
  recording->Add(process, static_cast<uint32_t>(Kind::kAgentDid), record.Take());
}

content::WebContents* TabOf(const base::DictValue& params) {
  const std::string* id = params.FindString("targetId");
  const scoped_refptr<DevToolsAgentHost> host = id ? DevToolsAgentHost::GetForId(*id) : nullptr;
  return host ? host->GetWebContents() : nullptr;
}

// Whether an agent may know that this page, frame or worker is there.
bool MaySee(const base::DictValue& target) {
  const std::string *id = target.FindString("targetId"), *url = target.FindString("url");
  if (!id || !url || Agents::Get().Hides(GURL(*url))) return false;
  const scoped_refptr<DevToolsAgentHost> host = DevToolsAgentHost::GetForId(*id);
  if (!host) return true;  // Closed in the meantime. Its address was looked at.
  if (host->GetBrowserContext() && !Recording::May(host->GetBrowserContext())) return false;
  return !host->GetWebContents() || !Agents::Get().Unseen(host->GetWebContents());
}

std::string NotAllowed(std::string_view what) { return base::StrCat({"Not allowed: ", what, ". The person can change that in C1 under Agents"}); }

}  // namespace

AgentSession::AgentSession(AgentPipe::Peer* peer) : peer_(peer) {}
AgentSession::~AgentSession() {
  if (browser_) browser_->DetachClient(this);
}

void AgentSession::Handle(const std::string& message) {
  std::optional<base::DictValue> all = base::JSONReader::ReadDict(message, base::JSON_PARSE_RFC);
  if (!all) return Refuse({0, {}}, "This is not a message");
  const std::optional<int> id = all->FindInt("id");
  const std::string *method = all->FindString("method"), *page = all->FindString("sessionId");
  if (!id || *id < 0 || !method || (all->contains("sessionId") && (!page || page->empty()))) return Refuse({id.value_or(0), {}}, "This is not a command");
  const Call call{*id, page ? *page : std::string()};
  base::DictValue params;
  if (base::DictValue* given = all->FindDict("params")) params = std::move(*given);
  if (*method == kOrder) return Order(call, params);
  if (!Agents::Get().control()) return Refuse(call, NotAllowed("agents may only read"));

  const AgentCommand* command = FindAgentCommand(*method, page);
  if (!command) return Refuse(call, base::StrCat({"Not allowed: C1 does not pass on ", *method, page ? " for a page" : " for the browser"}));
  if (const std::string_view wrong = WrongParam(*command, params); !wrong.empty()) {
    return Refuse(call, base::StrCat({"Not allowed: ", wrong, " of ", *method}));
  }
  content::WebContents* contents = TabOf(params);
  if (page) {
    const auto held = pages_.find(*page);
    if (held == pages_.end() || !held->second || let_go_.contains(*page)) return Refuse(call, "Session with given id not found.");
    contents = held->second.get();
    if (!Agents::Get().MayUse(contents)) return Refuse(call, NotAllowed("this page"));
  }
  if (const std::string why = Check(*method, params, contents); !why.empty()) return Refuse(call, why);
  if (WorthTelling(*command, params)) Tell(*method, params, contents);
  if (page && (*method == "Page.navigate" || *method == "Page.reload" || *method == "Page.navigateToHistoryEntry")) Tab::AgentGoes(contents);
  Ask(call.id, *method, std::move(params), call.page);
}

void AgentSession::Order(const Call& call, const base::DictValue& params) {
  const std::string* given = params.FindString("order");
  const std::string order = given ? *given : std::string();
  const size_t slash = order.find('/');
  const std::string name = order.substr(0, slash), what = slash == order.npos ? std::string() : order.substr(slash + 1);
  // Whoever may read may also know that everything is there.
  if (order == "written") return WriteOutForAgent(base::BindOnce(&AgentSession::SendState, weak_.GetWeakPtr(), call.id));
  if (order != "state") {
    if (name != "step" && !Agents::Get().control()) return Refuse(call, NotAllowed("agents may only read"));
    // Steps and rules are JSON already.
    std::optional<base::DictValue> details = base::JSONReader::ReadDict(what, base::JSON_PARSE_RFC);
    if (name == "continue" || name == "next") details = base::DictValue().Set("process", what);
    if (order == "keep") details.emplace();
    if (!details || (name != "step" && name != "rules" && name != "continue" && name != "next" && name != "look" && order != "keep")) return Refuse(call, "C1 does not take this order");
    if (name != "look") Tell(name, *details, nullptr);  // Looking changes nothing, and there can be very many.
  }
  const std::optional<std::string> state = OrderOfAgent(name == "step" ? "state" : order);
  if (!state) return Refuse(call, "C1 does not take this order");
  SendState(call.id, *state);
}

void AgentSession::SendState(int id, std::string state) {
  peer_->Send(Json(base::DictValue().Set("id", id).Set("result", base::DictValue().Set("state", std::move(state)))));
}

void AgentSession::Refuse(const Call& call, std::string_view why) {
  base::DictValue answer = base::DictValue().Set("id", call.id).Set("error", base::DictValue().Set("code", -32000).Set("message", why));
  if (!call.page.empty()) answer.Set("sessionId", call.page);
  peer_->Send(Json(answer));
}

std::string AgentSession::Check(std::string_view method, base::DictValue& params, content::WebContents* contents) {
  if (method == "Page.navigate" || method == "Target.createTarget") {
    const std::string* text = params.FindString("url");
    const GURL url(text ? *text : std::string());
    if (!Agents::Get().MayOpen(url)) return NotAllowed("this address");
    params.Set("url", url.spec());
    return {};
  }
  if (method == "Page.navigateToHistoryEntry") {
    const std::optional<int> id = params.FindInt("entryId");
    content::NavigationController& controller = contents->GetController();
    for (int i = 0; id && i < controller.GetEntryCount(); i++) {
      content::NavigationEntry* entry = controller.GetEntryAtIndex(i);
      if (entry->GetUniqueID() == *id) return Agents::Get().MayOpen(entry->GetURL()) ? std::string() : NotAllowed("this address");
    }
    return "No entry with passed id";
  }
  if (method.starts_with("Target.") && params.contains("targetId")) return CheckTarget(method, params);
  if (method == "Target.getTargetInfo") return "Say which target";
  return {};
}

std::string AgentSession::CheckTarget(std::string_view method, const base::DictValue& params) {
  const std::string* id = params.FindString("targetId");
  const scoped_refptr<DevToolsAgentHost> host = id ? DevToolsAgentHost::GetForId(*id) : nullptr;
  if (!host) return "No target with given id found";
  // Its answer is looked at on the way out, like every list of targets.
  if (method == "Target.getTargetInfo") return {};
  // Workers and the tab around a page are other ways to the same page, with checks of their own.
  if (host->GetType() != DevToolsAgentHost::kTypePage && host->GetType() != DevToolsAgentHost::kTypeFrame) return NotAllowed("this kind of target");
  if (!host->GetWebContents() || !Agents::Get().MayUse(host->GetWebContents())) return NotAllowed("this page");
  // Without it, commands would be hidden inside of others.
  if (method == "Target.attachToTarget" && !params.FindBool("flatten").value_or(false)) return "Not allowed: C1 only attaches with flatten";
  return {};
}

void AgentSession::Ask(int id, std::string_view method, base::DictValue params, const std::string& page) {
  if (!browser_) {
    browser_ = DevToolsAgentHost::CreateForBrowser(nullptr, DevToolsAgentHost::CreateServerSocketCallback());
    browser_->AttachClient(this);
  }
  base::DictValue command = base::DictValue().Set("id", id).Set("method", method).Set("params", std::move(params));
  if (!page.empty()) command.Set("sessionId", page);
  const base::AutoReset<bool> acting = Agents::Get().Acting();
  browser_->DispatchProtocolMessage(this, base::as_byte_span(Json(command)));
}

bool AgentSession::Holds(content::WebContents* contents) const {
  return std::ranges::any_of(pages_, [&](const auto& page) { return page.second.get() == contents; });
}

void AgentSession::LetGo(content::WebContents* contents) {
  for (const auto& [page, held] : pages_) {
    if (held.get() != contents || !let_go_.insert(page).second) continue;
    // Later, because Chromium may be in the middle of something with this page.
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(FROM_HERE, base::BindOnce(&AgentSession::Detach, weak_.GetWeakPtr(), page));
  }
}

void AgentSession::LetGoOfForbidden() {
  std::set<content::WebContents*> forbidden;
  for (const auto& [page, held] : pages_) if (held && !Agents::Get().MayUse(held.get())) forbidden.insert(held.get());
  for (content::WebContents* contents : forbidden) LetGo(contents);
}

void AgentSession::Detach(std::string page) {
  if (let_go_.contains(page)) Ask(kOurs, "Target.detachFromTarget", base::DictValue().Set("sessionId", page), {});
}

bool AgentSession::MayHear(base::DictValue& message, bool& changed) {
  if (message.FindInt("id") == kOurs) return false;
  const std::string* method = message.FindString("method");
  base::DictValue* params = message.FindDict("params");
  if (const std::string* page = message.FindString("sessionId")) {
    if (let_go_.contains(*page)) return false;
    // A page says where it, a frame or a new window is about to go before that begins, so before the tab is taken away.
    const std::string* url = params ? params->FindString("url") : nullptr;
    return !(method && url && method->starts_with("Page.") && Agents::Get().Hides(GURL(*url)));
  }
  if (params) {
    const std::string* page = params->FindString("sessionId");
    if (method && page && *method == "Target.detachedFromTarget") {
      pages_.erase(*page);
      let_go_.erase(*page);
      return true;
    }
    const base::DictValue* target = params->FindDict("targetInfo");
    if (method && page && target && *method == "Target.attachedToTarget") {
      content::WebContents* contents = TabOf(*target);
      if (!contents) return true;
      pages_[*page] = contents->GetWeakPtr();
      Tab::Held(contents);
      return true;
    }
    return !target || MaySee(*target);
  }
  base::DictValue* result = message.FindDict("result");
  if (!result) return true;
  if (base::ListValue* targets = result->FindList("targetInfos")) {
    changed = targets->EraseIf([](const base::Value& target) { return !target.is_dict() || !MaySee(target.GetDict()); }) > 0;
  }
  if (const base::DictValue* target = result->FindDict("targetInfo"); target && !MaySee(*target)) {
    message.Remove("result");
    message.Set("error", base::DictValue().Set("code", -32602).Set("message", "No target with given id found"));
    changed = true;
  }
  return true;
}

void AgentSession::DispatchProtocolMessage(DevToolsAgentHost* host, base::span<const uint8_t> message) {
  const std::string_view text = base::as_string_view(message);
  // Pictures and whole pages are long, so only read what can matter. A page can write these words too; then it is read for nothing.
  if (let_go_.empty() && text.find("\"targetInfo") == text.npos && text.find("\"Target.") == text.npos && text.find("\"Page.") == text.npos &&
      text.find("\"id\":-1") == text.npos) {
    return peer_->Send(std::string(text));
  }
  std::optional<base::DictValue> all = base::JSONReader::ReadDict(text, base::JSON_REPLACE_INVALID_CHARACTERS);
  bool changed = false;
  if (!all || !MayHear(*all, changed)) return;
  peer_->Send(changed ? Json(*all) : std::string(text));
}
void AgentSession::AgentHostClosed(DevToolsAgentHost* host) {}

// Both are needed: Chromium asks the first for every address a page or one of its frames goes to, and the second when a document is there.
// The first cannot tell a frame from a page, so what only holds for pages is left to Tab.
bool AgentSession::MayAttachToURL(const GURL& url, bool is_webui) {
  return !is_webui && Agents::Get().control() && Agents::OfTheWeb(url) && !Agents::Get().Hides(url);
}
bool AgentSession::MayAttachToRenderFrameHost(content::RenderFrameHost* frame) {
  content::WebContents* const contents = content::WebContents::FromRenderFrameHost(frame);
  return !frame->GetWebUI() && Agents::OfTheWeb(frame->GetLastCommittedURL()) && contents && Agents::Get().MayUse(contents) &&
         (!frame->GetParentOrOuterDocument() || Agents::Get().MayShow(OwnerOf(*frame)));
}
bool AgentSession::MayReadLocalFiles() { return false; }
bool AgentSession::MayWriteLocalFiles() { return false; }
bool AgentSession::AllowUnsafeOperations() { return false; }
std::string AgentSession::GetTypeForMetrics() { return "Other"; }

}  // namespace c1
