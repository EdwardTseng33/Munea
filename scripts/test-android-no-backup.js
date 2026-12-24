#!/usr/bin/env node
// 資安檢測 B4：Android 系統備份不能帶走 App 本機資料（登入憑證、健康與用藥資料）。
// 守三件事：allowBackup=false、fullBackupContent=false、dataExtractionRules 把雲端備份與換機轉移都整包排除。
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const fail = (msg) => { console.error('FAIL ' + msg); process.exit(1); };

const manifest = read('android/app/src/main/AndroidManifest.xml');
const app = (manifest.match(/<application\b[^>]*>/) || [''])[0];
if (!app) fail('找不到 <application> 標籤');
if (!/android:allowBackup="false"/.test(app)) fail('android:allowBackup 必須是 false');
if (/android:allowBackup="true"/.test(manifest)) fail('還有地方寫 allowBackup="true"');
if (!/android:fullBackupContent="false"/.test(app)) fail('android:fullBackupContent 必須是 false');
if (!/android:dataExtractionRules="@xml\/data_extraction_rules"/.test(app)) fail('沒有指向 data_extraction_rules');

const rules = read('android/app/src/main/res/xml/data_extraction_rules.xml');
for (const section of ['cloud-backup', 'device-transfer']) {
  const m = rules.match(new RegExp('<' + section + '>([\\s\\S]*?)</' + section + '>'));
  if (!m) fail('data_extraction_rules 缺 <' + section + '>');
  if (/<include\b/.test(m[1])) fail('<' + section + '> 不該有 include');
  for (const domain of ['root', 'file', 'database', 'sharedpref', 'external']) {
    if (!new RegExp('<exclude\\s+domain="' + domain + '"\\s*/>').test(m[1])) fail('<' + section + '> 沒排除 ' + domain);
  }
}
console.log('Android no-backup PASS：系統備份關閉、雲端備份與換機轉移都整包排除');
