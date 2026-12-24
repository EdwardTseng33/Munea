#!/usr/bin/env python3
"""資安檢測封包實錄的分析（基準 4.1.4.2.4、4.1.2.4.1）。

吃兩份封包檔：
  --full   整台模擬器的封包（模擬器 -tcpdump 錄的；沒有就用模擬器內錄的備份）
  --app    只含 App 那個系統帳號（UID）的封包（android-packet-capture.sh 依 UID 做記號另錄）

用 tshark 抽：DNS 查了哪些名字、每條加密連線報的主機名（SNI）、目的 IP 與埠、
雙方談定的 TLS 版本與加密套件、有沒有明文連線。然後：
  - App 的連線（--app 那份）：一張主機表，對 App 首頁的連線白名單、對調查表第 20 項
  - 其餘連線（--full 扣掉 App 的）：標「App 還沒裝就有」或「裝了之後才出現、但不是 App 的 UID」
  - 沒有 --app（分 UID 沒錄成）時，安裝後才出現的一律標「無法確定是否 App 發出」，不硬猜

輸出：summary.md、summary.json、app-hosts.csv、app-connections.csv、all-connections.csv、
dns-queries.csv、plaintext.csv。只讀封包檔、不連網。
"""
import argparse
import collections
import csv
import datetime
import ipaddress
import json
import os
import re
import subprocess
import sys

TLS_VERSIONS = {0x0304: 'TLS 1.3', 0x0303: 'TLS 1.2', 0x0302: 'TLS 1.1', 0x0301: 'TLS 1.0', 0x0300: 'SSL 3.0'}
CIPHERS = {
    0x1301: 'TLS_AES_128_GCM_SHA256', 0x1302: 'TLS_AES_256_GCM_SHA384', 0x1303: 'TLS_CHACHA20_POLY1305_SHA256',
    0xc02b: 'ECDHE-ECDSA-AES128-GCM-SHA256', 0xc02c: 'ECDHE-ECDSA-AES256-GCM-SHA384',
    0xc02f: 'ECDHE-RSA-AES128-GCM-SHA256', 0xc030: 'ECDHE-RSA-AES256-GCM-SHA384',
    0xcca8: 'ECDHE-RSA-CHACHA20-POLY1305', 0xcca9: 'ECDHE-ECDSA-CHACHA20-POLY1305',
    0x009c: 'RSA-AES128-GCM-SHA256', 0x009d: 'RSA-AES256-GCM-SHA384',
    0xc013: 'ECDHE-RSA-AES128-CBC-SHA', 0xc014: 'ECDHE-RSA-AES256-CBC-SHA',
    0x002f: 'RSA-AES128-CBC-SHA', 0x0035: 'RSA-AES256-CBC-SHA',
}
PHASE_LABELS = {
    'boot': '開機（基準開始前）', 'baseline': '基準（App 還沒裝）', 'install': '安裝 App',
    'flow': '開 App→聊聊→按通話', 'intro': '開場介紹卡', 'call': '聊聊通話', 'tabs': '其餘分頁', 'signin': '按登入（開 Google 登入頁）',
    'idle_end': '收尾', 'end': '結束後',
    'launch': '打開 App', 'waiting': '還沒同意、什麼都不按', 'decline': '按了不同意', 'agree': '按下同意',
}
PRE_APP_PHASES = ('boot', 'baseline')


NOT_ICMP = ' && !icmp && !icmpv6'   # ICMP 錯誤訊息會夾帶原封包表頭，不能當成真的連線


def tshark(pcap, dfilter, fields):
    # 封包檔一律從標準輸入餵給 tshark：GitHub 新版 runner（Ubuntu 26.04）的安全規則不准 tshark 直接開家目錄底下的檔
    cmd = ['tshark', '-r', '-', '-n', '-Y', dfilter, '-T', 'fields',
           '-E', 'separator=\t', '-E', 'occurrence=a', '-E', 'aggregator=|']
    for f in fields:
        cmd += ['-e', f]
    with open(pcap, 'rb') as fh:
        p = subprocess.run(cmd, stdin=fh, capture_output=True)
    p.stdout = p.stdout.decode('utf-8', 'replace')
    p.stderr = p.stderr.decode('utf-8', 'replace')
    if p.returncode != 0 or (p.stderr or '').strip():
        sys.stderr.write('[tshark] %s -> rc=%s %s\n' % (dfilter, p.returncode, (p.stderr or '').strip()[:300]))
    rows = []
    for line in p.stdout.split('\n'):
        if not line.strip('\t\r\n '):
            continue
        parts = line.rstrip('\r').split('\t')
        parts += [''] * (len(fields) - len(parts))
        rows.append(dict(zip(fields, parts)))
    return rows


def tshark_stat(pcap, stat):
    with open(pcap, 'rb') as fh:
        p = subprocess.run(['tshark', '-r', '-', '-n', '-q', '-z', stat], stdin=fh, capture_output=True)
    return p.stdout.decode('utf-8', 'replace')


def first(v):
    return (v or '').split('|')[0].strip()


def addr(row, side):
    return first(row.get('ip.' + side)) or first(row.get('ipv6.' + side))


def to_int(v):
    v = first(v)
    if not v:
        return None
    try:
        return int(v, 0)
    except ValueError:
        return None


def is_guest_side(a):
    try:
        ip = ipaddress.ip_address(a)
    except ValueError:
        return False
    return ip.is_private or ip.is_link_local or ip.is_loopback


def parse_units(num, unit):
    n = float(num.replace(',', ''))
    return int(n * {'bytes': 1, 'kB': 1000, 'MB': 1000 ** 2, 'GB': 1000 ** 3}.get(unit, 1))


CONV_RE = re.compile(r'^(\S+):(\d+)\s+<->\s+(\S+):(\d+)\s+(.*)$')


def conversations(pcap, proto):
    """回 [(a, aport, b, bport, frames, bytes, rel_start)]；tshark 新舊版的位元組欄位寫法不同，兩種都吃。"""
    out = []
    for line in tshark_stat(pcap, 'conv,' + proto + ',!icmp && !icmpv6').split('\n'):
        m = CONV_RE.match(line.strip())
        if not m:
            continue
        a, ap, b, bp, rest = m.groups()
        toks = rest.split()
        vals = []
        i = 0
        while i < len(toks):
            if i + 1 < len(toks) and toks[i + 1] in ('bytes', 'kB', 'MB', 'GB'):
                vals.append(parse_units(toks[i], toks[i + 1]))
                i += 2
            else:
                try:
                    vals.append(float(toks[i].replace(',', '')))
                except ValueError:
                    pass
                i += 1
        if len(vals) < 8:
            continue
        out.append((a, int(ap), b, int(bp), int(vals[4]), int(vals[5]), float(vals[6])))
    return out


def analyze(pcap):
    """把一份封包檔整理成：連線清單（以「模擬器這端位址:埠 → 對方位址:埠」為鍵）、DNS 查詢、IP→名字。"""
    flows = {}

    def flow(proto, lip, lport, rip, rport, t=None):
        key = (proto, lip, int(lport), rip, int(rport))
        f = flows.get(key)
        if f is None:
            f = flows[key] = {'proto': proto, 'lip': lip, 'lport': int(lport), 'rip': rip, 'rport': int(rport),
                              'time': t, 'sni': '', 'offered': [], 'negotiated': None, 'cipher': None,
                              'quic': False, 'http': [], 'first_bytes': '', 'frames': 0, 'bytes': 0,
                              'client_hello': False, 'server_hello': False}
        if t is not None and (f['time'] is None or t < f['time']):
            f['time'] = t
        return f

    t0_rows = tshark(pcap, 'frame.number==1', ['frame.time_epoch'])
    t0 = float(t0_rows[0]['frame.time_epoch']) if t0_rows and t0_rows[0]['frame.time_epoch'] else 0.0

    common = ['frame.time_epoch', 'ip.src', 'ipv6.src', 'ip.dst', 'ipv6.dst',
              'tcp.srcport', 'tcp.dstport', 'udp.srcport', 'udp.dstport']

    for r in tshark(pcap, 'tcp.flags.syn==1 && tcp.flags.ack==0' + NOT_ICMP, common):
        if addr(r, 'src') and first(r['tcp.srcport']):
            flow('tcp', addr(r, 'src'), first(r['tcp.srcport']), addr(r, 'dst'), first(r['tcp.dstport']),
                 float(first(r['frame.time_epoch']) or 0))

    # 每條 TCP 連線「我方送出的第一包資料」開頭幾個位元組：0x16 0x03 開頭＝TLS 握手；英文字母開頭多半是明文 HTTP
    for r in tshark(pcap, 'tcp.seq==1 && tcp.len>0 && tcp.flags.syn==0' + NOT_ICMP, common + ['tcp.payload']):
        src, dst = addr(r, 'src'), addr(r, 'dst')
        if not src or not first(r['tcp.srcport']):
            continue
        key = ('tcp', src, int(first(r['tcp.srcport'])), dst, int(first(r['tcp.dstport'])))
        if key in flows and not flows[key]['first_bytes']:
            flows[key]['first_bytes'] = first(r['tcp.payload']).replace(':', '')[:16].lower()

    hello_fields = common + ['tls.handshake.extensions_server_name', 'tls.handshake.extensions.supported_version',
                             'tls.handshake.version', 'tls.handshake.ciphersuite', 'quic.version']
    for r in tshark(pcap, 'tls.handshake.type==1' + NOT_ICMP, hello_fields):
        proto = 'tcp' if first(r['tcp.srcport']) else 'udp'
        sp, dp = first(r[proto + '.srcport']), first(r[proto + '.dstport'])
        if not sp or not addr(r, 'src'):
            continue
        f = flow(proto, addr(r, 'src'), sp, addr(r, 'dst'), dp, float(first(r['frame.time_epoch']) or 0))
        f['client_hello'] = True
        f['quic'] = proto == 'udp'
        f['sni'] = first(r['tls.handshake.extensions_server_name']) or f['sni']
        offered = []
        for v in (r['tls.handshake.extensions.supported_version'] or '').split('|'):
            try:
                n = int(v, 0)
            except ValueError:
                continue
            if (n & 0x0f0f) != 0x0a0a:   # 去掉瀏覽器故意塞的假版本號
                offered.append(n)
        if not offered and to_int(r['tls.handshake.version']):
            offered = [to_int(r['tls.handshake.version'])]
        f['offered'] = sorted(set(offered))

    for r in tshark(pcap, 'tls.handshake.type==2' + NOT_ICMP, hello_fields):
        proto = 'tcp' if first(r['tcp.srcport']) else 'udp'
        sp, dp = first(r[proto + '.srcport']), first(r[proto + '.dstport'])
        if not sp or not addr(r, 'src'):
            continue
        key = (proto, addr(r, 'dst'), int(dp), addr(r, 'src'), int(sp))
        f = flows.get(key)
        if f is None:
            continue
        f['server_hello'] = True
        f['negotiated'] = to_int(r['tls.handshake.extensions.supported_version']) or to_int(r['tls.handshake.version'])
        f['cipher'] = to_int(r['tls.handshake.ciphersuite'])

    for r in tshark(pcap, 'http.request' + NOT_ICMP, common + ['http.host', 'http.request.method', 'http.request.uri']):
        if not first(r['tcp.srcport']):
            continue
        f = flow('tcp', addr(r, 'src'), first(r['tcp.srcport']), addr(r, 'dst'), first(r['tcp.dstport']),
                 float(first(r['frame.time_epoch']) or 0))
        path = first(r['http.request.uri']).split('?', 1)[0][:80]   # 不留網址參數
        f['http'].append((first(r['http.host']), first(r['http.request.method']), path))

    for proto in ('tcp', 'udp'):
        for a, ap, b, bp, frames, nbytes, rel in conversations(pcap, proto):
            if is_guest_side(b) and not is_guest_side(a):
                a, ap, b, bp = b, bp, a, ap
            elif is_guest_side(a) and is_guest_side(b) and ap <= 1023 < bp:
                a, ap, b, bp = b, bp, a, ap
            key = (proto, a, ap, b, bp)
            if key not in flows:
                if proto == 'tcp' and ('tcp', b, bp, a, ap) in flows:
                    key = ('tcp', b, bp, a, ap)
                else:
                    flow(proto, a, ap, b, bp, t0 + rel)
            flows[key]['frames'] = frames
            flows[key]['bytes'] = nbytes

    dns_queries = []
    ip_names = collections.defaultdict(set)
    for r in tshark(pcap, 'dns', ['frame.time_epoch', 'dns.flags.response', 'dns.qry.name', 'dns.qry.type',
                                   'dns.a', 'dns.aaaa', 'udp.dstport', 'udp.srcport']):
        name = first(r['dns.qry.name']).lower().rstrip('.')
        if not name:
            continue
        is_resp = first(r['dns.flags.response']) in ('1', 'True', 'true')
        if is_resp:
            for a in (r['dns.a'] + '|' + r['dns.aaaa']).split('|'):
                if a.strip():
                    ip_names[a.strip()].add(name)
        elif '5353' not in (first(r['udp.dstport']), first(r['udp.srcport'])):
            dns_queries.append((float(first(r['frame.time_epoch']) or 0), name, first(r['dns.qry.type'])))
    # 模擬器自己跟自己講話（127.0.0.1）不算對外連線
    flows = {k: f for k, f in flows.items() if not is_loopback(f['rip']) and not is_loopback(f['lip'])}
    return {'flows': flows, 'dns': dns_queries, 'ip_names': ip_names, 't0': t0}


NOT_CONNECTED = '沒連上'


def is_loopback(a):
    try:
        return ipaddress.ip_address(a).is_loopback
    except ValueError:
        return False


def classify(f):
    """回 (種類, 是否加密)。"""
    if f['proto'] == 'tcp' and not f['client_hello'] and not f['http'] and not f['first_bytes'] and f['frames'] <= 4:
        return NOT_CONNECTED, None
    if f['proto'] == 'udp':
        if f['quic'] or (f['rport'] == 443 and f['client_hello']):
            return 'QUIC（UDP 上的 TLS 1.3）', True
        if f['rport'] == 53:
            return 'DNS 查詢（UDP 53，明文）', False
        if f['rport'] == 123:
            return '對時 NTP（UDP 123）', False
        if f['rport'] == 443:
            return 'UDP 443（應是 QUIC，握手沒解出來）', None
        if f['rport'] in (5353, 5355, 1900) or f['rip'].startswith(('224.', '239.', 'ff0')):
            return '區網廣播（mDNS 等，不出模擬器）', False
        return 'UDP %d' % f['rport'], None
    if f['http']:
        return '明文 HTTP', False
    if f['client_hello'] or f['first_bytes'].startswith('1603'):
        return 'TLS（TCP）', True
    if f['rport'] == 53:
        return 'DNS 查詢（TCP 53，明文）', False
    if f['rport'] == 853:
        return '加密 DNS（TCP 853）', None
    if f['bytes'] and f['frames'] > 6 and f['first_bytes']:
        return '非 TLS 的 TCP（開頭 %s）' % f['first_bytes'][:8], False
    if f['rport'] == 80:
        return 'TCP 80（沒有錄到資料）', None
    return 'TCP（沒有送出資料或握手沒完成）', None


def tls_name(n):
    return TLS_VERSIONS.get(n, hex(n)) if n is not None else ''


def cipher_name(n):
    return CIPHERS.get(n, '0x%04x' % n) if n is not None else ''


def host_label(f, ip_names):
    if f['sni']:
        return f['sni'].lower()
    hosts = [h for h, _, _ in f['http'] if h]
    if hosts:
        return hosts[0].lower()
    names = sorted(ip_names.get(f['rip'], []))
    if names:
        return names[0] if len(names) == 1 else names[0] + '（同一 IP 另有 %d 個名字）' % (len(names) - 1)
    return f['rip']


def load_marks(path):
    marks = []
    if path and os.path.exists(path):
        for line in open(path, encoding='utf-8'):
            parts = line.rstrip('\n').split('\t')
            if len(parts) >= 2:
                marks.append((float(parts[0]), parts[1], parts[2] if len(parts) > 2 else ''))
    return marks


def phase_of(t, marks):
    cur = 'boot'
    for mt, code, _ in marks:
        if t is not None and t >= mt:
            cur = code
    return cur


def parse_csp(index_path):
    if not index_path or not os.path.exists(index_path):
        return {}
    html = open(index_path, encoding='utf-8').read()
    m = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]*)"', html)
    if not m:
        return {}
    out = {}
    for part in m.group(1).split(';'):
        toks = part.split()
        if toks:
            out[toks[0]] = toks[1:]
    return out


def source_matches(source, host):
    """source 例：https://*.run.app、wss://*.glows.ai:*、https://fonts.gstatic.com。回 True/False。"""
    m = re.match(r'^(https|wss)://([^:/]+)(?::(\*|\d+))?$', source)
    if not m:
        return False
    pat = m.group(2).lower()
    if pat.startswith('*.'):
        return host.endswith(pat[1:])
    return host == pat


def csp_verdict(host, csp):
    if not csp:
        return ''
    hits = []
    for d in ('connect-src', 'style-src', 'font-src', 'script-src'):
        for s in csp.get(d, []):
            if source_matches(s, host):
                hits.append('%s（%s）' % (d, s))
                break
    if hits:
        return '有：' + '、'.join(hits)
    wide = [d for d in ('img-src', 'media-src') if 'https:' in csp.get(d, [])]
    if wide:
        return '沒有指名；只有 %s 的「任何 https」放行' % '／'.join(wide)
    return '不在白名單'


def md_table(headers, rows):
    out = ['| ' + ' | '.join(headers) + ' |', '|' + '|'.join(['---'] * len(headers)) + '|']
    for r in rows:
        out.append('| ' + ' | '.join(str(c).replace('|', '／').replace('\n', ' ') for c in r) + ' |')
    return '\n'.join(out)


def netstats_for_uid(path, uid):
    """系統自己的 UID 流量統計（跟封包檔無關的第二個來源）。回 (收位元組, 送位元組) 或 None。"""
    if not path or not uid or not os.path.exists(path):
        return None
    rb = tb = 0
    active = False
    seen = False
    in_uid_section = False
    for line in open(path, encoding='utf-8', errors='replace'):
        s = line.strip()
        if s.endswith('stats:') or s.endswith('stats'):
            in_uid_section = s.lower().startswith('uid stats')
        if 'ident=' in s or s.startswith('key='):
            active = in_uid_section and bool(re.search(r'uid=%s\b' % uid, s)) and 'tag=0x0' in s
            seen = seen or active
            continue
        if active:
            m = re.search(r'\brb=(\d+).*?\btb=(\d+)', s)
            if m:
                rb += int(m.group(1))
                tb += int(m.group(2))
    return (rb, tb) if seen else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--full', help='整台模擬器的封包檔')
    ap.add_argument('--full-clock', choices=('host', 'guest'), default='host', help='--full 那份的時間是誰的時鐘（模擬器內錄的＝guest）')
    ap.add_argument('--app', help='只含 App UID 的封包檔')
    ap.add_argument('--marks', help='每一步的時間（marks.tsv，主機時間）')
    ap.add_argument('--device', help='device.txt（含模擬器與主機時間差、App UID、分 UID 錄製方式）')
    ap.add_argument('--netstats', help='dumpsys netstats detail 的輸出')
    ap.add_argument('--csp-index', help='web/index.html（讀連線白名單）')
    ap.add_argument('--declared', help='declared-hosts.json（調查表第 20 項現況）')
    ap.add_argument('--meta', action='append', default=[], help='key=value，印在摘要最上面')
    ap.add_argument('--out', required=True)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    device = {}
    if args.device and os.path.exists(args.device):
        for line in open(args.device, encoding='utf-8', errors='replace'):
            if '=' in line:
                k, v = line.rstrip('\n').split('=', 1)
                device[k] = v
    try:
        clock_skew = int(device.get('host_epoch', '0')) - int(device.get('guest_epoch', '0'))
    except ValueError:
        clock_skew = 0
    if abs(clock_skew) > 86400:
        clock_skew = 0
    marks = load_marks(args.marks)
    csp = parse_csp(args.csp_index)
    declared = json.load(open(args.declared, encoding='utf-8')) if args.declared and os.path.exists(args.declared) else {'rows': []}
    declared_row = {h: r['row'] for r in declared.get('rows', []) for h in r['hosts']}
    staging_eq = declared.get('staging_equivalents', {})
    purposes = declared.get('purposes', {})

    def usable(p):
        return bool(p) and os.path.exists(p) and os.path.getsize(p) > 24

    full = analyze(args.full) if usable(args.full) else None
    app = analyze(args.app) if usable(args.app) else None
    uid_mode = device.get('uid_capture', 'none') if app else 'none'

    ip_names = collections.defaultdict(set)
    for src in (full, app):
        if src:
            for ip, names in src['ip_names'].items():
                ip_names[ip] |= names

    # App 那份只錄到「送出去」的時候，談定的 TLS 版本要回整台那份去找同一條連線
    if app and full:
        for key, f in app['flows'].items():
            g = full['flows'].get(key)
            if g:
                if f['negotiated'] is None and g['negotiated'] is not None:
                    f['negotiated'], f['cipher'], f['server_hello'] = g['negotiated'], g['cipher'], True
                if not f['sni'] and g['sni']:
                    f['sni'] = g['sni']

    def declared_verdict(host):
        if host in declared_row:
            return '有（第 %d 列）' % declared_row[host]
        if host in staging_eq and staging_eq[host] in declared_row:
            return '測試機；對應的正式主機在第 %d 列' % declared_row[staging_eq[host]]
        return '沒有'

    def rows_for(flow_list, time_shift, extra_cols):
        """把連線依（主機、埠、種類）收成表列。"""
        groups = collections.OrderedDict()
        for f in sorted(flow_list, key=lambda x: x['time'] or 0):
            kind, enc = classify(f)
            label = host_label(f, ip_names)
            g = groups.setdefault((label, f['rport'], kind), {'n': 0, 'tls': collections.Counter(), 'cipher': collections.Counter(),
                                                             'ips': set(), 'phases': [], 'bytes': 0, 'enc': enc,
                                                             'offered_min': None, 'no_server_hello': 0, 'flows': []})
            g['n'] += 1
            g['ips'].add(f['rip'])
            g['bytes'] += f['bytes']
            g['flows'].append(f)
            ph = phase_of((f['time'] or 0) + time_shift, marks)
            if ph not in g['phases']:
                g['phases'].append(ph)
            if f['negotiated'] is not None:
                g['tls'][tls_name(f['negotiated'])] += 1
                g['cipher'][cipher_name(f['cipher'])] += 1
            elif f['client_hello']:
                g['no_server_hello'] += 1
            if f['offered']:
                lo = min(f['offered'])
                g['offered_min'] = lo if g['offered_min'] is None else min(g['offered_min'], lo)
        return groups

    out_json = {'meta': dict(m.split('=', 1) for m in args.meta if '=' in m), 'device': device,
                'uid_capture': uid_mode, 'app_hosts': [], 'other_hosts': [], 'plaintext_app': [], 'dns': []}
    md = []
    seg = out_json['meta'].get('段落', '')
    md.append('## 封包實錄摘要' + ('：' + seg if seg else ''))
    md.append('')
    for m in args.meta:
        if '=' in m:
            k, v = m.split('=', 1)
            md.append('- %s：%s' % (k, v))
    if device.get('platform') == 'ios':
        md.append('- 模擬器：%s；%s' % (device.get('release', '?'), device.get('xcode', '')))
        md.append('- 怎麼分「沐寧的連線」：雲端 Mac 的封包工具會標出每個封包是哪個程式發的，只留 App 本體與它的網頁連線程式')
    else:
        md.append('- 模擬器：Android %s（API %s）；%s' % (device.get('release', '?'), device.get('sdk', '?'), device.get('webview', '').strip() or 'WebView 版本沒查到'))
        md.append('- App 的系統帳號編號（UID）：%s；分 UID 錄製：%s' % (
        device.get('app_uid', '?'),
        {'connmark': '成功（這個 UID 的連線去回封包都另錄一份）', 'owner-out-only': '部分成功（只錄到這個 UID 送出去的封包）',
         'none': '沒錄成——下面無法分辨哪些連線是 App 發的'}.get(uid_mode, uid_mode)))
    if full:
        md.append('- 整台模擬器封包檔：%s，%d 條連線' % (os.path.basename(args.full), len(full['flows'])))
    else:
        md.append('- ⚠ 整台模擬器的封包檔沒有內容')
    md.append('')
    if marks:
        md.append('### 錄了哪些步驟')
        md.append('')
        md.append(md_table(['順序', '步驟'], [(i + 1, label) for i, (_, _, label) in enumerate(marks) if label]))
        md.append('')

    conn_fields = ['time_utc', 'phase', 'owner', 'host', 'remote_ip', 'remote_port', 'proto', 'kind', 'tls_negotiated',
                   'cipher', 'client_min_tls_offered', 'frames', 'bytes', 'sni', 'plain_http']

    def conn_row(f, owner, shift):
        t = (f['time'] or 0) + shift
        kind, _ = classify(f)
        return {'time_utc': datetime.datetime.fromtimestamp(t, datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z') if t else '',
                'phase': PHASE_LABELS.get(phase_of(t, marks), phase_of(t, marks)), 'owner': owner,
                'host': host_label(f, ip_names), 'remote_ip': f['rip'], 'remote_port': f['rport'], 'proto': f['proto'],
                'kind': kind, 'tls_negotiated': tls_name(f['negotiated']), 'cipher': cipher_name(f['cipher']),
                'client_min_tls_offered': tls_name(min(f['offered'])) if f['offered'] else '',
                'frames': f['frames'], 'bytes': f['bytes'], 'sni': f['sni'],
                'plain_http': '; '.join('%s %s%s' % (m, h, p) for h, m, p in f['http'][:3])}

    # ── App 的連線 ──
    app_hosts_seen = set()
    if app:
        app_flows = [f for f in app['flows'].values()]
        groups = rows_for(app_flows, clock_skew, None)
        rows, csv_rows = [], []
        plaintext = []
        not_connected = collections.Counter()
        for (label, port, kind), g in groups.items():
            if kind == NOT_CONNECTED:
                not_connected[re.sub(r'（同一 IP.*$', '', label)] += g['n']
                continue
            tls = '、'.join('%s×%d' % kv for kv in g['tls'].most_common())
            if g['no_server_hello']:
                tls += ('；' if tls else '') + '%d 條沒錄到對方回應' % g['no_server_hello']
            cipher = '、'.join(k for k, _ in g['cipher'].most_common())
            phases = '、'.join(PHASE_LABELS.get(p, p) for p in g['phases'])
            is_name = not re.match(r'^[0-9a-f:.]+$', label)
            base = re.sub(r'（同一 IP.*$', '', label)   # 沒有名字資訊、依 IP 反推時，標籤後面帶了說明
            cspv = csp_verdict(base, csp) if is_name and g['enc'] is not False else ''
            offered = tls_name(g['offered_min']) if g['offered_min'] else '—'
            decl = declared_verdict(base) if is_name else '（只有 IP、沒有名字）'
            purpose = purposes.get(base, '')
            if base != label:
                purpose = (purpose + '；' if purpose else '') + '握手裡沒有名字，依 IP 反推'
            rows.append((label, purpose or '—', '%s／%d' % (kind, port), tls or '—', cipher or '—', offered, g['n'], phases, cspv or '—', decl))
            csv_rows.append({'host': label, 'purpose': purpose, 'port': port, 'kind': kind, 'tls_versions': tls, 'ciphers': cipher,
                             'connections': g['n'], 'bytes': g['bytes'], 'remote_ips': ' '.join(sorted(g['ips'])),
                             'phases': phases, 'csp_allowlist': cspv, 'declared_item20': decl,
                             'client_min_tls_offered': tls_name(g['offered_min']) if g['offered_min'] else ''})
            if is_name:
                app_hosts_seen.add(base)
            if g['enc'] is False and not kind.startswith('區網'):
                plaintext.append((label, port, kind, g['n']))
            out_json['app_hosts'].append(csv_rows[-1])
        md.append('### 一、App 自己發出的連線（依 App 的 UID 錄到的，%d 條連線）' % len(app_flows))
        md.append('')
        if rows:
            md.append(md_table(['主機', '用途', '種類／埠', '談定的 TLS 版本', '加密套件', '這端最低肯用', '連線數', '出現在哪一步', '在 App 連線白名單', '在調查表第 20 項'], rows))
        else:
            md.append('（這個 UID 一條連線都沒有錄到）')
        md.append('')
        if not_connected:
            md.append('另有 %d 次連線沒連上（只送出連線請求、沒有任何資料往來；模擬器沒有 IPv6 對外路由時，會先試 IPv6、被拒後改走 IPv4）。目的地：%s。'
                      % (sum(not_connected.values()), '、'.join('%s×%d' % kv for kv in not_connected.most_common(12))))
            md.append('')
        out_json['app_not_connected'] = dict(not_connected)
        negotiated = collections.Counter()
        offered_min = None
        for f in app_flows:
            if f['negotiated'] is not None:
                negotiated[tls_name(f['negotiated'])] += 1
            if f['offered']:
                offered_min = min(f['offered']) if offered_min is None else min(offered_min, min(f['offered']))
        low = [v for v in negotiated if v not in ('TLS 1.2', 'TLS 1.3')]
        md.append('**TLS 版本**：' + ('、'.join('%s %d 條' % kv for kv in negotiated.most_common()) or '沒有錄到完成的 TLS 握手')
                  + ('；**有低於 TLS 1.2 的連線：%s**' % '、'.join(low) if low else ('；沒有低於 TLS 1.2 的連線' if negotiated else ''))
                  + '。「這端最低肯用」是握手時這端列出的最低版本（各主機見上表）；實際用哪一版以「談定的」為準。')
        md.append('')
        md.append('**明文連線（App 的 UID）**：' + ('沒有。' if not plaintext else '有，見下表。'))
        if plaintext:
            md.append('')
            md.append(md_table(['主機', '埠', '種類', '連線數'], plaintext))
        md.append('')
        out_json['plaintext_app'] = [{'host': h, 'port': p, 'kind': k, 'connections': n} for h, p, k, n in plaintext]
        out_json['app_tls_versions'] = dict(negotiated)
        out_json['app_client_min_tls_offered'] = tls_name(offered_min) if offered_min else ''
        with open(os.path.join(args.out, 'app-hosts.csv'), 'w', newline='', encoding='utf-8-sig') as fh:
            w = csv.DictWriter(fh, fieldnames=list(csv_rows[0].keys()) if csv_rows else ['host'])
            w.writeheader()
            w.writerows(csv_rows)
        with open(os.path.join(args.out, 'app-connections.csv'), 'w', newline='', encoding='utf-8-sig') as fh:
            w = csv.DictWriter(fh, fieldnames=conn_fields)
            w.writeheader()
            for f in sorted(app_flows, key=lambda x: x['time'] or 0):
                w.writerow(conn_row(f, 'App UID', clock_skew))
        ns = netstats_for_uid(args.netstats, device.get('app_uid'))
        app_bytes = sum(f['bytes'] for f in app_flows)
        md.append('**佐證**：分 UID 封包檔合計約 %s 位元組；' % format(app_bytes, ',')
                  + ('系統自己的流量統計（dumpsys netstats）記這個 UID 收 %s／送 %s 位元組。' % (format(ns[0], ','), format(ns[1], ',')) if ns
                     else '系統流量統計（dumpsys netstats）裡沒找到這個 UID 的紀錄（統計可能還沒寫入）。'))
        md.append('')
        out_json['app_bytes_pcap'] = app_bytes
        out_json['app_bytes_netstats'] = list(ns) if ns else None
    else:
        md.append('### 一、App 自己發出的連線')
        md.append('')
        md.append('⚠ 這次沒有依 UID 錄成，無法直接列出「確定是 App 發的」連線；請看第二節，安裝後才出現的連線一律標「無法確定」。')
        md.append('')

    # ── 其餘連線（整台模擬器扣掉 App 的）──
    if full:
        app_keys = set(app['flows'].keys()) if app else set()
        app_dst = {(k[0], k[3], k[4]) for k in app_keys}
        exact = sum(1 for k in full['flows'] if k in app_keys)
        other = []
        for key, f in full['flows'].items():
            if key in app_keys:
                f['_owner'] = 'App UID'
            elif app and exact == 0 and (key[0], key[3], key[4]) in app_dst:
                f['_owner'] = '可能是 App（目的地相同，埠號對不上）'
            else:
                f['_owner'] = ''
                other.append(f)
        full_shift = clock_skew if args.full_clock == 'guest' else 0
        groups = rows_for(other, full_shift, None)
        rows = []
        other_nc = 0
        for (label, port, kind), g in groups.items():
            if kind == NOT_CONNECTED:
                other_nc += g['n']
                continue
            pre = any(p in PRE_APP_PHASES for p in g['phases'])
            post = any(p not in PRE_APP_PHASES for p in g['phases'])
            if kind.startswith('區網'):
                verdict = '區網廣播，不出模擬器'
            elif app and uid_mode != 'none':
                if pre:
                    verdict = '系統或別的程式（App 還沒裝就有）'
                elif set(g['phases']) <= {'signin'}:
                    verdict = '不是 App 的 UID；只在按「登入」那一步出現（App 把登入頁交給系統瀏覽器開）'
                else:
                    verdict = '不是 App 的 UID（裝了之後才出現：系統或別的程式）'
            else:
                verdict = '系統（App 還沒裝就有）' if pre and not post else ('系統（裝之前就有，之後也有）' if pre else '無法確定是否 App 發出')
            tls = '、'.join('%s×%d' % kv for kv in g['tls'].most_common())
            rows.append((label, '%s／%d' % (kind, port), tls or '—', g['n'], '有' if pre else '沒有', '有' if post else '沒有', verdict))
            out_json['other_hosts'].append({'host': label, 'port': port, 'kind': kind, 'tls': tls, 'connections': g['n'],
                                            'before_install': pre, 'after_install': post, 'verdict': verdict})
        md.append('### 二、其餘連線（整台模擬器的封包扣掉 App 的；%d 條）' % len(other))
        md.append('')
        if app:
            md.append('整台封包檔裡有 %d 條連線對得上 App 的 UID（位址與埠號完全相同），已歸在第一節。' % exact)
            md.append('')
        md.append(md_table(['主機', '種類／埠', 'TLS', '連線數', 'App 裝之前出現', '裝之後出現', '判定'], rows) if rows else '（沒有）')
        md.append('')
        if other_nc:
            md.append('另有 %d 次連線沒連上（同上，多為 IPv6 沒有對外路由），不列入表。' % other_nc)
            md.append('')
        with open(os.path.join(args.out, 'all-connections.csv'), 'w', newline='', encoding='utf-8-sig') as fh:
            w = csv.DictWriter(fh, fieldnames=conn_fields)
            w.writeheader()
            for f in sorted(full['flows'].values(), key=lambda x: x['time'] or 0):
                w.writerow(conn_row(f, f.get('_owner') or ('非 App UID' if app else '未分'), full_shift))
        plain_all = [conn_row(f, f.get('_owner') or '', full_shift) for f in full['flows'].values() if classify(f)[1] is False and not classify(f)[0].startswith('區網')]
        with open(os.path.join(args.out, 'plaintext.csv'), 'w', newline='', encoding='utf-8-sig') as fh:
            w = csv.DictWriter(fh, fieldnames=conn_fields)
            w.writeheader()
            w.writerows(sorted(plain_all, key=lambda r: r['time_utc']))

        # ── DNS ──
        dns = collections.OrderedDict()
        for t, name, qtype in sorted(full['dns']):
            t += full_shift
            d = dns.setdefault(name, {'n': 0, 'pre': False, 'post': False, 'first': phase_of(t, marks)})
            d['n'] += 1
            if phase_of(t, marks) in PRE_APP_PHASES:
                d['pre'] = True
            else:
                d['post'] = True
        rows = []
        with open(os.path.join(args.out, 'dns-queries.csv'), 'w', newline='', encoding='utf-8-sig') as fh:
            w = csv.writer(fh)
            w.writerow(['name', 'queries', 'first_phase', 'before_install', 'after_install', 'app_uid_connected', 'declared_item20'])
            for name, d in dns.items():
                app_hit = name in app_hosts_seen
                w.writerow([name, d['n'], PHASE_LABELS.get(d['first'], d['first']), d['pre'], d['post'], app_hit, declared_verdict(name)])
                rows.append((name, d['n'], '有' if d['pre'] else '沒有', '有' if d['post'] else '沒有', '有' if app_hit else '沒有'))
                out_json['dns'].append({'name': name, 'queries': d['n'], 'before_install': d['pre'], 'after_install': d['post'], 'app_uid_connected': app_hit})
        md.append('### 三、DNS 查了哪些名字（整台模擬器；查名字由系統代辦，看不出是誰要查的）')
        md.append('')
        md.append(md_table(['名字', '查詢次數', 'App 裝之前查過', '裝之後查過', 'App 的 UID 有連這個名字'], rows) if rows else '（沒有錄到 DNS 查詢）')
        md.append('')

    # ── 對白名單、對調查表 ──
    if csp and app:
        unused = []
        for d in ('connect-src', 'style-src', 'font-src'):
            for s in csp.get(d, []):
                if not re.match(r'^(https|wss|http|ws)://', s):
                    continue
                if s.startswith(('http://', 'ws://')):
                    unused.append((d, s, '本機開發用的明文位址'))
                elif not any(source_matches(s, h) for h in app_hosts_seen):
                    unused.append((d, s, '白名單有、這次沒連'))
        md.append('### 四、App 首頁連線白名單（web/index.html）裡有、這次沒連到的')
        md.append('')
        md.append(md_table(['規則', '來源', '說明'], unused) if unused else '（白名單每一條這次都有連到）')
        md.append('')
        out_json['csp_unused'] = [{'directive': d, 'source': s, 'note': n} for d, s, n in unused]
    if declared.get('rows') and app:
        missing = [(r['row'], h, r['purpose']) for r in declared['rows'] for h in r['hosts']
                   if h not in app_hosts_seen and not any(staging_eq.get(s) == h for s in app_hosts_seen)]
        extra = sorted(h for h in app_hosts_seen if declared_verdict(h) == '沒有')
        md.append('### 五、對調查表第 20 項')
        md.append('')
        md.append('- 這次 App 有連、調查表沒列的：' + ('、'.join(extra) if extra else '沒有'))
        md.append('- 調查表有列、這次沒連到的：' + ('、'.join('%s（第 %d 列）' % (h, r) for r, h, _ in missing) if missing else '沒有'))
        md.append('')
        out_json['declared_missing_in_capture'] = [{'row': r, 'host': h} for r, h, _ in missing]
        out_json['undeclared_hosts'] = extra

    if device.get('platform') == 'ios':
        # 安卓依系統帳號編號（UID）分、iPhone 依程式名分；意思一樣，用字要對
        swap = (('依 App 的 UID 錄到的', '依程式名留下的'), ('不是 App 的 UID', '不是沐寧的程式'), ('App 的 UID', '沐寧的程式'),
                ('這個 UID', '沐寧'), ('分 UID', '分程式'), ('依 UID', '依程式名'))
        for i, line in enumerate(md):
            for old, new in swap:
                line = line.replace(old, new)
            md[i] = line.split('；系統流量統計（dumpsys netstats）')[0]
    with open(os.path.join(args.out, 'summary.md'), 'w', encoding='utf-8') as fh:
        fh.write('\n'.join(md) + '\n')
    with open(os.path.join(args.out, 'summary.json'), 'w', encoding='utf-8') as fh:
        json.dump(out_json, fh, ensure_ascii=False, indent=2)
    sys.stdout.write('\n'.join(md) + '\n')


if __name__ == '__main__':
    main()
