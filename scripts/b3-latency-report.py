# -*- coding: utf-8 -*-
"""B3 驗收：從正式語音主機的紀錄算「他講完 → 寧寧第一聲」的 P95。

一輪＝主機記下的一筆 `node.first_audio`，且 basis=user_voice（真的聽到人聲才起算；
開場招呼等沒聽過人聲的是 basis=last_packet，不算）。延遲＝latency_ms。
`node.followup_audio`（同一句話後面的第二段聲音、主動關心、打字輸入；2026-12-05 起才有）
不算輪數，但照樣列出來，報告裡要看得到。

用法（兩種擇一）：
  # 1) 直接查 Cloud Logging（要有 munea 專案的讀紀錄權限）
  python scripts/b3-latency-report.py --since 2026-12-05T00:00:00Z [--revision munea-voice-00160-abc]
  # 2) 讀已經匯出的紀錄文字檔（每行含 "[diag] cNN node.first_audio ..."）
  python scripts/b3-latency-report.py --file voice-logs.txt

  # 3) 還沒帶這版量測修正的語音主機（2026-12-30 正式線就是）：加 --first-per-turn
  python scripts/b3-latency-report.py --since 2026-12-15T12:35:00Z --first-per-turn

輸出：總表＋超過 3 秒的每一輪；加 --csv 存逐輪明細。

--first-per-turn：舊版主機會把同一句話後面的第二段聲音（查好的答案、守護追問、主動關心）
  也記成 node.first_audio，而且 turn 編號跟那句一樣、延遲從那句講完起算＝假慢輪＋重複算。
  turn 編號每講完一句才 +1，所以「同一台主機、同一通、同一個 turn 只留第一筆、turn=0 不算」
  就等於新版的算法。用匯出檔（--file）時沒有主機編號，換版重開過的主機可能撞號，盡量用 --since。
⚠ 正式主機只收 App 發的通話證，所以紀錄裡每一通都是真手機；但要確認期間內只有
  量測用的那支手機在打（或用 --revision 限定）。
"""
import argparse
import csv
import json
import math
import re
import statistics
import subprocess
import sys

LINE_RE = re.compile(r"\[diag\] c(\d+) (node\.first_audio|node\.followup_audio)((?: \w+=\S*)*)")
KV_RE = re.compile(r"(\w+)=(\S*)")
THRESHOLD_MS = 3000


def nearest_rank(values, pct):
    """P95 用 nearest-rank（不內插）：100 輪就是第 95 名，最保守、最好解釋。"""
    ordered = sorted(values)
    k = max(1, math.ceil(pct / 100.0 * len(ordered)))
    return ordered[k - 1]


def parse_line(text, meta=None):
    m = LINE_RE.search(text or "")
    if not m:
        return None
    kv = dict(KV_RE.findall(m.group(3)))
    row = {"call": m.group(1), "event": m.group(2)}
    row.update(kv)
    row.update(meta or {})
    return row


def read_gcloud(since, revision, project, service):
    flt = [
        'resource.type="cloud_run_revision"',
        f'resource.labels.service_name="{service}"',
        f'timestamp>="{since}"',
        '(textPayload:"node.first_audio" OR textPayload:"node.followup_audio")',
    ]
    if revision:
        flt.append(f'resource.labels.revision_name="{revision}"')
    cmd = ["gcloud", "logging", "read", " AND ".join(flt), "--format=json", "--limit=100000",
           "--order=asc"]
    if project:
        cmd += ["--project", project]
    out = subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    rows = []
    for entry in json.loads(out or "[]"):
        meta = {
            "time": entry.get("timestamp", ""),
            "revision": entry.get("resource", {}).get("labels", {}).get("revision_name", ""),
            "instance": entry.get("labels", {}).get("instanceId", "")[-8:],
        }
        row = parse_line(entry.get("textPayload", ""), meta)
        if row:
            rows.append(row)
    return rows


def read_file(path):
    rows = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            row = parse_line(line, {"time": line.split("[diag]", 1)[0].strip()})
            if row:
                rows.append(row)
    return rows


def first_per_turn(rows):
    """舊版主機的紀錄：同一台、同一通、同一個 turn 只留第一筆 first_audio，其餘改記成 followup。"""
    seen, out = set(), []
    for r in rows:
        if r["event"] != "node.first_audio":
            out.append(r)
            continue
        turn = str(r.get("turn", ""))
        key = (r.get("revision", ""), r.get("instance", ""), r["call"], turn)
        if turn in ("", "0") or key in seen:
            out.append({**r, "event": "node.followup_audio", "reason": r.get("reason") or "same_turn_dedup"})
            continue
        seen.add(key)
        out.append(r)
    return out


def summarize(rows):
    turns = [r for r in rows if r["event"] == "node.first_audio" and r.get("basis") == "user_voice"
             and str(r.get("latency_ms", "")).lstrip("-").isdigit()]
    followups = [r for r in rows if r["event"] == "node.followup_audio"]
    lat = [int(r["latency_ms"]) for r in turns]
    report = {"turns": len(lat), "followups": len(followups)}
    if lat:
        report.update({
            "median_ms": round(statistics.median(lat)),
            "p95_ms": nearest_rank(lat, 95),
            "max_ms": max(lat),
            "over_3s": sum(1 for v in lat if v > THRESHOLD_MS),
            "by_source": {s: sum(1 for r in turns if r.get("source") == s)
                          for s in sorted({r.get("source", "") for r in turns})},
        })
        report["pass"] = len(lat) >= 100 and report["p95_ms"] <= THRESHOLD_MS
    report["followup_reasons"] = {
        k: sum(1 for r in followups if r.get("reason") == k)
        for k in sorted({r.get("reason", "") for r in followups})
    }
    return report, turns


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--since")
    ap.add_argument("--file")
    ap.add_argument("--revision")
    ap.add_argument("--project")
    ap.add_argument("--service", default="munea-voice")
    ap.add_argument("--csv")
    ap.add_argument("--first-per-turn", action="store_true",
                    help="主機還沒帶 2026-12-05 量測修正時用：同一句只算第一聲")
    args = ap.parse_args(argv)
    if args.file:
        rows = read_file(args.file)
    elif args.since:
        rows = read_gcloud(args.since, args.revision, args.project, args.service)
    else:
        ap.error("要給 --since 或 --file")
    if args.first_per_turn:
        rows = first_per_turn(rows)
    report, turns = summarize(rows)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    slow = [r for r in turns if int(r["latency_ms"]) > THRESHOLD_MS]
    if slow:
        print("\n超過 3 秒的輪：")
        for r in slow:
            print(f"  {r.get('time','')} c{r['call']} turn={r.get('turn')} "
                  f"{r['latency_ms']}ms source={r.get('source')} after_vad_ms={r.get('after_vad_ms')}")
    if args.csv:
        keys = ["time", "revision", "instance", "call", "turn", "latency_ms", "after_vad_ms", "source", "basis"]
        with open(args.csv, "w", newline="", encoding="utf-8-sig") as fh:
            w = csv.DictWriter(fh, fieldnames=keys, extrasaction="ignore")
            w.writeheader()
            w.writerows(turns)
    return 0


if __name__ == "__main__":
    sys.exit(main())
