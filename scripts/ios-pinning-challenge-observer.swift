
// ===== MUNEA iOS SIMULATOR PINNING CHALLENGE OBSERVER (test builds only) =====
// 憑證綁定實測（資安檢測 4.1.4.2.2）：雲端流程（.github/workflows/cert-pinning-check.yml）把這一段
// 接在簽出來的 ios/App/App/MuneaViewController.swift 後面並掛上橋，只在那條流程的模擬器包裡存在，
// 不在版控裡的 App 原始碼中、不會進任何送審的安裝包。
//
// 要回答的問題：App 網頁層（WKWebView）裡的 fetch／WebSocket 建立加密連線時，系統會不會把
// 「這張伺服器憑證要不要信」交給 App 決定（Capacitor 留給外掛的掛點）。
//   - 預設只記錄：每收到一次就印一行，不改變任何行為（回傳 false＝照 Capacitor 原本的處理）。
//   - 流程把 muneaPinObserverCancels 改成 true 的那一版：對有綁定的網域一律回「拒絕」，
//     看網頁層的連線是不是真的因此被擋——被擋＝這個掛點可以拿來做憑證綁定。
private let muneaPinObserverCancels = false

@objc(MuneaPinObserverPlugin)
public class MuneaPinObserverPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MuneaPinObserverPlugin"
    public let jsName = "MuneaPinObserver"
    public let pluginMethods: [CAPPluginMethod] = []

    public override func handleWKWebViewURLAuthenticationChallenge(_ challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) -> Bool {
        let space = challenge.protectionSpace
        let host = space.host
        var chain = 0
        if let trust = space.serverTrust { chain = SecTrustGetCertificateCount(trust) }
        let pinned = host == "run.app" || host.hasSuffix(".run.app") || host == "supabase.co" || host.hasSuffix(".supabase.co")
        let cancel = muneaPinObserverCancels && pinned && space.authenticationMethod == NSURLAuthenticationMethodServerTrust
        CAPLog.print("MUNEA_PIN challenge {\"host\":\"\(host)\",\"method\":\"\(space.authenticationMethod)\",\"chain\":\(chain),\"cancelled\":\(cancel)}")
        if cancel {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return true
        }
        return false
    }
}
