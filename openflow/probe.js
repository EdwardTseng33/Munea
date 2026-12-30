// 只給開 App 流程錄影用，不進正式 App：記下每一次載入時畫面換了什麼，看到同意畫面 1.5 秒後按「同意」。
(function () {
  var t0 = Date.now(), log = [], last = '', clicks = 0;
  try { // 第一次開：放一份舊版（1.0.73）留在網頁儲存區的明碼資料，讓它走真的搬家流程
    var boot = window.__muneaVaultBoot;
    if (boot && boot.items && !Object.keys(boot.items).length) {
      localStorage.setItem('munea.onboardingIntroSeen.v1', 'true');
      localStorage.setItem('munea.onboardingCompleted.v1', 'true');
    }
  } catch (e) {}
  function save() {
    var id = String(t0), text = 'PROBE<' + JSON.stringify(log) + '>END';
    var q = indexedDB.open('openflow', 1);
    q.onupgradeneeded = function () { q.result.createObjectStore('log'); };
    q.onsuccess = function () { var t = q.result.transaction('log', 'readwrite'); t.objectStore('log').put(text, id); t.oncomplete = function () { q.result.close(); }; };
  }
  function say(x) { log.push((Date.now() / 1000).toFixed(3) + ' +' + (Date.now() - t0) + ' ' + x); try { save(); } catch (e) {} }
  say('__V__ load consentInBoot=' + (function () { try { return !!(window.__muneaVaultBoot.items['munea.consent.data.v1']); } catch (e) { return '?'; } })());
  document.addEventListener('DOMContentLoaded', function () { say('dcl'); });
  window.addEventListener('pagehide', function () { say('pagehide'); });
  function tick() {
    var s = document.getElementById('bootSplash'), c = document.getElementById('dataConsentSheet'), o = document.getElementById('onboarding');
    var now = 'splash=' + (s ? (s.hidden ? 0 : (s.classList.contains('is-leaving') ? 'leaving' : 1)) : '-') + ' sheet=' + (c && c.classList.contains('show') ? 1 : 0) + ' onb=' + (o && !o.hidden ? 1 : 0);
    if (now !== last) {
      if (/sheet=1/.test(now) && !/sheet=1/.test(last)) setTimeout(function () { clicks++; say('CLICK agree'); document.getElementById('dataConsentAgree').click(); }, __DELAY__);
      last = now; say(now);
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
