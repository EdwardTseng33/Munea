#!/usr/bin/env node
/* 外來文字畫到畫面上一定要先跳脫（2026-12-02，全 App 跳脫一輪）
 *
 * 家人暱稱、活動標題與地點、投票選項、獎品名稱、看診標題、AI 逐字稿、後端整理的一句話……
 * 這些字不是我們寫的：有的是別的家人輸入後同步到全家手機，有的是後端或 AI 產生的。
 * 以前有 26 處把它們直接接進 innerHTML（或 HTML 屬性）。這支守門三件事：
 *   1) 跳脫函式本身五個字元都處理
 *   2) 字幕（AI 逐字稿）實際跑一次，標籤不會變成真的元素
 *   3) 那 26 處的「沒跳脫寫法」不准再出現，跳脫後的寫法要在
 * 家人名單三處另有 scripts/test-family-names-escaped.js。
 */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const app = fs.readFileSync('web/src/app.js', 'utf8');

// ---- 1) 跳脫函式 ----
const escSource = (app.match(/function muneaEscapeHtml\(raw\) \{[\s\S]*?\n\}/) || [])[0];
assert.ok(escSource, '找不到 muneaEscapeHtml()');
const sandbox = {};
vm.runInNewContext(`${escSource}; this.esc = muneaEscapeHtml;`, sandbox);
assert.strictEqual(sandbox.esc(`<img src=x onerror="a('b')">&`), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
assert.strictEqual(sandbox.esc(null), '');
assert.strictEqual(sandbox.esc(12), '12');

// ---- 1b) 顯示守門不能把正常的長句當雜訊 ----
// 英文只有 26 個字母，句子一長「不重複的字」比例一定低；以前英文超過約 60 個字母的家人帶話整則不顯示（2026-12-19）。
const cleanSource = (app.match(/function muneaIsCleanDisplayText\(raw, maxLength = 160\) \{[\s\S]*?\n\}/) || [])[0];
assert.ok(cleanSource, '找不到 muneaIsCleanDisplayText()');
const cleanBox = { muneaLocale: () => 'en' };
vm.runInNewContext(`${cleanSource}; this.clean = muneaIsCleanDisplayText;`, cleanBox);
[
  'It gets cold tonight, take a coat. The pills are in the second drawer in the living room. I will be there Saturday at ten.',
  '夜は冷えるから上着を持ってね。薬はリビングの二段目の引き出しです。土曜の朝十時に着きます。想吃什麼先說。',
  '晚上降溫，出門記得帶外套。藥放在客廳第二個抽屜，睡前那顆不要忘記了，我週六早上十點到。',
].forEach((text) => assert.strictEqual(cleanBox.clean(text), true, `正常的家人帶話被當成雜訊：${text.slice(0, 20)}`));
['哈哈哈哈哈哈哈哈', 'lalalalalalalalalalalalalalalalalalalalalalala', '<b>x</b>', 'javascript:alert(1)'].forEach((text) => assert.strictEqual(cleanBox.clean(text), false, `雜訊或標籤不該放行：${text}`));
assert.strictEqual(cleanBox.clean('a long but ordinary family message. '.repeat(6), 240), true, '家人帶話上限要跟伺服器一樣 240 字');

// ---- 2) 字幕實際跑一次 ----
const capSource = (app.match(/function setCaption\(text, hint\) \{[\s\S]*?\n\}/) || [])[0];
assert.ok(capSource, '找不到 setCaption()');
const box = { innerHTML: '', classList: { toggle() {} } };
const capBox = { captionsOn: true, renderChatSay() {}, document: { querySelector: () => box, getElementById: () => null, createElement: () => box } };
vm.runInNewContext(`${escSource}; ${capSource}; setCaption('<img src=x onerror=alert(1)>', '<b>粗體</b>');`, capBox);
assert.ok(!/<img/i.test(box.innerHTML) && !/<b>/.test(box.innerHTML), '字幕：逐字稿或提示裡的標籤變成了真的元素');
assert.ok(box.innerHTML.includes('&lt;img') && box.innerHTML.includes('<small>&lt;b&gt;粗體&lt;/b&gt;</small>'), '字幕：文字要原樣顯示（跳脫後）');

// ---- 3) 22 處：沒跳脫的寫法不准回來 ----
const RAW_FORMS = [
  ["box.innerHTML = text + (hint ?", '字幕（AI 逐字稿）'],
  ["'<p class=\"bc-h\">' + slide.title", '首頁寧寧卡標題'],
  ["'<p class=\"bc-p\">' + slide.body", '首頁寧寧卡內文'],
  ["'<div class=\"feed-item\"><p>' + row.text", '家人動態原文'],
  ["'<span>' + (typeof c.t === 'function' ? c.t() : c.t) + '</span>'", '心情日詳情的一句話'],
  ["'健康數據就會出現在這裡', { name: p ||", '家人頁空狀態的暱稱'],
  ["{ day: famDayLabel(rv) }", '家人個人頁的更新日'],
  ["'等{name}連上沐寧，這裡就會長出他的真數據', { name })", '家人圖表空狀態的暱稱'],
  ["'\">' + avInit + '</span></span>'", '排名的頭像首字'],
  ["'<b>' + actDisplayName(r2[0]) + '</b>'", '排名的暱稱'],
  ["'<b>' + act.title + '</b>'", '揪一攤的標題'],
  ["'</b>' + (act.place ? ' · ' + act.place : '')", '揪一攤的地點'],
  ["'<br>' + act.dateLabel : ''", '揪一攤的日期'],
  ["'<b>' + act.dateLabel + '</b>'", '揪一攤的日期（新寫法）'],
  ["'<span>' + act.place + '</span>'", '揪一攤的地點（新寫法）'],
  [".map(actDisplayName).join(", '名單直接接成一句'],
  ["{due}結算。', { due: act.dueLabel ||", '一起運動的截止標籤'],
  ["'<span class=\"qc-days\">' + chip + '</span>'", '活動卡片的標籤'],
  ["'<div class=\"qc-goal\">' + goal + '</div>'", '活動卡片的主文'],
  ["'<div class=\"qc-num\">' + note + '</div>'", '活動卡片的說明'],
  ["prize: r })", '小獎勵名稱'],
  ["{ owner: act.owner || muneaT('common.you'", '獎品提供人'],
  ["'<div class=\"ad-title\">' + title + '</div>'", '活動詳情標題'],
  ["'<span class=\"ad-chip\">' + chip + '</span>'", '活動詳情標籤'],
  ["names: (act.names || []).join(", '問答等待句的名單'],
  ["data-o=\"' + o + '\"", '投票選項（屬性）'],
  ["{ giver })", '領獎句的發起人'],
  ["{ winner: actDisplayName(only.name) }", '得獎卡的得獎人'],
  ["{ owner: muneaSafeDisplayText(act.owner, '') }", '等開獎的發起人'],
  ["+ '</b><span>' + (v.label || '') + '</span>'", '看診清單的日期'],
  ["data-id=\"' + v.id + '\"", '看診清單的編號（屬性）'],
  ["data-id=\"' + m.personId + '\"", '緊急聯絡人的編號（屬性）'],
  ["'<span class=\"sp-name\">' + m.name + '</span>'", '緊急聯絡人的名字'],
  ["'\">' + item.opts[k] + '</button>'", '問答選項'],
  ["都答完就看排名', { companion: cname(), names: st.act.names.join(", '問答結束句的名單'],
  // 2026-12-02 瀏覽器實測（塞帶標籤的假活動逐張打開）又抓到的四處：截止／開獎時間
  ["{ when: act.dueLabel || drawWhen(act) }", '投票區的截止時間'],
  ["{ when: drawWhen(act) }) + '</div>'", '抽獎區的開獎／截止時間'],
  ["{ when: drawWhen(act) }) + '</small>'", '抽獎號碼卡的開獎時間'],
];
const back = RAW_FORMS.filter(([raw]) => app.includes(raw));
assert.deepStrictEqual(back.map(([, label]) => label), [], '這些地方又把外來文字直接接進畫面了');

const ESCAPED_FORMS = [
  'box.innerHTML = muneaEscapeHtml(text) +',
  "<p class=\"bc-h\">' + esc(slide.title) + '</p>'",   // 首頁寧寧卡：看診標題、藥名、他的稱呼都會進這裡
  "esc(slide.body).replace(",
  "bc-msg-t\">' + esc(slide.text) + '</span></div>'",   // 家人帶話原文
  "<div class=\"feed-item\"><p>' + muneaEscapeHtml(row.text) + '</p>'",   // 家人頁的家人動態
  "muneaEscapeHtml(typeof c.t === 'function' ? c.t() : c.t)",
  '{ day: muneaEscapeHtml(famDayLabel(rv)) }',
  "' · ' + muneaEscapeHtml(famDayLabel(rv))",   // 家人方塊的「· 昨天」
  "muneaEscapeHtml(state.email).replace('@', '<wbr>@')",   // 設定頁的信箱
  "<b>' + muneaEscapeHtml(act.dateLabel) + '</b>'",   // 揪一攤的日期（2026-12-20 起詳情卡只寫日期和地點，標題在上面寫過了）
  "<span>' + muneaEscapeHtml(act.place) + '</span>'",   // 揪一攤的地點
  "<div class=\"ad-title\">' + muneaEscapeHtml(title) + '</div>'",   // 活動詳情的標題
  "muneaEscapeHtml(chip) + '</span></div>'",
  "muneaEscapeHtml(actTitle(act)) + '</b><span>' + muneaEscapeHtml(actResultLine(act))",   // 已結束的活動那一列：標題與結果
  "data-o=\"' + muneaEscapeHtml(o) + '\"",
  "data-id=\"' + muneaEscapeHtml(v.id) + '\"",
  "data-id=\"' + muneaEscapeHtml(m.personId) + '\"",
  "<span class=\"sp-name\">' + muneaEscapeHtml(m.name) + '</span>'",
  'muneaEscapeHtml(item.opts[k])',
  'left.map(n => muneaEscapeHtml(n)).join(',
];
for (const form of ESCAPED_FORMS) {
  assert.ok(app.includes(form), `找不到跳脫後的寫法（被改掉了？）：${form}`);
}

// 翻譯函式不會幫忙跳脫：帶 {名字} 參數又整句進 innerHTML 的，要在代入前跳脫——這裡釘住這個事實，
// 哪天翻譯函式改成自動跳脫，這條會紅，提醒把上面改成不重複跳脫。
const runtime = fs.readFileSync('web/src/i18n/catalog-runtime.js', 'utf8');
assert.ok(/String\(values\[name\]\)/.test(runtime), '翻譯函式的代入方式變了：重新確認要不要在呼叫端跳脫');

// 2026-12-20：家庭活動跟家人同步。畫面自己算的東西（排名、狀態、進度）不准掛回 act——別人的資料裡先放好同名欄位就會直接畫進來；
// 答對幾題、共幾題也是家人傳來的值，進畫面前要轉成數字。
{
  const source = app;
  if (/\bact\._(?:rankHtml|stateTag|pct)\b/.test(source)) throw new Error('活動卡的暫存內容不可以掛在會同步的 act 上');
  if (!/activity\.rankCorrectCount'[^\n]*count: Number\(r2\[1\]\) \|\| 0/.test(source)) throw new Error('排名的答對題數要先轉成數字');
  for (const key of ['activity.quizWaitDetail', 'activity.quizReadyDetail']) {
    const line = source.split('\n').find(row => row.includes(key) && row.includes('innerHTML'));
    if (!line || /(?:total|count): act\.q\b/.test(line)) throw new Error(key + ' 的題數要先轉成數字');
  }
}
console.log(`App HTML escaping guard PASS：${RAW_FORMS.length} 種沒跳脫寫法都不在、字幕實跑不會長出元素`);
