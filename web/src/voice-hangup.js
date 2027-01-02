// 寧寧說要掛電話，就真的掛（2027-01-02 Edward 真機：「他說他會掛掉電話結果也沒掛」）。
// 主機先問會不會掛（probe）；她道別完、他的話也判完沒有危機，才送 said。這裡等喇叭放完、安靜一下，
// 再按通話鍵——跟他自己按「結束」走同一條路，結束卡、分鐘、通話紀錄都一樣。
// 等的這段時間主機也盯著：他講了別的、亮了危機燈，會送 cancel 收回來（他講得很小聲、手機聽不到，也收得回來）。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MuneaVoiceHangup = api;
})(typeof window !== 'undefined' ? window : null, function () {
  const TICK_MS = 200;
  const QUIET_MS = 1200;      // 她講完後安靜這麼久才掛，不切到尾音，也留一口氣讓他回話
  const AFTER_HIM_MS = 4000;  // 他出過聲（回一句、咳一聲）：等久一點，她要是接話了就不掛
  const LIMIT_MS = 20000;     // 一直靜不下來：算了，讓他自己按
  const VOICE = 0.12;         // 安靜房間的底噪約 0.05–0.1（FaceWave.QUIET_FLOOR 同一條線），壓在底噪上會永遠掛不了

  // deps：inCall() 還是同一通嗎、speaking() 她在出聲嗎、mic() 他的音量、hangUp() 掛掉、
  //       now() 毫秒、every(fn, ms) 回停止函式
  function create(deps) {
    let stop = null;
    function cancel() { if (stop) { stop(); stop = null; } }
    function request(args) {
      if (args && args.cancel) { cancel(); return { ok: true }; }
      if (!deps.inCall()) return { ok: false, error: 'not_in_call' };
      if ((args && args.probe) || stop) return { ok: true };
      const began = deps.now();
      let quietSince = null, finished = false, heard = false, loud = 0;
      stop = deps.every(() => {
        const now = deps.now();
        if (!deps.inCall() || now - began > LIMIT_MS) { cancel(); return; }
        if (deps.speaking()) {
          if (finished) cancel();          // 道別完又開口＝她在接他的話、或主機有要緊的事要她講：不掛
          quietSince = null; loud = 0; return;
        }
        loud = deps.mic() > VOICE ? loud + 1 : 0;
        if (loud) { quietSince = null; if (loud >= 2) heard = true; return; }
        if (quietSince === null) quietSince = now;
        const quiet = now - quietSince;
        if (quiet >= 2 * TICK_MS || heard) finished = true;
        if (quiet >= (heard ? AFTER_HIM_MS : QUIET_MS)) { cancel(); deps.hangUp(); }
      }, TICK_MS);
      return { ok: true };
    }
    return { request, cancel, pending: () => !!stop };
  }
  return { create, QUIET_MS, AFTER_HIM_MS, LIMIT_MS };
});
