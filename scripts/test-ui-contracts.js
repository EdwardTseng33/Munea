const fs = require('fs');

const html = fs.readFileSync('web/index.html', 'utf8');
const app = fs.readFileSync('web/src/app.js', 'utf8');
const auth = fs.readFileSync('web/src/auth.js', 'utf8');
const css = fs.readFileSync('web/src/styles.css', 'utf8');
const versionSource = fs.readFileSync('web/src/version.js', 'utf8');
const privacy = fs.readFileSync('web/privacy.html', 'utf8');
const store = fs.readFileSync('web/src/store.js', 'utf8');
const medication = fs.readFileSync('web/src/medication.js', 'utf8');
const storePlugin = fs.readFileSync('ios/App/App/StorePlugin.swift', 'utf8');
const rendererCopySource = fs.readFileSync('web/src/i18n/app-renderer-copy.js', 'utf8');
const legalRoutingSource = fs.readFileSync('web/src/i18n/legal-routing.js', 'utf8');
const zhCatalog = JSON.parse(fs.readFileSync('web/src/i18n/zh-TW.json', 'utf8'));
const COPY_LOCALES = ['zh-TW', 'en', 'ja', 'es'];
const catalogs = Object.fromEntries(
  COPY_LOCALES.map(locale => [
    locale,
    JSON.parse(fs.readFileSync(`web/src/i18n/${locale}.json`, 'utf8')),
  ]),
);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// ── 文案類守門的通用寫法（2026-07-30 立）──────────────────────────────────────
// 背景：畫面文字已經改成「index.html 放英文底稿、執行時由 web/src/i18n/*.json 套上該語言」。
// 在 index.html 裡 grep 中文＝守著隨時會被翻譯批次改掉的寫法，不是守使用者實際看得到什麼。
// 這個坑 2026-07 連續踩四次（7/28 renderCarePriority、7/29 sec-head 比對、7/29 通話前置並行、
// 7/30 訂閱點數揭露在乾淨 main 上長期紅燈——揭露一直都在，是守門找錯地方）。
//
// 所以文案類的意圖一律拆三層守，不再對畫面檔 grep 某一國語言的句子：
//   ① 結構：畫面上真的有那個節點（節點不在＝翻譯再對也沒人看得到）
//   ② 接線：那個節點由哪個文案 key 餵（key 是穩定的，句子不是）
//   ③ 文案：翻譯表裡那個 key 真的講到該講的事
// 唯一例外是反向守門（「這句話必須永遠消失」）——那裡寫死的是不該再出現的舊句，本來就該寫死。
//
// ③ 的四語系逐句合規用字，各自有 scripts/test-*-localizations.js 專門守（例如訂閱點數在
// test-purchase-flow-localizations.js）。這裡只驗「四語系都有、不空白」＋「zh-TW／en 兩份正本
// 真的講到重點」，避免同一份用字表要在兩個地方維護、改文案時到處誤紅。
function assertCatalogSays(key, patterns, why) {
  COPY_LOCALES.forEach((locale) => {
    const value = catalogs[locale][key];
    assert(typeof value === 'string' && value.trim(), `${locale}:${key} 文案不見了——${why}`);
  });
  Object.entries(patterns).forEach(([locale, expected]) => {
    [].concat(expected).forEach((pattern) => {
      assert(pattern.test(catalogs[locale][key]), `${locale}:${key} 必須講到 ${pattern}——${why}`);
    });
  });
}

function contrastRatio(hexA, hexB) {
  const luminance = (hex) => {
    const rgb = hex.match(/[0-9a-f]{2}/gi).map(v => parseInt(v, 16) / 255);
    const linear = rgb.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const [lighter, darker] = [luminance(hexA), luminance(hexB)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

// 品牌定色守門（2026-07-30 Edward 拍板）：主企業色＝薄荷綠不是深綠、橘＝Logo 上的那個橘。
// 7/24 曾為了白字 AA 4.5 把主按鈕加深成 #2A7E78，被 Edward 抓「主色變深綠」退回——
// 品牌優先是拍板取捨：主按鈕薄荷綠白字 3.16:1 守 AA 大字級 3:1 底線，不得再往深綠推。
assert(contrastRatio('#37A099', '#FFFFFF') >= 3, 'Primary button mint must keep at least AA large-text contrast with white');
assert(contrastRatio('#B0392D', '#FFFFFF') >= 4.5, 'Danger action red must keep WCAG AA contrast on white');
assert(css.includes('--teal: #3AA8A0;') && css.includes('--btn-green: #37A099;') && css.includes('--coral: #F4A261;'),
  'Brand tokens must stay pinned to the 2026-07-30 ruling: mint primary, mint button, logo orange');
// 7/30 晚間補訓：橘不做文字色（那天的深橘字被 Edward 抓＝規範外）。
// 7/31 Edward 改判：整頁全綠「色調單調失衡」，小字點綴要回暖色——但**只准走 --coral-text**
// 這一階，而且要暖不要暗（試過的 #A8611E 4.78 被嫌太暗）。--coral-d 維持圖形專用、
// 不得當文字色，7/30 那道防線原封不動。
assert(css.includes('--coral-d: #E08B45;'), 'The orange deep step must stay the graphic-only #E08B45, not a text brown');
// 2026-07-31 Edward 改口：「整個畫面都是綠的、色調單調失衡」→ 小字改暖橘點綴（#463）。
// 7/30 那條「橘不做文字色」的禁令因此退場，但**當初禁它的理由（長輩讀不清楚）沒有退場**——
// 所以守門從「不准用橘」改成「用橘可以，但必須讀得清楚」：對白底至少 AA 小字 4.5。
assert(css.includes('--coral-text: #AB6119;'),
  'The warm text orange must stay the AA-passing step, not drift back to a low-contrast tint');
assert(contrastRatio('#AB6119', '#FFFFFF') >= 4.5,
  'Warm orange text must keep WCAG AA small-text contrast on white — our readers are seniors');
// 2026-12-19 新設計（12/18 文字規範：整個 App 只有主要／次要兩個字色）：首頁任務時間改回次要字色。
// 這條守的仍是同一件事——讀得清楚：只准用 --ink-2，不准自己挑顏色。設定頁 2026-12-20 換成新設計，跟著同一條。
assert(/\.task-time \{[^}]*color: var\(--ink-2\)/s.test(css) && contrastRatio('#4F4B57', '#FFFFFF') >= 7
  && /\.set-more \{[^}]*color: var\(--ink-2\)/s.test(css),
  'Home task times and the settings group label use the secondary ink step (AAA on white)');
// 家人的動態是卡片標題，跟其他卡片標題同一級、同一個主要字色；舊的「寧寧幫你留意」卡片已經退場。
assert(/\.ff-h \{[^}]*color: var\(--ink-1\)/s.test(css) && !/\.care-(?:card|head|item)\b/.test(css) && !/care-(?:card|head)/.test(html),
  'The family feed heading uses the primary ink; the retired care carousel must not come back');
assert(!/\.(?:task-time|set-section|tier-tag|mem-badge|md-status|low-strip)[^{]*\{[^}]*color:\s*var\(--coral-d\)/s.test(css),
  'Status labels and badges must not use orange as a text color (Edward 2026-07-30 evening ruling)');
assert(css.includes('--danger-d: #B0392D;'), 'Accessible danger color token must stay pinned');

// ── 新設計語言守門（2026-12-19）：米白平塗、黑色主按鈕、不用陰影與漸層、新分頁列 ──
// 上面那幾條品牌色的鎖值照舊（薄荷綠、Logo 橘的值沒變）；變的是「誰是主按鈕色」——
// 主按鈕改黑，薄荷綠 --btn-green 只留給付費頁與買分鐘的主按鈕（2026-07-30 拍板的顏色與 19px 粗體先不動）。
{
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert(css.includes('--ground: #F7F7F3;') && css.includes('--card: #FFFFFF;')
    && css.includes('--ink-1: #17171A;') && css.includes('--ink-2: #4F4B57;'),
    'New design base tokens must stay pinned: off-white ground, white card, near-black ink, grey secondary ink');
  assert(css.includes('--tint-ning: #DDD5F5;') && css.includes('--tint-you: #F8E9A8;')
    && css.includes('--tint-mute: #D5DCE5;') && css.includes('--tint-arch: #BADDD6;'),
    'Meaning-carrying pastels must stay pinned: companion lavender, your-voice butter, mute grey, chat arch mint');
  assert(css.includes('--r-card: 28px;') && css.includes('--sp-in: 12px; --sp-block: 20px; --sp-sec: 32px; --sp-pad: 24px;'),
    'The new radius and the four-step spacing scale must stay pinned');
  assert(contrastRatio('#17171A', '#FFFFFF') >= 7 && contrastRatio('#4F4B57', '#F7F7F3') >= 4.5
    && contrastRatio('#4F4B57', '#DDD5F5') >= 4.5 && contrastRatio('#4F4B57', '#F8E9A8') >= 4.5,
    'Both ink colours must stay readable (AA small text) on the ground and on the pastel tiles');
  // 平塗：不用陰影
  assert(css.includes('--shadow: none; --shadow-sm: none; --shadow-lg: none;'),
    'The legacy shadow tokens must resolve to none — the new design is flat');
  const blurredShadows = [];
  cssNoComments.replace(/box-shadow:\s*([^;}]+)/g, (whole, value) => {
    value.split(/,(?![^(]*\))/).forEach((layer) => {
      const lengths = layer.replace(/rgba?\([^)]*\)|var\([^)]*\)|#[0-9a-fA-F]{3,8}|inset/g, ' ')
        .trim().split(/\s+/).filter(token => /^-?[\d.]+(px)?$/.test(token));
      // 第三個長度＝模糊半徑；純色的環（0 0 0 2px）與內框線不算陰影
      if (lengths.length >= 3 && parseFloat(lengths[2]) !== 0) blurredShadows.push(whole.trim());
    });
    return whole;
  });
  assert(blurredShadows.length === 0,
    `The App stylesheet must not paint blurred drop shadows (flat design): ${blurredShadows.slice(0, 3).join(' | ')}`);
  // 平塗：不用漸層。只准留功能性的那幾個——擬真臉疊圖邊緣的淡出遮罩（那套只關不拆）、橫向捲動「右邊還有」的提示、
  // 付費頁固定按鈕上方的淡出、滑桿「已填／未填」兩段色（硬切、不是漸變）。
  const gradientRules = cssNoComments.split('}').filter(rule => /gradient\(/.test(rule)).map(rule => rule.trim().split('{')[0].trim());
  const allowedGradient = /^\.fh-overlay$|hscroll-wrap::after|#subCta::before|input\[type=range\]|\.nps-slider/;
  const strayGradients = gradientRules.filter(selector => !allowedGradient.test(selector));
  assert(strayGradients.length === 0,
    `Decorative gradients are not part of the new design: ${strayGradients.slice(0, 3).join(' | ')}`);
  // 主按鈕＝黑；付費頁與買分鐘的主按鈕維持 7/30 拍板的薄荷綠與 19px 粗體
  assert(css.includes('--btn-1-bg: var(--ink-1);'), 'The primary button fill must be the ink token');
  assert(/\.video-btn, \.modal-btn, \.auth-primary \{[^}]*background: var\(--btn-1-bg\)/.test(css)
    && /\.call-btn \{[^}]*background: var\(--btn-1-bg\)/.test(css),
    'Primary actions (start chat, modal confirm, sign in, start call) must use the black primary fill');
  assert(/\.sub-cta \{[^}]*background: var\(--btn-green\)/.test(css)
    && /#planModal \.sub-cta \{[^}]*font-weight: 700; font-size: 19px/.test(css)
    && /#topUpModal \.tu-buy \{[^}]*background: var\(--btn-green\);[^}]*font-weight: 700; font-size: 19px/.test(css),
    'Paywall and top-up primary buttons keep the 2026-07-30 mint fill and 19px bold until that ruling is revisited');
  // 一套字：Poppins 只留給商標
  const displayUsers = cssNoComments.split('}').filter(rule => /font-family:\s*var\(--display\)/.test(rule))
    .map(rule => rule.trim().split('{')[0].trim());
  const allowedDisplay = /^\.brand$|^\.boot-word$/;
  assert(displayUsers.every(selector => allowedDisplay.test(selector)),
    `Poppins (--display) is reserved for the wordmark; UI text uses --sans: ${displayUsers.filter(s => !allowedDisplay.test(s)).slice(0, 3).join(' | ')}`);
  // 新分頁列：白色膠囊＋會滑的黑膠囊（滑到哪一格、那格的字就是白的）；聊聊不再是凸出圓鈕；
  // 沒有腳本也看得到選中那格；尊重「減少動態」
  assert(/<nav class="tab-bar" id="tabBar">\s*<span class="tab-pill" aria-hidden="true">/.test(html),
    'The tab bar must carry the sliding pill layer as its first child, hidden from screen readers');
  assert(!html.includes('class="navbg"') && !html.includes('center-fab') && !/class="tab-btn center"/.test(html),
    'The cradle nav background and the raised centre chat button are retired');
  const tabButtons = [...html.matchAll(/<button class="tab-btn[^"]*" data-view="(\w+)">(.*?)<\/button>/g)].map(m => [m[1], m[2]]);
  assert(tabButtons.length === 5 && tabButtons.map(t => t[0]).join() === 'home,status,chat,family,settings',
    'The tab bar must keep its five destinations');
  // 黑膠囊裡那份白色的圖示與字，要跟底下五格一模一樣（同順序、同圖示、同文案鍵），位置才對得起來
  const tabGhosts = [...html.matchAll(/<span class="tab-ghost[^"]*" data-view="(\w+)">(.*?)<\/span>\n/g)].map(m => [m[1], m[2]]);
  assert(JSON.stringify(tabGhosts) === JSON.stringify(tabButtons),
    'The white layer inside the pill must mirror the five tab buttons exactly (same order, icon and copy key)');
  const pillRule = (css.match(/\n\.tab-pill \{[^}]*\}/) || [''])[0];
  assert(/background: var\(--ink-1\);/.test(pillRule) && /color: #fff;/.test(pillRule) && /pointer-events: none;/.test(pillRule)
    && /clip-path: inset\(8px calc\(100% - var\(--pill-x, 0px\) - var\(--pill-w, 0px\)\) 8px var\(--pill-x, 0px\) round 999px\);/.test(pillRule)
    && /transition: clip-path /.test(pillRule),
    'The pill is a black layer with white content, cut to the selected tab by clip-path, sliding by transition, and never eats taps');
  assert(!/mix-blend-mode/.test(cssNoComments), 'The tab bar (and the rest of the App) must not rely on mix-blend-mode');
  assert(/\.tab-btn, \.tab-ghost \{[^}]*flex: 1 1 auto;[^}]*flex-direction: column;/.test(css)
    && /\.tab-btn\.active, \.tab-ghost\.active \{ flex: 0 0 auto; flex-direction: row;/.test(css)
    && /\.tab-btn > span, \.tab-ghost > span \{ font-size: 16px;/.test(css),
    'Buttons and their white mirror must share one set of layout rules');
  assert(/\.tab-btn\.active \{ color: #fff; background: var\(--ink-1\); \}/.test(css)
    && /\.tab-bar\.pill-on \.tab-btn\.active \{ background: transparent; color: var\(--ink-1\); \}/.test(css),
    'Without the script the selected tab paints its own black fill; with the pill on, the pill carries it');
  assert(/@media \(prefers-reduced-motion: reduce\) \{\s*\.tab-pill, \.tab-btn \{ transition: none; \}/.test(css),
    'Reduced-motion users must get an instant tab switch');
  assert(/pill\.querySelectorAll\('\.tab-ghost'\)\.forEach\(g => g\.classList\.toggle\('active', g\.dataset\.view === activeView\)\);/.test(app),
    'The white mirror must follow whichever tab is selected');
  assert(/function syncTabPill\(\) \{/.test(app)
    && /b\.classList\.toggle\('active', b\.dataset\.view === id\)\);\s*syncTabPill\(\);/.test(app)
    && /new ResizeObserver\(\(\) => syncTabPill\(\)\)/.test(app),
    'The pill must be repositioned on every view switch and whenever the tab labels change width');
  assert(/body:has\(#chat\.active\) \.tab-bar \{ display: none; \}/.test(css), 'The chat screen stays immersive: no tab bar');
}
assert(/class="modal-btn danger" id="dataDeleteBtn"/.test(html), 'Data deletion must use the danger style instead of the primary action style');
assert(/\.modal-btn\.danger\[data-arm="1"\]\s*\{[^}]*background:\s*var\(--danger-d\);[^}]*color:\s*#fff;/s.test(css), 'Armed deletion must render as a solid danger action');
assert(/b\.dataset\.arm = '1'/.test(app), 'Data deletion must retain the two-step armed confirmation behavior');

assert(/id="verRowNum">—<\/span>/.test(html) && /id="verCurrent">—<\/span>/.test(html), 'Version UI placeholders must not contain a stale semantic version');
assert(!/id="(?:verRowNum|verCurrent)">\d+\.\d+\.\d+<\/span>/.test(html), 'Version UI must not hard-code a fallback release number');
assert(versionSource.includes('window.MuneaApplyVersionToStaticUi') && versionSource.includes("['verRowNum', 'verCurrent']"), 'The version SSOT must bind both static version labels immediately');

// 內頁真版印章（通話畫面角落）只准開發包／瀏覽器預覽顯示；正式包一律藏（2026-07-18 Edward A）。
// 這是給打包驗版用的除錯標籤，長輩看到只會困惑。若哪天有人把 gate 拿掉、變回無條件顯示，這裡亮紅燈。
const verStampBlock = app.match(/const _vs = document\.getElementById\('webVerStamp'\);[\s\S]{0,600}?\n\s*\} catch/)?.[0] || '';
assert(verStampBlock.length > 0, 'webVerStamp assignment block not found (內頁真版印章)');
assert(/isDeveloperBypassAllowed\(\)/.test(verStampBlock) && /!isPackagedApp\(\)/.test(verStampBlock),
  '內頁真版印章必須只在開發包或非打包預覽顯示——正式包不得出現除錯版本角標');
assert(/muneaT\('version\.webBuild', 'Web v\{version\}', \{ version: MuneaVersion\.current \}\)[\s\S]*?: ''/.test(verStampBlock),
  '內頁真版印章正式包必須清空（三元運算 else 分支要給空字串，不能留舊值）');

assert(app.includes('const __pullPromise = Promise.resolve(syncPullAll());'), 'Family sync bypass must still produce a safe promise for downstream initialization');
const criticalConsentSetup = app.match(/function setupCriticalConsentControls\(\) \{[\s\S]*?\n\}/)?.[0] || '';
assert(criticalConsentSetup.includes("$('#consentAgree')") && criticalConsentSetup.includes("sheet.querySelector('.mx-close')"), 'Consent agree and close controls must be bound by the critical early setup');
assert(criticalConsentSetup.includes("$('#consentDetail')") && criticalConsentSetup.includes("openInAppReader('privacy', { returnToConsent: true })"), 'Consent privacy detail must open the in-App reader and return to consent');
assert(criticalConsentSetup.includes("$('#readerBack')") && criticalConsentSetup.includes('closeInAppReader'), 'The in-App privacy reader must retain a working back control');
assert(app.indexOf("document.addEventListener('DOMContentLoaded', setupCriticalConsentControls)") < app.indexOf("document.addEventListener('DOMContentLoaded', init)"), 'Critical consent controls must bind before the main App initialization');
assert(!app.includes("window.open('privacy.html', '_blank')"), 'Consent privacy detail must not leave the App in a new window');
assert(app.startsWith("import './i18n/legal-routing.js';"), 'The App must load the reviewed legal routing contract before opening an in-App legal page');
const legalReader = app.match(/async function openInAppReader\(kind, options\) \{[\s\S]*?\n\}/)?.[0] || '';
assert(legalReader.includes('resolveInAppLegalPage(kind)') && legalReader.includes("muneaT('reader.loading'") && legalReader.includes("muneaT('reader.loadError'"),
  'The in-App legal reader must resolve the locale-aware page and localize its loading and failure states');
assert(app.includes("fetchJsonDocument('src/i18n/catalog-manifest.json')") && app.includes("fetchJsonDocument('legal/manifest.json')"),
  'The App legal reader must use the catalog and legal-review manifests as its routing authority');
assert(app.includes('legalRegion: trustedLegalRegion()') && !legalRoutingSource.includes('countryCode'),
  'Legal routing must consume only the explicit trusted legalRegion and must never infer it from country or language');
const draftGate = app.match(/function isLocalI18nDraftPreview\(\) \{[\s\S]*?\n\}/)?.[0] || '';
assert(draftGate.includes('localOrigin') && draftGate.includes('config.enabled === true') && draftGate.includes('requestedLocale === muneaLocale()'),
  'Unreviewed localized legal drafts must be limited to an explicit local i18n preview');
assert(app.includes('captureTrustedLocaleContext(response)') && app.includes('response.store && response.store.account'),
  'The legal region may be captured only from the backend account-bootstrap response, not from the active UI locale');
assert(privacy.includes('目前機房位於日本東京'), 'Privacy disclosure must identify the current Tokyo data region');
assert(!privacy.includes('目前機房位於澳洲'), 'Privacy disclosure must not retain the retired Sydney production region');
const connectCall = app.match(/async function connectCall\(\) \{[\s\S]*?\n\}/)?.[0] || '';
assert(connectCall.indexOf('LiveVoice.prime()') < connectCall.indexOf('setCallDialing(true)'), 'Call button must not show dialing before microphone and credit preflight');
const creditRefreshIndex = connectCall.indexOf('creditState = await refreshServerCredits()');
const zeroCreditIndex = connectCall.indexOf("throw new Error('insufficient_credits')");
const gatewayAcquireIndex = connectCall.indexOf('await CallControl.acquire(');
const productionDialingIndex = connectCall.indexOf('setCallDialing(true)', zeroCreditIndex);
assert(creditRefreshIndex >= 0 && creditRefreshIndex < zeroCreditIndex, 'Server credit balance must be checked before a zero-credit call is rejected');
assert(zeroCreditIndex >= 0 && zeroCreditIndex < gatewayAcquireIndex && gatewayAcquireIndex < productionDialingIndex, 'Production dialing must start only after credits and Gateway acceptance');
assert(connectCall.includes('setTimeout(__muneaShowCallCreditBlocked, 0)'), 'Credit rejection must open the explanatory credit or plan dialog');
assert(connectCall.includes('if (!developmentDirectCall)') && connectCall.includes('Promise.race([') && connectCall.includes('setTimeout(resolve, 1200)'), 'Family relay lookup must not block development calls or delay production dialing indefinitely');
assert(/if \(!LiveVoice\.prime\(\)\) \{\s*setCallPreflightPending\(false\)/.test(connectCall), 'Microphone failure must leave the preflight state without showing dialing');

// 點數是否足夠只在後端靜默判斷；畫面不得出現「查點數」字樣，只維持一般撥號觀感（Edward 2026-07-20拍板）。
assert(!connectCall.includes('確認可用點數中') && !connectCall.includes('正在確認帳號與可用點數'), 'Credit preflight must run silently: the button and caption must not show checking-credits copy to the caller');
assert(!/setCallPreflightPending\([^)]*點數/.test(connectCall) && !/setCallHint\([^)]*點數/.test(connectCall), 'No preflight busy label or caption may mention credits while the check is still running');
// 開發者 Gateway 模式（真登入、非直連）測試帳號不能被 0 點卡住；正式用戶（非開發者旁路）依然照擋。
assert(connectCall.includes("if (availableCredits <= 0 && !isGatewayDeveloperProfile()) throw new Error('insufficient_credits');"), 'Only the developer Gateway profile may skip the zero-credit block; production callers must still be stopped');

// 通話狀態卡（2026-07-23 排隊／全滿 → 2026-07-24 Edward 拍板 P0 擴成通用失敗卡 →
// 2026-11-09 Edward 拍板拿掉「先用文字聊」出口）：排隊要顯示第幾位或準備中敘事＋
// 帶粗略等待時間；隊伍全滿要明講請稍後再試；撥號各種失敗一律要有看得見的卡，不能只寫進被
// CSS 藏起來的 #chatCaption；排隊／前置連線中都必須能取消（按通話鍵、離開聊聊頁、切走 App 三條路都要真取消）。
assert(html.includes('id="busyCard"') && html.includes('id="busyCardBtn"'), 'Busy card markup must exist on the call screen');
assert(!html.includes('id="busyCardAlt"'), 'Munea is voice-only — the busy card must not keep a text-chat fallback exit button');
assert(css.includes('.busy-card'), 'Busy card styles must exist');
assert(app.includes("showBusyCard('queued', queue)"), 'Queued gateway responses must surface the busy card with the full queue payload (position and eta_s), not just a bare position number');
assert(app.includes("showBusyCard('full')"), 'A full queue must surface the explicit busy-try-later card');
assert(zhCatalog['voice.queue.fullTitle'] === '現在忙線中' && zhCatalog['voice.queue.fullBody'].includes('請稍後再試試看'), 'Full-queue catalog copy must say busy-try-later in plain language');
assert(app.includes("muneaT('voice.queue.pending'") && app.includes("muneaT('voice.queue.wait'"), 'Queued call button and hidden fallback hint must follow the App language');
const busyCardFallbackBody = app.slice(
  app.indexOf('function showBusyCard(mode, payload)'),
  app.indexOf('function formatQueueEta'),
);
assert(busyCardFallbackBody.includes("muneaT('voice.queue.fullTitle'") && busyCardFallbackBody.includes("'voice.queue.fullBody'"), 'Busy-card fallback copy must stay localized even before renderer-copy initialization');
assert(/if \(\(callDialing \|\| callPreflightPending\) && !callConnected\)/.test(app), 'Tapping the call button must cancel while queued (preflight pending), not only while dialing');
assert(app.includes('if (callConnected || callDialing || callPreflightPending)'), 'Leaving the call screen while queued must hang up and release the queue slot');
// 2026-11-16：背景收線改由 releaseCallForBackground 自己做（結束原因記 background_release），
// 不再替使用者按一次通話鍵（那會被記成使用者自己掛的）。排隊中離開一樣要放掉排隊位子。
assert(/function releaseCallForBackground\(source\) \{\s*if \(!\(callConnected \|\| callDialing \|\| callPreflightPending\)\) return false;/.test(app)
  && app.includes('try { releaseCallForBackground(source); } catch (e) {}'), 'Backgrounding the App while queued must cancel the queue slot');
assert(app.includes("if (reason === 'call_cancelled')"), 'A user-initiated cancel must exit quietly instead of reporting a busy failure');

// 排隊敘事＋等待時間人話化（2026-07-24 P0）：position<=1 要用「準備中」講法而不是誤導的「排第 1 位」；
// eta_s（後端一直都有算，之前被前端丟掉）要轉成粗略區間，不給會顯得說謊的精確倒數。
assert(app.includes('function formatQueueEta(') && app.includes("if (n < 90) return 'soon';") && app.includes('if (n <= 600) return Math.ceil(n / 60);'),
  'Queue ETA must be bucketed into a soon/minutes/none narrative from queue.eta_s, not shown as a raw countdown');
assert(app.includes("preparing = position <= 1") && busyCardFallbackBody.includes("'voice.queue.preparingWithCompanion'"),
  'Position 1 must use a preparing narrative instead of the misleading "you are #1 in line" framing');
assert(busyCardFallbackBody.includes("'voice.queue.note'"), 'The queue note must use the localized softened stay-on-screen phrasing instead of the old "leaving cancels the queue" warning');

// 收音回饋（2026-12-20 新設計；前身是 8/10 的「點線」波紋）：長輩開口，麥克風鍵透出奶油黃。三條規矩：
//   ① 顏色的深淺由 #chatMic 的 --voice 控制，樣式要真的接著它（少一邊就整個沒反應）
//   ② 關著麥克風時一律不亮，不能畫面寫「我聽不到」又亮起來
//   ③ 只有長輩的聲音會讓它亮：她出聲時歸零（反向守門——舊寫法 playLevel 必須永遠消失）
assert(/getElementById\('chatMic'\)[\s\S]{0,120}setProperty\('--voice'/.test(app) && /#chatMic::before \{[^}]*opacity: var\(--voice, 0\)/.test(css),
  'The microphone button must show the caller\'s voice: FaceWave writes --voice on #chatMic and the stylesheet must use it');
assert(/#chatMic\.off::before \{ opacity: 0; \}/.test(css), 'A muted microphone button must never light up');
const faceWaveStarts = app.match(/FaceWave\.start\(/g) || [];
const faceWaveStartsNoArgs = app.match(/FaceWave\.start\(\s*\)/g) || [];
assert(faceWaveStarts.length > 0 && faceWaveStarts.length === faceWaveStartsNoArgs.length,
  'FaceWave.start() must take no audio source — passing one (e.g. LiveVoice.playLevel) lets her own voice light the microphone button');
assert(/gate\(micLevel, herVoiceOn\) \{\s*if \(herVoiceOn\) return 0;/.test(app),
  'FaceWave.gate must return zero whenever she is speaking');
assert(app.includes('this.gate(mic, her)') && app.includes('speechActive()'),
  'The voice level must be gated through speechActive(), the single source of truth for "is she speaking right now"');

// 無聲失敗全部接上看得見的卡（2026-07-24 Edward 拍板 P0）：登入失效／帳號未就緒／服務設定異常／暖機超時／
// 斷線重連失敗／連線逾時／影像席位全滿／拿不到麥克風，過去全部只寫進被藏起來的 #chatCaption，等於零回饋。
assert(app.includes('function showCallStatusCard(stateOrOptions)'), 'A generic visible localized failure card function must exist for non-queue call failures');
const statusCardKeys = ['voice.call.authExpiredTitle', 'voice.call.accountPreparingTitle', 'voice.call.serviceUpdatingTitle', 'voice.call.unavailable', 'voice.call.activationPendingTitle', 'voice.call.readinessPendingTitle', 'voice.call.disconnectedTitle', 'voice.call.microphonePermissionTitle'];
statusCardKeys.forEach(key => assert(zhCatalog[key], `Failure card catalog key missing for: ${key}`));
assert(rendererCopySource.includes("action: 'reopen-auth'") && app.includes("action === 'reopen-auth'") && app.includes('openAuthSheet()'),
  'An expired session must offer a one-tap re-login action on the visible card, not just a hidden caption');
assert(app.includes("showCallStatusCard('activationPending')"), 'The gateway activation timeout must also surface a visible localized card, matching the other silent-failure fixes');
assert(app.includes("muneaT('voice.call.dialing'") && app.includes("muneaT('voice.call.offline'"), 'Call control labels and presence state must use the locale catalog');
// 聊聊頁上方那句大字（2026-12-20）：只准 renderChatSay() 一個地方寫，而且要說實話——
// 沒接通不寫「我在聽」、麥克風關著一律寫聽不到、掛斷後靜音歸零、重接時不准偷偷打開麥克風。
{
  const say = app.match(/function renderChatSay\(\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert((app.match(/\.fn-status/g) || []).length === 1 && say.includes("querySelector('.fn-status')"), 'Only renderChatSay() may write the headline on the call screen');
  assert(/else if \(inCall && micMuted\) text = voiceRuntimeCopy\('microphoneMutedHint'\);\s*else if \(inCall && CHAT_SAY_KEYS/.test(say), 'A muted microphone must win over "I am listening", and call states may only show during a call');
  assert(/if \(!connected\) \{\s*setMicMuted\(false\);/.test(app), 'Hanging up must clear the muted state');
  assert(app.includes('this.micOpen = !!open && !micMuted;'), 'Reconnecting must not silently re-open a microphone the caller turned off');
  // 她固定在同一個位置（12/19 Edward）：只有眨眼和嘴型，不准縮放、上下動、歪頭。
  const face = fs.readFileSync('web/src/companion-face.js', 'utf8');
  assert(!/style\.(transform|scale|translate|rotate|top|left)\s*=/.test(face), 'The companion must stay still: no code may move or scale her');
  assert(/\.face-screen\.flat-mode \.face-bg > :not\(\.flat-face\) \{[^}]*opacity: 0 !important;[^}]*transition: none !important;/.test(fs.readFileSync('web/src/styles.css', 'utf8')),
    'The old picture behind the companion must vanish at once: fading it out shows a ghost on the first visit to Chat');
}
['auth.chatSignInRequired', 'voice.caption.enabled', 'voice.caption.disabled', 'accessibility.markComplete'].forEach(key => {
  assert(zhCatalog[key], `Dynamic App catalog key missing for: ${key}`);
});
assert(/muneaT\(\s*'auth\.chatSignInRequired'/.test(app) && app.includes("muneaT('voice.caption.enabled'") && app.includes("muneaT('voice.caption.disabled'"),
  'Sign-in and caption feedback must be rendered from the active locale catalog');
assert(app.includes("muneaT('accessibility.markComplete'"), 'Task completion controls must expose a localized accessible label');
const runtimeVoiceKeys = [
  'voice.runtime.playbackBlocked',
  'voice.runtime.audioOnlyFallback',
  'voice.runtime.microphoneTapToResume',
  'voice.runtime.listening',
  'voice.runtime.reconnecting',
  'voice.runtime.microphonePermission',
  'voice.runtime.heard',
  'voice.runtime.thinking',
  'voice.runtime.didNotHear',
  'voice.runtime.recordingTapWhenDone',
  'voice.runtime.microphoneMuted',
  'voice.runtime.microphoneMutedHint',
  'voice.runtime.recoveredTitle',
  'voice.runtime.recoveredBody',
  'voice.runtime.degradedTitle',
  'voice.runtime.degradedBody',
];
runtimeVoiceKeys.forEach(key => assert(zhCatalog[key], `Voice runtime catalog key missing for: ${key}`));
// Munea 只有語音，拿不到麥克風一律接清楚的提示卡＋再試一次，不再跳系統文字輸入框（2026-11-09）。
// 只檢查麥克風失敗這條線的 bare prompt()（看診口袋問題 window.prompt('visit.promptQuestion'...) 是另一個功能、不是這次要拿掉的東西）。
assert(!app.includes('const s = prompt(muneaT('), 'Microphone failures must not fall back to a native prompt() text box');
['voice.call.microphoneBlockedTitle', 'voice.call.microphoneBlockedNote'].forEach(key =>
  assert(zhCatalog[key], `Microphone-blocked catalog key missing for: ${key}`));
assert(app.includes("showCallStatusCard('microphoneBlocked')"),
  'Voice-note upload failure, unsupported device, and getUserMedia rejection must all surface the microphone-blocked card');
assert(app.includes('function setLocalizedRuntimeHint(state, busy = false)')
  && app.includes('function setLocalizedRuntimeCaption(state)'),
  'Voice runtime hints and recovery captions must use named localized renderers');
const voiceRuntimeCopyBlock = app.slice(
  app.indexOf('const VOICE_RUNTIME_KEYS'),
  app.indexOf('function setLocalizedRuntimeHint(state, busy = false)'),
);
assert(voiceRuntimeCopyBlock && !/\p{Script=Han}/u.test(voiceRuntimeCopyBlock),
  'Voice runtime state mapping must contain catalog keys only, without inline Han fallback copy');
assert(rendererCopySource.includes('function voiceRuntimeText(state)')
  && rendererCopySource.includes('function voiceRuntimeCaption(state)'),
  'Voice runtime text and recovery captions must be owned by the shared renderer-copy module');
assert(!/setCallHint\(\s*['"`][^'"`\r\n]*\p{Script=Han}/u.test(app),
  'Call runtime hints must not bypass the locale catalog with inline Han copy');
assert(!/setCaption\(\s*['"`][^'"`\r\n]*\p{Script=Han}/u.test(app),
  'Call recovery captions must not bypass the locale catalog with inline Han copy');
assert(app.includes('function applyTaskAccessibilityLabels()') && /refreshLocalizedDynamicUi\(\)[\s\S]*?applyTaskAccessibilityLabels\(\)/.test(app),
  'Task completion accessibility labels must refresh after the active App locale changes');
assert(app.includes('function localizeAuthTerms()') && /refreshLocalizedDynamicUi\(\)[\s\S]*?localizeAuthTerms\(\)/.test(app),
  'The complete auth terms disclosure and close label must refresh with the active App locale');
[
  'medication.duration.days',
  'medication.duration.longTerm',
  'medication.action.added',
  'medicationReminder.dueSay',
  'medicationReminder.description',
  'medicationReminder.speech',
  'medicationReminder.takenToast',
  'medicationManager.scheduleMultiple',
  'medicationManager.addOpen',
  'medicationManager.removeSlot',
  'medicationManager.addedToast',
].forEach(key => assert(zhCatalog[key], `Medication surface catalog key missing for: ${key}`));
assert(app.includes('function localizeMedicationSurfaces()')
  && /refreshLocalizedDynamicUi\(\)[\s\S]*?localizeMedicationSurfaces\(\)/.test(app),
  'Medication manager and due-reminder surfaces must refresh when the App locale changes');
// 反向守門升級（2026-07-31）：中文專用的 muneaIsCleanZhText 已整支退場，改成跟著語系走的
// muneaIsCleanSpeechText。原本只盯藥名那一處，現在直接禁止整份 app.js 再長回中文專用寫法。
assert(/async function aiAddMedReminder[\s\S]*?muneaIsCleanDisplayText\(rawName\)/.test(app)
  && !app.includes('muneaIsCleanZhText')
  && app.includes('const MUNEA_SPEECH_RULES = {')
  && /MUNEA_SPEECH_RULES\s*=\s*\{[\s\S]{0,600}?\bja:[\s\S]{0,400}?\ben:[\s\S]{0,400}?\bes:/.test(app),
  'Voice-created medication names must accept safe English, Japanese, and Spanish text, and the text guard must stay locale-aware for all four locales');
assert(app.includes('function canonicalMedicationSlot(slot)')
  && app.includes("import './i18n/medication-schedule.js'")
  && app.includes("'after-breakfast': '早餐後'")
  && app.includes("'after-lunch': '午餐後'")
  && app.includes("'after-dinner': '晚餐後'")
  && app.includes('window.MuneaMedicationScheduleI18n?.normalizeSlot(label)')
  && app.includes('function canonicalMedicationDuration(duration)')
  && app.includes('window.MuneaMedicationScheduleI18n?.normalizeDuration(raw)')
  && /async function aiAddMedReminder[\s\S]*?shared\.spokenDuration\(a && a\.days\) : canonicalMedicationDuration\(a && a\.days\)/.test(app)
  && app.includes('function localizedMedicationDuration(duration)')
  && app.includes('function medicationReminderSpeech(medication)'),
  'Medication storage identifiers, visible durations, and spoken reminders must stay locale-aware');
assert(
  medication.includes('shared.durationDays(med.days)') && fs.readFileSync('web/src/notify.js', 'utf8').includes('shared.durationDays(med.days)'),
  'Medication scheduling must honor one-day and arbitrary finite treatments from voice actions',
);
const medicationManagerUi = app.slice(
  app.indexOf("const setReminders = $('#medEntrySettings')"),
  app.indexOf("if ($('#medEntryStatus'))"),
);
const medicationReminderUi = app.slice(
  app.indexOf('function fireMedReminder(med)'),
  app.indexOf('setInterval(checkDueMeds'),
);
assert(!/toast\(['"`](?:拿掉了|這張照片讀不到|先寫藥名|點一下什麼時候吃|記下了，藥吃了|好，10 分鐘後)/.test(
  medicationManagerUi + medicationReminderUi,
),
  'Medication manager and due-reminder feedback must not bypass the locale catalog');
assert(css.includes(':is(html:lang(en), html:lang(es)) .reader-card :is(p, li)'),
  'English and Spanish legal copy must use natural left alignment instead of stretched CJK justification');
[
  'common.today',
  'medication.takeName',
  'medication.taskProgress',
  'visit.defaultTitle',
  'visit.defaultNote',
  'event.familyTitle',
  'event.arriveOnTime',
  'home.walkProgressMet',
  'home.walkProgress',
  'home.walkGoalMet',
  'home.walkSteps',
].forEach(key => assert(zhCatalog[key], `Home task catalog key missing for: ${key}`));
assert(app.includes('function localizedMedicationSlot(slot)')
  && app.includes("muneaT('medication.taskProgress'")
  && app.includes("muneaT('visit.defaultTitle'")
  && app.includes("muneaT('event.familyTitle'")
  && app.includes("muneaT('home.walkProgressMet'"),
  'Medication, visit, family-event, and walking cards must render from the active locale catalog');
assert(app.includes("muneaLocale() === 'zh-TW'")
  && app.includes("sub.removeAttribute('data-i18n')")
  && app.includes("chip.removeAttribute('data-i18n')"),
  'Multilingual medicine names must not be truncated at the first word, and state-owned walking output must not be overwritten by static DOM localization');
assert(app.includes('function muneaIsCleanDisplayText(raw, maxLength = 160)')
  && /function muneaSafeDisplayText[\s\S]*?muneaIsCleanDisplayText\(s, maxLength\)/.test(app),
  'Stored user-visible names must accept safe multilingual text instead of applying the Chinese-only ASR guard');
assert(app.includes("!/[\u005cp{L}\u005cp{N}]/u.test(meaningful)")
  && app.includes('https?:\\/\\/'),
  'The multilingual display guard must accept Unicode letters while rejecting URL-like and control-character payloads');
assert(/refreshLocalizedDynamicUi\(\)[\s\S]*?renderDailyTasks\(\)[\s\S]*?renderStatusCharts\(true\)/.test(app),
  'Locale changes must rerender daily tasks and locale-formatted chart weekday labels');
assert(app.includes("new Intl.DateTimeFormat(muneaLocale(), { weekday: 'narrow' })")
  && /function _visitDayShort[\s\S]*?new Intl\.DateTimeFormat\(muneaLocale\(\)/.test(app),
  'Weekday labels and visit dates must use the active locale instead of fixed Chinese date text');

// Munea 只有語音、沒有打字聊天（Edward 2026-11-09 拍板拿掉全滿出口與麥克風失敗時的文字輸入框）：
// 整個文字聊天後備面板與它的生命週期函式都不應該再存在。
assert(!html.includes('id="textChatPanel"') && !html.includes('id="textChatLog"') && !html.includes('id="textChatInput"') && !html.includes('id="textChatSend"'),
  'The text-chat fallback panel markup must not exist — Munea is voice-only');
assert(!app.includes('function startTextFallbackChat(') && !app.includes('function sendTextFallbackMessage(') && !app.includes('function exitTextFallbackChat('),
  'The text-chat fallback lifecycle functions must not exist');
assert(!app.includes('startTextFallbackChat()') && !app.includes('exitTextFallbackChat()'),
  'Nothing may still call the removed text-chat fallback lifecycle functions');

const challengeSheet = html.match(/<div class="modal-mask" id="chalModal">([\s\S]*?)<div class="modal-mask" id="actDetailModal">/)?.[1] || '';
assert(challengeSheet, 'Missing challenge creation sheet');
assert(/class="range-row"[^>]*>\s*<input type="range" id="walkGoal"/.test(challengeSheet), 'Walk goal must use the visible range bar');
assert(/class="range-row"[^>]*>\s*<input type="range" id="quizN"/.test(challengeSheet), 'Quiz count must use the visible range bar');
assert(!/id="(?:walkGoal|quizN)"[^>]*(?:hidden|display\s*:\s*none)/.test(challengeSheet), 'Visible challenge sliders must not be hidden');
assert(!/class="step-(?:row|btn|val)"/.test(challengeSheet), 'Challenge sliders must not regress to stepper buttons');

const sendIndex = challengeSheet.indexOf('id="startChalBtn"');
const rewardIndex = challengeSheet.indexOf('id="rewardFields"');
assert(sendIndex > rewardIndex, 'Send invitation button must remain after the form fields');
assert(!/#(?:chalModal\s+)?#?startChalBtn[^\{]*\{[^\}]*position\s*:\s*(?:sticky|fixed)/s.test(css), 'Send invitation button must scroll with form content');
assert(!app.includes("$$('#chalModal .step-btn')"), 'Challenge stepper event handlers must stay removed');

const familyActivitySection = html.match(/id="newChalBtn"[\s\S]*?<div class="sec-head"><div><h2[^>]*>全家狀態/)?.[0] || '';
assert(familyActivitySection.includes('id="actEmpty"'), 'Family activities must keep a real empty-state anchor');
assert(!familyActivitySection.includes('class="quest-card'), 'Family activities must not ship hard-coded demo cards');
assert(!html.includes('id="demoEventDate"') && !app.includes('fixDemoEventDate'), 'Retired demo activity dates must stay removed');
assert(app.includes('function updateActEmpty()') && app.includes('empty.parentNode.insertBefore(card, empty.nextSibling)'), 'Real activity cards must render from the empty-state anchor');
assert((app.match(/updateActEmpty\(\);/g) || []).length >= 4, 'Family activity empty state must update after render, delete, restore, and expiry');
assert(/\.quest-empty[^{}]*\{[^}]*background: var\(--card\)/s.test(css), 'Family activity empty state must remain visibly styled (a white card like every other block)');
// 家人頁（2026-12-20 新設計）：手指在柱圖上滑是看每一天，不能同時換成下一位家人；今天的不寫「今天」，舊的一定要寫是哪天的
assert(/const onChart = e => [^\n]*closest\('\.st-bars'\)/.test(app) && /touchstart', e => \{ if \(onChart\(e\)\) return;/.test(app),
  'Dragging on a family trend chart must not also switch to the next family member');
assert(app.includes("rv.day !== '今天' ? ' · ' + muneaEscapeHtml(famDayLabel(rv))"),
  'A family status that is not from today must say which day it is from');

assert(!html.includes('id="authProviderText"'), 'Account card subtitle must stay removed');
// 2026-12-19：樣式檔後面補值的 :root 併回最上面的正本（變數只准在一處定義）。這個變數實際生效的值
// 從 2026-11-21「長輩看得清楚」那次起就是 19px（當時是後面那個 :root 把 16px 蓋掉），併回去之後正本直接寫 19px。
assert(css.includes('--fs-action-primary: 19px;') && !css.includes('--fs-action-primary: 16px;'),
  'Primary action typography token must be defined once, at the 19px set on 2026-11-21');
assert((css.replace(/\/\*[\s\S]*?\*\//g, '').match(/:root\s*\{/g) || []).length === 1,
  'Design tokens live in a single :root at the top of styles.css; do not reopen :root further down to patch values');
// 2026-12-20：清舊樣式時「本週摘要」的基底樣式一起被清掉，畫面上露出瀏覽器原始的灰框按鈕，自動檢查都沒抓到。
assert(css.includes(':where(button) { border: none; background: none;'),
  'Keep the zero-specificity button base so a button without its own styles never shows the raw browser look');
// 2026-12-20：iPhone 算「剛好包住內容」的寬度時，不看 flex 的基準寬，只看 width。圓點沒寫 width，
// 標籤就少算 8px，「你還沒開始走」明明放得下卻斷成兩行；電腦瀏覽器看不出來，只能靠這條擋。
assert(!/flex: 0 0 \d+px; height:/.test(css),
  'A fixed-size dot or badge must set width as well as flex-basis (WebKit ignores flex-basis when sizing fit-content parents)');
assert(/\.auth-primary\s*\{[^}]*font-size:\s*var\(--fs-action-primary\)/s.test(css), 'Sign-in button must use the primary action typography token');
assert(/class="ic auth-ava-placeholder"[^>]*>[\s\S]*?<circle cx="12" cy="7" r="4"\/>[\s\S]*?<path d="M6 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"\/>/.test(html), 'Guest avatar must use the latest centered account-person icon');
assert(/\.auth-ava \{[^}]*background: var\(--tint-ning\);[^}]*color: var\(--ink-1\);/s.test(css), 'The account avatar must keep a dark icon on the lavender circle');
assert(/\.auth-ava \.auth-ava-placeholder\s*\{[^}]*width:\s*26px;[^}]*height:\s*26px;[^}]*stroke-width:\s*2;/s.test(css), 'Guest avatar icon size and stroke must remain aligned');
assert(/\.auth-ava-img\[hidden\]\s*\{\s*display:\s*none(?:\s*!important)?;\s*\}/s.test(css), 'Hidden account image must not displace the centered guest icon');
assert((html.match(/id="memBadge"/g) || []).length === 1 && !html.includes('authDevBadge'), 'Account card must render exactly one plan or TEST badge');
assert(app.includes('function authDisplayName(state)') && /name:\s*userMetadata\.name/.test(auth), 'Signed-in account card must receive and display the Google or Apple name');
assert(/\.auth-title\s*\{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/s.test(css), 'Long account names and translated guest labels must wrap instead of truncating');
// 2026-07-31 #463 Edward「登出改次要鍵」：守的是意圖，不是某一版的顏色——
// ①是一顆好按的實體按鍵（2026-12-20 新設計：48px、白底膠囊）②不得使用主要動作的填色 ③字要讀得清楚。
assert(/\.set-signout \.auth-secondary \{[^}]*min-height: 48px;[^}]*background: var\(--card\);[^}]*color: var\(--ink-1\);/s.test(css),
  'Sign-out must stay a real, easy-to-tap secondary button');
assert(!/\.auth-secondary\s*\{[^}]*background:\s*var\(--btn-(?:green|1-bg)\)/s.test(css),
  'Sign-out must never take the primary action fill — it is a secondary action');
assert(contrastRatio('#17171A', '#FFFFFF') >= 4.5,
  'Sign-out label must keep AA small-text contrast — our readers are seniors');
/* 首頁那張卡要轉達「真的家人帶話」（Edward 2026-07-31）
 *
 * 原本這裡是撈家人動態牆的第一則、用比對句子的方式猜哪句是傳話——中文改一個字就失靈、
 * 換成英日西整條認不出來；而真正的傳話當時只在通話時唸，首頁根本看不到。
 * 這幾條守的是接線本身：資料要來自傳話接口、要在進首頁與登入後主動去拿、
 * 上面講了下面就不要重複講、話太長不能默默切掉。 */
assert(!app.includes('function _muneaFamilyRelayGreeting')
  && /function homeRelayText\(relay\)[\s\S]{0,500}?relay\.content[\s\S]{0,300}?relay\.senderLabel/.test(app)
  && !/function homeRelayText\(relay\)[\s\S]{0,500}?(?:loadFeed\(\)|要我提醒你\[)/.test(app),
  'The butler card must read the relay record itself, not sniff the family feed by pattern-matching Chinese copy');
assert(/async function syncHomeFamilyRelay\(\)[\s\S]{0,800}?claimNextFamilyRelay\(\)/.test(app),
  'The home butler card must pull the real relay from the family-relay endpoint');
assert(/if \(id === 'home'\) \{[^}]*syncHomeFamilyRelay\(\)/.test(app)
  && /syncProfileNudge\(\);[\s\S]{0,200}?syncHomeFamilyRelay\(\)/.test(app),
  'Relays must be fetched when the user lands on home and right after sign-in, not only during a call');
// 沒有確認鍵（Edward 2026-07-31）：話送到眼前就算送到，長輩不必為了讓它消失而學按什麼。
// 消失靠的是日子往前走——聊過天、有新的一則、或放到隔天。
assert(!app.includes('ackHomeFamilyRelay') && !html.includes('bcRelayAck'),
  'The relay card must not ask the reader to tap a confirmation button');
assert(/async function syncHomeFamilyRelay\(\)[\s\S]{0,1200}?finishFamilyRelayClaim\(relay, 'ack'\)/.test(app),
  'Showing the relay must report delivery back to the cloud, otherwise it will be re-sent forever');
assert(/function loadHomeRelay\(\)[\s\S]{0,600}?HOME_RELAY_TTL_MS[\s\S]{0,300}?munea\.lastChatAt/.test(app),
  'A shown relay must fade on its own: superseded by a chat, by a newer message, or by the next day');
// 2026-12-19 新設計：首頁「幫你留意」輪播拿掉，家人帶話只在寧寧卡講一次、而且永遠是第一則；
// 家人動態（含蘋果審核要求的移除／檢舉）搬到家人頁。動態牆是空的就整張收起來——不准編示範句子當真。
const homeSlides = app.match(/function buildHomeSlides\([\s\S]*?\n\}/)?.[0] || '';
const familyFeed = app.match(/function renderFamilyFeed\([\s\S]*?\n\}/)?.[0] || '';
assert(/const slides = \[\];\s*const relayText = homeRelayText\(_muneaHomeRelay\);\s*if \(relayText\) slides\.push\(\{ kind: 'relay'/.test(homeSlides),
  '家人帶話一定要排在寧寧卡第一則，其他提醒都讓路');
assert(/HOME_SLIDE_MAX = 3;/.test(app) && /slides\.slice\(0, HOME_SLIDE_MAX\)/.test(homeSlides),
  '寧寧卡最多三則，不能越疊越多');
assert(!homeSlides.includes('loadFeed(') && !homeSlides.includes('demoRelay') && !familyFeed.includes('demoRelay'),
  '寧寧卡不能拿家人動態猜傳話，也不能拿「家人說週末回去看你」那種示範句子當真');
assert(/card\.hidden = !rows\.length/.test(familyFeed) && familyFeed.includes('data-remove=') && familyFeed.includes('data-report='),
  '家人動態空的要收起來；有的時候每一則都要能移除與檢舉（蘋果審核要求）');
assert(!/要我提醒你/.test(homeSlides + familyFeed),
  'Neither the home card nor the family feed may sniff relays by matching Chinese sentence patterns');
assert(/\.butler-card\.has-relay \.bc-msg-t \{[^}]*-webkit-line-clamp: 4/s.test(css)
  && /\.butler-card\.has-relay\.relay-open \.bc-msg-t \{[^}]*-webkit-line-clamp: unset/s.test(css),
  'Relay text must show up to four lines and stay fully readable via the show-all control');
['home.relayMore', 'familyCircle.someoneInFamily'].forEach(key =>
  assert(zhCatalog[key], `Relay surface catalog key missing for: ${key}`));
// 送出提示不能再說「下次聊聊時轉達」——傳話現在一開 App 就看得到，那句話已經不是事實
assert(!/下次聊聊/.test(zhCatalog['familyCircle.relayQueuedToast'] || ''),
  'The relay-sent confirmation must match the new behaviour: the message shows on home, not only during the next call');
// 方案標籤跟著方案名走（2026-12-20 新設計：帳號與方案同一張卡；2026-12-29 收成一列「Plus 方案・還有 72 分鐘 ›」）；已經寫方案名，所以只有開發測試帳號才亮出來。
assert(/<button class="plan-row" id="managePlanBtn"[^>]*><span class="pc-head">[\s\S]{0,60}?id="pcHeadTitle"[\s\S]{0,60}?id="pcBig"[\s\S]{0,60}?id="memBadge"[^>]*>[^<]*<\/span><\/span>/.test(html)
  && /\.pc-head \.mem-badge:not\(\.test\) \{ display: none; \}/.test(css),
  'The plan badge sits next to the plan name and only shows for development test accounts');
assert(/\.auth-actions\s*\{[^}]*justify-content:\s*center/s.test(css),
  'With only one button left, the account-card action column must stay vertically centered');
assert(/\.mem-badge \{[^}]*background: var\(--soft\);[^}]*color: var\(--ink-1\);/s.test(css), 'Plan and TEST badges share one quiet grey chip with ink text');

/* 程式會依狀態改寫的文字，不可以同時掛 data-i18n（2026-08-01 同一天踩兩次）
 *
 * 畫面上有一個一直在巡邏的翻譯層（dom-localizer 的 MutationObserver）：只要有元素被重新
 * 加進畫面，它就對那些帶 data-i18n 的節點無條件套用翻譯值。所以「程式算出來的文字」＋
 * 「data-i18n」放在同一個元素上，結果永遠是後者贏——而且是在使用者眼前被蓋回去。
 *
 * 早上：蘋果健康那行說明永遠寫著「目前未同步」（程式其實有四種說法）。
 * 下午：情緒卡點「愉悅」，上面永遠停在「平靜」（連下面那句陪伴語也一起卡住）。
 *
 * 這類元素的翻譯要走程式裡的 t()／muneaUiT()，切語言時靠 munea:locale-ready 重畫。 */
[
  ['bcSlides', '首頁寧寧卡的內容（家人帶話／心情回話／看診／用藥，依現況算）'],
  ['taskProgress', '首頁「今天的計畫」做完幾件'],
  ['greetBig', '首頁問候（時段＋他的稱呼）'],
  ['stConnectMsg', '狀態頁連線卡（沒連／連了讀不到／只讀到一部分，三種說法）'],
  ['medSub', '狀態頁用藥卡的下一次要吃什麼'],
  ['cnHealthHelp', '蘋果健康的說明（依連線狀態四選一）'],
].forEach(([id, why]) => assert(
  new RegExp(`id="${id}"(?![^>]*data-i18n)`).test(html),
  `#${id} 不可以掛 data-i18n——${why}，掛了會被巡邏的翻譯層蓋回寫死的那一句`,
));

/* 情緒卡的陪伴語不可以替使用者宣稱他做過什麼（Edward 2026-08-01）
 *
 * 舊文案是「今天特別開心，還主動說想出去走走」「心情很好，剛剛還哼了首歌呢」——
 * 他只是點了一個表情，那些細節是憑空編的。長輩看到會以為 App 在亂記他的事。
 * 也不可以出現 AI 的名字：角色是使用者自己選的、名字會變。
 *
 * 現在的規則：只複述他點的那個心情詞 ＋ 我們真的做了的事（記下了／陪著你）。 */
['zh-TW', 'en', 'ja', 'es'].forEach((loc) => {
  const catalog = JSON.parse(fs.readFileSync(`web/src/i18n/${loc}.json`, 'utf8'));
  const moodKeys = Object.keys(catalog).filter((key) => key.startsWith('mood.'));
  moodKeys.forEach((key) => assert(
    !/\{companion\}/.test(catalog[key]),
    `${loc} 的 ${key} 帶了 AI 名字——角色是使用者選的、名字會變，情緒卡不該提`,
  ));
  // 已經編過的那幾句，一個字都不准回來。
  // 老實說：這道門擋得住回歸，擋不住「新發明的」編造——那最後要靠人看。
  // 所以另外綁兩件可以機器判的事：長度上限、以及必須複述他點的那個心情詞。
  const INVENTED = [
    /主動說/, /還哼/, /哼了/, /話比較少/, /有記著/, /膝蓋/,
    /wanted to go/i, /humming/i, /been quieter/i, /soreness/i,
    /散歩に行きたい/, /鼻歌/, /口数が少ない/, /膝の/,
    /te apetecía/i, /tarareabas/i, /has hablado menos/i, /rodilla/i,
  ];
  // 每個心情備了四句輪流出（Edward 2026-08-01：不要等 AI 現寫、就用固定用語輪換）。
  // 四句每一句都要過同一關——只驗第一句等於後三句沒人看。
  ['happy', 'pleasant', 'calm', 'low', 'anxious', 'angry'].forEach((mood) => {
    const variants = [`mood.note.${mood}`, `mood.note.${mood}.2`, `mood.note.${mood}.3`, `mood.note.${mood}.4`];
    variants.forEach((key, index) => {
      const note = catalog[key];
      // 第一句是必備的；輪換的後三句允許缺（缺了就少一句可輪，不算壞）
      if (index === 0) assert(note, `${loc} 缺 ${key}`);
      if (!note) return;
      INVENTED.forEach((pattern) => assert(
        !pattern.test(note),
        `${loc} 的 ${key} 又在替他宣稱做過什麼（${pattern}）——他只是點了一個表情`,
      ));
      // 中日一個字塞得下的資訊量，拉丁文字要用兩三倍的字元寫，門檻不能共用一個數字
      const cap = (loc === 'en' || loc === 'es') ? 64 : 26;
      assert(note.length <= cap, `${loc} 的 ${key} 太長了（${note.length}／上限 ${cap}）——這格只該有「他點的心情＋我們做了什麼」`);
      // 拉丁語系的標籤是大寫開頭、句子裡多半小寫，比對要忽略大小寫
      const label = catalog[`mood.${mood}`];
      const word = String(label || '').split(/[／/]/)[0].trim().toLowerCase();
      assert(word && note.toLowerCase().includes(word),
        `${loc} 的 ${key} 沒有複述他點的「${label}」——這格的規則是只講他選的那個詞`);
    });
    // 輪換要真的有東西可輪：同一個心情至少三句、而且不可以有兩句一模一樣
    const lines = variants.map((key) => catalog[key]).filter(Boolean);
    assert(lines.length >= 3,
      `${loc} 的「${catalog[`mood.${mood}`]}」只有 ${lines.length} 句——點兩次就會看到重複的話`);
    assert(new Set(lines).size === lines.length,
      `${loc} 的「${catalog[`mood.${mood}`]}」有兩句寫成一樣的——輪換會看起來像壞掉`);
  });
});

/* 「吃多久」五顆必須一行放得下、而且字不可以被切掉（Edward 2026-08-01）
 *
 * 為什麼要有這道門：日文的「14日分」比中文的「14 天」寬，第一版沒替日文縮字級，
 * 正式機上被切成「14…」——而我當時的檢查是比 scrollWidth 跟 clientWidth，
 * 加了省略號之後這兩個數字會相等，**永遠不會報**。所以這裡不比元素寬度，
 * 直接用字數估寬度。
 *
 * 估法（2026-08-01 用 Chrome 量出來校正過）：全形字約 1.0 個字級寬、
 * 半形字約 0.54、空白約 0.3（拿 Chrome 實際量到的三個最寬的字校正：
 * 英文 Long term 64px、英文 14 days 47px、西文 Puntual 47px）。留 3px 安全邊。
 * 可用寬度也是量出來的：前四顆 53px、最後一顆「長期」71px（375px 手機、
 * 五欄 6px 間距、左右各 2px 內距）。 */
const DURATION_FIT = {
  'zh-TW': { size: 15, keys: ['medication.duration7', 'medication.duration14', 'medication.duration30', 'medication.duration60'] },
  en: { size: 13, keys: ['medication.duration7', 'medication.duration14', 'medication.duration30', 'medication.duration60'] },
  ja: { size: 13, keys: ['medication.duration7', 'medication.duration14', 'medication.duration30', 'medication.duration60'] },
  es: { size: 13, keys: ['medication.duration7', 'medication.duration14', 'medication.duration30', 'medication.duration60'] },
};
function estimateTextWidth(text, fontSize) {
  return [...String(text)].reduce((sum, ch) => {
    if (/\s/.test(ch)) return sum + fontSize * 0.3;
    // 全形（中日文字、全形標點）約一個字級寬；其餘當半形
    return sum + fontSize * (/[　-鿿＀-￯]/.test(ch) ? 1 : 0.54);
  }, 0);
}
Object.entries(DURATION_FIT).forEach(([loc, spec]) => {
  const catalog = JSON.parse(fs.readFileSync(`web/src/i18n/${loc}.json`, 'utf8'));
  const check = (key, room) => {
    const text = catalog[key];
    assert(text, `${loc} 缺 ${key}`);
    const width = estimateTextWidth(text, spec.size);
    assert(width <= room - 3,
      `${loc} 的「${text}」放不進「吃多久」那一排（估 ${Math.round(width)}px／可用 ${room}px）`
      + '——五顆是固定一行，字太長會被切成「14…」。改短一點，或替這個語系縮字級');
  };
  spec.keys.forEach((key) => check(key, 53));
  check('medication.duration.longTerm', 71);
  // 「提前多久提醒」也是五顆一行，但那排是等分五欄（長字在中間、不在最後），
  // 每顆可用 54px。
  ['appointment.leadOnTime', 'appointment.lead30m', 'appointment.lead1h',
    'appointment.lead2h', 'appointment.lead1d'].forEach((key) => check(key, 54));
});
assert(/id="medDayChips"[^>]*class="[^"]*fit-row|class="[^"]*fit-row[^"]*"[^>]*id="medDayChips"/.test(html),
  '#medDayChips 少了 fit-row——少這個 class 五顆就會折成兩行');
assert(/class="[^"]*fit-row even[^"]*"[^>]*id="visitLeadChips"/.test(html),
  '#visitLeadChips 少了 fit-row even——少 even 會用「最後一顆放寬」的比例，中文的「1 小時」就會被切掉');

const authSheet = html.match(/<div class="modal-mask auth-sheet" id="authSheet"[\s\S]*?<\/div>\s*<!-- ===== 底部 5 分頁 ===== -->/)?.[0] || '';
assert(authSheet.includes('id="authAppleBtn"') && authSheet.includes('id="authGoogleBtn"'), 'Auth sheet must keep Apple and Google sign-in');
assert(!/authEmailInput|authEmailBtn|電子信箱登入|寄登入信/.test(authSheet), 'Consumer auth sheet must not expose personal email sign-in');
const openAuthSheet = app.match(/function openAuthSheet\(\) \{[\s\S]*?\n\}/)?.[0] || '';
assert(openAuthSheet && !/\.focus\s*\(/.test(openAuthSheet), 'Opening auth sheet must not focus an input or open the keyboard');

// AI 陪伴角色的說明：設定頁與選角卡片必須在四語系都講同一句，
// 且卡片一定使用明確 key，不能再依賴中文原句剛好與翻譯表相同。
const companionCards = [...html.matchAll(/data-ava="([^"]+)"[\s\S]{0,400}?<b data-i18n="([^"]+)">([^<]+)<\/b><small data-i18n="([^"]+)">([^<]+)<\/small>/g)];
// 男生角色全數下線（Edward 2026-09-30）：只剩寧寧一張卡，而且不准有男生卡片回來
assert(companionCards.length >= 2, 'Companion picker must keep the Ningning and Mumu persona cards');
assert(!/data-ava="(companion-real-male|munea-2d-ayuan|munea-2d-wangcai)"/.test(html), 'Retired male companions must not be selectable');
const companionLabelKey = { 'nening-real-female': 'companion.nening.label', 'mumu-flat-male': 'companion.mumu.label' };
const companionJoiner = { 'zh-TW': '，', en: ', ', ja: '。', es: ', ' };
companionCards.forEach(([, ava, typeKey, typeFallback, traitKey, traitFallback]) => {
  const labelKey = companionLabelKey[ava];
  if (!labelKey) return;
  assert(zhCatalog[typeKey] === typeFallback, `Companion type fallback must match ${typeKey}`);
  assert(zhCatalog[traitKey] === traitFallback, `Companion trait fallback must match ${traitKey}`);
  Object.entries(catalogs).forEach(([locale, catalog]) => {
    const cardLabel = `${catalog[typeKey]}${companionJoiner[locale]}${catalog[traitKey]}`;
    assert(
      catalog[labelKey] === cardLabel,
      `${locale} 設定頁角色說明必須跟選角卡片講同一句：「${catalog[labelKey]}」 vs「${cardLabel}」`,
    );
    assert(!catalog[labelKey].includes(' · '), `${locale} 角色說明不得使用「·」串標籤`);
  });
});
assert(
  html.includes('<span class="tl-s" data-i18n="home.companionRole">' + zhCatalog['home.companionRole'] + '</span>'),
  '設定頁「寧寧」那一格的第二行要跟首頁同一句（AI 健康管家），預設字也要跟文案表一致',
);

// 健康數據誠實層：蘋果不會告訴 App 讀取被拒絕，所以「有沒有資料」只能看真的讀到什麼，
// 不能看使用者按過連接鍵（munea.devicesOn）。讀不到卻把「穩定/正常」標籤秀出來 = 沒有根據的生理宣稱。
const healthSource = fs.readFileSync('web/src/health.js', 'utf8');
const mmdev = html.match(/window\.MMDEV = function\(\)\{[\s\S]*?\n\};/)?.[0] || '';
assert(mmdev, 'Status page must keep the health honesty layer (MMDEV)');
assert(/metricStates/.test(mmdev) && /metricStates/.test(healthSource), 'Health honesty layer must render from per-metric read results');
assert(/var KEYS = \['bp','hr','spo2','sleep','steps'\];/.test(mmdev) && /if\(st\[k\] === 'ok'\) return;[\s\S]*?window\.MMJUDGE\(k\+'Chip',''\)/.test(mmdev),
  'Every health chip (blood pressure, heart rate, SpO2) must be cleared when that metric was not read');
assert(/window\.MMJUDGE = function\(id,txt,warn\)\{[^\n]*el\.hidden=!txt;/.test(html), 'A health chip without a judgement must be hidden');
assert(!/^\s*var has = !!localStorage\.getItem\('munea\.devicesOn'\);[\s\S]*?if\(has\)\{[^}]*forEach\(show\)/m.test(mmdev), 'Health chips must not be shown just because the connect button was tapped');
assert(/hasAnyValue/.test(healthSource) && /r\.empty/.test(app), 'Connecting Apple Health with nothing readable must be reported honestly, not promised as syncing');
assert(!/predicate: nil/.test(fs.readFileSync('ios/App/App/HealthPlugin.swift', 'utf8')), 'Latest vitals must be time-bounded so stale readings are not shown as today');

// ── 訂閱點數揭露：不遞延／不過期／扣點順序（2026-07-30 改寫）─────────────────────
// 原本是在 index.html 的 planModal 裡 grep「會員月點數」「當月有效・不留到下個月」等中文句子。
// 四語系化之後底稿改成英文、中文改由 zh-TW.json 執行時套上，於是這幾條在乾淨 main 上長期紅燈：
// 消費者揭露一直都在，紅的是守門。改照上面的三層守——節點在 → 由哪個 key 餵 → 文案表真的講到。
const subscriptionSheet = html.match(/<div class="reader-page sub-page" id="planModal">([\s\S]*?)<div class="modal-mask" id="visitModal">/)?.[1] || '';
assert(subscriptionSheet, 'Subscription sheet markup not found (planModal)');
// ① 結構（2026-12-20）：付費頁只賣方案，加買分鐘只有一張單（#topUpModal），不再有第二個分頁。
// 完整三行的分鐘規則留在付費頁；加買那張單自己要講清楚買的分鐘怎麼算。
const plansPane = subscriptionSheet;
assert(!/id="subPoints"|class="sseg/.test(html), '加買分鐘只能有一張單，付費頁不再放第二份');
assert((plansPane.match(/class="credit-rules/g) || []).length === 1, '付費頁必須有一組分鐘使用規則');
assert((plansPane.match(/class="cr-row"/g) || []).length === 3, '付費頁的分鐘規則必須是三行：每月的／加買的／先用哪個');
// ② 接線：三行由哪三組 key 餵，且兩個分頁都要跟著換語言（少接一邊＝加購頁會停在英文）
[
  'subscription.monthlyCreditsTitle', 'subscription.monthlyCreditsBody',
  'subscription.purchasedCreditsTitle', 'subscription.purchasedCreditsBody',
  'subscription.deductionOrderTitle', 'subscription.deductionOrderBody',
].forEach((key) => {
  assert(app.includes(`'${key}'`), `點數規則必須由 ${key} 餵，四語系才會一起換`);
});
assert(app.includes("$$('#subPlans .credit-rules .cr-row')"), '付費頁的分鐘規則要跟著換語言');
// ③ 文案：三條規則各自要講到不遞延／不過期／先扣月點
assertCatalogSays('subscription.monthlyCreditsBody', { 'zh-TW': /不會累積|不留到下/, en: /do not roll over/i }, '每月方案點數必須說明不會留到下一期');
assertCatalogSays('subscription.purchasedCreditsBody', { 'zh-TW': /不會到期/, en: /do not expire/i }, '加購點數必須說明不會過期');
// 2026-11-20：畫面上「點數」一律改講「分鐘」（1 點＝1 分鐘，Edward 核可付費頁設計稿），守的意思不變：先扣每月的、再扣加買的。
assertCatalogSays('subscription.deductionOrderBody', { 'zh-TW': /每月(?:點數|的分鐘)[\s\S]*加(?:購點數|買的分鐘)/, en: /before purchased (?:credits|minutes)/i }, '扣點順序必須說明先扣每月的、再扣加買的');
// 每張付費方案卡的點數那一行都要講清楚「這個方案每月給幾點」。
// 原本寫死 .length === 2，方案一增減就會誤紅；改成從畫面上真的有幾張方案卡推出來。
const planCards = [...plansPane.matchAll(/<button class="ppk[^"]*" data-t="([a-z]+)" type="button"[^>]*>([\s\S]*?)<\/button>/g)]
  .map(([, plan, body]) => ({ plan, body }));
assert(planCards.length >= 2, '付費方案卡片必須留在畫面上（至少 Plus 與 Pro）');
const creditsStated = planCards.filter(({ body }) => /\d+\s*(?:voice-companion\s*)?(?:credits|minutes)/i.test(body.match(/<li[^>]*>([\s\S]*?)<\/li>/)?.[1] || ''));
assert(
  creditsStated.length === planCards.length,
  `每張付費方案卡的第一行都要寫明每月給幾點：方案 ${planCards.length} 張、寫到的 ${creditsStated.length} 張`,
);
assert(app.includes("'subscription.planMonthlyMinutes'"), '方案卡的分鐘那行必須由 subscription.planMonthlyMinutes 餵');
// 「當月點數不遞延」的揭露改成只守上面那排規則（subscription.monthlyCreditsBody，見前面那條）。
// 原本卡片這一行也要再講一次，同一個畫面上同一句話講兩遍——Edward 2026-08-01：
// 「上面已經有寫了，不用一直重複」。揭露沒有變少（規則那排仍被守著），只是不重複、也不會折行。
assertCatalogSays('subscription.planMonthlyMinutes', { 'zh-TW': /\{minutes\} 分鐘/, en: /\{minutes\} minutes/i }, '方案卡必須寫明每月幾分鐘，且由文案表帶入數字');

// 同一段字不可以印兩次：元素底下已經有 data-i18n 的子節點時，
// 補字的小工具必須直接放棄，否則外語版會出現「Report a problemReport a problem」。
// 2026-08-01 Edward 在西班牙文版抓到，四處都犯（意見分類四顆鈕／選圖片／三條健康警訊／我吃過了）。
// 中文版永遠測不出來——localizeCanonicalLegacyPanels 開頭就對 zh-TW 直接 return。
assert(
  /function setElementOwnText[\s\S]{0,600}?querySelector\('\[data-i18n\]'\)\)\s*return;/.test(app),
  'setElementOwnText 必須在元素底下已有 data-i18n 時放棄，否則外語版會把同一句印兩次',
);
assert(
  /const setDirectText[\s\S]{0,400}?querySelector\('\[data-i18n\]'\)\)\s*return;/.test(app),
  'setDirectText 必須在元素底下已有 data-i18n 時放棄，否則外語版會把同一句印兩次',
);


// 拿不到蘋果價格時，外語版不可以退回台幣金額。
// 「1199 TWD」對西班牙／美國／日本的使用者是錯的價格＋錯的幣別，
// 蘋果審查看到會當成誤導定價（Edward 2026-08-01 在西班牙文版看到）。
assert(
  /function fallbackTwdPrice[\s\S]{0,400}?muneaLocale\(\) !== 'zh-TW'\) return '—';/.test(app),
  '拿不到蘋果價格時，非中文語系必須顯示破折號，不可以退回台幣金額',
);

assert(/\.credit-rules\s*\{[^}]*font-size/s.test(css) || css.includes('.cr-row {'), 'Credit rule explanation must have dedicated readable styling');
// 資料匯出說明（2026-12-20 改寫）：Edward 要這一頁的字變少、變白話，「JSON」「登入後」這種說法拿掉；
// 守的重點不變：一定要說得出「可以帶走一份」和「可以刪掉」，刪除那顆旁邊一定要寫「找不回來」。
assert(/data-i18n="data\.description"/.test(html), '資料匯出說明必須由文案表餵，才會跟著 App 語言換');
// 同時必須老實講：下載的那一份目前不含健康紀錄和吃藥清單
// （匯出清單沒有 family_state_entries；功能補上以後再把這句和這條守門一起拿掉）。
assertCatalogSays('data.description', { 'zh-TW': [/帶走/, /刪/, /不含健康紀錄/], en: [/take/i, /delete/i, /doesn['’]t yet include health records/i] }, '資料說明必須講清楚可以帶走一份、也可以刪掉，以及下載的那一份目前不含健康紀錄');
assertCatalogSays('data.deleteHint', { 'zh-TW': [/找不回來/], en: [/can.t be undone/i] }, '刪除帳號旁邊必須先講清楚刪掉就找不回來');
assert(app.includes('result.exportPackage') && app.includes('navigator.canShare') && app.includes('a.download = filename'), 'Data export must share or download the generated JSON package');

assert(html.includes('src/medication.js'), 'App shell must load the shared medication occurrence service');
assert(app.includes("item.dataset.task === 'pill' && window.MuneaMedication"), 'Home medication checkbox must use the shared occurrence service');
assert(app.includes("window.MuneaMedication.setStatus(dose, 'taken', 'notification')"), 'Reminder completion must use the shared occurrence service');
const deviceEmptyState = html.match(/window\.MMDEV = function\([^)]*\)\{[\s\S]*?\n\};/)?.[0] || '';
assert(deviceEmptyState && !deviceEmptyState.includes('medTrendChart'), 'Medication history must not be hidden by Apple Health empty state');
assert(html.includes('用藥紀錄是 Munea 自己的帳本，不依賴 Apple Health'), 'Medication trend must remain independent from Apple Health');
assert(app.includes("type: 'action_result'") && app.includes("await withRingNote(o.action, window.__muneaHandleVoiceAction(") && /async function withRingNote\(action, saving\) \{[\s\S]*?const result = await saving;/.test(app), 'Voice AI must wait for the App action result before confirming reminders');
assert(app.includes("action: 'claim'") && app.includes("action === 'send_family_relay'"), 'Family relay must use a recipient-specific claim queue and the voice action bridge');

// 邀請碼拒絕理由要講人話（2026-07-17 Edward 指示：不能全混成「連上雲端並完成帳號驗證」一句）
assert(app.includes('INVITE_FAIL_TEXT'), 'Invite failures must map server reasons to plain-language text');
assert(app.includes('先登入帳號，才能邀請家人') && app.includes('網路不通，請檢查連線後再試一次') && app.includes('只有家庭健康圈的圈主能建立邀請碼'), 'Invite failure texts must cover sign-in, owner and network reasons');
assert(/family_plan_required.*upsell|upsell\('family-invite'\)/s.test(app.match(/function fillInvCode[\s\S]*?\n  \}/)?.[0] || ''), 'Plan-gated invite failures must open the same upgrade sheet as the entry gate');
assert(!app.includes('需要連上雲端並完成帳號驗證'), 'The old catch-all invite error sentence must stay dead');
assert(/id="invTempNote" style="display:none"><\/p>/.test(html), 'Invite note must start empty; the stale offline-temp-code copy must stay removed');
// 2026-11-08 個資漏洞修補：原本直接 removeItem('munea.inviteCode')／removeItem('munea.plan')，
// 改成「掃過全部 munea.* 鍵、只留裝置偏好白名單」的通用清理（見 clearAccountScopedLocalData）——
// 守的重點改成：這兩個帳號專屬鍵一定不在白名單裡（白名單外＝換帳號一定清掉）。
const accountScopeKeepBlock = (app.match(/const ACCOUNT_SCOPE_KEEP_KEYS = new Set\(\[[\s\S]*?\]\);/) || [''])[0];
assert(app.includes('function syncAccountScopedCaches') && app.includes('function clearAccountScopedLocalData'), 'Switching accounts must run through the shared account-scope cleanup helpers');
assert(!!accountScopeKeepBlock && !accountScopeKeepBlock.includes("'munea.plan'") && !accountScopeKeepBlock.includes("'munea.inviteCode'"), "Switching accounts must clear the previous account's plan and invite-code cache");

// 情緒監測卡防磚（2026-07-16 真機事故）：後端 moodKey 曾以英文字串回來，重畫時炸掉＝按鍵綁定消失、整卡死掉
assert(html.includes('function normMoodKey'), 'Mood card must normalize every mood key before use');
assert(/var server=j\.signals\.map\(function\(sg\)\{ var i=normMoodKey\(sg\.moodKey\)/.test(html), 'Cloud mood signals must pass through normMoodKey before merging');
assert(/x\.i!=null/.test(html), 'Cloud mood rows without a safe key must be dropped, not saved');
assert(/var ni=normMoodKey\(x\.i\); if\(ni==null\) continue;/.test(html), 'Cached mood entries must be sanitized on load so a poisoned cache heals itself');
assert(/if\(i!=null&&!MOODS\[i\]\) i=null;/.test(html), 'Mood card decorate must survive an unknown mood key instead of dying');

// 訂閱確認欄（2026-07-17 Edward 真機回報）：整頁會捲（.sub-page overflow-y:auto），
// absolute 會跟著內容捲走、浮到畫面中間；fixed 才真的釘在手機下方。
const planConfirmCss = css.match(/\.plan-confirm-bar \{[^}]*\}/)?.[0] || '';
assert(planConfirmCss, 'Plan confirm bar must keep a dedicated style rule');
assert(/position:\s*fixed/.test(planConfirmCss), 'Plan confirm bar must be fixed to the phone bottom; absolute scrolls away inside the scrollable plan page');
assert(!/position:\s*absolute/.test(planConfirmCss), 'The old absolute positioning must stay dead — it floated the bar into mid-screen');
assert(/\.sub-page \{[^}]*overflow-y:\s*auto/.test(css), 'The plan page scrolls as a whole; this is why the confirm bar cannot be absolute');

// 畫面寫什麼＝就扣什麼：確認欄開著時改方案／月年繳，不重畫就會扣錯商品
assert(app.includes('function planConfirmHtml') && app.includes('function syncPlanConfirm'), 'Plan confirm text must be re-rendered from a single source, not snapshotted once');
const renderSubUiBody = app.match(/function renderSubUI\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
assert(renderSubUiBody, 'renderSubUI must remain a readable single function');
assert(renderSubUiBody.includes('syncPlanConfirm()'), 'Changing plan or billing cycle must re-sync the open confirm bar');
const showPlanConfirmBody = app.match(/function showPlanConfirm\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
assert(showPlanConfirmBody.includes('_planPick = _subPlan;'), 'The picked plan must always follow the currently selected plan');
assert(!/\$\('#planConfirm'\)\.style\.display = ''/.test(app), 'Plan confirm bar must only be opened through showPlanConfirm');
assert((app.match(/\$\('#planConfirm'\)\.style\.display = 'none'/g) || []).length === 0, 'Plan confirm bar must only be closed through hidePlanConfirm');
assert(/#planClose'\)\.addEventListener\('click', \(\) => \{\s*hidePlanConfirm\(\);/.test(app), 'Closing the plan page must drop a half-finished confirm bar');
assert(/#managePlanBtn'\)\.addEventListener\('click', \(\) => \{\s*hidePlanConfirm\(\);/.test(app), 'Opening the plan page must start from a clean confirm state');
assert(app.includes("body.style.paddingBottom = (bar.offsetHeight + 18)"), 'Content must be padded so the fixed bar never buries the subscription terms');

// 免費不能買點數（Edward 2026-07-17 拍板 Ⓐ）：免費走一次性 5 分鐘體驗、不吃點數，
// 賣他點數＝收了錢給不出東西（蘋果也會擋）。但已經買過的點必須看得到、留著。
const renderPlanStateBody = app.match(/function renderPlanState\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
assert(renderPlanStateBody, 'renderPlanState must remain a readable single function');
assert(renderSubUiBody.includes("topUpRow.style.display = cur === 'free' ? 'none' : ''"), 'Free members must not see the buy-more-minutes row at all');
assert(/id="planTopUpRow"[^>]*style="display:none"/.test(html), 'The buy-more-minutes row must start hidden so a free member never sees it flash');
assert(renderSubUiBody.includes("unlock.style.display = cur === 'free' ? '' : 'none'"), 'Free members must be told when points purchasing unlocks');
// 2026-07-30 改寫：這句已經搬進文案表（subscription.unlockCredits），HTML 裡只剩英文底稿。
assert(/id="pointsUnlockNotice"[\s\S]{0,200}?data-i18n="subscription\.unlockCredits"/.test(html), '免費會員必須看得到「訂閱之後才能加購點數」的說明，且由文案表餵');
assertCatalogSays('subscription.unlockCredits', { 'zh-TW': [/訂閱/, /分鐘/], en: /minute/i }, '免費會員必須被告知加買分鐘要先訂閱');
const topUpRowHandler = app.match(/\$\('#planTopUpRow'\)\.addEventListener\('click', \(\) => \{[\s\S]*?\n  \}\);/)?.[0] || '';
assert(topUpRowHandler.includes("if (circlePlan() === 'free') return;"), 'Clicking the buy-more-minutes row must be blocked for free members as a second guard');
assert(topUpRowHandler.includes("$('#topUpBtn')") && !/purchase\(/.test(topUpRowHandler), 'The paywall row must reuse the settings top-up entry, never start a purchase itself');
assert(renderPlanStateBody.includes("_tBtn.style.display = _isFreeP ? 'none' : ''"), 'The top-up button must stay hidden for free members');
// 只要有點數就一定看得到餘額（Edward 親訓）。
// 2026-07-30 晚改寫：餘額與說明句從 renderPlanState 搬進 renderCreditRow，且改讀伺服器錢包。
// 原因是同一張卡上兩個數字來自兩個來源——餘額讀伺服器、說明句讀本機「歷史累計買過」
// （localStorage munea.ptsBought，只增不減、後台發的點也永遠不會寫進來）：
//   ① 餘額 193 卻寫「你還有 500 點沒用完」
//   ② 後台發點給免費會員，本機沒有那筆 → 整列餘額被藏起來，違反這條拍板本身
const renderCreditRowBody = app.match(/function renderCreditRow\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
assert(renderCreditRowBody, 'renderCreditRow must remain a readable single function');
assert(/function creditsInHand\(\) \{[^}]*ptsLeft\(\)/.test(app), '手上還剩多少點必須讀 ptsLeft（伺服器餘額優先）');
assert(/const inHand = isFree \? creditsInHand\(\) : 0;/.test(renderCreditRowBody), 'Leftover points must come from the server wallet, not a local counter');
assert(/lbl\.style\.display = \(!isFree \|\| inHand > 0\) \? '' : 'none'/.test(renderCreditRowBody), 'Any member holding points must still see the balance');
// 反向守門：餘額／說明句一旦回頭讀本機累計，上面兩個症狀就會同時復發
assert(!/POINTS\.bought/.test(renderCreditRowBody), '點數列不准讀本機累計購買數（只增不減、看不到後台發的點）');
assert(!/POINTS\.bought/.test(renderPlanStateBody), '方案卡不准用本機累計購買數決定要不要顯示餘額');
// 伺服器餘額（/credits/balance）回來時只會走 renderPoints，它必須回頭重算這一列，
// 否則開機兩支並行、餘額後到就沒人重畫（畫面停在「手上沒有點數」）
assert(
  (app.match(/function renderPoints\(\) \{[\s\S]*?\n\}/)?.[0] || '').includes('__muneaRenderCreditRow'),
  'A late server balance must still repaint the settings credit row',
);
assert(
  renderCreditRowBody.includes("'subscription.freeCreditsLeft'") && renderCreditRowBody.includes('{ credits: inHand }'),
  'Free members with leftover points must be told the points are kept and how to use them',
);
assertCatalogSays('subscription.freeCreditsLeft', { 'zh-TW': [/留著|保留/, /訂閱/], en: [/remain/i, /subscribe/i] }, '免費會員手上剩的加購點數必須說明會留著、以及怎麼用');
assert(/remainingCredits/.test(rendererCopySource), '文案層的免費說明句必須吃「手上還剩多少點」');
// 換方案時不准憑空生出「已用」——舊寫法填 Math.round(pts * 0.3)，畫面會寫「每月送 100 · 已用 30」，
// 那 30 點誰都沒用過。本機只負責不要顯示超過額度的數，真相在伺服器。
assert(!/POINTS\.used = Math\.round\(pts \* 0\.3\)/.test(app), '換方案不准捏造「已用」點數');
const ptsPillHiddenBody = app.match(/function ptsPillHidden\(\) \{[^}]*\}/)?.[0] || '';
assert(/isFree\(\)\) && ptsLeft\(\) <= 0/.test(ptsPillHiddenBody), 'The chat points chip may only hide when a free member truly has zero points');
// 「點數快用完、去加值」只對付費成立（免費 0 點時 0 < 30 會誤觸發、且加值鈕根本是藏的）
const refreshLowStateBody = app.match(/function refreshLowState\(\) \{[\s\S]*?\n\}/)?.[0] || '';
assert(/const low = !\(window\.MMPLAN && window\.MMPLAN\.isFree\(\)\) && ptsLeft\(\) < LOW_PTS;/.test(refreshLowStateBody), 'The low-points warning must never fire for free members');
assert(!/strip\.style\.display = ptsLeft\(\) < LOW_PTS/.test(app), 'The plan-blind low-points warning must stay dead');

const renderPointsBody = app.match(/function renderPoints\(\) \{[\s\S]*?\n\}/)?.[0] || '';
assert(renderPointsBody.includes("muneaT('settings.creditsBalance'") && renderPointsBody.includes('Intl.NumberFormat(muneaLocale())'), 'The live credit balance must use compact locale copy and number formatting');
const callBudgetTickBody = app.match(/function callBudgetTick\(\) \{[\s\S]*?\n\}/)?.[0] || '';
// 2026-12-20：預告只用提示條講一句（標題已說清楚還剩幾分鐘），不再另外寫進字幕框
assert(callBudgetTickBody.includes("muneaT('credits.lowTitle'") && callBudgetTickBody.includes('toast(title'), 'The low-credit call warning must be localized without changing the budget gate');
const pointsPopupCopyBody = app.match(/function renderPointsPopupCopy\(root\) \{[\s\S]*?\n\}/)?.[0] || '';
assert(pointsPopupCopyBody && app.includes("'credits.exhaustedTitle'") && app.includes("'credits.exhaustedBody'"), 'The exhausted-credit dialog must render localized title and body copy');
assert(app.includes("muneaT('settings.topUpCredits'") && app.includes("muneaT('common.notNow'"), 'The exhausted-credit dialog actions must use shared localized labels');
const refreshLocalizedDynamicUiBody = app.match(/function refreshLocalizedDynamicUi\(\) \{[\s\S]*?\n\}/)?.[0] || '';
assert(refreshLocalizedDynamicUiBody.includes('renderPointsPopupCopy()'), 'An open exhausted-credit dialog must rerender after the iOS App Language changes');
assert(app.includes("muneaT('credits.freeTrialEnded'"), 'The free-trial exhaustion toast must be localized');
assert(app.includes("muneaT(\n          'credits.freeTrialOneMinute'"), 'The one-minute free-trial warning must be localized and must not call a minute a credit');
assert(!app.includes("toast('免費體驗剩約 1 點"), 'The free-trial warning must never label a remaining minute as one credit');

// 付款失敗要講原因（同邀請碼 105 號教訓：不能全混成一句）。
// 2026-07-30 改寫：訊息已經從 app.js 的中文字串搬進 web/src/i18n/purchase-flow.js 的理由對照表，
// 所以改守「每個理由有沒有對到自己的 key」＋「四語系裡這些句子彼此不同、也不等於通用失敗句」——
// 「不能全混成一句」本來就是可以直接驗的結構事實，不必去比對某一國語言的句子長什麼樣。
const purchaseFlowSource = fs.readFileSync('web/src/i18n/purchase-flow.js', 'utf8');
assert(app.includes('function planPurchaseFailMessage'), 'Purchase failures must map reasons to plain-language text');
assert(/purchaseFlow\s*\?\s*purchaseFlow\.failureMessage\(reason\)/.test(app), '付款失敗訊息必須走同一張理由對照表，不能每處各寫一句');
const PURCHASE_FAIL_REASONS = {
  signin_required: 'purchase.signInRequiredBody',
  notfound: 'purchase.productUnavailable',
  store_products_unavailable: 'purchase.productUnavailable',
  unverified: 'purchase.unverified',
  apple_account_token_mismatch: 'purchase.accountMismatch',
  server_verification_failed: 'purchase.serverVerificationFailed',
};
Object.entries(PURCHASE_FAIL_REASONS).forEach(([reason, key]) => {
  assert(
    new RegExp(`${reason}:\\s*'${key.replace(/\./g, '\\.')}'`).test(purchaseFlowSource),
    `付款失敗理由 ${reason} 必須對到 ${key}，不能落回通用失敗句`,
  );
});
const purchaseFailKeys = [...new Set(Object.values(PURCHASE_FAIL_REASONS))];
COPY_LOCALES.forEach((locale) => {
  const texts = purchaseFailKeys.map(key => catalogs[locale][key]);
  purchaseFailKeys.forEach((key, index) => {
    assert(texts[index] && texts[index] !== catalogs[locale]['purchase.failed'], `${locale}:${key} 不能空白、也不能跟通用失敗句同一句`);
  });
  assert(new Set(texts).size === texts.length, `${locale} 每個付款失敗理由必須各講各的，不能混成同一句`);
});
assert(app.includes("reason === 'apple_account_token_mismatch'"), 'An Apple account-token mismatch must stay a separately handled purchase outcome');
assertCatalogSays('purchase.accountMismatch', { 'zh-TW': [/帳戶|帳號/, /恢復|切換/], en: [/account/i, /restore/i] }, '買到別的帳戶名下時要講清楚是哪個帳戶、怎麼恢復');
assertCatalogSays('purchase.serverVerificationFailed', { 'zh-TW': [/請勿重複購買|不要重複/, /恢復購買/], en: [/do not buy again/i, /restore/i] }, '驗證失敗必須擋住重複付款、並指向恢復購買');
assert(app.includes("'TEST · ' + (_memBadgePlan || 'free').toUpperCase()"), 'Developer badges must expose the simulated FREE/PLUS/PRO identity');

// App Store 評分視窗整條鏈（2026-07-29 立）。背景：網頁端 2026-07 就寫好時機閘，但原生那半從沒實作，
// 呼叫寫成「找不到就安靜跳過」＝沒有紅字、沒有痕跡，壞了幾個月沒人發現。新 App 沒評分數量＝搜尋排名被壓死，
// 所以這條鏈斷掉的代價很高。以下四道確保網頁與原生永遠成對存在，任何一端被拿掉就亮紅燈。
assert(/@objc func requestReview\(_ call: CAPPluginCall\)/.test(storePlugin), 'The native App Store review sheet must stay implemented in StorePlugin.swift');
assert(/CAPPluginMethod\(name: "requestReview"/.test(storePlugin), 'requestReview must stay registered in pluginMethods or the web bridge cannot reach it');
assert(/AppStore\.requestReview\(in: scene\)/.test(storePlugin) && /SKStoreReviewController\.requestReview\(in: scene\)/.test(storePlugin), 'The review sheet must cover both iOS 16+ and the iOS 15 floor');
assert(/requestReview: requestReview/.test(store) && /p\.requestReview/.test(store), 'MuneaStore must expose requestReview so app.js can bridge to the native sheet');
assert(/window\.__muneaRequestReview = function \(\) \{ return window\.MuneaStore\.requestReview\(\); \}/.test(app), 'app.js must bridge __muneaRequestReview to the native plugin');
// 最要命的一條：原生沒接上時絕不能先蓋「問過了」的章，否則補好原生也叫不動已裝機的人（2026-07-29 修）
const askReviewBody = app.match(/window\.__muneaMaybeAskReview = function \(moment\) \{[\s\S]*?\n  \};/)?.[0] || '';
assert(askReviewBody, 'The review timing gate must remain a readable single function');
assert(askReviewBody.indexOf("typeof window.__muneaRequestReview !== 'function'") < askReviewBody.indexOf('localStorage.setItem(REVIEW_ASKED_KEY'), 'The native-availability check must run BEFORE the asked-once flag is written');
// 問過就不再問（Edward 2026-08-10：「評分那個彈窗不要一直跳」）。
// 舊規矩蓋的章帶版號，每出一版就重新問一次；蘋果那個視窗又不會回報使用者按了什麼，
// 所以無從分辨「給了星星」跟「滑掉不想理」——一律當成不想再被打擾。
assert(/const REVIEW_ASKED_KEY = 'munea\.reviewAsked\.forever'/.test(app), 'The review flag must be a permanent key, not one per app version');
assert(!/reviewAsked\.' \+ ver/.test(app), 'The review flag must not be keyed by app version again — that is what made it re-ask every release');
assert(/function reviewAlreadyAsked\(\)/.test(app) && /k\.indexOf\('munea\.reviewAsked\.'\) === 0/.test(app), 'Users already asked under the old per-version rule must not be asked again after the change');
assert(askReviewBody.indexOf('reviewAlreadyAsked()') !== -1, 'The timing gate must check the permanent asked flag');

// 剛下載的使用者不能看到任何示範資料（Edward 2026-08-02 送審前抓到）。
// 以前「一個活動都沒有」時，首頁會硬塞一張「家人發起的走路活動，還差 5000 步就達標」——
// 新使用者根本還沒有家人，第一次打開就看到一件沒發生的事。
// 2026-12-19 起首頁不放活動卡（活動在家人頁），那張示範卡連同輪播一起拿掉了：守它不准回來。
assert(!/gap: 5000/.test(app) && !/home\.care\.(?:walk|activity)/.test(homeSlides),
  '沒有活動時不能塞那張寫死的示範走路卡（新使用者會以為真的有家人發起了活動）');
assert(/if \(!lastAt\) \{\s*slides\.push\(\{\s*kind: 'greeting'/.test(homeSlides) && /if \(lastAt\) \{[\s\S]*?kind: 'greeting'/.test(homeSlides),
  '寧寧卡不管聊過沒聊過都要有一則問候墊底：沒有別的事要說時不能整格空白，更不能編一則填版面');
assert(/empty\.hidden = items\.length > 0/.test(app) && /tp\.hidden = !items\.length/.test(app),
  '今天沒有任務時要誠實說沒有，不能顯示 0／0');
// 開獎是發起人的事（Edward 2026-08-01）。以前那顆「現在開獎」沒有任何身分檢查——
// 任何家人打開卡片就能替全家結束抽獎，其他人連參加的機會都沒有。
// 這裡守三件事：建活動有記發起人／開獎鍵有問是不是我／判斷用 ownerId 不是用名字。
assert(/const act = \{ id: Date\.now\(\), kind, names, owner: myFeedName\(\), ownerId: muneaCloudPersonId\(\) \}/.test(app),
  '建活動必須記下發起人（ownerId），否則沒人分得出這場是誰開的');
const actIsMineBody = app.match(/function actIsMine\(act\) \{[\s\S]*?\n  \}/)?.[0] || '';
assert(actIsMineBody, 'actIsMine 必須維持成一個讀得懂的函式');
assert(/String\(act\.ownerId\) === String\(muneaCloudPersonId\(\)\)/.test(actIsMineBody),
  '發起人要比對 ownerId——名字會改、也可能兩個家人同名');
assert(/if \(!act \|\| !act\.ownerId\) return true;/.test(actIsMineBody),
  '舊活動沒記發起人時要當成「是我的」，不然使用者昨天開的抽獎今天突然按不動');
const drawBody = app.match(/function renderDrawBody\(act, card\) \{[\s\S]*?\n    card\.appendChild\(wrap\);/)?.[0] || '';
assert(drawBody, 'renderDrawBody 必須維持成一個讀得懂的函式');
assert(/actIsMine\(act\)\s*\n?\s*\?\s*'<button type="button" class="draw-now">/.test(drawBody),
  '「現在開獎」只能給發起人看到，否則誰打開誰都能提前結束抽獎');
assert(!/class="draw-now"/.test(drawBody.split('actIsMine(act)')[0] || ''),
  '開獎鍵不能出現在身分檢查之前');
// 抽獎要有「自己抽一張」的動作（Edward 2026-08-01：「應該是用戶能有抽的體驗流程，
// 抽完後才是等待活動結束」）。以前發起人按一下就直接公布得主，其他人全程沒有動作。
assert(/class="draw-pick"/.test(drawBody), '抽獎必須讓每個人自己抽一張，不能只有發起人按一下就公布結果');
assert(/act\.picks = Object\.assign\(\{\}, act\.picks \|\| \{\}, \{ 你: got \}\)/.test(drawBody),
  '抽到的獎項要記在活動上，不然重開 App 就忘了他抽過');
// 抽到的是使用者設定的獎項本身，不是一個沒意義的號碼（Edward 2026-08-01
// 「抽獎不用抽號碼吧？而是直接顯示用戶設定的獎項」）
assert(/function pickPrizeNow\(\) \{[\s\S]*?prizeLeft\(\)\.forEach\(p => \{ for \(let i = 0; i < p\.left; i \+= 1\) pool\.push\(p\.name\); \}\);/.test(drawBody),
  '抽到的必須是還有名額的獎項本身');
assert(/if \(!pool\.length\) return '';/.test(drawBody),
  '獎項發完了要誠實說沒抽到，不能硬塞一個沒名額的獎給他');
// 獎項要看得見（Edward「抽獎畫面應該要顯示獎項」）
assert(/const prizeBoard = prizeRows\.length/.test(drawBody), '抽獎畫面一律要顯示獎項，不能只在多獎項時才畫');
// 中了獎的下面要接一句找誰領（Edward）
assert(/function claimLine\(\)/.test(drawBody) && /muneaT\('activity\.drawIGot'/.test(drawBody) && drawBody.indexOf("activity.drawIGot") < drawBody.indexOf('claimLine()', drawBody.indexOf("activity.drawIGot")),
  '抽中的人下面要接一句獎品找誰領');
// 等級是系統給的、使用者只填內容（Edward「大獎那些是預設，用戶應該填的是獎項內容」）
assert(/function prizeTierFor\(i, total\) \{[\s\S]*?activity\.tier1[\s\S]*?activity\.tier4/.test(app),
  '大獎／二獎／三獎／安慰獎是系統給的等級，不該叫使用者自己打字');
assert(/return filled\.map\(\(p, i\) => Object\.assign\(\{ tier: prizeTierFor\(i, filled\.length\) \}, p\)\)/.test(app),
  '等級要照真的填了幾行重算，中間留空才不會跳號');
// 換版前開著的抽獎不能一夜之間變成另一個遊戲
assert(/const legacyTicketRound = !!act\.tickets && !act\.picks;/.test(drawBody),
  '舊玩法（已經發過號碼）的抽獎要維持原本的流程');
// 抽了才有份：開獎只能從抽過的人裡開，否則「抽」這個動作等於沒意義
const revealBody = drawBody.match(/function revealWinner\(\) \{[\s\S]*?\n    \}/)?.[0] || '';
assert(revealBody, 'revealWinner 必須維持成一個讀得懂的函式');
assert(/drawWinnersFrom\(act\.tickets, actPrizes\(act\)\)/.test(revealBody),
  '開獎只能從抽過的人裡面開——沒抽的人本來就沒參加');
// 多獎項（Edward 2026-08-01「大獎、二獎、安慰獎，可以設數量」）
const drawFn = app.match(/function drawWinnersFrom\(tickets, prizes\) \{[\s\S]*?\n  \}/)?.[0] || '';
assert(drawFn, 'drawWinnersFrom 必須維持成一個讀得懂的函式');
assert(/const pool = Object\.keys\(tickets \|\| \{\}\);/.test(drawFn), '得主只能從抽過票的人裡面挑');
assert(/for \(let i = pool\.length - 1; i > 0; i -= 1\)/.test(drawFn), '要先洗牌——照名單順序發獎等於誰先進圈誰中大獎');
assert(/for \(let k = 0; k < p\.count && i < pool\.length; k \+= 1\) out\.push\(\{ prize: p\.name, name: pool\[i\+\+\] \}\)/.test(drawFn),
  '一個人只能中一個獎（洗完照順序取），而且人不夠時發到沒人為止、不硬湊');
// 舊抽獎（只有一個 prize 字串、一個 winner 名字）換版後還在使用者手機裡，不能變空白
assert(/function actPrizes\(act\) \{[\s\S]*?const single = String\(\(act && act\.prize\) \|\| ''\)\.trim\(\);/.test(app),
  'actPrizes 必須讀得懂舊的單一獎品');
assert(/function actWinners\(act\) \{[\s\S]*?if \(act && act\.winner\) return \[\{ prize: String\(act\.prize \|\| ''\), name: String\(act\.winner\) \}\];/.test(app),
  'actWinners 必須讀得懂舊的單一得主');
// 卡片上寫著「X 月 X 日開獎」，時間到就必須真的開，不能只說一句「結束了」
assert(/a\.kind === 'draw' && !a\.winner && a\.tickets && Object\.keys\(a\.tickets\)\.length/.test(app),
  '抽獎到期必須真的開出得主，不然卡片上那句「幾點開獎」是空頭承諾');
assert(/a\.kind === 'draw' && !a\.winner\b(?![\s\S]{0,80}tickets)/.test(app),
  '一個人都沒抽的抽獎要誠實說沒開成，不能硬抽一個沒參加的人');

// 刪除 vs 不看（Edward 2026-08-01）。刪除會同步出去，全家的活動都會不見、救不回來，
// 所以那是發起人的事；參加的人給「不看這個活動」＝只收起自己的畫面。
const delBody = app.match(/const mine = actIsMine\(act\);[\s\S]*?body\.appendChild\(del\);/)?.[0] || '';
assert(delBody, '刪除鍵必須先問這場活動是不是我發起的');
assert(/if \(mine\) \{\s*const acts = loadActs\(\)\.filter\(a => a\.id !== act\.id\); saveActs\(acts\);\s*\} else \{\s*hideAct\(act\.id\);/.test(delBody),
  '只有發起人能真的刪；其他人只能 hideAct（把活動從雲端拿掉會害全家的都不見）');
// 最容易寫錯、也最貴的一條：隱藏清單若在讀取時就過濾，saveActs 會把「我不看的」
// 當成不存在，一存檔就真的從雲端刪掉，還同步給全家——所以過濾只能發生在畫卡片的時候。
assert(/function loadActs\(\) \{ try \{ return JSON\.parse\(localStorage\.getItem\('munea\.activities'\)\) \|\| \[\]; \}/.test(app),
  'loadActs 必須原樣回傳資料，不能過濾隱藏的活動（會被 saveActs 當成刪除同步出去）');
assert(/function renderActCard\(act\) \{[\s\S]{0,220}?if \(actHidden\(act\)\) return;/.test(app),
  '隱藏只能發生在畫卡片的時候');
assert(/localStorage\.setItem\(HIDDEN_ACTS_KEY/.test(app) && !/syncPush\('hiddenActs'/.test(app),
  '「我不看」是這台手機的畫面偏好，不該同步出去');

// 2026-12-20：子頁是直排的彈性盒，內容一長，標題列會被壓扁、標題跟下面的內容疊在一起（就診摘要有資料時就中）。
for (const bar of ['.nav-head', '.sub-top']) {
  const rule = new RegExp('^\\' + bar + ' \\{([^}]*)\\}', 'm').exec(fs.readFileSync('web/src/styles.css', 'utf8'));
  assert(rule && /flex: none;/.test(rule[1]), bar + ' must keep its height (flex: none) when the sub-page is long');
}
console.log('UI contracts OK: version SSOT, critical consent controls, Tokyo privacy disclosure, billing credit rules, medication data chain, social auth, quiet keyboard, latest account card, challenge controls, real family activities, draw ownership, delete-vs-hide, and the App Store review chain');

// Multilingual catalogs stay development-only until their UI, Voice, regional,
// App Store, and real-device gates pass. Keep this in the existing launch suite
// without competing with active work that is editing package.json.
require('./test-i18n-catalogs.js');
require('./test-i18n-runtime.js');
require('./test-i18n-browser-bootstrap.js');
require('./test-i18n-preview.js');
require('./test-i18n-dom-localizer.js');
require('./test-i18n-legal-routing.js');
require('./test-i18n-migration-worklist.js');
require('./test-i18n-pseudo-catalog.js');
require('./test-companion-profile-localization.js');
require('./test-medication-schedule-i18n.js');
require('./test-i18n-surface-inventory.js');
require('./test-debug-diagnostics-gated.js');
require('./test-android-back-key.js');
require('./test-i18n-deferred-buckets.js');
require('./test-purchase-flow-localizations.js');
require('./test-purchase-flow-view-model.js');
require('./test-paid-low-minutes-notice.js');
// 2026-12-20：放大字＋小手機的排版壞過兩次（12/15、改版後又一次）。這幾條拿掉就會再壞，所以釘住。
[
  ['登入鍵放大後字要有地方站、「登入」不拆開', /html\[data-font-scale\] \.auth-provider \{ padding: 8px 16px 8px 50px; \}/],
  ['中文登入鍵不在字中間斷行', /html:lang\(zh\) \.auth-provider > span \{ word-break: keep-all; \}/],
  ['特大字時大卡的頁碼讓出身分那一行', /html\[data-font-scale="xl"\] \.bc-count \{ position: absolute; top: 0; right: 0; \}/],
  ['英日文設定列放不下時整個單字換行', /html:not\(:lang\(zh\)\)\[data-font-scale\] #settings \.sr-main \{ flex-basis: min-content; min-width: min-content; \}/],
  ['日文「通話を終える」待在紅鍵裡', /html:lang\(ja\)\[data-font-scale\] #chat \.face-bar \.cb-end \{ display: none; \}/],
].forEach(([what, rule]) => { if (!rule.test(css)) throw new Error('放大字排版：' + what); });

require('./test-app-screen-localizations.js');
require('./test-app-binding-runtime.js');
require('./test-bundle-no-app-key.js');
require('./test-topics-sheet-skip.js');
require('./test-notification-open-closes-subpages.js');
require('./test-app-i18n-binding-manifest.js');
require('./test-app-surface-manifest.js');
require('./test-app-hardening.js');
require('./test-app-surface-copy-manifest.js');
require('./test-app-full-surface-i18n-browser-precheck.js');
require('./test-i18n-native-review-worklist.js');
require('./test-i18n-native-review-evidence.js');
require('./test-i18n-visual-qa-worklist.js');
require('./test-i18n-visual-qa-evidence.js');
require('./test-ipa-binary-identity.js');
require('./test-ios-build-identity.js');
require('./test-i18n-app-e2e-evidence.js');
require('./test-ios-export-i18n-binary-gate.js');
// 外框不准被捲動：2026-12-20 抓到「新增一種藥」把整個 App 往上推 48 點，之後每一頁的標題都被切掉。
assert(/\.app-shell \{[^}]*overflow: hidden; overflow: clip;/.test(css), 'App shell must not be scrollable, not even by scrollIntoView');
assert(/\.tab-bar::before \{[^}]*bottom: calc\(-1 \* var\(--tab-gap\)\)/.test(css), 'Tab bar backdrop must end at the bottom edge of the App shell');
assert(/function openBook\(\) \{[\s\S]{0,700}?sc\.scrollTop = 0/.test(app), 'Family journal must open from the top');
// 有翻譯鍵的字不准再過一次舊的整句翻譯：日文星期列會在「日／日曜」之間跳（2026-12-20）
assert(/!parent\.hasAttribute\('data-i18n'\)/.test(app), 'legacy copy translation must skip elements that already carry data-i18n');
// iPhone 不在標點後換行：補記號的小工具要接在開機與翻譯之間（2026-12-20 模擬器抓到）
assert(/startLineBreakMarks\(\)/.test(app) && /withoutLineBreakMarks\(localizeLegacyStaticCopy\)/.test(app), 'iPhone line-break marks must start at boot and be lifted while legacy copy is translated');
{
  const lineBreaks = fs.readFileSync('web/src/i18n/line-breaks.js', 'utf8');
  const pick = name => { const line = lineBreaks.split(/\r?\n/).find(row => row.startsWith(`const ${name} = `)); assert(line, `line-breaks.js must keep ${name}`); return line; };
  const split = new Function('text', `${['PUNCTUATION', 'AFTER_PUNCTUATION', 'OPENING', 'BEFORE_OPENING'].map(pick).join('\n')}
    return text.replace(AFTER_PUNCTUATION, '$1\\u0000').replace(BEFORE_OPENING, '$1\\u0000$2').split('\\u0000').join('|');`);
  // 上引號要跟著後面的字走，不可以自己掛在行尾（2026-12-21）
  assert(split('可隨時在 iPhone「設定」取消，詳見') === '可隨時在 iPhone|「設定」|取消，|詳見', 'iPhone line-break marks must keep an opening bracket with the words that follow it');
  assert(split('說：「好。」') === '說：|「好。」', 'iPhone line-break marks must not double up around adjacent punctuation');
  assert(!/\(\?<[=!]/.test(lineBreaks), 'line-breaks.js must not use regex lookbehind: older iPhones cannot parse it');
}
require('./test-i18n-layout-risk-worklist.js');
require('./test-i18n-platform-variants.js');
require('./test-l3-purchase-confirm.js');
require('./test-legal-localizations.js');
require('./test-l3-data-consent.js');
require('./test-consent-load-order.js');
require('./test-marketing-site-localizations.js');
require('./test-app-store-localizations.js');
require('./test-in-app-purchase-localizations.js');
require('./test-i18n-release-readiness.js');
require('./test-l3-phone-fields.js');
require('./test-l3-app-hardening.js');
require('./test-l3-system-log-guard.js');
