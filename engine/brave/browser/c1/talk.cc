#include "brave/browser/c1/talk.h"

#include <algorithm>
#include <optional>
#include <string_view>

#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/memory/ref_counted.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "base/values.h"
#include "build/build_config.h"

#if BUILDFLAG(IS_WIN)
#include <windows.h>

#include "base/command_line.h"
#include "base/process/launch.h"
#include "base/process/process.h"
#include "base/win/scoped_handle.h"
#endif

namespace c1 {
namespace {

constexpr base::TimeDelta kPatience = base::Seconds(20);
constexpr size_t kKept = 8 << 20;      // Bytes of lines. The oldest go first.
constexpr size_t kLongest = 4 << 20;   // Of one line
constexpr char kMissing[] = "connect.json beside the page names no agent. Build service/ and copy the page again";

// The words of the program, or nothing.
std::vector<std::string> WordsIn(const base::FilePath& instructions) {
  constexpr size_t kMost = 64 * 1024;
  std::string json;
  if (!base::ReadFileToStringWithMaxSize(instructions, &json, kMost)) return {};
  const std::optional<base::DictValue> all = base::JSONReader::ReadDict(json, base::JSON_PARSE_RFC);
  const base::DictValue* talk = all ? all->FindDict("talk") : nullptr;
  const std::string* program = talk ? talk->FindString("program") : nullptr;
  // With its whole path: otherwise Windows would look for it in places where others can put one.
  if (!program || !base::FilePath::FromUTF8Unsafe(*program).IsAbsolute()) return {};
  std::vector<std::string> words = {*program};
  if (const base::ListValue* arguments = talk->FindList("arguments")) {
    for (const base::Value& word : *arguments) {
      if (!word.is_string()) return {};
      words.push_back(word.GetString());
    }
  }
  return words;
}

using Took = base::RepeatingCallback<void(std::vector<std::string>)>;
using Over = base::OnceCallback<void(std::string)>;

}  // namespace

#if BUILDFLAG(IS_WIN)
namespace {

// The ends of the two pipes that are ours. A thread waits at one, a sequence writes into the other; whoever is last closes them.
class Pipes : public base::RefCountedThreadSafe<Pipes> {
 public:
  Pipes(base::win::ScopedHandle input, base::win::ScopedHandle output) : input_(std::move(input)), output_(std::move(output)) {}
  // False when the program has closed its end.
  bool Write(std::string_view text) {
    while (!text.empty()) {
      DWORD written = 0;
      if (!WriteFile(input_.Get(), text.data(), static_cast<DWORD>(text.size()), &written, nullptr)) return false;
      text.remove_prefix(written);
    }
    return true;
  }
  size_t Read(base::span<char> to) {
    DWORD read = 0;
    return ReadFile(output_.Get(), to.data(), static_cast<DWORD>(to.size()), &read, nullptr) ? read : 0;
  }

 private:
  friend class base::RefCountedThreadSafe<Pipes>;
  ~Pipes() = default;
  const base::win::ScopedHandle input_, output_;
};

// A pipe of which the program gets one end and we the other.
bool MakePipe(bool is_input, base::win::ScopedHandle* ours, base::win::ScopedHandle* theirs) {
  HANDLE read = nullptr, write = nullptr;
  if (!CreatePipe(&read, &write, nullptr, 0)) return false;
  ours->Set(is_input ? write : read);
  theirs->Set(is_input ? read : write);
  return SetHandleInformation(theirs->Get(), HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
}

void ReadLines(scoped_refptr<Pipes> pipes, scoped_refptr<base::SequencedTaskRunner> ui, Took took, Over over) {
  std::string held;
  std::vector<char> piece(64 * 1024);
  while (const size_t size = pipes->Read(piece)) {
    held.append(piece.data(), size);
    std::vector<std::string> lines;
    size_t from = 0;
    for (size_t end; (end = held.find('\n', from)) != held.npos; from = end + 1) {
      // JSON only takes UTF-8, and the page gets these lines inside of JSON.
      std::string line = held.substr(from, end - from);
      if (!line.empty() && base::IsStringUTF8(line)) lines.push_back(std::move(line));
    }
    held.erase(0, from);
    if (held.size() > kLongest) break;
    if (!lines.empty()) ui->PostTask(FROM_HERE, base::BindOnce(took, std::move(lines)));
  }
  ui->PostTask(FROM_HERE, base::BindOnce(std::move(over), "The agent has ended. The next question starts it again, as a new conversation"));
}

}  // namespace

class Talk::Program {
 public:
  Program(const base::FilePath& instructions, Took took, Over over)
      : writer_(base::ThreadPool::CreateSequencedTaskRunner({base::MayBlock(), base::TaskPriority::USER_VISIBLE, base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN})),
        state_(base::MakeRefCounted<State>()) {
    writer_->PostTask(FROM_HERE, base::BindOnce(&Start, state_, instructions, base::SequencedTaskRunner::GetCurrentDefault(), std::move(took), std::move(over)));
  }
  // Its input ends, and with the last handle of the job everything it has started.
  ~Program() {
    writer_->PostTask(FROM_HERE, base::BindOnce([](scoped_refptr<State> state) {
      state->pipes.reset();
      state->job.Close();
    }, state_));
  }
  void Say(std::string line) {
    writer_->PostTask(FROM_HERE, base::BindOnce([](scoped_refptr<State> state, const std::string& line) {
      if (state->pipes) state->pipes->Write(line);
    }, state_, std::move(line)));
  }

 private:
  // Only used by the writing sequence.
  struct State : base::RefCountedThreadSafe<State> {
    scoped_refptr<Pipes> pipes;
    base::win::ScopedHandle job;

   private:
    friend class base::RefCountedThreadSafe<State>;
    ~State() = default;
  };
  static void Start(scoped_refptr<State> state, const base::FilePath& instructions, scoped_refptr<base::SequencedTaskRunner> ui, Took took, Over over) {
    const auto fail = [&](const char* why) { ui->PostTask(FROM_HERE, base::BindOnce(std::move(over), why)); };
    const std::vector<std::string> words = WordsIn(instructions);
    if (words.empty()) return fail(kMissing);
    base::win::ScopedHandle input, output, their_input, their_output;
    if (!MakePipe(/*is_input=*/true, &input, &their_input) || !MakePipe(/*is_input=*/false, &output, &their_output)) return fail("Windows gave no pipe for the agent");
    state->job.Set(CreateJobObject(nullptr, nullptr));
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!state->job.is_valid() || !SetInformationJobObject(state->job.Get(), JobObjectExtendedLimitInformation, &limits, sizeof(limits))) return fail("Windows gave no job for the agent");
    std::vector<std::wstring> quoted;
    for (const std::string& word : words) quoted.push_back(base::CommandLine::QuoteForCommandLineToArgvW(base::UTF8ToWide(word)));
    base::LaunchOptions options;
    options.start_hidden = true;
    options.job_handle = state->job.Get();
    options.stdin_handle = their_input.Get();
    options.stdout_handle = options.stderr_handle = their_output.Get();
    options.handles_to_inherit = {their_input.Get(), their_output.Get()};
    if (!base::LaunchProcess(base::JoinString(quoted, L" "), options).IsValid()) return fail("The agent did not start");
    state->pipes = base::MakeRefCounted<Pipes>(std::move(input), std::move(output));
    base::ThreadPool::PostTask(FROM_HERE, {base::MayBlock(), base::TaskPriority::USER_VISIBLE, base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
        base::BindOnce(&ReadLines, state->pipes, std::move(ui), std::move(took), std::move(over)));
  }

  const scoped_refptr<base::SequencedTaskRunner> writer_;
  const scoped_refptr<State> state_;
};
#else
class Talk::Program {
 public:
  Program(const base::FilePath&, Took, Over over) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(FROM_HERE, base::BindOnce(std::move(over), "The agent inside runs only on Windows so far"));
  }
  void Say(std::string) {}
};
#endif

// static
Talk& Talk::Get() {
  static base::NoDestructor<Talk> talk;
  return *talk;
}
Talk::Talk() = default;
Talk::~Talk() = default;

void Talk::Say(std::string line, const base::FilePath& interface_folder) {
  if (!program_) {
    const uint64_t run = ++run_;
    why_.clear();
    // This object lives as long as the browser.
    program_ = std::make_unique<Program>(interface_folder.AppendASCII("connect.json"),
        base::BindRepeating(&Talk::Take, base::Unretained(this), run), base::BindOnce(&Talk::Ended, base::Unretained(this), run));
  }
  line += '\n';
  program_->Say(std::move(line));
}

void Talk::Take(uint64_t run, std::vector<std::string> lines) {
  if (run != run_) return;
  for (std::string& line : lines) {
    size_ += line.size();
    lines_.push_back(std::move(line));
  }
  while (size_ > kKept && lines_.size() > 1) {
    size_ -= lines_.front().size();
    lines_.pop_front();
    first_++;
  }
  Tell();
}
void Talk::Ended(uint64_t run, std::string why) {
  if (run != run_) return;
  program_.reset();
  why_ = std::move(why);
  Tell();
}

void Talk::Hear(uint64_t from, Heard heard) {
  const uint64_t next = first_ + lines_.size();
  // A page that knows more lines than there are belongs to an earlier browser. It begins anew.
  if (from != next) return std::move(heard).Run(Since(from > next ? 0 : from));
  waiting_.emplace_back(from, std::move(heard));
  // All of them are answered, and ask again.
  if (!patience_.IsRunning()) patience_.Start(FROM_HERE, kPatience, base::BindRepeating(&Talk::Tell, base::Unretained(this)));
}
void Talk::Tell() {
  patience_.Stop();
  for (auto& [from, heard] : std::exchange(waiting_, {})) std::move(heard).Run(Since(from));
}
std::string Talk::Since(uint64_t from) const {
  base::ListValue lines;
  for (uint64_t at = std::max(from, first_); at < first_ + lines_.size(); at++) lines.Append(lines_[static_cast<size_t>(at - first_)]);
  base::DictValue all;
  all.Set("from", static_cast<double>(std::max(from, first_)));
  all.Set("next", static_cast<double>(first_ + lines_.size()));
  all.Set("runs", !!program_);
  all.Set("why", why_);
  all.Set("lines", std::move(lines));
  return base::WriteJson(all).value_or("{}");
}

}  // namespace c1
