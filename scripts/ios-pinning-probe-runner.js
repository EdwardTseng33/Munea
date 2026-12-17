
// ===== MUNEA iOS SIMULATOR PINNING PROBE RUNNER (test builds only) =====
// 憑證綁定實測（資安檢測 4.1.4.2.2）：雲端流程把 scripts/pinning-probe-page.js 與這一段
// 接在「產生出來的」ios/App/App/public/src/auth-config.js 後面，App 一開就自己連一輪、
// 把結果用 console.log 印出來（模擬器的主控台收得到）。不在 web/ 裡、不會進任何送審的安裝包。
(function () {
  if (window.__MUNEA_PIN_RUNNER__) return;
  window.__MUNEA_PIN_RUNNER__ = true;
  function log(tag, obj) {
    try { console.log('MUNEA_PIN ' + tag + ' ' + JSON.stringify(obj || {})); } catch (e) {}
  }
  setTimeout(function () {
    if (typeof window.__muneaPinningProbe !== 'function') { log('error', { e: 'probe missing' }); return; }
    window.__muneaPinningProbe().then(function (result) {
      log('env', { origin: result.origin, userAgent: result.userAgent });
      result.rows.forEach(function (row) { log('row', row); });
      log('done', { count: result.rows.length });
    }).catch(function (e) { log('error', { e: String(e) }); });
  }, 6000);
})();
