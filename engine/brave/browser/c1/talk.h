#ifndef BRAVE_BROWSER_C1_TALK_H_
#define BRAVE_BROWSER_C1_TALK_H_

#include <stdint.h>

#include <deque>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/no_destructor.h"
#include "base/timer/timer.h"

namespace c1 {

// The conversation with the agent inside, which the C1 page shows. The agent is a program of our own, named under "talk" in connect.json
// beside the page (service/src/talk.rs). Lines of JSON go in and come out. They are kept here, so a page that is opened again, or a second
// one, shows the same conversation. The program ends with the browser. UI thread.
class Talk {
 public:
  static Talk& Get();
  // One line for the program, which starts when it does not run yet.
  void Say(std::string line, const base::FilePath& interface_folder);
  // {"lines": [...], "next": n, "why": "..."}: what came out since line `from`. Waits for a while when there is nothing new.
  using Heard = base::OnceCallback<void(std::string)>;
  void Hear(uint64_t from, Heard heard);

  class Program;

 private:
  friend class base::NoDestructor<Talk>;
  Talk();
  ~Talk();

  void Take(uint64_t run, std::vector<std::string> lines);
  void Ended(uint64_t run, std::string why);
  // Answers everybody who waits.
  void Tell();
  std::string Since(uint64_t from) const;

  std::unique_ptr<Program> program_;
  uint64_t run_ = 0;  // Counts programs: what one that has ended still says does not belong to the next one.
  std::deque<std::string> lines_;
  uint64_t first_ = 0;  // The number of the oldest line that is kept
  size_t size_ = 0;
  std::string why_;  // Why it does not run
  std::vector<std::pair<uint64_t, Heard>> waiting_;
  base::RepeatingTimer patience_;
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_TALK_H_
