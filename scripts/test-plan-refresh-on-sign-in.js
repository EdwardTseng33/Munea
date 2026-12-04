#!/usr/bin/env node
// 守門（2026-12-04）：登入狀態一確認，就要向伺服器問一次方案。
// 起因：開 App 時那一次問方案常趕在登入狀態讀出來之前，被 isLoggedIn() 跳過、之後沒人補問；
// 後台把帳號改成 Pro，iPhone 完全重開 App 仍顯示免費（正式主機紀錄只有 /credits/balance、沒有 /entitlements）。
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'src', 'app.js'), 'utf8');
const start = src.indexOf("window.addEventListener('munea:auth-state'");
if (start < 0) { console.error('FAIL 找不到 munea:auth-state 的監聽'); process.exit(1); }
const signedIn = src.indexOf("if (detail.status === 'signed-in') {", start);
const elseAt = src.indexOf('} else {', signedIn);
if (signedIn < 0 || elseAt < 0) { console.error('FAIL 找不到登入成功那一段'); process.exit(1); }
const branch = src.slice(signedIn, elseAt);
if (!/refreshServerPlanEntitlement\(\)/.test(branch)) {
  console.error('FAIL 登入成功後沒有向伺服器問方案（refreshServerPlanEntitlement），開 App 會停在舊方案');
  process.exit(1);
}
console.log('PASS 登入成功後會向伺服器問一次方案');
