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

// 守門（2026-12-19）：Python 測試檔的 `if __name__ == "__main__":` 一定要在檔案最後。
// 起因：test:launch 是用 `python 檔名` 一支一支跑，跑到這一段就開始測、測完就結束；
// 寫在它後面的測試類別永遠不會被跑到——engine/test_enterprise_seats.py 與
// engine/test_worker_clock_patrol.py 就這樣靜靜少跑了 10 題（整組跑 41 題、單檔跑只有 31 題）。
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
// 暫時放行：這個檔的同一個毛病由 #842（claude/voice-line-batch-20261219）在修，這裡不搶改。
// #842 合併後這一行就沒有作用，請拿掉。
const pendingFix = new Set(['engine/test_voice_call_memory.py']);
const mainGuard = /^if\s+__name__\s*==\s*['"]__main__['"]\s*:/;
const lateTest = /^\s*class\s+\w+\s*\([^)]*TestCase[^)]*\)\s*:|^\s*(?:async\s+)?def\s+test_\w*\s*\(/;
const offenders = [];
let scanned = 0;
for (const dir of ['engine', 'scripts']) {
  for (const name of fs.readdirSync(path.join(root, dir)).filter((n) => /^test_.*\.py$/.test(n)).sort()) {
    const rel = `${dir}/${name}`;
    const lines = fs.readFileSync(path.join(root, dir, name), 'utf8').split(/\r?\n/);
    let guard = -1;
    lines.forEach((line, i) => { if (mainGuard.test(line)) guard = i; });
    if (guard < 0) continue;
    scanned += 1;
    const late = [];
    for (let i = guard + 1; i < lines.length; i += 1) if (lateTest.test(lines[i])) late.push(i + 1);
    if (!late.length) continue;
    if (pendingFix.has(rel)) {
      scanned -= 1;
      console.log(`SKIP ${rel}：收尾段後面還有 ${late.length} 處測試，等 #842 修`);
      continue;
    }
    offenders.push(`${rel}：收尾段在第 ${guard + 1} 行，後面第 ${late.slice(0, 5).join('、')} 行${late.length > 5 ? ' 等' : ''}還有測試`);
  }
}
if (offenders.length) {
  console.error('FAIL 這些測試檔的 `if __name__ == "__main__":` 不在最後，後面的測試單檔跑時不會被跑到：');
  for (const line of offenders) console.error(' - ' + line);
  console.error('修法：把那一段搬到檔案最後。');
  process.exit(1);
}
console.log(`PASS ${scanned} 支 Python 測試檔的收尾段後面都沒有測試`);
