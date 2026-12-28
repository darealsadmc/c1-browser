#include "brave/browser/c1/agents.h"

#include <algorithm>
#include <array>
#include <optional>
#include <string_view>
#include <utility>

#include "base/containers/span.h"
#include "base/files/file_util.h"
#include "base/files/important_file_writer.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/scoped_refptr.h"
#include "base/path_service.h"
#include "base/strings/string_view_util.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/single_thread_task_runner.h"
#include "base/task/thread_pool.h"
#include "brave/browser/c1/interface.h"
#include "chrome/common/chrome_paths.h"
#include "content/public/browser/devtools_agent_host.h"
#include "content/public/browser/devtools_agent_host_client.h"
#include "content/public/browser/render_frame_host.h"
#include "url/gurl.h"
#include "url/url_constants.h"

namespace c1 {
namespace {

constexpr size_t kLongest = 64 * 1024;
constexpr size_t kMostSites = 500;
constexpr std::array<std::string_view, 4> kLevels = {"off", "read", "ask", "act"};
constexpr std::string_view kStart = "read";

// Only pages of the web. Not the settings, wallet and passwords, not other extensions, not files of this computer, and not C1's own page,
// where an agent could give itself more rights.
bool ForAgents(const GURL& url) {
  return url.is_empty() || url.SchemeIsHTTPOrHTTPS() || url.IsAboutBlank() || url.IsAboutSrcdoc() || url.SchemeIs(url::kDataScheme) || url.SchemeIsBlob();
}

}  // namespace

// One connected agent, as Chromium sees it.
class Agents::Session : public content::DevToolsAgentHostClient {
 public:
  explicit Session(AgentPipe::Peer* peer)
      : peer_(peer), browser_(content::DevToolsAgentHost::CreateForBrowser(nullptr, content::DevToolsAgentHost::CreateServerSocketCallback())) {
    browser_->AttachClient(this);
  }
  ~Session() override { browser_->DetachClient(this); }
  void Handle(const std::string& message) {
    if (message.find("\"C1.order\"") == message.npos || !Order(message)) browser_->DispatchProtocolMessage(this, base::as_byte_span(message));
  }

 private:
  // {"id": 1, "method": "C1.order", "params": {"order": "state"}}. The one word that Chromium does not know. False when it is something else.
  bool Order(const std::string& message) {
    const std::optional<base::DictValue> all = base::JSONReader::ReadDict(message, base::JSON_PARSE_RFC);
    const std::string* method = all ? all->FindString("method") : nullptr;
    if (!method || *method != "C1.order") return false;
    const std::string* order = all->FindStringByDottedPath("params.order");
    const std::optional<std::string> state = order ? OrderOfAgent(*order) : std::nullopt;
    base::DictValue answer = base::DictValue().Set("id", all->FindInt("id").value_or(0));
    if (state) answer.Set("result", base::DictValue().Set("state", *state));
    else answer.Set("error", base::DictValue().Set("message", "C1 does not take this order"));
    peer_->Send(base::WriteJson(answer).value_or("{}"));
    return true;
  }
  void DispatchProtocolMessage(content::DevToolsAgentHost* host, base::span<const uint8_t> message) override {
    peer_->Send(std::string(base::as_string_view(message)));
  }
  void AgentHostClosed(content::DevToolsAgentHost* host) override {}
  // Both are needed: Chromium asks the first while a page is being opened and the second when an agent wants a page that is already there.
  bool MayAttachToURL(const GURL& url, bool is_webui) override { return !is_webui && ForAgents(url); }
  bool MayAttachToRenderFrameHost(content::RenderFrameHost* frame) override {
    return !frame->GetWebUI() && !frame->GetMainFrame()->GetWebUI() && ForAgents(frame->GetLastCommittedURL());
  }
  bool MayReadLocalFiles() override { return false; }
  bool MayWriteLocalFiles() override { return false; }
  bool AllowUnsafeOperations() override { return false; }
  std::string GetTypeForMetrics() override { return "Other"; }

  const raw_ptr<AgentPipe::Peer> peer_;
  const scoped_refptr<content::DevToolsAgentHost> browser_;
};

// static
Agents& Agents::Get() {
  static base::NoDestructor<Agents> agents;
  return *agents;
}

Agents::Agents() : level_(kStart) {}
Agents::~Agents() = default;

void Agents::Load() {
  base::FilePath folder;
  if (!base::PathService::Get(chrome::DIR_USER_DATA, &folder)) return;
  file_ = folder.AppendASCII("C1 agents.json");
  std::string text;
  if (base::ReadFileToStringWithMaxSize(file_, &text, kLongest)) Take(text);
  Apply();
}

bool Agents::Set(const std::string& json) {
  if (!Take(json)) return false;
  Apply();
  return true;
}

bool Agents::Take(const std::string& json) {
  if (json.size() > kLongest) return false;
  const std::optional<base::DictValue> all = base::JSONReader::ReadDict(json, base::JSON_PARSE_RFC);
  const std::string* level = all ? all->FindString("level") : nullptr;
  if (!level || !std::ranges::contains(kLevels, *level)) return false;
  level_ = *level;
  sites_.clear();
  if (const base::ListValue* sites = all->FindList("sites")) {
    for (const base::Value& site : *sites) if (site.is_string() && sites_.size() < kMostSites) sites_.push_back(site.GetString());
  }
  return true;
}

base::DictValue Agents::State() const {
  base::ListValue sites;
  for (const std::string& site : sites_) sites.Append(site);
  return base::DictValue().Set("level", level_).Set("sites", std::move(sites)).Set("connected", static_cast<int>(sessions_.size()));
}

void Agents::Apply() {
  const bool control = level_ == "ask" || level_ == "act";
  if (!control) pipe_.reset();
  if (control && !pipe_) pipe_ = AgentPipe::Open(this);
  if (file_.empty()) return;
  base::DictValue state = State();
  state.Remove("connected");
  if (pipe_) state.Set("pipe", pipe_->name());
  // In order, so that the last change is the one that stays.
  static base::NoDestructor<scoped_refptr<base::SequencedTaskRunner>> writer(
      base::ThreadPool::CreateSequencedTaskRunner({base::MayBlock(), base::TaskShutdownBehavior::BLOCK_SHUTDOWN}));
  (*writer)->PostTask(FROM_HERE, base::BindOnce(
      [](base::FilePath file, std::string text) { base::ImportantFileWriter::WriteFileAtomically(file, text); }, file_, base::WriteJson(state).value_or("{}")));
}

void Agents::Stop() { pipe_.reset(); }

void Agents::OnPeer(AgentPipe::Peer* peer) { sessions_[peer] = std::make_unique<Session>(peer); }
void Agents::OnMessage(AgentPipe::Peer* peer, std::string message) {
  if (auto it = sessions_.find(peer); it != sessions_.end()) it->second->Handle(message);
}
void Agents::OnGone(AgentPipe::Peer* peer) { sessions_.erase(peer); }

}  // namespace c1
