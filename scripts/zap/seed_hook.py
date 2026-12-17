"""ZAP 基準掃描的小掛鉤：掃描開始前，先把 seeds.txt 列的網址各讀一次。

基準掃描的爬蟲只跟著頁面上的連結走；App 的條款頁是程式開的、API 的健康檢查沒有任何頁面連過去，
爬蟲碰不到。這裡只是「用一般的 GET 讀一次」，讓 ZAP 把回應也拿去做被動檢查——不送任何攻擊字串。
"""
import os

SEEDS = '/zap/wrk/seeds.txt'


def zap_started(zap, target):
    if not os.path.exists(SEEDS):
        return
    for line in open(SEEDS, encoding='utf-8'):
        url = line.strip()
        if not url or url.startswith('#'):
            continue
        try:
            zap.core.access_url(url=url, followredirects=True)
            print('seed: ' + url)
        except Exception as exc:  # 讀不到就照實印，不中斷掃描
            print('seed FAILED: %s (%s)' % (url, exc))
