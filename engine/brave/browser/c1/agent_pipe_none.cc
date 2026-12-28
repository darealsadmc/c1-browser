#include "brave/browser/c1/agent_pipe.h"

namespace c1 {

// Only Windows so far.
// static
std::unique_ptr<AgentPipe> AgentPipe::Open(Listener* listener) { return nullptr; }

}  // namespace c1
