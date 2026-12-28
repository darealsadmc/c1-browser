#include "brave/browser/ui/c1/watcher.h"

#include <utility>

#include "base/functional/bind.h"
#include "base/memory/scoped_refptr.h"
#include "base/strings/utf_string_conversions.h"
#include "brave/browser/c1/interface.h"
#include "brave/browser/c1/rules.h"
#include "chrome/browser/notifications/notification_display_service.h"
#include "chrome/browser/notifications/notification_display_service_factory.h"
#include "chrome/browser/notifications/notification_handler.h"
#include "chrome/browser/ui/navigator/browser_navigator.h"
#include "chrome/browser/ui/navigator/browser_navigator_params.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/web_contents.h"
#include "ui/base/models/image_model.h"
#include "ui/base/page_transition_types.h"
#include "ui/message_center/public/cpp/notification.h"
#include "ui/message_center/public/cpp/notification_delegate.h"
#include "url/gurl.h"

namespace c1 {

Watcher& Watcher::Get() {
  static base::NoDestructor<Watcher> watcher;
  return *watcher;
}

Watcher::Watcher() = default;
Watcher::~Watcher() = default;

void Watcher::Update(content::BrowserContext* context) {
  Profile* profile = Profile::FromBrowserContext(context);
  if (!Rules::Get().watching()) return Stop();
  if (page_ || !profile || profile->IsOffTheRecord()) return;
  content::WebContents::CreateParams params(profile);
  params.initially_hidden = true;
  page_ = content::WebContents::Create(params);
  observation_.Observe(profile);
  page_->GetController().LoadURL(GURL(kWatchUrl), content::Referrer(), ui::PAGE_TRANSITION_AUTO_TOPLEVEL, std::string());
}

void Watcher::Stop() {
  observation_.Reset();
  page_.reset();
}

void Watcher::OnProfileWillBeDestroyed(Profile* profile) { Stop(); }

void Watcher::Notify(content::BrowserContext* context, const std::string& text) {
  Profile* profile = Profile::FromBrowserContext(context);
  if (!profile) return;
  // Pressing it shows what was noticed. The profile is still there: its notifications are closed before it goes away.
  auto show = base::BindRepeating(
      [](Profile* profile) {
        NavigateParams params(profile, GURL(kInterfaceUrl).Resolve("#Watch"), ui::PAGE_TRANSITION_AUTO_TOPLEVEL);
        Navigate(&params);
      },
      base::Unretained(profile));
  // One at a time: a newer one takes the place of the last.
  const message_center::Notification notification(
      message_center::NOTIFICATION_TYPE_SIMPLE, "c1.watch", u"C1", base::UTF8ToUTF16(text), ui::ImageModel(), std::u16string(), GURL(kInterfaceUrl),
      message_center::NotifierId(message_center::NotifierType::SYSTEM_COMPONENT, "c1"), message_center::RichNotificationData(),
      base::MakeRefCounted<message_center::HandleNotificationClickDelegate>(std::move(show)));
  NotificationDisplayServiceFactory::GetForProfile(profile)->Display(NotificationHandler::Type::TRANSIENT, notification, /*metadata=*/nullptr);
}

}  // namespace c1
