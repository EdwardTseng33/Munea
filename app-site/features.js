/* 功能頁：寧寧和沐沐各站一個拱門，按誰誰就開口 */
document.querySelectorAll('.who').forEach(function (b) {
  var who = b.dataset.who, M = window.MuneaFace;
  M.talker(b, new M.Face(b.querySelector('.frame'), who), M.data.voice[who]);
});
