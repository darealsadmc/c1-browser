// C1.exe: starts the browser with C1's own profile. It does nothing else and ends at once.
//
// The browser is looked for in this order: %C1_BROWSER%, a "browser" folder beside this program, C:\src\c1\browser. Whatever stands
// behind the program's name on the command line, such as an address, is handed on unchanged.
#include <windows.h>

#include <filesystem>
#include <string>

namespace fs = std::filesystem;

namespace {

int Fail(const std::wstring& text) {
  MessageBoxW(nullptr, text.c_str(), L"C1", MB_OK | MB_ICONERROR);
  return 1;
}

std::wstring Variable(const wchar_t* name) {
  std::wstring value(32768, L'\0');
  value.resize(GetEnvironmentVariableW(name, value.data(), static_cast<DWORD>(value.size())));
  return value;
}

fs::path OwnFolder() {
  std::wstring path(32768, L'\0');
  path.resize(GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size())));
  return fs::path(path).parent_path();
}

fs::path FindBrowser(const fs::path& folder) {
  std::error_code ignored;
  if (const std::wstring named = Variable(L"C1_BROWSER"); !named.empty()) return named;
  if (fs::path beside = folder / L"browser" / L"brave.exe"; fs::exists(beside, ignored)) return beside;
  return L"C:\\src\\c1\\browser\\brave.exe";
}

}  // namespace

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR arguments, int) {
  const fs::path folder = OwnFolder(), browser = FindBrowser(folder), profile = folder / L"data" / L"profile";
  std::error_code problem;
  if (!fs::exists(browser, problem)) return Fail(L"The C1 browser was not found:\n" + browser.wstring());
  if (!fs::exists(browser.parent_path() / L"c1-interface" / L"index.html", problem)) {
    return Fail(L"This copy of the browser is older than the C1 sidebar and has to be updated first:\n" + browser.wstring());
  }
  fs::create_directories(profile, problem);
  if (problem) return Fail(L"The profile folder cannot be made:\n" + profile.wstring());

  std::wstring command = L"\"" + browser.wstring() + L"\" \"--user-data-dir=" + profile.wstring() + L"\" --no-first-run --no-default-browser-check";
  if (*arguments) command += L" " + std::wstring(arguments);
  STARTUPINFOW start{.cb = sizeof(start)};
  PROCESS_INFORMATION process{};
  if (!CreateProcessW(browser.c_str(), command.data(), nullptr, nullptr, FALSE, 0, nullptr, browser.parent_path().c_str(), &start, &process)) {
    return Fail(L"C1 could not be started. Windows error " + std::to_wstring(GetLastError()) + L".");
  }
  AllowSetForegroundWindow(process.dwProcessId);
  CloseHandle(process.hThread);
  CloseHandle(process.hProcess);
  return 0;
}
