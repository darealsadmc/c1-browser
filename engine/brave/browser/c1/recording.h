#ifndef BRAVE_BROWSER_C1_RECORDING_H_
#define BRAVE_BROWSER_C1_RECORDING_H_

#include <cstdint>
#include <memory>
#include <vector>

#include "base/files/file_path.h"
#include "base/no_destructor.h"
#include "base/threading/thread.h"
#include "brave/components/c1/c1.mojom.h"
#include "mojo/public/cpp/bindings/pending_receiver.h"

namespace c1 {

// Collects the rings of every page process into one file. Lives in the browser process, works on its own thread.
class Recording {
 public:
  // Null unless the browser was started with --c1-record=FILE or --c1-record-folder=FOLDER.
  static Recording* Get();

  Recording(const Recording&) = delete;
  Recording& operator=(const Recording&) = delete;

  // `process` is what the browser knows the sender as, never what the sender says.
  void Bind(uint32_t process, mojo::PendingReceiver<mojom::RecorderHost> receiver);
  // Adds a record the browser process made itself about a page of `process`. Any thread.
  void Add(uint32_t process, uint32_t kind, std::vector<uint8_t> record);
  // Writes what is left and closes the file. Call once page processes are gone.
  void Finish();

 private:
  class Files;
  friend class base::NoDestructor<Recording>;
  Recording(base::FilePath path, bool folder);
  ~Recording();

  base::Thread thread_{"C1Recording"};
  std::unique_ptr<Files> files_;  // Used and destroyed on `thread_`.
};

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_RECORDING_H_
