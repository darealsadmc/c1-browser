#ifndef BRAVE_BROWSER_C1_AGENT_PIPE_H_
#define BRAVE_BROWSER_C1_AGENT_PIPE_H_

#include <memory>
#include <string>
#include <vector>

#include "base/functional/callback.h"

namespace c1 {

// A pipe on this computer that only programs of the same user can open. Messages are text that ends with a zero byte, in both directions.
// Made, used and destroyed on the UI thread; the callbacks come there too.
class AgentPipe {
 public:
  // One program at the other end.
  class Peer {
   public:
    virtual ~Peer() = default;
    virtual void Send(std::string message) = 0;
  };
  class Listener {
   public:
    virtual ~Listener() = default;
    // `peer` stays alive until OnGone() for it has returned.
    virtual void OnPeer(Peer* peer) = 0;
    virtual void OnMessage(Peer* peer, std::string message) = 0;
    virtual void OnGone(Peer* peer) = 0;
  };

  // Null when the pipe cannot be made. `listener` has to live longer than what is returned.
  static std::unique_ptr<AgentPipe> Open(Listener* listener);
  virtual ~AgentPipe() = default;
  // What to connect to.
  virtual const std::string& name() const = 0;
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_AGENT_PIPE_H_
