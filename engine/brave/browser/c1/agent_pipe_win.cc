#include <windows.h>

#include <array>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "base/containers/span.h"
#include "base/functional/bind.h"
#include "base/logging.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/ref_counted.h"
#include "base/memory/weak_ptr.h"
#include "base/strings/strcat.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/threading/platform_thread.h"
#include "base/unguessable_token.h"
#include "base/win/scoped_handle.h"
#include "base/win/security_descriptor.h"
#include "base/win/win_util.h"
#include "brave/browser/c1/agent_pipe.h"

namespace c1 {
namespace {

constexpr int kLines = 4;  // Programs that can be connected at the same time.
constexpr DWORD kBuffer = 64 * 1024;
constexpr size_t kLongest = 64 << 20;  // Of one message. Nothing an agent sends comes near it.

// Everybody else on this computer is left out, and so are programs that run with fewer rights, such as pages.
std::optional<base::win::SecurityDescriptor> OnlyThisUser() {
  std::wstring user;
  if (!base::win::GetUserSidString(&user)) return std::nullopt;
  return base::win::SecurityDescriptor::FromSddl(base::StrCat({L"D:P(A;;GA;;;", user, L")S:(ML;;NW;;;ME)"}));
}

// Set once, when the pipe ends. Threads and tasks still look at it after that, so whoever is last closes it.
class Stop : public base::RefCountedThreadSafe<Stop> {
 public:
  HANDLE Get() const { return event_.Get(); }

 private:
  friend class base::RefCountedThreadSafe<Stop>;
  ~Stop() = default;
  const base::win::ScopedHandle event_{CreateEvent(nullptr, TRUE, FALSE, nullptr)};
};

// One end of the pipe. The reading thread and the writing sequence share it; whoever is last closes it.
class Handle : public base::RefCountedThreadSafe<Handle> {
 public:
  Handle(HANDLE pipe, scoped_refptr<Stop> stop) : pipe_(pipe), stop_(std::move(stop)) {}

  // Waits for the other program, or until everything ends.
  bool Connect() {
    base::win::ScopedHandle done(CreateEvent(nullptr, TRUE, FALSE, nullptr));
    OVERLAPPED o{.hEvent = done.Get()};
    if (ConnectNamedPipe(pipe_.Get(), &o)) return true;
    const DWORD error = GetLastError();
    DWORD ignored;
    return error == ERROR_PIPE_CONNECTED || (error == ERROR_IO_PENDING && Finish(o, ignored));
  }
  // 0 at the end.
  size_t Read(base::span<char> into) {
    base::win::ScopedHandle done(CreateEvent(nullptr, TRUE, FALSE, nullptr));
    OVERLAPPED o{.hEvent = done.Get()};
    DWORD n = 0;
    if (!ReadFile(pipe_.Get(), into.data(), static_cast<DWORD>(into.size()), nullptr, &o) && GetLastError() != ERROR_IO_PENDING) return 0;
    return Finish(o, n) ? n : 0;
  }
  void Write(std::string text) {
    base::win::ScopedHandle done(CreateEvent(nullptr, TRUE, FALSE, nullptr));
    for (std::string_view rest = text; !rest.empty();) {
      OVERLAPPED o{.hEvent = done.Get()};
      ResetEvent(done.Get());
      DWORD n = 0;
      if (!WriteFile(pipe_.Get(), rest.data(), static_cast<DWORD>(rest.size()), nullptr, &o) && GetLastError() != ERROR_IO_PENDING) return;
      if (!Finish(o, n) || !n) return;
      rest.remove_prefix(n);
    }
  }
  void Disconnect() { DisconnectNamedPipe(pipe_.Get()); }

 private:
  friend class base::RefCountedThreadSafe<Handle>;
  ~Handle() = default;

  bool Finish(OVERLAPPED& o, DWORD& n) {
    const std::array<HANDLE, 2> either = {o.hEvent, stop_->Get()};
    if (WaitForMultipleObjects(either.size(), either.data(), FALSE, INFINITE) != WAIT_OBJECT_0) {
      // Windows may still write to `o` until it says that it has stopped.
      CancelIoEx(pipe_.Get(), &o);
      GetOverlappedResult(pipe_.Get(), &o, &n, TRUE);
      return false;
    }
    return GetOverlappedResult(pipe_.Get(), &o, &n, FALSE);
  }

  base::win::ScopedHandle pipe_;
  const scoped_refptr<Stop> stop_;
};

class PeerWin : public AgentPipe::Peer {
 public:
  explicit PeerWin(scoped_refptr<Handle> handle) : handle_(std::move(handle)) {}
  void Send(std::string message) override {
    message.push_back('\0');
    writer_->PostTask(FROM_HERE, base::BindOnce(&Handle::Write, handle_, std::move(message)));
  }

 private:
  const scoped_refptr<Handle> handle_;
  const scoped_refptr<base::SequencedTaskRunner> writer_ =
      base::ThreadPool::CreateSequencedTaskRunner({base::MayBlock(), base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN});
};

class AgentPipeWin : public AgentPipe {
 public:
  AgentPipeWin(Listener* listener, std::string name) : listener_(listener), name_(std::move(name)) {}
  ~AgentPipeWin() override {
    // The threads end by themselves. Waiting for them is not allowed on the UI thread, and what they still say goes nowhere.
    SetEvent(stop_->Get());
    for (auto& [number, peer] : peers_) listener_->OnGone(peer.get());
  }

  bool Start() {
    std::optional<base::win::SecurityDescriptor> rights = OnlyThisUser();
    if (!stop_->Get() || !rights) return false;
    SECURITY_DESCRIPTOR descriptor = rights->ToAbsolute();
    SECURITY_ATTRIBUTES security{sizeof(security), &descriptor, FALSE};
    const std::wstring wide = base::UTF8ToWide(name_);
    int lines = 0;
    for (int i = 0; i < kLines; i++) {
      // The first one fails when somebody else already has a pipe with this name.
      const HANDLE pipe = CreateNamedPipeW(wide.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (i ? 0 : FILE_FLAG_FIRST_PIPE_INSTANCE),
                                           PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, kLines, kBuffer, kBuffer, 0, &security);
      if (pipe == INVALID_HANDLE_VALUE) {
        PLOG(ERROR) << "C1: no pipe for agents";
        break;
      }
      // Deletes itself at the end of its thread.
      auto line = std::make_unique<Line>(weak_.GetWeakPtr(), i, base::MakeRefCounted<Handle>(pipe, stop_));
      if (!base::PlatformThread::CreateNonJoinable(0, line.get())) break;
      line.release();
      lines++;
    }
    return lines > 0;
  }
  const std::string& name() const override { return name_; }

 private:
  // Serves one program after the other.
  class Line : public base::PlatformThread::Delegate {
   public:
    Line(base::WeakPtr<AgentPipeWin> owner, int number, scoped_refptr<Handle> handle)
        : owner_(std::move(owner)), number_(number), handle_(std::move(handle)) {}
    void ThreadMain() override {
      const std::unique_ptr<Line> self(this);
      base::PlatformThread::SetName("C1Agent");
      while (handle_->Connect()) {
        Tell(&AgentPipeWin::OnConnected, handle_);
        Listen();
        Tell(&AgentPipeWin::OnClosed);
        handle_->Disconnect();
      }
    }

   private:
    void Listen() {
      std::vector<char> piece(kBuffer);
      std::string message;
      while (const size_t n = handle_->Read(piece)) {
        std::string_view rest(piece.data(), n);
        for (size_t end; (end = rest.find('\0')) != rest.npos; rest.remove_prefix(end + 1)) {
          message.append(rest.substr(0, end));
          Tell(&AgentPipeWin::OnText, std::exchange(message, {}));
        }
        message.append(rest);
        if (message.size() > kLongest) return;
      }
    }
    template <typename Method, typename... Args>
    void Tell(Method method, Args... args) {
      ui_->PostTask(FROM_HERE, base::BindOnce(method, owner_, number_, std::move(args)...));
    }
    const scoped_refptr<base::SequencedTaskRunner> ui_ = base::SequencedTaskRunner::GetCurrentDefault();
    const base::WeakPtr<AgentPipeWin> owner_;
    const int number_;
    const scoped_refptr<Handle> handle_;
  };

  void OnConnected(int line, scoped_refptr<Handle> handle) {
    auto& peer = peers_[line] = std::make_unique<PeerWin>(std::move(handle));
    listener_->OnPeer(peer.get());
  }
  void OnText(int line, std::string message) {
    if (auto it = peers_.find(line); it != peers_.end()) listener_->OnMessage(it->second.get(), std::move(message));
  }
  void OnClosed(int line) {
    auto it = peers_.find(line);
    if (it == peers_.end()) return;
    listener_->OnGone(it->second.get());
    peers_.erase(it);
  }

  const raw_ptr<Listener> listener_;
  const std::string name_;
  const scoped_refptr<Stop> stop_ = base::MakeRefCounted<Stop>();
  std::map<int, std::unique_ptr<PeerWin>> peers_;
  base::WeakPtrFactory<AgentPipeWin> weak_{this};
};

}  // namespace

// static
std::unique_ptr<AgentPipe> AgentPipe::Open(Listener* listener) {
  // A name nobody can guess, so that no other program can wait there first.
  auto pipe = std::make_unique<AgentPipeWin>(listener, "\\\\.\\pipe\\c1-" + base::UnguessableToken::Create().ToString());
  if (!pipe->Start()) return nullptr;
  return pipe;
}

}  // namespace c1
