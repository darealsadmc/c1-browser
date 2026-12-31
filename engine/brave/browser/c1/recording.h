#ifndef BRAVE_BROWSER_C1_RECORDING_H_
#define BRAVE_BROWSER_C1_RECORDING_H_

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/no_destructor.h"
#include "base/synchronization/lock.h"
#include "base/threading/thread.h"
#include "brave/components/c1/c1.mojom.h"
#include "mojo/public/cpp/bindings/pending_receiver.h"

namespace base {
class CommandLine;
}
namespace content {
class BrowserContext;
}

namespace c1 {

// Collects the rings of every page process into one file. Lives in the browser process, works on its own thread.
class Recording {
 public:
  // Starts with the first call. Null when the browser was started with --c1-no-record.
  static Recording* Get();
  // Whether windows of this profile are recorded. Private ones, guests and Tor are not, unless the settings or --c1-record-private say so.
  static bool May(content::BrowserContext* context);
  // The switches with which a page process of this profile learns that it is recorded and how. Only when May() says so.
  static void TellPage(content::BrowserContext* context, base::CommandLine* command);
  // Closes the recording if there is one. Call once page processes are gone.
  static void Finish();

  Recording(const Recording&) = delete;
  Recording& operator=(const Recording&) = delete;

  // `process` is what the browser knows the sender as, never what the sender says.
  void Bind(uint32_t process, mojo::PendingReceiver<mojom::RecorderHost> receiver);
  // Adds a record the browser process made itself about a page of `process`. Any thread.
  void Add(uint32_t process, uint32_t kind, std::vector<uint8_t> record);
  // Where page processes stop script, until Continue(). Also holds for processes that start later.
  void SetStops(std::vector<mojom::StopPtr> stops);
  // With `step` it stops again at the next recorded call.
  void Continue(uint32_t process, bool step);
  // Asks stopped threads for a variable. See PageControl::Look() in c1.mojom.
  void Look(uint32_t process, uint32_t id, uint32_t frame, const std::string& name, const std::vector<std::string>& path);
  // Whether pages are told what an earlier recording says.
  bool replaying() const { return replaying_; }
  // What has been written so far, for the page that shows it. A part's `size` only grows. Any thread.
  struct Part {
    uint32_t number;
    base::FilePath path;
    uint64_t size;
  };
  std::vector<Part> parts() const;
  // What is in the file after WriteOut(). `state` of a process, whose number is the one in the records:
  //   whole     every record it had begun is in the file, except the `lost` ones, for which its ring was full
  //   stopped   a thread of it stays in the middle of a record. What came after that record is missing
  //   damaged   its ring held something that is no record, and is not read any more
  //   ended     it ended meanwhile. Its RingEnd says the rest
  // `counting`: threads that have counted calls and not written the numbers yet.
  struct Written {
    struct Process {
      uint32_t number;
      std::string_view state;
      uint64_t lost, counting;
    };
    bool failed = false;  // The file cannot be written any more.
    std::vector<Process> processes;
  };
  // Answers when every record that was begun before this call is in the file, or after a second with those that did not get there. No
  // page has to do anything for it, so one that hangs does not hold it up. The answer comes to the sequence that asked.
  void WriteOut(base::OnceCallback<void(Written)> done);
  // The file it is written to, or the folder with its parts.
  const base::FilePath& path() const { return path_; }

  // Whether this recording goes away when the browser closes, and a way to prevent that. UI thread.
  bool temporary() const { return !session_folder_.empty() && !kept_ && !automatic_; }
  void Keep();
  // Whether it is kept without anybody having asked, until newer ones need the room.
  bool automatic() const { return automatic_ && !kept_; }

 private:
  class Files;
  friend class base::NoDestructor<Recording>;
  // A `session_folder` is one that is emptied in the end: see Settle().
  Recording(base::FilePath path, bool folder, base::FilePath session_folder = {});
  void Close();
  ~Recording();

  static Recording* started_;

  const base::FilePath path_, session_folder_;
  const bool replaying_;
  const bool automatic_;
  bool kept_ = false;
  mutable base::Lock parts_lock_;
  std::vector<Part> parts_ GUARDED_BY(parts_lock_);
  base::Thread thread_{"C1Recording"};
  std::unique_ptr<Files> files_;  // Used and destroyed on `thread_`.
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_RECORDING_H_
