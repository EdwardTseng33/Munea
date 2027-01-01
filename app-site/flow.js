/* 往回滑就把頁首放回來：手機上文章很長，想下載的人不用滑回最上面 */
(function () {
  var top = document.querySelector('.top'), day = document.getElementById('day'), last = scrollY, up = 0;
  if (!top) return;
  addEventListener('scroll', function () {
    var y = Math.max(0, scrollY), d = y - last;
    last = y;
    if (top.getAttribute('data-menu') === 'open') return;
    up = d < 0 ? up - d : 0;
    // 首頁的一天動畫裡，頁首本來就一直在；其他頁最上面那一段也是
    var natural = day ? day.getBoundingClientRect().bottom > innerHeight : y < 90;
    if (natural || d > 2) top.classList.remove('back');
    else if (up > 24) top.classList.add('back');
  }, { passive: true });
})();
