// 只給錄影用，不進正式 App：自己走「開 App → 首頁 → 點聊聊 → 回首頁 → 再點聊聊 → 通話狀態」，並逐格記下她背後那張舊圖看不看得見。
(function () {
  var t0 = Date.now(), log = [], mark = 'boot', cnt = {}, box, started = false;
  function save() { try { var q = indexedDB.open('openflow', 1); q.onupgradeneeded = function () { q.result.createObjectStore('log'); };
    q.onsuccess = function () { var t = q.result.transaction('log', 'readwrite'); t.objectStore('log').put('PROBE<' + JSON.stringify(log) + '>END', String(t0)); t.oncomplete = function () { q.result.close(); }; }; } catch (e) {} }
  function say(x) { log.push((Date.now() / 1000).toFixed(3) + ' +' + (Date.now() - t0) + ' __V__ ' + x); save(); }
  function vis(e) { if (!e || !e.getClientRects().length || getComputedStyle(e).visibility === 'hidden') return 0; var o = 1; for (var n = e; n && n.nodeType === 1; n = n.parentElement) o *= +getComputedStyle(n).opacity; return o; }
  function flag(on) { if (!box) { box = document.createElement('div'); box.style.cssText = 'position:fixed;left:0;bottom:0;width:26px;height:26px;z-index:2147483647;pointer-events:none;background:#ff00ff;display:none'; document.body.appendChild(box); } box.style.display = on ? 'block' : 'none'; }
  function $(s) { return document.querySelector(s); }
  function step(name, fn, ms, next) { say(mark + ' ' + JSON.stringify(cnt)); mark = name; cnt = {}; flag(true); fn(); setTimeout(function () { flag(false); }, 1000); setTimeout(next, ms); }
  function run() {
    step('chat1', function () { $('.tab-btn[data-view=chat]').click(); }, 3000, function () {
      step('home', function () { $('#chatExit').click(); }, 2200, function () {
        step('chat2', function () { $('.tab-btn[data-view=chat]').click(); }, 2500, function () {
          step('dialing', function () { $('#chat').dataset.phase = 'dialing'; }, 1600, function () {
            step('call', function () { $('#chat').dataset.phase = 'call'; $('#chat .face-bg').classList.add('livevid'); }, 1800, function () {
              step('ended', function () { $('#chat .face-bg').classList.remove('livevid'); $('#chat').dataset.phase = 'idle'; }, 1500, function () { say(mark + ' ' + JSON.stringify(cnt)); say('DONE'); }); }); }); }); }); });
  }
  var ready = 0;
  function tick() {
    var i = document.getElementById('faceImg'), s = $('.ff-stage'), chat = $('#chat.active');
    if (chat) { cnt.frames = (cnt.frames || 0) + 1; var g = vis(i); if (g > 0.004) { cnt.ghost = (cnt.ghost || 0) + 1; cnt.max = Math.max(cnt.max || 0, +g.toFixed(2)); } if (vis(s) === 0) cnt.empty = (cnt.empty || 0) + 1; }
    var sp = document.getElementById('bootSplash'), c = document.getElementById('dataConsentSheet'), o = document.getElementById('onboarding');
    if (sp && sp.hidden && c && o) {
      if (!o.hidden) { if (!o.__s) { o.__s = 1; say('onboarding shown'); setTimeout(function () { $('#onbNext').click(); setTimeout(function () { $('#onbNext').click(); setTimeout(function () { $('#onbStart').click(); }, 1200); }, 1200); }, 2500); } }
      else if (c.classList.contains('show')) { if (!c.__s) { c.__s = 1; say('sheet shown'); setTimeout(function () { say('agree'); $('#dataConsentAgree').click(); }, 1500); } ready = 0; }
      else if (!started) { if (!ready) ready = Date.now(); if (Date.now() - ready > 2500) { started = true; run(); } }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
