const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const appSite = path.join(root, "app-site");

function read(relativePath) {
  return fs.readFileSync(path.join(appSite, relativePath), "utf8");
}

function readRoot(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function countMatches(value, pattern) {
  return [...value.matchAll(pattern)].length;
}

const verificationFile = "googleaa0c51d3d9781eb5.html";
const verificationToken = "google-site-verification: googleaa0c51d3d9781eb5.html";
assert.equal(read(verificationFile).trim(), verificationToken);

const firebaseRc = JSON.parse(readRoot(".firebaserc"));
assert.equal(firebaseRc.projects?.default, "gen-lang-client-0229303523");
assert.deepEqual(
  firebaseRc.targets?.["gen-lang-client-0229303523"]?.hosting?.public,
  ["munea-public"],
);

const firebaseConfig = JSON.parse(readRoot("firebase.json"));
const hosting = firebaseConfig.hosting;
assert.equal(hosting.target, "public");
assert.equal(hosting.public, "app-site");
assert.equal(
  Object.hasOwn(hosting, "cleanUrls"),
  false,
  "cleanUrls redirects the exact Google verification file away from its .html URL",
);
assert.equal(hosting.trailingSlash, false);
assert.ok(hosting.ignore.includes("vercel.json"));

const publicPages = ["privacy", "terms", "support"];
assert.ok(
  hosting.redirects?.some(
    (route) => route.regex === "/solutions(\\.html)?" && route.destination === "/for-organizations" && route.type === 301,
  ),
  "retired /solutions.html must 301 to /for-organizations",
);

for (const page of publicPages) {
  assert.ok(
    hosting.redirects?.some(
      (route) =>
        route.regex === `/${page}\\.html` &&
        route.destination === `/${page}` &&
        route.type === 301,
    ),
    `Missing permanent redirect for /${page}.html`,
  );
  assert.ok(
    hosting.rewrites?.some(
      (route) => route.source === `/${page}` && route.destination === `/${page}.html`,
    ),
    `Missing clean public route for /${page}`,
  );
}

const globalHeaders = hosting.headers?.find((entry) => entry.source === "**")?.headers || [];
for (const key of [
  "Strict-Transport-Security",
  "X-Content-Type-Options",
  "X-Frame-Options",
  "Referrer-Policy",
  "Permissions-Policy",
]) {
  assert.ok(globalHeaders.some((header) => header.key === key), `Missing hosting header ${key}`);
}

// 網頁本身必須每次回來確認有沒有新版。主機預設 max-age=3600，等於每次改版都有
// 一小時空窗，回訪的人拿到的還是舊頁面（2026-07-30 換示範影片時踩到）。
// 靜態檔那條規則排在後面會蓋掉這個值，圖片影片仍快取一天。
const globalCache = globalHeaders.find((header) => header.key === "Cache-Control")?.value || "";
assert.match(
  globalCache,
  /max-age=0/,
  "HTML must revalidate every visit, otherwise a deploy takes up to an hour to reach returning visitors",
);
const assetCache = (hosting.headers || []).find((entry) => /mp4/.test(entry.source))?.headers || [];
assert.match(
  assetCache.find((header) => header.key === "Cache-Control")?.value || "",
  /max-age=\d{3,}/,
  "static assets should still be cached",
);

// 四語系合約：每個語系一個真網址，彼此用 hreflang 互指。
// 靠 JS 當場換字的舊做法，Google 只看得到中文版 —— 這裡守住不准回頭。
const locales = [
  { code: "zh", dir: "", hreflang: "zh-Hant" },
  { code: "en", dir: "en", hreflang: "en" },
  { code: "ja", dir: "ja", hreflang: "ja" },
  { code: "es", dir: "es", hreflang: "es" },
];
// trailingSlash:false —— 對外網址不帶尾斜線，否則每個語系都要先吃一次轉址
const localeUrl = (dir) => (dir ? `https://munea.net/${dir}` : "https://munea.net/");

const sitemap = read("sitemap.xml");
// 2026-11-05「給照護機構」短頁：四語各一個真網址（/for-organizations、/en/for-organizations…）
const ORG_SLUG = "for-organizations";
const orgUrl = (dir) => (dir ? `https://munea.net/${dir}/${ORG_SLUG}` : `https://munea.net/${ORG_SLUG}`);
// 2026-11-18 指南：每個有文章的語系一個列表頁＋每篇一個網址（文章來源 site-src/guides/<語系>/*.md）
const guideRoot = path.join(root, "site-src", "guides");
const guideLocales = locales.filter((l) => fs.existsSync(path.join(guideRoot, l.code)));
const guideIndexUrl = (dir) => (dir ? `https://munea.net/${dir}/guide` : "https://munea.net/guide");
const guideSlugs = Object.fromEntries(
  guideLocales.map((l) => [
    l.code,
    fs.readdirSync(path.join(guideRoot, l.code)).filter((f) => f.endsWith(".md")).map((f) => f.replace(/\.md$/, "")),
  ]),
);
assert.ok(guideLocales.length >= 3, "guides should exist for zh, en and ja");
// 2026-12-23 首頁只留一個故事，功能／價格／常見問題各自一頁（四語各一個真網址）
const TOPIC_SLUGS = ["features", "app-tour", "pricing", "faq"];
const topicUrl = (dir, slug) => (dir ? `https://munea.net/${dir}/${slug}` : `https://munea.net/${slug}`);
const topicFile = (dir, slug) => `${dir ? `${dir}/` : ""}${slug}/index.html`;
const sitemapUrls = [
  ...locales.map((l) => localeUrl(l.dir)),
  ...TOPIC_SLUGS.flatMap((slug) => locales.map((l) => topicUrl(l.dir, slug))),
  ...locales.map((l) => orgUrl(l.dir)),
  ...guideLocales.map((l) => guideIndexUrl(l.dir)),
  ...guideLocales.flatMap((l) => guideSlugs[l.code].map((slug) => `${guideIndexUrl(l.dir)}/${slug}`)),
];
for (const url of sitemapUrls) {
  assert.match(sitemap, new RegExp(`<loc>${url.replaceAll(".", "\\.")}</loc>`));
}
assert.equal(countMatches(sitemap, /<url>/g), sitemapUrls.length);
assert.equal(countMatches(sitemap, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/g), sitemapUrls.length, "every sitemap URL needs a real lastmod date");
// 舊定位頁（取藥櫃／藥師把關）已下架：網站裡不能再有這個檔、主機要把舊網址永久轉到機構頁
assert.doesNotMatch(sitemap, /solutions/, "solutions.html was retired and must not be in the sitemap");
assert.equal(fs.existsSync(path.join(appSite, "solutions.html")), false, "solutions.html must not be published");
// 找不到頁面：要有沐寧自己的 404，不能回主機預設的英文開發者訊息
const notFound = read("404.html");
assert.match(notFound, /href="\/"/, "404 page must link back home");
assert.doesNotMatch(notFound, /firebase/i, "404 page must not be the Firebase default");
for (const l of locales) {
  assert.match(
    sitemap,
    new RegExp(`hreflang="${l.hreflang}" href="${localeUrl(l.dir).replaceAll(".", "\\.")}"`),
    `sitemap missing hreflang alternate for ${l.code}`,
  );
}
assert.match(sitemap, /hreflang="x-default"/, "sitemap needs an x-default alternate");

const robots = read("robots.txt");
assert.match(robots, /^User-agent:\s*\*/m);
assert.match(robots, /^Allow:\s*\/$/m);
assert.match(robots, /^Sitemap:\s*https:\/\/munea\.net\/sitemap\.xml$/m);

const pages = [
  ...locales.map((l) => ({
    file: l.dir ? `${l.dir}/index.html` : "index.html",
    canonical: localeUrl(l.dir),
    locale: l,
  })),
  // 法律頁的正本留在 app.munea.net —— 那是 App Store 登記的網址，動它要改蘋果後台
  { file: "privacy.html", canonical: "https://app.munea.net/privacy" },
  { file: "terms.html", canonical: "https://app.munea.net/terms" },
  { file: "support.html", canonical: "https://app.munea.net/support" },
];

for (const page of pages) {
  const html = read(page.file);
  assert.match(html, /<title\b[^>]*>[^<]+<\/title>/i, `${page.file} needs a title`);
  assert.match(
    html,
    /<meta\s+name=["']description["']\s+content=["'][^"']+["']/i,
    `${page.file} needs a meta description`,
  );
  assert.match(
    html,
    new RegExp(
      `<link\\s+rel=["']canonical["']\\s+href=["']${page.canonical.replaceAll(".", "\\.")}["']`,
      "i",
    ),
    `${page.file} has the wrong canonical URL`,
  );
  assert.equal(countMatches(html, /<h1(?:\s|>)/gi), 1, `${page.file} needs exactly one h1`);
  assert.doesNotMatch(html, /noindex/i, `${page.file} must remain indexable`);

  if (!page.locale) continue;

  // 每個語系頁都要：宣告自己的語言、把其他三語都指出去、附 x-default
  assert.match(
    html,
    new RegExp(`<html\\s+lang=["'][^"']*${page.locale.code}[^"']*["']`, "i"),
    `${page.file} must declare lang for ${page.locale.code}`,
  );
  for (const other of locales) {
    assert.match(
      html,
      new RegExp(
        `rel="alternate"\\s+hreflang="${other.hreflang}"\\s+href="${localeUrl(other.dir).replaceAll(".", "\\.")}"`,
      ),
      `${page.file} missing hreflang alternate for ${other.code}`,
    );
  }
  assert.match(html, /hreflang="x-default"/, `${page.file} needs an x-default alternate`);

  // 上架前不准留死連結：App Store 網址沒填就不該出現在頁面上
  const appStoreUrl = JSON.parse(readRoot("site-src/config.json")).appStoreUrl;
  if (!appStoreUrl) {
    assert.doesNotMatch(
      html,
      /apps\.apple\.com/i,
      `${page.file} must not link to the App Store before the app is live`,
    );
  }
}

// 「聽她說話」：每個語系放自己那支聲音，而且檔案真的在、字幕是那個語言。
// 2026-10-29～12-23 中文版的沐沐放成英文快兩個月；聲音內容要靠聽寫核對，這裡守住檔名與字幕。
// 舊的真人照影片（realfemale／realmale）不得再出現。
const siteData = (html) => JSON.parse(html.match(/<script type="application\/json" id="site-data">([\s\S]*?)<\/script>/)[1]);
const cueScript = { zh: /[\u4e00-\u9fff]/, en: /^[^\u3040-\u30ff\u4e00-\u9fff]+$/, ja: /[\u3040-\u30ff]/, es: /^[^\u3040-\u30ff\u4e00-\u9fff]+$/ };
for (const l of locales) {
  const home = read(l.dir ? `${l.dir}/index.html` : "index.html");
  const features = read(topicFile(l.dir, "features"));
  assert.doesNotMatch(home + features, /real(?:fe)?male|real-(?:fe)?male/, `${l.code} must not reference the retired real-photo videos`);
  assert.equal(siteData(home).moods.length, 6, `${l.code} home needs the six App moods`);
  for (const [where, html, cast] of [["home", home, ["ningning"]], ["features", features, ["ningning", "mumu"]]]) {
    const { voice } = siteData(html);
    assert.deepEqual(Object.keys(voice), cast, `${l.code} ${where} cast`);
    for (const who of cast) {
      const file = `${who}-${l.code}.m4a`;
      assert.equal(voice[who].src, `/assets/voice/${file}`, `${l.code} ${where} should play ${file}`);
      assert.ok(fs.existsSync(path.join(appSite, "assets", "voice", file)), `missing voice ${file}`);
      assert.ok(voice[who].level.length > 60, `${file} needs mouth levels`);
      assert.match(voice[who].cues.map((c) => c[1]).join(""), cueScript[l.code], `${file} captions are in the wrong language`);
      assert.ok(voice[who].cues.every((c, i, a) => i === 0 || c[0] > a[i - 1][0]), `${file} captions must be in order`);
    }
  }
  for (const who of ["ningning", "mumu"]) for (const part of ["body.webp", "mouth-half.webp", "mouth-open.webp", "eyes-closed.webp", "mask.png"]) {
    assert.ok(fs.existsSync(path.join(appSite, "assets", "face", who, part)), `missing face part ${who}/${part}`);
  }
}

// 功能／價格／常見問題：可被收錄、四語互指、首頁有入口、結尾能下載
for (const l of locales) {
  const home = read(l.dir ? `${l.dir}/index.html` : "index.html");
  for (const slug of TOPIC_SLUGS) {
    const file = topicFile(l.dir, slug);
    const html = read(file);
    const esc = (u) => u.replaceAll(".", "\\.");
    assert.match(html, new RegExp(`<html\\s+lang="[^"]*${l.code}`, "i"), `${file} must declare lang`);
    assert.match(html, /<title>[^<]{8,}<\/title>/, `${file} needs a title`);
    assert.match(html, /<meta name="description" content="[^"]{30,}">/, `${file} needs a description`);
    assert.match(html, new RegExp(`<link rel="canonical" href="${esc(topicUrl(l.dir, slug))}">`), `${file} canonical`);
    assert.match(html, new RegExp(`hreflang="x-default" href="${esc(topicUrl("", slug))}"`), `${file} x-default`);
    assert.equal(countMatches(html, /<h1(?:\s|>)/gi), 1, `${file} needs exactly one h1`);
    assert.doesNotMatch(html, /noindex/i, `${file} must remain indexable`);
    assert.doesNotMatch(html, /\{\{|PAGE_CHARS/, `${file} has an unresolved template key`);
    // App 畫面頁不從首頁連（Edward 2027-01-01：首頁不動）；改由功能頁接過去
    const from = slug === "app-tour" ? read(topicFile(l.dir, "features")) : home;
    assert.ok(from.includes(`href="${topicUrl(l.dir, slug)}"`), `${l.code} must link to ${slug}`);
    assert.match(html, /<a class="btn"[^>]*apps\.apple\.com/, `${file} must end with a download button`);
    for (const other of locales) {
      assert.match(html, new RegExp(`rel="alternate"\\s+hreflang="${other.hreflang}"\\s+href="${esc(topicUrl(other.dir, slug))}"`), `${file} hreflang ${other.code}`);
      assert.match(html, new RegExp(`class="lang-opt[^"]*"[^>]*href="${esc(topicUrl(other.dir, slug))}"`), `${file} language menu should keep visitors on ${slug} (${other.code})`);
    }
  }
  // 英文、西文頁不准漏出中日文（品牌字「沐寧」與語言選單除外）
  if (l.code === "en" || l.code === "es") {
    for (const html of [home, ...[...TOPIC_SLUGS, ORG_SLUG].map((slug) => read(topicFile(l.dir, slug)))]) {
      const leftover = html.replace(/<!--[\s\S]*?-->|<script[\s\S]*?<\/script>|<head>[\s\S]*?<\/head>|<a class="lang-opt[\s\S]*?<\/a>/g, "").replace(/<[^>]+>/g, " ").replaceAll("沐寧", "");
      assert.doesNotMatch(leftover, /[\u3040-\u30ff\u4e00-\u9fff]/, `${l.code} page still shows Chinese or Japanese text`);
    }
  }
  // 分鐘不寫成「點數」，也不換算成每天幾分鐘（Edward 2026-12-20）
  const visible = (home + read(topicFile(l.dir, "pricing")) + read(topicFile(l.dir, "faq"))).replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ");
  assert.doesNotMatch(visible, /點數|\d+\s*點(?!鐘)|\bcredits?\b|ポイント|每天\s*\d+\s*分鐘|\d+\s*minutes? (?:a|per) day/i, `${l.code} pricing must speak in monthly minutes`);
}

// 條款／隱私／客服：每個語系要連自己語言那一份（三語版本在 app-site/legal/<code>/）。
// 四個語系的頁尾一路都連中文版，是 2026-07-31 才抓到的——翻譯早就做好了、只是沒接上。
for (const l of locales) {
  const html = read(l.dir ? `${l.dir}/index.html` : "index.html");
  for (const page of ["privacy", "terms", "support"]) {
    const href = l.code === "zh" ? `/${page}` : `/legal/${l.code}/${page}.html`;
    assert.match(
      html,
      new RegExp(`href="${href.replaceAll(".", "\\.")}"`),
      `${l.code} footer should link to ${href}`,
    );
    if (l.code !== "zh") {
      assert.ok(
        fs.existsSync(path.join(appSite, "legal", l.code, `${page}.html`)),
        `missing translated legal page: ${l.code}/${page}.html`,
      );
    }
  }
}

// 2026-10-30 搜尋能見度：iPhone 智慧橫幅＋常見問題結構化資料＋品牌資料不放個人信箱＋/llms.txt
for (const l of locales) {
  const file = l.dir ? `${l.dir}/index.html` : "index.html";
  const html = read(file);
  assert.match(
    html,
    /<meta name="apple-itunes-app" content="app-id=6788658125">/,
    `${file} needs the iPhone smart app banner`,
  );
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) =>
    JSON.parse(m[1]),
  );
  const org = blocks.flatMap((b) => b["@graph"] || []).find((n) => n["@type"] === "Organization");
  assert.ok(org, `${file} must keep the Organization entity`);
  // 個人信箱不放進品牌識別資料；munea.net 網域信箱收得到信之前，這欄一律留空
  assert.equal(Object.hasOwn(org, "email"), false, `${file} Organization must not publish an email`);
  assert.doesNotMatch(JSON.stringify(org.sameAs || []), /mailto:|@gmail\.com/i, `${file} sameAs must not list a mailbox`);
  assert.equal(blocks.some((b) => b["@type"] === "FAQPage"), false, `${file} FAQ data belongs to the FAQ page`);
}
for (const l of locales) {
  const file = topicFile(l.dir, "faq");
  const html = read(file);
  const faq = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).find((b) => b["@type"] === "FAQPage");
  assert.ok(faq, `${file} needs FAQPage structured data`);
  assert.ok(faq.mainEntity.length >= 6, `${file} FAQ should answer at least 6 questions`);
  // 結構化資料的每一題都要在頁面上看得到（Google 規定兩邊一致）
  for (const q of faq.mainEntity) {
    assert.equal(q["@type"], "Question");
    assert.ok(html.includes(`<span>${q.name}</span>`), `${file} FAQ question not visible on page: ${q.name}`);
    assert.ok(
      html.includes(`<p class="fa">${q.acceptedAnswer.text}</p>`),
      `${file} FAQ answer not visible on page: ${q.name}`,
    );
  }
  // 紅線：不寫急難號碼、不用「追蹤／監測」
  const faqText = JSON.stringify(faq);
  assert.doesNotMatch(faqText, /\b(?:112|119|1925|911)\b/, `${file} FAQ must not cite emergency numbers`);
  assert.doesNotMatch(faqText, /追蹤|監測|監控|\btrack|\bmonitor/i, `${file} FAQ must not describe Munea as tracking`);
}
// 2026-11-05「給照護機構」短頁：可被收錄、四語互指、首頁頁尾有入口、按鈕連到同語系的 B2B 網站。
// 機構方案的完整內容留在 B2B 網站；官網這頁不准拿「智慧照護」當主打（SEO 正本：那個品類詞由 B2B 站爭），
// 也不准寫「追蹤／監測」。
const b2bLocaleUrl = (dir) => (dir ? `https://munea-b2b.vercel.app/${dir}` : "https://munea-b2b.vercel.app/");
for (const l of locales) {
  const file = l.dir ? `${l.dir}/${ORG_SLUG}/index.html` : `${ORG_SLUG}/index.html`;
  const html = read(file);
  assert.match(html, new RegExp(`<html\\s+lang=["'][^"']*${l.code}[^"']*["']`, "i"), `${file} must declare lang`);
  assert.match(html, /<title\b[^>]*>[^<]+<\/title>/i, `${file} needs a title`);
  assert.match(html, /<meta\s+name=["']description["']\s+content=["'][^"']+["']/i, `${file} needs a meta description`);
  assert.match(
    html,
    new RegExp(`<link rel="canonical" href="${orgUrl(l.dir).replaceAll(".", "\\.")}">`),
    `${file} has the wrong canonical URL`,
  );
  assert.equal(countMatches(html, /<h1(?:\s|>)/gi), 1, `${file} needs exactly one h1`);
  assert.doesNotMatch(html, /noindex/i, `${file} must remain indexable`);
  assert.doesNotMatch(html, /\{\{[^}]+\}\}/, `${file} has an unresolved template key`);
  for (const other of locales) {
    assert.match(
      html,
      new RegExp(`rel="alternate"\\s+hreflang="${other.hreflang}"\\s+href="${orgUrl(other.dir).replaceAll(".", "\\.")}"`),
      `${file} missing hreflang alternate for ${other.code}`,
    );
    assert.match(
      html,
      new RegExp(`class="lang-opt[^"]*"[^>]*href="${orgUrl(other.dir).replaceAll(".", "\\.")}"`),
      `${file} language menu should keep visitors on the org page (${other.code})`,
    );
  }
  assert.match(html, new RegExp(`hreflang="x-default" href="${orgUrl("").replaceAll(".", "\\.")}"`));
  assert.ok(html.includes(`href="${b2bLocaleUrl(l.dir)}"`), `${file} must link to the ${l.code} B2B site`);
  const visible = html.replace(/<!--[\s\S]*?-->/g, ""); // 版型註解不算對外文案
  assert.doesNotMatch(visible, /智慧照護|追蹤|監測|監控|\btrack|\bmonitor/i, `${file} wording crossed a brand or SEO line`);
  // 機構後台（/org、社工登入）還在開發：不准寫成已經有
  assert.doesNotMatch(visible, /後台|登入|dashboard|portal|log ?in|ダッシュボード|ログイン|panel de control/i, `${file} must not promise the unreleased org portal`);

  const home = read(l.dir ? `${l.dir}/index.html` : "index.html");
  assert.ok(home.includes(`href="${orgUrl(l.dir)}"`), `${l.code} home footer must link to the org page`);
}

// 2026-11-18 指南文章：每篇一個 H1、自己的 canonical、文章結構化資料、不准出現紅線字
const guideRed = { zh: /追蹤|監測|監控/, ja: /監視|追跡|モニタリング/, en: /\b(track|tracking|monitor|monitoring|surveillance)\b/i };
for (const l of guideLocales) {
  const idx = read(l.dir ? `${l.dir}/guide/index.html` : "guide/index.html");
  assert.match(idx, new RegExp(`<link rel="canonical" href="${guideIndexUrl(l.dir).replaceAll(".", "\\.")}">`), `${l.code} guide index canonical`);
  assert.equal(countMatches(idx, /<h1(?:\s|>)/gi), 1, `${l.code} guide index needs exactly one h1`);
  const home = read(l.dir ? `${l.dir}/index.html` : "index.html");
  assert.ok(home.includes(`href="${guideIndexUrl(l.dir)}"`), `${l.code} home must link to its guides`);
  for (const slug of guideSlugs[l.code]) {
    const file = `${l.dir ? `${l.dir}/` : ""}guide/${slug}/index.html`;
    const html = read(file);
    const url = `${guideIndexUrl(l.dir)}/${slug}`;
    assert.match(html, new RegExp(`<html lang="[^"]*${l.code}`), `${file} lang`);
    assert.match(html, new RegExp(`<link rel="canonical" href="${url.replaceAll(".", "\\.")}">`), `${file} canonical`);
    assert.match(html, /<meta name="description" content="[^"]{20,}"/, `${file} needs a description`);
    assert.equal(countMatches(html, /<h1(?:\s|>)/gi), 1, `${file} needs exactly one h1`);
    assert.doesNotMatch(html, /noindex/i, `${file} must stay indexable`);
    assert.doesNotMatch(html, /\{\{[^}]+\}\}/, `${file} has an unresolved template key`);
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    assert.ok(ld["@graph"].some((n) => n["@type"] === "Article" && n.mainEntityOfPage === url), `${file} needs Article data`);
    const visible = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ");
    assert.doesNotMatch(visible, guideRed[l.code], `${file} uses a red-line word`);
  }
}

// 2026-11-18 首頁本文也要掃紅線字（原本只掃常見問題與機構頁；西文頁曾出現 Seguimiento＝追蹤）
const homeRed = {
  zh: /追蹤|監測|監控/,
  en: /\b(track|tracking|monitor|monitoring|surveillance)\b/i,
  ja: /監視|追跡|モニタリング/,
  es: /seguimiento|monitore|monitoriz|vigilancia|rastre/i,
};
for (const l of locales) {
  for (const file of [l.dir ? `${l.dir}/index.html` : "index.html", ...[ORG_SLUG, ...TOPIC_SLUGS].map((slug) => topicFile(l.dir, slug))]) {
    // 只看讀者看得到的字：去掉程式、樣式、註解與標籤本身（class="pain-track" 這種版型名稱不算）
    const visible = read(file).replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ");
    assert.doesNotMatch(visible, homeRed[l.code], `${file} uses a red-line word`);
  }
}

const llms = read("llms.txt");
assert.match(llms, /^# Munea/m, "llms.txt needs a title line");
assert.match(llms, /https:\/\/apps\.apple\.com\/app\/id6788658125/, "llms.txt must link the App Store listing");
for (const l of locales) {
  assert.ok(llms.includes(localeUrl(l.dir)), `llms.txt must list the ${l.code} site URL`);
}
assert.doesNotMatch(llms, /@gmail\.com/i, "llms.txt must not publish a personal mailbox");

// 官網中文字數守門（docs/I18N-SURFACE-INVENTORY.json 的 marketing-site）也在這裡驗一次：
// 雲端 Smoke 每張 PR 只跑 test:seo，原本要到本機 test:launch 才會發現官網文案超過基準（#725）。
{
  const { buildReport, loadInventory } = require("./i18n-surface-inventory.js");
  const inventory = loadInventory();
  inventory.surfaces = inventory.surfaces.filter((surface) => surface.id === "marketing-site");
  const [site] = buildReport(inventory).surfaces;
  assert.equal(site.unboundHanCandidates, 0, "Every Chinese string on the homepage must bind to the four-locale catalogs");
  assert.ok(
    site.hanCandidates <= site.baselineHanCandidates,
    `Homepage Chinese strings grew ${site.baselineHanCandidates} -> ${site.hanCandidates}; if all are bound, raise the marketing-site baseline in docs/I18N-SURFACE-INVENTORY.json and scripts/test-i18n-surface-inventory.js together`,
  );
}

console.log(`[ok] munea.net SEO contract passed (${locales.length} locales)`);

require("./test-app-site-legal-localizations.js");
require("./test-marketing-site-localizations.js");
