// Which V8 wrote a trace. What a bytecode does is worked out by our own tools from a list of V8's bytecodes, so they have to know that
// it is the same list: src/trace-build.js.
#ifndef C1_ENGINE_V8_BUILD_NAME_H_
#define C1_ENGINE_V8_BUILD_NAME_H_

#include <algorithm>
#include <cstdint>
#include <iomanip>
#include <sstream>
#include <string>
#include <vector>

#include "trace_out.h"
#include "include/v8-initialization.h"
#include "src/flags/flags.h"
#include "src/interpreter/bytecodes.h"

namespace c1 {

// FNV-1a over every bytecode with what it does with the accumulator and the kinds of its operands, sorted by name.
inline uint32_t HashOfBytecodes() {
  using v8::internal::interpreter::Bytecode;
  using v8::internal::interpreter::Bytecodes;
  std::vector<std::string> lines;
  for (int n = 0; n < Bytecodes::kBytecodeCount; n++) {
    const Bytecode b = static_cast<Bytecode>(n);
    std::ostringstream line;
    line << Bytecodes::ToString(b) << ',' << Bytecodes::GetImplicitRegisterUse(b);
    for (int at = 0; at < Bytecodes::NumberOfOperands(b); at++) line << ',' << Bytecodes::GetOperandType(b, at);
    line << ';';
    lines.push_back(line.str());
  }
  std::sort(lines.begin(), lines.end());
  uint32_t hash = 2166136261u;
  for (const std::string& line : lines)
    for (const char c : line) hash = (hash ^ static_cast<uint8_t>(c)) * 16777619u;
  return hash;
}

// `runs`: what ran the code, "ignition" or "liftoff".
inline void WriteBuild(StreamWriter& writer, const TraceHost& host, const char* runs) {
  std::ostringstream json;
  json << R"({"v8":")" << v8::V8::GetVersion() << std::hex << std::setfill('0') << R"(","bytecodes":")" << std::setw(8) << HashOfBytecodes()
       << R"(","flags":")" << std::setw(8) << v8::internal::FlagList::Hash() << R"(","runs":")" << runs << R"("})";
  writer.Begin(Kind::kBuild, 0, host.now ? host.now() : 0).Latin1(Id::kValue, json.str()).Commit();
}

}  // namespace c1

#endif  // C1_ENGINE_V8_BUILD_NAME_H_
