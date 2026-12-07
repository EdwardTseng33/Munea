#!/usr/bin/env node
// 一通電話的記憶只由一邊存（2026-12-04）。
//
// 12/4 正式線實測：同一通被 App 與語音機各存一次（source=app turns=6、source=live_voice turns=7）。
// App 那份只有內部一行摘要，而且跟語音機那份幾乎同時到，靠後端排隊＋對帳才沒重複。
// 語音機收線代存自 #788 起等到存完（60 秒），所以 App 掛斷那份拿掉。
//
// 這支守住三件事：
//   ① App 不再有「掛斷把整通送去 /butler/post-turn」那條路，也不再為它累積逐字
//   ② 語音機收線代存還在（拿掉 App 那份的前提）
//   ③ 後端仍收 /butler/post-turn——舊版 App 還在外面，會繼續送
//
// 跑法：node scripts/test-app-call-memory-single-writer.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const app = read('web/src/app.js');

// ① App 端
assert(!/saveMemory\s*\(/.test(app),
  'App 又出現 saveMemory()——同一通電話會被 App 與語音機各存一次');
assert(!/_transcript\b/.test(app),
  'App 又在累積整通逐字（_transcript）——它唯一的用途是掛斷時自己送記憶，那條路已拿掉');
const postTurnCalls = app.match(/brainPost\('\/butler\/post-turn'/g) || [];
assert.strictEqual(postTurnCalls.length, 1,
  'App 送 /butler/post-turn 的地方應只剩文字聊後整理（postTurnReview）一處');
const reviewAt = app.indexOf('function postTurnReview()');
assert(reviewAt >= 0, 'postTurnReview 不見了');
assert(app.indexOf("brainPost('/butler/post-turn'") > reviewAt
  && app.indexOf("brainPost('/butler/post-turn'") - reviewAt < 400,
  '剩下那一處 /butler/post-turn 應在 postTurnReview 裡');

// ② 語音機收線代存還在
const voice = read('engine/live_voice_server.py');
assert(voice.includes('"/voice/call-memory"'),
  '語音機收線代存不見了——App 那份已拿掉，這通會整個沒存');
assert(/timeout=CALL_MEMORY_BRAIN_TIMEOUT_S/.test(voice),
  '語音機收線代存沒用專用等待時間——回到 8 秒就放棄的話，慢的時候這通會沒存');
assert(/CALL_MEMORY_BRAIN_TIMEOUT_S = int\(os\.environ\.get\("MUNEA_CALL_MEMORY_BRAIN_TIMEOUT_S", "60"\)\)/.test(voice),
  '語音機收線代存的預設等待時間被改了——App 端已沒有保底，請先確認夠長');

// ③ 後端仍相容舊版 App
const server = read('engine/server.py');
assert(server.includes('elif self.path == "/butler/post-turn":'),
  '後端不再收 /butler/post-turn——舊版 App 掛斷時還會送');
assert(server.includes('"source": "live_voice"'),
  '語音機代存不再標 source=live_voice——後端分不出兩份是誰送的');

console.log('PASS call memory single writer: App 掛斷不再自己送、語音機收線代存還在、後端仍收舊版 App');
