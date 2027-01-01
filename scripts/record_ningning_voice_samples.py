#!/usr/bin/env python3
"""錄寧寧試聽音檔：同一段話，用即時語音模型的幾個聲音各錄一段，給 Edward 在手機上比。

2026-12-18 Edward 想把寧寧換成「比較有磁性溫和」的女聲，12/23 選了「錄三段音檔」。
這支只錄音、不改任何設定：不碰正式機、不碰測試機、不寫資料庫。

錄法（盡量貼近真的通話）：
- 模型：跟正式機語音同一個（預設 gemini-4-live，可用 --model 換）。
- 說明書：寧寧的人設＋繁中即時語音口吻規則（含 PR #839 的口吻微調），語言設定照台灣中文通話。
- 每個聲音唸同一段話；模型自己的逐字稿拿來比對有沒有唸對、唸漏就重錄（最多 3 次）。
- 錄完去掉頭尾靜音、統一音量（平均音量 -20 dBFS、最高點不超過 -1 dBFS），存成 WAV（iPhone 可直接播）。

用法（在沐寧資料夾或任何同版本的工作副本裡）：
  python scripts/record_ningning_voice_samples.py --env-file <沐寧資料夾>/engine/.env.local
  # 只會讀 GEMINI_API_KEYS 或 GEMINI_API_KEY，不會把鑰匙印出來或寫進檔案。

輸出：--out 資料夾（預設 ./ningning-voice-samples）裡
  寧寧試聽-Despina.wav、寧寧試聽-Sulafat.wav、…、量測.md
"""

import argparse
import asyncio
import difflib
import json
import math
import os
import re
import struct
import sys
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, ".."))
ENGINE = os.path.join(ROOT, "engine")

SAMPLE_RATE = 24000
DEFAULT_VOICES = ("Despina", "Sulafat", "Gacrux", "Vindemiatrix")
DEFAULT_TEXT = (
    "嗯，我在。今天膝蓋還會卡嗎？昨天你說走到巷口就有點痠，我幫你記下來了。"
    "晚上睡前記得吃藥喔，禮拜五看醫生的時候，我們再一起問問看。"
)
TARGET_RMS_DBFS = -20.0
PEAK_CEILING_DBFS = -1.0
SILENCE_DBFS = -45.0
MIN_SIMILARITY = 0.85
MAX_TRIES = 3


# ---------- 讀鑰匙（不印、不存） ----------

def read_api_key(env_file=None, environ=None):
    env = os.environ if environ is None else environ
    values = {}
    if env_file:
        with open(env_file, encoding="utf-8") as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                values[k.strip()] = v.strip().strip('"').strip("'")
    for source in (values, env):
        raw = source.get("GEMINI_API_KEYS") or source.get("GEMINI_API_KEY") or ""
        keys = [k.strip() for k in raw.split(",") if k.strip()]
        if keys:
            return keys[0]
    return ""


# ---------- 說明書 ----------

def build_system_instruction(char_name="寧寧", locale="zh-TW"):
    with open(os.path.join(ENGINE, "characters.json"), encoding="utf-8") as f:
        char = json.load(f)[char_name]
    style_path = os.path.join(ENGINE, "persona", f"voice-style.{locale}.txt")
    with open(style_path, encoding="utf-8") as f:
        style = f.read().strip()
    return (
        f"{char['persona']}\n\n{style}\n\n"
        "[這一輪的任務：錄試聽音檔]\n"
        "使用者會給你一段要說的話。用你平常跟他聊天的語氣，一字不差把那段話說出來；"
        "不要加開頭、不要加結尾、不要回應內容、不要改字。"
    )


def build_user_turn(text):
    return f"請一字不差說出下面這段話，說完就停：\n{text}"


# ---------- 逐字稿比對 ----------

_PUNCT = re.compile(r"[\s，。、！？!?,.；;：:「」『』（）()…\-—~～]")


def _to_traditional(text):
    try:
        import opencc
        return opencc.OpenCC("s2twp").convert(text)
    except Exception:
        return text


def transcript_similarity(expected, heard):
    a = _PUNCT.sub("", _to_traditional(expected or ""))
    b = _PUNCT.sub("", _to_traditional(heard or ""))
    if not a or not b:
        return 0.0
    return difflib.SequenceMatcher(None, a, b).ratio()


# ---------- 聲音處理（16-bit PCM、單聲道） ----------

def pcm_to_samples(pcm):
    n = len(pcm) // 2
    return list(struct.unpack("<%dh" % n, pcm[: n * 2]))


def samples_to_pcm(samples):
    return struct.pack("<%dh" % len(samples), *samples)


def rms_dbfs(samples):
    if not samples:
        return float("-inf")
    mean_sq = sum(s * s for s in samples) / len(samples)
    if mean_sq <= 0:
        return float("-inf")
    return 20 * math.log10(math.sqrt(mean_sq) / 32768.0)


def peak_dbfs(samples):
    peak = max((abs(s) for s in samples), default=0)
    return float("-inf") if peak == 0 else 20 * math.log10(peak / 32768.0)


def trim_silence(samples, rate=SAMPLE_RATE, threshold_dbfs=SILENCE_DBFS, keep_ms=150):
    """去掉頭尾靜音，前後各留 keep_ms，聽起來不會切得太硬。"""
    window = max(1, rate // 100)  # 10ms
    limit = 32768.0 * (10 ** (threshold_dbfs / 20))
    loud = []
    for i in range(0, len(samples), window):
        chunk = samples[i:i + window]
        r = math.sqrt(sum(s * s for s in chunk) / len(chunk)) if chunk else 0
        loud.append(r >= limit)
    if not any(loud):
        return samples
    first = loud.index(True)
    last = len(loud) - 1 - loud[::-1].index(True)
    keep = int(rate * keep_ms / 1000)
    start = max(0, first * window - keep)
    end = min(len(samples), (last + 1) * window + keep)
    return samples[start:end]


def normalize(samples, target_rms_dbfs=TARGET_RMS_DBFS, peak_ceiling_dbfs=PEAK_CEILING_DBFS):
    """調到同一個平均音量；若那樣會爆音，就以最高點不超過上限為準。回傳 (新樣本, 增益 dB)。"""
    current = rms_dbfs(samples)
    if current == float("-inf"):
        return samples, 0.0
    gain_db = target_rms_dbfs - current
    peak = peak_dbfs(samples)
    if peak + gain_db > peak_ceiling_dbfs:
        gain_db = peak_ceiling_dbfs - peak
    g = 10 ** (gain_db / 20)
    out = [max(-32768, min(32767, int(round(s * g)))) for s in samples]
    return out, gain_db


def write_wav(path, samples, rate=SAMPLE_RATE):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(samples_to_pcm(samples))


def read_wav(path):
    with wave.open(path, "rb") as w:
        return w.getframerate(), w.getnchannels(), pcm_to_samples(w.readframes(w.getnframes()))


# ---------- 錄一段 ----------

async def record_once(client, model, voice, text, system_text, language_code, hints=None, timeout_s=60):
    from google.genai import types
    config = types.LiveConnectConfig(
        response_modalities=["AUDIO"],
        system_instruction=system_text,
        # 跟真的通話同一種逐字稿設定（語言提示照台灣中文），拿來比對有沒有唸對。
        output_audio_transcription=types.AudioTranscriptionConfig(
            language_hints=types.LanguageHints(language_codes=list(hints)) if hints else None,
        ),
        speech_config=types.SpeechConfig(
            language_code=language_code,
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice)
            ),
        ),
    )
    audio = bytearray()
    heard = []

    async def _go():
        async with client.aio.live.connect(model=model, config=config) as session:
            await session.send_client_content(
                turns=types.Content(role="user", parts=[types.Part(text=build_user_turn(text))]),
                turn_complete=True,
            )
            async for msg in session.receive():
                if getattr(msg, "data", None):
                    audio.extend(msg.data)
                sc = getattr(msg, "server_content", None)
                if sc is None:
                    continue
                ot = getattr(sc, "output_transcription", None)
                if ot is not None and getattr(ot, "text", None):
                    heard.append(ot.text)
                if getattr(sc, "turn_complete", False):
                    break

    await asyncio.wait_for(_go(), timeout_s)
    return bytes(audio), "".join(heard)


async def record_voice(client, model, voice, text, system_text, language_code, out_dir, tries=MAX_TRIES, hints=None):
    best = None
    for attempt in range(1, tries + 1):
        try:
            pcm, heard = await record_once(client, model, voice, text, system_text, language_code, hints=hints)
        except Exception as exc:  # 連線失敗、額度、模型拒收……記下來再試
            best = best or {"voice": voice, "error": f"{type(exc).__name__}: {str(exc)[:160]}"}
            continue
        sim = transcript_similarity(text, heard)
        row = {"voice": voice, "attempt": attempt, "pcm": pcm, "heard": heard, "similarity": sim}
        if best is None or "pcm" not in best or sim > best["similarity"]:
            best = row
        if sim >= MIN_SIMILARITY and pcm:
            break
    if not best or "pcm" not in best or not best["pcm"]:
        return best or {"voice": voice, "error": "no_audio"}
    raw = pcm_to_samples(best["pcm"])
    trimmed = trim_silence(raw)
    final, gain = normalize(trimmed)
    path = os.path.join(out_dir, f"寧寧試聽-{voice}.wav")
    write_wav(path, final)
    best.pop("pcm")
    best.update({
        "file": os.path.basename(path),
        "seconds": round(len(final) / SAMPLE_RATE, 2),
        "rms_dbfs_raw": round(rms_dbfs(trimmed), 1),
        "rms_dbfs": round(rms_dbfs(final), 1),
        "peak_dbfs": round(peak_dbfs(final), 1),
        "gain_db": round(gain, 1),
    })
    return best


def write_report(out_dir, rows, model, text):
    lines = [
        "# 寧寧試聽音檔量測",
        "",
        f"- 模型：{model}",
        f"- 唸的那段話：{text}",
        f"- 統一音量目標：平均 {TARGET_RMS_DBFS:.0f} dBFS、最高點不超過 {PEAK_CEILING_DBFS:.0f} dBFS",
        "",
        "| 聲音 | 檔名 | 長度（秒） | 平均音量 dBFS | 最高點 dBFS | 逐字稿相似度 | 第幾次錄 |",
        "|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        if "file" not in r:
            lines.append(f"| {r['voice']} | 失敗 | – | – | – | – | {r.get('error', '')} |")
            continue
        lines.append(
            f"| {r['voice']} | {r['file']} | {r['seconds']} | {r['rms_dbfs']} | {r['peak_dbfs']} | "
            f"{r['similarity']:.0%} | {r['attempt']} |"
        )
    lines += ["", "## 模型自己的逐字稿", ""]
    for r in rows:
        lines.append(f"- {r['voice']}：{r.get('heard', '') or '（無）'}")
    with open(os.path.join(out_dir, "量測.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    with open(os.path.join(out_dir, "量測.json"), "w", encoding="utf-8") as f:
        json.dump({"model": model, "text": text, "rows": rows}, f, ensure_ascii=False, indent=2)


async def main_async(args, client=None):
    sys.path.insert(0, ENGINE)
    import localization
    language_code = localization.speech_language_code("zh-TW")
    hints = localization.asr_language_hints("zh-TW")
    system_text = build_system_instruction()
    if client is None:
        key = read_api_key(args.env_file)
        if not key:
            sys.exit("找不到 GEMINI_API_KEYS／GEMINI_API_KEY（用 --env-file 指到 engine/.env.local）")
        from google import genai
        client = genai.Client(api_key=key)
    os.makedirs(args.out, exist_ok=True)
    rows = []
    for voice in args.voices:
        print(f"錄 {voice} …", flush=True)
        row = await record_voice(client, args.model, voice, args.text, system_text, language_code, args.out, hints=hints)
        rows.append(row)
        if "file" in row:
            print(f"  {row['file']}：{row['seconds']} 秒、相似度 {row['similarity']:.0%}", flush=True)
        else:
            print(f"  失敗：{row.get('error')}", flush=True)
    write_report(args.out, rows, args.model, args.text)
    print(f"完成，檔案在 {os.path.abspath(args.out)}")
    return rows


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="錄寧寧試聽音檔")
    p.add_argument("--env-file", default=os.path.join(ENGINE, ".env.local"))
    p.add_argument("--out", default="ningning-voice-samples")
    p.add_argument("--model", default=os.environ.get("MUNEA_VOICE_MODEL_OVERRIDE") or "gemini-4-live")
    p.add_argument("--voices", nargs="+", default=list(DEFAULT_VOICES))
    p.add_argument("--text", default=DEFAULT_TEXT)
    return p.parse_args(argv)


if __name__ == "__main__":
    asyncio.run(main_async(parse_args()))
