/* 她正在講哪個字 → 那一刻的嘴形（2026-12-30）
   聲音的大小只知道「嘴張多大」，不知道是ㄨ還是ㄧ，所以「不」「我」「媽」看起來都一樣。
   字幕知道是哪個字。這支把字幕的字排到聲音上，臉照著選嘴形；張多大、什麼時候閉，仍然看聲音。

   為什麼能排得準（2026-12-29 十通真通話、284 段字幕量到的）：
   主機每送一秒聲音，就附上那一秒要講的字（每輪第一段是兩秒）；聲音比播出早約 1.2 秒到。
   所以每個字大概在哪裡先有底，再看聲音的低谷（字與字中間）和停頓（標點）修正到實際位置。

   排不出來（日文、英文、字幕沒到）就回 null，臉照舊只看聲音大小，不亂猜。
   全部在手機上算，每次收到聲音算一次，不吃網路。 */
(function (g) {
  'use strict';
  var RATE = 24000, HOP = 240;       // 10 毫秒一格
  var STEP = 2;                      // 排字用 20 毫秒一格就夠
  var SYL = 21;                      // 一個字平常約 210 毫秒
  var LIP_CLOSE = 7;                 // ㄅㄆㄇ：開頭閉嘴 70 毫秒
  var PAUSE = /[，。？！、；：,.?!;:…—～\n]/;
  var BAND = 35;                     // 一個字最多離原本的位置 0.7 秒
  var LAGS = [-40, -30, -20, -10, 0, 10, 20, 30, 40, 50, 60];   // 試的時差（10 毫秒一格）
  var LONG = [];                     // 一個字講了幾格 → 有多不像（先算好，排字時只要查）
  for (var i = 0; i < 400; i++) LONG.push(Math.pow(Math.log(Math.max(2, i) / SYL) / 0.7, 2));

  function unit(x) { return Math.min(1, Math.max(0, x)); }

  function Words() { this.feel = g.MuneaFeeling ? new g.MuneaFeeling() : null; this.lag = 10; this.learned = 0; this.turn = 0; this.fit = LAGS.map(function () { return 0; }); this.clear(); }

  Words.prototype.clear = function () {
    this.level = [];      // 每 10 毫秒的音量（分貝）
    this.pieces = [];     // 每塊聲音：從第幾格開始、播放時鐘上幾點播
    this.words = [];      // 每個字：嘴形、大概在第幾格、排定在第幾格、前面有沒有標點
    this.win = null;      // 目前這一段字幕
    this.first = true;    // 這一輪的第一段是兩秒
    this.top = -30;       // 她最近最大聲
    this._heard = 0; this._stop = false;
    this.off = false;     // 這一輪不是中文就不排
    if (this.feel) this.feel.clear();
  };

  // 她這一輪講完了：下一段字幕又是「兩秒的第一段」
  Words.prototype.endTurn = function () {
    if (this.feel) this.feel.endTurn();
    if (this.first) return;
    this._solve(); this._learnLag();
    this.win = null; this.first = true; this.off = false; this._stop = false; this.turn++;
  };

  // 收到一塊聲音，排在播放時鐘 at 開始播；heard＝喇叭現在播到幾點
  Words.prototype.audio = function (f, at, heard) {
    var from = this.level.length;
    for (var i = 0; i + HOP <= f.length; i += HOP) {
      var e = 0;
      for (var k = i; k < i + HOP; k++) e += f[k] * f[k];
      var db = 10 * Math.log10(e / HOP + 1e-9);
      this.top = Math.max(db, this.top - 0.004);
      this.level.push(db);
    }
    this.pieces.push({ from: from, to: this.level.length, at: at });
    this._heard = this._frameAt(heard);
    this._solve();
  };

  // 收到一段字幕。它跟著那一秒的第一塊聲音一起到，所以從剛收到的那一塊算起
  Words.prototype.caption = function (text) {
    if (/[぀-ヿ]/.test(text)) { this.off = true; this.words = []; }   // 日文漢字的念法不一樣，整輪都不排
    var last = this.pieces[this.pieces.length - 1];
    var from = last && !last.told ? last.from : this.level.length;
    if (this.feel && last) {   // 表情看的是同一段字幕：這一段的第幾成，大約是播放時鐘的幾點
      var self = this, span = this.first ? 200 : 100;
      this.feel.her(text, function (share) { return last.at + (from - last.from + self.lag + span * share) * HOP / RATE; });
    }
    if (this.off) return;
    if (last) last.told = true;
    if (this.win) this._spread(this.win, from);   // 上一段到哪裡為止，現在確定了
    var table = g.MuneaZhMouth || {}, list = [], stop = !!this._stop;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (PAUSE.test(c)) { stop = true; continue; }
      if (/[㐀-鿿]/.test(c)) { list.push({ seq: table[c] || '', stop: stop, at: -1, turn: this.turn }); stop = false; }
      else if (/[0-9A-Za-z]/.test(c)) { list.push({ seq: '', stop: stop, at: -1, turn: this.turn }); stop = false; }   // 不知道怎麼念，占一個位置
    }
    this._stop = stop;
    this.win = { from: from, words: list, tail: stop };
    this._spread(this.win, from + (this.first ? 200 : 100));
    this.first = false;
    this.words = this.words.concat(list);
    this._solve();
  };

  // 一段字先平均攤在它那一秒裡；標點也占一個字的時間
  Words.prototype._spread = function (win, to) {
    var units = win.words.length + (win.tail ? 1 : 0), u = 0;
    win.words.forEach(function (w, i) { if (w.stop && i) units++; });
    win.words.forEach(function (w, i) {
      if (w.stop && i) u++;
      w.hint = win.from + (to - win.from) * u / Math.max(1, units);
      u++;
    });
  };

  // 把還沒播到的字排到聲音上
  Words.prototype._solve = function () {
    var W = this.words, n0 = 0;
    while (n0 < W.length && W[n0].at >= 0 && W[n0].at < (this._heard || 0) + 8) n0++;   // 已經播出去的不再改
    if (n0 < W.length) this._place(W.slice(n0), n0 ? W[n0 - 1].at : -1, this.lag).at.forEach(function (at, i) { W[n0 + i].at = at; });
    if (W.length > 400) this.words = W.slice(-200);
  };

  // 離原本的位置近、字的長短合理、起點落在音量低谷、標點落在停頓，四件事加起來最省的排法（動態規劃）。
  // 每個字只在它原本位置的前後 0.7 秒裡找，手機算不到一毫秒。回傳每個字排在第幾格，
  // 以及這樣排有多勉強（越小越像）。
  Words.prototype._place = function (list, prev, lag) {
    var L = this.level, N = list.length, floor = prev < 0 ? 0 : prev + 6;
    var begin = Math.max(floor, Math.floor(list[0].hint + lag) - 2 * BAND), P = Math.ceil((list[N - 1].hint + lag + 2 * BAND - begin) / STEP) + 1;
    if (P < 2) P = 2;
    // 每一格：在不在出聲、多大聲（都是 0～1，跟她最大聲比；句尾的氣音算一半，不是有就是沒有會切錯）。
    // 還沒收到的當成在出聲，不影響排法
    var loud = new Float32Array(P + 8), voiced = new Float32Array(P + 9), p, q, n;
    for (p = 0; p < P + 8; p++) {
      var i = begin + p * STEP, v = 1, a = 0.6;
      if (i + 1 < L.length) { var db = Math.max(L[i], L[i + 1]); a = unit((db - this.top + 36) / 40); v = unit((db - this.top + 36) / 13); }
      loud[p] = a; voiced[p + 1] = voiced[p] + v;
    }
    var lo = [], cost = [], back = [];
    for (n = 0; n < N; n++) {
      var w = list[n], from = Math.max(n * 3, Math.round((w.hint + lag - begin) / STEP) - BAND);
      from = Math.min(from, P - 1); if (n) from = Math.max(from, lo[n - 1]);
      var to = Math.min(P - 1, from + 2 * BAND), c = cost[n] = [], b = back[n] = [];
      lo[n] = from;
      for (p = from; p <= to; p++) {
        var off = (begin + p * STEP - w.hint - lag) / 30;
        var local = off * off + 2.8 * loud[p] + (voiced[p + 4] - voiced[p] < 3 ? 3.5 : 0), best = 1e9, bq = -1;
        if (!n) best = prev < 0 ? 0 : gap((voiced[p] + (begin - prev) / STEP) * STEP, 0, w.stop);
        else for (q = Math.max(lo[n - 1], p - 80); q <= p - 3 && q - lo[n - 1] < cost[n - 1].length; q++) {
          var sound = (voiced[p] - voiced[q]) * STEP;
          var t = cost[n - 1][q - lo[n - 1]] + gap(sound, (p - q) * STEP - sound, w.stop);
          if (t < best) { best = t; bq = q; }
        }
        c.push(best + local); b.push(bq);
      }
    }
    var end = 0, last = cost[N - 1];
    for (p = 1; p < last.length; p++) if (last[p] < last[end]) end = p;
    var at = [];
    for (n = N - 1, p = lo[N - 1] + end; n >= 0 && p >= 0; n--) { at[n] = begin + p * STEP; p = back[n][p - lo[n]]; }
    return { at: at, strain: last[end] / N };
  };

  // 字幕比聲音早或晚多少，是語音模型那邊固定的事，但我們不知道是多少、它也可能換版就變。
  // 每講完一輪，拿整輪的聲音試幾種時差，看哪一種排起來最不勉強，慢慢修正。
  Words.prototype._learnLag = function () {
    var self = this, list = this.words.filter(function (w) { return w.turn === self.turn; }).slice(-24);
    if (list.length < 8) return;
    var best = 0, tries = LAGS.map(function (lag, k) {
      var r = self._place(list, -1, lag);
      self.fit[k] = self.fit[k] * 0.8 + r.strain * list.length;
      if (self.fit[k] < self.fit[best]) best = k;
      return r;
    });
    var off = tries[best].at.map(function (at, i) { return at - list[i].hint; }).sort(function (a, b) { return a - b; });
    this.learned += list.length;
    this.lag = Math.round(off[off.length >> 1]);   // 選出最像的那一種，再用中間值修到更準
  };

  // 前一個字講了多久、後面空了多久，像不像真的講話
  function gap(sound, silent, stop) {
    return (LONG[sound | 0] || LONG[LONG.length - 1]) + (stop ? (silent < 8 ? 1.4 : 0) : silent * 0.15);
  }

  Words.prototype._frameAt = function (t) {
    for (var i = this.pieces.length - 1; i >= 0; i--) {
      var p = this.pieces[i];
      if (t >= p.at) return Math.min(p.to, p.from + Math.floor((t - p.at) * RATE / HOP));
    }
    return this.pieces.length ? this.pieces[0].from : 0;
  };

  // 播放時鐘 t 那一刻的嘴形：M 閉／A 大張／O 圓開／U 圓小／I 扁寬／H 微張；不知道回 null
  Words.prototype.at = function (t) {
    if (this.learned < 20 || !this.words.length || !this.pieces.length) return null;   // 時差還沒聽準之前不猜
    var f = this._frameAt(t), W = this.words, i = W.length - 1;
    while (i >= 0 && !(W[i].at >= 0 && W[i].at <= f)) i--;
    if (i < 0 || !W[i].seq) return null;
    var from = W[i].at, next = W[i + 1] && W[i + 1].at > from ? W[i + 1] : null, seq = W[i].seq;
    var to = Math.min(next ? next.at : from + 26, from + 40);
    if (f >= to) return null;
    if (seq[0] === 'M') {
      if (f - from < LIP_CLOSE) return 'M';
      from += LIP_CLOSE; seq = seq.slice(1);
    }
    var x = (f - from) / Math.max(1, to - from);
    // 下一個字是圓嘴，嘴會提早收圓
    if (x > 0.75 && next && !next.stop && /^[UO]/.test(next.seq)) return 'U';
    if (seq.length === 1) return seq;
    if (seq.length === 3) return seq[x < 0.25 ? 0 : (x < 0.8 ? 1 : 2)];
    return seq[x < (/^[IU][AOH]/.test(seq) ? 0.3 : 0.7) ? 0 : 1];
  };

  g.MuneaMouthWords = Words;
})(typeof window !== 'undefined' ? window : globalThis);
