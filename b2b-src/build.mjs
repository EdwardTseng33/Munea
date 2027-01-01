#!/usr/bin/env node
/**
 * 沐寧 B2B 合作頁 · 四語系靜態頁產生器
 * ------------------------------------------------------------------
 * 一份版型（b2b-src/index.html）＋ 四份文案表（b2b-src/i18n/*.json）
 *   →  產出 munea-b2b/index.html（中）、/en/、/ja/、/es/
 *
 * 跟官網（site-src/build.mjs）同一套做法，理由也一樣：
 *   四個真網址＋hreflang 互指，四個語系才各自被搜尋引擎看得到；
 *   靠 JS 當場切換的話，Google 永遠只收錄中文那一份。
 *
 * 原料放在 munea-b2b 外面：那個資料夾整包會被 Vercel 發佈出去。
 *
 * 用法：npm run b2b:build（＝ node b2b-src/build.mjs）
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = dirname(fileURLToPath(import.meta.url));
const OUT = join(SRC, '..', 'munea-b2b');

const config = JSON.parse(readFileSync(join(SRC, 'config.json'), 'utf8'));
const template = readFileSync(join(SRC, 'index.html'), 'utf8');

/* 中文字型只有中文頁需要，一套就好幾百 KB，所以字型跟著語系給（跟官網同一套字）。 */
const fontLink = (families) =>
  `<link href="https://fonts.googleapis.com/css2?${families}&display=swap" rel="stylesheet">`;
const FONT_TC = 'family=Noto+Sans+TC:wght@400;500;700&family=Poppins:wght@700';
const FONT_LATIN = 'family=Noto+Sans:wght@400;500;700&family=Poppins:wght@700';
const FONT_JA = 'family=Noto+Sans+JP:wght@400;500;700&family=Poppins:wght@700';

/* 跟官網共用的檔案：正本在 app-site，這裡只複製。--check 會比對兩邊有沒有走樣 */
const SITE_APP = join(SRC, '..', 'app-site');
const SHARED = [
  'site.css', 'site.js', 'face.js', 'assets/apple-touch-icon.png', 'assets/og-image.jpg',
  ...['body.webp', 'eyes-closed.webp', 'mouth-half.webp', 'mouth-open.webp', 'mask.png'].map((f) => `assets/face/ningning/${f}`),
  ...['zh', 'en', 'ja', 'es'].map((l) => `assets/voice/ningning-${l}.m4a`),
];
const voice = JSON.parse(readFileSync(join(SRC, '..', 'site-src', 'voice.json'), 'utf8'));
const inJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
/** 「第一行|第二行」→ 一行一個 <span>，捲動時一行一行換 */
const lines = (t) => t.split('|').map((x) => `<span><i>${x}</i></span>`).join('');

/** 語系設定：dir = 產出的資料夾（中文放根目錄） */
const LOCALES = [
  { code: 'zh', dir: '', htmlLang: 'zh-Hant', hreflang: 'zh-Hant', ogLocale: 'zh_TW', fonts: FONT_TC },
  { code: 'en', dir: 'en', htmlLang: 'en', hreflang: 'en', ogLocale: 'en_US', fonts: FONT_LATIN },
  { code: 'ja', dir: 'ja', htmlLang: 'ja', hreflang: 'ja', ogLocale: 'ja_JP', fonts: FONT_JA },
  { code: 'es', dir: 'es', htmlLang: 'es', hreflang: 'es', ogLocale: 'es_ES', fonts: FONT_LATIN },
];

const SITE = config.siteUrl.replace(/\/$/, '');
// 對外網址一律不帶尾斜線（canonical / hreflang / sitemap / 語言選單都用同一個寫法），
// 免得同一頁被搜尋引擎當成兩個網址。
const urlFor = (dir) => (dir ? `${SITE}/${dir}` : `${SITE}/`);

/** hreflang 互指（x-default 指中文版） */
function hreflangBlock() {
  const rows = LOCALES.map(
    (l) => `<link rel="alternate" hreflang="${l.hreflang}" href="${urlFor(l.dir)}">`
  );
  rows.push(`<link rel="alternate" hreflang="x-default" href="${urlFor('')}">`);
  return rows.join('\n');
}

/** 語言選單：真連結，目前語系標出來 */
function langMenu(active) {
  return LOCALES.map((l) =>
    `<a class="lang-opt" hreflang="${l.hreflang}"${l.code === active ? ' aria-current="true"' : ''} href="${urlFor(l.dir)}">${config.langLabels[l.code].native}</a>`
  ).join('\n          ');
}

/** og:locale:alternate —— 告訴社群平台這頁還有哪些語言 */
function ogAlternates(active) {
  return LOCALES.filter((l) => l.code !== active)
    .map((l) => `<meta property="og:locale:alternate" content="${l.ogLocale}">`)
    .join('\n');
}

/** 把 {{key}} 換成該語系的字。找不到的 key 一律報錯，不靜默漏字。 */
function render(tpl, dict, localeCode) {
  const missing = new Set();
  const out = tpl.replace(/\{\{(lines:)?([a-zA-Z0-9_.]+)\}\}/g, (_, split, key) => {
    if (Object.prototype.hasOwnProperty.call(dict, key)) return split ? lines(dict[key]) : dict[key];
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

// --check：不寫檔，只比對 munea-b2b 的成品跟原稿一不一致（2026-12-20：只改成品沒改原稿，下次產生就被蓋回去）
const CHECK = process.argv.includes('--check');
const stale = [];
const norm = (t) => t.replace(/\r\n/g, '\n');
function emit(file, text) {
  if (!CHECK) return writeFileSync(file, text, 'utf8');
  if (!existsSync(file) || norm(readFileSync(file, 'utf8')) !== norm(text)) stale.push(file);
}

let built = 0;
for (const l of LOCALES) {
  const dict = JSON.parse(readFileSync(join(SRC, 'i18n', `${l.code}.json`), 'utf8'));

  // 頁面 JS 要用到的字，整包丟成一個 JS 物件（JSON.stringify 會把引號跳脫好，
  // 西班牙文的 ¿ ' 這種字元不會把程式碼弄壞）
  const jsDict = {};
  for (const [k, v] of Object.entries(dict)) {
    if (k.startsWith('js.')) jsDict[k.slice(3)] = v;
  }

  const vars = {
    ...dict,
    'meta.htmlLang': l.htmlLang,
    'meta.langCode': l.code,
    'meta.fonts': fontLink(l.fonts),
    'meta.canonical': urlFor(l.dir),
    'meta.ogLocale': l.ogLocale,
    'meta.ogAlternates': ogAlternates(l.code),
    'meta.hreflang': hreflangBlock(),
    'meta.langMenu': langMenu(l.code),
    'meta.langCurrent': config.langLabels[l.code].short,
    'meta.siteUrl': SITE,
    'meta.v': config.assetVersion,
    'meta.year': config.year,
    'meta.mail': config.contactEmail,
    'meta.appSite': `${config.appSite}/${l.dir}`,
    'meta.legalPrivacy': l.dir ? `${config.appSite}/legal/${l.dir}/privacy.html` : `${config.appSite}/privacy`,
    'meta.legalTerms': l.dir ? `${config.appSite}/legal/${l.dir}/terms.html` : `${config.appSite}/terms`,
    'meta.pageData': inJson({ lang: l.code, form: jsDict, voice: { src: `/assets/voice/ningning-${l.code}.m4a`, ...voice.ningning[l.code] } }),
    // 「下載 App 直接試用」：中文走台灣商店，其他語系交給 App Store 依地區導向
    'meta.appStoreUrl': l.code === 'zh' ? config.appStoreUrl : config.appStoreUrlIntl,
  };

  const html = render(template, vars, l.code);
  const dir = l.dir ? join(OUT, l.dir) : OUT;
  mkdirSync(dir, { recursive: true });
  emit(join(dir, 'index.html'), html, 'utf8');
  console.log(`  ✓ ${l.dir ? `/${l.dir}` : '/'}  ${(html.length / 1024).toFixed(0)}KB  (${l.htmlLang})`);
  built++;
}

for (const f of SHARED) {
  const from = readFileSync(join(SITE_APP, f)), to = join(OUT, f);
  if (CHECK) { if (!existsSync(to) || norm(readFileSync(to, 'latin1')) !== norm(from.toString('latin1'))) stale.push(to); continue; }
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, from);
}

/* ── sitemap：四個語系全列，每筆帶 hreflang 互指 ── */
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${LOCALES.map(
  (l) => `  <url>
    <loc>${urlFor(l.dir)}</loc>
${LOCALES.map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${urlFor(a.dir)}"/>`).join('\n')}
    <xhtml:link rel="alternate" hreflang="x-default" href="${urlFor('')}"/>
    <changefreq>weekly</changefreq><priority>1.0</priority>
  </url>`
).join('\n')}
</urlset>
`;
emit(join(OUT, 'sitemap.xml'), sitemap, 'utf8');

emit(
  join(OUT, 'robots.txt'),
  `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`,
  'utf8'
);

console.log(`  ✓ sitemap.xml + robots.txt（${LOCALES.length} 語系）`);

/* ── 保險絲：產出的頁面不該還留著沒換掉的 {{ }} ── */
let leftoverFound = false;
for (const l of LOCALES) {
  const p = join(l.dir ? join(OUT, l.dir) : OUT, 'index.html');
  const leftover = readFileSync(p, 'utf8').match(/\{\{[^}]+\}\}/g);
  if (leftover) {
    console.error(`✗ ${p} 還有沒換掉的標記：${leftover.slice(0, 5).join(', ')}`);
    leftoverFound = true;
  }
}
if (leftoverFound) process.exitCode = 1;
else console.log(`\n完成：${built} 個語系，四個真網址（/ · /en · /ja · /es）\n`);

if (CHECK) {
  if (stale.length) {
    console.error(`⛔ ${stale.length} 頁成品跟原稿不一致。要改 B2B 網站請改 b2b-src/，再跑 npm run b2b:build：\n  ` + stale.join('\n  '));
    process.exit(1);
  }
  console.log('✅ B2B 網站成品跟原稿一致');
}
