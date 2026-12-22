// 只給 scripts/netcap/ios-packet-capture.sh 用：錄封包時在「測試用的那份 App」裡自動點畫面。
// 不在 web/ 裡、不會打包進正式 App。每一步的開始時間是固定的（從網頁載入起算），外面的錄製腳本照同一張表記時間。
// 畫面最上面會顯示現在第幾步、幾點幾分，截圖就看得出有沒有真的走到。
(function () {
  const plan = JSON.parse(document.currentScript.dataset.plan);
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#111;color:#fff;font:14px/1.5 sans-serif;padding:4px 10px 24px;pointer-events:none';
  const done = [];
  const paint = () => { bar.textContent = new Date().toLocaleTimeString('zh-TW') + '｜' + done.slice(-2).join('　'); };
  const shown = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  // 十秒內等它出現再點；等不到就把「找不到」寫在畫面上，不假裝點過
  const tap = async (name, selector) => {
    for (let i = 0; i < 50; i++) {
      const e = [...document.querySelectorAll(selector)].find(shown);
      if (e) { e.click(); done.push('✓' + name); return; }
      await new Promise((r) => setTimeout(r, 200));
    }
    done.push('✗找不到' + name);
  };
  const step = {
    async intro() { for (let i = 0; i < 40 && !shown(document.querySelector('#onboarding')); i++) await new Promise((r) => setTimeout(r, 200)); for (let i = 0; i < 6 && shown(document.querySelector('#onboarding')); i++) { await tap('介紹卡', '#onbStart:not([hidden]), #onbNext:not([hidden])'); await new Promise((r) => setTimeout(r, 700)); } },
    async waiting() { done.push(shown(document.querySelector('#dataConsentSheet.show')) ? '✓同意畫面在，什麼都不按' : '✗同意畫面不在'); },
    async decline() { await tap('不同意', '#dataConsentDecline'); },
    async agree() { await tap('回上一步', '#dataConsentBack'); await tap('同意', '#dataConsentAgree'); },
    async call() { await tap('聊聊分頁', '.tab-btn[data-view="chat"]'); await tap('通話', '#callToggle'); await tap('我知道了，開始聊', '#consentAgree'); },
    async tabs() {
      document.querySelectorAll('.modal-mask.show').forEach((m) => m.classList.remove('show'));
      for (const v of [...document.querySelectorAll('.tab-btn[data-view]')].map((e) => e.dataset.view)) {
        await tap('分頁 ' + v, '.tab-btn[data-view="' + v + '"]'); await new Promise((r) => setTimeout(r, 2500));
      }
    },
    async idle_end() { done.push('✓停手'); },
  };
  document.addEventListener('DOMContentLoaded', () => {
    document.body.appendChild(bar);
    setInterval(paint, 500);
    // App 自己會重新載入一次（已登入的人按了同意之後）：從第一次開 App 起算，做過的步驟不重來，跟外面記的時間才對得上
    const began = Number(sessionStorage.getItem('__walkBegan')) || Date.now();
    sessionStorage.setItem('__walkBegan', String(began));
    const past = (Date.now() - began) / 1000;
    if (past > 1) done.push('App 重新載入了一次');
    plan.filter(([code, at]) => step[code] && at > past).forEach(([code, at]) => {
      setTimeout(() => step[code]().catch((e) => done.push('✗' + code + ' ' + e.message)), (at - past) * 1000);
    });
  });
})();
