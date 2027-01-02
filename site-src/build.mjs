#!/usr/bin/env node
/**
 * 沐寧官網 · 四語系靜態頁產生器
 * ------------------------------------------------------------------
 * 一份版型（site-src/index.html）＋ 四份文案表（site-src/i18n/*.json）
 *   →  產出 app-site/index.html（中）、/en/、/ja/、/es/
 *
 * 為什麼原料放在 app-site 外面：app-site 整個資料夾都會被發佈到網路上。
 * 版型與文案表放進去，就算設了排除規則也可能哪天被繞過；放外面＝結構上不可能外流。
 *
 * 為什麼要產生成四個網址、而不是用 JS 當場切換：
 *   Google 只會收錄它「看得到的那一份」。舊做法把英文藏在標籤屬性裡、
 *   靠瀏覽器切換，搜尋引擎永遠只看到中文版 —— 英日西做了也沒人搜得到。
 *   四個真網址＋hreflang 互指，四個語系才各自有搜尋價值。
 *
 * 用法：node site-src/build.mjs
 *      node site-src/build.mjs --check   # 不寫檔，只比對：app-site 的成品跟原稿不一致就失敗
 *        （2026-12-20：有人只改成品沒改原稿，發佈時被原稿蓋回舊文字）
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { loadGuides, esc } from './guides.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = dirname(fileURLToPath(import.meta.url));
const OUT = join(SRC, '..', 'app-site');

const config = JSON.parse(readFileSync(join(SRC, 'config.json'), 'utf8'));

/** 要產生的頁面。slug＝語系資料夾底下的子路徑；網址一律不帶尾斜線（/pricing、/en/pricing）。
 *  2026-12-23 首頁只留「她陪媽媽過一天」，功能、價格、常見問題各自一頁（Edward：不要過度飽滿、內容雜訊太多）。
 *  「給照護機構」短頁：2026-11-05 Edward 拍板官網與 B2B 分開，官網只開一頁介紹機構方案。
 *  color＝該頁底色（也給手機瀏覽器的網址列用）。 */
const PAGES = [
  { id: 'home', template: 'index.html', slug: '', color: '#BADDD6', title: 'page.title', desc: 'page.description', ogTitle: 'og.title', ogDesc: 'og.description', priority: '1.0' },
  { id: 'features', template: 'features.html', slug: 'features', color: '#BADDD6', title: 'featp.title', desc: 'featp.desc', priority: '0.8' },
  { id: 'pricing', template: 'pricing.html', slug: 'pricing', color: '#F8E9A8', title: 'pricep.title', desc: 'pricep.desc', priority: '0.8' },
  { id: 'faq', template: 'faq.html', slug: 'faq', color: '#E6DFF8', title: 'faqp.title', desc: 'faqp.desc', priority: '0.8' },
  { id: 'org', template: 'org.html', slug: 'for-organizations', color: '#D9E7F2', title: 'org.title', desc: 'org.description', ogTitle: 'org.ogTitle', ogDesc: 'org.ogDescription', priority: '0.7' },
];
/** 樣式與程式的版號：改了 app-site/*.css 或 *.js 就加一，回訪的人才拿得到新的 */
const ASSET_VERSION = '20';
/** 首頁自己的 home.css、home.js、face.js：分開算，改首頁時隱私、條款、客服頁不用跟著重出（檢測期間不動） */
const HOME_VERSION = '21';
/** 首頁與功能頁「聽她說話」的字幕與嘴型（tools/ningning-rig/site_voice.py 產生） */
const VOICE = JSON.parse(readFileSync(join(SRC, 'voice.json'), 'utf8'));
const MOODS = ['happy', 'pleasant', 'calm', 'low', 'anxious', 'angry'];
const inJson = (data) => JSON.stringify(data).replace(/</g, '\\u003c');
const voiceOf = (who, code) => ({ src: `/assets/voice/${who}-${code}.m4a`, ...VOICE[who][code] });
const homeData = (dict, code) => inJson({
  voice: { ningning: voiceOf('ningning', code) },
  moods: MOODS.map((m) => ({ name: dict[`mood.${m}.name`], say: dict[`mood.${m}.say`] })),
});
const voiceData = (code) => inJson({ voice: { ningning: voiceOf('ningning', code), mumu: voiceOf('mumu', code) } });

/* 2026-12-23：每頁只跟 Google 要「這一頁用到的那些字」（&text=），一個檔、約 130KB、一次到齊。
 * 之前整套中文字拆成一百多個小檔、各自到各自換，第一次來的人會看到同一句標題裡有粗有細。
 * 產生頁面時最後才知道用了哪些字，所以先放 PAGE_CHARS 佔位，寫檔前由 withFonts() 換掉。
 *
 * 同一頁的中文、英文、數字用同一套字（Edward 12/18 文字規範），所以每個語系只載一套 Noto Sans；
 * 三種粗細共用同一份可變字型檔，不會多下載。Poppins 只有標誌「Munea」那五個字用到，只要那五個字。
 * 標題一律粗黑體、不用襯線（11/20）。 */
const LOGO_FONT = 'family=Poppins:wght@700&text=Munea';
const LATIN_ONLY = 'family=Noto+Sans:wght@400;500;700';
const WITH_JP = 'family=Noto+Sans+JP:wght@400;500;700&text=PAGE_CHARS';
const WITH_TC = 'family=Noto+Sans+TC:wght@400;500;700&text=PAGE_CHARS';
const ASCII = String.fromCharCode(...Array.from({ length: 94 }, (_, i) => i + 33));
const withFonts = (html) => {
  const chars = [...new Set(html)].filter((c) => c.codePointAt(0) > 160).sort().join('');
  return html.replaceAll('PAGE_CHARS', encodeURIComponent(ASCII + chars).replace(/'/g, '%27'));
};
/* 2026-11-18：字型不擋第一次畫面（原本同步載入，慢網路下中文首頁 4.7 秒才畫出第一個字；拿掉後 2.3 秒）。
 * 先用系統字型畫出來、檔案到了整頁一起換（swap）。中日文每個字一樣寬，換字不會改變斷行、版面不跳。 */
const fontLink = (family) => {
  const urls = [
    `https://fonts.googleapis.com/css2?${LOGO_FONT}&display=swap`,
    `https://fonts.googleapis.com/css2?${family}&display=swap`,
  ];
  return (
    urls.map((u) => `<link rel="preload" as="style" href="${u}" onload="this.onload=null;this.rel='stylesheet'">`).join('\n') +
    `\n<noscript>${urls.map((u) => `<link rel="stylesheet" href="${u}">`).join('')}</noscript>`
  );
};

/** 語系設定：dir = 產出的資料夾（中文放根目錄）  */
const LOCALES = [
  { code: 'zh', dir: '', htmlLang: 'zh-Hant-TW', hreflang: 'zh-Hant', ogLocale: 'zh_TW', fonts: WITH_TC },
  { code: 'en', dir: 'en', htmlLang: 'en', hreflang: 'en', ogLocale: 'en_US', fonts: LATIN_ONLY },
  { code: 'ja', dir: 'ja', htmlLang: 'ja', hreflang: 'ja', ogLocale: 'ja_JP', fonts: WITH_JP },
  { code: 'es', dir: 'es', htmlLang: 'es', hreflang: 'es', ogLocale: 'es_ES', fonts: LATIN_ONLY },
];

const SITE = config.siteUrl.replace(/\/$/, '');
// 主機設定是 trailingSlash:false —— /en/ 會被 301 轉到 /en。
// 對外網址（canonical / hreflang / sitemap / 語言選單）一律用不帶尾斜線的那個，
// 否則 Google 收到的每個語系網址都會先吃一次轉址。
const urlFor = (dir, slug = '') => {
  const path = [dir, slug].filter(Boolean).join('/');
  return path ? `${SITE}/${path}` : `${SITE}/`;
};

/** 產生 hreflang 互指區塊（含 x-default 指向中文版） */
function hreflangBlock(slug = '') {
  const rows = LOCALES.map(
    (l) => `<link rel="alternate" hreflang="${l.hreflang}" href="${urlFor(l.dir, slug)}">`
  );
  rows.push(`<link rel="alternate" hreflang="x-default" href="${urlFor('', slug)}">`);
  return rows.join('\n');
}

/** 語言選單：目前語系標勾、其他語系連到同一頁的對應語言網址 */
function langMenu(active, slug = '', hrefFor = (l) => urlFor(l.dir, slug)) {
  return LOCALES.map((l) => {
    const label = config.langLabels[l.code];
    const cls = l.code === active ? 'lang-opt is-active' : 'lang-opt';
    const cur = l.code === active ? ' aria-current="true"' : '';
    return `<a class="${cls}"${cur} hreflang="${l.hreflang}" lang="${l.htmlLang}" href="${hrefFor(l)}">${label.native}</a>`;
  }).join('\n          ');
}

/** B2B 網站的同語系網址（B2B 也是中文在根目錄、其他語系 /en /ja /es，不帶尾斜線） */
const b2bUrlFor = (dir) => {
  const base = config.b2bUrl.replace(/\/$/, '');
  return dir ? `${base}/${dir}` : `${base}/`;
};

/** og:locale:alternate —— 告訴社群平台這頁還有哪些語言 */
/** 內頁的「沐寧首頁 › 這一頁」給搜尋引擎看，搜尋結果會顯示路徑、不只一串網址 */
function crumbLd(l, page, dict) {
  if (!page.slug) return '';
  const name = dict[`nav.${page.id}`] || dict[page.title].split(/[｜|:：]/)[0].trim();
  const items = [[dict['guide.crumbHome'] || '沐寧 Munea', urlFor(l.dir)], [name, urlFor(l.dir, page.slug)]];
  return inJson({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items.map((it, k) => ({ '@type': 'ListItem', position: k + 1, name: it[0], item: it[1] })) });
}

// 分享到臉書、LINE 時的預覽圖：中英日各一張，西文沒有自己的、用英文那張。圖換了要把日期一起改，不然那些平台會繼續用舊的快取。
const OG_IMAGE_VERSION = '20261229';
const ogImageFor = (code) => `${SITE}/assets/og-image${{ en: '-en', es: '-en', ja: '-ja' }[code] || ''}.jpg?v=${OG_IMAGE_VERSION}`;

function ogAlternates(active) {
  return LOCALES.filter((l) => l.code !== active)
    .map((l) => `<meta property="og:locale:alternate" content="${l.ogLocale}">`)
    .join('\n');
}

/** 標題分行：文案表裡用 | 分行，產出一行一個 <span><i>（首頁換幕時一行一行滑上來） */
const lines = (text) => text.split('|').map((t) => `<span><i>${t.trim()}</i></span>`).join('');

/** 把 {{key}} 換成該語系的字；{{>name}} 帶入 parts/name.html；{{lines:key}} 分行。找不到的 key 一律報錯，不靜默漏字。 */
/* 下載動線（往回滑出現頁首、電腦版 QR 碼）：首頁以外的官網頁面才掛 */
const FLOW_TAGS = '<link rel="stylesheet" href="/flow.css?v=1">\n<script src="/flow.js?v=1" defer></script>\n';

function render(tpl, dict, localeCode) {
  const missing = new Set();
  const whole = tpl.replace(/\{\{>([a-z-]+)\}\}/g, (_, name) => readFileSync(join(SRC, 'parts', `${name}.html`), 'utf8').replace(/\r\n/g, '\n'));
  const out = whole.replace(/\{\{lines:([a-zA-Z0-9_.]+)\}\}/g, (_, key) => {
    if (Object.prototype.hasOwnProperty.call(dict, key)) return lines(dict[key]);
    missing.add(key);
    return '';
  }).replace(/\{\{([a-zA-Z0-9_.]+)\}\}/g, (_, key) => {
    if (Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
    missing.add(key);
    return '';
  });
  if (missing.size) {
    throw new Error(
      `[${localeCode}] 文案表少了 ${missing.size} 個 key：\n  ` + [...missing].join('\n  ')
    );
  }
  return out;
}

/** App Store 還沒過審時，下載鍵改成「即將上架」——絕不留死連結 */
function ctaVars(dict) {
  const live = Boolean(config.appStoreUrl && config.appStoreUrl.trim());
  if (live) {
    return {
      'cta.href': config.appStoreUrl,
      'cta.tagOpen': `<a class="btn" href="${config.appStoreUrl}" target="_blank" rel="noopener"`,
      'cta.tagClose': '</a>',
      'cta.big': dict['cta.freeDownload'],
      'cta.navLabel': dict['cta.freeDownload'],
      'cta.navHref': config.appStoreUrl,
      'cta.navAttrs': ' target=\"_blank\" rel=\"noopener\"',
      'cta.state': 'live',
    };
  }
  return {
    'cta.href': '#download',
    'cta.tagOpen': '<a class="btn is-soon" href="#download"',
    'cta.tagClose': '</a>',
    'cta.big': dict['cta.comingSoonBig'],
    'cta.navLabel': dict['cta.comingSoonBig'],
    'cta.navHref': '#download',
    'cta.navAttrs': '',
    'cta.state': 'soon',
  };
}

/**
 * 常見問題 → FAQPage 結構化資料（給 Google 與 AI 搜尋讀）。
 * 問答只寫一次（文案表的 faq.1.q／faq.1.a…），頁面上看得到的字跟結構化資料逐字相同，
 * Google 規定兩邊要一致。問答一律純文字：出現 < 或 & 直接報錯，免得頁面和 JSON 兩邊對不上。
 */
function faqJsonLd(dict, localeCode, htmlLang) {
  const entities = [];
  for (let i = 1; Object.prototype.hasOwnProperty.call(dict, `faq.${i}.q`); i++) {
    const q = dict[`faq.${i}.q`];
    const a = dict[`faq.${i}.a`];
    if (!a) throw new Error(`[${localeCode}] faq.${i}.q 有問題、卻少了 faq.${i}.a`);
    for (const [k, v] of [[`faq.${i}.q`, q], [`faq.${i}.a`, a]]) {
      if (/[<>&]/.test(v)) throw new Error(`[${localeCode}] ${k} 要是純文字（不可含 < > &）`);
    }
    entities.push({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } });
  }
  if (!entities.length) throw new Error(`[${localeCode}] 文案表沒有任何 faq.N.q`);
  const data = { '@context': 'https://schema.org', '@type': 'FAQPage', inLanguage: htmlLang, mainEntity: entities };
  // 防止內容裡出現 </script> 提早關掉標籤
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

/** 常見問題的頁面 HTML（跟 faqJsonLd 同一份資料；第一題預設展開） */
function faqHtml(dict) {
  const items = [];
  for (let i = 1; Object.prototype.hasOwnProperty.call(dict, `faq.${i}.q`); i++) {
    items.push(
      `      <details class="faq-item"${i === 1 ? ' open' : ''}>\n` +
      `        <summary><span>${dict[`faq.${i}.q`]}</span><i aria-hidden="true"></i></summary>\n` +
      `        <p class="fa">${dict[`faq.${i}.a`]}</p>\n` +
      `      </details>`
    );
  }
  return items.join('\n');
}

/* ── 指南：有文章的語系才產生（西文暫無） ── */
const GUIDES = Object.fromEntries(LOCALES.map((l) => [l.code, loadGuides(SRC, l.code)]));
const hasGuides = (code) => GUIDES[code].length > 0;
const guideUrl = (l, slug = '') => urlFor(l.dir, slug ? `guide/${slug}` : 'guide');
/** 首頁「指南」區塊挑哪三篇（照搜尋字研究的優先序；沒列到就取最新三篇） */
const FEATURED = {
  zh: ['topics-to-talk-with-elderly-parents', 'iphone-medication-reminder-for-parents', 'parents-living-alone-7-things'],
  en: ['ai-companion-for-seniors', 'check-in-on-elderly-parent-living-alone', 'elliq-alternatives'],
  ja: ['mimamori-app-guide', 'ai-hanashiaite-elderly', 'talking-with-elderly-parents-far-away'],
};
function featured(code) {
  const all = GUIDES[code];
  const pick = (FEATURED[code] || []).map((s) => all.find((g) => g.slug === s)).filter(Boolean);
  for (const g of all) if (pick.length < 3 && !pick.includes(g)) pick.push(g);
  return pick.slice(0, 3);
}
/** 「50 個話題」的數字跟量詞不拆兩行 */
const titleHtml = (t) => esc(t).replace(/(\d) (?=[\u4e00-\u9fff])/g, '$1&nbsp;');
/** 首頁結尾的三篇指南（2027-01-01 Edward：原版主設計不動，在下面添一點內容，幫搜尋）。
 *  三顆圓是首頁那一天裡的藥丸、媽媽的笑臉、月亮，順序也一樣。
 *  篇名與一行說明取自文章標題的前後兩半，不另寫口號。西文還沒有指南，這段就不出現。 */
const MARK = {
  pill: '<i class="hg-pill"></i>',
  smile: '<i class="hg-smile"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.4" cy="13.6" r="1.7" fill="#F08C7E" opacity=".55"/><circle cx="18.6" cy="13.6" r="1.7" fill="#F08C7E" opacity=".55"/><circle cx="8.4" cy="10.2" r="1.4"/><circle cx="15.6" cy="10.2" r="1.4"/><path d="M8 14.2q4 3.8 8 0" fill="none" stroke="#17171A" stroke-width="1.9" stroke-linecap="round"/></svg></i>',
  moon: '<i class="hg-moon"></i>',
};
const HOME_GUIDES = {
  zh: { h: '照顧爸媽，|先看這三篇', list: [
    ['pill', 'medication-reminder-app-for-elderly', '長輩吃藥提醒 App 怎麼選', '6 個檢查點，附 4 款比較。'],
    ['smile', 'topics-to-talk-with-elderly-parents', '跟長輩聊天的 50 個話題', '聊不下去，也有方法接。'],
    ['moon', 'ai-companion-for-elderly', '老人陪伴 AI App 怎麼選', '能做的、不能做的，先問 6 件事。'],
  ] },
  en: { h: 'Caring for a parent? |Start with these', list: [
    ['pill', 'medication-reminder-apps-for-seniors', 'Medication reminder apps for seniors', 'What to look for before you install one.'],
    ['smile', 'check-in-on-elderly-parent-living-alone', 'Checking in on a parent who lives alone', 'A call rhythm, and questions that work.'],
    ['moon', 'ai-companion-for-seniors', 'AI companions for seniors', 'What they can do, and what they can’t.'],
  ] },
  ja: { h: '離れて暮らす親のこと、|まずはこの3つから', list: [
    ['pill', 'iphone-fukuyaku-reminder', 'iPhoneで親の服薬リマインダーを設定する', '標準アプリだけでできます。'],
    ['smile', 'talking-with-elderly-parents-far-away', '離れて暮らす親と、会話を増やす10のコツ', '今日の電話から試せます。'],
    ['moon', 'ai-hanashiaite-elderly', '高齢の親にAIの話し相手は向いている？', '家族が確かめたい5つのこと。'],
  ] },
};
function homeGuides(l) {
  const d = HOME_GUIDES[l.code];
  if (!d) return '';
  const rows = d.list.map(([mark, slug, name, line]) => {
    if (!GUIDES[l.code].some((g) => g.slug === slug)) throw new Error(`首頁指南：${l.code} 沒有 ${slug} 這一篇`);
    return `<li><a href="${guideUrl(l, slug)}">${MARK[mark]}<span><b>${name}</b><small>${line}</small></span></a></li>`;
  }).join('\n  ');
  return `<section class="hg" aria-labelledby="hg-h"><h2 id="hg-h">${d.h.split('|').map((x) => `<span>${x}</span>`).join('')}</h2><ul>\n  ${rows}\n</ul></section>\n`;
}
const guideCard = (l, g, dict) =>
  `        <a class="g-card" href="${guideUrl(l, g.slug)}"><b>${titleHtml(g.title)}</b><span>${esc(g.description)}</span>` +
  (dict ? `<small>${dict['guide.read'].replace('{n}', g.readingMinutes)}</small>` : '') + `</a>`;

const CHECK = process.argv.includes('--check');
const stale = [];
const norm = (t) => t.replace(/\r\n/g, '\n');
function emit(file, raw) {
  const text = withFonts(raw);
  if (!CHECK) return writeFileSync(file, text, 'utf8');
  if (!existsSync(file) || norm(readFileSync(file, 'utf8')) !== norm(text)) stale.push(file);
}

/** 中文的隱私、條款、客服是手寫頁：內文不碰，只把頁首、頁尾換成跟全站同一組 */
const DOC_PAGES = ['privacy', 'terms', 'support'];
function docChrome(vars, code) {
  for (const name of DOC_PAGES) {
    const file = join(OUT, `${name}.html`);
    const part = (p) => render(`{{>${p}}}`, { ...vars, 'meta.langMenu': '' }, code).trimEnd();
    // 語言選單在這三頁改連到同一份文件的其他語言版
    const menu = LOCALES.map((l) => {
      const cur = l.code === 'zh' ? ' aria-current="true"' : '';
      return `<a class="lang-opt"${cur} hreflang="${l.hreflang}" lang="${l.htmlLang}" href="${l.code === 'zh' ? `/${name}` : `/legal/${l.code}/${name}.html`}">${config.langLabels[l.code].native}</a>`;
    }).join('\n          ');
    const head = part('header').replace(/(<div class="lang-menu">\s*)[\s\S]*?(\s*<\/div>)/, (_, a, z) => a + menu + z);
    const src = norm(readFileSync(file, 'utf8'));
    const text = src
      .replace(/(<body>\n)[\s\S]*?(\n+<main)/, (_, a, z) => `${a}${head}${z}`)
      .replace(/<footer>[\s\S]*?(?=\n?<\/body>)/, () => part('footer'));
    if (text === src) continue;
    if (CHECK) stale.push(file); else writeFileSync(file, text, 'utf8');
  }
}

let built = 0;
for (const l of LOCALES) {
  const dict = JSON.parse(readFileSync(join(SRC, 'i18n', `${l.code}.json`), 'utf8'));

  const vars = {
    ...dict,
    'flow.tags': FLOW_TAGS,
    ...ctaVars(dict),
    // App 畫面截圖：中文用原檔名，英日各放自己語言的畫面；西文沒有自己的截圖、用英文那張（2027-01-01 前誤用中文畫面）
    'meta.shotSuffix': { en: '-en', ja: '-ja', es: '-en' }[l.code] || '',
    // 條款／隱私／客服：三語版本早就做好了（app-site/legal/{en,ja,es}/），
    // 但四個語系的頁尾一直都連到中文版。這裡讓每個語系連自己那一份。
    // 中文走 /privacy 這種乾淨網址（主機有轉址規則），其他語系直接指檔案。
    'meta.legalPrivacy': l.code === 'zh' ? '/privacy' : `/legal/${l.code}/privacy.html`,
    'meta.legalTerms': l.code === 'zh' ? '/terms' : `/legal/${l.code}/terms.html`,
    'meta.legalSupport': l.code === 'zh' ? '/support' : `/legal/${l.code}/support.html`,
    'meta.htmlLang': l.htmlLang,
    'meta.fonts': fontLink(l.fonts),
    'meta.ogLocale': l.ogLocale,
    'meta.ogAlternates': ogAlternates(l.code),
    'meta.langCurrent': config.langLabels[l.code].short,
    'meta.year': String(config.year),
    'meta.contactEmail': config.contactEmail,
    'meta.b2bUrl': config.b2bUrl,
    'meta.siteUrl': SITE,
    'meta.ogImage': ogImageFor(l.code),
    // 品牌識別資料用：把官網／App Store／粉專串成同一個品牌實體（見 index.html 的 ld+json）
    'meta.appStoreUrl': config.appStoreUrl,
    'meta.facebookUrl': config.facebookUrl,
    'meta.faqJsonLd': faqJsonLd(dict, l.code, l.htmlLang),
    'meta.faqHtml': faqHtml(dict),
    'meta.guideIndex': guideUrl(l),
    'meta.footGuide': hasGuides(l.code) ? `<a href="${guideUrl(l)}">${dict['guide.navIndex']}</a>` : '',
    'meta.v': ASSET_VERSION,
    'meta.homeV': HOME_VERSION,
    'meta.homeData': homeData(dict, l.code),
    'meta.homeGuides': homeGuides(l),
    'meta.homeGuidesCss': HOME_GUIDES[l.code] ? '<link rel="stylesheet" href="/home-guides.css?v=1">\n' : '',
    'meta.voiceData': voiceData(l.code),
    'meta.featuresUrl': urlFor(l.dir, 'features'),
    'meta.pricingUrl': urlFor(l.dir, 'pricing'),
    'meta.faqUrl': urlFor(l.dir, 'faq'),
    // 首頁／「給照護機構」頁互連用的網址（同語系）
    'meta.home': urlFor(l.dir),
    'meta.orgUrl': urlFor(l.dir, 'for-organizations'),
    'meta.b2bLocaleUrl': b2bUrlFor(l.dir),
  };
  if (l.code === 'zh') docChrome(vars, l.code);

  for (const page of PAGES) {
    const template = readFileSync(join(SRC, page.template), 'utf8');
    const html = render(template, {
      ...vars,
      // 首頁不掛下載動線（Edward 2027-01-01：首頁不要動到）
      ...(page.id === 'home' ? { 'flow.tags': '' } : {}),
      'p.title': dict[page.title],
      'p.description': dict[page.desc],
      'p.ogTitle': dict[page.ogTitle || page.title],
      'p.ogDescription': dict[page.ogDesc || page.desc],
      'p.color': page.color,
      'p.crumbLd': crumbLd(l, page, dict),
      'meta.canonical': urlFor(l.dir, page.slug),
      'meta.hreflang': hreflangBlock(page.slug),
      'meta.langMenu': langMenu(l.code, page.slug),
    }, `${l.code}/${page.id}`);
    const dir = join(l.dir ? join(OUT, l.dir) : OUT, page.slug);
    mkdirSync(dir, { recursive: true });
    emit(join(dir, 'index.html'), html, 'utf8');
    const shown = '/' + [l.dir, page.slug].filter(Boolean).join('/');
    console.log(`  ✓ ${shown}  ${(html.length / 1024).toFixed(0)}KB  (${l.htmlLang})`);
  }

  if (hasGuides(l.code)) {
    const guideLocales = LOCALES.filter((x) => hasGuides(x.code));
    const idxHreflang = [
      ...guideLocales.map((x) => `<link rel="alternate" hreflang="${x.hreflang}" href="${guideUrl(x)}">`),
      `<link rel="alternate" hreflang="x-default" href="${guideUrl(LOCALES[0])}">`,
    ].join('\n');
    const org = { '@type': 'Organization', '@id': `${SITE}/#organization`, name: '沐寧 Munea', url: `${SITE}/`, logo: `${SITE}/assets/paining-logo.png` };
    const crumbs = (items) => ({ '@type': 'BreadcrumbList', itemListElement: items.map((it, k) => ({ '@type': 'ListItem', position: k + 1, name: it[0], item: it[1] })) });
    const ld = (graph) => JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');

    for (const g of GUIDES[l.code]) {
      const canonical = guideUrl(l, g.slug);
      // 同一個主題有其他語言版（檔頭 group 相同）→ 互指 hreflang，切換語言也留在同一篇；沒有的話帶去那個語言的指南列表或首頁
      const twin = (x) => (x.code === l.code ? g : g.group && GUIDES[x.code].find((y) => y.group === g.group));
      const twins = LOCALES.filter((x) => twin(x));
      const gHreflang = twins.length > 1
        ? [...twins.map((x) => `<link rel="alternate" hreflang="${x.hreflang}" href="${guideUrl(x, twin(x).slug)}">`), `<link rel="alternate" hreflang="x-default" href="${guideUrl(twins[0], twin(twins[0]).slug)}">`].join('\n')
        : '';
      const gMenu = langMenu(l.code, '', (x) => (twin(x) ? guideUrl(x, twin(x).slug) : hasGuides(x.code) ? guideUrl(x) : urlFor(x.dir)));
      const toc = g.toc.length >= 3
        ? `<nav class="g-toc" aria-label="${dict['guide.tocTitle']}"><b>${dict['guide.tocTitle']}</b><ol>${g.toc.map((t) => `<li><a href="#${t.id}">${esc(t.text)}</a></li>`).join('')}</ol></nav>`
        : '';
      const related = g.related.length
        ? `<section class="g-related" aria-label="${dict['guide.related']}"><h2>${dict['guide.related']}</h2><div class="g-list">\n${g.related.map((s) => GUIDES[l.code].find((x) => x.slug === s)).filter(Boolean).map((x) => guideCard(l, x, dict)).join('\n')}\n</div></section>`
        : '';
      const graph = [
        org,
        {
          '@type': 'Article', '@id': `${canonical}#article`, headline: g.title, description: g.description,
          inLanguage: l.htmlLang, datePublished: g.published, dateModified: g.updated,
          author: { '@type': 'Organization', name: dict['guide.byline'], url: `${SITE}/` },
          publisher: { '@id': `${SITE}/#organization` }, mainEntityOfPage: canonical, image: ogImageFor(l.code),
        },
        crumbs([[dict['guide.crumbHome'], urlFor(l.dir)], [dict['guide.navIndex'], guideUrl(l)], [g.title, canonical]]),
      ];
      if (g.faq.length) {
        graph.push({ '@type': 'FAQPage', mainEntity: g.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a.join(' ') } })) });
      }
      const fmtDate = (d) => (l.code === 'en' ? new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }) : d.replace(/-/g, '/'));
      const html = render(readFileSync(join(SRC, 'guide.html'), 'utf8'), {
        ...vars,
        'g.title': titleHtml(g.title),
        'p.title': esc(`${g.title}｜${dict['guide.siteSuffix']}`),
        'p.description': esc(g.description),
        'p.ogTitle': esc(g.title),
        'p.ogDescription': esc(g.description),
        'p.color': '#F7F7F3',
        'meta.canonical': canonical,
        'meta.hreflang': gHreflang,
        'meta.langMenu': gMenu,
        'g.published': g.published,
        'g.updated': g.updated,
        'g.updatedText': fmtDate(g.updated),
        'g.readText': dict['guide.read'].replace('{n}', g.readingMinutes),
        'g.toc': toc,
        'g.body': g.html,
        'g.related': related,
        'g.jsonLd': ld(graph),
      }, `${l.code}/guide/${g.slug}`);
      const gdir = join(l.dir ? join(OUT, l.dir) : OUT, 'guide', g.slug);
      mkdirSync(gdir, { recursive: true });
      emit(join(gdir, 'index.html'), html, 'utf8');
    }

    const idx = render(readFileSync(join(SRC, 'guide-index.html'), 'utf8'), {
      ...vars,
      'p.title': dict['guide.indexTitle'],
      'p.description': dict['guide.indexDesc'],
      'p.ogTitle': dict['guide.indexTitle'],
      'p.ogDescription': dict['guide.indexDesc'],
      'p.color': '#F7F7F3',
      'meta.canonical': guideUrl(l),
      'meta.hreflang': idxHreflang,
      'meta.langMenu': langMenu(l.code, '', (x) => (hasGuides(x.code) ? guideUrl(x) : urlFor(x.dir))),
      // 列表順序：搜尋字研究的優先三篇在前，其他照日期
      'g.cards': [...featured(l.code), ...GUIDES[l.code].filter((g) => !featured(l.code).includes(g))].map((g) => guideCard(l, g, dict)).join('\n'),
      'g.jsonLd': ld([
        org,
        { '@type': 'CollectionPage', '@id': `${guideUrl(l)}#page`, name: dict['guide.indexH1'], description: dict['guide.indexDesc'], inLanguage: l.htmlLang, url: guideUrl(l),
          hasPart: GUIDES[l.code].map((g) => ({ '@type': 'Article', headline: g.title, url: guideUrl(l, g.slug) })) },
        crumbs([[dict['guide.crumbHome'], urlFor(l.dir)], [dict['guide.navIndex'], guideUrl(l)]]),
      ]),
    }, `${l.code}/guide`);
    const idir = join(l.dir ? join(OUT, l.dir) : OUT, 'guide');
    mkdirSync(idir, { recursive: true });
    emit(join(idir, 'index.html'), idx, 'utf8');
    console.log(`  ✓ /${[l.dir, 'guide'].filter(Boolean).join('/')}  ${GUIDES[l.code].length} 篇`);
  }
  built++;
}

/* ── sitemap：四個語系全列，每筆帶 hreflang 互指 ── */
// 法律頁的正本網址在 app.munea.net（蘋果登記的），不混進 munea.net 的網站地圖
const legalPages = [];
// 2026-11-18：solutions.html（舊定位：取藥櫃／藥師把關）已 301 轉到 /for-organizations，原檔封存在 site-src/_archive/
const extraPages = [];
// lastmod 要是真的修改日——每次產生都寫今天，Google 會判定這欄不可信而整欄忽略
const SITE_UPDATED = config.siteUpdated;
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${PAGES.flatMap((page) =>
  LOCALES.map(
    (l) => `  <url>
    <loc>${urlFor(l.dir, page.slug)}</loc>
${LOCALES.map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${urlFor(a.dir, page.slug)}"/>`).join('\n')}
    <xhtml:link rel="alternate" hreflang="x-default" href="${urlFor('', page.slug)}"/>
    <lastmod>${SITE_UPDATED}</lastmod><changefreq>monthly</changefreq><priority>${page.priority}</priority>
  </url>`
  )
).join('\n')}
${LOCALES.filter((l) => hasGuides(l.code)).map((l) => {
  const alts = LOCALES.filter((x) => hasGuides(x.code));
  const latest = GUIDES[l.code].map((g) => g.updated).sort().pop();
  return `  <url>
    <loc>${guideUrl(l)}</loc>
${alts.map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${guideUrl(a)}"/>`).join('\n')}
    <xhtml:link rel="alternate" hreflang="x-default" href="${guideUrl(alts[0])}"/>
    <lastmod>${latest}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority>
  </url>
${GUIDES[l.code].map((g) => `  <url><loc>${guideUrl(l, g.slug)}</loc><lastmod>${g.updated}</lastmod><changefreq>monthly</changefreq><priority>0.7</priority></url>`).join('\n')}`;
}).join('\n')}
${[...extraPages, ...legalPages]
  .map((p) => `  <url><loc>${SITE}/${p}</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>`)
  .join('\n')}
</urlset>
`;
emit(join(OUT, 'sitemap.xml'), sitemap, 'utf8');

console.log(`  ✓ sitemap.xml（${LOCALES.length} 語系＋指南 ${Object.values(GUIDES).reduce((n, g) => n + g.length, 0)} 篇）`);
console.log(
  `\n完成：${built} 個語系。下載鍵狀態＝${config.appStoreUrl ? 'App Store 正式連結' : '即將上架（App 尚未過審）'}\n`
);

/* ── 保險絲：產出的頁面不該還留著沒換掉的 {{ }} ── */
for (const l of LOCALES) for (const page of PAGES) {
  const p = join(l.dir ? join(OUT, l.dir) : OUT, page.slug, 'index.html');
  const leftover = readFileSync(p, 'utf8').match(/\{\{[^}]+\}\}/g);
  if (leftover) {
    console.error(`✗ ${p} 還有沒換掉的標記：${leftover.slice(0, 5).join(', ')}`);
    process.exitCode = 1;
  }
}

/* ── 保險絲：指南文章裡的站內連結必須指到真的有產生的頁面 ──
 * 2026-11-18 第二輪評分抓到英文指南寫成 /guides/en/...（實際是 /en/guide/...），4 條全 404。 */
{
  const { existsSync: exists } = await import('node:fs');
  const broken = [];
  for (const l of LOCALES) {
    for (const g of GUIDES[l.code]) {
      for (const m of g.html.matchAll(/href="(\/[^"#?]*)/g)) {
        const p = m[1].replace(/\/$/, '');
        const target = join(OUT, p);
        if (!(exists(join(target, 'index.html')) || exists(target) || exists(target + '.html'))) {
          broken.push(`${l.code}/${g.slug} → ${m[1]}`);
        }
      }
    }
  }
  if (broken.length) {
    console.error(`✗ 指南裡有 ${broken.length} 條站內連結指到不存在的頁面：\n  ` + broken.join('\n  '));
    process.exitCode = 1;
  }
}

if (CHECK) {
  if (stale.length) {
    console.error(`⛔ ${stale.length} 頁成品跟原稿不一致。要改官網請改 site-src/，再跑 npm run site:build：\n  ` + stale.join('\n  '));
    process.exit(1);
  }
  console.log('✅ 官網成品跟原稿一致');
}
