/* 寧寧的臉（2026-10-28 Edward 拍板：頭不轉、直接正視前方；2026-12-19 再拍板：
   「人物要保持在同一個位置呈現動態，不要有放大縮小或上下位移」——呼吸起伏也拿掉，只剩眨眼、講話嘴型，
   2026-12-29 加上「在聽」：他講話時眉毛微微抬起，他停下來時眨一下眼；人的位置、大小、頭都不動）。
   素材：一張正面全身圖＋微張／張開嘴＋閉眼三張貼片＋眉毛三層＋一張去背遮罩（哪裡是人；原圖一個像素都沒改）。
   2026-12-30 嘴形多三種（ㄧ扁寬、ㄨ圓小、ㄛ圓開）：聲音決定張多大、什麼時候閉，字決定是哪一種嘴；
   再加兩種表情（face-feeling.js 決定什麼時候）：關心＝原本那對眉毛內側抬起，開心＝眼睛笑彎一下。
   貼片只留有圖的那一小塊（tools/ningning-rig/crop_parts.py），照 PARTS 記的位置放回去：
   以前每張都是整張畫布大，手機每換一次嘴型都要重畫一整個人。
   蓋在聊聊頁最上層：底下的通話、聲音線路照舊不動。
   所有動作都在手機上算、不吃網路。 */
(function () {
  'use strict';
  var DIR = 'avatars/ningning-rig/';
  var SKIN = { bg: '#BADDD6', aspect: 1536 / 2752, dir: DIR };   // bg 只在去背遮罩載不到時才用
  var POLL_MS = 90;          // 問一次「現在播出的聲音多大」的間隔
  var LEVEL_FRESH_MS = 350;  // 超過這麼久沒拿到音量，就改用講話節奏模擬嘴型
  var LISTEN_AFTER_MS = 900; // 他連續講這麼久才換成「在聽」：咳一聲、電視的一兩個字不算
  var LISTEN_HOLD_MS = 6000; // 他停下來之後，她沒接話的話再等這麼久才放下眉毛（平常她一開口就放下）

  // 每塊貼片在原圖（1536×2752）的位置 [左, 上, 寬, 高]；工具重跑後印出來的數字要抄回這裡
  var PARTS = {
    'avatars/ningning-rig/': { mouth: [684, 1193, 198, 213], word: [678, 1191, 211, 146], eyes: [584, 993, 398, 84], brow: [572, 912, 424, 84],
      eyesGlad: [551, 975, 435, 99], mouthGlad: [669, 1204, 229, 95], tails: [590, 980, 962] },   // tails：左右眉尾的 x 和 y，關心時眉毛繞著這裡轉
    'avatars/mumu-rig/': { mouth: [675, 1206, 226, 211], eyes: [593, 996, 381, 81] },
  };
  // 貼片畫在一張跟原圖同座標的向量畫布上：一般圖片框會被瀏覽器對齊到整數像素，
  // 差不到一格，張嘴時就會從嘴角露出底下原本的嘴。
  var SVG = 'http://www.w3.org/2000/svg';
  function svg(tag, parent) { var n = document.createElementNS(SVG, tag); parent.appendChild(n); return n; }
  function place(node, box) {
    ['x', 'y', 'width', 'height'].forEach(function (k, i) { node.setAttribute(k, box[i]); });
  }

  function el(cls, parent) {
    var d = document.createElement('div');
    d.className = cls;
    if (parent) parent.appendChild(d);
    return d;
  }

  var F = {
    root: null, stage: null, body: null, img: {}, raf: 0, running: false, skin: SKIN,
    // 由 app.js 接上：現在是不是她在講話、目前播出去的音量（0～1；拿不到回 -1）
    speaking: function () { return false; },
    listening: function () { return false; },   // 他現在是不是正在講（手機收音當場判斷的，不必等主機）
    sampleLevel: null,
    feelNow: null,    // 這一刻的表情：'care' 關心／'glad' 開心／null 平常（face-feeling.js）
    wordNow: null,    // 這一刻她在講的字是什麼嘴形（mouth-words.js；不知道回 null）
    levelNow: null,   // 聲音由手機自己播時：這一格畫面播到的音量，不必等
    _pollTimer: 0, _lvl: -1, _lvlAt: 0, _gainMax: 0.06, _open: 0, _mouth: 'closed', _mouthSince: 0,
    _blinkUntil: 0, _nextBlink: 0, _secondBlinkAt: 0, _syl: 0, _sylUntil: 0, _eyesClosed: false,
    _localLine: false, _hearSince: 0, _hearLast: 0, _attend: false, _care: false, _glad: false, _gladMouthUntil: 0,

    mount: function (host) {
      if (this.root || !host) return !!this.root;
      var root = el('flat-face');
      root.id = 'flatFace';
      root.setAttribute('aria-hidden', 'true');
      this.stage = el('ff-stage', root);
      this.body = el('ff-part ff-body', this.stage);
      // 全身圖 → 嘴兩段 → 閉眼放最後（8/12 眨眼鬼影教訓：覆蓋貼圖一律畫在最上面）
      this.img.body = this._img('body', this.body);
      this.parts = svg('svg', this.body);
      this.parts.setAttribute('class', 'ff-img');
      this.parts.setAttribute('viewBox', '0 0 1536 2752');
      this.parts.setAttribute('preserveAspectRatio', 'none');
      this.img.half = this._part('half', this.parts);
      this.img.open = this._part('open', this.parts);
      ['ee', 'oo', 'oh', 'glad'].forEach(function (k) { this.img[k] = this._part(k, this.parts); }, this);
      // 眉毛三層：補回的皮膚 → 眉毛（只有它會抬）→ 壓在眉毛上的那絡髮絲。平常整組藏起來，看到的是原圖
      this.brow = svg('g', this.parts);
      this.brow.setAttribute('class', 'ff-brow');
      this.img.browSkin = this._part('brow-skin', this.brow);
      this.img.browL = this._half('l', this.brow);
      this.img.browR = this._half('r', this.brow);
      this.img.browHair = this._part('brow-hair', this.brow);
      this.img.eyesGlad = this._part('eyes-glad', this.parts);
      this.img.eyes = this._part('eyes', this.parts);
      host.appendChild(root);
      // 淺色背景：頂部名字／計時改深色字（白字實測只有 2.2:1，看不清楚）
      var screen = host.closest('.face-screen');
      if (screen) screen.classList.add('flat-mode');
      this.root = root;
      this.setSkin(this.skin);
      return true;
    },

    _img: function (k, parent) {
      var im = document.createElement('img');
      im.className = 'ff-img ff-' + k;
      im.alt = '';
      im.decoding = 'sync';   // 身體要跟拱門同一格出現，不然會先看到空的拱門
      parent.appendChild(im);
      return im;
    },

    _part: function (k, parent) {
      var im = svg('image', parent);
      im.setAttribute('class', 'ff-' + k);
      im.setAttribute('preserveAspectRatio', 'none');
      if (parent === this.parts) im.style.visibility = 'hidden';
      return im;
    },

    // 左眉或右眉：同一張圖各露一半，原點放在眉尾，關心時就是繞著眉尾轉
    _half: function (side, parent) {
      var seat = svg('g', parent), g = svg('g', seat), win = svg('svg', g), im = svg('image', win);
      g.setAttribute('class', 'ff-brow-' + side);
      im.setAttribute('preserveAspectRatio', 'none');
      im.seat = function (box, tails) {
        var w = box[2] / 2, x = side === 'l' ? 0 : w, tail = tails[side === 'l' ? 0 : 1];
        seat.setAttribute('transform', 'translate(' + tail + ' ' + tails[2] + ')');
        place(win, [box[0] + x - tail, box[1] - tails[2], w, box[3]]);
        win.setAttribute('viewBox', [x, 0, w, box[3]].join(' '));
      };
      return im;
    },

    // 載一塊貼片；回傳有沒有載到（沒有的話那一塊就不畫，臉還是完整的原圖）
    _loadPart: function (im, src, box) {
      im.removeAttribute('href');
      place(im, box);
      return new Promise(function (resolve) {
        var pre = new Image();
        pre.onload = function () { im.setAttribute('href', src); resolve(true); };
        pre.onerror = function () { resolve(false); };
        pre.src = src;
      });
    },

    _load: function (im, src) {
      return new Promise(function (resolve) {
        im.onload = im.onerror = function () { resolve(); };
        im.src = src;
      });
    },

    // 換一套角色素材；回傳全部圖片載好的 Promise
    setSkin: function (skin) {
      this.skin = skin;
      if (!this.root) return Promise.resolve();
      this.stage.style.aspectRatio = String(skin.aspect);
      var at = PARTS[skin.dir] || PARTS[DIR];
      this._setAttend(false); this._setCare(false); this._glad = false; this._gladMouthUntil = 0;
      this._hasBrow = this._hasWord = this._hasGlad = false;
      if (at.word) {   // 沒有這三張的角色（沐沐）照舊三段嘴
        var me = this;
        Promise.all(['ee', 'oo', 'oh'].map(function (k) { return me._loadPart(me.img[k], skin.dir + 'cut-mouth-' + k + '.webp', at.word); }))
          .then(function (ok) { me._hasWord = me.skin === skin && ok.every(Boolean); });
      }
      if (at.brow) {   // 沒有眉毛圖的角色（沐沐）就只有眨眼的反應
        var self = this, half = [0, 0, at.brow[2], at.brow[3]];
        this.img.browL.seat(at.brow, at.tails); this.img.browR.seat(at.brow, at.tails);
        Promise.all([['browSkin', 'brow-skin', at.brow], ['browL', 'brow-pair', half], ['browR', 'brow-pair', half], ['browHair', 'brow-hair', at.brow]].map(function (n) {
          return self._loadPart(self.img[n[0]], skin.dir + n[1] + '.webp', n[2]);
        })).then(function (ok) { self._hasBrow = self.skin === skin && ok.every(Boolean); });   // 三層缺一層就不抬
      }
      if (at.eyesGlad) {
        var it = this;
        Promise.all([this._loadPart(this.img.eyesGlad, skin.dir + 'cut-eyes-smile.webp', at.eyesGlad), this._loadPart(this.img.glad, skin.dir + 'cut-mouth-smile.webp', at.mouthGlad)])
          .then(function (ok) { it._hasGlad = it.skin === skin && ok.every(Boolean); });
      }
      return Promise.all([
        this._loadMask(skin),
        this._load(this.img.body, skin.dir + 'body.webp'),
        this._loadPart(this.img.half, skin.dir + 'cut-mouth-half.webp', at.mouth),
        this._loadPart(this.img.open, skin.dir + 'cut-mouth-open.webp', at.mouth),
        this._loadPart(this.img.eyes, skin.dir + 'cut-eyes-closed.webp', at.eyes),
      ]);
    },

    // 去背：把「哪裡是人」的遮罩套在整個舞台上，身體、嘴、閉眼四張一起裁。
    // 載不到就退回整塊底色（.ff-solid），寧可回到舊樣子，也不要出現半截人。
    _loadMask: function (skin) {
      var self = this, url = skin.dir + 'mask.png';
      return new Promise(function (resolve) {
        var done = function (ok) {
          if (self.skin === skin) {
            var css = ok ? 'url("' + url + '")' : '';
            self.stage.style.webkitMaskImage = css;
            self.stage.style.maskImage = css;
            self.root.style.background = ok ? '' : skin.bg;
            self.root.classList.toggle('ff-solid', !ok);
            self.root.classList.add('ff-ready');
          }
          resolve();
        };
        var im = new Image();
        im.onload = function () { done(true); };
        im.onerror = function () { done(false); };
        im.src = url;
      });
    },

    // 辦好一件事：在原地慢慢眨一下眼（用既有的閉眼貼片，位置不動）
    softBlink: function () {
      var now = performance.now();
      this._blinkUntil = now + 460;
      this._secondBlinkAt = 0;
      this._nextBlink = now + 2600;
    },

    start: function () {
      if (!this.root) this.mount(document.querySelector('#chat .face-bg'));
      if (!this.root || this.running) return;
      this.running = true;
      this._nextBlink = performance.now() + 1200;
      this._localLine = false; this._hearSince = 0;
      this._startPolling();
      var self = this;
      var tick = function (now) {
        if (!self.running) return;
        self._frame(now);
        self.raf = requestAnimationFrame(tick);
      };
      this.raf = requestAnimationFrame(tick);
    },

    stop: function () {
      this.running = false;
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
      clearInterval(this._pollTimer);
      this._pollTimer = 0;
      this._setMouth('closed', performance.now());
      this._setEyes(false);
      this._setAttend(false); this._setCare(false); this._glad = false; this._gladMouthUntil = 0;
      this.img.eyesGlad.style.visibility = 'hidden';
    },

    _startPolling: function () {
      var self = this;
      clearInterval(this._pollTimer);
      this._pollTimer = setInterval(function () {
        if (!self.sampleLevel || !self.speaking()) return;
        Promise.resolve(self.sampleLevel()).then(function (v) {
          if (typeof v === 'number' && v >= 0) { self._lvl = v; self._lvlAt = performance.now(); }
        }).catch(function () {});
      }, POLL_MS);
    },

    // 貼片用顯示／隱藏切換、不用透明度淡入淡出：淡入淡出那一瞬間會露出兩層疊影
    _setMouth: function (m, now) {
      if (m === this._mouth) return;
      this._mouth = m;
      this._mouthSince = now;
      ['half', 'open', 'ee', 'oo', 'oh', 'glad'].forEach(function (k) { this.img[k].style.visibility = m === k ? 'visible' : 'hidden'; }, this);
    },

    // 聲音說「張多大」，字說「哪一種」。她停頓就是閉著，不管字幕說什麼；
    // 一句話講到一半只是小聲，嘴不會整個閉上，只有ㄅㄆㄇ會。
    _shape: function (want, level) {
      var word = this._hasWord && this.wordNow ? this.wordNow() : null;
      if (!word || level < this._gainMax * 0.06) return want;
      if (word === 'M') return 'closed';
      if (want === 'closed') want = 'half';
      if (word === 'U') return 'oo';
      if (word === 'O') return this._open < 0.4 ? 'oo' : 'oh';
      if (word === 'I') return this._open < 0.3 ? 'half' : 'ee';
      return word === 'H' ? 'half' : want;
    },

    _setEyes: function (closed) {
      if (closed === this._eyesClosed) return;
      this._eyesClosed = closed;
      this.img.eyes.style.visibility = closed ? 'visible' : 'hidden';
    },

    // 「在聽」：眉毛抬或放（怎麼抬、多快寫在 styles.css 的 .ff-brow）。
    // 放下時先回到原位才藏起來，不會看到眉毛跳一下。
    _setAttend: function (on) {
      on = !!on;
      if (on === this._attend) return;
      this._attend = on;
      if (this.brow) this.brow.classList.toggle('up', on);
    },

    // 「關心」：眉頭內側抬起。比「在聽」優先，慢慢來慢慢收（styles.css 的 .ff-brow.care）
    _setCare: function (on) {
      if (on === this._care) return;
      this._care = on;
      if (this.brow) this.brow.classList.toggle('care', on);
    },

    // 「開心」：眼睛笑彎一下就收，換的那一下用眨眼蓋過去，不會硬跳。話講完嘴角再留一會兒
    _feel: function (now, speaking) {
      var f = this.feelNow ? this.feelNow() : null, glad = f === 'glad' && this._hasGlad;
      this._setCare(f === 'care' && this._hasBrow);
      if (glad !== this._glad) {
        this._glad = glad;
        this._blinkUntil = Math.max(this._blinkUntil, now + 80);
        this._nextBlink = Math.max(this._nextBlink, now + 2400);
        this.img.eyesGlad.style.visibility = glad ? 'visible' : 'hidden';
      }
      if (glad) this._gladMouthUntil = now + 2600;
      else if (f === 'care' || this._hearSince) this._gladMouthUntil = 0;
    },

    // 他在講 → 眉毛抬起、不亂眨眼；他停下來 → 短短眨一下，像「嗯」；她開口 → 眉毛放下。
    // 眨眼要短：聽的人慢慢閉眼，會讓講話的人以為該收尾了。
    _listen: function (now, speaking) {
      if (!speaking && this.listening()) {
        if (!this._hearSince) this._hearSince = now;
        this._hearLast = now;
        if (now - this._hearSince >= LISTEN_AFTER_MS) this._setAttend(this._hasBrow);
        // 他講話時不亂眨；一直講很久還是要眨，但不在他剛開口的時候
        if (this._nextBlink < now + 400) this._nextBlink = Math.min(now + 400, Math.max(this._blinkUntil + 7000, this._hearSince + 2500));
        return;
      }
      if (this._hearSince) {
        if (!speaking && this._hearLast - this._hearSince >= LISTEN_AFTER_MS && now - this._blinkUntil > 1200) {
          this._blinkUntil = now + 150;
          this._secondBlinkAt = 0;
          this._nextBlink = now + 2400 + Math.random() * 2400;
        }
        this._hearSince = 0;
      }
      if (this._attend && (speaking || now - this._hearLast > LISTEN_HOLD_MS)) this._setAttend(false);
    },

    _frame: function (now) {
      var speaking = this.speaking();

      // 嘴：只有她真的在講話才動。讀得到這一刻的音量就直接照它張合（用寧寧真聲音校準：
      // 閉 8%／微張 42%／張開 49%，她停頓時嘴會合上）；讀不到才用下面的節奏模擬。
      // 音量決定「張多大」，再乘上音節節奏讓嘴一開一合——
      // 通話中每 0.09 秒才讀得到一次音量，太粗；只照音量的話用寧寧真聲音模擬有 78% 時間張到最大。
      // 乘上節奏後閉 30%／微張 48%／張開 22%、每秒換 5～6 次，接近真人講話。拿不到音量時就只用節奏。
      var target = 0;
      var level = speaking && this.levelNow ? this.levelNow() : -1;
      if (level >= 0) this._localLine = true;
      else if (speaking && this._localLine && !(this._lvl >= 0 && now - this._lvlAt < LEVEL_FRESH_MS)) {
        // 聲音本來由手機播、現在整段被清掉＝她被打斷了。App 還會多算 0.4 秒「她在講話」，
        // 以前這段拿不到音量就改用亂數，變成聲音停了、嘴還在動。聲音沒了，嘴就當場閉上。
        speaking = false;
        this._open = 0;
        this._setMouth('closed', now);
      }
      this._listen(now, speaking);
      this._feel(now, speaking);
      if (level >= 0) {
        this._gainMax = Math.max(this._gainMax * 0.997, level, 0.03);
        target = Math.max(0, (level / this._gainMax - 0.2) / 0.8);
      } else if (speaking) {
        if (now >= this._sylUntil) {
          this._syl = Math.random() < 0.2 ? 0.1 : 0.25 + Math.random() * 0.75;
          this._sylUntil = now + 120 + Math.random() * 100;
        }
        var loud = 1;
        if (this._lvl >= 0 && now - this._lvlAt < LEVEL_FRESH_MS) {
          this._gainMax = Math.max(this._gainMax * 0.997, this._lvl, 0.03);
          loud = Math.min(1, Math.max(0, (this._lvl - 0.004) / (this._gainMax * 0.85)));
        }
        target = loud * this._syl;
      }
      // 平滑照實際經過的時間算（快張約 21 毫秒、慢合約 51 毫秒），手機慢一點、掉格也一樣的手感
      var dt = Math.min(100, Math.max(0, now - (this._lastT || now)));
      this._lastT = now;
      var tau = target > this._open ? 21 : 51;
      this._open += (target - this._open) * (1 - Math.exp(-dt / tau));
      var want = this._open < 0.16 ? 'closed' : (this._open < 0.55 ? 'half' : 'open');
      if (level >= 0) want = this._shape(want, level);
      if (want === 'closed' && !speaking && now < this._gladMouthUntil) want = 'glad';
      // 嘴形至少停 60 毫秒，避免在兩段之間來回閃
      if (want !== this._mouth && now - this._mouthSince >= 60) this._setMouth(want, now);

      // 眨眼：2.4～5.8 秒一次、閉 170 毫秒；偶爾連眨兩下
      if (now >= this._nextBlink && now > this._blinkUntil) {
        this._blinkUntil = now + 170;
        this._secondBlinkAt = Math.random() < 0.12 ? now + 330 : 0;
        this._nextBlink = now + 2400 + Math.random() * 3400;
      }
      if (this._secondBlinkAt && now >= this._secondBlinkAt) {
        this._blinkUntil = now + 150;
        this._secondBlinkAt = 0;
      }
      this._setEyes(now < this._blinkUntil);
    },
  };

  window.MuneaFlatFace = F;
})();
