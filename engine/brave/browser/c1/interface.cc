#include "brave/browser/c1/interface.h"

#include <algorithm>
#include <array>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "base/base_paths.h"
#include "base/command_line.h"
#include "base/containers/span.h"
#include "base/files/file.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/memory/ref_counted_memory.h"
#include "base/no_destructor.h"
#include "base/path_service.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/escape.h"
#include "base/strings/string_split.h"
#include "base/strings/string_util.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/values.h"
#include "brave/browser/c1/agents.h"
#include "brave/browser/c1/connect.h"
#include "brave/browser/c1/recording.h"
#include "brave/browser/c1/rules.h"
#include "brave/browser/c1/settings.h"
#include "brave/browser/c1/talk.h"
#include "brave/components/c1/switches.h"
#include "content/public/browser/browser_context.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_data_source.h"
#include "content/public/browser/webui_config.h"
#include "content/public/browser/webui_config_map.h"
#include "content/public/common/url_constants.h"
#include "services/network/public/mojom/content_security_policy.mojom.h"

namespace c1 {
namespace {

using Answer = scoped_refptr<base::RefCountedMemory>;

Surroundings& Around() {
  static base::NoDestructor<Surroundings> around;
  return *around;
}

Answer Text(std::string text) { return base::MakeRefCounted<base::RefCountedString>(std::move(text)); }

base::DictValue StateOf() {
  base::DictValue state;
  base::ListValue parts;
  const Recording* recording = Recording::Get();
  if (recording) {
    for (const Recording::Part& part : recording->parts()) {
      parts.Append(base::DictValue().Set("number", static_cast<int>(part.number)).Set("size", static_cast<double>(part.size)));
    }
  }
  state.Set("recording", !!recording);
  state.Set("temporary", recording && recording->temporary());
  state.Set("automatic", recording && recording->automatic());
  state.Set("parts", std::move(parts));
  state.Set("front", Around().front.Run());
  state.Set("rules", Rules::Get().json());
  state.Set("agents", Agents::Get().State());
  return state;
}
// With what only the C1 page may ask for.
Answer State() {
  base::DictValue state = StateOf();
  state.Set("settings", Settings::Get().State());
  state.Set("talk", true);  // There is a place for an agent of our own, see talk.h
  if (Connect::Get().state()) state.Set("claude", Connect::Get().state()->Clone());
  if (Connect::Get().replay()) state.Set("replay", Connect::Get().replay()->Clone());
  return Text(base::WriteJson(state).value_or("{}"));
}

// Null makes the request fail, which the page shows as an error.
Answer ReadPart(base::FilePath path, uint64_t offset, uint64_t size) {
  constexpr uint64_t kMost = 4 << 20;
  base::File file(path, base::File::FLAG_OPEN | base::File::FLAG_READ | base::File::FLAG_WIN_SHARE_DELETE);
  if (!file.IsValid()) return nullptr;
  std::vector<uint8_t> bytes(static_cast<size_t>(std::min(size - offset, kMost)));
  if (!file.ReadAndCheck(static_cast<int64_t>(offset), bytes)) return nullptr;
  return base::MakeRefCounted<base::RefCountedBytes>(std::move(bytes));
}

// Only plain names: letters, digits, dashes and single dots. There is no way out of the folder with those.
bool IsFileName(std::string_view name) {
  return !name.empty() && name.front() != '.' && name.find("..") == name.npos &&
         std::ranges::all_of(name, [](char c) { return base::IsAsciiAlphaNumeric(c) || c == '-' || c == '.'; });
}

// Where the files of the page are. Empty when nobody knows.
base::FilePath InterfaceFolder() {
  const base::FilePath given = base::CommandLine::ForCurrentProcess()->GetSwitchValuePath(kInterfaceFolderSwitch);
  base::FilePath program;
  if (!given.empty() || !base::PathService::Get(base::DIR_EXE, &program)) return given;
  return program.AppendASCII("c1-interface");
}

Answer ReadInterfaceFile(base::FilePath folder, std::string name) {
  std::string text;
  if (folder.empty()) return nullptr;
  return base::ReadFileToString(folder.AppendASCII(name), &text) ? Text(std::move(text)) : nullptr;
}

// Names that a person gave on the C1 page. The browser adds lines to the first file and never changes one; our tools read them and
// write the second one, with all names, for the page (src/name-book.js).
constexpr char kSaidNames[] = "C1 names.jsonl", kAllNames[] = "C1 names.json";

// One after the other, so that no line is written into another one.
base::SequencedTaskRunner& NameWriter() {
  static base::NoDestructor<scoped_refptr<base::SequencedTaskRunner>> writer(
      base::ThreadPool::CreateSequencedTaskRunner({base::MayBlock(), base::TaskShutdownBehavior::BLOCK_SHUTDOWN}));
  return **writer;
}

// The line for the file. It says that a person wrote it, whatever the text says: only the page can send one, no agent.
std::optional<std::string> LineOfName(const std::string& json) {
  constexpr size_t kLongest = 16 * 1024;
  std::optional<base::DictValue> name = json.size() <= kLongest ? base::JSONReader::ReadDict(json, base::JSON_PARSE_RFC) : std::nullopt;
  if (!name) return std::nullopt;
  name->Set("person", true);
  std::optional<std::string> line = base::WriteJson(*name);
  if (line) *line += '\n';
  return line;
}
bool AddLine(const base::FilePath& path, const std::string& line) {
  base::File file(path, base::File::FLAG_OPEN_ALWAYS | base::File::FLAG_APPEND | base::File::FLAG_WIN_SHARE_DELETE);
  return file.IsValid() && file.WriteAtCurrentPosAndCheck(base::as_byte_span(line));
}
// Empty when nobody named anything yet.
Answer ReadNames(const base::FilePath& path) {
  base::File file(path, base::File::FLAG_OPEN | base::File::FLAG_READ | base::File::FLAG_WIN_SHARE_DELETE);
  if (!file.IsValid()) return file.error_details() == base::File::FILE_ERROR_NOT_FOUND ? Text("") : nullptr;
  std::string text(static_cast<size_t>(std::max<int64_t>(file.GetLength(), 0)), '\0');
  return file.ReadAndCheck(0, base::as_writable_byte_span(text)) ? Text(std::move(text)) : nullptr;
}

// {"pid": 7, "id": 1, "path": [0, "options", "key"]}: the function, counted from the innermost, its variable, and then properties.
bool Look(Recording& recording, const std::string& json) {
  constexpr size_t kLongest = 16 * 1024, kDeepest = 100;
  const std::optional<base::DictValue> asked = json.size() <= kLongest ? base::JSONReader::ReadDict(json, base::JSON_PARSE_RFC) : std::nullopt;
  const std::optional<int> process = asked ? asked->FindInt("pid") : std::nullopt, id = asked ? asked->FindInt("id") : std::nullopt;
  const base::ListValue* path = asked ? asked->FindList("path") : nullptr;
  if (!process || !id || *process < 0 || *id < 0 || !path || path->size() < 2 || path->size() > kDeepest || !(*path)[0].is_int() || (*path)[0].GetInt() < 0) return false;
  std::vector<std::string> names;
  for (size_t i = 1; i < path->size(); i++) {
    if (!(*path)[i].is_string()) return false;
    names.push_back((*path)[i].GetString());
  }
  const std::string name = names.front();
  names.erase(names.begin());
  recording.Look(static_cast<uint32_t>(*process), static_cast<uint32_t>(*id), static_cast<uint32_t>((*path)[0].GetInt()), name, names);
  return true;
}

// Small orders of the page. They come as an address, because that is all a page of the browser can send this way.
bool Obey(content::BrowserContext* context, std::string_view order, const std::string& what) {
  if (order == "rules") {
    if (!Rules::Get().Set(what)) return false;
    Around().rules_changed.Run(context);
    return true;
  }
  if (order == "agents") return Agents::Get().Set(what);
  if (order == "settings") return Settings::Get().Set(what);
  if (order == "connect") return Connect::Get().Ask(what, InterfaceFolder());
  if (order == "notice") {
    Around().notify.Run(context, what.substr(0, 400));
    return true;
  }
  uint32_t process;
  Recording* recording = Recording::Get();
  if (order == "replay") return recording && Connect::Get().Replay(what, recording->path(), InterfaceFolder());
  if (order == "look") return recording && Look(*recording, what);
  if ((order != "continue" && order != "next") || !recording || !base::StringToUint(what, &process)) return false;
  recording->Continue(process, /*step=*/order == "next");
  return true;
}

void Serve(content::BrowserContext* context, const std::string& request, content::WebUIDataSource::GotDataCallback reply) {
  std::string path = request.substr(0, request.find_first_of("?#"));
  if (path.empty()) path = "index.html";
  if (path == "state") {
    if (request.find("background") == request.npos) Rules::Get().SomebodyIsLooking();
    return std::move(reply).Run(State());
  }
  if (path == "keep") {
    if (Recording* recording = Recording::Get()) recording->Keep();
    return std::move(reply).Run(State());
  }
  const auto on_file_thread = [&](base::OnceCallback<Answer()> read) {
    base::ThreadPool::PostTaskAndReplyWithResult(FROM_HERE, {base::MayBlock(), base::TaskPriority::USER_VISIBLE}, std::move(read), std::move(reply));
  };
  // Names are not among the orders below, because OrderOfAgent() shares those. A private window keeps nothing.
  if (path == "names" || path == "names/new") {
    if (context->IsOffTheRecord()) return std::move(reply).Run(Text(""));
    return on_file_thread(base::BindOnce(&ReadNames, context->GetPath().AppendASCII(path == "names" ? kAllNames : kSaidNames)));
  }
  if (path.starts_with("names/")) {
    const std::optional<std::string> line = LineOfName(base::UnescapeBinaryURLComponent(path.substr(std::string_view("names/").size())));
    if (!line || context->IsOffTheRecord()) return std::move(reply).Run(nullptr);
    NameWriter().PostTaskAndReplyWithResult(FROM_HERE, base::BindOnce(&AddLine, context->GetPath().AppendASCII(kSaidNames), *line),
        base::BindOnce([](content::WebUIDataSource::GotDataCallback reply, bool added) { std::move(reply).Run(added ? State() : nullptr); }, std::move(reply)));
    return;
  }
  // What the agent inside said, from a line on. Not an order either: agents from outside do not read along, nor does a private window.
  if (path.starts_with("talk/")) {
    uint64_t from;
    if (context->IsOffTheRecord() || !base::StringToUint64(path.substr(std::string_view("talk/").size()), &from)) return std::move(reply).Run(nullptr);
    return Talk::Get().Hear(from, base::BindOnce([](content::WebUIDataSource::GotDataCallback reply, std::string heard) { std::move(reply).Run(Text(std::move(heard))); }, std::move(reply)));
  }
  const std::vector<std::string> words = base::SplitString(path, "/", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL);
  static constexpr auto kOrders = std::to_array<std::string_view>({"rules", "agents", "settings", "notice", "continue", "next", "look", "connect", "replay"});
  if (words.size() == 2 && std::ranges::contains(kOrders, words[0])) {
    const std::string what = base::UnescapeBinaryURLComponent(words[1]);
    return std::move(reply).Run(Obey(context, words[0], what) ? State() : nullptr);
  }
  uint32_t number;
  uint64_t offset;
  if (words.size() == 3 && words[0] == "data" && base::StringToUint(words[1], &number) && base::StringToUint64(words[2], &offset)) {
    if (const Recording* recording = Recording::Get()) {
      for (const Recording::Part& part : recording->parts()) {
        if (part.number == number && offset < part.size) return on_file_thread(base::BindOnce(&ReadPart, part.path, offset, part.size));
      }
    }
  } else if (IsFileName(path)) {
    return on_file_thread(base::BindOnce(&ReadInterfaceFile, InterfaceFolder(), path));
  }
  std::move(reply).Run(nullptr);
}

class InterfaceConfig : public content::DefaultWebUIConfig<Interface> {
 public:
  InterfaceConfig() : DefaultWebUIConfig(content::kChromeUIScheme, kInterfaceHost) {}
};

}  // namespace

Interface::Interface(content::WebUI* web_ui) : content::WebUIController(web_ui) {
  using Directive = network::mojom::CSPDirectiveName;
  content::WebUIDataSource* source =
      content::WebUIDataSource::CreateAndAdd(web_ui->GetWebContents()->GetBrowserContext(), kInterfaceHost);
  // A source belongs to its profile and goes away with it.
  source->SetRequestFilter(base::BindRepeating([](const std::string&) { return true; }), base::BindRepeating(&Serve, base::Unretained(web_ui->GetWebContents()->GetBrowserContext())));
  // The page shows what hostile sites wrote. It may load nothing but its own files, and text can never become code.
  source->OverrideContentSecurityPolicy(Directive::DefaultSrc, "default-src 'self';");
  // The core of the analysis is WebAssembly in here. Text can still not become code.
  source->OverrideContentSecurityPolicy(Directive::ScriptSrc, "script-src 'self' 'wasm-unsafe-eval';");
  // Brave's own colours and fonts.
  source->OverrideContentSecurityPolicy(Directive::StyleSrc, "style-src 'self' chrome://resources;");
  source->OverrideContentSecurityPolicy(Directive::FontSrc, "font-src 'self' chrome://resources;");
  source->OverrideContentSecurityPolicy(Directive::WorkerSrc, "worker-src 'self';");
  source->OverrideContentSecurityPolicy(Directive::TrustedTypes, "trusted-types c1-worker;");
  // One line for the agent inside. It can hold the key of a model, which should not stand in an address.
  web_ui->RegisterMessageCallback("talk", base::BindRepeating([](content::BrowserContext* context, const base::ListValue& words) {
    constexpr size_t kLongest = 1 << 20;
    if (context->IsOffTheRecord() || words.size() != 1 || !words[0].is_string()) return;
    const std::string& line = words[0].GetString();
    if (line.size() <= kLongest && line.find_first_of("\r\n") == line.npos) Talk::Get().Say(line, InterfaceFolder());
  }, base::Unretained(web_ui->GetWebContents()->GetBrowserContext())));
}

Interface::~Interface() = default;

std::optional<std::string> OrderOfAgent(const std::string& order) {
  if (order == "state") {
    Rules::Get().SomebodyIsLooking();
  } else if (order == "keep") {
    if (Recording* recording = Recording::Get()) recording->Keep();
  } else {
    const size_t slash = order.find('/');
    const std::string name = order.substr(0, slash);
    if (slash == order.npos || (name != "rules" && name != "continue" && name != "next" && name != "look") || !Obey(nullptr, name, order.substr(slash + 1))) return std::nullopt;
  }
  return base::WriteJson(StateOf()).value_or("{}");
}

void WriteOutForAgent(base::OnceCallback<void(std::string)> done) {
  Recording* recording = Recording::Get();
  if (!recording) return std::move(done).Run(base::WriteJson(StateOf()).value_or("{}"));
  recording->WriteOut(base::BindOnce([](base::OnceCallback<void(std::string)> done, Recording::Written written) {
    base::ListValue processes;
    for (const auto& [number, state, lost, counting] : written.processes) {
      processes.Append(base::DictValue()
          .Set("process", static_cast<double>(number))
          .Set("state", state)
          .Set("lost", static_cast<double>(lost))
          .Set("counting", static_cast<double>(counting)));
    }
    base::DictValue state = StateOf();
    state.Set("written", base::DictValue().Set("failed", written.failed).Set("processes", std::move(processes)));
    std::move(done).Run(base::WriteJson(state).value_or("{}"));
  }, std::move(done)));
}

void RegisterInterface(Surroundings surroundings) {
  Settings::Get();  // Reads its file, which this thread must not do any more once the browser runs.
  Around() = std::move(surroundings);
  Rules::Get().Load();
  Agents::Get().Load();
  content::WebUIConfigMap::GetInstance().AddWebUIConfig(std::make_unique<InterfaceConfig>());
}

}  // namespace c1
