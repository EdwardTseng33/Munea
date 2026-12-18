#!/usr/bin/env node
// App 加固守門總表（資安檢測 D4）。
// 新的加固檢查請加在下面的清單，一支一行——不要再去改 package.json 的 test:launch。
// 那一行是單行長字串，每份改動都往尾巴加一支，就會互相衝突（2026-12-15 一天撞了三份）。
const { spawnSync } = require('child_process');
const path = require('path');

const GUARDS = [
  'test-android-no-backup.js',
];

let failed = 0;
for (const name of GUARDS) {
  const r = spawnSync(process.execPath, [path.join(__dirname, name)], { stdio: 'inherit' });
  if (r.status !== 0) failed += 1;
}
if (failed) {
  console.error(`App hardening guards FAIL：${failed}/${GUARDS.length} 支沒過`);
  process.exit(1);
}
console.log(`App hardening guards PASS：${GUARDS.length} 支全過`);
