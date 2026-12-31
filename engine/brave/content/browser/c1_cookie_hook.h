#ifndef BRAVE_CONTENT_BROWSER_C1_COOKIE_HOOK_H_
#define BRAVE_CONTENT_BROWSER_C1_COOKIE_HOOK_H_

#include <string_view>

#include "content/common/content_export.h"
#include "services/network/public/mojom/cookie_access_observer.mojom-forward.h"

namespace content {
class RenderFrameHost;
}

namespace c1 {

// The network service puts this and its own number of the request where a debugger's id would stand, see C1CookieRequest().
inline constexpr std::string_view kOwnRequest = "c1:";

// Called on the UI thread with every cookie a page or a server tried to set or read, and what became of it. `content` may not know
// the recorder, so the recorder puts itself here. Null when nothing is recorded.
using CookieHook = void (*)(content::RenderFrameHost&, const network::mojom::CookieAccessDetails&);
CONTENT_EXPORT extern CookieHook g_cookie_hook;

}  // namespace c1

#endif  // BRAVE_CONTENT_BROWSER_C1_COOKIE_HOOK_H_
