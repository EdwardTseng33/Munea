/* 敏感畫面不給截圖（資安檢測 4.1.2.3.9，L3 · 2026-12-17）

   做法：健康數值、用藥、個人資料、家人圈邀請碼、購買這幾頁打開時，請 Android 原生外掛
   MuneaScreenGuard 把視窗標成不可擷取（截圖、錄影、投影都是黑的）；離開就拿掉，其他頁照常可截圖。
   iOS 系統不提供「擋截圖」，iOS 這邊靠 App 切換畫面遮罩（另一支 PR）；瀏覽器預覽與後台這支什麼都不做。

   哪些頁算敏感：下面兩張清單；之後新增的頁面，在元素上加 data-screen-guard 也會被保護。 */
(function () {
  'use strict';

  // settings：上方帳號卡會顯示登入的 Email。鑒真 12/18 回覆：登入相關畫面若顯示帳號也要擋截圖。
  var SENSITIVE_SCREENS = ['status', 'family', 'settings'];
  var SENSITIVE_OVERLAYS = [
    'reportModal',      // 就診摘要（健康）
    'careWeekModal',    // 一週照護（健康）
    'medRemindModal',   // 用藥提醒
    'medMgrModal',      // 用藥管理（含用藥照片）
    'visitModal',       // 回診
    'historyModal',     // 對話紀錄
    'profileModal',     // 個人資料
    'dataModal',        // 我的資料（匯出、刪除）
    'famCircleModal',   // 家人圈成員
    'inviteFamModal',   // 家人圈邀請碼
    'joinCircleModal',  // 輸入邀請碼
    'authSheet',        // 登入
    'topUpModal',       // 購買分鐘
    'planModal'         // 方案與購買
  ];

  var state = { active: false, secure: false, lastError: '' };
  window.MuneaScreenGuard = state;

  function plugin() {
    var cap = window.Capacitor;
    try {
      if (!cap || !cap.getPlatform || cap.getPlatform() !== 'android') return null;
      return (cap.Plugins && cap.Plugins.MuneaScreenGuard) || null;
    } catch (e) { return null; }
  }

  function isShown(el) {
    if (!el) return false;
    if (el.classList.contains('screen')) return el.classList.contains('active');
    return el.classList.contains('show');
  }

  function wantSecure() {
    var i;
    for (i = 0; i < SENSITIVE_SCREENS.length; i += 1) {
      if (isShown(document.getElementById(SENSITIVE_SCREENS[i]))) return true;
    }
    for (i = 0; i < SENSITIVE_OVERLAYS.length; i += 1) {
      if (isShown(document.getElementById(SENSITIVE_OVERLAYS[i]))) return true;
    }
    var marked = document.querySelectorAll('[data-screen-guard]');
    for (i = 0; i < marked.length; i += 1) {
      if (isShown(marked[i])) return true;
    }
    return false;
  }

  var applied = null;
  var queued = false;
  function apply() {
    queued = false;
    var p = plugin();
    if (!p || typeof p.set !== 'function') return;
    state.active = true;
    var secure = wantSecure();
    if (secure === applied) return;
    applied = secure;
    state.secure = secure;
    Promise.resolve(p.set({ secure: secure })).catch(function (e) {
      applied = null;   // 下次畫面變動再試
      state.lastError = String((e && e.message) || e || 'set failed');
    });
  }
  function schedule() {
    if (queued) return;
    queued = true;
    setTimeout(apply, 0);
  }

  function start() {
    if (!plugin()) return;
    try {
      new MutationObserver(schedule).observe(document.body, {
        subtree: true, attributes: true, attributeFilter: ['class', 'data-screen-guard'], childList: true
      });
    } catch (e) { state.lastError = 'observer: ' + e; }
    schedule();
  }

  state.wantSecure = wantSecure;   // 給測試與診斷用
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
