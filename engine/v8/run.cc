// Runs one script in the real V8: run <snapshot_blob.bin> <script.js> [options]
//   --record=FILE   save the time and random seeds the run used    --replay=FILE   use the saved ones instead
//   --trace=FILE    record every step, with the hook               --change=N=V,.. change property loads; see Tracer::Override
//   --steps[=all]   with --trace: every bytecode, see steps.h; `all`: also the values that can be worked out
//   --calls[=all]   with --trace: every call and return, see calls.h; `all`: also those of built-in functions
//   --fetch=S.O     with --trace: copies of the program read by the bytecode at offset O of the function that begins at S
//   --setup=FILE    a script to run first, in the same page, without tracing it
//   --memory=MB     the most memory it may commit. The first line it prints is then "memory limit MB". When that is not enough it prints
//                   "memory limit reached" and ends with 77
//   --peak          say at the end how much it had committed at most
#include <cstdio>
#include <fstream>
#include <iterator>
#include <new>

#include "host_inputs.h"
#include "libplatform/libplatform.h"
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

// A ring, its writer, and the file it ends up in.
struct Output {
  static constexpr uint64_t kCapacity = 1 << 27;
  std::unique_ptr<uint8_t[]> memory{new uint8_t[sizeof(c1::RingHeader) + kCapacity + 64]()};
  uint8_t* ring = reinterpret_cast<uint8_t*>((reinterpret_cast<uintptr_t>(memory.get()) + 63) & ~uintptr_t{63});
  c1::RingReader reader{ring, kCapacity};
  c1::StreamWriter writer{c1::RingWriter(ring, kCapacity), 1};
  Output() { writer.Begin(c1::Kind::kStreamBegin, 0, 0).U64(c1::Id::kVersion, c1::kFormatVersion).Latin1(c1::Id::kType, "page").Commit(); }
  void Save(const std::string& name) {
    writer.Begin(c1::Kind::kStreamEnd, 0, 0).Commit();
    std::vector<uint8_t> file(std::begin(c1::kFileMagic), std::end(c1::kFileMagic)), record; uint32_t kind;
    while (reader.Read(kind, record) == c1::ReadResult::kRecord) c1::AppendToFile(file, 1, kind, record);
    std::ofstream(name, std::ios::binary).write(reinterpret_cast<const char*>(file.data()), static_cast<std::streamsize>(file.size()));
  }
};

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
  {
    v8::Isolate::Scope isolate_scope(isolate); v8::HandleScope handles(isolate);
    v8::Local<v8::Context> context = v8::Context::New(isolate); v8::Context::Scope context_scope(context);
    if (options.contains("--setup")) {
      const std::vector<uint8_t> first = ReadFile(options["--setup"]); v8::TryCatch failed(isolate); v8::Local<v8::Script> setup; v8::Local<v8::Value> ignored;
      if (!v8::Script::Compile(context, v8::String::NewFromUtf8(isolate, reinterpret_cast<const char*>(first.data()), v8::NewStringType::kNormal, static_cast<int>(first.size())).ToLocalChecked()).ToLocal(&setup) || !setup->Run(context).ToLocal(&ignored)) { std::printf("setup threw %s\n", *v8::String::Utf8Value(isolate, failed.Exception())); return 1; }
    }
    std::unique_ptr<Output> traced;
    std::unique_ptr<c1::Tracer> tracer;
    if (options.contains("--trace")) {
      traced = std::make_unique<Output>();
      c1::Tracer::Options hook;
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
    v8::Local<v8::Script> script; v8::Local<v8::Value> result;
    if (!v8::Script::Compile(context, v8::String::NewFromUtf8(isolate, reinterpret_cast<const char*>(source.data()), v8::NewStringType::kNormal, static_cast<int>(source.size())).ToLocalChecked()).ToLocal(&script) || !script->Run(context).ToLocal(&result)) {
      if (caught.HasTerminated()) { isolate->CancelTerminateExecution(); std::puts("stopped"); }
      else { std::printf("threw %s\n", *v8::String::Utf8Value(isolate, caught.Exception())); status = options.contains("--change") ? 0 : 1; }
    } else {
      isolate->PerformMicrotaskCheckpoint();
      if (result->IsPromise()) result = result.As<v8::Promise>()->Result();
      std::printf("result %s\n", *v8::String::Utf8Value(isolate, result));
    }
    if (tracer) {
      tracer->CopyPrograms();
      tracer->Flush();
      tracer->WriteCoverage();
      std::printf("steps %llu lost %llu\n", static_cast<unsigned long long>(tracer->steps()), static_cast<unsigned long long>(tracer->lost()));
      tracer.reset();
      traced->Save(options["--trace"]);
    }
    if (inputs.mode == c1::HostInputs::kRecord) { Output out; inputs.Write(out.writer); out.Save(options["--record"]); }
    if (inputs.mode == c1::HostInputs::kReplay) std::printf("replay %s\n", inputs.missing || inputs.next_clock != inputs.clock.size() ? "differs" : "exact");
  }
  if (options.contains("--peak")) std::printf("peak memory %zu MB\n", PeakMegabytes());
  isolate->Dispose();
  v8::V8::Dispose();
  v8::V8::DisposePlatform();
  return status;
}
