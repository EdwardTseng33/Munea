# -*- coding: utf-8 -*-
"""官網示範片的寧寧配音：用 App 通話的同一個即時語音模型錄，不用念稿工具。

念稿工具（tts_demo_lines.py）的聲音跟 App 通話聽起來不一樣，2026-12-23 起示範片改用這支。
聲音名稱與人設直接讀 engine/characters.json，換聲音後重跑就會跟著換；台詞共用 tts_demo_lines.py 的 LINES。

用法：python -X utf8 tools/ningning-rig/live_demo_lines.py <輸出資料夾> [zh,en,ja] [每種錄幾次] [角色，預設寧寧] [模型]
需要 google-genai 2.34.0。鑰匙從 engine/.env.local（或環境變數 GEMINI_API_KEY）讀，不印出來。
每次音高會飄，多錄幾次再挑；一定要聽寫核對，開頭第一個字偶爾會走樣。
輸出：<語言>-<次數>.wav（24kHz 單聲道）與同名 .levels.json（每 90 毫秒的音量，給 face-video.js 對嘴型）。
"""
import asyncio, json, math, os, re, sys, wave
from array import array

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
RATE = 24000
CODES = {'zh': ('cmn-TW', ['cmn-Hant-TW', 'en-US']), 'en': ('en-US', ['en-US']), 'ja': ('ja-JP', ['ja-JP'])}
TONE = '放低、放軟，帶一點磁性；聽得出在乎，帶一點點暖暖的笑意，但不甜。不要撒嬌、不要氣音、不要播音腔、不要像在念稿。'
SCENE = {
    'zh': '\n\n[這一刻]\n早上，家裡很安靜。你坐在長輩旁邊，跟對方說早安。用台灣人平常說話的口音。\n聲音：',
    'en': '\n\n[這一刻]\n早上，你坐在長輩旁邊，用自然的美式英文跟對方說早安。整段只說英文。\n聲音：',
    'ja': '\n\n[這一刻]\n早上，你坐在長輩旁邊，用自然的日文跟對方說早安。整段只說日文。\n聲音：',
}
ASK = {
    'zh': '你要對他說的就是這幾句，字不改、不加，用說話的方式講給他聽：\n',
    'en': 'Say exactly these sentences to them, changing and adding nothing, the way you would really speak:\n',
    'ja': '次の言葉を、一字一句変えず、付け足さず、話しかけるように言ってください：\n',
}


def tone_of(char):
    # 寧寧用選定那段的講法；其他角色照自己在 characters.json 的講法
    return TONE if char['voice'] == 'Laomedeia' else (char.get('style') or TONE).rstrip('：:')


def api_key():
    if os.environ.get('GEMINI_API_KEY'):
        return os.environ['GEMINI_API_KEY']
    for path in (os.path.join(ROOT, 'engine/.env.local'), 'E:/Claude/Munea/engine/.env.local'):
        if os.path.exists(path):
            for line in open(path, encoding='utf-8'):
                m = re.match(r'^GEMINI_API_KEY=(.+)$', line.strip())
                if m:
                    return m.group(1).strip().strip('"').strip("'")
    raise SystemExit('找不到 GEMINI_API_KEY')


def lines():
    src = open(os.path.join(HERE, 'tts_demo_lines.py'), encoding='utf-8').read()
    ns = {}
    exec(re.search(r'^LINES = \{.*?^\}', src, re.S | re.M).group(0), ns)
    return {k: v[1] for k, v in ns['LINES'].items()}


def rms(s):
    return math.sqrt(sum(v * v for v in s) / len(s)) if len(s) else 0.0


def trim(s, keep=0.15):
    w = RATE // 100
    loud = [i for i in range(0, len(s), w) if rms(s[i:i + w]) > 104]   # 約 -50dB
    pad = int(RATE * keep)
    return s[max(0, loud[0] - pad):loud[-1] + w + pad] if loud else s


async def take(client, types, model, char, lang, text):
    code, hints = CODES[lang]
    config = types.LiveConnectConfig(
        response_modalities=['AUDIO'], system_instruction=char['persona'] + SCENE[lang] + tone_of(char),
        output_audio_transcription=types.AudioTranscriptionConfig(language_hints=types.LanguageHints(language_codes=hints)),
        speech_config=types.SpeechConfig(language_code=code, voice_config=types.VoiceConfig(
            prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=char['voice']))))
    audio, heard = bytearray(), []
    async with client.aio.live.connect(model=model, config=config) as session:
        await session.send_client_content(turns=types.Content(role='user', parts=[types.Part(text=ASK[lang] + text)]), turn_complete=True)
        async for msg in session.receive():
            if getattr(msg, 'data', None):
                audio.extend(msg.data)
            sc = getattr(msg, 'server_content', None)
            if sc and getattr(sc, 'output_transcription', None) and sc.output_transcription.text:
                heard.append(sc.output_transcription.text)
            if sc and getattr(sc, 'turn_complete', False):
                break
    return trim(array('h', bytes(audio))), ''.join(heard)


async def main():
    out = sys.argv[1]
    langs = (sys.argv[2] if len(sys.argv) > 2 else 'zh,en,ja').split(',')
    count = int(sys.argv[3]) if len(sys.argv) > 3 else 4
    who = sys.argv[4] if len(sys.argv) > 4 else '寧寧'
    model = sys.argv[5] if len(sys.argv) > 5 else 'gemini-4-live'
    os.makedirs(out, exist_ok=True)
    from google import genai
    from google.genai import types
    client, text = genai.Client(api_key=api_key()), lines()
    char = json.load(open(os.path.join(ROOT, 'engine/characters.json'), encoding='utf-8'))[who]
    gate, failed = asyncio.Semaphore(5), []

    async def one(lang, k):
        async with gate:
            try:
                pcm, heard = await asyncio.wait_for(take(client, types, model, char, lang, text[lang]), 40)
            except Exception as exc:
                failed.append(f'{lang}-{k}')
                return print(f'{lang}-{k} 失敗：{type(exc).__name__} {str(exc)[:120]}', flush=True)
        if not len(pcm):
            failed.append(f'{lang}-{k}')
            return print(f'{lang}-{k} 失敗：沒有聲音', flush=True)
        base, step = os.path.join(out, f'{lang}-{k}'), int(RATE * 0.09)
        with wave.open(base + '.wav', 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(pcm.tobytes())
        json.dump([round(rms(pcm[i:i + step]) / 32768, 4) for i in range(0, len(pcm), step)], open(base + '.levels.json', 'w'))
        print(f"{lang}-{k} {char['voice']} {len(pcm) / RATE:.1f} 秒｜{heard.strip()}", flush=True)

    await asyncio.gather(*[one(l, k) for l in langs for k in range(1, count + 1)])
    if failed:
        raise SystemExit('沒錄到：' + '、'.join(failed))

if __name__ == '__main__':
    asyncio.run(main())
