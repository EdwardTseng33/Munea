import UIKit
import UserNotifications

/// Native bridge copy lives in the already-packaged InfoPlist.strings table so
/// permission prompts, plugin errors, local notifications, and export filenames
/// follow the user's iOS App Language without adding a separate Xcode resource.
func muneaNativeText(_ key: String, _ fallback: String) -> String {
    Bundle.main.localizedString(forKey: key, value: fallback, table: "InfoPlist")
}

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {

    /// 主視窗由 SceneDelegate 建好後放進來（啟動畫面外掛會從這裡問）。進出前景、開網址也都在 SceneDelegate。
    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        if let payload = launchOptions?[.remoteNotification] as? [AnyHashable: Any] {
            MuneaNotificationBridge.storePending(payload)
        }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        MuneaNotificationBridge.publishRemoteToken(token)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        MuneaNotificationBridge.publishRegistrationError(error.localizedDescription)
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        MuneaNotificationBridge.publish(notification.request.content.userInfo, event: .received)
        completionHandler([.banner, .sound, .badge])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        MuneaNotificationBridge.publish(response.notification.request.content.userInfo, event: .opened, persistForLaunch: true)
        completionHandler()
    }
}
