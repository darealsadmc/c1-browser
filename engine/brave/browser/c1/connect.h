#ifndef BRAVE_BROWSER_C1_CONNECT_H_
#define BRAVE_BROWSER_C1_CONNECT_H_

#include <optional>
#include <string>
#include <string_view>

#include "base/files/file_path.h"
#include "base/no_destructor.h"
#include "base/values.h"

namespace c1 {

// Registers C1 with the Claude apps of this person, for the button on the C1 page. That is work for our tools, so this runs the program
// that connect.json beside the page names. UI thread.
class Connect {
 public:
  static Connect& Get();
  // "check", "on" or "off". False when it is something else. One at a time: while one runs, another is not begun.
  bool Ask(std::string_view what, const base::FilePath& interface_folder);
  // {"doing": bool, "ok": bool, "text": "..."}, or nothing before the first question.
  const std::optional<base::DictValue>& state() const { return state_; }

 private:
  friend class base::NoDestructor<Connect>;
  Connect();
  ~Connect();

  struct Outcome {
    bool ok = false;
    std::string text;
  };
  static Outcome Run(const base::FilePath& instructions, const std::string& what);

  std::optional<base::DictValue> state_;
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_CONNECT_H_
