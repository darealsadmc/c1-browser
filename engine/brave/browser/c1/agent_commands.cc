#include "brave/browser/c1/agent_commands.h"

#include <algorithm>
#include <array>
#include <utility>
#include <vector>

#include "base/json/json_writer.h"
#include "base/strings/strcat.h"
#include "base/strings/string_split.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"

namespace c1 {
namespace {

// Left out on purpose, although tools might like them:
// - Network, Fetch, Storage: cookies and answers of any site, also of one that is hidden from agents.
// - Runtime.enable, Debugger, and every way to name a context: they lead into the scripts of extensions, which may do more than a page.
// - Target.sendMessageToTarget, setAutoAttach, attachToBrowserTarget, exposeDevToolsProtocol: other ways in, past this list.
// - Page.setDownloadBehavior, DOM.setFileInputFiles, Input.dispatchDragEvent: files of this computer.
constexpr auto kCommands = std::to_array<AgentCommand>({
    {"Browser.getVersion", false, false, ""},
    {"Target.activateTarget", false, false, "targetId"},
    {"Target.attachToTarget", false, false, "targetId flatten"},
    {"Target.closeTarget", false, true, "targetId"},
    {"Target.createTarget", false, true, "url left top width height windowState newWindow background focus"},
    {"Target.detachFromTarget", false, false, "sessionId"},
    {"Target.getTargetInfo", false, false, "targetId"},
    {"Target.getTargets", false, false, "filter"},
    {"Target.setDiscoverTargets", false, false, "discover filter"},

    {"Accessibility.disable", true, false, ""},
    {"Accessibility.enable", true, false, ""},
    {"Accessibility.getFullAXTree", true, false, "depth frameId"},
    {"Accessibility.getPartialAXTree", true, false, "nodeId backendNodeId objectId fetchRelatives"},
    {"Accessibility.queryAXTree", true, false, "nodeId backendNodeId objectId accessibleName role"},
    {"DOM.describeNode", true, false, "nodeId backendNodeId objectId depth pierce"},
    {"DOM.disable", true, false, ""},
    {"DOM.enable", true, false, ""},
    {"DOM.focus", true, false, "nodeId backendNodeId objectId"},
    {"DOM.getBoxModel", true, false, "nodeId backendNodeId objectId"},
    {"DOM.getContentQuads", true, false, "nodeId backendNodeId objectId"},
    {"DOM.getDocument", true, false, "depth pierce"},
    {"DOM.getOuterHTML", true, false, "nodeId backendNodeId objectId includeShadowDOM"},
    {"DOM.querySelector", true, false, "nodeId selector"},
    {"DOM.querySelectorAll", true, false, "nodeId selector"},
    {"DOM.resolveNode", true, false, "nodeId backendNodeId objectGroup"},
    {"DOM.scrollIntoViewIfNeeded", true, false, "nodeId backendNodeId objectId rect"},
    {"DOMSnapshot.captureSnapshot", true, false, "computedStyles includePaintOrder includeDOMRects includeBlendedBackgroundColors includeTextColorOpacities"},
    {"Emulation.setAutomationOverride", true, false, "enabled"},
    {"Input.dispatchKeyEvent", true, true,
     "type modifiers timestamp text unmodifiedText keyIdentifier code key windowsVirtualKeyCode nativeVirtualKeyCode autoRepeat isKeypad isSystemKey location commands"},
    {"Input.dispatchMouseEvent", true, true, "type x y modifiers timestamp button buttons clickCount force tangentialPressure tiltX tiltY twist deltaX deltaY pointerType"},
    {"Input.dispatchTouchEvent", true, true, "type touchPoints modifiers timestamp"},
    {"Input.insertText", true, true, "text"},
    {"Page.bringToFront", true, true, ""},
    {"Page.captureScreenshot", true, false, "format quality clip fromSurface captureBeyondViewport optimizeForSpeed"},
    {"Page.close", true, true, ""},
    {"Page.disable", true, false, ""},
    {"Page.enable", true, false, ""},
    {"Page.getFrameTree", true, false, ""},
    {"Page.getLayoutMetrics", true, false, ""},
    {"Page.getNavigationHistory", true, false, ""},
    {"Page.handleJavaScriptDialog", true, true, "accept promptText"},
    {"Page.navigate", true, true, "url frameId"},
    {"Page.navigateToHistoryEntry", true, true, "entryId"},
    {"Page.reload", true, true, "ignoreCache"},
    {"Page.setLifecycleEventsEnabled", true, false, "enabled"},
    {"Runtime.awaitPromise", true, false, "promiseObjectId returnByValue generatePreview"},
    {"Runtime.callFunctionOn", true, true, "functionDeclaration objectId arguments silent returnByValue generatePreview userGesture awaitPromise objectGroup throwOnSideEffect"},
    {"Runtime.evaluate", true, true,
     "expression objectGroup silent returnByValue generatePreview userGesture awaitPromise throwOnSideEffect timeout disableBreaks replMode allowUnsafeEvalBlockedByCSP"},
    {"Runtime.getProperties", true, false, "objectId ownProperties accessorPropertiesOnly generatePreview nonIndexedPropertiesOnly"},
    {"Runtime.releaseObject", true, false, "objectId"},
    {"Runtime.releaseObjectGroup", true, false, "objectGroup"},
});

// A copy with every text at most `most` bytes long, and lists cut to match.
base::Value Shorter(const base::Value& value, size_t most) {
  if (value.is_string() && value.GetString().size() > most) {
    return base::Value(base::StrCat({base::TruncateUTF8ToByteSize(value.GetString(), most), "…"}));
  }
  if (value.is_list()) {
    base::ListValue list;
    for (const base::Value& item : value.GetList()) {
      if (list.size() * 8 >= most) break;
      list.Append(Shorter(item, most));
    }
    return base::Value(std::move(list));
  }
  if (value.is_dict()) {
    base::DictValue dict;
    for (const auto [key, item] : value.GetDict()) dict.Set(key, Shorter(item, most));
    return base::Value(std::move(dict));
  }
  return value.Clone();
}

}  // namespace

const AgentCommand* FindAgentCommand(std::string_view method, bool on_page) {
  const auto found = std::ranges::find_if(kCommands, [&](const AgentCommand& c) { return c.method == method && c.on_page == on_page; });
  return found == kCommands.end() ? nullptr : &*found;
}

std::string_view WrongParam(const AgentCommand& command, const base::DictValue& params) {
  const std::vector<std::string_view> known = base::SplitStringPiece(command.params, " ", base::KEEP_WHITESPACE, base::SPLIT_WANT_NONEMPTY);
  for (const auto [name, value] : params) if (!std::ranges::contains(known, name)) return name;
  return {};
}

bool WorthTelling(const AgentCommand& command, const base::DictValue& params) {
  const std::string* type = params.FindString("type");
  return command.told && !(command.method == "Input.dispatchMouseEvent" && type && *type == "mouseMoved");
}

std::string DetailsOf(const base::DictValue& params) {
  constexpr size_t kMost = 4000;
  const base::Value all(params.Clone());
  for (size_t most = kMost; most >= 16; most /= 2) {
    const std::string json = base::WriteJson(Shorter(all, most)).value_or("{}");
    if (base::UTF8ToUTF16(json).size() <= kMost) return json;
  }
  return R"({"cut":true})";
}

}  // namespace c1
