#include "brave/browser/c1/settings.h"

#include <optional>
#include <utility>

#include "base/command_line.h"
#include "base/files/file_util.h"
#include "base/files/important_file_writer.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/path_service.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_split.h"
#include "base/task/thread_pool.h"
#include "brave/components/c1/record_sites.h"
#include "brave/components/c1/switches.h"
#include "chrome/common/chrome_paths.h"

namespace c1 {
namespace {

constexpr size_t kLongest = 64 * 1024, kMostSites = 200;
// One part of a session has 64 MB, and the oldest can only go when there is another.
constexpr int kLeastMegabytes = 128, kMostMegabytes = 1 << 20;

bool ReadSwitch(const base::DictValue& from, std::string_view key, bool& into) {
  const base::Value* value = from.Find(key);
  if (!value) return true;
  if (!value->is_bool()) return false;
  into = value->GetBool();
  return true;
}
bool ReadMegabytes(const base::DictValue& from, std::string_view key, int& into) {
  const base::Value* value = from.Find(key);
  if (!value) return true;
  if (!value->is_int() || value->GetInt() < kLeastMegabytes || value->GetInt() > kMostMegabytes) return false;
  into = value->GetInt();
  return true;
}
// true for every site, or a list of names.
bool ReadSites(const base::DictValue& from, std::string_view key, Settings::Values& into) {
  const base::Value* value = from.Find(key);
  if (!value) return true;
  std::vector<Site> sites;
  if (const base::ListValue* names = value->GetIfList()) {
    if (names->size() > kMostSites) return false;
    for (const base::Value& name : *names) {
      std::optional<Site> site = name.is_string() ? ReadSite(name.GetString()) : std::nullopt;
      if (!site) return false;
      sites.push_back(*std::move(site));
    }
  } else if (!value->is_bool()) {
    return false;
  }
  into.every_call = value->is_bool() && value->GetBool();
  into.every_call_of = std::move(sites);
  return true;
}
std::optional<Settings::Values> Read(const std::string& json, Settings::Values values) {
  const std::optional<base::DictValue> dict = json.size() <= kLongest ? base::JSONReader::ReadDict(json, base::JSON_PARSE_RFC) : std::nullopt;
  const bool good = dict && ReadSwitch(*dict, "private", values.private_windows) && ReadMegabytes(*dict, "session_mb", values.session_mb) &&
                    ReadSwitch(*dict, "keep", values.keep) && ReadMegabytes(*dict, "kept_mb", values.kept_mb) && ReadSites(*dict, "every_call", values);
  return good ? std::optional(std::move(values)) : std::nullopt;
}
base::DictValue Write(const Settings::Values& values) {
  base::DictValue dict;
  dict.Set("private", values.private_windows);
  dict.Set("session_mb", values.session_mb);
  dict.Set("keep", values.keep);
  dict.Set("kept_mb", values.kept_mb);
  if (values.every_call) {
    dict.Set("every_call", true);
  } else {
    base::ListValue sites;
    for (const Site& site : values.every_call_of) sites.Append(NameOf(site));
    dict.Set("every_call", std::move(sites));
  }
  return dict;
}

}  // namespace

Settings::Values::Values() = default;
Settings::Values::Values(const Values&) = default;
Settings::Values& Settings::Values::operator=(const Values&) = default;
Settings::Values::~Values() = default;

Settings& Settings::Get() {
  static base::NoDestructor<Settings> settings;
  return *settings;
}

Settings::Settings() {
  base::FilePath folder;
  if (base::PathService::Get(chrome::DIR_USER_DATA, &folder)) {
    file_ = folder.AppendASCII("C1 settings.json");
    std::string text;
    if (base::ReadFileToStringWithMaxSize(file_, &text, kLongest)) chosen_ = Read(text, {}).value_or(Values());
  }
  at_start_ = base::WriteJson(Write(chosen_)).value_or("");
  now_ = chosen_;

  const base::CommandLine& command = *base::CommandLine::ForCurrentProcess();
  if (command.HasSwitch(kRecordPrivateSwitch)) now_.private_windows = true;
  if (command.HasSwitch(kRecordAllSwitch)) {
    now_.every_call_of.clear();
    for (const std::string& name : base::SplitString(command.GetSwitchValueASCII(kRecordAllSwitch), ",", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY)) {
      if (std::optional<Site> site = ReadSite(name)) now_.every_call_of.push_back(*std::move(site));
    }
    now_.every_call = command.GetSwitchValueASCII(kRecordAllSwitch).empty();
  }
}

Settings::~Settings() = default;

std::string Settings::EveryCallOf() const {
  if (now_.every_call) return std::string(kEverySite);
  std::string all;
  for (const Site& site : now_.every_call_of) all += (all.empty() ? "" : ",") + NameOf(site);
  return all;
}

bool Settings::Set(const std::string& json) {
  std::optional<Values> chosen = Read(json, chosen_);
  if (!chosen) return false;
  chosen_ = *std::move(chosen);
  if (!file_.empty()) {
    base::ThreadPool::PostTask(FROM_HERE, {base::MayBlock(), base::TaskShutdownBehavior::BLOCK_SHUTDOWN},
                               base::BindOnce([](base::FilePath file, std::string text) { base::ImportantFileWriter::WriteFileAtomically(file, text); }, file_,
                                              base::WriteJson(Write(chosen_)).value_or("{}")));
  }
  return true;
}

base::DictValue Settings::State() const {
  base::DictValue state = Write(chosen_);
  state.Set("restart", base::WriteJson(state).value_or("") != at_start_);
  return state;
}

}  // namespace c1
