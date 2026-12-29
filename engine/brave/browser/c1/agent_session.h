#ifndef BRAVE_BROWSER_C1_AGENT_SESSION_H_
#define BRAVE_BROWSER_C1_AGENT_SESSION_H_

#include <functional>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <string_view>

#include "base/memory/raw_ptr.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/values.h"
#include "brave/browser/c1/agent_pipe.h"
#include "content/public/browser/devtools_agent_host.h"
#include "content/public/browser/devtools_agent_host_client.h"

namespace c1 {

// One connected agent. Stands between it and Chromium's debugging language in both directions: only commands of our list go in, and
// nothing about a hidden page comes out.
//
// A command is read here and written anew. Chromium reads JSON with another parser, and what the two understand differently, such as a
// name that is there twice, would be a way past every check.
class AgentSession : public content::DevToolsAgentHostClient {
 public:
  explicit AgentSession(AgentPipe::Peer* peer);
  ~AgentSession() override;
  AgentSession(const AgentSession&) = delete;
  AgentSession& operator=(const AgentSession&) = delete;

  void Handle(const std::string& message);
  bool Holds(content::WebContents* contents) const;
  // From now on nothing of this page goes to the agent, although Chromium is told a moment later.
  void LetGo(content::WebContents* contents);
  void LetGoOfForbidden();

 private:
  // What came from the agent, so that it can be answered.
  struct Call {
    int id;
    std::string page;  // The session with a page, or nothing for the browser.
  };
  void Refuse(const Call& call, std::string_view why);
  void Order(const Call& call, const base::DictValue& params);
  void SendState(int id, std::string state);
  // Why this may not be done, or nothing. Changes what Chromium should not have to guess.
  std::string Check(std::string_view method, base::DictValue& params, content::WebContents* contents);
  std::string CheckTarget(std::string_view method, const base::DictValue& params);
  void Ask(int id, std::string_view method, base::DictValue params, const std::string& page);

  // False when the agent must not get this. Changes it when that is true of a part.
  bool MayHear(base::DictValue& message, bool& changed);
  void Detach(std::string page);

  void DispatchProtocolMessage(content::DevToolsAgentHost* host, base::span<const uint8_t> message) override;
  void AgentHostClosed(content::DevToolsAgentHost* host) override;
  bool MayAttachToURL(const GURL& url, bool is_webui) override;
  bool MayAttachToRenderFrameHost(content::RenderFrameHost* frame) override;
  bool MayReadLocalFiles() override;
  bool MayWriteLocalFiles() override;
  bool AllowUnsafeOperations() override;
  std::string GetTypeForMetrics() override;

  const raw_ptr<AgentPipe::Peer> peer_;
  scoped_refptr<content::DevToolsAgentHost> browser_;  // From the first command on.
  std::map<std::string, base::WeakPtr<content::WebContents>, std::less<>> pages_;
  std::set<std::string, std::less<>> let_go_;  // Until Chromium says that they are gone.
  base::WeakPtrFactory<AgentSession> weak_{this};
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_AGENT_SESSION_H_
