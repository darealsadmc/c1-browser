#include "brave/browser/c1/connect.h"

#include <algorithm>
#include <cstdint>
#include <utility>
#include <vector>

#include "base/command_line.h"
#include "base/files/file.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/process/launch.h"
#include "base/strings/strcat.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_split.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "base/timer/elapsed_timer.h"
#include "build/build_config.h"

#if BUILDFLAG(IS_WIN)
#include <windows.h>

#include "base/process/process.h"
#include "base/win/scoped_handle.h"
#endif

namespace c1 {
namespace {

constexpr base::TimeDelta kLongest = base::Seconds(60);
constexpr size_t kMostText = 4000;
constexpr int64_t kMostOutput = 1 << 20;  // Read of what a replay said. Only its beginning is shown.

struct Outcome {
  bool ok = false;
  std::string text;
};

#if BUILDFLAG(IS_WIN)
// base::CommandLine would put everything that looks like a switch first, which is another command to our tools.
std::wstring Quoted(const std::vector<std::string>& words) {
  std::vector<std::wstring> quoted;
  for (const std::string& word : words) quoted.push_back(base::CommandLine::QuoteForCommandLineToArgvW(base::UTF8ToWide(word)));
  return base::JoinString(quoted, L" ");
}

// Without a window, and with an end: a program that hangs is ended together with those it started.
bool RunProgram(const std::vector<std::string>& words, std::string* text) {
  const base::win::ScopedHandle job(CreateJobObject(nullptr, nullptr));
  base::LaunchOptions options;
  options.start_hidden = true;
  options.job_handle = job.Get();
  const base::ElapsedTimer timer;
  int code = -1;
  const bool ended = base::GetAppOutputWithExitCodeAndTimeout(Quoted(words), /*include_stderr=*/true, text, &code, kLongest, options);
  if (!ended && timer.Elapsed() >= kLongest) {
    TerminateJobObject(job.Get(), 1);
    *text = "It took too long and was ended";
  }
  return ended && code == 0;
}

// For as long as it wants. It writes into a file and not to us: a pipe would break when this browser closes first, and the program with it.
bool RunUntilClosed(const std::vector<std::string>& words, std::string* text) {
  base::FilePath path;
  if (!base::CreateTemporaryFile(&path)) return false;
  base::File output(path, base::File::FLAG_CREATE_ALWAYS | base::File::FLAG_READ | base::File::FLAG_WRITE | base::File::FLAG_DELETE_ON_CLOSE | base::File::FLAG_WIN_SHARE_DELETE);
  const HANDLE handle = output.GetPlatformFile();
  if (!output.IsValid() || !SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) return false;
  base::LaunchOptions options;
  options.start_hidden = true;
  options.stdout_handle = options.stderr_handle = handle;
  options.handles_to_inherit = {handle};
  const base::Process process = base::LaunchProcess(Quoted(words), options);
  int code = -1;
  if (!process.IsValid() || !process.WaitForExit(&code)) return false;
  std::vector<uint8_t> bytes(static_cast<size_t>(std::clamp<int64_t>(output.GetLength(), 0, kMostOutput)));
  if (output.ReadAndCheck(0, bytes)) text->assign(bytes.begin(), bytes.end());
  return code == 0;
}
#else
bool RunProgram(const std::vector<std::string>& words, std::string* text) { return base::GetAppOutputAndError(words, text); }
bool RunUntilClosed(const std::vector<std::string>& words, std::string* text) { return RunProgram(words, text); }
#endif

Outcome Run(const base::FilePath& instructions, const std::vector<std::string>& what, bool until_closed) {
  constexpr size_t kMostInstructions = 64 * 1024;
  std::string json;
  if (!base::ReadFileToStringWithMaxSize(instructions, &json, kMostInstructions)) return {false, "connect.json is missing beside the C1 page"};
  const std::optional<base::DictValue> all = base::JSONReader::ReadDict(json, base::JSON_PARSE_RFC);
  const std::string* program = all ? all->FindString("program") : nullptr;
  // With its whole path: otherwise Windows would look for it in places where others can put one.
  if (!program || !base::FilePath::FromUTF8Unsafe(*program).IsAbsolute()) return {false, "connect.json names no program"};
  std::vector<std::string> words = {*program};
  if (const base::ListValue* arguments = all->FindList("arguments")) {
    for (const base::Value& word : *arguments) {
      if (!word.is_string()) return {false, "connect.json is damaged"};
      words.push_back(word.GetString());
    }
  }
  words.insert(words.end(), what.begin(), what.end());
  Outcome outcome;
  outcome.ok = until_closed ? RunUntilClosed(words, &outcome.text) : RunProgram(words, &outcome.text);
  // What a program says can be anything, and JSON only takes UTF-8.
  if (!base::IsStringUTF8(outcome.text)) outcome.text = base::UTF16ToUTF8(base::UTF8ToUTF16(outcome.text));
  outcome.text = std::string(base::TruncateUTF8ToByteSize(base::TrimWhitespaceASCII(outcome.text, base::TRIM_ALL), kMostText));
  if (outcome.text.empty() && !outcome.ok) outcome.text = "The program of connect.json did not run";
  return outcome;
}

bool IsRunning(const std::optional<base::DictValue>& state) { return state && state->FindBool("doing").value_or(false); }

// Three decimal numbers. StringToUint64 alone would also take "+1".
bool IsPlace(std::string_view place) {
  const auto numbers = base::SplitStringPiece(place, ":", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL);
  return numbers.size() == 3 && std::ranges::all_of(numbers, [](std::string_view number) {
           uint64_t n;
           return std::ranges::all_of(number, base::IsAsciiDigit<char>) && base::StringToUint64(number, &n);
         });
}

}  // namespace

// static
Connect& Connect::Get() {
  static base::NoDestructor<Connect> connect;
  return *connect;
}
Connect::Connect() = default;
Connect::~Connect() = default;

bool Connect::Ask(std::string_view what, const base::FilePath& interface_folder) {
  std::vector<std::string> words;
  if (what == "check") words = {"connect", "--check"};
  else if (what == "on") words = {"connect"};
  else if (what == "off") words = {"disconnect"};
  else return false;
  if (!IsRunning(state_)) Begin(state_, std::move(words), /*until_closed=*/false, interface_folder);
  return true;
}

bool Connect::Replay(std::string_view place, const base::FilePath& recording, const base::FilePath& interface_folder) {
  if (!IsPlace(place) || IsRunning(replay_)) return false;
  Begin(replay_, {"go", recording.AsUTF8Unsafe(), "--at", std::string(place)}, /*until_closed=*/true, interface_folder);
  return true;
}

void Connect::Begin(std::optional<base::DictValue>& state, std::vector<std::string> words, bool until_closed, const base::FilePath& interface_folder) {
  state = base::DictValue().Set("doing", true).Set("ok", false).Set("text", "");
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock(), base::WithBaseSyncPrimitives(), base::TaskPriority::USER_VISIBLE, base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&Run, interface_folder.AppendASCII("connect.json"), std::move(words), until_closed),
      base::BindOnce([](std::optional<base::DictValue>* state, Outcome outcome) {
        *state = base::DictValue().Set("doing", false).Set("ok", outcome.ok).Set("text", outcome.text);
      }, base::Unretained(&state)));  // Lives as long as the browser.
}

}  // namespace c1
