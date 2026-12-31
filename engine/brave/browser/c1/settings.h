#ifndef BRAVE_BROWSER_C1_SETTINGS_H_
#define BRAVE_BROWSER_C1_SETTINGS_H_

#include <string>
#include <vector>

#include "base/files/file_path.h"
#include "base/no_destructor.h"
#include "base/values.h"
#include "brave/browser/c1/sites.h"

namespace c1 {

// What is recorded and how long it stays, as a person chose it on the C1 page: "C1 settings.json" beside the profiles. It holds from the next
// start of the browser on, because pages that are open are already recorded in one way or the other. A switch of the command line wins.
class Settings {
 public:
  struct Values {
    Values();
    Values(const Values&);
    Values& operator=(const Values&);
    ~Values();
    bool private_windows = false;  // Their contents then lie on the disk.
    int session_mb = 1024;         // The newest part of a session that stays while the browser runs
    bool keep = false;             // Each session is kept when the browser closes,
    int kept_mb = 10240;           // and the oldest of those kept in this way go when they take more than this.
    bool every_call = false;       // Of every site, without the limits of engine/api_calls.h
    std::vector<Site> every_call_of;  // The same, only of these
  };

  // The first call reads the file, so it has to come while the browser starts, when that is allowed. Then any thread may ask for now().
  static Settings& Get();
  // What this browser goes by.
  const Values& now() const { return now_; }
  // The sites of every_call as page processes get them, or nothing.
  std::string EveryCallOf() const;

  // {"private": true, "session_mb": 2048, "keep": true, "kept_mb": 20480, "every_call": ["example.com"] or true}. What is left out stays as it
  // was. False, and nothing changes, when it is something else. UI thread.
  bool Set(const std::string& json);
  // The same with every field, as it was chosen last, and "restart": whether that differs from what this browser goes by. UI thread.
  base::DictValue State() const;

 private:
  friend class base::NoDestructor<Settings>;
  Settings();
  ~Settings();

  base::FilePath file_;
  Values now_, chosen_;
  std::string at_start_;  // What was chosen then, to compare with
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_SETTINGS_H_
