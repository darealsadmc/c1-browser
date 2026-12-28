#include "brave/browser/c1/recording.h"

#include <map>
#include <utility>
#include <vector>

#include "base/command_line.h"
#include "base/files/file.h"
#include "base/functional/bind.h"
#include "base/logging.h"
#include "base/memory/unsafe_shared_memory_region.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "brave/components/c1/record_format.h"
#include "brave/components/c1/switches.h"
#include "brave/components/c1/telemetry_ring.h"
#include "mojo/public/cpp/bindings/receiver.h"

namespace c1 {

class Recording::Files {
 public:
  explicit Files(base::File file) : file_(std::move(file)) {
    out_.assign(std::begin(kFileMagic), std::end(kFileMagic));
    Flush();
    timer_.Start(FROM_HERE, base::Milliseconds(50), this, &Files::Drain);
  }
  ~Files() {
    while (!sources_.empty()) End(sources_.begin()->first);
    Flush();
  }

  void Bind(uint32_t process, mojo::PendingReceiver<mojom::RecorderHost> receiver) {
    // A second pipe from the same process would let it replace records it already gave us.
    auto [it, added] = sources_.try_emplace(process);
    if (added) it->second = std::make_unique<Source>(this, process, std::move(receiver));
  }

 private:
  struct Source : mojom::RecorderHost {
    Source(Files* files, uint32_t process, mojo::PendingReceiver<mojom::RecorderHost> receiver)
        : process(process), receiver(this, std::move(receiver)) {
      this->receiver.set_disconnect_handler(base::BindOnce(&Files::End, base::Unretained(files), process));
    }
    void AddRing(base::UnsafeSharedMemoryRegion ring) override {
      constexpr size_t kBytes = sizeof(RingHeader) + kRingCapacity;
      if (reader || !ring.IsValid() || ring.GetSize() < kBytes) return;
      mapping = ring.Map();
      if (mapping.IsValid()) reader.emplace(mapping.data(), kRingCapacity);
    }
    const uint32_t process;
    mojo::Receiver<mojom::RecorderHost> receiver;
    base::WritableSharedMemoryMapping mapping;
    std::optional<RingReader> reader;
    bool corrupt = false;
  };

  void Drain() {
    for (auto& [process, source] : sources_) Read(*source);
    Flush();
  }

  void Read(Source& source) {
    if (!source.reader || source.corrupt) return;
    uint32_t kind;
    // At most one ring's worth a turn, so a process that never stops writing cannot hold up the others.
    for (uint64_t bytes = 0; bytes < kRingCapacity; bytes += RecordBytes(record_.size())) {
      const ReadResult result = source.reader->Read(kind, record_);
      if (result == ReadResult::kEmpty) return;
      Envelope envelope;
      if (result == ReadResult::kCorrupt || !ParseRecord(record_, envelope, fields_) || !PageMayWrite(static_cast<Kind>(kind), envelope)) {
        source.corrupt = true;
        return;
      }
      AppendToFile(out_, source.process, kind, record_);
      if (out_.size() > (1 << 20)) Flush();
    }
  }

  // The page process is gone: take what it left in the ring and say how much of it was lost.
  void End(uint32_t process) {
    auto it = sources_.find(process);
    if (it == sources_.end()) return;
    Source& source = *it->second;
    Read(source);
    if (source.reader) {
      const uint64_t now = (base::TimeTicks::Now() - base::TimeTicks()).InNanoseconds();
      AppendToFile(out_, process, static_cast<uint32_t>(Kind::kRingEnd), RingEndRecord(now, source.reader->dropped(), !source.corrupt));
    }
    sources_.erase(it);
    Flush();
  }

  void Flush() {
    if (out_.empty()) return;
    if (file_.IsValid() && !file_.WriteAtCurrentPosAndCheck(out_)) {
      PLOG(ERROR) << "C1 recording stopped: cannot write the file";
      file_.Close();
    }
    out_.clear();
  }

  base::File file_;
  std::map<uint32_t, std::unique_ptr<Source>> sources_;
  std::vector<uint8_t> out_, record_;
  std::vector<Field> fields_;
  base::RepeatingTimer timer_;
};

// static
Recording* Recording::Get() {
  static base::NoDestructor<std::unique_ptr<Recording, void (*)(Recording*)>> recording([] {
    const base::FilePath path = base::CommandLine::ForCurrentProcess()->GetSwitchValuePath(kRecordSwitch);
    return std::unique_ptr<Recording, void (*)(Recording*)>(path.empty() ? nullptr : new Recording(path), [](Recording* r) { delete r; });
  }());
  return recording->get();
}

Recording::Recording(base::FilePath path) {
  // Without a task environment for timers and pipes the thread would be useless, so ask for an IO-capable one.
  thread_.StartWithOptions(base::Thread::Options(base::MessagePumpType::IO, 0));
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](std::unique_ptr<Files>* files, base::FilePath path) {
        // Never overwrites: an existing recording is someone's evidence.
        base::File file(path, base::File::FLAG_CREATE | base::File::FLAG_WRITE | base::File::FLAG_WIN_SHARE_DELETE);
        if (!file.IsValid()) LOG(ERROR) << "C1 recording not started: " << base::File::ErrorToString(file.error_details());
        else *files = std::make_unique<Files>(std::move(file));
      },
      base::Unretained(&files_), std::move(path)));
}

Recording::~Recording() = default;

void Recording::Bind(uint32_t process, mojo::PendingReceiver<mojom::RecorderHost> receiver) {
  if (!thread_.IsRunning()) return;
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](std::unique_ptr<Files>* files, uint32_t process, mojo::PendingReceiver<mojom::RecorderHost> receiver) {
        if (*files) (*files)->Bind(process, std::move(receiver));
      },
      base::Unretained(&files_), process, std::move(receiver)));
}

void Recording::Finish() {
  if (!thread_.IsRunning()) return;
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce([](std::unique_ptr<Files>* files) { files->reset(); }, base::Unretained(&files_)));
  thread_.Stop();
}

}  // namespace c1
