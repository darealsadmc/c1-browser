#include "brave/browser/c1/rules.h"

#include <algorithm>
#include <optional>
#include <string_view>
#include <utility>

#include "base/files/file_util.h"
#include "base/files/important_file_writer.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/numerics/safe_conversions.h"
#include "base/path_service.h"
#include "base/task/thread_pool.h"
#include "base/values.h"
#include "brave/browser/c1/recording.h"
#include "chrome/common/chrome_paths.h"
#include "mojo/public/cpp/bindings/clone_traits.h"

namespace c1 {
namespace {

constexpr size_t kLongest = 64 * 1024;
constexpr base::TimeDelta kPatience = base::Seconds(6);

// Rules used to be names only, and such files still exist.
std::optional<mojom::StopPtr> ReadStop(const base::Value& rule) {
  auto stop = mojom::Stop::New();
  if (rule.is_string()) {
    stop->name = rule.GetString();
    return stop;
  }
  const base::DictValue* dict = rule.GetIfDict();
  const std::string* name = dict ? dict->FindString("name") : nullptr;
  if (!name) return std::nullopt;
  auto text = [&](std::string_view key) {
    const std::string* value = dict->FindString(key);
    return value ? *value : std::string();
  };
  stop->name = *name;
  stop->site = text("site");
  stop->script = text("script");
  stop->function = text("function");
  stop->skip = static_cast<uint32_t>(std::max(0, dict->FindInt("skip").value_or(0)));
  stop->tape = static_cast<uint32_t>(std::max(0, dict->FindInt("tape").value_or(0)));
  // A page can make more calls than an int holds.
  if (stop->tape) stop->call = base::saturated_cast<uint64_t>(dict->FindDouble("call").value_or(0));
  return stop;
}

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
  // A replay is there to be stopped, by tools that open no page of C1. Its stops hold from the first script on.
  if (const Recording* recording = Recording::Get(); recording && recording->replaying()) Send(true);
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
    for (const base::Value& rule : *stop) {
      if (std::optional<mojom::StopPtr> one = ReadStop(rule)) stops_.push_back(*std::move(one));
    }
  }
  return true;
}

void Rules::SomebodyIsLooking() {
  if (!sent_) Send(true);
  if (const Recording* recording = Recording::Get(); !recording || !recording->replaying()) alone_.Reset();
}

void Rules::Send(bool on) {
  sent_ = on;
  if (Recording* recording = Recording::Get()) recording->SetStops(on ? mojo::Clone(stops_) : std::vector<mojom::StopPtr>());
}

}  // namespace c1
