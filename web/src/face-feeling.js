/* 寧寧的表情跟著話走（2026-12-30）
   只有兩種：關心（眉頭微微揪起）和開心（眼睛笑彎一下）。其餘都是平常的臉。
   看的是字幕：他講的話讓她先有反應，她自己講的話決定接下來是什麼臉。
   寧可少做，不可做錯：他講的是難過的事，那一輪她就不笑。
   全部在手機上算，不多花錢、不等主機。中文才做；其他語言照舊是平常的臉。 */
(function (g) {
  'use strict';
  // 先拿掉「看起來像、其實不是」的說法，剩下的才比對
  var NOT_CARE = /笑[^，。？！]{0,8}(?:痛|死|哭|喘)|(?:肚子|嘴巴|臉)[^，。？！]{0,3}笑[^，。？！]{0,3}(?:痛|痠)|止痛|痛快|心臟科|忍不住|忍者|有負擔|沒負擔|負擔得|吐槽|累積|不求人|(?:不|沒有?|免)(?:再|會|太|怎麼|那麼|這麼|用|要|覺得)*(?:痛|疼|痠|酸|暈|喘|累|擔心|難過|生氣|怕|煩|咳)(?:了|啦)?(?!不)/g;
  var NOT_GLAD = /[得的]很厲害|那就很好|下贏|(?:不|沒有?|別|難|無法)(?:太|很|怎麼|那麼|這麼|是很|會)*(?:開心|高興|快樂|好玩)|(?:有沒有|什麼|哪些|一點|點)[^，。？！]{0,8}(?:開心|高興|快樂|好玩|有趣)[^，。？！]{0,6}|(?:不是|並不)很?(?:好|棒)|(?:會|比較|才能?)很?(?:好|棒)/g;

  // 他說的：身體不舒服、心裡難過、撐不住
  var HE_HURTS = new RegExp([
    // 身體
    '痛|疼|痠|酸酸|不舒服|不爽快|頭暈|暈暈|暈眩|好暈|很暈|昏倒|昏過去|叫不醒|喘|呼吸困難|吸不到|吐了|吐過|吐酸|想吐|反胃|火燒心|胃酸|拉肚子|便秘|發燒|感冒|咳|流血|出血|血便|血尿|腫起來|腫腫|發炎|骨折|跌倒|摔|滑倒|站不穩|走不動|' +
      '住院|開刀|急診|救命|中風|嘴歪|胸口|胸悶|冷汗|手抖|發抖|麻麻|點麻|好麻|很麻|手麻|腳麻|心臟|心悸|跳很快|咚咚|怪怪的|中暑|沒力|沒什麼力|無力|意識|癌|失智|沒精神|貧血|來不及去廁所|尿床|看不清楚|看不到了|突然看不|模糊|一片黑|耳鳴|歪歪的|抬不起來|舉不起來|沒感覺|麻掉|軟趴趴|撞到|血一直|血流|血[壓糖][^，。？！]{0,8}(?:偏高|太高|很高|好高|偏低|太低)',
    // 睡不好
    '睡不(?:著|好|飽)|睡[未袂]|睏[未袂]|[未袂]睏|沒睡好|沒睡|失眠|熱醒|一直醒|半夜醒|翻來翻去|爬不起來|不想爬起來|一直想事情|胡思亂想',
    // 心裡
    '難過|傷心|想哭|在哭|哭了|孤單|寂寞|孤獨|太安靜|沒人可以|沒有?人陪|沒人(?:理|跟我|要|在乎|懂)|一個人在家|沒路用|沒用|沒有用|鬱卒|鬱悶|艱苦|甘苦|痛苦|好累|很累|累死|太累|累了|容易累|辛苦|撐|受不了|壓力|煩死|很煩|好煩|心煩|提不起勁|' +
      '沒意思|沒什麼意思|沒啥意思|沒意義|活著|活得|活夠|不想活|想死|去死|死一死|死死|死了算|若死了|自殺|安眠藥|農藥|活下去|穿不到了|了斷|一了百了|解脫|結束也好|一切就結束|早點(?:走|結束)|不要(?:再|閣)?醒|沒醒過來|留戀|消失|煎熬|受苦|包袱|走到(?:這|盡頭|終點)|跳下去|差不多了啦|拖累|累贅|負擔|自責|後悔|對不起|都是我[^，。]{0,6}(?:害|錯|沒)|見笑|丟臉|不想講話|不要吵我|算了啦|不知道要怎麼講|不知道按怎',
    // 跟人之間、想念
    '生氣|氣死|罵我|打我|吵架|委屈|過分|壞話|看不起|嫌我|不理我|無人|沒人|一個人[佇在]|自己一人|騙我|逼我|對我[^，。]{0,2}(?:吼|罵|叫)|不讓我|關在|鎖起來|不給我|沒飯吃|餓[了好]|大小聲|推我|推了我|推倒|搶走|上鎖|竊聽|拿走|沒收|害我|監視|跟蹤|偷[聽我]|下毒|受夠|吞不下|動手|拿刀|沒人關心|沒有人照顧|不來看我|講不聽|擔心|煩惱|害怕|好怕|很怕|被騙|過世|往生|忌日|離開我們|走了以後|走得這麼|還在就好|不在了|想念|很想[他她]|忍'
  ].join('|'));
  // 她說的：心疼、緊急。光憑這些字就看得出她在關心
  var SHE_CARES = new RegExp('不好受|難受|很不舒服|不舒服(?:齁|吼|厚)|不大舒服|難過|傷心|心疼|很悶|悶吼|討厭[欸耶]|辛苦|不容易|很累|好累|太累|累人|累吧|累[齁厚吼]|難怪會?(?:腳|累|忙|痠|酸|痛)|孤單|無助|委屈|很?煩惱|心煩|很煩|心空空|捨不得|很嚴重|很冒險|急診|急救|119|救護車|' +
    '忍著|不能等|不要再等|受不了|勉強自己|責怪自己|沒路用|沒有用|沒價值|擔心[你妳]|[你妳]的?擔心|很擔心|有點擔心|好痛|很痛|痛到|頭暈暈|感冒了|很難入[眠睡]|怎麼會(?:突然)?這樣想|讓人擔心|抱歉|對不起');
  // 她說的：安撫、追問。他剛講了難過的事才算，平常聊天說「慢慢講」「陪你」是普通的臉
  var SHE_SOOTHES = new RegExp('我懂|我也懂|懂你|懂妳|在聽|聽著|會聽|慢慢|不急|陪著?[你妳]|還好嗎|沒關係|沒要緊|不舒服|痛|疼|痠|暈|喘|吐|發燒|睡不(?:著|好|飽)|熱醒|失眠|累|壓力|休息|看醫生|就醫|嚴重|不要勉強|別勉強|擔心|放鬆|感受|幫[得你妳上]|多說一點|跟我(?:說|聊|多)');
  // 問句和假設：「有沒有不舒服？」「如果會痛」只是在問，不是已經在心疼
  var JUST_ASKING = /(?:有沒有|是不是|會不會|如果|萬一|要是|比較容易|通常|只要|除了)[^。？！]*/g;
  // 她說的：真的替他高興、被逗笑、熱情打招呼
  var SHE_IS_GLAD = new RegExp('恭喜|太好了|好開心|很開心|真開心|也開心|這麼開心|好高興|很高興|真高興|開心吧|高興吧|喜事|哈哈|呵呵|真有趣|很有趣|好有趣|有趣的問題|好可愛|真可愛|好厲害|真厲害|太厲害|很厲害|太棒|很棒|好棒|真棒|這麼巧|好巧|' +
    '成就感|很有精神|很不錯(?:欸|耶|喔)|有創意|心情愉快|真好|很好(?:欸|耶|喔|捏)|好漂亮|真漂亮|很漂亮|這麼漂亮|開得漂亮|好喜歡|早安|午安|下午好|晚上好|[你妳]好(?:啊|呀|喔)|猜不到');

  function blank(text, not) { return text.replace(not, function (m) { return Array(m.length + 1).join('　'); }); }   // 蓋掉但不縮短，字的位置才不會跑掉
  function find(re, not, text) { return blank(text, not).search(re); }

  // 她的一句話該是什麼臉；upset＝他剛剛講的是難過的事。回傳 [表情, 第幾個字講到]
  function read(text, upset) {
    var care = find(SHE_CARES, NOT_CARE, upset ? text : blank(text, JUST_ASKING));
    if (care < 0 && upset) care = find(SHE_SOOTHES, NOT_CARE, text);
    if (care >= 0) return ['care', care];
    var glad = upset ? -1 : find(SHE_IS_GLAD, NOT_GLAD, blank(text, JUST_ASKING));
    return glad >= 0 ? ['glad', glad] : [null, 0];
  }
  // 笑到肚子痛、已經好轉：整句都不算難過
  var FINE_NOW = /笑死|好好笑|這麼好笑|好多了|好很多|比較(?:順|好了)|沒那麼|好得要命|看了真的會/;
  function hurts(text) { return !FINE_NOW.test(text) && find(HE_HURTS, NOT_CARE, text) >= 0; }

  // 一通電話的表情表。時間都是播放時鐘（秒）；字幕比聲音早到，所以先記下「幾點換什麼臉」，播到了才換。
  function Feeling() { this.clear(); }
  Feeling.GLAD_FOR = 1.4;     // 笑一下就好，一直瞇著眼會假
  Feeling.CARE_STAYS = 6;     // 講完之後她沒動靜、他也沒開口，最多再關心這麼久

  Feeling.prototype.clear = function () { this.marks = []; this.his = ''; this.upset = false; this._line = ''; this._first = true; this._hisTurn = false; };

  // 他講的話。真通話量到：整句一次到，比她出聲早約 0.2 秒——所以她是帶著關心的臉開口，不是講到一半才換
  Feeling.prototype.him = function (text, now) {
    if (!this._hisTurn) { this._hisTurn = true; this.his = ''; this.upset = false; this._line = ''; this._first = true; }
    this.his = (this.his + text).slice(-200);
    if (hurts(this.his)) { if (!this.upset) this._mark(now, 'care'); this.upset = true; }
    else if (this.his.length >= 8) this._mark(now, null);
  };

  // 她講的話。when(第幾成)＝這一段字幕講到那裡是播放時鐘的幾點
  Feeling.prototype.her = function (text, when) {
    this._hisTurn = false;
    var parts = text.match(/[^。？！?!\n]+[。？！?!\n]*|[。？！?!\n]+/g) || [], at = 0;
    for (var i = 0; i < parts.length; i++) {
      var s = parts[i], before = this._line.length;
      if (!before) { this._from = when(at / text.length); this._face = null; }
      this._line += s;
      if (!this._face) {
        var r = read(this._line, this.upset);
        if (r[0]) { this._face = r[0]; this._mark(when((at + Math.max(0, r[1] - before)) / text.length), r[0]); }
      }
      at += s.length;
      if (/[。？！?!\n]$/.test(s)) {   // 一句講完：這句沒有要關心的，眉頭就在這句開頭放下（他剛難過的第一句除外）
        if (!this._face && !(this.upset && this._first)) this._mark(this._from, null);
        this._line = ''; this._first = false;
      }
    }
  };
  Feeling.prototype.endTurn = function () { this._line = ''; };

  Feeling.prototype._mark = function (t, face) {
    var last = this.marks[this.marks.length - 1];
    if (last && t < last.t) t = last.t;
    if (!face && last && last.face === 'glad') return;   // 笑會自己收
    if ((last ? last.face : null) === face && face !== 'glad') return;
    this.marks.push({ t: t, face: face });
    if (this.marks.length > 60) this.marks.splice(0, 30);
  };

  // 播放時鐘 t 那一刻的臉：'care'／'glad'／null；talking＝她還在講
  Feeling.prototype.at = function (t, talking) {
    var M = this.marks, i = M.length - 1;
    while (i >= 0 && M[i].t > t) i--;
    if (i < 0) return null;
    var m = M[i];
    if (m.face === 'glad') return t - m.t < Feeling.GLAD_FOR ? 'glad' : null;
    if (m.face !== 'care') return null;
    if (talking || !(m.idle >= 0)) { m.idle = t; }
    return t - m.idle < Feeling.CARE_STAYS ? 'care' : null;
  };

  g.MuneaFeeling = Feeling;
  g.MuneaFeelingRules = { read: read, hurts: hurts };
})(typeof window !== 'undefined' ? window : globalThis);
