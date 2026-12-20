import UIKit
import Capacitor
import GoogleSignIn

/// 視窗負責人（2026-12-20）。
///
/// 用 iOS 27 SDK（Xcode 27）打包的 App 一定要用「場景」方式啟動，沒有的話在 iOS 27 上一打開就閃退——
/// 1.0.75（Build 568）就是這樣被 App Review 以 2.1(a) 退回（蘋果 TN3187）。
/// 宣告在 Info.plist 的 UIApplicationSceneManifest；畫面仍由 Main.storyboard 建立，這裡不自己開第二個。
///
/// 改成場景後，系統不再呼叫 AppDelegate 的「進前景／離開前景／開網址」那幾支，全部改走這裡。
class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    /// 系統依 Main.storyboard 建好視窗後會放進來
    var window: UIWindow?

    /// 離開前景時蓋在整個 App 上的遮罩（資安檢測 4.1.2.3.9：App 切換畫面不可露出內容）。
    /// 直接用啟動畫面那一張，不另做素材；健康、用藥、對話內容不會留在系統的 App 切換縮圖裡。
    private var privacyCover: UIView?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        // 啟動畫面外掛還是從 AppDelegate 問主視窗，這裡補給它
        (UIApplication.shared.delegate as? AppDelegate)?.window = window
        // App 關著時點通知打開：資料改從這裡來（以前在 didFinishLaunching 的 launchOptions）
        if let response = connectionOptions.notificationResponse {
            MuneaNotificationBridge.storePending(response.notification.request.content.userInfo)
        }
        // App 關著時被網址打開（登入回跳、邀請連結）：外殼會等網頁準備好再交過去
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        let forApp = URLContexts.filter { !GIDSignIn.sharedInstance.handle($0.url) }
        if !forApp.isEmpty {
            SceneDelegateProxy.shared.scene(scene, openURLContexts: forApp)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    func sceneWillResignActive(_ scene: UIScene) {
        // 叫出 App 切換畫面、下拉控制中心、系統付款單跳出時都會走到這裡：先把內容遮住。
        // 通話不受影響——遮罩只是蓋一層畫面，聲音與網頁照常跑。
        showPrivacyCover()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        // 系統在這之後才拍 App 切換縮圖；保險起見再確認一次遮罩在。
        showPrivacyCover()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        hidePrivacyCover()
    }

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
}
