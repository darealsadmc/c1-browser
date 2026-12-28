#ifndef BRAVE_COMPONENTS_C1_SWITCHES_H_
#define BRAVE_COMPONENTS_C1_SWITCHES_H_

#include <cstdint>

namespace c1 {

// Browser process: the file to write. Page processes get it with no value, so they never learn the path.
inline constexpr char kRecordSwitch[] = "c1-record";
inline constexpr uint64_t kRingCapacity = 16 << 20;

}  // namespace c1

#endif  // BRAVE_COMPONENTS_C1_SWITCHES_H_
