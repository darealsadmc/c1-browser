#ifndef BRAVE_BROWSER_UI_VIEWS_SIDE_PANEL_C1_SIDE_PANEL_VIEW_H_
#define BRAVE_BROWSER_UI_VIEWS_SIDE_PANEL_C1_SIDE_PANEL_VIEW_H_

#include <memory>

#include "base/memory/raw_ptr.h"
#include "ui/base/metadata/metadata_header_macros.h"
#include "ui/views/controls/webview/webview.h"

class BrowserWindowInterface;
class SidePanelEntryScope;

namespace c1 {

// The C1 page beside the site it is about.
class SidePanelView : public views::WebView {
  METADATA_HEADER(SidePanelView, views::WebView)

 public:
  static std::unique_ptr<views::View> Create(BrowserWindowInterface* browser,
                                             SidePanelEntryScope& scope);

  explicit SidePanelView(BrowserWindowInterface* browser);
  SidePanelView(const SidePanelView&) = delete;
  SidePanelView& operator=(const SidePanelView&) = delete;
  ~SidePanelView() override;

  // views::WebView: what the page opens becomes a tab of this window.
  content::WebContents* AddNewContents(
      content::WebContents* source,
      std::unique_ptr<content::WebContents> new_contents,
      const GURL& target_url,
      ui::mojom::WindowOpenDisposition disposition,
      const blink::mojom::WindowFeatures& window_features,
      bool user_gesture,
      bool* was_blocked) override;

 private:
  const raw_ptr<BrowserWindowInterface> browser_;
};

}  // namespace c1

#endif  // BRAVE_BROWSER_UI_VIEWS_SIDE_PANEL_C1_SIDE_PANEL_VIEW_H_
