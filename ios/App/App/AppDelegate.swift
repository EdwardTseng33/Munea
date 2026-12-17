import UIKit
import Capacitor
import GoogleSignIn
import UserNotifications

/// Native bridge copy lives in the already-packaged InfoPlist.strings table so
/// permission prompts, plugin errors, local notifications, and export filenames
/// follow the user's iOS App Language without adding a separate Xcode resource.
func muneaNativeText(_ key: String, _ fallback: String) -> String {
    Bundle.main.localizedString(forKey: key, value: fallback, table: "InfoPlist")
}

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {

    var window: UIWindow?

    /// 離開前景時蓋在整個 App 上的遮罩（資安檢測 4.1.2.3.9：App 切換畫面不可露出內容）。
    /// 直接用啟動畫面那一張，不另做素材；健康、用藥、對話內容不會留在系統的 App 切換縮圖裡。
    private var privacyCover: UIView?

    private func showPrivacyCover() {
        guard privacyCover == nil, let window = self.window else { return }
        let cover: UIView
        if let launchView = UIStoryboard(name: "LaunchScreen", bundle: nil).instantiateInitialViewController()?.view {
            cover = launchView
        } else {
            cover = UIView()
            cover.backgroundColor = .systemBackground
        }
        cover.frame = window.bounds
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.isUserInteractionEnabled = false
        cover.accessibilityElementsHidden = true
        window.addSubview(cover)
        privacyCover = cover
    }

    private func hidePrivacyCover() {
        privacyCover?.removeFromSuperview()
        privacyCover = nil
    }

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

    func applicationWillResignActive(_ application: UIApplication) {
        // 叫出 App 切換畫面、下拉控制中心、系統付款單跳出時都會走到這裡：先把內容遮住。
        // 通話不受影響——遮罩只是蓋一層畫面，聲音與網頁照常跑。
        showPrivacyCover()
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // 系統在這之後才拍 App 切換縮圖；保險起見再確認一次遮罩在。
        showPrivacyCover()
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        hidePrivacyCover()
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        if GIDSignIn.sharedInstance.handle(url) {
            return true
        }
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Called when the app was launched with an activity, including Universal Links.
        // Feel free to add additional processing here, but if you want the App API to support
        // tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}
