/* ============ 沐寧官網 · 每一頁共用的動作 ============ */
(function () {
  var still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var top = document.querySelector('.top');

  /* 手機選單與語言選單：只管開合，選項都是連到別的網址的真連結 */
  function toggle(box, button, attr, on, off) {
    if (!box || !button) return function () {};
    function set(open) {
      box.setAttribute(attr, open ? on : off);
      button.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    button.addEventListener('click', function () { set(box.getAttribute(attr) !== on); });
    document.addEventListener('click', function (e) { if (!box.contains(e.target)) set(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && box.getAttribute(attr) === on) { set(false); button.focus(); }
    });
    return set;
  }
  var menu = toggle(top, top && top.querySelector('.menu-btn'), 'data-menu', 'open', 'closed');
  var lang = document.querySelector('.lang-switch');
  toggle(lang, lang && lang.querySelector('.lang-trigger'), 'data-open', 'true', 'false');
  addEventListener('resize', function () { if (innerWidth > 860) menu(false); });

  /* App 畫面與結尾的太陽從底下升上來，跟著捲動走 */
  var rise = [].slice.call(document.querySelectorAll('[data-rise]')), end = document.querySelector('.end');
  if ((rise.length || end) && !still) {
    var move = function () {
      rise.forEach(function (el) {
        var r = el.parentNode.getBoundingClientRect();
        var p = Math.max(0, Math.min(1, (innerHeight - r.top) / (innerHeight * 0.8)));
        el.style.transform = 'translateY(' + Math.pow(1 - p, 3) * 60 + '%)';
      });
      if (end) end.style.setProperty('--low', 1 - Math.max(0, Math.min(1, 1 - (end.getBoundingClientRect().bottom - innerHeight) / (innerHeight * 0.4))));
    };
    addEventListener('scroll', function () { requestAnimationFrame(move); }, { passive: true });
    addEventListener('resize', move);
    move();
  }

  /* 價格頁：月繳／年繳 */
  var bill = document.querySelectorAll('[data-bill]');
  bill.forEach(function (b) {
    b.addEventListener('click', function () {
      bill.forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
      document.querySelectorAll('.cost [data-m]').forEach(function (el) {
        el.textContent = el.dataset[b.dataset.bill];
        if (!still && el.animate) el.animate([{ transform: 'translateY(50%)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
      });
    });
  });
})();
