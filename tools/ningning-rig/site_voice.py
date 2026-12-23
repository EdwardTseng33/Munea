# -*- coding: utf-8 -*-
"""官網「聽她說話」用的聲音：從示範片（munea-b2b/assets/*-talk-demo*.mp4）抽出聲音檔，順便算嘴型與字幕時間。

用法（在程式庫根目錄）：python -X utf8 tools/ningning-rig/site_voice.py
輸出：app-site/assets/voice/<角色>-<語言>.m4a、site-src/voice.json（build.mjs 會把它放進頁面）。
只放到「今天有好一點嗎？」為止：後半句說她會再提醒吃藥，但通話中她還不會主動提（2026-12-23 信任審查），
等產品真的做到再放回來。STOP 是後半句開口的時間，在那之前收掉。
換示範片以後：重跑這支，再聽寫一次確認語言與字幕對得上（2026-12-23：中文版沐沐放成英文，兩個月沒人發現）。
"""
import json, math, os, subprocess
from array import array

RATE, STEP = 24000, 0.09
# 每一句字幕配示範片裡的開口時間（秒）；台詞與 tts_demo_lines.py 的 LINES 相同
TEXT = {
    'zh': ['阿姨早安', '昨天晚上有睡好嗎？', '你上次說膝蓋會痠', '今天有好一點嗎？'],
    'en': ['Good morning!', 'Did you sleep well last night?', 'You mentioned your knee was aching', 'Is it any better today?'],
    'ja': ['おはようございます', '昨日はよく眠れましたか？', 'この前、膝が痛いとおっしゃっていましたが', '今日は少し楽になりましたか？'],
    'es': ['¡Buenos días!', '¿Durmió bien anoche?', 'Me contó que le dolía la rodilla', '¿Hoy está un poco mejor?'],
}
START = {
    'ningning': {'zh': [.43, 2.01, 4.29, 6.46], 'en': [.64, 1.94, 3.76, 5.59], 'ja': [.67, 2.30, 4.66, 7.71], 'es': [.68, 1.94, 3.83, 6.24]},
    'mumu': {'zh': [.44, 1.98, 4.40, 6.51], 'en': [.32, 1.62, 4.23, 6.45], 'ja': [.48, 2.45, 5.31, 8.81], 'es': [.33, 1.70, 3.71, 6.35]},
}
STOP = {
    'ningning': {'zh': 8.46, 'en': 7.23, 'ja': 10.25, 'es': 8.61},
    'mumu': {'zh': 8.51, 'en': 8.48, 'ja': 12.05, 'es': 8.70},
}


def main():
    out = {}
    for who, langs in START.items():
        out[who] = {}
        for lang, starts in langs.items():
            assert len(starts) == len(TEXT[lang]), (who, lang)
            src = f"munea-b2b/assets/{who}-talk-demo{'' if lang == 'zh' else '-' + lang}.mp4"
            cut = max(0, starts[0] - .12)                       # 去掉開頭空白，按下去馬上開口
            raw = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-ss', f'{cut:.2f}', '-t', f'{STOP[who][lang] - .12 - cut:.2f}', '-i', src, '-vn', '-ac', '1', '-ar', str(RATE), '-f', 's16le', '-'], capture_output=True, check=True).stdout
            pcm, n = array('h', raw), int(RATE * STEP)
            for i in range(1, 1201):                            # 最後 0.05 秒收小，不會「啪」一聲
                pcm[-i] = int(pcm[-i] * i / 1200)
            raw = pcm.tobytes()
            level = [round(math.sqrt(sum(v * v for v in pcm[i:i + n]) / len(pcm[i:i + n])) / 32768, 3) for i in range(0, len(pcm), n)]
            subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-f', 's16le', '-ar', str(RATE), '-ac', '1', '-i', '-', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', f'app-site/assets/voice/{who}-{lang}.m4a'], input=raw, check=True)
            out[who][lang] = {'cues': [[round(t - cut, 2), s] for t, s in zip(starts, TEXT[lang])], 'level': level}
            print(who, lang, f'{len(pcm) / RATE:.1f} 秒', os.path.getsize(f'app-site/assets/voice/{who}-{lang}.m4a') // 1024, 'KB')
    with open('site-src/voice.json', 'w', encoding='utf-8', newline='\n') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
        f.write('\n')


if __name__ == '__main__':
    main()
