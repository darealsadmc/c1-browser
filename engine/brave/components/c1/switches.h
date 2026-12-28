#ifndef BRAVE_COMPONENTS_C1_SWITCHES_H_
#define BRAVE_COMPONENTS_C1_SWITCHES_H_

#include <cstdint>

namespace c1 {

// Browser process: the file to write. Page processes get it with no value, so they never learn the path.
inline constexpr char kRecordSwitch[] = "c1-record";
// Browser process: a folder. Everything is recorded into numbered parts; the oldest are removed when all of them are too large.
inline constexpr char kRecordFolderSwitch[] = "c1-record-folder";
inline constexpr char kPartMegabytesSwitch[] = "c1-record-part-mb";
inline constexpr char kKeepMegabytesSwitch[] = "c1-record-keep-mb";
inline constexpr uint64_t kRingCapacity = 16 << 20;

}  // namespace c1

#endif  // BRAVE_COMPONENTS_C1_SWITCHES_H_
