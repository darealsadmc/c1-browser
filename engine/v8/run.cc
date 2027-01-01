// Runs one script in the real V8: run <snapshot_blob.bin> <script.js> [options]
//   --record=FILE   save the time and random seeds the run used    --replay=FILE   use the saved ones instead
//   --trace=FILE    record every step, with the hook               --change=N=V,.. change property loads; see Tracer::Override
//   --steps[=all]   with --trace: every bytecode, see steps.h; `all`: also the values that can be worked out
//   --calls[=all]   with --trace: every call and return, see calls.h; `all`: also those of built-in functions
//   --fetch=S.O     with --trace: copies of the program read by the bytecode at offset O of the function that begins at S
//   --setup=FILE    a script to run first, in the same page, without tracing it
//   --module        the script is a module. It can export and await, and import nothing
//   --memory=MB     the most memory it may commit. The first line it prints is then "memory limit MB". When that is not enough it prints
//                   "memory limit reached" and ends with 77
// It has what page_functions.h lists and nothing else of a page. When the script throws it prints "threw " and the error, and below that
// "at 3:14", the line and column, with " of made code" behind it when that was no code of the script itself but of an eval() in it.
//   --peak          say at the end how much it had committed at most
#include <cstdio>
#include <fstream>
#include <iterator>
#include <new>

#include "host_inputs.h"
#include "libplatform/libplatform.h"
#include "page_functions.h"
#include "tracer.h"
#include "v8.h"

// Last, because of its macros
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <psapi.h>

namespace {
c1::HostInputs inputs;

std::vector<uint8_t> ReadFile(const std::string& name) { std::ifstream in(name, std::ios::binary); return {std::istreambuf_iterator<char>(in), {}}; }

// A ring, its writer, and the file it ends up in. The file grows while the script runs, so a trace can be longer than the ring.
struct Output {
  static constexpr uint64_t kCapacity = 1 << 26;
  std::unique_ptr<uint8_t[]> memory{new uint8_t[sizeof(c1::RingHeader) + kCapacity + 64]()};
  uint8_t* ring = reinterpret_cast<uint8_t*>((reinterpret_cast<uintptr_t>(memory.get()) + 63) & ~uintptr_t{63});
  c1::RingReader reader{ring, kCapacity};
  c1::StreamWriter writer{c1::RingWriter(ring, kCapacity), 1};
  std::ofstream file;
  explicit Output(const std::string& name) : file(name, std::ios::binary) {
    file.write(reinterpret_cast<const char*>(c1::kFileMagic), sizeof(c1::kFileMagic));
    writer.Begin(c1::Kind::kStreamBegin, 0, 0).U64(c1::Id::kVersion, c1::kFormatVersion).Latin1(c1::Id::kType, "page").Commit();
  }
  void Drain() {
    std::vector<uint8_t> record, bytes; uint32_t kind;
    while (reader.Read(kind, record) == c1::ReadResult::kRecord) {
      bytes.clear();
      c1::AppendToFile(bytes, 1, kind, record);
      file.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
    }
  }
  void Save() {
    writer.Begin(c1::Kind::kStreamEnd, 0, 0).Commit();
    Drain();
    file.close();
  }
  // Asked before every piece of a trace, and that is often.
  void MakeRoom() { if (c1::RingWriter(ring, kCapacity).room() < kCapacity / 2) Drain(); }
};
Output* tracing = nullptr;

constexpr int kOutOfMemory = 77;

// Nothing here may ask for memory.
[[noreturn]] void EndWithoutMemory() {
  static constexpr char kText[] = "memory limit reached\n";
  DWORD written = 0;
  WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), kText, sizeof(kText) - 1, &written, nullptr);
  TerminateProcess(GetCurrentProcess(), kOutOfMemory);
  __assume(false);
}

// A script can ask for as much as the computer has. Windows refuses what is over the limit to this process alone.
bool LimitMemory(size_t megabytes) {
  const HANDLE job = CreateJobObjectW(nullptr, nullptr);  // Kept until the process ends
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY;
  limits.ProcessMemoryLimit = megabytes << 20;
  std::set_new_handler(EndWithoutMemory);
  return job && SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)) && AssignProcessToJobObject(job, GetCurrentProcess());
}

v8::Local<v8::String> TextOf(v8::Isolate* isolate, const std::vector<uint8_t>& bytes) {
  return v8::String::NewFromUtf8(isolate, reinterpret_cast<const char*>(bytes.data()), v8::NewStringType::kNormal, static_cast<int>(bytes.size())).ToLocalChecked();
}

// `script`: the number of the one that was asked for, or 0 when there is none because it could not be compiled.
void PrintThrown(v8::Isolate* isolate, v8::Local<v8::Context> context, v8::Local<v8::Value> error, v8::Local<v8::Message> message, int script) {
  std::printf("threw %s\n", *v8::String::Utf8Value(isolate, error));
  if (message.IsEmpty()) return;
  const int line = message->GetLineNumber(context).FromMaybe(0), column = message->GetStartColumn(context).FromMaybe(-1) + 1;
  if (line > 0 && column > 0) std::printf("at %d:%d%s\n", line, column, script && message->GetScriptOrigin().ScriptId() != script ? " of made code" : "");
}

// Runs a script. Its value, or nothing when it threw an error.
v8::MaybeLocal<v8::Value> RunScript(v8::Isolate* isolate, v8::Local<v8::Context> context, v8::Local<v8::String> source, int& number) {
  v8::Local<v8::Script> script;
  if (!v8::Script::Compile(context, source).ToLocal(&script)) return {};
  number = script->GetUnboundScript()->GetId();
  return script->Run(context);
}
// The same for a module. Its value is a promise.
v8::MaybeLocal<v8::Value> RunModule(v8::Isolate* isolate, v8::Local<v8::Context> context, v8::Local<v8::String> source, int& number) {
  const v8::ScriptOrigin origin(v8::String::Empty(isolate), 0, 0, false, -1, v8::Local<v8::Value>(), false, false, true);
  v8::ScriptCompiler::Source text(source, origin);
  v8::Local<v8::Module> module;
  if (!v8::ScriptCompiler::CompileModule(isolate, &text).ToLocal(&module)) return {};
  number = module->ScriptId();
  const auto refuse = [](v8::Local<v8::Context> context, v8::Local<v8::String>, v8::Local<v8::FixedArray>, v8::Local<v8::Module>) -> v8::MaybeLocal<v8::Module> {
    v8::Isolate* const isolate = v8::Isolate::GetCurrent();
    isolate->ThrowException(v8::Exception::Error(v8::String::NewFromUtf8Literal(isolate, "the V8 test program imports nothing")));
    return {};
  };
  if (module->InstantiateModule(context, refuse).IsNothing()) return {};
  return module->Evaluate(context);
}

// What JOB_OBJECT_LIMIT_PROCESS_MEMORY counts: committed memory, not reserved addresses.
size_t PeakMegabytes() {
  PROCESS_MEMORY_COUNTERS used{};
  return K32GetProcessMemoryInfo(GetCurrentProcess(), &used, sizeof(used)) ? used.PeakPagefileUsage >> 20 : 0;
}
}  // namespace

int main(int argc, char** argv) {
  if (argc < 3) return 2;
  std::map<std::string, std::string> options;
  for (int n = 3; n < argc; n++) { const std::string a = argv[n]; const size_t eq = a.find('='); options[a.substr(0, eq)] = eq == a.npos ? "" : a.substr(eq + 1); }
  const bool is_limited = options.contains("--memory");
  if (is_limited) {
    const size_t megabytes = std::strtoull(options["--memory"].c_str(), nullptr, 10);
    if (!megabytes || !LimitMemory(megabytes)) {
      std::puts("cannot limit the memory");
      return 2;
    }
    std::printf("memory limit %zu\n", megabytes);
    std::fflush(stdout);
  }
  if (options.contains("--record")) inputs.mode = c1::HostInputs::kRecord;
  if (options.contains("--replay")) {
    inputs.mode = c1::HostInputs::kReplay;
    if (!inputs.Load(ReadFile(options["--replay"]))) { std::puts("cannot replay: damaged recording"); return 3; }
  }
  v8::V8::SetFlagsFromString("--no-sparkplug --no-maglev --no-turbofan --no-flush-bytecode --single-threaded --no-enable-lazy-source-positions");
  v8::V8::SetEntropySource([](unsigned char* out, size_t size) { return inputs.Entropy(out, size); });
  v8::V8::InitializeICUDefaultLocation(argv[0]);
  v8::V8::InitializeExternalStartupDataFromFile(argv[1]);
  c1::RecordingPlatform platform(inputs);
  if (is_limited) v8::V8::SetFatalMemoryErrorCallback([](const char*, const v8::OOMDetails&) { EndWithoutMemory(); });
  v8::V8::InitializePlatform(&platform);
  v8::V8::Initialize();
  const std::vector<uint8_t> source = ReadFile(argv[2]);
  v8::Isolate::CreateParams params;
  params.array_buffer_allocator = v8::ArrayBuffer::Allocator::NewDefaultAllocator();
  v8::Isolate* isolate = v8::Isolate::New(params);
  if (is_limited) isolate->SetOOMErrorHandler([](const char*, const v8::OOMDetails&) { EndWithoutMemory(); });
  int status = 0;
  c1::PageFunctions page;  // Until the context is gone
  {
    v8::Isolate::Scope isolate_scope(isolate); v8::HandleScope handles(isolate);
    v8::Local<v8::Context> context = v8::Context::New(isolate); v8::Context::Scope context_scope(context);
    page.Install(isolate, context);
    if (options.contains("--setup")) {
      v8::TryCatch failed(isolate);
      int ignored = 0;
      if (RunScript(isolate, context, TextOf(isolate, ReadFile(options["--setup"])), ignored).IsEmpty()) { std::printf("setup threw %s\n", *v8::String::Utf8Value(isolate, failed.Exception())); return 1; }
    }
    std::unique_ptr<Output> traced;
    std::unique_ptr<c1::Tracer> tracer;
    if (options.contains("--trace")) {
      traced = std::make_unique<Output>(options["--trace"]);
      tracing = traced.get();
      c1::Tracer::Options hook;
      hook.host.wait = [] { tracing->MakeRoom(); };
      hook.limit = options.contains("--max") ? std::strtoull(options["--max"].c_str(), nullptr, 10) : 100 << 20;
      if (options.contains("--calls")) hook.level = options["--calls"] == "all" ? c1::Tracer::Level::kCallsAndNatives : c1::Tracer::Level::kCalls;
      if (options.contains("--fetch")) std::sscanf(options["--fetch"].c_str(), "%d.%d", &hook.fetch.start, &hook.fetch.offset);
      tracer = std::make_unique<c1::Tracer>(isolate, traced->writer, hook);
      if (options.contains("--steps")) tracer->RecordSteps(hook.limit, options["--steps"] == "all");
      if (options.contains("--change")) {
        std::map<uint64_t, int> loads;
        for (const char* p = options["--change"].c_str(); *p;) { char* end; const uint64_t n = std::strtoull(p, &end, 10); loads[n] = std::atoi(end + 1); p = std::strchr(end, ','); if (!p) break; p++; }
        tracer->Override(std::move(loads), 4000);
      }
    }
    v8::TryCatch caught(isolate);
    const bool is_module = options.contains("--module");
    const int failed = options.contains("--change") ? 0 : 1;
    v8::Local<v8::Value> result;
    int number = 0;
    if (!(is_module ? RunModule : RunScript)(isolate, context, TextOf(isolate, source), number).ToLocal(&result)) {
      if (caught.HasTerminated()) { isolate->CancelTerminateExecution(); std::puts("stopped"); }
      else { PrintThrown(isolate, context, caught.Exception(), caught.Message(), number); status = failed; }
    } else {
      isolate->PerformMicrotaskCheckpoint();
      const auto promise = result->IsPromise() ? result.As<v8::Promise>() : v8::Local<v8::Promise>();
      // An error in a module, or one that a script leaves in the promise it ends with. The second is its value.
      if (is_module && promise->State() == v8::Promise::kRejected) {
        PrintThrown(isolate, context, promise->Result(), v8::Exception::CreateMessage(isolate, promise->Result()), number);
        status = failed;
      } else if (is_module) {
        std::puts(promise->State() == v8::Promise::kPending ? "result of a module that still waits" : "result of a module");
      } else {
        std::printf("result %s\n", *v8::String::Utf8Value(isolate, promise.IsEmpty() ? result : promise->Result()));
      }
    }
    if (tracer) {
      tracer->CopyPrograms();
      tracer->Flush();
      tracer->WriteCoverage();
      std::printf("steps %llu lost %llu\n", static_cast<unsigned long long>(tracer->steps()), static_cast<unsigned long long>(tracer->lost()));
      tracer.reset();
      traced->Save();
    }
    if (inputs.mode == c1::HostInputs::kRecord) { Output out(options["--record"]); inputs.Write(out.writer); out.Save(); }
    if (inputs.mode == c1::HostInputs::kReplay) std::printf("replay %s\n", inputs.missing || inputs.next_clock != inputs.clock.size() ? "differs" : "exact");
  }
  if (options.contains("--peak")) std::printf("peak memory %zu MB\n", PeakMegabytes());
  isolate->Dispose();
  v8::V8::Dispose();
  v8::V8::DisposePlatform();
  return status;
}
