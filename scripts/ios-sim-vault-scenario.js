
// ===== MUNEA iOS SIMULATOR VAULT SCENARIO (test builds only) =====
// Appended to the GENERATED ios/App/App/public/src/auth-config.js by the iOS simulator vault
// test workflow. Never part of web/ or of any shipped build.
// It proves, inside a real WKWebView, that App data written through localStorage ends up
// encrypted on disk, survives a relaunch, and that old plaintext is migrated and removed.
(function () {
  if (window.__MUNEA_SIM_VAULT__) return;
  window.__MUNEA_SIM_VAULT__ = true;
  var VAULT_MARK = 'MUNEAVAULTPLAINTEXTMARKER20261216';
  var CONTROL_MARK = 'MUNEACONTROLPLAINTEXTMARKER20261216';
  function log(tag, obj) {
    try { console.log('MUNEA_SIM ' + tag + ' ' + JSON.stringify(obj || {})); } catch (e) {}
  }
  function keys() {
    var out = [];
    try { for (var i = 0; i < localStorage.length; i++) out.push(localStorage.key(i)); } catch (e) { out.push('ERR ' + e); }
    return out.slice(0, 60);
  }
  var state = window.MuneaSecureStore || {};
  var run = 0;
  var markerBefore = null;
  var controlBefore = null;
  try { run = parseInt(localStorage.getItem('munea.simVaultRun') || '0', 10) || 0; } catch (e) {}
  try { markerBefore = localStorage.getItem('munea.simVaultMarker'); } catch (e) { markerBefore = 'ERR ' + e; }
  try { controlBefore = localStorage.getItem('munea.simControl'); } catch (e) { controlBefore = 'ERR ' + e; }
  log('vault_boot', {
    active: state.active === true,
    platform: state.platform || '',
    mode: state.mode || '',
    degraded: state.degraded === true,
    reason: state.reason || '',
    migrated: state.migrated || 0,
    run: run,
    markerSurvived: markerBefore === VAULT_MARK + '-用藥與健康',
    controlMigratedIn: controlBefore === CONTROL_MARK,
    bootVarGone: window.__muneaVaultBoot == null,
    keysAtBoot: keys(),
  });
  try {
    localStorage.setItem('munea.simVaultMarker', VAULT_MARK + '-用藥與健康');
    localStorage.setItem('munea.simVaultRun', String(run + 1));
  } catch (e) { log('vault_write_error', { e: String(e) }); }

  // Positive control, first run only: write a different marker into the REAL WebView store
  // (a same-origin blank frame still sees the untouched one). The host must find this one on disk,
  // which proves its search works; the next launch must migrate it into the vault and clear it.
  function writeControl() {
    if (run !== 0) return;
    try {
      var frame = document.createElement('iframe');
      frame.style.display = 'none';
      (document.body || document.documentElement).appendChild(frame);
      var realStore = frame.contentWindow.localStorage;
      realStore.setItem('munea.simControl', CONTROL_MARK);
      log('vault_control_written', { realLength: realStore.length, sameObjectAsApp: realStore === localStorage });
      frame.remove();
    } catch (e) { log('vault_control_error', { e: String(e) }); }
  }
  if (document.body) writeControl(); else document.addEventListener('DOMContentLoaded', writeControl);

  setTimeout(function () {
    var readBack = null;
    try { readBack = localStorage.getItem('munea.simVaultMarker'); } catch (e) {}
    log('vault_after', { readBackOk: readBack === VAULT_MARK + '-用藥與健康', count: keys().length, keys: keys() });
  }, 9000);
})();
