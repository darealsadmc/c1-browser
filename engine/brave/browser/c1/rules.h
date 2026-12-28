#ifndef BRAVE_BROWSER_C1_RULES_H_
#define BRAVE_BROWSER_C1_RULES_H_

#include <string>
#include <vector>

#include "base/files/file_path.h"
#include "base/no_destructor.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "brave/components/c1/c1.mojom.h"

namespace c1 {

// What somebody asked C1 to look out for: {"watch": [...], "stop": [{"name": "Navigator.hardwareConcurrency", "site", "script",
// "function", "skip", "tape", "call"}, ...]}. The page chrome://c1 writes and
// understands it; only what is under "stop", and whether there is anything under "watch", matter here. UI thread.
class Rules {
 public:
  static Rules& Get();
  // Reads the saved rules. Call once, while the browser starts.
  void Load();
  // False when it is not such an object, or too long.
  bool Set(const std::string& json);
  const std::string& json() const { return json_; }
  bool watching() const { return watching_; }
  // A page may only stand still while somebody can see it and let it go on. Call each time the C1 page asks for news; when it has not
  // for a few seconds, everything goes on. In a replay it stands still until somebody says so.
  void SomebodyIsLooking();

 private:
  friend class base::NoDestructor<Rules>;
  Rules();
  ~Rules();
  bool Take(const std::string& json);
  void Send(bool on);

  base::FilePath file_;
  std::string json_ = "{}";
  std::vector<mojom::StopPtr> stops_;
  bool watching_ = false;
  bool sent_ = false;
  base::RetainingOneShotTimer alone_;
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_RULES_H_
