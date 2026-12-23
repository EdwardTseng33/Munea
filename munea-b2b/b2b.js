/* ============ 沐寧企業版網站：一扇窗，一位長輩 ============
 * 往下捲：傍晚 → 夜裡一盞一盞亮 → 其中一扇變成家屬看到的那張臉 → 疊成每月報告 → 先亮 10 扇試辦。
 * 寧寧站在一樓門口不動；動的是窗與天色。窗的位置都由視窗大小算出來，人不會壓到窗。
 * ================================================================ */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var M = window.MuneaFace, data = M.data;
  var still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var phone = matchMedia('(max-width: 860px)');
  var root = document.body.style;

  var S = [
    { sky: '#F8C593', arch: '#F8E9A8', fg: '#17171A' },
    { sky: '#17171A', arch: '#BBA7E6', fg: '#F7F7F3' },
    { sky: '#BADDD6', arch: '#F8E9A8', fg: '#17171A' },
    { sky: '#E7F0B9', arch: '#F7F7F3', fg: '#17171A' },
    { sky: '#BBA7E6', arch: '#F8E9A8', fg: '#17171A' },
  ];
  // 白天與黑夜之間經過薰衣草紫，不要混出灰褐色
  var LAST = S.length - 1, LIT = '#F6C945', DUSK = '#BBA7E6';
  // 桌機 32 扇：上面兩排各 8，寧寧兩側四排各 4。手機 26 扇：上面兩排各 8，兩側五排各 2。
  var WIDE = { side: 2, rows: 4, bars: [3, 4, 3, 5, 4, 5, 4, 4] }, SLIM = { side: 1, rows: 5, bars: [3, 3, 2, 4, 3, 4, 3, 4] };
  var GAP = .34, TALL = 1.24, COLS = 8;

  var rgb = function (h) { return [1, 3, 5].map(function (i) { return parseInt(h.substr(i, 2), 16); }); };
  var mix = function (a, b, f) { a = rgb(a); b = rgb(b); return '#' + a.map(function (v, i) { return ('0' + Math.round(v + (b[i] - v) * f).toString(16)).slice(-2); }).join(''); };
  var cl = function (v) { return Math.max(0, Math.min(1, v)); };
  var sm = function (x) { x = cl(x); return x * x * (3 - 2 * x); };
  var out = function (x) { return 1 - Math.pow(1 - cl(x), 3); };

  var words = [].slice.call(document.querySelectorAll('.w')), house = $('house');
  var cur = -1, pos = 0, born = performance.now(), aim = 0, lv = 0, W, H, wins = [], states = [], face;
  var SMILE = '<svg viewBox="0 0 24 24" aria-hidden="true"><g class="eyes"><path d="M6.4 10.4q1.7-2.6 3.4 0" fill="none" stroke="#17171A" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M14.2 10.4q1.7-2.6 3.4 0" fill="none" stroke="#17171A" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g><path class="mouth" d="M7 13.4h10a5 5 0 0 1-10 0z" fill="#17171A"/></svg>'; // App 首頁心情的第一張臉

  function size() {
    W = innerWidth;
    H = $('pin').clientHeight;
    var slim = phone.matches, K = slim ? SLIM : WIDE, rows = K.rows + 2;
    var wide = COLS + (COLS - 1) * GAP, step = TALL + GAP;
    // 手機：窗從文字底下開始；桌機：窗在右半邊
    var foot = slim ? 36 : 0; // 手機最下面留一條天色放那行小字，不切到人
    root.setProperty('--foot', foot + 'px');
    var head = slim ? Math.max.apply(null, words.map(function (w) { return w.offsetHeight; })) + words[0].parentNode.offsetTop + 14 : 104;
    var right = slim ? W - 20 : Math.min(W - 40, W / 2 + 600), left = slim ? 20 : Math.max(W * .49, right - 760);
    var u = Math.min((right - left) / wide, (H - foot - head) / (rows * step));
    var x0 = slim ? (W - wide * u) / 2 : right - wide * u, y0 = H - foot - rows * step * u + (slim ? GAP * u : 0);
    var aw = (COLS - 2 * K.side) * (1 + GAP) * u - GAP * u, tallest = (K.rows * step - .12) * u / 1.56;
    aw = Math.min(aw, tallest);
    root.setProperty('--aw', aw + 'px');
    root.setProperty('--hx', x0 + wide * u / 2 - aw / 2 + 'px');

    var home = [];
    for (var r = 0; r < rows; r++) for (var c = 0; c < COLS; c++) {
      if (r > 1 && c >= K.side && c < COLS - K.side) continue;
      home.push({ x: x0 + c * (1 + GAP) * u, y: y0 + r * step * u, w: u, h: TALL * u });
    }
    var N = home.length, floor = y0 + 2 * step * u - GAP * u;
    // 亮燈的先後打散，看起來像真的有人一間一間開燈
    var order = home.map(function (_, i) { return i * 11 % N; });
    // 第三幕：正中間 2×2 四扇合成一扇大窗，其他窗留在原地、暗下來
    var one = 11, four = [3, 4, 11, 12], big = { x: x0 + 3 * (1 + GAP) * u, y: y0, w: (2 + GAP) * u, h: (2 * TALL + GAP) * u }, bh = (2 * step - GAP) * u / 6;
    var bar = [];
    K.bars.forEach(function (n, c) { for (var k = 0; k < n; k++) bar.push({ c: c, k: k }); });

    states = home.map(function (p, i) {
      var o = order[i], arch = { x: p.x, y: p.y, w: p.w, h: p.h, t: u / 2, b: u * .14 };
      var a = function (c) { return { x: arch.x, y: arch.y, w: arch.w, h: arch.h, t: arch.t, b: arch.b, c: c, s: 0 }; };
      var b = bar[i];
      return [
        a(o < 4 ? '#FFF6D6' : '#EDAE73'),
        a(LIT),
        four.indexOf(i) >= 0 ? { x: big.x, y: big.y, w: big.w, h: big.h, t: big.w / 2, b: u * .3, c: LIT, s: i === one ? 1 : 0 } : a('#A5D1C8'),
        { x: x0 + b.c * (1 + GAP) * u, y: floor - (b.k + 1) * bh, w: u, h: bh * .8, t: u * .12, b: u * .12, c: b.c === COLS - 1 ? '#17171A' : '#B4C765', s: 0 },
        a(o < 10 ? LIT : '#A690D8'),
      ];
    });
    if (wins.length !== N) {
      house.innerHTML = '';
      wins = home.map(function () { return house.appendChild(document.createElement('i')); });
      face = wins[one];
      face.innerHTML = SMILE;
      face.style.zIndex = 1;
    }
    wins.forEach(function (_, i) { states[i].o = order[i] / N; });
  }

  function night(now) {
    var r = $('night').getBoundingClientRect();
    if (r.bottom < -50) return;
    var raw = cl(-r.top / (r.height - H)) * LAST, intro = still ? 1 : cl((now - born) / 1500);
    pos += (raw - pos) * (still ? 1 : .12);
    if (Math.abs(raw - pos) < .0005) pos = raw;
    lv += (aim - lv) * .3;

    var a = Math.min(LAST - 1, Math.floor(pos)), t = cl((pos - a - .28) / .44), f = sm((t - .15) / .7), A = S[a], Z = S[a + 1];
    root.setProperty('--sky', a < 2 ? (f < .5 ? mix(A.sky, DUSK, f * 2) : mix(DUSK, Z.sky, f * 2 - 1)) : mix(A.sky, Z.sky, f));
    root.setProperty('--arch', mix(A.arch, Z.arch, f));
    root.setProperty('--fg', f > (a === 0 ? .7 : a === 1 ? .3 : .5) ? Z.fg : A.fg);

    wins.forEach(function (el, i) {
      var st = states[i], P = st[a], Q = st[a + 1], late = st.o, q = sm(t * 1.7 - late * .7), s = el.style;
      var m = function (k) { return P[k] + (Q[k] - P[k]) * q; };
      var rise = (1 - out(intro * 1.8 - late * .8)) * 60, glow = 1 + lv * .05;
      s.width = m('w') + 'px';
      s.height = m('h') + 'px';
      s.borderRadius = m('t') + 'px ' + m('t') + 'px ' + m('b') + 'px ' + m('b') + 'px';
      s.opacity = 1 - rise / 60;
      // 天黑時先熄燈再亮：中間經過近黑
      s.background = a === 0 ? (t < .3 ? mix(P.c, '#3A3A40', sm(t / .3)) : mix('#3A3A40', Q.c, sm((t - .3 - late * .5) / .2))) : mix(P.c, Q.c, q);
      s.transform = 'translate(' + m('x') + 'px,' + (m('y') + rise) + 'px) scale(' + (P.s || Q.s ? glow : 1) + ')';
      if (el === face) {
        var g = el.firstChild.style, on = m('s');
        g.opacity = sm(on * 2 - 1);
        g.width = g.height = m('w') * .62 + 'px';
        g.transform = 'translate(' + m('w') * .19 + 'px,' + (m('h') - m('w') * .62) * .52 + 'px)';
      }
    });

    var k = Math.round(pos);
    if (k !== cur) {
      cur = k;
      words.forEach(function (v, i) { v.classList.toggle('on', i === k); v.classList.toggle('out', i < k); });
    }
    if (!still) {
      $('arch').style.transform = 'scaleY(' + out(intro * 1.5) + ')';
      $('her').style.clipPath = intro < 1 ? 'inset(' + (100 - 100 * out(intro * 1.5 - .3)) + '% 0 0 0)' : '';
    }
  }

  M.talker($('talk'), new M.Face($('her'), 'ningning'), data.voice, function (v) { aim = v; });

  size();
  addEventListener('resize', size);
  if (document.fonts) document.fonts.ready.then(size);
  var top = document.querySelector('.top');
  // 頁內連結要讓出頁首；選單點完自己收起來
  top.querySelectorAll('.links a[href^="#"]').forEach(function (a) { a.addEventListener('click', function () { top.setAttribute('data-menu', 'closed'); }); });
  (function loop(now) {
    now = now || performance.now();
    night(now);
    top.classList.toggle('solid', $('night').getBoundingClientRect().bottom < H - 1);
    requestAnimationFrame(loop);
  })();

  /* ── 預約：先直送信箱（/api/lead）；寄不出去就退回開啟訪客自己的信箱 ── */
  var T = data.form, f = $('bookForm'), err = $('bmErr'), mail = $('copyMail');
  f.addEventListener('input', function (e) { e.target.classList.remove('bad'); });
  f.addEventListener('submit', function (e) {
    e.preventDefault();
    var v = {};
    ['name', 'org', 'email', 'phone', 'role', 'msg'].forEach(function (k) { v[k] = f.elements[k].value.trim(); });
    var bad = ['name', 'org', 'email'].filter(function (k) { return !v[k] || (k === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v[k])); });
    ['name', 'org', 'email'].forEach(function (k) { f.elements[k].classList.toggle('bad', bad.indexOf(k) >= 0); });
    err.textContent = bad.length ? T.formErr : '';
    if (bad.length) return f.elements[bad[0]].focus();

    var openMail = function () {
      var body = ['姓名：' + v.name, '單位名稱：' + v.org, '身分：' + v.role, '電話：' + (v.phone || '未填'), 'Email：' + v.email, '留言：' + (v.msg || '無'), '',
        '由 Munea B2B 合作頁表單送出（訪客語系：' + data.lang + '）'].join('\n');
      location.href = 'mailto:' + mail.dataset.mail + '?subject=' + encodeURIComponent('【預約展示】' + v.org + '－Munea B2B 合作') + '&body=' + encodeURIComponent(body);
    };
    var b = f.querySelector('[type=submit]'), old = b.textContent;
    b.disabled = true;
    b.textContent = T.sending;
    v.plans = [];
    v.mode = 'demo';
    v.lang = data.lang;
    fetch('/api/lead', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) return openMail();
        f.style.display = 'none';
        $('bookOk').hidden = false;
        $('bookOk').focus();
      })
      .catch(openMail)
      .then(function () { b.disabled = false; b.textContent = old; });
  });
  mail.addEventListener('click', function () {
    var old = mail.textContent;
    if (!navigator.clipboard) { location.href = 'mailto:' + mail.dataset.mail; return; }
    navigator.clipboard.writeText(mail.dataset.mail).then(function () {
      mail.textContent = T.copied.replace('{mail}', mail.dataset.mail);
      setTimeout(function () { mail.textContent = old; }, 1800);
    }, function () { location.href = 'mailto:' + mail.dataset.mail; });
  });
})();
