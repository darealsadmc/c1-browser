#ifndef BRAVE_BROWSER_C1_INTERFACE_H_
#define BRAVE_BROWSER_C1_INTERFACE_H_

#include <optional>
#include <string>

#include "base/functional/callback.h"
#include "content/public/browser/web_ui_controller.h"

namespace content {
class BrowserContext;
}

namespace c1 {

inline constexpr char kInterfaceHost[] = "c1";
inline constexpr char kInterfaceUrl[] = "chrome://c1/";
// The same reading code without a screen, for rules that should be watched while no C1 page is open.
inline constexpr char kWatchUrl[] = "chrome://c1/watch.html";

// The C1 page. Its files are read from a folder beside the program, so its look can change without building the browser again, and it
// gets the recording as the bytes that were written.
class Interface : public content::WebUIController {
 public:
  explicit Interface(content::WebUI* web_ui);
  Interface(const Interface&) = delete;
  Interface& operator=(const Interface&) = delete;
  ~Interface() override;
};

// What the C1 page needs from the rest of the browser.
struct Surroundings {
  // The DevTools frame token of the page in the tab in front, "private" when it is not recorded, or nothing.
  base::RepeatingCallback<std::string()> front;
  // The rules changed. The profile is null when an agent changed them.
  base::RepeatingCallback<void(content::BrowserContext*)> rules_changed;
  // Shows a notification of the system.
  base::RepeatingCallback<void(content::BrowserContext*, const std::string& text)> notify;
};
// Call once, before the first page opens.
void RegisterInterface(Surroundings surroundings);

// What an agent may ask of C1 itself: "state", "keep", "rules/<json>", "continue/<process>", "next/<process>" and "look/<json>", as the C1 page asks for them. Gives the state as
// JSON, or nothing when the order is refused. An agent cannot change what agents may do, nor connect Claude, nor open a replay in
// a second browser.
std::optional<std::string> OrderOfAgent(const std::string& order);
// The order "written": waits for Recording::WriteOut() and gives the same state, with {"written": {"failed", "processes": [{"process", "state",
// "lost", "counting"}]}}. The last of its parts is the one that was written to.
void WriteOutForAgent(base::OnceCallback<void(std::string)> done);

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_INTERFACE_H_
