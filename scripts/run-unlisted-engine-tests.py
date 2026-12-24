#!/usr/bin/env python3
"""把「沒有人排」的後端測試找出來、全部跑一遍。

由來（2026-12-22）：engine/test_*.py 要自己手動加進檢查清單，忘了加就永遠沒人跑、也沒人知道。
那天盤點，一百多支裡有四十幾支從來沒有自動跑過（越權互打、登出失效、企業席次都在裡面）。
這支不靠人記得：每次現場比對，清單裡沒有的就由它跑，所以新測試一放進 engine/ 就會被跑到。

怎麼算「有人排」：package.json、scripts/test-ui-contracts.js、scripts/smoke.ps1、.github/workflows
的非註解行裡，寫著 engine/<檔名>。別的地方只是提到名字，不算。

有些檔只有 test_ 函式、沒有 __main__ 入口，用 `python 檔名` 執行會「一條都沒跑就通過」
（企業席次到期那支就是）。這種一律改用 pytest 跑，就算已經排在清單裡也由這支再跑一次。

用法：python scripts/run-unlisted-engine-tests.py [--list] [--workers 4]
"""
import argparse
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TIMEOUT_S = 600
TEST_DEF_RE = re.compile(r"^\s*(?:async )?def test_", re.MULTILINE)
NAME_RE = re.compile(r"engine[/\\]+(test_\w+\.py)")


def scheduled_names():
    files = [ROOT / "package.json", ROOT / "scripts/test-ui-contracts.js", ROOT / "scripts/smoke.ps1"]
    files += sorted((ROOT / ".github/workflows").glob("*.yml"))
    names = set()
    for path in files:
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.lstrip().startswith(("#", "//", "*")):
                names.update(NAME_RE.findall(line))
    return names


def needs_pytest(name):
    source = (ROOT / "engine" / name).read_text(encoding="utf-8")
    return "__main__" not in source and bool(TEST_DEF_RE.search(source))


def run(name):
    env = dict(os.environ, PYTHONUTF8="1", MUNEA_SKIP_ENV_LOCAL="1")
    env.setdefault("GEMINI_API_KEY", "dummy-for-import")
    runner = ["-m", "pytest", "-q"] if needs_pytest(name) else []
    started = time.time()
    try:
        done = subprocess.run([sys.executable, *runner, f"engine/{name}"], cwd=ROOT, env=env, timeout=TIMEOUT_S,
                              capture_output=True, text=True, encoding="utf-8", errors="replace")
        code, output = done.returncode, done.stdout + done.stderr
    except subprocess.TimeoutExpired:
        code, output = "timeout", ""
    return name, code, time.time() - started, output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--list", action="store_true", help="只列出來、不跑")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()

    everything = {p.name for p in (ROOT / "engine").glob("test_*.py")}
    if len(everything) < 100:
        sys.exit(f"FAIL only {len(everything)} engine tests found; the search itself is broken")
    names = sorted(everything - {n for n in scheduled_names() if n in everything and not needs_pytest(n)})
    print(f"{len(everything)} engine tests, {len(names)} not scheduled anywhere else")
    if args.list:
        print("\n".join(names))
        return

    failed = []
    with ThreadPoolExecutor(args.workers) as pool:
        for name, code, seconds, output in pool.map(run, names):
            how = ", pytest" if needs_pytest(name) else ""
            print(f"{'PASS' if code == 0 else 'FAIL'} {name} ({seconds:.0f}s{how})", flush=True)
            if code != 0:
                failed.append(name)
                print(f"---- {name} exit={code}\n{output[-3000:]}\n----", flush=True)
    if failed:
        sys.exit(f"FAIL {len(failed)} of {len(names)}: {', '.join(failed)}")
    print(f"PASS all {len(names)}")


if __name__ == "__main__":
    main()
