#!/usr/bin/env python3
"""App 憑證綁定守門（資安檢測 L3 4.1.4.2.2 · 2026-12-18）。

唯一來源：deploy/cert-pins/pins.json（要綁的自家主機＋根憑證機構公鑰的 SHA-256）。
它要同步到三個地方，任何一處不一致都會讓這支紅掉：
  1. Android：android/app/src/main/res/xml/network_security_config.xml（整份由這支產生）
  2. iOS 原生連線：ios/App/App/Info.plist 的 NSAppTransportSecurity > NSPinnedDomains
  3. iOS App 內網頁：ios/App/App/MuneaViewController.swift 標記區塊裡的主機與公鑰清單

用法：
  python3 scripts/check-cert-pins.py           只比對三處是否跟 pins.json 一致（不連網）
  python3 scripts/check-cert-pins.py --write   依 pins.json 重寫三處
  python3 scripts/check-cert-pins.py --live    另外連到每台真主機，確認它現在的憑證鏈裡至少有一把綁定的公鑰
                                               （沒有的話 App 一更新就連不上，絕對不能合併）
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PINS_JSON = os.path.join(ROOT, 'deploy', 'cert-pins', 'pins.json')
ANDROID_XML = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'xml', 'network_security_config.xml')
ANDROID_MANIFEST = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'AndroidManifest.xml')
IOS_PLIST = os.path.join(ROOT, 'ios', 'App', 'App', 'Info.plist')
IOS_SWIFT = os.path.join(ROOT, 'ios', 'App', 'App', 'MuneaViewController.swift')
SWIFT_BEGIN = '    // <cert-pins:begin> 這一段由 scripts/check-cert-pins.py --write 產生，改 deploy/cert-pins/pins.json 不要手改'
SWIFT_END = '    // <cert-pins:end>'


def load():
    with open(PINS_JSON, encoding='utf-8') as f:
        data = json.load(f)
    hosts = data['hosts']
    pins = data['pins']
    if len(pins) < 2:
        sys.exit('pins.json 至少要兩把公鑰（一把主要、一把備援）')
    for p in pins:
        raw = base64.b64decode(p['sha256'], validate=True)
        if len(raw) != 32:
            sys.exit('公鑰雜湊長度不對：' + p['name'])
    for h in hosts:
        if not re.fullmatch(r'[a-z0-9.-]+', h['host']):
            sys.exit('主機名稱格式不對：' + h['host'])
        if h['host'].endswith('run.app') and h['subdomains']:
            sys.exit('run.app 是 Google 共用網域，不能連子網域一起綁：' + h['host'])
    return hosts, pins


def android_xml(hosts, pins):
    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<!-- 由 scripts/check-cert-pins.py 加 write 參數產生；要改請改 deploy/cert-pins/pins.json。',
        '     資安檢測 L3 4.1.4.2.2 憑證綁定：自家主機的憑證鏈裡一定要有下列其中一把根憑證機構公鑰，',
        '     否則連線直接失敗（就算手機裝了別人的憑證也一樣）。沒列的網域（Google 登入、字型等）照系統預設。',
        '     不設到期日：設了到期日，過期後綁定自動失效，等於留了一條繞過的路。 -->',
        '<network-security-config>',
        '    <base-config cleartextTrafficPermitted="false" />',
        '    <domain-config cleartextTrafficPermitted="false">',
    ]
    for h in hosts:
        sub = 'true' if h['subdomains'] else 'false'
        lines.append('        <domain includeSubdomains="%s">%s</domain>' % (sub, h['host']))
    lines.append('        <pin-set>')
    for p in pins:
        lines.append('            <!-- %s -->' % p['name'])
        lines.append('            <pin digest="SHA-256">%s</pin>' % p['sha256'])
    lines += ['        </pin-set>', '    </domain-config>', '</network-security-config>', '']
    return '\n'.join(lines)


def plist_pinned_block(hosts, pins, indent='\t\t'):
    out = [indent + '<key>NSPinnedDomains</key>', indent + '<dict>']
    for h in hosts:
        out += [indent + '\t<key>%s</key>' % h['host'], indent + '\t<dict>']
        out += [indent + '\t\t<key>NSIncludesSubdomains</key>', indent + '\t\t<%s/>' % ('true' if h['subdomains'] else 'false')]
        out += [indent + '\t\t<key>NSPinnedCAIdentities</key>', indent + '\t\t<array>']
        for p in pins:
            out += [indent + '\t\t\t<dict>',
                    indent + '\t\t\t\t<key>SPKI-SHA256-BASE64</key>',
                    indent + '\t\t\t\t<string>%s</string>' % p['sha256'],
                    indent + '\t\t\t</dict>']
        out += [indent + '\t\t</array>', indent + '\t</dict>']
    out.append(indent + '</dict>')
    return '\n'.join(out)


def _dict_span(text, start):
    """從 start 位置的 <dict> 找到對應的 </dict>，回傳結束位置。"""
    depth = 0
    for m in re.finditer(r'<dict>|</dict>|<dict/>', text[start:]):
        tok = m.group(0)
        if tok == '<dict>':
            depth += 1
        elif tok == '</dict>':
            depth -= 1
            if depth == 0:
                return start + m.end()
    raise ValueError('plist 的 dict 沒有成對')


def plist_with_pins(text, hosts, pins):
    m = re.search(r'<key>NSAppTransportSecurity</key>\s*<dict>', text)
    if not m:
        raise ValueError('Info.plist 找不到 NSAppTransportSecurity')
    ats_start = text.index('<dict>', m.start())
    ats_end = _dict_span(text, ats_start)
    ats = text[ats_start:ats_end]
    pm = re.search(r'\n[ \t]*<key>NSPinnedDomains</key>\s*<dict>', ats)
    if pm:
        d0 = ats.index('<dict>', pm.start())
        d1 = _dict_span(ats, d0)
        ats = ats[:pm.start()] + ats[d1:]
    close = ats.rindex('</dict>')
    body = ats[:close].rstrip()
    ats = body + '\n' + plist_pinned_block(hosts, pins) + '\n\t' + ats[close:]
    return text[:ats_start] + ats + text[ats_end:]


def swift_block(hosts, pins):
    lines = [SWIFT_BEGIN]
    lines.append('    static let exactHosts: Set<String> = [%s]' % ', '.join('"%s"' % h['host'] for h in hosts if not h['subdomains']))
    lines.append('    static let subdomainHosts: [String] = [%s]' % ', '.join('"%s"' % h['host'] for h in hosts if h['subdomains']))
    lines.append('    static let pinnedKeys: Set<String> = [')
    for p in pins:
        lines.append('        "%s", // %s' % (p['sha256'], p['name']))
    lines.append('    ]')
    lines.append(SWIFT_END)
    return '\n'.join(lines)


def swift_with_pins(text, hosts, pins):
    a = text.find(SWIFT_BEGIN)
    b = text.find(SWIFT_END)
    if a < 0 or b < 0:
        raise ValueError('MuneaViewController.swift 找不到 cert-pins 標記區塊')
    return text[:a] + swift_block(hosts, pins) + text[b + len(SWIFT_END):]


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def static_check(hosts, pins, write):
    problems = []
    targets = [
        (ANDROID_XML, lambda cur: android_xml(hosts, pins)),
        (IOS_PLIST, lambda cur: plist_with_pins(cur, hosts, pins)),
        (IOS_SWIFT, lambda cur: swift_with_pins(cur, hosts, pins)),
    ]
    for path, make in targets:
        cur = read(path) if os.path.exists(path) else ''
        want = make(cur)
        if cur != want:
            if write:
                with open(path, 'w', encoding='utf-8') as f:
                    f.write(want)
                print('已更新', os.path.relpath(path, ROOT))
            else:
                problems.append(os.path.relpath(path, ROOT) + ' 跟 pins.json 不一致（跑 --write）')
    # XML 註解裡不能出現連續兩個減號，Android 打包會直接失敗（2026-12-18 第一版就踩到）
    import xml.etree.ElementTree as ET
    for path in (ANDROID_XML, ANDROID_MANIFEST):
        try:
            ET.parse(path)
        except ET.ParseError as e:
            problems.append('%s 不是合法的 XML：%s' % (os.path.relpath(path, ROOT), e))
    manifest = read(ANDROID_MANIFEST)
    if 'android:networkSecurityConfig="@xml/network_security_config"' not in manifest:
        problems.append('AndroidManifest.xml 沒有掛上 network_security_config')
    if 'android:usesCleartextTraffic="true"' in manifest:
        problems.append('AndroidManifest.xml 開了明文連線')
    if 'registerPluginInstance(CertPinningPlugin())' not in read(IOS_SWIFT):
        problems.append('MuneaViewController 沒有掛上 CertPinningPlugin（App 內網頁連線就不會檢查）')
    return problems


def spki_b64(pem):
    pub = subprocess.run(['openssl', 'x509', '-pubkey', '-noout'], input=pem.encode(), capture_output=True, check=True).stdout
    der = subprocess.run(['openssl', 'pkey', '-pubin', '-outform', 'der'], input=pub, capture_output=True, check=True).stdout
    return base64.b64encode(hashlib.sha256(der).digest()).decode()


def cert_field(pem, flag):
    return subprocess.run(['openssl', 'x509', '-noout', flag, '-nameopt', 'RFC2253'], input=pem.encode(),
                          capture_output=True, check=True).stdout.decode().strip().split('=', 1)[-1]


def store_issuers(issuer_pem):
    """在系統憑證庫找簽發者（根憑證），回傳它們的 PEM。"""
    h = subprocess.run(['openssl', 'x509', '-noout', '-issuer_hash'], input=issuer_pem.encode(),
                       capture_output=True, check=True).stdout.decode().strip()
    found = []
    for i in range(4):
        p = '/etc/ssl/certs/%s.%d' % (h, i)
        if os.path.exists(p):
            found.append(read(p))
    return found


def live_check(hosts, pins):
    pinned = {p['sha256']: p['name'] for p in pins}
    problems = []
    for h in hosts:
        host = h['host']
        r = subprocess.run(['openssl', 's_client', '-connect', host + ':443', '-servername', host, '-showcerts'],
                           input=b'', capture_output=True, timeout=30)
        pems = re.findall(r'-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----', r.stdout.decode(errors='replace'), re.S)
        if not pems:
            problems.append('%s 連不上或沒拿到憑證' % host)
            continue
        chain = list(pems)
        chain += store_issuers(pems[-1])
        print('▸', host)
        hit = []
        for pem in chain:
            k = spki_b64(pem)
            mark = '  ← 綁定：' + pinned[k] if k in pinned else ''
            print('   %s | %s%s' % (cert_field(pem, '-subject'), k, mark))
            if k in pinned:
                hit.append(pinned[k])
        if not hit:
            problems.append('%s 現在的憑證鏈裡沒有任何一把綁定的公鑰，App 會連不上' % host)
    return problems


def main():
    args = set(sys.argv[1:])
    hosts, pins = load()
    problems = static_check(hosts, pins, '--write' in args)
    if '--live' in args:
        problems += live_check(hosts, pins)
    if problems:
        print('\n憑證綁定守門沒過：')
        for p in problems:
            print(' ✗', p)
        sys.exit(1)
    print('憑證綁定守門通過：%d 台自家主機、%d 把根憑證機構公鑰%s' % (len(hosts), len(pins), '（含真主機連線驗證）' if '--live' in args else ''))


if __name__ == '__main__':
    main()
