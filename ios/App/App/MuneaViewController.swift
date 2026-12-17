import UIKit
import Capacitor
import WebKit
import CryptoKit
import Security

/// 沐寧主畫面：明確把 App 自帶的原生外掛掛上橋（不靠自動掃描，保證載入）
class MuneaViewController: CAPBridgeViewController {
    /// 本機資料加密儲存（資安檢測 4.1.2.3.6）。跟著主畫面活著，網頁載入前就要準備好。
    private let vault = MuneaVault()

    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(HealthPlugin())
        bridge?.registerPluginInstance(StorePlugin())
        bridge?.registerPluginInstance(NotifyPlugin())
        bridge?.registerPluginInstance(AppleSignInPlugin())
        bridge?.registerPluginInstance(GoogleSignInPlugin())
        bridge?.registerPluginInstance(ExportPlugin())
        bridge?.registerPluginInstance(KeepAwakePlugin())
        bridge?.registerPluginInstance(AudioSessionPlugin())
        // capacitorDidLoad 在網頁開始載入之前（loadView 裡叫的，載入在 viewDidLoad），這時掛上去趕得上第一支程式
        vault.attach(to: webView, serverURL: bridge?.config.serverURL)
    }
}

/// 手機端本機資料加密儲存（資安檢測 4.1.2.3.6／4.1.2.3.14 · 2026-12-16）。
///
/// 網頁層的 localStorage 在安裝版會被 web/src/secure-store.js 換成記憶體替身：
///  - 開 App：這裡把加密檔全部解開，用「文件開始時執行的程式」交給網頁（window.__muneaVaultBoot）。
///  - 之後每一次寫入、刪除：網頁用訊息通道 muneaVault 交回來，這裡用 AES-256-GCM 加密後才落地。
///
/// 金鑰：CryptoKit 產生的 256 位元隨機金鑰，存在 Keychain（這台裝置才讀得到、不跟著備份走）。
/// 加密檔放在 Application Support/MuneaVault，並標成不進 iCloud／電腦備份。
/// 這裡不寫任何紀錄（log），資料與金鑰都不會出現在系統日誌。
final class MuneaVault: NSObject, WKScriptMessageHandler {
    private static let bootMarker = "/*munea-vault-boot*/"
    private static let handlerName = "muneaVault"
    private static let keychainService = "net.munea.app.vault"
    private static let keychainAccount = "data-key-v1"
    private static let itemExtension = "bin"

    private let ioQueue = DispatchQueue(label: "net.munea.app.vault.io", qos: .userInitiated)
    private let directory: URL
    private var key: SymmetricKey?
    private var items: [String: String] = [:]
    private var usable = false
    /// 用不了的原因代號（只有代號，例如 keychain-read:-34018），交給網頁層方便查問題；不含任何資料
    private var failure = ""
    private weak var webView: WKWebView?
    private var allowedScheme = "capacitor"
    private var allowedHost = "localhost"
    private var refreshPending = false

    override init() {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        directory = base.appendingPathComponent("MuneaVault", isDirectory: true)
        super.init()
    }

    func attach(to webView: WKWebView?, serverURL: URL?) {
        guard let webView = webView else { return }
        self.webView = webView
        if let scheme = serverURL?.scheme, !scheme.isEmpty { allowedScheme = scheme.lowercased() }
        if let host = serverURL?.host, !host.isEmpty { allowedHost = host.lowercased() }
        prepare()
        let controller = webView.configuration.userContentController
        controller.add(self, name: Self.handlerName)
        controller.addUserScript(bootScript())
    }

    // MARK: 網頁交回來的寫入

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        // 只收主畫面、而且是 App 自己那一頁送來的
        guard message.name == Self.handlerName, usable, message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol.lowercased() == allowedScheme,
              message.frameInfo.securityOrigin.host.lowercased() == allowedHost,
              let body = message.body as? [String: Any], let op = body["op"] as? String else { return }
        switch op {
        case "set":
            guard let name = body["key"] as? String, let value = body["value"] as? String else { return }
            items[name] = value
            write(name: name, value: value)
        case "remove":
            guard let name = body["key"] as? String else { return }
            items.removeValue(forKey: name)
            let file = fileURL(for: name)
            ioQueue.async { try? FileManager.default.removeItem(at: file) }
        case "clear":
            items.removeAll()
            let folder = directory
            ioQueue.async { MuneaVault.removeItemFiles(in: folder) }
        case "purgeLegacy":
            // 舊版留在 WebView 本機儲存區的明碼已搬進加密儲存；把 WebView 那個舊資料庫檔整個移除，不留殘留。
            // 只移除「本機儲存」這一類，登入用的 Cookie 等其他資料不動。
            webView?.configuration.websiteDataStore.removeData(
                ofTypes: [WKWebsiteDataTypeLocalStorage], modifiedSince: Date.distantPast, completionHandler: {})
            return
        default:
            return
        }
        scheduleBootRefresh()
    }

    // MARK: 開 App 時交給網頁的資料

    private func bootScript() -> WKUserScript {
        let payload: [String: Any] = usable ? ["v": 1, "ok": true, "items": items] : ["v": 1, "ok": false, "why": failure]
        var json = "{\"v\":1,\"ok\":false}"
        if let data = try? JSONSerialization.data(withJSONObject: payload), let text = String(data: data, encoding: .utf8) {
            json = text
        }
        // 這兩個字元在 JSON 裡合法、放進程式碼字串卻可能被當成換行
        json = json.replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        // 只交給 App 自己那一頁；主畫面萬一被帶去別的網址，什麼都拿不到
        let source = Self.bootMarker
            + "if(location.protocol==='" + allowedScheme + ":'&&location.hostname==='" + allowedHost + "'){window.__muneaVaultBoot=" + json + ";}"
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    /// 網頁重新載入時（例如系統把網頁行程回收後自動重載）要拿到最新的資料，
    /// 所以每次有寫入，稍等一下就把「開場交給網頁的那一份」換成新的。
    private func scheduleBootRefresh() {
        if refreshPending { return }
        refreshPending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
            guard let self = self else { return }
            self.refreshPending = false
            guard let controller = self.webView?.configuration.userContentController else { return }
            let others = controller.userScripts.filter { !$0.source.hasPrefix(MuneaVault.bootMarker) }
            controller.removeAllUserScripts()
            others.forEach { controller.addUserScript($0) }
            controller.addUserScript(self.bootScript())
        }
    }

    // MARK: 金鑰與檔案

    private func prepare() {
        let manager = FileManager.default
        do {
            try manager.createDirectory(at: directory, withIntermediateDirectories: true)
            MuneaVault.excludeFromBackup(directory)
        } catch {
            failure = "folder"
            return
        }
        // WebView 自己的資料夾（快取、網站資料）也不要進備份；搬完之後那裡已經沒有個人資料，這是多一道保險
        if let library = manager.urls(for: .libraryDirectory, in: .userDomainMask).first {
            let webKit = library.appendingPathComponent("WebKit", isDirectory: true)
            try? manager.createDirectory(at: webKit, withIntermediateDirectories: true)
            MuneaVault.excludeFromBackup(webKit)
        }

        switch readKey() {
        case .found(let existing):
            key = existing
        case .missing:
            // Keychain 裡沒有金鑰＝第一次使用，或金鑰確定不在了：舊的加密檔沒有鑰匙能開，清掉重新開始
            MuneaVault.removeItemFiles(in: directory)
            key = createKey()
        case .failed(let status):
            // Keychain 暫時讀不到（例如重開機後還沒解鎖過）：這一輪不落地，不動既有的檔
            failure = "keychain-read:\(status)"
            key = nil
        }
        guard let key = key else { return }

        let files = (try? manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == Self.itemExtension {
            guard let data = try? Data(contentsOf: file) else { continue }
            guard let box = try? AES.GCM.SealedBox(combined: data),
                  let plain = try? AES.GCM.open(box, using: key),
                  let entry = (try? JSONSerialization.jsonObject(with: plain)) as? [String: Any],
                  let name = entry["k"] as? String, let value = entry["v"] as? String else {
                // 解不開或格式壞掉的檔，留著也用不了
                try? manager.removeItem(at: file)
                continue
            }
            items[name] = value
        }
        usable = true
    }

    private func write(name: String, value: String) {
        guard let key = key else { return }
        let file = fileURL(for: name)
        ioQueue.async {
            guard let plain = try? JSONSerialization.data(withJSONObject: ["k": name, "v": value]),
                  let sealed = try? AES.GCM.seal(plain, using: key),   // 每次加密 CryptoKit 都會用系統安全亂數產生新的 12 位元組初始向量
                  let combined = sealed.combined else { return }
            try? combined.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    /// 檔名用項目名稱的 SHA-256：檔名本身不透露存了什麼。
    private func fileURL(for name: String) -> URL {
        let digest = SHA256.hash(data: Data(name.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent(digest).appendingPathExtension(Self.itemExtension)
    }

    private static func removeItemFiles(in folder: URL) {
        let manager = FileManager.default
        let files = (try? manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == itemExtension {
            try? manager.removeItem(at: file)
        }
    }

    private static func excludeFromBackup(_ url: URL) {
        var target = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? target.setResourceValues(values)
    }

    private enum KeyLookup {
        case found(SymmetricKey)
        case missing
        case failed(OSStatus)
    }

    private func keychainQuery() -> [String: Any] {
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: Self.keychainAccount
        ]
    }

    private func readKey() -> KeyLookup {
        var query = keychainQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess, let data = result as? Data, data.count == 32 {
            return .found(SymmetricKey(data: data))
        }
        return status == errSecItemNotFound ? .missing : .failed(status)
    }

    private func createKey() -> SymmetricKey? {
        let fresh = SymmetricKey(size: .bits256)   // CryptoKit 用系統安全亂數產生
        var attributes = keychainQuery()
        attributes[kSecValueData as String] = fresh.withUnsafeBytes { Data($0) }
        // 解鎖過一次之後才讀得到；只留在這台裝置，不進備份、不同步到別台
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(attributes as CFDictionary, nil)
        if status != errSecSuccess { failure = "keychain-add:\(status)" }
        return status == errSecSuccess ? fresh : nil
    }
}
