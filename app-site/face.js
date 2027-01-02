/* ============ 沐寧官網 · 角色的臉與「聽她說話」============
 * 跟 App 聊聊頁同一套臉（web/src/companion-face.js）：人站在原地，只有眨眼與嘴型會動，不放大縮小、不上下移。
 * 一個頁面可以有兩個角色，同一時間只有一個在講話。
 * ======================================================== */
(function () {
  var STEP = 0.09; // 音量每 0.09 秒一格（site_voice.py）
  var talking = null;

  function Face(host, who) {
    var dir = '/assets/face/' + who + '/';
    // 首頁的人物已經寫在網頁裡，第一個畫面就看得到：直接接手，不重畫一次
    var stage = host.querySelector('.face') || document.createElement('div');
    stage.className = 'face';
    stage.setAttribute('aria-hidden', 'true');
    stage.style.webkitMaskImage = stage.style.maskImage = 'url(' + dir + 'mask.png)';
    var img = {};
    // 閉眼放最後：覆蓋貼圖一律畫在最上面
    ['body', 'mouth-half', 'mouth-open', 'eyes-closed'].forEach(function (k) {
      var im = k === 'body' && stage.querySelector('img');
      if (im) { img[k] = im; return; }
      im = new Image();
      im.alt = '';
      im.decoding = 'async';
      im.src = dir + k + '.webp';
      if (k !== 'body') im.style.visibility = 'hidden';
      stage.appendChild(im);
      img[k] = im;
    });
    host.appendChild(stage);

    var self = this, open = 0, mouth = '', since = 0, gain = 0.06, syl = 0, sylEnd = 0, last = 0, next = 0, blinkEnd = 0, again = 0, shown = true;
    this.level = -1; // 現在講話的音量；-1＝沒在講
    if ('IntersectionObserver' in window) new IntersectionObserver(function (e) { shown = e[e.length - 1].isIntersecting; }).observe(host);

    (function tick(now) {
      requestAnimationFrame(tick);
      if (!now || (!shown && self.level < 0)) return;
      var want = 0;
      if (self.level >= 0) {
        // 音量決定張多大，再乘上音節節奏讓嘴一開一合
        if (now >= sylEnd) { syl = Math.random() < 0.2 ? 0.1 : 0.25 + Math.random() * 0.75; sylEnd = now + 120 + Math.random() * 100; }
        gain = Math.max(gain * 0.997, self.level, 0.03);
        want = Math.min(1, Math.max(0, (self.level - 0.004) / (gain * 0.85))) * syl;
      }
      var dt = Math.min(100, now - (last || now));
      last = now;
      open += (want - open) * (1 - Math.exp(-dt / (want > open ? 21 : 51)));
      var m = open < 0.16 ? '' : open < 0.55 ? 'mouth-half' : 'mouth-open';
      if (m !== mouth && now - since >= 60) {
        if (mouth) img[mouth].style.visibility = 'hidden';
        if (m) img[m].style.visibility = 'visible';
        mouth = m;
        since = now;
      }
      if (!next) next = now + 1200;
      if (now >= next && now > blinkEnd) { blinkEnd = now + 170; again = Math.random() < 0.12 ? now + 330 : 0; next = now + 2400 + Math.random() * 3400; }
      if (again && now >= again) { blinkEnd = now + 150; again = 0; }
      img['eyes-closed'].style.visibility = now < blinkEnd ? 'visible' : 'hidden';
    })(0);
  }

  var PLAY = 'M8 5.2v13.6a1 1 0 001.5.9l11-6.8a1 1 0 000-1.7l-11-6.9A1 1 0 008 5.2z';
  var STOP = 'M9 6h6a3 3 0 013 3v6a3 3 0 01-3 3H9a3 3 0 01-3-3V9a3 3 0 013-3z';

  /* 按鈕接上聲音：按一下開口、字幕跟著換；再按一下停。onLevel 每一格回報音量（0～1） */
  function talker(button, face, voice, onLevel) {
    var cap = button.querySelector('.cap'), icon = button.querySelector('.ico path'), rest = cap.textContent;
    var au = new Audio();
    au.preload = 'none';
    au.src = voice.src;
    function stop() {
      au.pause();
      au.currentTime = 0;
      if (talking === stop) talking = null;
      face.level = -1;
      cap.textContent = rest;
      icon.setAttribute('d', PLAY);
      button.setAttribute('aria-pressed', 'false');
      if (onLevel) onLevel(0);
    }
    function follow() {
      if (talking !== stop) return;
      var t = au.currentTime, line = rest;
      face.level = au.paused ? 0 : voice.level[Math.floor(t / STEP)] || 0;
      if (t > 0) voice.cues.forEach(function (c) { if (t >= c[0] - 0.05) line = c[1]; });
      if (cap.textContent !== line) cap.textContent = line;
      if (onLevel) onLevel(Math.min(1, face.level / 0.16));
      requestAnimationFrame(follow);
    }
    au.addEventListener('ended', stop);
    button.addEventListener('click', function () {
      if (talking === stop) return stop();
      if (talking) talking();
      talking = stop;
      icon.setAttribute('d', STOP);
      button.setAttribute('aria-pressed', 'true');
      // 手機瀏覽器只准在「按下去的當下」放聲音，這裡不能先等別的東西載完
      var p = au.play();
      if (p) p.catch(function () { if (talking === stop) stop(); });
      follow();
    });
  }

  window.MuneaFace = { Face: Face, talker: talker, data: JSON.parse(document.getElementById('site-data').textContent) };
})();
