#include "brave/browser/c1/agents.h"

#include <algorithm>
#include <array>
#include <optional>
#include <string_view>
#include <utility>

#include "base/files/file_util.h"
#include "base/files/important_file_writer.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/memory/scoped_refptr.h"
#include "base/path_service.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "brave/browser/c1/agent_session.h"
#include "brave/browser/c1/recording.h"
#include "brave/browser/c1/tab.h"
#include "chrome/common/chrome_paths.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "url/gurl.h"
#include "url/url_constants.h"

namespace c1 {
namespace {

constexpr size_t kLongest = 64 * 1024;
constexpr size_t kMostSites = 500;
constexpr std::array<std::string_view, 5> kLevels = {"off", "structure", "read", "ask", "act"};  // As Level.

// A list with something in it that is no site is refused as a whole. Leaving that out would show an agent what somebody wanted to hide.
bool ReadSites(const base::DictValue& all, std::string_view name, std::vector<Site>& sites) {
  if (!all.contains(name)) return true;
  const base::ListValue* list = all.FindList(name);
  if (!list || list->size() > kMostSites) return false;
  sites.clear();
  for (const base::Value& item : *list) {
    std::optional<Site> site = item.is_string() ? ReadSite(item.GetString()) : std::nullopt;
    if (!site) return false;
    sites.push_back(std::move(*site));
  }
  return true;
}
base::ListValue Names(const std::vector<Site>& sites) {
  base::ListValue names;
  for (const Site& site : sites) names.Append(NameOf(site));
  return names;
}
bool AllCovered(const std::vector<Site>& by, const std::vector<Site>& sites) {
  return std::ranges::all_of(sites, [&](const Site& site) { return Covers(by, site); });
}

}  // namespace

Agents::Rights::Rights() = default;
Agents::Rights::Rights(const Rights&) = default;
Agents::Rights& Agents::Rights::operator=(const Rights&) = default;
Agents::Rights::~Rights() = default;

// static
Agents& Agents::Get() {
  static base::NoDestructor<Agents> agents;
  return *agents;
}

Agents::Agents() = default;
Agents::~Agents() = default;

void Agents::Load() {
  base::FilePath folder;
  if (!base::PathService::Get(chrome::DIR_USER_DATA, &folder)) return;
  file_ = folder.AppendASCII("C1 agents.json");
  std::string text;
  // Rights that cannot be read were perhaps strict ones.
  if (base::PathExists(file_) && !(base::ReadFileToStringWithMaxSize(file_, &text, kLongest) && Read(text, rights_))) {
    rights_ = Rights();
    rights_.level = Level::kOff;
    base::Move(file_, file_.AddExtensionASCII("broken"));
  }
  Apply(false);
}

bool Agents::Set(const std::string& json) {
  Rights now;
  // Whoever does not speak of hidden sites, such as a button that only ends control, does not mean to show them.
  now.hidden = rights_.hidden;
  now.redact = rights_.redact;
  if (!Read(json, now)) return false;
  const Rights before = std::exchange(rights_, now);
  Apply(Narrower(before, now));
  return true;
}

// static
bool Agents::Read(const std::string& json, Rights& rights) {
  if (json.size() > kLongest) return false;
  const std::optional<base::DictValue> all = base::JSONReader::ReadDict(json, base::JSON_PARSE_RFC);
  const std::string* level = all ? all->FindString("level") : nullptr;
  if (!level) return false;
  const auto known = std::ranges::find(kLevels, *level);
  if (known == kLevels.end()) return false;
  rights.level = static_cast<Level>(known - kLevels.begin());
  if (const base::Value* redact = all->Find("redact")) {
    if (!redact->is_bool()) return false;
    rights.redact = redact->GetBool();
  }
  return ReadSites(*all, "sites", rights.sites) && ReadSites(*all, "hidden", rights.hidden);
}

// static
bool Agents::Narrower(const Rights& before, const Rights& now) {
  return now.level < before.level || !AllCovered(before.hidden, now.hidden) || (before.level == Level::kAsk && now.level == Level::kAsk && !AllCovered(now.sites, before.sites));
}

base::DictValue Agents::State() const {
  base::ListValue levels;
  for (std::string_view level : kLevels) levels.Append(level);
  return base::DictValue()
      .Set("levels", std::move(levels))  // The page offers those this build knows.
      .Set("level", kLevels[static_cast<size_t>(rights_.level)])
      .Set("sites", Names(rights_.sites))
      .Set("hidden", Names(rights_.hidden))
      .Set("redact", rights_.redact)
      .Set("connected", static_cast<int>(sessions_.size()));
}

void Agents::Apply(bool end_connections) {
  if (end_connections || rights_.level == Level::kOff) pipe_.reset();
  if (!pipe_ && rights_.level != Level::kOff) pipe_ = AgentPipe::Open(this);
  if (file_.empty()) return;
  base::DictValue state = State();
  state.Remove("connected");
  state.Remove("levels");
  if (pipe_) state.Set("pipe", pipe_->name());
  // In order, so that the last change is the one that stays.
  static base::NoDestructor<scoped_refptr<base::SequencedTaskRunner>> writer(
      base::ThreadPool::CreateSequencedTaskRunner({base::MayBlock(), base::TaskShutdownBehavior::BLOCK_SHUTDOWN}));
  (*writer)->PostTask(FROM_HERE, base::BindOnce(
      [](base::FilePath file, std::string text) { base::ImportantFileWriter::WriteFileAtomically(file, text); }, file_, base::WriteJson(state).value_or("{}")));
}

void Agents::Stop() { pipe_.reset(); }

// static
bool Agents::OfTheWeb(const GURL& url) {
  return url.is_empty() || url.SchemeIsHTTPOrHTTPS() || url.IsAboutBlank() || url.IsAboutSrcdoc() || url.SchemeIs(url::kDataScheme) || url.SchemeIsBlob();
}

bool Agents::Hides(const GURL& url) const { return Covers(rights_.hidden, url); }

bool Agents::MayShow(const GURL& url) const {
  if (!SiteOf(url)) return true;
  if (!control() || Hides(url)) return false;
  return rights_.level == Level::kAct || Covers(rights_.sites, url) || Tab::PersonHas(url);
}

bool Agents::MayOpen(const GURL& url) const {
  return url.is_valid() && control() && (url.IsAboutBlank() || (url.SchemeIsHTTPOrHTTPS() && MayShow(url)));
}

bool Agents::Unseen(content::WebContents* contents) const {
  if (!Recording::May(contents->GetBrowserContext()) || Hides(contents->GetVisibleURL())) return true;
  bool hidden = false;
  contents->ForEachRenderFrameHost([&](content::RenderFrameHost* frame) { hidden |= Hides(OwnerOf(*frame)); });
  return hidden;
}

bool Agents::MayUse(content::WebContents* contents) const {
  if (!control() || contents->IsBeingDestroyed() || !Tab::FromWebContents(contents) || Unseen(contents)) return false;
  content::RenderFrameHost* const frame = contents->GetPrimaryMainFrame();
  return OfTheWeb(frame->GetLastCommittedURL()) && MayShow(OwnerOf(*frame));
}

bool Agents::Holds(content::WebContents* contents) const {
  return std::ranges::any_of(sessions_, [&](const auto& session) { return session.second->Holds(contents); });
}
void Agents::LetGo(content::WebContents* contents) {
  for (const auto& [peer, session] : sessions_) session->LetGo(contents);
}
void Agents::LetGoOfForbidden() {
  for (const auto& [peer, session] : sessions_) session->LetGoOfForbidden();
}

void Agents::OnPeer(AgentPipe::Peer* peer) { sessions_[peer] = std::make_unique<AgentSession>(peer); }
void Agents::OnMessage(AgentPipe::Peer* peer, std::string message) {
  if (auto it = sessions_.find(peer); it != sessions_.end()) it->second->Handle(message);
}
void Agents::OnGone(AgentPipe::Peer* peer) { sessions_.erase(peer); }

}  // namespace c1
