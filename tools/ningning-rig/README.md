# 寧寧三層動畫素材產線（2026-10-26）

純色塊寧寧 → 身體／頭／五官三層＋嘴兩段＋閉眼＋桌子＋臉範圍遮罩，給 `web/src/companion-face.js` 用。

1. 底圖：`gen_gemini.py`（鑰匙讀 `engine/.env.local` 的 GEMINI_API_KEY）。距離感靠「縮小貼到同色背景＋桌子往下延伸」自己做，Gemini 不肯把人畫小。
2. 零件：對底圖做「只改嘴／只改眼」的修圖（提示詞要寫其他地方分毫不動）。
3. 拆層：`python build_rig.py <底圖> <零件資料夾> <輸出資料夾> rig-b-far.json`——印出 `rest-pose max diff 0` 才算拆對（不動時疊回去跟原圖一模一樣）。
4. 轉成 WebP 放 `web/avatars/ningning-rig/`。
5. 驗收影片：`NOHOME=1 node demo-video.js <本機網址> <輸出資料夾>` 逐格算畫面，再用 ffmpeg 配 `ning-story.wav`。

素材原圖在 `E:\Claude\image-assets\munea-ningning-rivestyle\far\s76\`。

## 示範片（`munea-b2b/assets/*-talk-demo*.mp4`）與官網聲音怎麼重做（2026-12-23）

1. 配音：`python -X utf8 live_demo_lines.py <資料夾> zh,en,ja 6`——用 App 通話的同一個模型與人設錄，聽寫核對後挑一段（寧寧音高中位約 190–200Hz）。
2. 臉：用 `e17d72b6^` 那版的 `web/src/companion-face.js`＋`web/avatars/ningning-rig/`。12/20 之後的版本多了聊聊頁的拱門遮罩，直接拿來錄人會缺一塊。
3. 畫面：把上面兩份跟 `face-only.html` 擺成 `src/`、`avatars/`、`_r/` 開本機網址，跑 `face-video.js "<網址>/_r/face-only.html?shift=14.84" <資料夾> --w 576 --h 768 --levels <語言>-<次數>.levels.json`。
4. 合成：聲音延後 400 毫秒對上畫面，音量對齊同語言的沐沐示範片，放進 `munea-b2b/assets/`。轉檔一定要帶 `-vf "scale=in_range=full:out_range=tv,format=yuv420p" -color_range tv`：截圖是 JPEG，不帶的話網頁上會偏亮、膚色變淡；轉完在瀏覽器裡跟封面圖比一次顏色。

5. 官網：官網不放影片，用 App 同一套臉（`app-site/face.js`）當場對嘴。跑 `python -X utf8 tools/ningning-rig/site_voice.py` 從示範片抽聲音、嘴型與字幕，再 `npm run site:build`。換過聲音就要對一次檔頭的字幕開口時間。

沐沐同一套做法：第 1 步最後多帶「沐沐」，臉用 `mumu-rig`、底色 `#F6EBD7`、`shift=14.58`。
**放進網站前，每一支都要從成品抽出聲音聽寫一次，確認語言對**：2026-10-29 重配音時，中文版的沐沐放成了英文，線上講了近兩個月英文才發現。

現況：中、英、日是 Laomedeia；西文片還是舊聲音（西文暫停更新）。`ningning-hello`、`ningning-idle` 沒有聲音，換聲音不用重做。
