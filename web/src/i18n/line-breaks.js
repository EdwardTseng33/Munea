/* 中日文在標點後換行——補 iPhone 的缺（2026-12-20 iPhone 模擬器抓到）

   設計規範要求說明字在標點處換行、不把詞切開，樣式用的是 word-break: keep-all。
   電腦與安卓的瀏覽器會在「，。、」後面換行；iPhone 的只認空格，整句變成一條拆不開的字，
   最後硬切——同意單出現一行用「、」「，」開頭，方案頁把「Pro，」擠到下一行。

   做法：開機時先量這支手機會不會在標點後換行。不會 → 在標點後面插一個
   「這裡可以換行」的記號（<wbr>）。記號不是字，textContent 不變。
   上引號、左括號前面也要插，而且每一支 iPhone 都要（2026-12-21 模擬器抓到）：
   最新的系統會在標點後換行了，但還是會讓上引號自己掛在行尾。
   電腦與安卓兩件事都做對，這支檔案什麼都不做。

   不要改成「用 <span> 把上引號跟後一個字綁在一起」：那樣能修得更乾淨，但 App 有幾處換字時
   只清掉純文字（setElementOwnText 等），綁住的字會留下來，變成一句話多出兩個字。 */

const MARK_CLASS = 'lb';
const PUNCTUATION = '\uFF0C\u3002\u3001\uFF1B\uFF1A\uFF01\uFF1F\u300D\uFF09';
const AFTER_PUNCTUATION = new RegExp(`([${PUNCTUATION}])(?=[^\\s${PUNCTUATION}])`, 'g');
// 不用「往前看」的寫法（?<=）：舊 iPhone 讀不懂，整支程式會載不進來
const OPENING = '\u300C\u300E\uFF08';
const BEFORE_OPENING = new RegExp(`([^\\s\\u0000${OPENING}])([${OPENING}])`, 'g');
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'OPTION', 'TITLE']);
let active = false;
let markAfterPunctuation = false;

function breaksAfterPunctuation() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;left:0;top:0;width:48px;margin:0;padding:0;border:0;'
    + 'font:16px/20px sans-serif;letter-spacing:0;white-space:normal;word-break:keep-all;overflow-wrap:normal';
  probe.textContent = '\u4E00\u4E00\uFF0C\u4E00\u4E00';
  document.body.appendChild(probe);
  const twoLines = probe.offsetHeight > 30;
  probe.remove();
  return twoLines;
}

// 這個樣式只有 iPhone／iPad 認得
function isAppleTouch() {
  return !!(window.CSS && CSS.supports && CSS.supports('-webkit-touch-callout', 'none'));
}

function markTextNode(node) {
  const parent = node.parentElement;
  if (!parent || SKIP_TAGS.has(parent.tagName) || parent.isContentEditable) return;
  const text = markAfterPunctuation ? node.nodeValue.replace(AFTER_PUNCTUATION, '$1\u0000') : node.nodeValue;
  const parts = text.replace(BEFORE_OPENING, '$1\u0000$2').split('\u0000');
  if (parts.length < 2) return;
  const style = getComputedStyle(parent);
  // 並排版面（flex／grid）裡的記號會自己變成一格，把一句話拆成好幾欄，所以跳過
  if (style.wordBreak !== 'keep-all' || /flex|grid/.test(style.display)) return;
  const rest = document.createDocumentFragment();
  parts.slice(1).forEach((part) => {
    const mark = document.createElement('wbr');
    mark.className = MARK_CLASS;
    rest.append(mark, part);
  });
  parent.insertBefore(rest, node.nextSibling);
  node.nodeValue = parts[0];
}

export function markLineBreaks(root) {
  if (!root) return;
  if (root.nodeType === Node.TEXT_NODE) { markTextNode(root); return; }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach(markTextNode);
}

// 整句比對的舊翻譯要看到完整的句子：翻譯前先收回記號，翻完再補
export function withoutLineBreakMarks(work) {
  if (active) {
    document.querySelectorAll(`wbr.${MARK_CLASS}`).forEach((mark) => {
      const parent = mark.parentNode;
      mark.remove();
      parent.normalize();
    });
  }
  try { work(); } finally { if (active) markLineBreaks(document.body); }
}

export function startLineBreakMarks({ force = false } = {}) {
  if (active || !document.body) return active;
  markAfterPunctuation = force || !breaksAfterPunctuation();
  if (!markAfterPunctuation && !isAppleTouch()) return active;
  active = true;
  markLineBreaks(document.body);
  new MutationObserver((records) => {
    records.forEach((record) => record.addedNodes.forEach((node) => { if (node.isConnected) markLineBreaks(node); }));
  }).observe(document.body, { childList: true, subtree: true });
  return active;
}
