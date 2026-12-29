#include "brave/browser/c1/recording.h"

#include <map>
#include <optional>
#include <set>
#include <string>
#include <utility>
#include <vector>

#include "base/command_line.h"
#include "base/containers/span.h"
#include "base/files/file.h"
#include "base/files/file_enumerator.h"
#include "base/files/file_util.h"
#include "base/files/important_file_writer.h"
#include "base/functional/bind.h"
#include "base/logging.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/unsafe_shared_memory_region.h"
#include "base/path_service.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_split.h"
#include "base/strings/stringprintf.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/bind_post_task.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "brave/browser/c1/ending.h"
#include "brave/browser/c1/settings.h"
#include "brave/components/c1/kept_sessions.h"
#include "brave/components/c1/record_format.h"
#include "brave/components/c1/switches.h"
#include "brave/components/c1/tapes.h"
#include "brave/components/c1/telemetry_ring.h"
#include "brave/content/browser/c1_cookie_hook.h"
#include "chrome/common/chrome_paths.h"
#include "content/public/browser/browser_context.h"
#include "content/public/browser/browser_task_traits.h"
#include "content/public/browser/browser_thread.h"
#include "content/public/browser/child_process_security_policy.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/render_process_host.h"
#include "mojo/public/cpp/bindings/clone_traits.h"
#include "mojo/public/cpp/bindings/receiver.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "net/cookies/canonical_cookie.h"
#include "net/cookies/cookie_access_result.h"
#include "services/network/public/mojom/cookie_access_observer.mojom.h"

namespace c1 {
namespace {

// In the folder of a session: it stays when the browser closes. The text says why.
constexpr char kKeepMark[] = "keep", kAutomatic[] = "automatic";
// In the folder of those that stayed: the names of the parts that did so without anybody having asked. Only these are ever removed.
constexpr char kAutomaticParts[] = "automatic.txt";
constexpr base::FilePath::CharType kPartNames[] = FILE_PATH_LITERAL("c1-????????-??????-???-?????.c1rec");

// Removes the oldest of the sessions that were kept automatically, until `parts`, which are all of them, take less than `most`.
void MakeRoom(const base::FilePath& kept, std::map<std::string, uint64_t> parts, uint64_t most) {
  for (const std::string& name : PartsToDrop(parts, most)) {
    if (base::DeleteFile(kept.AppendASCII(name))) parts.erase(name);
  }
  std::string names;
  for (const auto& [name, size] : parts) names += name + "\n";
  base::ImportantFileWriter::WriteFileAtomically(kept.AppendASCII(kAutomaticParts), names);
}
// Those that are still there. The file is only a list of names, and a name that is not ours means nothing.
std::map<std::string, uint64_t> AutomaticParts(const base::FilePath& kept) {
  constexpr size_t kLongest = 4 << 20;
  std::string names;
  std::map<std::string, uint64_t> parts;
  if (!base::ReadFileToStringWithMaxSize(kept.AppendASCII(kAutomaticParts), &names, kLongest)) return parts;
  const std::vector<std::string> listed = base::SplitString(names, "\r\n", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY);
  const std::set<std::string> known(listed.begin(), listed.end());
  base::FileEnumerator files(kept, false, base::FileEnumerator::FILES, kPartNames);
  for (base::FilePath f = files.Next(); !f.empty(); f = files.Next()) {
    const std::string name = f.BaseName().MaybeAsASCII();
    if (known.contains(name)) parts[name] = static_cast<uint64_t>(files.GetInfo().GetSize());
  }
  return parts;
}

// The end of a session: its parts are removed, or moved to "C1 recordings" when they are to be kept. Touches only files with our own name
// pattern.
void Settle(const base::FilePath& session) {
  const base::FilePath mark = session.AppendASCII(kKeepMark), kept = session.DirName().AppendASCII("C1 recordings");
  std::string why;
  const bool keep = base::ReadFileToString(mark, &why) && base::CreateDirectory(kept), automatic = keep && why == kAutomatic;
  std::map<std::string, uint64_t> parts;
  if (automatic) {
    parts = AutomaticParts(kept);
    base::FileEnumerator files(session, false, base::FileEnumerator::FILES, kPartNames);
    for (base::FilePath f = files.Next(); !f.empty(); f = files.Next()) parts[f.BaseName().MaybeAsASCII()] = static_cast<uint64_t>(files.GetInfo().GetSize());
  }
  bool all = true;
  base::FileEnumerator files(session, false, base::FileEnumerator::FILES, kPartNames);
  for (base::FilePath f = files.Next(); !f.empty(); f = files.Next()) {
    all &= keep ? base::Move(f, kept.Append(f.BaseName())) : base::DeleteFile(f);
  }
  if (all) base::DeleteFile(mark);
  if (automatic) MakeRoom(kept, std::move(parts), uint64_t{static_cast<uint32_t>(Settings::Get().now().kept_mb)} << 20);
}

// What the network service decided about each cookie, by script or by server. Reading is left out: it happens with every request.
void OnCookies(content::RenderFrameHost& frame, const network::mojom::CookieAccessDetails& details) {
  constexpr size_t kLongestLine = 8192;  // More than a browser stores. A page can hand in a line of any length.
  Recording* recording = Recording::Get();
  if (!recording || details.type != network::mojom::CookieAccessDetails::Type::kChange || !Recording::May(frame.GetBrowserContext())) return;
  const uint64_t window = frame.GetBrowserContext()->IsOffTheRecord() ? 8 : 0;
  for (const auto& item : details.cookie_list) {
    const net::CookieInclusionStatus& status = item->access_result.status;
    BrowserRecord record((base::TimeTicks::Now() - base::TimeTicks()).InNanoseconds());
    record.U64(Id::kResult, status.IsInclude()).Latin1(Id::kReason, status.GetDebugString());
    if (item->cookie_or_line->is_cookie()) {
      const net::CanonicalCookie& cookie = item->cookie_or_line->get_cookie();
      record.Utf16(Id::kName, base::UTF8ToUTF16(cookie.Name())).Utf16(Id::kValue, base::UTF8ToUTF16(cookie.Value()))
          .Utf16(Id::kDomain, base::UTF8ToUTF16(cookie.Domain())).Utf16(Id::kPath, base::UTF8ToUTF16(cookie.Path()))
          .U64(Id::kFlags, (cookie.SecureAttribute() ? 1 : 0) | (cookie.IsHttpOnly() ? 2 : 0) | (cookie.IsPartitioned() ? 4 : 0) | window);
      if (cookie.IsPersistent()) record.F64(Id::kExpires, cookie.ExpiryDate().InMillisecondsFSinceUnixEpoch());
    } else {
      const std::string& line = item->cookie_or_line->get_cookie_string();
      record.Utf16(Id::kSource, base::UTF8ToUTF16(std::string_view(line).substr(0, kLongestLine))).U64(Id::kTotal, line.size());
      if (window) record.U64(Id::kFlags, window);
    }
    record.Utf16(Id::kUrl, base::UTF8ToUTF16(details.url.possibly_invalid_spec()));
    // Pages, frames and moves to an address have no such id without a debugging interface. The network service puts its own number there.
    // Without either, a script wrote the cookie.
    const std::string id = details.devtools_request_id.value_or("");
    uint64_t number;
    if (id.starts_with(kOwnRequest) && base::StringToUint64(std::string_view(id).substr(kOwnRequest.size()), &number)) record.U64(Id::kTask, number);
    else if (!id.empty()) record.Latin1(Id::kRequest, id);
    recording->Add(static_cast<uint32_t>(frame.GetProcess()->GetDeprecatedID()), static_cast<uint32_t>(Kind::kCookieOutcome), record.Take());
  }
}

// The file whose answers pages are given, or why there is none.
struct Replay {
  Tapes tapes;
  std::string problem;
};
Replay LoadReplay(const base::CommandLine& command) {
  constexpr int64_t kLargest = int64_t{1} << 30;
  Replay replay;
  // Recorded answers must not reach a server: that would be a new visit that claims to be the old one.
  if (command.GetSwitchValueASCII(kResolverSwitch) != kNoServers) {
    replay.problem = std::string("this browser can reach servers; start it with --") + kResolverSwitch + "=\"" + kNoServers + "\"";
    return replay;
  }
  const base::FilePath path = command.GetSwitchValuePath(kReplaySwitch);
  const std::optional<int64_t> size = base::GetFileSize(path);
  std::optional<std::vector<uint8_t>> bytes;
  if (size && *size <= kLargest) bytes = base::ReadFileToBytes(path);
  if (!bytes) replay.problem = "the tape cannot be read";
  else if (!replay.tapes.Load(std::move(*bytes))) replay.problem = "the tape is damaged";
  return replay;
}

}  // namespace

class Recording::Files {
 public:
  // One file, or with a `part` size a folder of parts, of which about `keep` bytes stay.
  Files(Recording* owner, base::FilePath path, uint64_t part, uint64_t keep)
      : owner_(owner), path_(std::move(path)), part_(part), keep_(keep) {
    Open();
    if (owner->replaying()) StartReplay();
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

  void Add(uint32_t process, uint32_t kind, const std::vector<uint8_t>& record) { AppendToFile(out_, process, kind, record); }

  void SetStops(std::vector<mojom::StopPtr> stops) {
    stops_ = std::move(stops);
    for (auto& [process, source] : sources_) if (source->control) source->control->SetStops(mojo::Clone(stops_));
  }
  // Null when it is gone or does not listen yet.
  mojom::PageControl* ControlOf(uint32_t process) {
    auto it = sources_.find(process);
    return it != sources_.end() && it->second->control ? it->second->control.get() : nullptr;
  }

  void WriteOut(base::OnceCallback<void(Written)> done) {
    Question question{.until = base::TimeTicks::Now() + kPatience, .done = std::move(done)};
    for (const auto& [process, source] : sources_) question.places[process] = source->reader ? source->reader->begun() : 0;
    questions_.push_back(std::move(question));
    Drain();
  }

 private:
  // Somebody who waits until what was begun before is in the file.
  struct Question {
    base::TimeTicks until;
    base::OnceCallback<void(Written)> done;
    std::map<uint32_t, uint64_t> places;  // Process -> how far its ring has to be read.
  };
  static constexpr base::TimeDelta kPatience = base::Seconds(1);

  struct Source : mojom::RecorderHost {
    Source(Files* files, uint32_t process, mojo::PendingReceiver<mojom::RecorderHost> receiver)
        : files(files), process(process), receiver(this, std::move(receiver)) {
      this->receiver.set_disconnect_handler(base::BindOnce(&Files::End, base::Unretained(files), process));
    }
    void AddRing(base::UnsafeSharedMemoryRegion ring) override {
      constexpr size_t kBytes = sizeof(RingHeader) + kRingCapacity;
      if (reader || !ring.IsValid() || ring.GetSize() < kBytes) return;
      mapping = ring.Map();
      if (mapping.IsValid()) reader.emplace(mapping.data(), kRingCapacity);
    }
    void SetControl(mojo::PendingRemote<mojom::PageControl> page) override {
      if (control || !page) return;
      control.Bind(std::move(page));
      if (!files->stops_.empty()) control->SetStops(mojo::Clone(files->stops_));
    }
    void TakeTape(const std::string& address, bool worker, const std::string& path, TakeTapeCallback callback) override {
      std::optional<Tapes::Taken> taken = files->tapes_.Take(worker, address, path);
      if (!taken) return std::move(callback).Run(std::nullopt, std::nullopt, 0, false);
      std::optional<mojo_base::BigBuffer> order;
      if (!taken->order.empty()) order.emplace(taken->order);
      std::move(callback).Run(mojo_base::BigBuffer(taken->answers), std::move(order), taken->number, taken->similar);
    }
    void TakeScripts(const std::string& address, bool worker, const std::string& path, TakeScriptsCallback callback) override {
      std::optional<Tapes::Taken> taken = files->tapes_.TakeScripts(worker, address, path);
      std::move(callback).Run(taken ? std::make_optional<mojo_base::BigBuffer>(taken->answers) : std::nullopt);
    }
    void TakeSockets(const std::string& address, bool worker, const std::string& path, TakeSocketsCallback callback) override {
      std::optional<Tapes::Taken> taken = files->tapes_.TakeSockets(worker, address, path);
      std::move(callback).Run(taken ? std::make_optional<mojo_base::BigBuffer>(taken->answers) : std::nullopt);
    }
    void GetStops(GetStopsCallback callback) override { std::move(callback).Run(mojo::Clone(files->stops_)); }
    const raw_ptr<Files> files;
    const uint32_t process;
    mojo::Receiver<mojom::RecorderHost> receiver;
    mojo::Remote<mojom::PageControl> control;
    base::WritableSharedMemoryMapping mapping;
    std::optional<RingReader> reader;
    bool corrupt = false;
  };

  // Without a tape nothing is replayed, and the recording says so.
  void StartReplay() {
    Replay replay = LoadReplay(*base::CommandLine::ForCurrentProcess());
    if (replay.problem.empty()) {
      tapes_ = std::move(replay.tapes);
      return;
    }
    LOG(ERROR) << "C1 replay not started: " << replay.problem;
    AppendToFile(out_, 0, static_cast<uint32_t>(Kind::kDivergence), BrowserRecord((base::TimeTicks::Now() - base::TimeTicks()).InNanoseconds())
        .Latin1(Id::kReason, replay.problem).Take());
  }

  void Drain() {
    for (auto& [process, source] : sources_) Read(*source);
    Flush();
    std::erase_if(questions_, [&](Question& question) {
      std::optional<Written> written = AnswerTo(question);
      if (!written) return false;
      std::move(question.done).Run(std::move(*written));
      return true;
    });
  }

  // Nothing as long as a record is missing that can still come.
  std::optional<Written> AnswerTo(const Question& question) const {
    const bool is_late = base::TimeTicks::Now() >= question.until;
    Written written{.failed = !file_.IsValid()};
    for (const auto& [process, place] : question.places) {
      const auto it = sources_.find(process);
      if (it == sources_.end()) {
        written.processes.push_back({process, "ended", 0, 0});
        continue;
      }
      const Source& source = *it->second;
      const bool is_whole = !source.reader || source.reader->HasRead(place);
      if (!is_whole && !source.corrupt && !is_late) return std::nullopt;
      const uint64_t lost = source.reader ? source.reader->dropped() : 0, counting = source.reader ? source.reader->counting() : 0;
      written.processes.push_back({process, source.corrupt ? "damaged" : is_whole ? "whole" : "stopped", lost, counting});
    }
    return written;
  }

  void Read(Source& source) {
    if (!source.reader || source.corrupt) return;
    uint32_t kind;
    // At most one ring's worth a turn, so a process that never stops writing cannot hold up the others.
    for (uint64_t bytes = 0; bytes < kRingCapacity; bytes += RecordBytes(record_.size())) {
      const ReadResult result = source.reader->Read(kind, record_);
      if (result == ReadResult::kEmpty) return;
      Envelope envelope;
      if (result == ReadResult::kCorrupt || !ParseRecord(record_, envelope, fields_) || !(source.process == kNetworkProcess ? NetworkMayWrite(static_cast<Kind>(kind), envelope) : PageMayWrite(static_cast<Kind>(kind), envelope))) {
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
      AppendToFile(out_, process, static_cast<uint32_t>(Kind::kRingEnd), RingEndRecord(now, source.reader->dropped(), !source.corrupt, source.reader->counting()));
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
    written_ += out_.size();
    out_.clear();
    if (file_.IsValid()) {
      base::AutoLock lock(owner_->parts_lock_);
      owner_->parts_.back().size = written_;
    }
    // `out_` only ever holds whole records, so a part never ends inside one.
    if (part_ && file_.IsValid() && written_ >= part_) Open();
  }

  void Open() {
    base::FilePath name = path_;
    if (part_) {
      if (!number_) {
        base::CreateDirectory(path_);
        base::Time::Exploded t;
        base::Time::Now().UTCExplode(&t);
        started_ = base::StringPrintf("%04d%02d%02d-%02d%02d%02d-%03d", t.year, t.month, t.day_of_month, t.hour, t.minute, t.second, t.millisecond);
      }
      name = path_.AppendASCII(base::StringPrintf("c1-%s-%05u.c1rec", started_.c_str(), ++number_));
    }
    // Never overwrites: an existing recording is someone's evidence.
    file_ = base::File(name, base::File::FLAG_CREATE | base::File::FLAG_WRITE | base::File::FLAG_WIN_SHARE_DELETE);
    if (!file_.IsValid()) LOG(ERROR) << "C1 recording not started: " << base::File::ErrorToString(file_.error_details());
    // Records carry a clock that starts with the computer; this ties it to the date.
    const base::TimeTicks now = base::TimeTicks::Now();
    out_.assign(std::begin(kFileMagic), std::end(kFileMagic));
    AppendToFile(out_, 0, static_cast<uint32_t>(Kind::kPartBegin), BrowserRecord((now - base::TimeTicks()).InNanoseconds())
        .F64(Id::kValue, base::Time::Now().InMillisecondsFSinceUnixEpoch()).U64(Id::kCount, number_).Take());
    if (file_.IsValid() && !file_.WriteAtCurrentPosAndCheck(out_)) file_.Close();
    written_ = out_.size();
    out_.clear();
    if (file_.IsValid()) {
      base::AutoLock lock(owner_->parts_lock_);
      owner_->parts_.push_back({part_ ? number_ : 1, name, written_});
    }
    if (part_) Trim(name);
  }

  // Only files with our own name pattern are touched. The names sort by age.
  void Trim(const base::FilePath& current) {
    std::map<base::FilePath, uint64_t> parts;
    uint64_t total = 0;
    base::FileEnumerator files(path_, false, base::FileEnumerator::FILES, kPartNames);
    for (base::FilePath f = files.Next(); !f.empty(); f = files.Next()) total += parts[f] = static_cast<uint64_t>(files.GetInfo().GetSize());
    for (const auto& [file, size] : parts) {
      if (total + part_ <= keep_ || file == current) break;
      if (!base::DeleteFile(file)) continue;
      total -= size;
      base::AutoLock lock(owner_->parts_lock_);
      std::erase_if(owner_->parts_, [&](const Part& p) { return p.path == file; });
    }
  }

  const raw_ptr<Recording> owner_;
  const base::FilePath path_;
  const uint64_t part_, keep_;
  std::string started_;
  uint32_t number_ = 0;
  uint64_t written_ = 0;
  base::File file_;
  std::vector<mojom::StopPtr> stops_;
  Tapes tapes_;
  std::map<uint32_t, std::unique_ptr<Source>> sources_;
  std::vector<Question> questions_;
  std::vector<uint8_t> out_, record_;
  std::vector<Field> fields_;
  base::RepeatingTimer timer_;
};

// static
Recording* Recording::started_ = nullptr;

// static
Recording* Recording::Get() {
  static base::NoDestructor<std::unique_ptr<Recording, void (*)(Recording*)>> recording([] {
    const base::CommandLine& command = *base::CommandLine::ForCurrentProcess();
    const base::FilePath file = command.GetSwitchValuePath(kRecordSwitch), folder = command.GetSwitchValuePath(kRecordFolderSwitch);
    Recording* made = nullptr;
    base::FilePath profile;
    if (!file.empty()) {
      made = new Recording(file, false);
    } else if (!folder.empty()) {
      made = new Recording(folder, true);
    } else if (!command.HasSwitch(kNoRecordSwitch) && base::PathService::Get(chrome::DIR_USER_DATA, &profile)) {
      const base::FilePath session = profile.AppendASCII("C1 session");
      made = new Recording(session, true, session);
    }
    started_ = made;
    return std::unique_ptr<Recording, void (*)(Recording*)>(made, [](Recording* r) { delete r; });
  }());
  return recording->get();
}

Recording::Recording(base::FilePath path, bool folder, base::FilePath session_folder) : path_(path), session_folder_(std::move(session_folder)), replaying_(base::CommandLine::ForCurrentProcess()->HasSwitch(kReplaySwitch)),
      automatic_(!session_folder_.empty() && Settings::Get().now().keep) {
  auto megabytes = [&](const char* name, uint64_t usual) {
    uint64_t n;
    const std::string text = base::CommandLine::ForCurrentProcess()->GetSwitchValueASCII(name);
    return (base::StringToUint64(text, &n) && n && n < (1 << 20) ? n : usual) << 20;
  };
  const bool session = !session_folder_.empty();
  const uint64_t part = folder ? megabytes(kPartMegabytesSwitch, session ? 64 : 128) : 0, keep = megabytes(kKeepMegabytesSwitch, session ? static_cast<uint32_t>(Settings::Get().now().session_mb) : 4096);
  // Without a task environment for timers and pipes the thread would be useless, so ask for an IO-capable one.
  thread_.StartWithOptions(base::Thread::Options(base::MessagePumpType::IO, 0));
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](Recording* owner, base::FilePath path, uint64_t part, uint64_t keep) {
        if (!owner->session_folder_.empty()) Settle(owner->session_folder_);  // Left by a browser that did not close normally.
        // On disk from the beginning, so that it also holds when the browser crashes.
        if (owner->automatic_ && base::CreateDirectory(owner->session_folder_)) base::WriteFile(owner->session_folder_.AppendASCII(kKeepMark), std::string_view(kAutomatic));
        owner->files_ = std::make_unique<Files>(owner, std::move(path), part, keep);
      },
      base::Unretained(this), std::move(path), part, keep));
  g_cookie_hook = &OnCookies;
}

Recording::~Recording() = default;

bool Recording::May(content::BrowserContext* context) {
  return Settings::Get().now().private_windows || (context && !context->IsOffTheRecord());
}

void Recording::TellPage(content::BrowserContext* context, base::CommandLine* command) {
  if (context && context->IsOffTheRecord()) command->AppendSwitchASCII(kRecordSwitch, kPrivateWindow);
  else command->AppendSwitch(kRecordSwitch);
  if (const std::string sites = Settings::Get().EveryCallOf(); !sites.empty()) command->AppendSwitchASCII(kRecordAllSwitch, sites);
}

std::vector<Recording::Part> Recording::parts() const {
  base::AutoLock lock(parts_lock_);
  return parts_;
}

void Recording::WriteOut(base::OnceCallback<void(Written)> done) {
  if (!thread_.IsRunning()) return std::move(done).Run({.failed = true});
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](std::unique_ptr<Files>* files, base::OnceCallback<void(Written)> done) {
        if (*files) (*files)->WriteOut(std::move(done));
        else std::move(done).Run({.failed = true});
      },
      base::Unretained(&files_), base::BindPostTaskToCurrentDefault(std::move(done))));
}

void Recording::Bind(uint32_t process, mojo::PendingReceiver<mojom::RecorderHost> receiver) {
  if (!thread_.IsRunning()) return;
  // The browser's own pages, above all the one that shows this recording, would fill it with themselves.
  if (process != kNetworkProcess && content::ChildProcessSecurityPolicy::GetInstance()->HasWebUIBindings(content::ChildProcessId(static_cast<int32_t>(process)))) return;
  if (process != kNetworkProcess) {
    // This is called on the thread that receives messages.
    content::GetUIThreadTaskRunner({})->PostTask(FROM_HERE, base::BindOnce([](int32_t id) {
      if (content::RenderProcessHost* host = content::RenderProcessHost::FromID(id)) WatchEnding(host);
    }, static_cast<int32_t>(process)));
  }
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](std::unique_ptr<Files>* files, uint32_t process, mojo::PendingReceiver<mojom::RecorderHost> receiver) {
        if (*files) (*files)->Bind(process, std::move(receiver));
      },
      base::Unretained(&files_), process, std::move(receiver)));
}

void Recording::Add(uint32_t process, uint32_t kind, std::vector<uint8_t> record) {
  if (!thread_.IsRunning()) return;
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](std::unique_ptr<Files>* files, uint32_t process, uint32_t kind, std::vector<uint8_t> record) {
        if (*files) (*files)->Add(process, kind, record);
      },
      base::Unretained(&files_), process, kind, std::move(record)));
}

void Recording::SetStops(std::vector<mojom::StopPtr> stops) {
  if (!thread_.IsRunning()) return;
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](std::unique_ptr<Files>* files, std::vector<mojom::StopPtr> stops) {
        if (*files) (*files)->SetStops(std::move(stops));
      },
      base::Unretained(&files_), std::move(stops)));
}

void Recording::Continue(uint32_t process, bool step) {
  if (!thread_.IsRunning()) return;
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](std::unique_ptr<Files>* files, uint32_t process, bool step) {
        if (mojom::PageControl* control = *files ? (*files)->ControlOf(process) : nullptr) control->Continue(step);
      },
      base::Unretained(&files_), process, step));
}

void Recording::Look(uint32_t process, uint32_t id, uint32_t frame, const std::string& name, const std::vector<std::string>& path) {
  if (!thread_.IsRunning()) return;
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](std::unique_ptr<Files>* files, uint32_t process, uint32_t id, uint32_t frame, const std::string& name, const std::vector<std::string>& path) {
        if (mojom::PageControl* control = *files ? (*files)->ControlOf(process) : nullptr) control->Look(id, frame, name, path);
      },
      base::Unretained(&files_), process, id, frame, name, path));
}

void Recording::Keep() {
  if (session_folder_.empty() || kept_ || !thread_.IsRunning()) return;
  kept_ = true;
  // On disk, so that it also holds when the browser crashes.
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](base::FilePath mark) { base::WriteFile(mark, std::string_view()); }, session_folder_.AppendASCII(kKeepMark)));
}

// static
void Recording::Finish() {
  if (started_) started_->Close();
}

void Recording::Close() {
  if (!thread_.IsRunning()) return;
  thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
      [](Recording* owner) {
        owner->files_.reset();
        if (!owner->session_folder_.empty()) Settle(owner->session_folder_);
      },
      base::Unretained(this)));
  thread_.Stop();
}

}  // namespace c1
