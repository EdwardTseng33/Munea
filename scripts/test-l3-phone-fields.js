#!/usr/bin/env node
/* 守門：電話欄位的型別與長度（資安檢測 4.1.5.4.1，L3 · 2026-12-17）
   App 目前沒有任何要使用者打電話號碼的欄位——緊急聯絡人是從家人圈名單裡挑人，不是打號碼。
   這支守的是「以後有人加電話欄位」：一定要是 type="tel"、inputmode="tel"、maxlength 不超過 20、autocomplete="off"。
   掃的範圍＝App 首頁與它載入的每一支程式（含程式裡用字串組出來的 <input>）；後台與機構頁不打包進 App，不在這裡。
   只讀檔、不連網。由 test-ui-contracts.js 掛進去跑，所以不呼叫 process.exit(0)。 */
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const PHONE_MAXLENGTH = 20;
// 看起來是「電話」的欄位：id／name／提示文字裡有 phone、tel、mobile、電話、手機號
// （tel 要分開看：hotelName 不是電話，emergencyTel、tel-home 才是）
const PHONE_WORD = /phone|mobile|電話|手機號/i;
const TEL_WORD = /(?:^|[^A-Za-z])tel(?:[^a-z]|$)|[a-z]Tel(?:[^a-z]|$)/;
const PHONE_HINT = { test: (text) => PHONE_WORD.test(text) || TEL_WORD.test(text) };
const attr = (tag, name) => {
  const match = tag.match(new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i'));
  return match ? (match[1] !== undefined ? match[1] : match[2]) : null;
};

function phoneFieldProblems(tag) {
  const type = (attr(tag, 'type') || 'text').toLowerCase();
  if (['range', 'date', 'time', 'file', 'checkbox', 'radio', 'hidden', 'color'].includes(type)) return null;
  const hints = ['id', 'name', 'placeholder', 'aria-label', 'data-i18n-placeholder', 'data-i18n-aria-label', 'autocomplete']
    .map((name) => attr(tag, name) || '').join(' ');
  if (type !== 'tel' && !PHONE_HINT.test(hints)) return null;   // 不是電話欄位
  const problems = [];
  if (type !== 'tel') problems.push('type 要是 "tel"');
  if ((attr(tag, 'inputmode') || '').toLowerCase() !== 'tel') problems.push('inputmode 要是 "tel"');
  const maxlength = Number(attr(tag, 'maxlength'));
  if (!(maxlength >= 1 && maxlength <= PHONE_MAXLENGTH)) problems.push(`maxlength 要在 1–${PHONE_MAXLENGTH} 之間`);
  if ((attr(tag, 'autocomplete') || '').toLowerCase() !== 'off') problems.push('autocomplete 要是 "off"');
  return problems;
}

const failures = [];

// 自我檢查：這把尺真的量得出問題（量不出來＝這支測試是空的）
const selfCheck = [
  ['<input id="contactPhone" type="text">', 4],
  ['<input type="tel" id="x">', 3],
  ['<input id="emergencyTel" type="tel" inputmode="tel" maxlength="40" autocomplete="off">', 1],
  ['<input placeholder="請輸入電話" maxlength="20">', 3],
  ['<input id="contactPhone" type="tel" inputmode="tel" maxlength="20" autocomplete="off">', 0],
  ['<input id="eventName" maxlength="20">', null],
  ['<input id="hotelName" maxlength="20">', null],
  ['<input type="range" id="phoneVolume">', null],
];
for (const [tag, expected] of selfCheck) {
  const problems = phoneFieldProblems(tag);
  const got = problems === null ? null : problems.length;
  if (got !== expected) failures.push(`自我檢查沒過：${tag} 應該量出 ${expected}，實際 ${got}`);
}

// App 首頁＋它載入的每一支自家程式（第三方套件不算）
const index = read('web/index.html');
const files = ['web/index.html'];
for (const match of index.matchAll(/<script\b[^>]*\bsrc="([^"?]+)[^"]*"/g)) {
  const src = match[1];
  if (/^src\/vendor\//.test(src) || /^(https?:)?\/\//.test(src)) continue;
  const file = 'web/' + src;
  if (fs.existsSync(path.join(root, file)) && !files.includes(file)) files.push(file);
}

let inputs = 0;
let phoneFields = 0;
for (const file of files) {
  const source = read(file);
  for (const match of source.matchAll(/<input\b[^>]*>/gi)) {
    inputs += 1;
    const problems = phoneFieldProblems(match[0]);
    if (problems === null) continue;
    phoneFields += 1;
    if (problems.length) failures.push(`${file}：${match[0].slice(0, 120)} → ${problems.join('、')}`);
  }
  // 程式用 createElement 組的欄位：設成 tel 的也要一起給長度上限
  if (/\.type\s*=\s*['"]tel['"]|setAttribute\(\s*['"]type['"]\s*,\s*['"]tel['"]/.test(source)
      && !/maxLength\s*=|setAttribute\(\s*['"]maxlength['"]/.test(source)) {
    failures.push(`${file}：程式裡把欄位設成 tel，卻沒有設 maxlength`);
  }
}

if (inputs < 30) failures.push(`只掃到 ${inputs} 個輸入欄位，比預期少很多——掃描範圍可能壞了`);

if (failures.length) {
  console.error('FAIL 電話欄位型別與長度（資安檢測 4.1.5.4.1）');
  for (const message of failures) console.error(' - ' + message);
  process.exit(1);
}
console.log(`PASS 電話欄位守門：掃了 ${files.length} 個檔、${inputs} 個輸入欄位，App 目前有 ${phoneFields} 個電話欄位（有的話都要 tel／20 字內／不自動填入）`);
