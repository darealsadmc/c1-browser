#include <v8/src/interpreter/interpreter.cc>

#include "src/base/build_config.h"

// C1's hook for replays. Its stubs are written for this one processor and system.
#if V8_HOST_ARCH_X64 && V8_OS_WIN
#include "brave/components/c1/v8/browser.cc"
#include "brave/components/c1/v8/calls.cc"
#include "brave/components/c1/v8/program_copies.cc"
#include "brave/components/c1/v8/steps.cc"
#include "brave/components/c1/v8/tracer.cc"
#include "brave/components/c1/v8/wasm_trace.cc"
#endif
