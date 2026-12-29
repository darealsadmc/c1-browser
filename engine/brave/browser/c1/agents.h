#ifndef BRAVE_BROWSER_C1_AGENTS_H_
#define BRAVE_BROWSER_C1_AGENTS_H_

#include <map>
#include <memory>
#include <string>
#include <vector>

#include "base/auto_reset.h"
#include "base/files/file_path.h"
#include "base/no_destructor.h"
#include "base/values.h"
#include "brave/browser/c1/agent_pipe.h"
#include "brave/browser/c1/sites.h"

class GURL;

namespace content {
class WebContents;
}

namespace c1 {

class AgentSession;

// What agents such as Claude may do with this browser, and the way in for them. docs/AGENTS.md describes it. UI thread.
//
// They read the recording by themselves. The pipe is for control, in Chromium's own debugging language and without any port being open,
// and for telling what they are at. The file "C1 agents.json" in the profile says where the pipe is and what is allowed.
class Agents : public AgentPipe::Listener {
 public:
  static Agents& Get();
  // Reads what was allowed last time. Call once, while the browser starts.
  void Load();
  // {"level": "off", "structure", "read", "ask" or "act", "sites": ["example.com", ...], "hidden": [...]}. False, and nothing
  // changes, when it is something else. Without "hidden", what was hidden stays hidden. "redact", true or false, says whether the tools hide cookies, tokens
  // and passwords in what they answer; without it that stays as it was.
  bool Set(const std::string& json);
  // The same, with "connected": how many agents are.
  base::DictValue State() const;
  // Ends every connection. Call before the browser's windows and profiles are gone.
  void Stop();

  // Whether agents may do more than read.
  bool control() const { return rights_.level >= Level::kAsk; }
  // Only pages of the web. Not the settings, wallet and passwords, not extensions, not files of this computer, and not C1's own page, where
  // an agent could give itself more rights.
  static bool OfTheWeb(const GURL& url);
  bool Hides(const GURL& url) const;
  // Whether an agent may be where this document is. Something that belongs to no site is not kept from it.
  bool MayShow(const GURL& url) const;
  // Whether an agent may ask for this address.
  bool MayOpen(const GURL& url) const;
  // A tab an agent may not know about: a private one, or one with a hidden site in it, also in a frame.
  bool Unseen(content::WebContents* contents) const;
  bool MayUse(content::WebContents* contents) const;

  bool Holds(content::WebContents* contents) const;
  void LetGo(content::WebContents* contents);
  // Takes every tab away that may not be used any more.
  void LetGoOfForbidden();
  // While Chromium does what an agent asked. Whatever begins then is not a person's doing.
  base::AutoReset<bool> Acting() { return base::AutoReset<bool>(&acting_, true); }
  bool acting() const { return acting_; }

 private:
  // On kStructure the tools hold back every text a page wrote. For the pipe it is the same as kRead.
  enum class Level { kOff, kStructure, kRead, kAsk, kAct };
  struct Rights {
    Rights();
    Rights(const Rights&);
    Rights& operator=(const Rights&);
    ~Rights();
    Level level = Level::kRead;
    std::vector<Site> sites, hidden;
    bool redact = true;  // Only kept here. The tools read it from the file for every answer.
  };
  friend class base::NoDestructor<Agents>;
  Agents();
  ~Agents() override;

  static bool Read(const std::string& json, Rights& rights);
  static bool Narrower(const Rights& before, const Rights& now);
  void Apply(bool end_connections);

  void OnPeer(AgentPipe::Peer* peer) override;
  void OnMessage(AgentPipe::Peer* peer, std::string message) override;
  void OnGone(AgentPipe::Peer* peer) override;

  base::FilePath file_;
  Rights rights_;
  bool acting_ = false;
  std::map<AgentPipe::Peer*, std::unique_ptr<AgentSession>> sessions_;
  std::unique_ptr<AgentPipe> pipe_;  // Before the sessions it reports the end of.
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_AGENTS_H_
