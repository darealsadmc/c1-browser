#ifndef BRAVE_COMPONENTS_C1_SWITCHES_H_
#define BRAVE_COMPONENTS_C1_SWITCHES_H_

#include <cstdint>

namespace c1 {

// Browser process: the file to write. Page processes get it with no value or with kPrivateWindow, so
// they never learn the path.
inline constexpr char kRecordSwitch[] = "c1-record";
// Browser process: record nothing. Without any of these switches C1 records into a folder of its profile and removes that on closing.
inline constexpr char kNoRecordSwitch[] = "c1-no-record";
// Browser process: a folder. Everything is recorded into numbered parts; the oldest are removed when all of them are too large.
inline constexpr char kRecordFolderSwitch[] = "c1-record-folder";
inline constexpr char kPartMegabytesSwitch[] = "c1-record-part-mb";
inline constexpr char kKeepMegabytesSwitch[] = "c1-record-keep-mb";
// Browser process: where the files of chrome://c1 are, when that is not the folder "c1-interface" beside the program.
inline constexpr char kInterfaceFolderSwitch[] = "c1-interface";
// Browser process: also record private windows, which are left out otherwise.
inline constexpr char kRecordPrivateSwitch[] = "c1-record-private";
inline constexpr char kPrivateWindow[] = "private";
// Browser process: record every call of these sites, with line and values and without a limit: "example.com,localhost:8080", or every site
// when nothing follows. Such pages are slower and their recordings large. Page processes get the same sites, spelled as in addresses.
inline constexpr char kRecordAllSwitch[] = "c1-record-all";
// Browser process: a file made by src/tape.js. Pages are told what it says. Page processes get the switch with no value. It only works while
// recording, and only in a browser that can reach no server: what was recorded must not be given to one as if it were new.
inline constexpr char kReplaySwitch[] = "c1-replay";
// Browser and page processes: do not wait for a timer that comes next in the recording.
inline constexpr char kReplayFastSwitch[] = "c1-replay-fast";
// Browser and page processes, with a replay: what V8's interpreter hook writes, see core/c1/trace.cc. Everything then runs in the interpreter.
inline constexpr char kTraceSwitch[] = "c1-trace";
inline constexpr char kResolverSwitch[] = "host-resolver-rules";  // Chromium's
inline constexpr char kNoServers[] = "MAP * ~NOTFOUND";
inline constexpr uint64_t kRingCapacity = 16 << 20;

}  // namespace c1

#endif  // BRAVE_COMPONENTS_C1_SWITCHES_H_
