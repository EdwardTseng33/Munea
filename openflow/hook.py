# 只給截圖用：在 App 裡掛一支「照檔案做事」的小工具，並把頂端有哪些系統圖層寫出來。不進正式 App。
import sys
p = 'ios/App/App/MuneaViewController.swift'
s = open(p, encoding='utf-8').read()
k = '        vault.attach(to: webView, serverURL: bridge?.config.serverURL)\n'
assert s.count(k) == 1
s = s.replace(k, k + '        DispatchQueue.main.async { [weak self] in EdgeProbe.start(self?.webView) }\n')
s += """
final class EdgeProbe {
    static var timer: Timer?
    static func walk(_ v: UIView, _ depth: Int, _ out: inout [String]) {
        let f = v.convert(v.bounds, to: nil)
        let n = String(describing: type(of: v))
        let named = ["Pocket", "Edge", "Effect", "Glass", "Extension"].contains { n.contains($0) }
        if named || (f.minY <= 1 && f.height > 0 && f.height <= 130 && f.width > 250) {
            out.append("  d\(depth) \(n) frame=\(Int(f.minX)),\(Int(f.minY)),\(Int(f.width)),\(Int(f.height)) hidden=\(v.isHidden) alpha=\(v.alpha) bg=\(v.backgroundColor.map { String(describing: $0) } ?? "-")")
        }
        for c in v.subviews { walk(c, depth + 1, &out) }
    }
    static func start(_ web: WKWebView?) {
        guard let web = web else { return }
        if #available(iOS 26.0, *) {
            let e = ProcessInfo.processInfo.environment["EDGE"]
            if e == "hard" { web.scrollView.topEdgeEffect.style = .hard }
            if e == "lighthide" { web.scrollView.topEdgeEffect.isHidden = true; web.scrollView.bottomEdgeEffect.isHidden = true }
            if e == "light" || e == "lighthide" { for d in [0.0, 1.0, 3.0] { DispatchQueue.main.asyncAfter(deadline: .now() + d) { web.window?.overrideUserInterfaceStyle = .light } } }
            if e == "soft" { web.scrollView.topEdgeEffect.style = .soft }
        }
        let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
            let f = dir.appendingPathComponent("cmd.js")
            guard let js = try? String(contentsOf: f, encoding: .utf8) else { return }
            try? FileManager.default.removeItem(at: f)
            web.evaluateJavaScript(js) { r, err in
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
                    let sv = web.scrollView
                    var out = ["js=\(r.map { String(describing: $0) } ?? "nil") err=\(err.map { String(describing: $0) } ?? "-")"]
                    out.append("  dark=\(web.traitCollection.userInterfaceStyle == .dark) offset=\(sv.contentOffset.y) inset=\(sv.contentInset.top) adj=\(sv.adjustedContentInset.top) content=\(Int(sv.contentSize.height))/\(Int(sv.bounds.height)) opaque=\(web.isOpaque) bg=\(web.backgroundColor.map { String(describing: $0) } ?? "-") under=\(String(describing: web.underPageBackgroundColor))")
                    if #available(iOS 26.0, *) { out.append("  topEdge hidden=\(sv.topEdgeEffect.isHidden) style=\(sv.topEdgeEffect.style)") }
                    if let w = web.window { walk(w, 0, &out) }
                    try? out.joined(separator: "\\n").write(to: dir.appendingPathComponent("out.txt"), atomically: true, encoding: .utf8)
                }
            }
        }
    }
}
"""
open(p, 'w', encoding='utf-8').write(s)
