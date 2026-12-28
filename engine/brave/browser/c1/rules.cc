#include "brave/browser/c1/rules.h"

#include <optional>
#include <utility>

#include "base/files/file_util.h"
#include "base/files/important_file_writer.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/path_service.h"
#include "base/task/thread_pool.h"
#include "base/values.h"
#include "brave/browser/c1/recording.h"
#include "chrome/common/chrome_paths.h"

namespace c1 {
namespace {

constexpr size_t kLongest = 64 * 1024;
constexpr base::TimeDelta kPatience = base::Seconds(6);

}  // namespace

Rules& Rules::Get() {
  static base::NoDestructor<Rules> rules;
  return *rules;
}

Rules::Rules() : alone_(FROM_HERE, kPatience, base::BindRepeating(&Rules::Send, base::Unretained(this), false)) {}

Rules::~Rules() = default;

void Rules::Load() {
  base::FilePath folder;
  if (!base::PathService::Get(chrome::DIR_USER_DATA, &folder)) return;
  file_ = folder.AppendASCII("C1 rules.json");
  std::string text;
  if (base::ReadFileToStringWithMaxSize(file_, &text, kLongest)) Take(text);
}

bool Rules::Set(const std::string& json) {
  if (!Take(json)) return false;
  if (sent_) Send(true);
  if (!file_.empty()) {
    base::ThreadPool::PostTask(FROM_HERE, {base::MayBlock(), base::TaskShutdownBehavior::BLOCK_SHUTDOWN},
                               base::BindOnce([](base::FilePath file, std::string text) { base::ImportantFileWriter::WriteFileAtomically(file, text); }, file_, json));
  }
  return true;
}

bool Rules::Take(const std::string& json) {
  if (json.size() > kLongest) return false;
  const std::optional<base::DictValue> rules = base::JSONReader::ReadDict(json, base::JSON_PARSE_RFC);
  if (!rules) return false;
  json_ = json;
  const base::ListValue* watch = rules->FindList("watch");
  watching_ = watch && !watch->empty();
  stops_.clear();
  if (const base::ListValue* stop = rules->FindList("stop")) {
    for (const base::Value& name : *stop) if (name.is_string()) stops_.push_back(name.GetString());
  }
  return true;
}

void Rules::SomebodyIsLooking() {
  if (!sent_) Send(true);
  alone_.Reset();
}

void Rules::Send(bool on) {
  sent_ = on;
  if (Recording* recording = Recording::Get()) recording->SetStops(on ? stops_ : std::vector<std::string>());
}

}  // namespace c1
