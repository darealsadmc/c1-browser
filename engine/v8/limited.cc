// limited <megabytes> <program> [arguments]: runs a program that may commit so much memory and no more, together with all that it starts.
// Windows refuses to them alone what is over it, so whoever sits at the computer keeps the rest. Ends with the code of the program and
// writes in one line to stderr what it had at most, and whether something was refused. When this one is ended, so are they.
#define NOMINMAX
#define UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <algorithm>
#include <cstdio>
#include <cwchar>

namespace {
int Failed(const char* what) { std::fprintf(stderr, "limited: %s failed with %lu\n", what, GetLastError()); return 2; }

// The rest of a command line behind its first word, as it was written: quoting it again could change it.
wchar_t* BehindWord(wchar_t* line) {
  for (bool quoted = false; *line && (quoted || (*line != L' ' && *line != L'\t')); line++) if (*line == L'"') quoted = !quoted;
  while (*line == L' ' || *line == L'\t') line++;
  return line;
}
}  // namespace

int wmain(int argc, wchar_t** argv) {
  const unsigned long long megabytes = argc < 3 ? 0 : std::wcstoull(argv[1], nullptr, 10);
  if (!megabytes) { std::fputs("limited <megabytes> <program> [arguments]\n", stderr); return 2; }
  const HANDLE job = CreateJobObjectW(nullptr, nullptr), port = CreateIoCompletionPort(INVALID_HANDLE_VALUE, nullptr, 0, 1);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  // A program that breaks for lack of memory ends at once, without a window that asks somebody.
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
  limits.JobMemoryLimit = static_cast<SIZE_T>(megabytes << 20);
  JOBOBJECT_ASSOCIATE_COMPLETION_PORT told{job, port};
  if (!job || !port || !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)) ||
      !SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, &told, sizeof(told))) return Failed("the limit");
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);

  STARTUPINFOW start{};
  start.cb = sizeof(start);
  start.dwFlags = STARTF_USESTDHANDLES;
  start.hStdInput = GetStdHandle(STD_INPUT_HANDLE); start.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE); start.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  PROCESS_INFORMATION made{};
  if (!CreateProcessW(nullptr, BehindWord(BehindWord(GetCommandLineW())), nullptr, nullptr, TRUE, CREATE_SUSPENDED, nullptr, nullptr, &start, &made)) return Failed("the start");
  // It has not run yet, so nothing of it is outside of the limit.
  if (!AssignProcessToJobObject(job, made.hProcess)) { const int code = Failed("the limit"); TerminateProcess(made.hProcess, 2); return code; }
  ResumeThread(made.hThread);
  WaitForSingleObject(made.hProcess, INFINITE);

  bool refused = false;
  DWORD what = 0; ULONG_PTR key = 0; OVERLAPPED* process = nullptr;
  while (GetQueuedCompletionStatus(port, &what, &key, &process, 0)) refused |= what == JOB_OBJECT_MSG_JOB_MEMORY_LIMIT;
  DWORD code = 2;
  if (!QueryInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits), nullptr) || !GetExitCodeProcess(made.hProcess, &code)) return Failed("the end");
  // Windows counts what it refused in the peak as well. V8 ends its last words without a new line.
  const unsigned long long most = std::min<unsigned long long>(limits.PeakJobMemoryUsed >> 20, megabytes);
  std::fprintf(stderr, "\nmemory %llu of %llu MB%s\n", most, megabytes, refused ? ", more was refused" : "");
  return static_cast<int>(code);
}
