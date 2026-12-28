// Decides which browser API calls are written down. Knows nothing of Blink or V8, so it is tested alone.
//
// Some APIs tell a page about its visitor. For those, each calling line and each different result is recorded. All other calls,
// such as building the page, are counted. Both are written the 1st, 2nd, 4th, 8th... time, so a loop of a million calls leaves
// twenty records, and the last one says at least how often it ran. Nothing a page calls goes unmentioned.
#ifndef C1_ENGINE_API_CALLS_H_
#define C1_ENGINE_API_CALLS_H_

#include <algorithm>
#include <cstdint>
#include <span>
#include <string_view>
#include <unordered_map>

namespace c1 {

struct Watch { std::string_view interface_name, names; };  // Names separated by spaces; empty means all of them.
inline constexpr Watch kWatched[] = {
    {"Navigator", ""}, {"WorkerNavigator", ""}, {"NavigatorUAData", ""}, {"PluginArray", ""}, {"Plugin", ""}, {"MimeTypeArray", ""}, {"MimeType", ""}, {"GPU", ""}, {"GPUAdapter", ""}, {"GPUAdapterInfo", ""}, {"GPUSupportedLimits", ""},
    {"Screen", ""}, {"ScreenOrientation", ""}, {"VisualViewport", ""}, {"MediaQueryList", ""}, {"NetworkInformation", ""}, {"BatteryManager", ""},
    {"Window", "innerWidth innerHeight outerWidth outerHeight screenX screenY screenLeft screenTop devicePixelRatio matchMedia getComputedStyle localStorage sessionStorage indexedDB caches cookieStore name crossOriginIsolated isSecureContext openDatabase queryLocalFonts scrollX scrollY pageXOffset pageYOffset btoa"}, {"WorkerGlobalScope", "btoa"},
    {"Document", "cookie referrer hidden visibilityState hasFocus fonts featurePolicy lastModified"},
    {"HTMLCanvasElement", "getContext toDataURL toBlob"}, {"OffscreenCanvas", "getContext convertToBlob"}, {"CanvasRenderingContext2D", "measureText getImageData isPointInPath fillText"}, {"OffscreenCanvasRenderingContext2D", "measureText getImageData isPointInPath fillText"}, {"TextMetrics", ""},
    {"WebGLRenderingContext", "getParameter getExtension getSupportedExtensions getShaderPrecisionFormat getContextAttributes readPixels"}, {"WebGL2RenderingContext", "getParameter getExtension getSupportedExtensions getShaderPrecisionFormat getContextAttributes readPixels getInternalformatParameter"}, {"WebGLShaderPrecisionFormat", ""},
    {"BaseAudioContext", ""}, {"AudioContext", ""}, {"OfflineAudioContext", ""}, {"AnalyserNode", ""}, {"DynamicsCompressorNode", ""}, {"AudioBuffer", ""},
    {"Permissions", ""}, {"PermissionStatus", ""}, {"MediaDevices", ""}, {"MediaDeviceInfo", ""}, {"MediaCapabilities", ""}, {"HTMLMediaElement", "canPlayType"}, {"MediaSource", "isTypeSupported"}, {"MediaRecorder", "isTypeSupported"}, {"SpeechSynthesis", ""}, {"SpeechSynthesisVoice", ""},
    {"RTCPeerConnection", ""}, {"RTCIceCandidate", ""}, {"RTCSessionDescription", ""}, {"Geolocation", ""}, {"GeolocationCoordinates", ""}, {"Gamepad", ""}, {"Keyboard", ""}, {"Notification", ""},
    {"Storage", ""}, {"StorageManager", ""}, {"CookieStore", ""}, {"IDBFactory", ""}, {"CacheStorage", ""}, {"FontFaceSet", ""}, {"FontFace", ""},
    {"Performance", ""}, {"PerformanceTiming", ""}, {"PerformanceNavigation", ""}, {"PerformanceObserver", ""}, {"MemoryInfo", ""}, {"Crypto", "getRandomValues randomUUID"},
    // Not about the visitor: how a payload is put together before it is sent. JSON.stringify comes from V8.
    {"SubtleCrypto", "encrypt sign digest"}, {"TextEncoder", "encode encodeInto"}, {"CompressionStream", ""},
    {"EventTarget", "addEventListener"}, {"Event", "isTrusted timeStamp"}, {"UIEvent", ""}, {"MouseEvent", ""}, {"PointerEvent", ""}, {"WheelEvent", ""}, {"KeyboardEvent", ""}, {"InputEvent", ""}, {"TouchEvent", ""}, {"Touch", ""}, {"DeviceMotionEvent", ""}, {"DeviceMotionEventAcceleration", ""}, {"DeviceOrientationEvent", ""},
    {"Element", "getBoundingClientRect getClientRects clientWidth clientHeight scrollWidth scrollHeight"}, {"HTMLElement", "offsetWidth offsetHeight offsetTop offsetLeft"}, {"Range", "getBoundingClientRect getClientRects"}, {"SVGTextContentElement", "getComputedTextLength getSubStringLength getExtentOfChar"},
};

// Whether a list names this API. `name` as V8 has it: "get userAgent", "set cookie", "toDataURL".
constexpr bool Listed(std::span<const Watch> list, std::string_view interface_name, std::string_view name) {
  if (name.starts_with("get ") || name.starts_with("set ")) name.remove_prefix(4);
  // A constructor carries only its own name.
  if (interface_name.empty()) interface_name = name;
  for (const Watch& w : list) {
    if (w.interface_name != interface_name) continue;
    if (w.names.empty() || interface_name == name) return true;
    for (std::string_view rest = w.names; !rest.empty();) {
      const size_t end = std::min(rest.find(' '), rest.size());
      if (rest.substr(0, end) == name) return true;
      rest.remove_prefix(std::min(end + 1, rest.size()));
    }
    return false;
  }
  return false;
}

// Writing to an API is watched like reading it.
constexpr bool Watched(std::string_view interface_name, std::string_view name) {
  // Listening for input with `onmousemove = ...`, which every element, the document and the window have.
  if (name.starts_with("set on")) {
    for (std::string_view input : {"mouse", "pointer", "touch", "key", "wheel", "scroll", "click", "device"})
      if (name.substr(6).starts_with(input)) return true;
  }
  return Listed(kWatched, interface_name, name);
}

// One per thread.
class ApiCalls {
 public:
  ApiCalls();
  ~ApiCalls();

  // After this many calls of one watched API, looking at every caller would slow the page: it is then only counted.
  static constexpr uint64_t kLookClosely = 2000;
  // Different callers and results kept apart. Past this, calls are still counted per API.
  static constexpr size_t kMaxPlaces = 100000;

  struct Api {
    bool watched = false;
    uint64_t calls = 0, long_bytes = 0;
    bool answered = false;  // Every answer is kept for a replay, see answers.h.
    bool at_source = false;  // The same, but where Blink works it out.
    bool promised = false;  // So is what its promise becomes.
  };

  // Values longer than kShort are kept whole until an API has used up kLongBytes. After that only their start is, so that one API
  // that returns megabytes cannot push everything else out of the ring.
  static constexpr size_t kShort = 1024, kLongBytes = 2 << 20;
  static bool KeepWhole(Api& api, size_t bytes) {
    if (bytes <= kShort) return true;
    if (api.long_bytes + bytes > kLongBytes) return false;
    api.long_bytes += bytes;
    return true;
  }

  // Null the first time this API is seen; then Add it.
  Api* Find(uint64_t key) { auto it = apis_.find(key); return it == apis_.end() ? nullptr : &it->second; }
  Api* Add(uint64_t key, bool watched) { return &apis_.try_emplace(key, Api{watched}).first->second; }

  // Counts a call and says whether the caller and result have to be looked at.
  static bool LookClosely(Api& api) { return ++api.calls <= kLookClosely && api.watched; }
  static bool Write(uint64_t count) { return (count & (count - 1)) == 0; }

  // How often this API was called from this place with this result.
  uint64_t Count(uint64_t key, uint64_t place, uint64_t result) {
    const uint64_t k = Mix(Mix(Mix(0, key), place), result);
    if (auto it = places_.find(k); it != places_.end()) return ++it->second;
    if (places_.size() >= kMaxPlaces) return 0;
    places_.emplace(k, 1);
    return 1;
  }
  static uint64_t Mix(uint64_t h, uint64_t v) {
    h = (h ^ v) * 0x9E3779B97F4A7C15ull;
    return h ^ (h >> 32);
  }

 private:
  std::unordered_map<uint64_t, Api> apis_;
  std::unordered_map<uint64_t, uint64_t> places_;
};
inline ApiCalls::ApiCalls() = default;
inline ApiCalls::~ApiCalls() = default;

}  // namespace c1

#endif  // C1_ENGINE_API_CALLS_H_
