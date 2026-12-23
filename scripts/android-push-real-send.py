"""真的從 Google 送兩則通知到雲端的安卓模擬器（2026-12-23）。在自己的電腦跑，要先登入 gcloud 與 gh。

    python scripts/android-push-real-send.py <分支> <放結果的資料夾>

為什麼要從電腦送：自動測試的雲端身分刻意沒有送推播的權限。
手機代碼怎麼交接：這裡產生一次性的鑰匙，私鑰只在這支程式的記憶體裡、不存檔；模擬器用公鑰加密後放成附件，
這裡拿到就把附件刪掉。代碼不印出來、不寫進結果，最後還會翻一遍下載回來的證據確認裡面沒有。
內容與送法都走主機的 engine/fcm_service.py，跟正式主機同一套，只有「用誰的身分」不同。
"""

import base64
import json
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine"))
import fcm_service  # noqa: E402
import notification_service  # noqa: E402

REPO = "EdwardTseng33/Munea"
WORKFLOW = "android-build.yml"
PROJECT = "gen-lang-client-0229303523"
JOB = "主機推播（真的從 Google 送到模擬器）"


def run(*command):
    result = subprocess.run([shutil.which(command[0]) or command[0], *command[1:]], capture_output=True, encoding="utf-8")
    if result.returncode:
        raise RuntimeError("%s 失敗：%s" % (" ".join(command[:3]), result.stderr.strip()[:300]))
    return result.stdout


def api(path):
    for attempt in range(5):   # 網路偶爾斷一下，不要整輪重來
        try:
            return json.loads(run("gh", "api", "repos/%s/%s" % (REPO, path)))
        except RuntimeError:
            if attempt == 4:
                raise
            time.sleep(5)


def wait(what, check, minutes):
    print("等：%s" % what, flush=True)
    deadline = time.time() + minutes * 60
    while time.time() < deadline:
        found = check()
        if found:
            return found
        time.sleep(5)
    raise RuntimeError("等不到：%s" % what)


def main(branch, folder):
    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    public = base64.b64encode(key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).decode()
    last = max([item["id"] for item in api("actions/workflows/%s/runs?event=workflow_dispatch&per_page=5" % WORKFLOW)["workflow_runs"]] or [0])
    run("gh", "workflow", "run", WORKFLOW, "-R", REPO, "--ref", branch, "-f", "push_public_key=" + public)

    def new_run():
        runs = api("actions/workflows/%s/runs?event=workflow_dispatch&per_page=5" % WORKFLOW)["workflow_runs"]
        return next((item for item in runs if item["id"] > last and item["head_branch"] == branch), None)

    started = wait("流程開始", new_run, 3)
    run_id, number = started["id"], started["run_number"]
    print("流程：%s" % started["html_url"], flush=True)

    def artifact(name):
        found = [item for item in api("actions/runs/%s/artifacts" % run_id)["artifacts"] if item["name"] == name]
        if not found and api("actions/runs/%s" % run_id)["status"] == "completed":
            raise RuntimeError("流程已經結束，沒有 %s" % name)
        return found[0] if found else None

    handover = wait("模擬器交出加密過的代碼", lambda: artifact("munea-push-handover-%s" % number), 30)
    with tempfile.TemporaryDirectory() as temp:
        run("gh", "run", "download", str(run_id), "-R", REPO, "-n", handover["name"], "-D", temp)
        token = key.decrypt((Path(temp) / "token.enc").read_bytes(),
                            padding.OAEP(padding.MGF1(hashes.SHA256()), hashes.SHA256(), None)).decode()
    run("gh", "api", "-X", "DELETE", "repos/%s/actions/artifacts/%s" % (REPO, handover["id"]))
    print("拿到代碼（%d 個字，不印出來），附件已刪" % len(token), flush=True)

    # 個人登入要多說一句「算在哪個專案」；正式主機用機器身分，不用這一行
    client = httpx.Client(timeout=10.0, headers={"x-goog-user-project": PROJECT})
    sender = fcm_service.ChannelSender({"fcm": fcm_service.FCMSender(
        PROJECT, token_fn=lambda: run("gcloud", "auth", "print-access-token").strip(), client=client)})

    def step_started(name):
        jobs = api("actions/runs/%s/jobs" % run_id)["jobs"]
        job = next((item for item in jobs if item["name"] == JOB), None)
        if job and job["status"] == "completed":
            raise RuntimeError("模擬器那一關已經結束，還沒等到「%s」" % name)
        return job and any(step["name"] == name and step["status"] == "in_progress" for step in job["steps"])

    results = []
    for name, step, category in (("real-closed", "Wait for Google, App closed", "guardian"),
                                 ("real-open", "Wait for Google, App open", "contact_set")):
        wait(step, lambda: step_started(step), 15)
        time.sleep(5)
        copy = notification_service.health_alert_copy(category, "王阿姨", "zh-TW")
        delivery = {
            "event_id": "%s-%s" % (name, run_id), "event_type": "health_alert", "channel": "fcm", "token": token,
            "deep_link": "munea://notifications", "title": copy["title"], "body": copy["body"],
            "public_title": copy["publicTitle"], "public_body": copy["publicBody"], "sensitivity": "health_sensitive",
            "expires_at": (datetime.now(timezone.utc) + timedelta(hours=12)).isoformat(),
        }
        sent = {"sentAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "eventId": delivery["event_id"],
                "category": category, "result": sender.send(delivery)}
        results.append(sent)
        text = json.dumps(results, ensure_ascii=False, indent=2).replace(token, "（代碼已遮掉）")
        (out / "google-send-results.json").write_text(text, encoding="utf-8")
        print("Google 回：%s" % json.dumps(sent, ensure_ascii=False).replace(token, "（代碼已遮掉）"), flush=True)

    evidence = wait("證據", lambda: artifact("munea-android-push-real-%s" % number), 15)
    run("gh", "run", "download", str(run_id), "-R", REPO, "-n", evidence["name"], "-D", str(out / "evidence"))
    secrets = [token.encode(), token.split(":")[0].encode()]
    leaked = [path.name for path in (out / "evidence").rglob("*") if path.is_file() and any(s in path.read_bytes() for s in secrets)]
    if leaked:
        run("gh", "api", "-X", "DELETE", "repos/%s/actions/artifacts/%s" % (REPO, evidence["id"]))
        raise RuntimeError("公開證據裡看得到手機代碼，附件已刪：%s" % leaked)
    print("公開證據裡沒有手機代碼\n", flush=True)
    print((out / "evidence" / "summary.md").read_text(encoding="utf-8"))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main(sys.argv[1], sys.argv[2])
