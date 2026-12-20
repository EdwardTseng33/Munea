'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  createFixtureServer,
  listen,
} = require('./app-i18n-fixture-server.js');

const ROOT = path.resolve(__dirname, '..');
const HOST = '127.0.0.1';
const PORT = Number(process.env.MUNEA_PRECHECK_PORT) || 4189;   // 換埠就能幾種語言分開同時跑
const LOCALES = Object.freeze([
  Object.freeze({ locale: 'zh-TW', htmlLang: 'zh-Hant-TW' }),
  Object.freeze({ locale: 'en', htmlLang: 'en' }),
  Object.freeze({ locale: 'ja', htmlLang: 'ja' }),
  Object.freeze({ locale: 'es', htmlLang: 'es' }),
]);
const CAPTURE_PROFILES = Object.freeze([
  Object.freeze({
    id: 'iphone-small-standard',
    viewport: Object.freeze({ width: 375, height: 667 }),
    appFontScale: 'std',
    fileSuffix: 'iphone375x667',
    emulation: 'Chrome viewport at 375x667 CSS pixels with the App standard font setting',
  }),
  Object.freeze({
    id: 'iphone-standard',
    viewport: Object.freeze({ width: 390, height: 844 }),
    appFontScale: 'std',
    fileSuffix: 'iphone390x844',
    emulation: 'Chrome viewport at 390x844 CSS pixels with the App standard font setting',
  }),
  Object.freeze({
    id: 'iphone-dynamic-type-large',
    viewport: Object.freeze({ width: 390, height: 844 }),
    appFontScale: 'xl',
    fileSuffix: 'iphone390x844-app-xl',
    emulation: 'Chrome viewport at 390x844 CSS pixels with the App extra-large font setting (1.14 zoom)',
  }),
]);
// ── Android 尺寸（補助案 B6「Android 套用對照」· 2026-10-29）──
// Android 版是同一個網頁殼包進 Android 的 WebView（Chromium），網頁裡沒有任何「是不是 Android」
// 的分支，所以差別只在螢幕寬度與手機模式。這三組只在局部模式可選（--profiles=android-…），
// 不進正式 iPhone 證據、不改 app-surface-manifest.json 的三組、不動 480 張的守門。
// 360×800＝最常見的窄 Android；412×915＝Galaxy A15（1080×2340、密度 2.625）／Pixel 一類。
const ANDROID_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; SM-A155M) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Version/4.0 Chrome/129.0.0.0 Mobile Safari/537.36';
const ANDROID_PROFILES = Object.freeze([
  Object.freeze({
    id: 'android-compact',
    viewport: Object.freeze({ width: 360, height: 800 }),
    appFontScale: 'std',
    fileSuffix: 'android360x800',
    mobile: true,
    emulation: 'Chrome mobile emulation at 360x800 CSS pixels (Android WebView UA) with the App standard font setting',
  }),
  Object.freeze({
    id: 'android-standard',
    viewport: Object.freeze({ width: 412, height: 915 }),
    appFontScale: 'std',
    fileSuffix: 'android412x915',
    mobile: true,
    emulation: 'Chrome mobile emulation at 412x915 CSS pixels (Galaxy A15 class, Android WebView UA) with the App standard font setting',
  }),
  Object.freeze({
    id: 'android-compact-large-font',
    viewport: Object.freeze({ width: 360, height: 800 }),
    appFontScale: 'xl',
    fileSuffix: 'android360x800-app-xl',
    mobile: true,
    emulation: 'Chrome mobile emulation at 360x800 CSS pixels with the App extra-large font setting (1.14 zoom)',
  }),
]);
const OUTPUT_DIR = path.join(
  ROOT,
  'docs',
  'qa',
  'i18n',
  'local-browser-precheck',
  'full-surface-all-profiles-2026-07-29',
);
const REPORT_PATH = path.join(OUTPUT_DIR, 'full-surface-all-profiles-local-browser-precheck.json');
const SURFACE_MANIFEST = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'web', 'src', 'i18n', 'app-surface-manifest.json'), 'utf8'),
);
const manifestProfiles = SURFACE_MANIFEST.captureProfiles;
if (
  !Array.isArray(manifestProfiles)
  || manifestProfiles.join('\n') !== CAPTURE_PROFILES.map(({ id }) => id).join('\n')
) {
  throw new Error('Browser precheck profiles must match app-surface-manifest.json');
}

// ── 局部驗收模式（2026-07-30 Edward 拍板：開發動到哪個畫面才截那幾張，不必每次全拍）──
// 用法例：node scripts/app-full-surface-i18n-browser-precheck.js --states=screen:home,reader:subscription --locales=ja --profiles=iphone-dynamic-type-large
// 帶任一過濾參數＝局部模式：只拍指定組合、檢查照常跑、截圖存到 --out
// （預設 docs/qa/i18n/local-browser-precheck/_targeted/，已列入 .gitignore 不進版控），
// 且完全不改動正式證據報告。不帶參數＝全套 456 張——同日 Edward 補拍板：連打包前也不強制，純選用。
const cliArgs = process.argv.slice(2);
function argValue(name) {
  const hit = cliArgs.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : '';
}
function argList(name) {
  const value = argValue(name);
  return value ? value.split(',').map((v) => v.trim()).filter(Boolean) : null;
}
const FILTER = { states: argList('states'), locales: argList('locales'), profiles: argList('profiles') };
const TARGETED = Boolean(FILTER.states || FILTER.locales || FILTER.profiles);
const TARGETED_OUT = argValue('out')
  ? path.resolve(argValue('out'))
  : path.join(ROOT, 'docs', 'qa', 'i18n', 'local-browser-precheck', '_targeted');
for (const [name, allowed] of [
  ['states', SURFACE_MANIFEST.surfaces.map(({ state }) => state)],
  ['locales', LOCALES.map(({ locale }) => locale)],
  ['profiles', [...CAPTURE_PROFILES, ...ANDROID_PROFILES].map(({ id }) => id)],
]) {
  for (const wanted of FILTER[name] || []) {
    if (!allowed.includes(wanted)) {
      throw new Error(`Unknown --${name} value "${wanted}". Available: ${allowed.join(', ')}`);
    }
  }
}

function playwrightApi() {
  const configured = process.env.MUNEA_PLAYWRIGHT_PATH;
  if (!configured) {
    throw new Error('MUNEA_PLAYWRIGHT_PATH must point to a local Playwright package');
  }
  return require(path.resolve(configured));
}

function chromeExecutable() {
  const configured = process.env.MUNEA_CHROME_PATH;
  if (configured) return configured;
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error('Chrome executable was not found');
  return found;
}

function sourceCommit() {
  return execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
}

// 分支壓成一筆合併（squash）之後，分支上的存檔點不在主線歷史裡，
// 證據檢查「來源必須是 HEAD 的祖先」就會在主線上變紅（2026-11-17 #704 踩到）。
// 所以來源記「從主線分出來的那一點」＋「這條分支改了哪些檔」；拍照當下的存檔點另記 sourceHeadCommit。
function sourceBaseCommit(head) {
  try {
    const base = execFileSync('git', ['merge-base', head, 'origin/main'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^[0-9a-f]{40}$/u.test(base) ? base : head;
  } catch (error) {
    return head;
  }
}

function sourceChangedFiles(base, head) {
  const lines = (args) => execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim().split(/\r?\n/).filter(Boolean);
  const committed = base && head && base !== head
    ? lines(['diff', '--name-status', base, head, '--', '.', ':!docs/qa'])
      .map((line) => line.replace(/\t/gu, ' '))
    : [];
  return [...committed, ...lines(['status', '--short'])];
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function screenshotEvidence(filePath) {
  const stat = fs.statSync(filePath);
  return {
    path: path.relative(ROOT, filePath).replaceAll('\\', '/'),
    bytes: stat.size,
    sha256: sha256(filePath),
  };
}

function catalog(locale) {
  return JSON.parse(
    fs.readFileSync(path.join(ROOT, 'web', 'src', 'i18n', `${locale}.json`), 'utf8'),
  );
}

function sourceLanguageSamples(locale, text, leafTexts, zhCatalog) {
  if (locale === 'zh-TW') return [];
  if (locale === 'en' || locale === 'es') {
    return [...new Set(text.match(/[\u3400-\u9fff\uf900-\ufaff]+/gu) || [])].slice(0, 30);
  }
  const candidates = Object.values(zhCatalog)
    .filter((value) => (
      typeof value === 'string'
      && value.length >= 4
      && value.length <= 80
      && /[\u3400-\u9fff]/u.test(value)
      && !/[ぁ-んァ-ヶ]/u.test(value)
    ));
  const sourceOnlyLeaves = leafTexts.filter((value) => (
    /[\u3400-\u9fff]/u.test(value)
    && !/[ぁ-んァ-ヶ]/u.test(value)
  ));
  return [...new Set(candidates.filter((value) => (
    sourceOnlyLeaves.some((leaf) => leaf.includes(value))
  )))].slice(0, 30);
}

function fallbackLanguageSamples(locale, visibleTexts, catalogs) {
  if (locale === 'zh-TW' || locale === 'en') return [];
  const sourceCatalog = catalogs.en;
  const targetCatalog = catalogs[locale];
  const candidates = [];
  for (const [key, sourceTemplate] of Object.entries(sourceCatalog)) {
    const targetTemplate = targetCatalog[key];
    if (
      typeof sourceTemplate !== 'string'
      || typeof targetTemplate !== 'string'
      || sourceTemplate === targetTemplate
      || sourceTemplate.length < 4
      || !/[A-Za-z]{3}/u.test(sourceTemplate)
    ) continue;
    const sourceWords = sourceTemplate.toLocaleLowerCase('en')
      .match(/[a-z]{3,}/gu) || [];
    const targetWords = new Set(
      targetTemplate.toLocaleLowerCase('en').match(/[a-z]{3,}/gu) || [],
    );
    if (sourceWords.length && sourceWords.every((word) => targetWords.has(word))) continue;
    const parts = sourceTemplate.split(/\{[A-Za-z][A-Za-z0-9_]*\}/u);
    const pattern = parts
      .map((part) => part
        .replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
        .replace(/\s+/gu, '\\s+'))
      .join('.+?');
    const matcher = new RegExp(`^\\s*${pattern}\\s*$`, 'u');
    if (visibleTexts.some((value) => matcher.test(value))) {
      candidates.push(sourceTemplate);
    }
  }
  return [...new Set(candidates)].slice(0, 30);
}

function safeFilePart(value) {
  return value.replaceAll(':', '-').replaceAll('/', '-');
}

async function resetAndPrepareState(page, state) {
  await page.evaluate(async (requestedState) => {
    const $ = selector => document.querySelector(selector);
    const t = (key, fallback, values) => (
      window.MuneaI18n && typeof window.MuneaI18n.t === 'function'
        ? window.MuneaI18n.t(key, values, fallback)
        : fallback
    );
    const setScreen = (id) => {
      document.querySelectorAll('.screen').forEach((screen) => {
        screen.classList.toggle('active', screen.id === id);
        screen.scrollTop = 0;
      });
      document.querySelectorAll('.tab-btn').forEach((button) => {
        button.classList.toggle('active', button.dataset.view === id);
      });
      const tabBar = $('#tabBar');
      if (tabBar) tabBar.classList.toggle('hidden', id === 'connect');
    };
    const showModal = (id) => {
      const modal = document.getElementById(id);
      if (!modal) throw new Error(`Missing modal ${id}`);
      modal.classList.add('show');
      modal.setAttribute('aria-hidden', 'false');
      modal.scrollTop = 0;
      const body = modal.querySelector('.modal');
      if (body) body.scrollTop = 0;
      return modal;
    };

    // 啟動頁在 index.html 裡預設就是顯示的（2026-08-10 新增；不然開 App 會先閃一下首頁）。
    // 拍任何一張畫面之前都要先收掉它跟開場三頁，否則兩者會蓋在每一張截圖上面。
    const bootSplashOverlay = $('#bootSplash');
    if (bootSplashOverlay) bootSplashOverlay.hidden = true;
    const onboardingOverlay = $('#onboarding');
    if (onboardingOverlay) onboardingOverlay.hidden = true;

    document.querySelectorAll('.modal-mask.show').forEach((modal) => {
      modal.classList.remove('show');
      modal.setAttribute('aria-hidden', 'true');
    });
    document.querySelectorAll('.reader-page.show').forEach((reader) => {
      reader.classList.remove('show');
      reader.setAttribute('aria-hidden', 'true');
    });
    const toast = $('#toast');
    if (toast) toast.classList.remove('show');
    const busy = $('#busyCard');
    if (busy) busy.hidden = true;

    // 開場三頁是蓋在最上層的覆蓋層，不是分頁裡的 .screen，所以不能走 setScreen
    if (requestedState === 'screen:onboarding-intro') {
      const intro = document.getElementById('onboarding');
      if (!intro) throw new Error('Missing onboarding intro overlay');
      intro.hidden = false;
      return;
    }

    if (requestedState.startsWith('screen:')) {
      setScreen(requestedState.slice('screen:'.length));
      return;
    }

    if (requestedState.startsWith('chat:')) {
      if (!window.__ptsTest || typeof window.__ptsTest.showIdleChat !== 'function') {
        throw new Error('Chat visual test hook is unavailable');
      }
      window.__ptsTest.showIdleChat();
      const chat = $('#chat');
      const caption = $('#chatCaption');
      const callLabel = $('#callToggleLabel');
      const chatState = requestedState.slice('chat:'.length);
      chat.dataset.state = chatState === 'active' ? 'speaking' : chatState;
      if (chatState === 'connecting') {
        busy.hidden = false;
        $('#busyCardTitle').textContent = t(
          'voice.queue.preparingWithCompanion',
          'Preparing your call…',
          { companion: t('companion.defaultName', 'Munea') },
        );
        $('#busyCardPos').textContent = t('voice.queue.pending', 'Connecting…');
        $('#busyCardNote').textContent = t(
          'voice.queue.etaPreparingSoon',
          'This usually takes a moment.',
        );
        $('#busyCardBtn').textContent = t('voice.queue.cancel', 'Cancel');
      } else if (chatState === 'queued') {
        window.__ptsTest.showQueued();
      } else if (chatState === 'active') {
        caption.textContent = t('voice.runtime.listening', 'Listening');
        callLabel.textContent = t('voice.call.end', 'End call');
      } else if (chatState === 'error') {
        busy.hidden = false;
        $('#busyCardTitle').textContent = t('voice.call.unavailable', 'Calling is unavailable');
        $('#busyCardPos').textContent = '';
        $('#busyCardNote').textContent = t(
          'voice.call.retryLater',
          'Please try again in a moment.',
        );
        $('#busyCardBtn').textContent = t('common.retry', 'Retry');
      }
      return;
    }

    if (requestedState === 'cross-surface:error-and-empty') {
      setScreen('home');
      toast.textContent = t('error.generic', 'Something went wrong. Please try again.');
      toast.classList.add('show');
      return;
    }

    const modalIds = {
      'modal:quiz': 'quizModal',
      'modal:challenge': 'chalModal',
      'modal:activity-detail': 'actDetailModal',
      'modal:feedback': 'feedbackModal',
      'modal:interests': 'interestsModal',
      'modal:safety': 'safetyModal',
      'modal:companion': 'companionSheet',
      'modal:report': 'reportModal',
      'modal:font': 'fontModal',
      'modal:data': 'dataModal',
      'modal:profile': 'profileModal',
      'modal:family-circle': 'famCircleModal',
      'modal:invite-family': 'inviteFamModal',
      'modal:join-circle': 'joinCircleModal',
      'modal:seat-code': 'seatCodeModal',
      'modal:org-consent': 'orgConsentModal',
      'modal:top-up': 'topUpModal',
      'modal:appointment': 'visitModal',
      'modal:history': 'historyModal',
      'modal:consent': 'consentSheet',
      'modal:version': 'versionSheet',
      'modal:medication-reminder': 'medRemindModal',
      'modal:medication-manager': 'medMgrModal',
      'modal:auth': 'authSheet',
      'modal:care-week': 'careWeekModal',
    };
    if (modalIds[requestedState]) {
      setScreen(
        requestedState === 'modal:report' ? 'status'
          : requestedState === 'modal:care-week' ? 'family'
            : 'settings',
      );
      if (requestedState === 'modal:activity-detail') {
        const body = $('#actDetailBody');
        body.replaceChildren();
        const title = document.createElement('h2');
        title.textContent = t('activity.detailTitle', 'Activity details');
        const participants = document.createElement('p');
        participants.className = 'modal-sub';
        participants.textContent = t('activity.noParticipants', 'No participants yet');
        const location = document.createElement('p');
        location.textContent = t('activity.location', 'Location');
        body.append(title, participants, location);
      }
      if (requestedState === 'modal:quiz') {
        $('#quizQ').textContent = t('quiz.question', 'Question');
        $('#quizProgress').textContent = t('quiz.progress', 'Question {current} of {total}', {
          current: 1,
          total: 5,
        });
      }
      if (requestedState === 'modal:version' && $('#versionRow')) {
        $('#versionRow').click();
      } else if (
        requestedState === 'modal:medication-reminder'
        && window.__muneaMedicationTest
        && typeof window.__muneaMedicationTest.showReminder === 'function'
      ) {
        window.__muneaMedicationTest.showReminder({
          name: t('medication.exampleName', 'Medication'),
          time: '08:00',
          slot: 'breakfast',
          streak: 6,
        });
        const medicationName = $('#medDueName');
        if (medicationName) {
          medicationName.textContent = t('medication.genericName', 'Medication');
        }
      } else {
        showModal(modalIds[requestedState]);
      }
      return;
    }

    if (requestedState === 'reader:subscription') {
      setScreen('settings');
      const reader = $('#planModal');
      reader.classList.add('show');
      reader.setAttribute('aria-hidden', 'false');
      reader.scrollTop = 0;
      return;
    }

    if (requestedState === 'reader:legal') {
      setScreen('settings');
      $('#privacyPolicyRow').click();
      return;
    }

    if (requestedState === 'page:notification-settings') {
      setScreen('settings');
      $('#notificationCenterRow').click();
      return;
    }

    if (requestedState === 'modal:notification-inbox') {
      setScreen('settings');
      await window.MuneaNotify.openInbox();
      return;
    }

    throw new Error(`No local visual-state preparer for ${requestedState}`);
  }, state);

  if (state === 'reader:legal') {
    await page.locator('#readerPage.show').waitFor();
    await page.waitForFunction(() => {
      const body = document.getElementById('readerBody');
      return body && body.innerText.trim().length > 100;
    });
  } else if (state === 'page:notification-settings') {
    await page.locator('#notificationSettingsPage.show').waitFor();
  } else if (state === 'modal:notification-inbox') {
    await page.locator('#notificationInboxModal.show').waitFor();
  }
  await page.waitForTimeout(80);
  // 等進場動畫播完才量、才拍：半透明的時候拍，上下兩層畫面會疊在一起，看不出真正的樣子。
  // 一直循環的動畫（例如讀取中的點）永遠不會播完，不等它。
  await page.evaluate(async () => {
    const ending = document.getAnimations().filter((animation) => {
      const end = animation.effect && animation.effect.getComputedTiming().endTime;
      return Number.isFinite(end) && animation.playState === 'running';
    });
    await Promise.race([
      Promise.all(ending.map((animation) => animation.finished.catch(() => {}))),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  });
}

async function stateMetrics(page, surface, locale, catalogs) {
  const anchorSelector = `#${surface.anchorId}`;
  const metrics = await page.locator(anchorSelector).evaluate((element, state) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const visibleText = element.innerText.trim();
    const viewportHeight = document.documentElement.clientHeight;
    const viewportWidth = document.documentElement.clientWidth;
    const isUserContent = (child) => (
      (state === 'screen:home' && child.closest('#bcSlides, .greet-name'))
      || (state === 'modal:medication-reminder' && child.closest('#medDueName'))
      || (
        state === 'screen:family'
        && child.closest(
          '#famFeedBody .feed-item p, #famSwitch .fam-switch-item:not([data-person="all"]):not([data-person="invite"]), '
          + '#healthList .hr-name, #healthList .init-ava, #viewAll .quest-card, '
          + '.person-top .pt-name, .mc-obs',
        )
      )
      || child.closest('.auth-email')
      || (
        state === 'modal:family-circle'
        && child.closest('#fcRoster .rl > b, #fcRoster .init-ava')
      )
    );
    const visibleViewportLeafTexts = [...element.querySelectorAll('*')]
      .filter((child) => {
        const childStyle = getComputedStyle(child);
        if (
          childStyle.display === 'none'
          || childStyle.visibility === 'hidden'
          || Number(childStyle.opacity) === 0
        ) return false;
        const box = child.getBoundingClientRect();
        if (isUserContent(child)) return false;
        return (
          box.width > 0
          && box.height > 0
          && box.right > 0
          && box.left < viewportWidth
          && box.bottom > 0
          && box.top < viewportHeight
          && child.children.length === 0
        );
      })
      .map((child) => child.innerText || child.textContent || '')
      .map((text) => text.trim())
      .filter(Boolean);
    const visibleViewportTextNodes = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode();
    while (textNode) {
      const parent = textNode.parentElement;
      const text = textNode.textContent.trim();
      if (parent && text && !isUserContent(parent)) {
        const parentStyle = getComputedStyle(parent);
        const range = document.createRange();
        range.selectNodeContents(textNode);
        const box = range.getBoundingClientRect();
        if (
          parentStyle.display !== 'none'
          && parentStyle.visibility !== 'hidden'
          && Number(parentStyle.opacity) !== 0
          && box.width > 0
          && box.height > 0
          && box.right > 0
          && box.left < viewportWidth
          && box.bottom > 0
          && box.top < viewportHeight
        ) visibleViewportTextNodes.push(text);
      }
      textNode = walker.nextNode();
    }
    const visibleViewportText = visibleViewportTextNodes
      .join('\n')
      .trim();
    const visibleAttributeTexts = [...element.querySelectorAll('[placeholder], [aria-label], [title]')]
      .filter((child) => {
        if (isUserContent(child)) return false;
        const childStyle = getComputedStyle(child);
        const box = child.getBoundingClientRect();
        return (
          childStyle.display !== 'none'
          && childStyle.visibility !== 'hidden'
          && Number(childStyle.opacity) !== 0
          && box.width > 0
          && box.height > 0
          && box.right > 0
          && box.left < viewportWidth
          && box.bottom > 0
          && box.top < viewportHeight
        );
      })
      .flatMap((child) => ['placeholder', 'aria-label', 'title']
        .map((attribute) => child.getAttribute(attribute))
        .filter(Boolean));
    const overflowingChildren = [...element.querySelectorAll('*')]
      .filter((child) => {
        const childStyle = getComputedStyle(child);
        if (childStyle.display === 'none' || childStyle.visibility === 'hidden') return false;
        // 橫向捲動容器裡的內容本來就會排到畫面外等著被滑過來，不是版面爆掉
        // （.onb-track＝開場三頁，2026-08-10 加入）
        if (child.closest('.hscroll-wrap, .onb-track')) return false;
        const box = child.getBoundingClientRect();
        return (
          box.width > 0
          && box.bottom > 0
          && box.top < viewportHeight
          && (box.left < -2 || box.right > viewportWidth + 2)
        );
      })
      .slice(0, 12)
      .map((child) => ({
        tag: child.tagName.toLowerCase(),
        id: child.id || '',
        className: typeof child.className === 'string' ? child.className.slice(0, 100) : '',
        left: Math.round(child.getBoundingClientRect().left),
        right: Math.round(child.getBoundingClientRect().right),
      }));
    const truncatedTextElements = [...element.querySelectorAll('*')]
      .filter((child) => {
        if (isUserContent(child)) return false;
        const childStyle = getComputedStyle(child);
        if (
          childStyle.display === 'none'
          || childStyle.visibility === 'hidden'
          || childStyle.textOverflow !== 'ellipsis'
        ) return false;
        const box = child.getBoundingClientRect();
        return (
          box.width > 0
          && box.bottom > 0
          && box.top < viewportHeight
          && child.scrollWidth > child.clientWidth + 1
        );
      })
      .slice(0, 12)
      .map((child) => ({
        tag: child.tagName.toLowerCase(),
        id: child.id || '',
        className: typeof child.className === 'string' ? child.className.slice(0, 100) : '',
        text: (child.innerText || child.textContent || '').trim().slice(0, 160),
        clientWidth: Math.round(child.clientWidth),
        scrollWidth: Math.round(child.scrollWidth),
      }));
    return {
      display: style.display,
      visibility: style.visibility,
      rect: {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      visibleText,
      visibleViewportText,
      visibleViewportLeafTexts,
      visibleViewportTextNodes,
      visibleAttributeTexts,
      visibleCharacters: visibleText.length,
      horizontalOverflowPixels: Math.max(
        0,
        Math.ceil(element.scrollWidth - element.clientWidth),
      ),
      overflowingChildren,
      truncatedTextElements,
      documentHorizontalOverflowPixels: Math.max(
        0,
        Math.ceil(document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ),
    };
  }, surface.state);
  const sourceLeaks = sourceLanguageSamples(
    locale,
    `${metrics.visibleViewportText}\n${metrics.visibleAttributeTexts.join('\n')}`,
    [...metrics.visibleViewportTextNodes, ...metrics.visibleAttributeTexts],
    catalogs['zh-TW'],
  );
  const fallbackLeaks = fallbackLanguageSamples(
    locale,
    [...metrics.visibleViewportTextNodes, ...metrics.visibleAttributeTexts],
    catalogs,
  );
  const languageLeaks = [...new Set([...sourceLeaks, ...fallbackLeaks])];
  return {
    ...metrics,
    sourceLanguageSamples: languageLeaks,
    translationResult: languageLeaks.length ? 'fail-source-or-fallback-language-visible' : 'pass',
    layoutResult: (
      metrics.horizontalOverflowPixels === 0
      && metrics.documentHorizontalOverflowPixels === 0
      && metrics.overflowingChildren.length === 0
      && metrics.truncatedTextElements.length === 0
    ) ? 'pass' : 'fail-overflow-or-truncated-text',
    visibilityResult: (
      metrics.display !== 'none'
      && metrics.visibility !== 'hidden'
      && metrics.rect.width > 0
      && metrics.rect.height > 0
      && metrics.visibleCharacters > 0
    ) ? 'pass' : 'fail-not-visible-or-empty',
  };
}

async function main() {
  fs.mkdirSync(TARGETED ? TARGETED_OUT : OUTPUT_DIR, { recursive: true });
  const server = createFixtureServer({ port: PORT });
  await listen(server, PORT);
  const { chromium } = playwrightApi();
  const browser = await chromium.launch({
    executablePath: chromeExecutable(),
    headless: true,
  });
  const sourceHead = sourceCommit();
  const sourceBase = sourceBaseCommit(sourceHead);
  const report = {
    schema: 'munea.app-full-surface-local-browser-precheck.v2',
    recordedAt: new Date().toISOString(),
    result: 'pending',
    releaseEvidence: false,
    sourceBaseCommit: sourceBase,
    sourceHeadCommit: sourceHead,
    sourceChangedFiles: sourceChangedFiles(sourceBase, sourceHead),
    scope: {
      states: SURFACE_MANIFEST.surfaces.map(({ state }) => state),
      locales: LOCALES.map(({ locale }) => locale),
      captureProfiles: CAPTURE_PROFILES.map(({ id, viewport, appFontScale, emulation }) => ({
        id,
        viewport,
        appFontScale,
        emulation,
      })),
      expectedScreenshots: (
        SURFACE_MANIFEST.surfaces.length * LOCALES.length * CAPTURE_PROFILES.length
      ),
      environment: 'local-fixture-only',
      baseUrl: `http://${HOST}:${PORT}`,
      productionTouched: false,
      stagingTouched: false,
      appStoreConnectTouched: false,
      storeKitTouched: false,
      gatewayTouched: false,
      voiceTouched: false,
      avatarTouched: false,
      supabaseTouched: false,
      installedAppUsed: false,
    },
    runtime: {
      browser: 'Google Chrome',
      profiles: CAPTURE_PROFILES,
      fixtureServer: 'scripts/app-i18n-fixture-server.js',
      automation: 'Playwright bulk capture after an agent-browser loopback smoke check',
    },
    networkSafety: {
      loopbackBindOnly: true,
      allowedBrowserDomain: HOST,
      observedExternalRequests: [],
    },
    screens: [],
    failures: [],
    limitations: [
      'This is a 38-state x 4-locale x 3-profile local browser precheck, not exact installed-iPhone release evidence.',
      'The iphone-dynamic-type-large browser profile uses the App extra-large font setting; it does not certify native iOS Dynamic Type behavior.',
      'Native iOS controls, safe-area behavior, font rendering, and physical-device interaction remain part of the exact-build installed-iPhone 456-screenshot release gate.',
      'No production, staging, StoreKit, Gateway, Voice, Avatar, Supabase, or App Store Connect service was exercised.',
    ],
  };
  const catalogs = Object.fromEntries(
    LOCALES.map(({ locale }) => [locale, catalog(locale)]),
  );

  // 沒指定尺寸＝只跑 iPhone 三組（正式證據口徑不變）；Android 三組要明講才跑
  const runProfiles = FILTER.profiles
    ? [...CAPTURE_PROFILES, ...ANDROID_PROFILES].filter(({ id }) => FILTER.profiles.includes(id))
    : CAPTURE_PROFILES;
  const runLocales = LOCALES.filter(({ locale }) => !FILTER.locales || FILTER.locales.includes(locale));
  const runSurfaces = SURFACE_MANIFEST.surfaces.filter(({ state }) => !FILTER.states || FILTER.states.includes(state));
  try {
    for (const profile of runProfiles) {
      for (const expected of runLocales) {
        const context = await browser.newContext({
          locale: expected.htmlLang,
          viewport: profile.viewport,
          ...(profile.mobile ? { isMobile: true, hasTouch: true, userAgent: ANDROID_USER_AGENT } : {}),
        });
        await context.addInitScript((fontScale) => {
          localStorage.setItem('munea.fontScale', fontScale);
        }, profile.appFontScale);
        const page = await context.newPage();
        const browserErrors = [];
        page.on('pageerror', (error) => browserErrors.push(error.message));
        page.on('console', (message) => {
          if (message.type() === 'error') browserErrors.push(message.text());
        });
        await page.route('**/*', async (route) => {
          const requestUrl = new URL(route.request().url());
          if (requestUrl.hostname === HOST) {
            await route.continue();
            return;
          }
          report.networkSafety.observedExternalRequests.push(requestUrl.hostname);
          await route.abort('blockedbyclient');
        });
        await page.goto(
          `http://${HOST}:${PORT}/?lang=${encodeURIComponent(expected.locale)}`,
          { waitUntil: 'networkidle' },
        );
        await page.waitForFunction(
          ({ locale, htmlLang, appFontScale }) => (
            window.MuneaI18n
            && window.MuneaI18n.initialized
            && window.MuneaI18n.current() === locale
            && document.documentElement.lang === htmlLang
            && localStorage.getItem('munea.fontScale') === appFontScale
          ),
          { ...expected, appFontScale: profile.appFontScale },
        );

        for (const surface of runSurfaces) {
          await resetAndPrepareState(page, surface.state);
          const metrics = await stateMetrics(page, surface, expected.locale, catalogs);
          const screenshotPath = path.join(
            TARGETED ? TARGETED_OUT : OUTPUT_DIR,
            `${expected.locale}__${safeFilePart(surface.state)}__${profile.fileSuffix}.png`,
          );
          await page.screenshot({ path: screenshotPath, fullPage: false });
          const record = {
            profile: profile.id,
            viewport: profile.viewport,
            appFontScale: profile.appFontScale,
            locale: expected.locale,
            htmlLang: expected.htmlLang,
            state: surface.state,
            anchorId: surface.anchorId,
            ...metrics,
            browserErrors: [...browserErrors],
            screenshot: screenshotEvidence(screenshotPath),
          };
          report.screens.push(record);
          const failedChecks = [
            record.translationResult,
            record.layoutResult,
            record.visibilityResult,
            ...(record.browserErrors.length ? ['fail-browser-errors'] : []),
          ].filter((result) => result !== 'pass');
          if (failedChecks.length) {
            report.failures.push({
              profile: profile.id,
              locale: expected.locale,
              state: surface.state,
              failedChecks,
              sourceLanguageSamples: record.sourceLanguageSamples,
              overflowingChildren: record.overflowingChildren,
              truncatedTextElements: record.truncatedTextElements,
              browserErrors: record.browserErrors,
            });
          }
          browserErrors.length = 0;
        }
        await context.close();
      }
    }
    report.networkSafety.observedExternalRequests = [
      ...new Set(report.networkSafety.observedExternalRequests),
    ];
    if (report.networkSafety.observedExternalRequests.length) {
      report.failures.push({
        state: 'network-safety',
        failedChecks: ['fail-external-browser-request'],
        hosts: report.networkSafety.observedExternalRequests,
      });
    }
    report.result = report.failures.length ? 'fail-local-precheck' : 'pass-local-precheck';
    report.completedAt = new Date().toISOString();
    // 局部模式不落正式證據報告——它是開發自驗工具，不能冒充全套證據
    if (!TARGETED) fs.writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    else {
      // 局部模式的明細另存在 --out 資料夾裡（不是正式證據；Android 對照要拿它當逐張紀錄）
      report.scope.captureProfiles = runProfiles.map(({ id, viewport, appFontScale, emulation }) => ({
        id, viewport, appFontScale, emulation,
      }));
      report.scope.expectedScreenshots = runProfiles.length * runLocales.length * runSurfaces.length;
      report.runtime.profiles = runProfiles;
      report.limitations = ['Targeted run: only the requested states/locales/profiles. Not release evidence.'];
      fs.writeFileSync(
        path.join(TARGETED_OUT, 'targeted-precheck-report.json'),
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8',
      );
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  if (report.result !== 'pass-local-precheck') {
    if (TARGETED) {
      throw new Error(
        `Targeted i18n precheck found ${report.failures.length} failure(s): `
        + `${JSON.stringify(report.failures)}`,
      );
    }
    throw new Error(
      `Full-surface i18n local precheck found ${report.failures.length} failure(s). `
      + `See ${path.relative(ROOT, REPORT_PATH)}.`,
    );
  }
  process.stdout.write(TARGETED
    ? `Targeted i18n precheck PASS: ${report.screens.length} screenshots in ${path.relative(ROOT, TARGETED_OUT)}.\n`
    : `Full-surface App i18n local precheck PASS: ${report.screens.length} screenshots.\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
