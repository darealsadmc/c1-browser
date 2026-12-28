#ifndef BRAVE_BROWSER_C1_AGENTS_H_
#define BRAVE_BROWSER_C1_AGENTS_H_

#include <map>
#include <memory>
#include <string>
#include <vector>

#include "base/files/file_path.h"
#include "base/no_destructor.h"
#include "base/values.h"
#include "brave/browser/c1/agent_pipe.h"

namespace c1 {

// What agents such as Claude may do with this browser, and the way in for them. UI thread.
//
// Reading needs nothing from here: agents read the recording. Control goes over a pipe that only exists while the person allows it, and
// speaks Chromium's own debugging language without any port being open. The file "C1 agents.json" in the profile tells our MCP server
// where the pipe is and on which sites it may act.
class Agents : public AgentPipe::Listener {
 public:
  static Agents& Get();
  // Reads what was allowed last time. Call once, while the browser starts.
  void Load();
  // {"level": "off", "read", "ask" or "act", "sites": ["example.com", ...]}. False when it is something else.
  bool Set(const std::string& json);
  // The same, with "connected": how many agents are.
  base::DictValue State() const;
  // Ends every connection. Call before the browser's windows and profiles are gone.
  void Stop();

 private:
  class Session;
  friend class base::NoDestructor<Agents>;
  Agents();
  ~Agents() override;

  bool Take(const std::string& json);
  void Apply();

  void OnPeer(AgentPipe::Peer* peer) override;
  void OnMessage(AgentPipe::Peer* peer, std::string message) override;
  void OnGone(AgentPipe::Peer* peer) override;

  base::FilePath file_;
  std::string level_;
  std::vector<std::string> sites_;
  std::map<AgentPipe::Peer*, std::unique_ptr<Session>> sessions_;
  std::unique_ptr<AgentPipe> pipe_;  // Before the sessions it reports the end of.
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_AGENTS_H_
