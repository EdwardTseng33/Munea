/* ============ 沐寧官網 · App 畫面：一支手機，五個畫面 ============
 * 捲動決定一切：往下捲換下一幕，往上捲就倒回去；分頁鍵和畫面裡的鍵只是幫你捲過去。
 * 關掉動態（減少動態效果）或畫面太矮時不啟動，留著原本的卡片版。 */
(function () {
  var html = document.documentElement;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || innerHeight < 480) return;
  html.classList.add('live');

  /* 每一幕可以按的地方（畫面的百分比）。中英日的首頁按鍵高度不同 */
  var ja = /^ja/.test(html.lang);
  var HOT = [[ja ? 33 : 29, ja ? 50 : 42.8, ja ? 42 : 34, 6], [50, 92.4, 84, 7], [50, 86.4, 88, 7], [50, 45], [50, 50]];
  /* 手機版畫面放不下整支手機，每一幕露出重點那一段：0＝最上面，1＝最下面 */
  var SHOW = [0, .45, 1, 0, 0];
  var SEG = 5.3;

  var cl = function (v) { return Math.max(0, Math.min(1, v)); };
  var sm = function (x) { x = cl(x); return x * x * (3 - 2 * x); };

  addEventListener('DOMContentLoaded', function () {
    var $ = function (q) { return document.querySelector(q); };
    var stage = $('#stage'), pin = $('.pin'), lead = $('.lead'), tabs = [].slice.call(document.querySelectorAll('.tabs button')), pill = $('.tabs i');
    var acts = [].slice.call(document.querySelectorAll('.scr article')), h1 = [].slice.call(document.querySelectorAll('.lead h1 span'));
    var phones = acts.map(function (a) { return a.querySelector('.ph'); });
    var first = phones[0].cloneNode(true);
    first.firstChild.alt = '';
    first.setAttribute('aria-hidden', 'true');
    lead.appendChild(first);

    var W, H, P, pos = -1, cur = -2, top0, span;
    var tint = acts.map(function (a) { return getComputedStyle(a).getPropertyValue('--c').trim(); });

    function size() {
      W = pin.clientWidth; H = pin.clientHeight;
      // 手機版：手機從五段字裡最長的那一段下面開始，不會壓到字
      if (innerWidth <= 860) pin.style.setProperty('--txt', Math.max.apply(0, acts.map(function (a) { var t = a.querySelector('.txt'); return t.offsetTop + t.offsetHeight; })) + 'px');
      var p = phones[0], b = 9;
      P = { x: p.offsetLeft + b, y: p.offsetTop + b, w: p.clientWidth, h: p.clientHeight };
      P.full = P.w * 1298 / 600;
      P.over = Math.max(0, P.full - P.h);
      phones.concat(first).forEach(function (e, i) { e.style.setProperty('--oy', -P.over * (SHOW[i] || 0) + 'px'); });
      phones.forEach(function (e, i) {
        var b = e.querySelector('.hot');
        if (b) { b.style.left = HOT[i][0] + '%'; b.style.top = HOT[i][1] / 100 * P.full - P.over * SHOW[i] + 'px'; b.style.width = HOT[i][2] + '%'; b.style.height = HOT[i][3] / 100 * P.full + 'px'; }
      });
      top0 = stage.getBoundingClientRect().top + scrollY;
      span = stage.offsetHeight - H;
      cur = -2;
      draw(true);
    }

    function go(i) { scrollTo({ top: top0 + (i + 1.12) / SEG * span, behavior: 'smooth' }); }

    function mark(k) {
      if (k === cur) return;
      cur = k;
      acts.forEach(function (a, i) { a.classList.toggle('on', i === k); });
      tabs.forEach(function (t, i) { i === k ? t.setAttribute('aria-current', 'true') : t.removeAttribute('aria-current'); });
      var t = tabs[Math.max(0, k)];
      pill.style.opacity = k < 0 ? 0 : 1;
      pill.style.width = t.offsetWidth + 'px';
      pill.style.transform = 'translateX(' + t.offsetLeft + 'px)';
      document.body.style.setProperty('--sky', k < 0 ? '' : tint[k]);
    }

    function draw(force) {
      var raw = (scrollY - top0) / span * SEG;
      if (raw > SEG + 2 && !force) return;
      raw = Math.max(0, Math.min(SEG, raw));
      var was = pos;
      pos = pos < 0 || force ? raw : pos + (raw - pos) * .14;
      if (Math.abs(raw - pos) < .0006) pos = raw;
      if (pos === was && !force) return;

      // 開場：大字往兩邊讓開，手機升到定位
      var g = sm(pos / .8);
      h1[0].style.transform = 'translateX(' + -g * W * .9 + 'px)';
      if (h1[1]) h1[1].style.transform = 'translateX(' + g * W * .9 + 'px)';
      lead.querySelector('p').style.opacity = 1 - cl(pos / .2);
      var rise = (1 - g) * (H * (innerWidth <= 860 ? .7 : .72) - P.y);
      first.style.translate = phones[0].style.translate = '0 ' + rise + 'px';

      var k = -1;
      acts.forEach(function (a, i) {
        var f = i ? sm((pos - i - .38) / .56) : sm((pos - .3) / .6);
        var o = i ? HOT[i - 1] : [50, 50], x = P.x + P.w * o[0] / 100;
        var y = P.y + Math.min(P.h, Math.max(0, P.full * o[1] / 100 - (i ? P.over * SHOW[i - 1] : 0))) + (i ? 0 : rise);
        var r = Math.hypot(Math.max(x, W - x), Math.max(y, H - y));
        a.style.clipPath = f < 1 ? 'circle(' + f * r + 'px at ' + x + 'px ' + y + 'px)' : 'none';
        if (f > .3) k = i;
      });
      mark(k);
      pin.classList.toggle('go', pos > .78); // 手機升到定位，分頁鍵才上來
    }

    HOT.forEach(function (h, i) {
      if (!h[2]) return;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'hot';
      b.setAttribute('aria-label', tabs[i + 1].textContent);
      b.onclick = function () { go(i + 1); };
      phones[i].appendChild(b);
    });
    tabs.forEach(function (t, i) { t.onclick = function () { go(i); }; });

    if (matchMedia('(hover: hover) and (min-width: 861px)').matches) pin.addEventListener('pointermove', function (e) {
      pin.style.setProperty('--ry', (e.clientX / W - .5) * 9 + 'deg');
      pin.style.setProperty('--rx', (.5 - e.clientY / H) * 6 + 'deg');
    });
    if ('IntersectionObserver' in window) new IntersectionObserver(function (es, o) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); o.disconnect(); } });
    }, { threshold: .35 }).observe($('.begin')); else $('.begin').classList.add('in');

    size();
    addEventListener('resize', size);
    addEventListener('load', size);
    if (document.fonts) document.fonts.ready.then(size);
    (function tick() { draw(); requestAnimationFrame(tick); })();
  });
})();
