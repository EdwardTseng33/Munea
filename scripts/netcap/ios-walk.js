// 只給 scripts/netcap/ios-packet-capture.sh 用：錄封包時在「測試用的那份 App」裡自動點畫面。
// 不在 web/ 裡、不會打包進正式 App。每一步照表定的秒數開始（從網頁載入起算），實際按下去的時間寫進文字紀錄，外面以那個為準。
// 畫面最上面會顯示現在第幾步、幾點幾分，截圖就看得出有沒有真的走到。
(function () {
  const plan = JSON.parse(document.currentScript.dataset.plan);
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#111;color:#fff;font:14px/1.5 sans-serif;padding:4px 10px 24px;pointer-events:none';
  // 文字紀錄放 IndexedDB：App 完全不用它，寫這裡不會動到 App 的儲存；錄完由外面的腳本讀出來。只寫 ASCII 才好讀。
  const reloaded = !!sessionStorage.getItem('__walkBegan');
  const began = Number(sessionStorage.getItem('__walkBegan')) || Date.now();
  const done = JSON.parse(sessionStorage.getItem('__walkDone') || '[]');
  let ended = false;
  const save = (text) => {
    const q = indexedDB.open('netcap-walk', 1);
    q.onupgradeneeded = () => q.result.createObjectStore('log');
    q.onsuccess = () => { const t = q.result.transaction('log', 'readwrite'); t.objectStore('log').put(text, 'steps'); t.oncomplete = () => q.result.close(); };
  };
  const say = (text, at) => {
    done.push(((at || Date.now()) / 1000).toFixed(3) + ' ' + text);
    const all = JSON.stringify(done);
    sessionStorage.setItem('__walkDone', all);
    try { save('WALKLOG<' + all.replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '>WALKEND'); } catch (e) { /* 截圖上還看得到 */ }
  };
  // 收尾那張把全部步驟都寫出來
  const paint = () => { bar.textContent = new Date().toLocaleTimeString('zh-TW') + '｜' + (ended ? done : done.slice(-2)).map((x) => x.replace(/^\S+ /, '')).join('　'); };
  const shown = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  // 十秒內等它出現再點；等不到就把「找不到」寫在畫面上，不假裝點過
  const tap = async (name, selector) => {
    for (let i = 0; i < 50; i++) {
      const e = [...document.querySelectorAll(selector)].find(shown);
      if (e) { const at = Date.now(); e.click(); say('✓' + name, at); return; }   // 記的是按下去之前那一刻
      await new Promise((r) => setTimeout(r, 200));
    }
    say('✗找不到' + name);
  };
  const step = {
    async intro() { for (let i = 0; i < 40 && !shown(document.querySelector('#onboarding')); i++) await new Promise((r) => setTimeout(r, 200)); for (let i = 0; i < 6 && shown(document.querySelector('#onboarding')); i++) { await tap('介紹卡', '#onbStart:not([hidden]), #onbNext:not([hidden])'); await new Promise((r) => setTimeout(r, 700)); } },
    async waiting() { say(shown(document.querySelector('#dataConsentSheet.show')) ? '✓同意畫面在，什麼都不按' : '✗同意畫面不在'); },
    async decline() { await tap('不同意', '#dataConsentDecline'); },
    async agree() { await tap('回上一步', '#dataConsentBack'); await tap('同意', '#dataConsentAgree'); },
    async call() { await tap('聊聊分頁', '.tab-btn[data-view="chat"]'); await tap('通話', '#callToggle');
      // 沒登入的人按通話會先看到登入畫面，到這裡為止；登入過的人看到說明卡，按了才撥
      for (let i = 0; i < 25 && !shown(document.querySelector('#consentAgree')); i++) {
        if (shown(document.querySelector('#authSheet.show'))) { say('✓出現登入畫面，沒有再往下按'); return; }
        await new Promise((r) => setTimeout(r, 200));
      }
      await tap('我知道了，開始聊', '#consentAgree');
    },
    async tabs() {
      document.querySelectorAll('.modal-mask.show').forEach((m) => m.classList.remove('show'));
      // 聊聊畫面會蓋住分頁列：提示卡按掉、還在通話就掛斷、再按左上返回，跟人的走法一樣
      const home = () => shown(document.querySelector('.tab-btn[data-view="home"]'));
      for (let i = 0; i < 20 && !home(); i++) {
        const e = ['#busyCardBtn', '#callEndOk', '#chatExit', '#callToggle'].map((q) => document.querySelector(q)).find(shown);
        if (e) e.click();
        await new Promise((r) => setTimeout(r, 400));
      }
      say(home() ? '✓離開聊聊' : '✗離不開聊聊');
      for (const v of [...document.querySelectorAll('.tab-btn[data-view]')].map((e) => e.dataset.view).filter((v) => v !== 'chat')) {
        await tap('分頁 ' + v, '.tab-btn[data-view="' + v + '"]'); await new Promise((r) => setTimeout(r, 2500));
        if (!shown(document.querySelector('.tab-btn.active[data-view="' + v + '"]'))) say('✗沒有停在 ' + v);
      }
    },
    async idle_end() { say('✓停手'); ended = true; },
  };
  document.addEventListener('DOMContentLoaded', () => {
    document.body.appendChild(bar);
    setInterval(paint, 500);
    // App 自己會重新載入一次（已登入的人按了同意之後）：從第一次開 App 起算，做過的步驟不重來，跟外面記的時間才對得上
    sessionStorage.setItem('__walkBegan', String(began));
    const past = (Date.now() - began) / 1000;
    if (reloaded) say('App 重新載入了一次');
    plan.filter(([code, at]) => step[code] && at > past).forEach(([code, at]) => {
      setTimeout(() => step[code]().catch((e) => say('✗' + code + ' ' + e.message)), (at - past) * 1000);
    });
  });
})();
