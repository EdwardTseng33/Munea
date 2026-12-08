#!/usr/bin/env node
// 守門（2026-12-02）：「介面檢查」那一組（test:ui-contracts）的每一支，上線前測試（test:launch）都要跑到。
// 起因：家人名字跳脫、登出清資料、通行碼標頭等 9 支只掛在 test:ui-contracts，
// 而自動流程與上線前測試都沒有跑那一組——等於寫了守門卻沒人站崗。
const scripts = require('../package.json').scripts;
const steps = (name) => scripts[name].split('&&').map((step) => step.trim()).filter(Boolean);
const launch = new Set(steps('test:launch'));
const missing = steps('test:ui-contracts').filter((step) => !launch.has(step));
if (missing.length) {
  console.error('FAIL 這些介面檢查沒有掛進 test:launch：');
  for (const step of missing) console.error(' - ' + step);
  process.exit(1);
}
console.log(`PASS test:launch 涵蓋 test:ui-contracts 的 ${steps('test:ui-contracts').length} 支檢查`);
