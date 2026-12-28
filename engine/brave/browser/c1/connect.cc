#include "brave/browser/c1/connect.h"

#include <utility>
#include <vector>

#include "base/command_line.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/process/launch.h"
#include "base/strings/strcat.h"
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

#if BUILDFLAG(IS_WIN)
// Without a window, and with an end: a program that hangs is ended together with those it started.
bool RunProgram(const std::vector<std::string>& words, std::string* text) {
  // base::CommandLine would put everything that looks like a switch first, which is another command to our tools.
  std::vector<std::wstring> quoted;
  for (const std::string& word : words) quoted.push_back(base::CommandLine::QuoteForCommandLineToArgvW(base::UTF8ToWide(word)));
  const base::win::ScopedHandle job(CreateJobObject(nullptr, nullptr));
  base::LaunchOptions options;
  options.start_hidden = true;
  options.job_handle = job.Get();
  const base::ElapsedTimer timer;
  int code = -1;
  const bool ended = base::GetAppOutputWithExitCodeAndTimeout(base::JoinString(quoted, L" "), /*include_stderr=*/true, text, &code, kLongest, options);
  if (!ended && timer.Elapsed() >= kLongest) {
    TerminateJobObject(job.Get(), 1);
    *text = "It took too long and was ended";
  }
  return ended && code == 0;
}
#else
bool RunProgram(const std::vector<std::string>& words, std::string* text) { return base::GetAppOutputAndError(words, text); }
#endif

}  // namespace

// static
Connect& Connect::Get() {
  static base::NoDestructor<Connect> connect;
  return *connect;
}
Connect::Connect() = default;
Connect::~Connect() = default;

bool Connect::Ask(std::string_view what, const base::FilePath& interface_folder) {
  if (what != "check" && what != "on" && what != "off") return false;
  if (state_ && state_->FindBool("doing").value_or(false)) return true;
  state_ = base::DictValue().Set("doing", true).Set("ok", false).Set("text", "");
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock(), base::TaskPriority::USER_VISIBLE, base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&Connect::Run, interface_folder.AppendASCII("connect.json"), std::string(what)),
      base::BindOnce([](Connect* connect, Outcome outcome) {
        connect->state_ = base::DictValue().Set("doing", false).Set("ok", outcome.ok).Set("text", outcome.text);
      }, base::Unretained(this)));  // Lives as long as the browser.
  return true;
}

// static
Connect::Outcome Connect::Run(const base::FilePath& instructions, const std::string& what) {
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
  if (what == "off") {
    words.push_back("disconnect");
  } else {
    words.push_back("connect");
    if (what == "check") words.push_back("--check");
  }
  Outcome outcome;
  outcome.ok = RunProgram(words, &outcome.text);
  // What a program says can be anything, and JSON only takes UTF-8.
  if (!base::IsStringUTF8(outcome.text)) outcome.text = base::UTF16ToUTF8(base::UTF8ToUTF16(outcome.text));
  outcome.text = std::string(base::TruncateUTF8ToByteSize(base::TrimWhitespaceASCII(outcome.text, base::TRIM_ALL), kMostText));
  if (outcome.text.empty() && !outcome.ok) outcome.text = "The program of connect.json did not run";
  return outcome;
}

}  // namespace c1
