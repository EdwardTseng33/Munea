/* ============ 沐寧官網 · 首頁：同一顆圓，陪媽媽過一天 ============
 * 往下捲，圓從太陽 → 藥丸 → 步數圈 → 媽媽的心情 → 月亮，天色跟著從早到晚。
 * 寧寧站在原地不動（Edward 12/19：人物保持在同一個位置），動的是圓與顏色。
 * 每個變形分兩拍：舊的特徵先收掉，新的再長出來，中間永遠是一顆乾淨的圓。
 * ================================================================== */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var M = window.MuneaFace, data = M.data;
  var still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var phone = matchMedia('(max-width: 860px)');
  var root = document.body.style;

  /* x,y＝位置（畫面的幾分之幾；m 開頭是手機）　w,h＝形狀　r＝轉角　half＝白色半邊　hole＝中間挖空　cut＝月亮缺角 */
  var S = [
    { sky: '#BADDD6', arch: '#F8E9A8', fg: '#17171A', c: '#F6C945', x: .685, y: .36, w: 1, h: 1, r: 0, half: 0, hole: 0, cut: 0, mx: .80, my: .515 },
    { sky: '#F8E9A8', arch: '#F7F7F3', fg: '#17171A', c: '#F3A398', x: .81, y: .46, w: 1.12, h: .5, r: -28, half: 1, hole: 0, cut: 0, mx: .76, my: .40 },
    { sky: '#E7F0B9', arch: '#F7F7F3', fg: '#17171A', c: '#C3D377', x: .81, y: .46, w: 1, h: 1, r: 0, half: 0, hole: .80, cut: 0, mx: .76, my: .405 },
    { sky: '#F8C593', arch: '#F8E9A8', fg: '#17171A', c: '#A6DDB3', x: .81, y: .46, w: .92, h: .92, r: 0, half: 0, hole: 0, cut: 0, mx: .76, my: .405 },
    { sky: '#17171A', arch: '#BBA7E6', fg: '#F7F7F3', c: '#F8E9A8', x: .79, y: .38, w: .80, h: .80, r: 0, half: 0, hole: 0, cut: 1, mx: .78, my: .405 },
  ];
  var DUSK = '#BBA7E6', VIA = '#F6D95C', LAST = S.length - 1, STEPS = 3260;

  var rgb = function (h) { return [1, 3, 5].map(function (i) { return parseInt(h.substr(i, 2), 16); }); };
  var mix = function (a, b, f) { a = rgb(a); b = rgb(b); return 'rgb(' + a.map(function (v, i) { return Math.round(v + (b[i] - v) * f); }) + ')'; };
  var cl = function (v) { return Math.max(0, Math.min(1, v)); };
  var sm = function (x) { x = cl(x); return x * x * (3 - 2 * x); };
  var out = function (x) { return 1 - Math.pow(1 - cl(x), 3); };
  var back = function (x) { x = cl(x) - 1; return 1 + 2.2 * x * x * x + 1.2 * x * x; };

  var words = [].slice.call(document.querySelectorAll('.w'));
  var cur = -1, pos = 0, born = performance.now(), aim = 0, lv = 0, W, H, small, U;
  function size() {
    W = innerWidth;
    H = $('pin').clientHeight;
    small = phone.matches;
    U = small ? Math.min(W * .31, H * .16) : Math.min(W * .235, H * .40);
    $('orb').style.setProperty('--u', U + 'px');
    // 手機：圓一定待在那一幕的文字下面，矮螢幕也不壓到字
    var head = words[0].parentNode.offsetTop;
    S.forEach(function (s, i) {
      var tall = (s.r ? .82 : s.h) * U;
      s.py = small ? Math.max(s.my * H, head + words[i].offsetHeight + tall / 2 + 8) : s.y * H;
    });
  }

  function day(now) {
    var r = $('day').getBoundingClientRect();
    if (r.bottom < -50) return;
    var raw = cl(-r.top / (r.height - H)) * LAST, intro = still ? 1 : cl((now - born) / 1500);
    pos += (raw - pos) * (still ? 1 : .12);
    if (Math.abs(raw - pos) < .0005) pos = raw;
    lv += (aim - lv) * .3;

    var a = Math.min(LAST - 1, Math.floor(pos)), f = sm((pos - a - .3) / .4), A = S[a], Z = S[a + 1], night = a === LAST - 1;
    var m = function (k) { return A[k] + (Z[k] - A[k]) * f; };
    var two = function (k) { return A[k] > Z[k] ? A[k] * (1 - sm(f * 2)) : Z[k] * sm(f * 2 - 1); };
    root.setProperty('--sky', night ? (f < .5 ? mix(A.sky, DUSK, f * 2) : mix(DUSK, Z.sky, f * 2 - 1)) : mix(A.sky, Z.sky, f));
    root.setProperty('--arch', mix(A.arch, Z.arch, f));
    root.setProperty('--fg', f > (night ? .62 : .5) ? Z.fg : A.fg);

    var x = m(small ? 'mx' : 'x') * W, w = m('w') * U, h = m('h') * U, p = 1 + lv * .07;
    var y = m('py') - Math.sin(f * Math.PI) * H * (small ? .012 : .05) + (1 - back(intro)) * H * .45;
    $('orb').style.transform = 'translate(' + x + 'px,' + y + 'px)';
    var o = $('o').style;
    o.width = w + 'px';
    o.height = h + 'px';
    o.background = a === 1 ? (f < .5 ? mix(A.c, VIA, f * 2) : mix(VIA, Z.c, f * 2 - 1)) : mix(A.c, Z.c, f);
    o.transform = 'translate(-50%,-50%) rotate(' + m('r') + 'deg) scale(' + p + ')';
    $('half').style.transform = 'scaleX(' + two('half') + ')';
    // 挖空與缺角都用遮罩：直接透出後面的天色，邊緣不會留一圈細線
    var cut = two('cut'), cx = w / 2, cy = h / 2, hole = two('hole') * w / 2;
    if (cut > 0) { cx = w * (.84 + .9 * (1 - cut)); cy = h * (.35 - .5 * (1 - cut)); hole = w / 2; }
    o.webkitMaskImage = o.maskImage = hole > 0 ? 'radial-gradient(circle at ' + cx + 'px ' + cy + 'px,transparent ' + (hole - .5) + 'px,#000 ' + (hole + .5) + 'px)' : 'none';

    $('num').style.opacity = sm(cl(1 - Math.abs(pos - 2) / .36) * 2);
    $('steps').textContent = Math.round(STEPS * (pos > 2 ? 1 : out((pos - 1.64) / .34))).toLocaleString('en-US');
    var q = sm(cl(1 - Math.abs(pos - 3) / .36) * 1.8), e = $('smile').style;
    e.opacity = q;
    e.width = e.height = U * .59 + 'px';
    e.transform = 'translate(-50%,-50%) scale(' + (.6 + .4 * q) * p + ') rotate(' + (1 - q) * (pos < 3 ? -40 : 40) + 'deg)';

    var k = Math.round(pos);
    if (k !== cur) {
      cur = k;
      words.forEach(function (v, i) { v.classList.toggle('on', i === k); v.classList.toggle('out', i < k); });
    }
  }

  // 網頁裡先放好的靜態人物頂住第一個畫面；會動的臉疊在上面、圖解碼好了才把靜態的拿掉，中間不閃
  var first = $('her').querySelector('.face'), face = new M.Face($('her'), 'ningning');
  if (first) $('her').lastElementChild.querySelector('img').decode().then(function () { setTimeout(function () { first.remove(); }, 300); }, function () {});
  M.talker($('talk'), face, data.voice.ningning, function (v) { aim = v; });

  /* ── 今天心情如何：六張臉、顏色、回話都是 App 首頁現有的 ── */
  var FACES = [
    '<svg viewBox="0 0 24 24" aria-hidden="true"><g class="eyes"><path d="M6.4 10.4q1.7-2.6 3.4 0" fill="none" stroke="#17171A" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M14.2 10.4q1.7-2.6 3.4 0" fill="none" stroke="#17171A" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g><path class="mouth" d="M7 13.4h10a5 5 0 0 1-10 0z" fill="#17171A"/></svg>',
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.4" cy="13.6" r="1.7" fill="#F08C7E" opacity=".55"/><circle cx="18.6" cy="13.6" r="1.7" fill="#F08C7E" opacity=".55"/><circle class="eye" cx="8.4" cy="10.2" r="1.4" fill="#17171A"/><circle class="eye" cx="15.6" cy="10.2" r="1.4" fill="#17171A"/><g class="mouth"><path d="M8 14.2q4 3.8 8 0" fill="none" stroke="#17171A" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></g></svg>',
    '<svg viewBox="0 0 24 24" aria-hidden="true"><g class="eyes"><path d="M6.6 10.2q1.7 1.7 3.4 0" fill="none" stroke="#17171A" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 10.2q1.7 1.7 3.4 0" fill="none" stroke="#17171A" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g><g class="mouth"><path d="M9.4 14.8q2.6 1.6 5.2 0" fill="none" stroke="#17171A" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g></svg>',
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.4 8.8l3.2-1.2" fill="none" stroke="#17171A" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M17.6 8.8l-3.2-1.2" fill="none" stroke="#17171A" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><circle class="eye" cx="8.6" cy="11.2" r="1.3" fill="#17171A"/><circle class="eye" cx="15.4" cy="11.2" r="1.3" fill="#17171A"/><g class="mouth"><path d="M8.6 16.8q3.4-3 6.8 0" fill="none" stroke="#17171A" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></g></svg>',
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.2 7q2-1.3 3.9-.2" fill="none" stroke="#17171A" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M17.8 7q-2-1.3-3.9-.2" fill="none" stroke="#17171A" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="8.4" cy="10.8" r="2.4" fill="#FFFFFF"/><circle cx="15.6" cy="10.8" r="2.4" fill="#FFFFFF"/><g class="pupils"><circle cx="8.4" cy="10.8" r="1.05" fill="#17171A"/><circle cx="15.6" cy="10.8" r="1.05" fill="#17171A"/></g><g class="mouth"><path d="M7.6 16q1.1-1.5 2.2 0t2.2 0 2.2 0 2.2 0" fill="none" stroke="#17171A" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></g></svg>',
    '<svg viewBox="0 0 24 24" aria-hidden="true"><g class="brows"><path d="M6 7.6l4.2 2" fill="none" stroke="#17171A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M18 7.6l-4.2 2" fill="none" stroke="#17171A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></g><circle class="eye" cx="8.6" cy="11.8" r="1.3" fill="#17171A"/><circle class="eye" cx="15.4" cy="11.8" r="1.3" fill="#17171A"/><g class="mouth"><path d="M8.8 16.8q3.2-2.4 6.4 0" fill="none" stroke="#17171A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></g></svg>',
  ];
  var COLOR = ['#F6D95C', '#A6DDB3', '#A6C9F5', '#A9B7C9', '#F8C593', '#F3A398'];
  var SOFT = ['#F8E9A8', '#CFEBD4', '#D0E1F8', '#D5DCE5', '#FADDBF', '#F7CBC4'];
  var box = $('faces'), wash = $('wash'), say = $('say'), picked = false;
  $('smile').innerHTML = FACES[1];
  data.moods.forEach(function (d, i) {
    var b = document.createElement('button');
    b.className = 'f';
    b.type = 'button';
    b.style.setProperty('--c', COLOR[i]);
    b.setAttribute('aria-pressed', 'false');
    b.innerHTML = '<span>' + FACES[i] + '</span><b></b>';
    b.lastChild.textContent = d.name;
    b.addEventListener('click', function () { pick(i); });
    box.appendChild(b);
  });
  var fs = [].slice.call(box.children);
  var go = function (el, keys, ms, wait) { if (!still && el.animate) el.animate(keys, { duration: ms, delay: wait || 0, easing: 'cubic-bezier(.4,0,.4,1)' }); };
  function hop(f) {
    var u = f.offsetWidth * .22;
    go(f.firstChild, [{ transform: 'none' }, { transform: 'translateY(' + -u + 'px) scale(.94,1.07)', offset: .38 }, { transform: 'scale(1.1,.9)', offset: .72 }, { transform: 'none' }], 620);
  }
  function look(f, side) {
    var u = side * f.offsetWidth * .07, face = 'translateX(' + u + 'px)', turn = 'rotate(' + side * 9 + 'deg)';
    go(f.querySelector('svg'), [{ transform: 'none' }, { transform: face, offset: .2 }, { transform: face, offset: .75 }, { transform: 'none' }], 1100);
    go(f.firstChild, [{ transform: 'none' }, { transform: turn, offset: .2 }, { transform: turn, offset: .75 }, { transform: 'none' }], 1100);
  }
  function pick(i) {
    picked = true;
    var r = fs[i].firstChild.getBoundingClientRect(), o = $('mood').getBoundingClientRect();
    var at = ' at ' + (r.left + r.width / 2 - o.left) + 'px ' + (r.top + r.height / 2 - o.top) + 'px)';
    $('mood').style.backgroundColor = wash.style.backgroundColor;
    if (wash.getAnimations) wash.getAnimations().forEach(function (x) { x.cancel(); });
    wash.style.backgroundColor = SOFT[i];
    wash.style.clipPath = 'circle(150%' + at;
    go(wash, [{ clipPath: 'circle(0px' + at }, { clipPath: 'circle(150%' + at }], 900);
    fs.forEach(function (f, j) {
      f.classList.toggle('on', i === j);
      f.setAttribute('aria-pressed', i === j ? 'true' : 'false');
      if (i !== j) look(f, j < i ? 1 : -1);
    });
    hop(fs[i]);
    say.textContent = data.moods[i].say;
    go(say, [{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 1, transform: 'none' }], 450);
  }
  // 還沒有人點之前，偶爾一張臉跳一下，提示可以點
  var turn = 0;
  if (!still) setInterval(function () {
    var r = box.getBoundingClientRect();
    if (!picked && !document.hidden && r.top < innerHeight && r.bottom > 0) hop(fs[[1, 4, 0, 3, 2, 5][turn++ % 6]]);
  }, 2600);
  function rollIn() {
    var p = cl((innerHeight * .9 - $('mood').getBoundingClientRect().top) / (innerHeight * .75));
    fs.forEach(function (f, i) {
      var q = out(p * 1.5 - (5 - i) * .09);
      f.style.transform = still || q >= 1 ? '' : 'translateX(' + (q - 1) * W * .9 + 'px) rotate(' + (q - 1) * 540 + 'deg)';
    });
  }

  function dawn() {
    var r = $('dawn').getBoundingClientRect();
    if (r.top > innerHeight) return;
    // 太陽升到那行小字底下就停，不壓到字
    var stop = document.querySelector('.dawn-in').offsetHeight + 28, p = out((innerHeight - r.top) / r.height);
    $('dsun').style.transform = 'translateY(' + (r.height * 1.05 * (1 - p) + stop * p) + 'px)';
  }

  size();
  addEventListener('resize', size);
  if (document.fonts) document.fonts.ready.then(size);
  var top = document.querySelector('.top');
  (function loop(now) {
    now = now || performance.now();
    day(now);
    rollIn();
    dawn();
    top.classList.toggle('solid', $('day').getBoundingClientRect().bottom < H - 1);
    requestAnimationFrame(loop);
  })();
})();
