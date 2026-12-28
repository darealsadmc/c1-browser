#ifndef BRAVE_BROWSER_C1_CONNECT_H_
#define BRAVE_BROWSER_C1_CONNECT_H_

#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "base/files/file_path.h"
#include "base/no_destructor.h"
#include "base/values.h"

namespace c1 {

// Work for our tools that a button on the C1 page begins: registering C1 with the Claude apps of this person, and opening a replay in a
// second browser. This runs the program that connect.json beside the page names. UI thread.
class Connect {
 public:
  static Connect& Get();
  // "check", "on" or "off". False when it is something else. One at a time: while one runs, another is not begun.
  bool Ask(std::string_view what, const base::FilePath& interface_folder);
  // Opens a replay of `recording`, a file or a folder, that stands still at `place`: "<process>:<stream>:<sequence>". The program runs until
  // the window of the replay is closed, and goes on when this browser closes first. False when `place` is something else or one is open.
  bool Replay(std::string_view place, const base::FilePath& recording, const base::FilePath& interface_folder);
  // {"doing": bool, "ok": bool, "text": "..."}, or nothing before the first question.
  const std::optional<base::DictValue>& state() const { return state_; }
  const std::optional<base::DictValue>& replay() const { return replay_; }

 private:
  friend class base::NoDestructor<Connect>;
  Connect();
  ~Connect();

  // Runs the program with `words` behind its own arguments and puts into `state` what became of it.
  void Begin(std::optional<base::DictValue>& state, std::vector<std::string> words, bool until_closed, const base::FilePath& interface_folder);

  std::optional<base::DictValue> state_, replay_;
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_CONNECT_H_
