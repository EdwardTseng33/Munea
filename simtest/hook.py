# 只給截圖用：在 App 裡掛一支「照檔案做事」的小工具。不進正式 App。
p='ios/App/App/MuneaViewController.swift'; s=open(p,encoding='utf-8').read()
k='        vault.attach(to: webView, serverURL: bridge?.config.serverURL)\n'
assert s.count(k)==1
s=s.replace(k,k+'        DispatchQueue.main.async { [weak self] in SimSteps.start(self?.webView) }\n')
s+='''
final class SimSteps {
    static var timer: Timer?
    static func start(_ web: WKWebView?) {
        guard let web = web else { return }
        let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
            let f = dir.appendingPathComponent("cmd.js")
            guard let js = try? String(contentsOf: f, encoding: .utf8) else { return }
            try? FileManager.default.removeItem(at: f)
            web.evaluateJavaScript(js) { r, err in
                let out = err.map { "ERR " + String(describing: $0) } ?? r.map { String(describing: $0) } ?? "nil"
                try? out.write(to: dir.appendingPathComponent("out.txt"), atomically: true, encoding: .utf8)
            }
        }
    }
}
'''
open(p,'w',encoding='utf-8').write(s)
