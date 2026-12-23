#!/usr/bin/env python3
"""把 ZAP 的 JSON 報告整理成一頁摘要：各風險等級幾項、每一項是什麼、出現在哪幾個網址。

用法：python3 scripts/zap/zap-summary.py <輸出資料夾，底下每個子資料夾是一個掃描對象> > summary.md
同時寫出 summary.json 給後續比對（修補前後對照）用。
"""
import json
import os
import re
import sys

RISK = {'3': '高', '2': '中', '1': '低', '0': '資訊'}
CONF = {'4': '已確認', '3': '高', '2': '中', '1': '低', '0': '誤報'}


def strip_html(s):
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', s or '')).strip()


def main():
    root = sys.argv[1]
    out = {'targets': []}
    lines = ['## 網頁弱點被動掃描摘要（OWASP ZAP baseline）', '']
    for name in sorted(os.listdir(root)):
        d = os.path.join(root, name)
        rpt = os.path.join(d, 'report.json')
        if not os.path.isdir(d):
            continue
        meta = {}
        mp = os.path.join(d, 'target.txt')
        if os.path.exists(mp):
            for line in open(mp, encoding='utf-8'):
                if '=' in line:
                    k, v = line.rstrip('\n').split('=', 1)
                    meta[k] = v
        lines.append('### %s' % meta.get('label', name))
        lines.append('')
        lines.append('- 對象：%s' % meta.get('target', '?'))
        lines.append('- ZAP 結束碼：%s（0＝沒有警告、2＝有警告、1＝有列為失敗的項目、3＝工具本身出錯）' % meta.get('exit_code', '?'))
        if not os.path.exists(rpt):
            lines += ['- ⚠ 沒有產出報告', '']
            out['targets'].append({'name': name, 'meta': meta, 'error': 'no report'})
            continue
        data = json.load(open(rpt, encoding='utf-8'))
        lines.append('- ZAP 版本：%s；報告時間：%s' % (data.get('@version', '?'), data.get('@generated', '?')))
        # 報告檔每一項最多只列 5 個例子；全站實際幾筆、爬了幾個網址，在 ZAP 主控台輸出裡
        console = {}
        total_urls = ''
        cp = os.path.join(d, 'zap-console.txt')
        if os.path.exists(cp):
            for line in open(cp, encoding='utf-8', errors='replace'):
                m = re.search(r'(?:WARN|FAIL)-(?:NEW|INPROG): .*\[(\d+)\] x (\d+)', line)
                if m:
                    console[m.group(1)] = int(m.group(2))
                m = re.search(r'Total of (\d+) URLs', line)
                if m:
                    total_urls = m.group(1)
        if total_urls:
            lines.append('- 爬到並檢查的網址數：%s' % total_urls)
        counts = {'3': 0, '2': 0, '1': 0, '0': 0}
        rows = []
        urls_seen = set()
        for site in data.get('site', []):
            for a in site.get('alerts', []):
                rc = str(a.get('riskcode', '0'))
                counts[rc] = counts.get(rc, 0) + 1
                inst = a.get('instances', [])
                for i in inst:
                    urls_seen.add(i.get('uri', ''))
                rows.append({
                    'site': site.get('@name', ''), 'pluginid': a.get('pluginid', ''), 'alertRef': a.get('alertRef', ''),
                    'name': a.get('name', a.get('alert', '')), 'riskcode': rc, 'risk': RISK.get(rc, rc),
                    'confidence': CONF.get(str(a.get('confidence', '')), str(a.get('confidence', ''))),
                    'count': int(a.get('count', len(inst)) or 0), 'cweid': a.get('cweid', ''),
                    'site_total_for_rule': console.get(str(a.get('pluginid', ''))),
                    'otherinfo': strip_html(a.get('otherinfo', '') or (inst[0].get('otherinfo', '') if inst else ''))[:300],
                    'urls': sorted({i.get('uri', '') for i in inst})[:8],
                    'evidence': [(i.get('evidence') or '')[:160] for i in inst[:3]],
                    'params': sorted({i.get('param', '') for i in inst if i.get('param')})[:6],
                    'solution': strip_html(a.get('solution', ''))[:300],
                })
        lines.append('- 各等級項數：高 %d／中 %d／低 %d／資訊 %d' % (counts['3'], counts['2'], counts['1'], counts['0']))
        lines.append('')
        rows.sort(key=lambda r: (-int(r['riskcode']), r['name']))
        if rows:
            lines.append('| 等級 | 項目（ZAP 規則編號） | 把握度 | 報告列出的例子數 | 同一條規則全站筆數 | 例子 |')
            lines.append('|---|---|---|---|---|---|')
            for r in rows:
                ex = r['urls'][0] if r['urls'] else ''
                lines.append('| %s | %s（%s） | %s | %d | %s | %s |' % (
                    r['risk'], r['name'].replace('|', '／'), r['alertRef'] or r['pluginid'], r['confidence'], r['count'],
                    r['site_total_for_rule'] if r['site_total_for_rule'] is not None else '—', ex))
        else:
            lines.append('（沒有任何警示）')
        lines.append('')
        out['targets'].append({'name': name, 'meta': meta, 'zap_version': data.get('@version'), 'generated': data.get('@generated'),
                               'urls_checked': total_urls,
                               'counts': {RISK[k]: v for k, v in counts.items()}, 'alerts': rows})
    with open(os.path.join(root, 'summary.json'), 'w', encoding='utf-8') as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)
    sys.stdout.write('\n'.join(lines) + '\n')


if __name__ == '__main__':
    main()
