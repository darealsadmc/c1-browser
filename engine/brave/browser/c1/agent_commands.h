#ifndef BRAVE_BROWSER_C1_AGENT_COMMANDS_H_
#define BRAVE_BROWSER_C1_AGENT_COMMANDS_H_

#include <string>
#include <string_view>

#include "base/values.h"

namespace c1 {

// What Chromium is asked on behalf of an agent. Everything that is not listed is refused: Chromium's debugging language can also read the
// cookies of every site, trace all pages at once, or run code as an extension, and it grows with each version.
struct AgentCommand {
  std::string_view method;
  bool on_page;             // For a page or a frame. The others are for the browser.
  bool told;                // Changes something, so it goes into the recording.
  std::string_view params;  // The parameters that may be used, with a space between them.
};

// Null when no agent may use it there.
const AgentCommand* FindAgentCommand(std::string_view method, bool on_page);
// The first parameter that may not be used, or nothing.
std::string_view WrongParam(const AgentCommand& command, const base::DictValue& params);
// A mouse that only moves is no deed.
bool WorthTelling(const AgentCommand& command, const base::DictValue& params);

// The details of a deed as JSON, at most 4,000 characters. Long texts are cut.
std::string DetailsOf(const base::DictValue& params);

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_AGENT_COMMANDS_H_
