#!/usr/bin/env bash
# 資安檢測 L3 自我驗證（2026-12-21）：在 macOS 上用 App 裡「同一份」憑證綁定程式（MuneaViewController.swift 的 CertPins），
# 對真主機的憑證鏈跑一次，確認 iOS 這邊算公鑰雜湊的方式跟 Android／openssl 一致：
#   自家 5 台主機 → 要「在清單內、而且對上綁定公鑰」；www.apple.com（別家憑證機構）→ 要「對不上」。
# 這驗的是判斷邏輯；App 內網頁真的有走到這段，要靠模擬器或真機。
set -euo pipefail
WORK="$(mktemp -d)"
SRC=ios/App/App/MuneaViewController.swift
awk '/^enum CertPins \{/{f=1} /^\/\/\/ 手機端本機資料加密儲存/{f=0} f{print}' "$SRC" > "$WORK/certpins.swift"
grep -q "static func evaluate" "$WORK/certpins.swift" || { echo "抽不出 CertPins"; exit 1; }
{ echo 'import Foundation'; echo 'import Security'; echo 'import CryptoKit'; cat "$WORK/certpins.swift"; } > "$WORK/a.swift"
HOSTS=$(python3 -c 'import json;print(" ".join(h["host"] for h in json.load(open("deploy/cert-pins/pins.json"))["hosts"]))')
cat > "$WORK/main.swift" <<'SWIFT'
import Foundation
import Security
final class Probe: NSObject, URLSessionDelegate {
    var line = ""
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = space.serverTrust else {
            completionHandler(.performDefaultHandling, nil); return
        }
        line = "covered=\(CertPins.covers(space.host)) pinned=\(CertPins.evaluate(trust))"
        completionHandler(.cancelAuthenticationChallenge, nil)
    }
}
let args = Array(CommandLine.arguments.dropFirst())
var bad = 0
for arg in args {
    let parts = arg.split(separator: "=", maxSplits: 1)
    let host = String(parts[0]); let expect = String(parts[1])
    let probe = Probe()
    let session = URLSession(configuration: .ephemeral, delegate: probe, delegateQueue: nil)
    let sem = DispatchSemaphore(value: 0)
    session.dataTask(with: URL(string: "https://\(host)/")!) { _, _, _ in sem.signal() }.resume()
    _ = sem.wait(timeout: .now() + 30)
    let ok = probe.line == expect
    if !ok { bad += 1 }
    print("\(ok ? "✓" : "✗") \(host): \(probe.line.isEmpty ? "沒拿到憑證" : probe.line)（應該 \(expect)）")
}
exit(Int32(bad))
SWIFT
swiftc -O -o "$WORK/pincheck" "$WORK/a.swift" "$WORK/main.swift"
ARGS=()
for h in $HOSTS; do ARGS+=("$h=covered=true pinned=true"); done
ARGS+=("www.apple.com=covered=false pinned=false")
"$WORK/pincheck" "${ARGS[@]}"
