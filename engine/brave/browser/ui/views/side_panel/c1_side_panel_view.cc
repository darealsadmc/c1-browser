#include "brave/browser/ui/views/side_panel/c1_side_panel_view.h"

#include "brave/browser/c1/interface.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/navigator/browser_navigator.h"
#include "chrome/browser/ui/navigator/browser_navigator_params.h"
#include "content/public/browser/web_contents.h"
#include "ui/base/metadata/metadata_impl_macros.h"
#include "ui/base/mojom/window_open_disposition.mojom.h"
#include "ui/base/page_transition_types.h"
#include "url/gurl.h"

namespace c1 {

// static
std::unique_ptr<views::View> SidePanelView::Create(
    BrowserWindowInterface* browser,
    SidePanelEntryScope& scope) {
  return std::make_unique<SidePanelView>(browser);
}

SidePanelView::SidePanelView(BrowserWindowInterface* browser)
    : views::WebView(browser->GetProfile()), browser_(browser) {
  LoadInitialURL(GURL(kInterfaceUrl));
}

SidePanelView::~SidePanelView() = default;

content::WebContents* SidePanelView::AddNewContents(
    content::WebContents* source,
    std::unique_ptr<content::WebContents> new_contents,
    const GURL& target_url,
    ui::mojom::WindowOpenDisposition disposition,
    const blink::mojom::WindowFeatures& window_features,
    bool user_gesture,
    bool* was_blocked) {
  NavigateParams params(browser_, target_url, ui::PAGE_TRANSITION_LINK);
  params.disposition = ui::mojom::WindowOpenDisposition::kNewForegroundTab;
  params.user_gesture = user_gesture;
  Navigate(&params);
  return params.navigated_or_inserted_contents;
}

BEGIN_METADATA(SidePanelView)
END_METADATA

}  // namespace c1
