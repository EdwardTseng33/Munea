#!/usr/bin/env node
// 資安檢測 L3 的幾條「App 自己要守住」的規矩（基準 V4.0）。由 test-ui-contracts.js 帶著跑。
//   4.1.5.4.1 使用者輸入要有長度上限
//   4.1.5.1.3 Android 要防螢幕覆蓋攻擊（或主動警示）
const assert = require('assert');
const fs = require('fs');

const read = (file) => fs.readFileSync(file, 'utf8');

// ── 4.1.5.4.1：每一個讓使用者打字的欄位都要有長度上限 ─────────────────────────
{
  const html = read('web/index.html');
  const fields = html.match(/<(?:input|textarea)\b[^>]*>/gi) || [];
  const freeText = fields.filter((tag) => {
    if (/^<textarea/i.test(tag)) return true;
    const type = (tag.match(/\btype="([^"]*)"/i) || [])[1] || 'text';
    return ['text', 'search', 'tel', 'email', 'url', 'password'].includes(type.toLowerCase());
  });
  assert.ok(freeText.length >= 10, 'expected to find the App text fields');
  const missing = freeText.filter((tag) => !/\bmaxlength="\d+"/i.test(tag)).map((tag) => (tag.match(/\bid="([^"]*)"/) || [])[1] || tag.slice(0, 60));
  assert.deepStrictEqual(missing, [], 'Every free-text field needs a maxlength (4.1.5.4.1): ' + missing.join(', '));
}

// ── 4.1.5.1.3：Android 螢幕覆蓋攻擊防護 ──────────────────────────────────────
{
  const guard = read('android/app/src/main/java/net/munea/app/OverlayGuard.java');
  const activity = read('android/app/src/main/java/net/munea/app/MainActivity.java');
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.ok(guard.includes('setHideOverlayWindows(true)'), 'Android 12+ must ask the system to hide other apps\' overlay windows');
  assert.ok(guard.includes('MotionEvent.FLAG_WINDOW_IS_OBSCURED') && guard.includes('MotionEvent.FLAG_WINDOW_IS_PARTIALLY_OBSCURED'),
    'Older Android must detect an obscured window on touch');
  assert.ok(guard.includes('Toast.makeText('), 'Older Android must actively warn the user');
  assert.ok(/<uses-permission android:name="android\.permission\.HIDE_OVERLAY_WINDOWS"\s*\/>/.test(manifest),
    'setHideOverlayWindows needs the HIDE_OVERLAY_WINDOWS permission declared');
  assert.ok(activity.includes('overlayGuard.protect(this);'), 'MainActivity must turn the protection on');
  assert.ok(/dispatchTouchEvent\(MotionEvent event\) \{\s*overlayGuard\.onTouch\(this, event\);\s*return super\.dispatchTouchEvent\(event\);/.test(activity),
    'Touches must pass through the overlay check and still be delivered (warn, never block: screen-filter apps also cover the window)');
  assert.ok(!/\bLog\.[deivw]\(|printStackTrace|System\.out/.test(guard), 'OverlayGuard must not log');
}

// ── 4.1.2.3.5／4.1.2.3.6：iPhone 不把推播裝置代碼與就診摘要留在手機上 ─────────────
{
  const notify = read('ios/App/App/NotifyPlugin.swift');
  assert.ok(!/UserDefaults\.standard\.set\([^)]*[tT]oken/.test(notify), 'The push token must stay in memory, never in UserDefaults');
  assert.ok(/override public func load\(\) \{[\s\S]*?MuneaNotificationBridge\.purgeLegacyRemoteToken\(\)/.test(notify),
    'Upgrading must erase the push token older versions left in UserDefaults');
  const exporter = read('ios/App/App/ExportPlugin.swift');
  assert.ok(exporter.includes('if completed || activity == nil { Self.removeExportedFiles() }'), 'The exported PDF must be deleted once sharing ends');
  assert.ok(/override public func load\(\) \{\s*Self\.removeExportedFiles\(\)\s*Self\.removeLegacyExportedFiles\(\)/.test(exporter),
    'Leftover PDFs must be cleared when the App starts');
  assert.ok(exporter.includes('.completeFileProtectionUnlessOpen'), 'The exported PDF must be encrypted at rest');
}

// ── 4.1.1.1.2：只宣告真的用得到的權限；沒宣告的就不能呼叫（iPhone 會直接閃退）──────────
{
  const plist = read('ios/App/App/Info.plist');
  for (const key of ['NSSpeechRecognitionUsageDescription', 'NSLocalNetworkUsageDescription', 'NSAllowsLocalNetworking']) {
    assert.ok(!plist.includes(key), `${key} is not used by the shipped App and must not be declared`);
  }
  assert.ok(plist.includes('NSPinnedDomains'), 'Certificate pinning must stay in Info.plist');
  assert.ok(read('web/src/app.js').includes('const SR2 = isPackagedApp() ? null : (window.SpeechRecognition || window.webkitSpeechRecognition);'),
    'The packaged App must never call the system speech recognizer');
}

// ── 4.1.2.1.1／4.1.2.1.2：沒同意之前不對外連線；4.1.2.5.x／4.1.2.3.5：安卓的匯出與分享 ─────────
{
  const app = read('web/src/app.js');
  const body = (name) => app.slice(app.indexOf(name), app.indexOf('\n}', app.indexOf(name)));
  assert.ok(/^function preDialConnWarm\(reason\) \{\s*try \{\s*if \(!hasDataConsent\(\)\) return;/.test(body('function preDialConnWarm(reason)')),
    'The call warm-up must not contact our servers before the user agrees');

  const saver = read('android/app/src/main/java/net/munea/app/SaveFilePlugin.java');
  assert.ok(read('android/app/src/main/java/net/munea/app/MainActivity.java').includes('registerPlugin(SaveFilePlugin.class);'),
    'Android needs its own save/share plugin: the WebView has neither downloads nor navigator.share');
  assert.ok(saver.includes('Intent.ACTION_CREATE_DOCUMENT') && saver.includes('Intent.ACTION_SEND'), 'The user picks where the file goes and which App gets the text');
  assert.ok(!/getCacheDir|getFilesDir|getExternal|FileOutputStream|File\.createTempFile/.test(saver), 'The export must be written straight to the chosen place, never to a leftover file');
  assert.ok(!/\bLog\.[deivw]\(|printStackTrace|System\.out/.test(saver), 'SaveFilePlugin must not log');

  const exporter = app.slice(app.indexOf("$('#dataExportBtn').addEventListener"), app.indexOf("$('#dataDeleteBtn').addEventListener"));
  assert.ok(/if \(saver\) \{[\s\S]*?saver\.save\([\s\S]*?if \(!\(r && r\.saved\)\) return;[\s\S]*?\} else if \(navigator\.share/.test(exporter),
    'Android must only say the copy is ready after the file was really saved');
  const summary = app.slice(app.indexOf("$('#rptExportBtn').addEventListener"), app.indexOf('// 發起挑戰面板'));
  assert.ok(summary.indexOf('saver.shareText(') > 0 && summary.indexOf('saver.shareText(') < summary.indexOf('navigator.clipboard'),
    'On Android the visit summary goes through the share sheet, not the clipboard other Apps can read');
}

console.log('L3 app hardening PASS: text fields have length limits, Android overlay protection wired, iOS leaves no push token or PDF behind, unused iOS permissions removed, nothing leaves before consent, Android export really saves');
