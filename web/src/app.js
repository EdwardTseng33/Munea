import './i18n/legal-routing.js';
import './i18n/medication-schedule.js';
import { startLineBreakMarks, withoutLineBreakMarks } from './i18n/line-breaks.js';

/* Munea 沐寧 — 原型互動
 * 落實 Claude Design「沐寧 沐寧 配色」+ Elfie 融入（安心存摺 / 今天一起完成 / 家人互動）
 * 標 [ENGINE] 處正式版接 castle-voice-engine（中文〔台灣〕優先、英文第二 + 三顆腦 + 擬真 avatar；台語先不承諾）。 */

const $  = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const muneaLocale = () => (window.MuneaI18n ? window.MuneaI18n.current() : 'zh-TW');
const muneaPreferredLanguages = () => (window.MuneaI18n ? window.MuneaI18n.preferredLanguages() : ['zh-TW']);
const muneaT = (key, fallback, values = null) => (
  window.MuneaI18n ? window.MuneaI18n.t(key, values, fallback) : fallback
);
// 分鐘資訊（後端給的 allowance／familyShare／capabilities）：放在檔頭，任何畫面函式都讀得到。說明見 resetCreditMeta 上方。
const CREDIT_META = { allowance: null, familyShare: null, includedMonthly: null, purchased: null, subscription: null };
const legacyStaticTextSources = new WeakMap();
const legacyStaticAttributeSources = new WeakMap();
function localizeLegacyStaticCopy() {
  if (
    !window.MuneaI18n
    || typeof window.MuneaI18n.translateLegacySourceText !== 'function'
    || muneaLocale() === 'zh-TW'
  ) return;
  const excludedParents = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'OPTION']);
  for (const root of document.querySelectorAll('.screen, .modal-mask, .reader-page')) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      if (
        parent
        && !excludedParents.has(parent.tagName)
        && !parent.isContentEditable
        && !parent.hasAttribute('data-i18n')   // 有翻譯鍵的字歸翻譯層管；這裡再翻一次，日文的「日」會跳成「日曜」
      ) {
        if (!legacyStaticTextSources.has(node)) {
          legacyStaticTextSources.set(node, node.nodeValue);
        }
        const source = legacyStaticTextSources.get(node);
        const translated = window.MuneaI18n.translateLegacySourceText(source);
        if (translated !== node.nodeValue) node.nodeValue = translated;
      }
      node = walker.nextNode();
    }
    for (const element of root.querySelectorAll('[placeholder], [aria-label], [title]')) {
      let sources = legacyStaticAttributeSources.get(element);
      if (!sources) {
        sources = {};
        legacyStaticAttributeSources.set(element, sources);
      }
      for (const attribute of ['placeholder', 'aria-label', 'title']) {
        if (!element.hasAttribute(attribute)) continue;
        if (!Object.hasOwn(sources, attribute)) sources[attribute] = element.getAttribute(attribute);
        const translated = window.MuneaI18n.translateLegacySourceText(sources[attribute]);
        if (translated !== element.getAttribute(attribute)) {
          element.setAttribute(attribute, translated);
        }
      }
    }
  }
}
function localizeCanonicalLegacyPanels() {
  if (muneaLocale() === 'zh-TW') return;
  const setText = (selector, key, fallback, values = null) => {
    const element = document.querySelector(selector);
    if (element) element.textContent = muneaT(key, fallback, values);
  };
  const setDirectText = (selector, key, fallback, values = null) => {
    const element = document.querySelector(selector);
    if (!element) return;
    // 同上：底下已經有翻譯標記就別再補，否則外語版會印兩次。
    if (element.querySelector('[data-i18n]')) return;
    [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .forEach((node) => node.remove());
    element.append(document.createTextNode(muneaT(key, fallback, values)));
  };
  const setAttribute = (selector, attribute, key, fallback, values = null) => {
    const element = document.querySelector(selector);
    if (element) element.setAttribute(attribute, muneaT(key, fallback, values));
  };

  // 就診摘要面板（M1 起改為真資料）。原本這裡在幫「寫死假數字的舊面板」做多語，
  // 其中 rptSendBtn 與 rpt-card 已隨改版移除（這裡刻意不寫井字號前綴：smoke.ps1 的
  // 「Frontend id references」會掃全檔的井字號選擇器、連註解也算，
  // 寫了就等於宣告一個不存在的元素，CI 會紅）。面板本文走 data-i18n，
  // 這裡只補 data-i18n 到不了的地方：aria-label、期間膠囊、要帶角色名的頁尾。
  // aria-label 改走 markup 的 data-i18n-aria-label（dom-localizer.js 支援）。
  // 原本在這裡用 JS setAttribute，問題是這整個函式**只在非 zh-TW 才跑**——
  // 等於 aria 只有外語使用者才是對的，中文讀屏使用者拿到的是 markup 裡的字。
  // 宣告式綁定四個語系一視同仁，而且改文案時不會忘記同步。
  $$('#rptPeriodTabs .seg-btn').forEach(button => {
    const days = parseInt(button.dataset.days, 10);
    if (days) button.textContent = muneaT('visit.days', '{n} days', { n: days });
  });
  // 頁尾要帶角色名，而角色是使用者選的（不是字串常數），所以不能單靠 data-i18n
  setText('#rptFoot', 'visit.footer',
    'Compiled by {companion} · Records provided by the family, not a medical diagnosis',
    { companion: (typeof cname === 'function' ? cname() : 'Munea') });

  setText('#historyModal h2', 'history.title', 'Past records');
  setText('#historyModal > .modal > .modal-sub', 'history.subtitle', 'View monthly summaries or choose a date range.');
  const historyMonths = $('#histMonths');
  if (historyMonths && historyMonths.dataset.localizedEmpty !== '1') {
    historyMonths.dataset.localizedEmpty = '1';
    historyMonths.replaceChildren();
    const empty = document.createElement('p');
    empty.className = 'modal-sub';
    empty.textContent = muneaT('history.empty', 'There are no records for this period.');
    historyMonths.appendChild(empty);
  }

  const consentPairs = [
    ['consent.cloudProcessingTitle', 'Voice and text are encrypted and sent to the cloud for processing', 'consent.cloudProcessingBody', 'They are used only to understand you and provide the service.'],
    ['consent.summaryOnlyTitle', 'We don’t store recordings — only the key points of your chats', 'consent.summaryOnlyBody', 'You can view or delete your records in My data.'],
    ['consent.voicePurposeTitle', 'Your voice isn’t used to identify you', 'consent.voicePurposeBody', 'Your chats are used to put together key points and your mood. Family in your circle can see your mood, but not what you said.'],
    ['consent.profileCloudTitle', 'The name, birth month and year, and city you enter are stored online', 'consent.profileCloudBody', 'They’re kept in the cloud in Japan, so you can get them back on a new phone. Photos stay only on this phone.'],
  ];
  $$('#consentSheet .consent-points li').forEach((item, index) => {
    const pair = consentPairs[index];
    if (!pair) return;
    const title = item.querySelector('b');
    const body = item.querySelector('small');
    if (title) title.textContent = muneaT(pair[0], pair[1]);
    if (body) body.textContent = muneaT(pair[2], pair[3]);
  });
  setText('#consentNote', 'consent.dataController', 'Your data is kept until you delete it. You can view, change, or delete it anytime.');
  setText('#consentAgree', 'consent.agree', 'I understand. Start talking');
  setText('#consentDetail', 'consent.detail', 'Read the full privacy notice first');

  setText(
    '#connect .cn-intro p',
    'health.connectDisclosure',
    'Once Apple Health is connected, Munea reads your steps, heart rate, blood pressure (systolic and diastolic), blood oxygen, and sleep each time you open it. It isn’t a medical device. If you feel unwell, see a doctor.',
  );
  setText('#connect .cn-note p', 'health.optionalBody', 'Health data is optional. Your companion can still support you through daily conversations and reminders.', {
    companion: cname(),
  });
  setDirectText(
    '#connect .cn-privacy',
    'health.familyVisibility',
    'Everyone in your family circle can see your health numbers.',
  );

  setText('#feedbackModal h2', 'feedback.title', 'Feedback');
  setText('#feedbackModal > .modal > .modal-sub', 'legacyUi.feedbackSubtitle', 'We read every message.');
  // 意見分類那四顆按鈕不必在這裡補翻譯——它們的 index.html 裡已經有
  // <span data-i18n="feedback.categoryXxx">，翻譯層會處理。
  // 這段是改版殘骸：按鈕本來是純文字，後來改成包在 span 裡，這個迴圈忘了拿掉，
  // 於是 setDirectText 又在 span 後面補一段文字節點，外語版每顆按鈕的字都印兩次
  // （「Informar de un problemaInformar de un problema」，Edward 2026-08-01 抓到）。
  // 中文版不受影響——localizeCanonicalLegacyPanels 開頭就對 zh-TW 直接 return，
  // 所以這個 bug 只有外語看得到，中文走查永遠測不出來。
  // 「附上圖片（選填）＋說明」兩段字也一樣：index.html 已經各自有 data-i18n，這裡再補就會印兩次。
  setDirectText('#fbPhotoAdd', 'feedback.choosePhoto', 'Choose an image');
  const feedbackText = $('#fbText');
  if (feedbackText) feedbackText.placeholder = muneaT(
    'feedback.placeholder',
    'Tell us what happened or what you would like Munea to add',
  );
  setText('#fbSend', 'feedback.submit', 'Send feedback');

  setText('#interestsModal h2', 'interests.title', 'Topics to talk about');
  setText('#interestsModal > .modal > .modal-sub', 'interests.subtitle', 'Choose topics that interest you. You can change them at any time.');
  setText('#interestsSave', 'interests.save', 'Save topics');

  setText('#safetyModal h2', 'safety.title', 'Safety notifications');
  setText('#safetyModal > .modal > .modal-sub', 'legacyUi.safetyDescription', 'The family members you chose are notified when your numbers look off or something in a chat sounds worrying.');
  const safetyTriggers = [
    ['safety.triggerBloodPressure', 'Blood pressure too high or too low'],
    ['safety.triggerHeartRate', 'Heart rate too fast or too slow'],
    ['safety.triggerBloodOxygen', 'Blood oxygen below 90%'],
  ];
  $$('#safetyModal .safety-triggers li').forEach((item, index) => {
    const copy = safetyTriggers[index];
    if (copy) setDirectText(`#safetyModal .safety-triggers li:nth-child(${index + 1})`, copy[0], copy[1]);
  });
  setText('#safetySave', 'safety.save', 'Save safety settings');

  setText('#companionSheet h2', 'companion.settingsTitle', 'Companion');
  setText(
    '#companionSheet > .modal > .modal-sub',
    'companion.settingsIntro',
    'Choose a companion, then give them a name. Their appearance, voice, and personality follow the companion; your memories stay with you.',
  );
  setText('#companionSheet .companion-name-label', 'legacyUi.companionName', 'Name your companion');
  setText('#companionSheet .field-label', 'legacyUi.companionRole', 'Choose an AI companion');
  setAttribute('#companionNameInput', 'placeholder', 'companion.namePlaceholder', 'For example: Ningning, Mia, or Alex');

  setAttribute('#famManageBtn', 'aria-label', 'accessibility.manageFamily', 'Manage family members');
  setAttribute('#chatExit', 'aria-label', 'accessibility.closeChat', 'Close conversation and return home');
  setAttribute('#walkGoal', 'aria-label', 'activity.adjustGoal', 'Adjust step goal');
  setAttribute('#walkDue', 'aria-label', 'activity.deadlineDate', 'Challenge deadline date');
  setAttribute('#walkDueTime', 'aria-label', 'activity.deadlineTime', 'Challenge deadline time');
  setAttribute('#eventName', 'placeholder', 'activity.eventNamePlaceholder', 'For example: Family birthday dinner');
  setAttribute('#eventPlace', 'placeholder', 'activity.eventPlacePlaceholder', 'For example: A nearby restaurant or home');
  setAttribute('#voteQ', 'placeholder', 'activity.voteQuestionPlaceholder', 'For example: Where should we eat this weekend?');
  ['#vo1', '#vo2'].forEach((selector) => setAttribute(
    selector,
    'placeholder',
    'activity.voteOptionPlaceholder',
    'For example: A restaurant or home',
  ));
  setAttribute('#drawPrize', 'placeholder', 'activity.drawPrizePlaceholder', 'For example: Ice cream or a small treat');
  ['#rw1', '#rw2', '#rw3'].forEach((selector) => setAttribute(
    selector,
    'placeholder',
    'activity.rewardPlaceholder',
    'For example: A family meal or a small gift',
  ));
  [
    ['#reportClose', 'accessibility.back', 'Back'],
    ['#profileClose', 'profile.close', 'Close profile'],
    ['#famCircleClose', 'familyCircle.close', 'Close care circle'],
    ['#topUpClose', 'purchase.close', 'Close credit top-up'],
    ['#historyClose', 'history.close', 'Close records'],
  ].forEach(([selector, key, fallback]) => setAttribute(
    selector,
    'aria-label',
    key,
    fallback,
  ));
  setAttribute('#pfNick', 'placeholder', 'profile.familyNicknamePlaceholder', 'e.g. Grandma, John');
  setAttribute('#joinCodeInput', 'placeholder', 'join.codePlaceholder', 'Enter invitation code');
  setAttribute('#visitTitle', 'placeholder', 'appointment.titlePlaceholder', 'For example: Cardiology follow-up');
  setAttribute('#npsSlider', 'aria-label', 'feedback.npsAria', 'Recommendation score from 0 to 10');
  const npsHints = $$('#fbNpsWrap .nps-hint span');
  if (npsHints[0]) npsHints[0].textContent = muneaT('feedback.npsZero', '0 · Not at all likely');
  if (npsHints[1]) npsHints[1].textContent = muneaT('feedback.npsTen', '10 · Very likely');

  setText('#subPlans > .sub-intro', 'subscription.benefitsIntro', 'Every paid plan includes');
  setDirectText('#pointsUnlockNotice', 'subscription.unlockCredits', 'Subscribe to Plus or Pro to buy credit packs.');
  const benefitKeys = [
    ['subscription.benefitVoiceTitle', 'Natural voice companionship', 'subscription.benefitVoiceBody', 'Talk naturally in a familiar language.'],
    ['subscription.benefitCareTitle', 'Everyday care', 'subscription.benefitCareBody', 'Companion reminders and daily records.'],
    ['subscription.benefitFamilyTitle', 'Family care circle', 'subscription.benefitFamilyBody', 'Helps family members stay informed and connected.'],
    ['subscription.benefitMemoryTitle', 'Continuing companion memory', 'subscription.benefitMemoryBody', 'Keeps important people and routines in context.'],
  ];
  $$('#subPlans .sub-value .sv-row').forEach((row, index) => {
    const keys = benefitKeys[index];
    if (!keys) return;
    const title = row.querySelector('.sv-txt b');
    const body = row.querySelector('.sv-txt small');
    if (title) title.textContent = muneaT(keys[0], keys[1]);
    if (body) body.textContent = muneaT(keys[2], keys[3]);
  });
  setText('#subPlans .sub-sec-label', 'subscription.choosePlan', 'Choose a plan');
  const cycleButtons = $$('#subCycle .scyc-btn');
  if (cycleButtons[0]) cycleButtons[0].textContent = muneaT('subscription.billingMonthly', 'Monthly');
  if (cycleButtons[1]) {
    const labelNode = [...cycleButtons[1].childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
    if (labelNode) labelNode.textContent = `${muneaT('subscription.billingYearly', 'Yearly')} `;
    const badge = cycleButtons[1].querySelector('.scyc-badge');
    if (badge) badge.textContent = muneaT('subscription.savePercent', 'Save {percent}%', { percent: 20 });
  }
  const creditRuleKeys = [
    ['subscription.monthlyCreditsTitle', 'Monthly plan credits', 'subscription.monthlyCreditsBody', 'Issued again each billing period.'],
    ['subscription.purchasedCreditsTitle', 'Purchased credits', 'subscription.purchasedCreditsBody', 'They do not expire.'],
    ['subscription.deductionOrderTitle', 'Credit order', 'subscription.deductionOrderBody', 'Monthly credits are used before purchased credits.'],
  ];
  $$('#subPlans .credit-rules .cr-row').forEach((row, index) => {
    const keys = creditRuleKeys[index];
    if (!keys) return;
    const title = row.querySelector('b');
    const body = row.querySelector('.cr-note');
    if (title) title.textContent = muneaT(keys[0], keys[1]);
    if (body) body.textContent = muneaT(keys[2], keys[3]);
  });
  localizePurchasePlanContent();

  const changelog = $('#changelogList');
  if (changelog) {
    changelog.replaceChildren();
    const summary = document.createElement('p');
    summary.className = 'modal-sub';
    summary.textContent = muneaT(
      'version.localizedSummary',
      'Medication and visit changes made offline are now saved once you reconnect.',
    );
    changelog.appendChild(summary);
  }
  setText('#versionSheet h2', 'version.title', "What's new");
  const versionSubtitle = $('#versionSheet > .modal > .modal-sub');
  if (versionSubtitle && versionSubtitle.firstChild) {
    versionSubtitle.firstChild.textContent = `${muneaT('app.title', 'Munea')} `;
  }
  setText('#verClose', 'version.close', 'Got it');
}
let muneaRendererCopyCache = null;
function muneaRendererCopy() {
  if (muneaRendererCopyCache) return muneaRendererCopyCache;
  const api = window.MuneaAppRendererCopy;
  if (!api || typeof api.createAppRendererCopy !== 'function') return null;
  muneaRendererCopyCache = api.createAppRendererCopy({
    t: (key, values) => muneaT(key, key, values),
  });
  return muneaRendererCopyCache;
}
let muneaPurchaseFlowCache = null;
function muneaPurchaseFlow() {
  if (muneaPurchaseFlowCache) return muneaPurchaseFlowCache;
  const api = window.MuneaPurchaseFlow;
  if (!api || typeof api.createPurchaseFlow !== 'function') return null;
  muneaPurchaseFlowCache = api.createPurchaseFlow({
    t: (key, values) => muneaT(key, key, values),
  });
  return muneaPurchaseFlowCache;
}
function localizePurchasePlanContent() {
  const benefitsIntro = document.querySelector('#subPlans > .sub-intro');
  if (benefitsIntro) benefitsIntro.textContent = muneaT(
    'subscription.benefitsIntro',
    'Every paid plan includes',
  );
  const unlockNotice = $('#pointsUnlockNotice');
  if (unlockNotice) unlockNotice.textContent = muneaT(
    'subscription.unlockCredits',
    'Subscribe to Plus or Pro to buy credit packs.',
  );
  const benefitKeys = [
    ['subscription.benefitVoiceTitle', 'Natural voice companionship', 'subscription.benefitVoiceBody', 'Talk naturally in a familiar language.'],
    ['subscription.benefitCareTitle', 'Everyday care', 'subscription.benefitCareBody', 'Companion reminders and daily records.'],
    ['subscription.benefitFamilyTitle', 'Family care circle', 'subscription.benefitFamilyBody', 'Helps family members stay informed and connected.'],
    ['subscription.benefitMemoryTitle', 'Continuing companion memory', 'subscription.benefitMemoryBody', 'Keeps important people and routines in context.'],
  ];
  $$('#subPlans .sub-value .sv-row').forEach((row, index) => {
    const keys = benefitKeys[index];
    if (!keys) return;
    const title = row.querySelector('.sv-txt b');
    const body = row.querySelector('.sv-txt small');
    if (title) title.textContent = muneaT(keys[0], keys[1]);
    if (body) body.textContent = muneaT(keys[2], keys[3]);
  });
  const planLabel = $('#subPlans .sub-sec-label');
  if (planLabel) planLabel.textContent = muneaT('subscription.choosePlan', 'Choose a plan');
  const cycleButtons = $$('#subCycle .scyc-btn');
  if (cycleButtons[0]) cycleButtons[0].textContent = muneaT('subscription.billingMonthly', 'Monthly');
  if (cycleButtons[1]) {
    const labelNode = [...cycleButtons[1].childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
    if (labelNode) labelNode.textContent = `${muneaT('subscription.billingYearly', 'Yearly')} `;
    const badge = cycleButtons[1].querySelector('.scyc-badge');
    if (badge) badge.textContent = muneaT('subscription.savePercent', 'Save {percent}%', { percent: 20 });
  }
  const creditRuleKeys = [
    ['subscription.monthlyCreditsTitle', 'Monthly plan credits', 'subscription.monthlyCreditsBody', 'Issued again each billing period.'],
    ['subscription.purchasedCreditsTitle', 'Purchased credits', 'subscription.purchasedCreditsBody', 'They do not expire.'],
    ['subscription.deductionOrderTitle', 'Credit order', 'subscription.deductionOrderBody', 'Monthly credits are used before purchased credits.'],
  ];
  $$('#subPlans .credit-rules .cr-row').forEach((row, index) => {
    const keys = creditRuleKeys[index];
    if (!keys) return;
    const title = row.querySelector('b');
    const body = row.querySelector('.cr-note');
    if (title) title.textContent = muneaT(keys[0], keys[1]);
    if (body) body.textContent = muneaT(keys[2], keys[3]);
  });
  // 2026-12-20 重新設計：兩張卡上下排。收起來的那張一行講完；選到的那張攤開講三件事——每月幾分鐘、家人圈幾個人、看得到多久的變化。
  // 沒有共用分鐘（Edward 2026-11-25／26）→ 人數底下直接寫「分鐘各用各的」，不讓人以為 4 個人分 100 分鐘。
  const planCardFacts = {
    plus: { minutes: 100, members: 4 },
    pro: { minutes: 200, members: 12 },
  };
  $$('#planPick .ppk').forEach((card) => {
    const facts = planCardFacts[card.dataset.t];
    if (!facts) return;
    const nf = new Intl.NumberFormat(muneaLocale());
    const brief = card.querySelector('.ppk-bt');
    if (brief) brief.textContent = muneaT('subscription.planBrief', '{minutes} min a month, family circle of {members}', {
      minutes: nf.format(facts.minutes), members: facts.members,
    });
    const minutesLine = card.querySelector('.ppk-min');
    if (minutesLine) {
      const num = document.createElement('b');
      num.className = 'ppk-num';
      num.textContent = nf.format(facts.minutes);
      const unit = document.createElement('span');
      unit.className = 'ppk-unit';
      // 只講每月幾分鐘，不換算成「一天幾分鐘」（Edward 2026-12-20：算分鐘是商業模式，不要讓人去感覺一天能聊多久）
      unit.textContent = muneaT('subscription.planMinutesUnit', 'min / month');
      // 螢幕報讀念完整的一句，不要念成「100」「分鐘／月」兩截
      minutesLine.setAttribute('aria-label', muneaT('subscription.planMonthlyMinutes', '{minutes} minutes a month', {
        minutes: nf.format(facts.minutes),
      }));
      minutesLine.replaceChildren(num, unit);
    }
    const membersLine = card.querySelector('.ppk-ln .ppk-lt');
    if (membersLine) {
      const people = document.createElement('span');
      people.textContent = muneaT('subscription.familyMemberLimit', 'Up to {members} people in your family circle', { members: facts.members });
      const own = document.createElement('span');
      own.textContent = muneaT('subscription.minutesSeparate', 'Everyone uses their own minutes');
      membersLine.replaceChildren(people, own);
    }
    const trendLine = card.querySelector('.ppk-tr .ppk-lt');
    if (trendLine) trendLine.textContent = muneaT('subscription.healthTrendAccess', 'Full 7-day and 30-day health trends');
  });
  // 分鐘用完、升級提醒那兩張小單上面的「寧寧・AI 健康管家」。升級提醒那段是 index.html 的行內程式（有內容安全雜湊鎖著），
  // 所以名字用樣式變數給，兩張單共用一個地方。
  // 中文一行「寧寧・AI 健康管家」；其他語言字長，名字和身分各一行（\a 是樣式字串裡的換行）。
  document.documentElement.style.setProperty('--mate-line', [
    muneaT('companion.nening.name', 'Nina'), muneaT('home.companionRole', 'AI health companion'),
  ].map((text) => JSON.stringify(text)).join(/^zh/.test(muneaLocale()) ? ' "・" ' : ' "\\a" '));
  const legalTerms = $('#legalTermsLink');
  const legalPrivacy = $('#legalPrivacyLink');
  const legalLine = $('#subPlans .sub-legal');
  if (legalLine && legalTerms && legalPrivacy) {
    [...legalLine.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .forEach((node) => node.remove());
    legalTerms.textContent = muneaT('reader.termsTitle', 'Terms of Service');
    legalPrivacy.textContent = muneaT('reader.privacyTitle', 'Privacy Policy');
    // 中文、日文字跟連結之間不空格（「詳見使用條款與隱私權政策」）；英西文照常空一格
    const gap = /^(?:zh|ja)/.test(muneaLocale()) ? '' : ' ';
    legalLine.insertBefore(
      document.createTextNode(`${muneaT(
        'subscription.renewalDisclosure',
        'Renews automatically through your Apple Account. Cancel anytime in iPhone Settings; you keep access until the end of the current period. See',
      )}${gap}`),
      legalTerms,
    );
    legalLine.insertBefore(
      document.createTextNode(`${gap}${muneaT('subscription.legalAnd', 'and')}${gap}`),
      legalPrivacy,
    );
    legalLine.appendChild(document.createTextNode(muneaT('subscription.legalPeriod', '.')));
  }
  // 1 點＝1 分鐘，畫面上一律講分鐘（2026-11-20）：每格只寫「幾分鐘」＋價格，不再另寫「約可使用幾分鐘」
  $$('.tu-card').forEach((card) => {
    const credits = Number(card.dataset.p || 0);
    const formatted = new Intl.NumberFormat(muneaLocale()).format(credits);
    const amount = card.querySelector('b');
    if (amount) amount.textContent = muneaT('purchase.creditsAmount', '{credits} minutes', { credits: formatted });
  });
  const manage = $('#planCancelBtn');
  if (manage) manage.textContent = muneaT('purchase.manageSubscription', 'Manage subscription');
  const restore = $('#restoreBtn');
  if (restore) restore.textContent = muneaT('purchase.restore', 'Restore purchases');
}

// 這句話「像不像使用者真的說出口的話」——判準跟著他當下的語系走（Edward 2026-07-31 拍板）
//
// 為什麼不能一套標準管四國：台灣的長輩不會突然冒出韓文，出現韓文＝語音聽錯了、必須擋
// （7/14 事故就是「アラ」混在中文裡、被比例式守門放行）；但日文版看到假名是天經地義的，
// 同一套標準會把日本用戶的正常句子整批擋在門外——那不是防雜訊，那是讓功能對外國人全滅。
//
// 夾雜英文一律放行：長輩會說「我去看 doctor」「血壓 OK」，那是正常說法不是雜訊；
// 舊版「連續 3 個英文字母就擋」連這種話都擋，是只有中文時期的權宜寫法。
const MUNEA_SPEECH_RULES = {
  // local＝這個語系的本命字；alien＝一出現就代表聽錯了的字；minUnique＝字元重複到什麼程度算雜訊
  // 拉丁語系的 minUnique 必須放低：字母只有 26 個，長句本來就一直重複，用中文的 0.5 會誤殺整句英文
  'zh-TW': { local: /[一-龥]/, alien: /[぀-ヿ가-힣Ѐ-ӿ]/, minUnique: 0.5 },
  ja: { local: /[぀-ヿ一-龥]/, alien: /[가-힣Ѐ-ӿㄅ-ㄪ]/, minUnique: 0.45 },
  en: { local: /[A-Za-z]/, alien: /[぀-ヿ가-힣Ѐ-ӿ一-龥ㄅ-ㄪ]/, minUnique: 0.22 },
  es: { local: /[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/, alien: /[぀-ヿ가-힣Ѐ-ӿ一-龥ㄅ-ㄪ]/, minUnique: 0.22 },
};
function muneaSpeechRule(locale) {
  return MUNEA_SPEECH_RULES[locale || muneaLocale()] || MUNEA_SPEECH_RULES['zh-TW'];
}
function muneaIsCleanSpeechText(raw, locale) {
  const s = String(raw == null ? '' : raw).replace(/\s+/g, '');
  if (!s) return false;
  const rule = muneaSpeechRule(locale);
  if (rule.alien.test(s)) return false;         // 別的語系的字冒出來＝聽錯了（7/14 事故那道防線，逐語系保留）
  if (/(.)\1{4,}/.test(s)) return false;        // 同一個字連著出現 5 次以上＝雜訊，跟語言無關
  // 算比例前先扣掉標點與符號，否則「血壓 OK！」的驚嘆號會稀釋掉本命字
  const meaningful = s.replace(/[\p{P}\p{S}\p{Z}\p{M}]/gu, '');
  if (!meaningful) return false;
  const chars = [...meaningful];
  let localCount = 0, latinCount = 0, digitCount = 0;
  chars.forEach(c => {
    if (rule.local.test(c)) localCount += 1;
    if (/[A-Za-z]/.test(c)) latinCount += 1;
    if (/\d/.test(c)) digitCount += 1;
  });
  if (!localCount) return false;                                       // 一個本命字都沒有＝這不是他在講的語言
  if ((localCount + latinCount + digitCount) / chars.length < 0.9) return false;  // 其餘都是不明字元＝雜訊
  if (localCount / chars.length < 0.3) return false;                   // 夾字可以，但不能反客為主
  if (new Set(s).size / s.length < rule.minUnique) return false;
  return true;
}
function muneaIsCleanDisplayText(raw, maxLength = 160) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > maxLength) return false;
  if (/[\u0000-\u001f\u007f\ufffd<>]/u.test(s)) return false;
  if (/[\u202a-\u202e\u2066-\u2069]/u.test(s)) return false;
  if (/(?:javascript|data)\s*:|https?:\/\//iu.test(s)) return false;
  const meaningful = s.replace(/[\p{P}\p{S}\p{Z}\p{M}]/gu, '');
  if (!meaningful || !/[\p{L}\p{N}]/u.test(meaningful)) return false;
  const characters = [...meaningful.toLocaleLowerCase(muneaLocale())];
  // 「同幾個字一直重複＝雜訊」：英文只有 26 個字母、日文假名約 50 個，句子一長比例一定會掉下來，
  // 所以分母最多算 40。以前直接除以全長，英文超過約 60 個字母的家人帶話整則不顯示（2026-12-19 截圖抓到）。
  if (characters.length >= 6 && new Set(characters).size / Math.min(characters.length, 40) < 0.35) return false;
  return true;
}
// 顯示前再守一次門（Edward 2026-07-15 事故：首頁招呼卡以外，用藥/看診/留意卡都還在印未過濾的存檔文字）
// 存檔時就算漏接、或手機裡已經存著舊的髒資料，畫面上都不該印出來——不乾淨就退回 fallback，不留原文
function muneaSafeDisplayText(raw, fallback, maxLength) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return fallback;
  return muneaIsCleanDisplayText(s, maxLength) ? s : fallback;
}
// 頭像底色的唯一清單——這八個色號在 styles.css 裡真的存在。
// 以前分配顏色的地方寫了 p-ma / p-ba / p-jie 這種 CSS 沒有的名字，
// 套上去等於沒有顏色；集中成一份之後，色號寫錯就會在同一個地方被抓到。
// p-me 不在裡面：那是「本人」專用，借給家人會讓兩個人看起來是同一個。
const MUNEA_AVA_TINTS = ['p-ama', 'p-zhi', 'p-bao', 'p-lin', 'p-hai', 'p-ye', 'p-mo', 'p-mei'];
// p-ama 留給本人：帳號照片是照這個色號貼上去的（applyUserAvatar），配給家人就會變成家人頂著你的照片。
const MUNEA_SELF_TINT = 'p-ama';
const MUNEA_FAMILY_TINTS = MUNEA_AVA_TINTS.filter(t => t !== MUNEA_SELF_TINT);
function muneaSafeTint(tint, seedName) {
  if (MUNEA_FAMILY_TINTS.indexOf(tint) >= 0) return tint;
  const key = String(seedName || '');
  let sum = 0;
  for (let i = 0; i < key.length; i += 1) sum = (sum * 31 + key.charCodeAt(i)) % 9973;
  return MUNEA_FAMILY_TINTS[sum % MUNEA_FAMILY_TINTS.length];
}
// 一份名單一起配色，保證同一家人不會兩個人同色。
// 各自去算的話會撞（用名字算出來的顏色本來就可能相同），而家人是一起出現在同一排的——
// 兩個一樣的圓圈看起來就是同一個人。本人（self）永遠留著自己的顏色不參與輪替。
function muneaAssignTints(list) {
  const used = new Set();
  return (list || []).map((m, i) => {
    if (!m || m.self) return m;
    let t = MUNEA_FAMILY_TINTS.indexOf(m.tint) >= 0 ? m.tint : '';
    if (!t || used.has(t)) t = MUNEA_FAMILY_TINTS.find(x => !used.has(x)) || MUNEA_FAMILY_TINTS[i % MUNEA_FAMILY_TINTS.length];
    used.add(t);
    return Object.assign({}, m, { tint: t });
  });
}
// 頭像上那一個字。「お母さん／お父さん」「阿嬤／阿公」第一個字都一樣，看不出是誰，改取下一個字。
function muneaInitial(name) {
  const chars = Array.from(String(name || '').trim());
  return (chars.length > 1 && (chars[0] === '\u304a' || chars[0] === '\u963f') ? chars[1] : chars[0]) || '';
}
// 家人照名字取（舊資料存過的字可能是「お」）；本人沿用存好的那個字。
function muneaMemberInitial(member) {
  const m = member || {};
  return (m.self ? (m.init || muneaInitial(m.name)) : (muneaInitial(m.name) || m.init)) || '';
}
function muneaEscapeHtml(raw) {
  return String(raw == null ? '' : raw).replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

const OVERLAYS = ['med', 'connect', 'chat'];
const AVATAR_ENGINE_MODES = Object.freeze({
  STATIC_CSS: 'static-css',
  TWO_D_VISEME: '2d-viseme',
  DITTO: 'ditto',
  LIVE_AVATAR: 'liveavatar',
});
const VOICE_PROVIDER_MODES = Object.freeze({
  STATIC_FALLBACK: 'static-fallback',
  STT_CHAT_TTS: 'stt-chat-tts',
  GEMINI_LIVE: 'gemini-live',
  INTERACTIONS: 'interactions',
});
const TWO_D_AVATARS = new Set(['munea-2d-xiaoyun', 'munea-2d-ayuan', 'munea-2d-mimi', 'munea-2d-wangcai']);

/* ===== [ENGINE] 角色模板 vs 使用者命名：模板決定外觀/聲音/人格，名字由使用者取 ===== */
const CompanionProfile = window.MuneaCompanionProfile;
const CHARACTER_TEMPLATES = CompanionProfile.templates;
// 男生角色全數下線（Edward 2026-09-30）：存檔裡是男生角色的人一開機就改由寧寧陪伴，
// 畫面就緒後再同步回雲端並說一句（只說一次）。要在 loadProfile 之前看原始存檔才認得出來。
const companionRetiredOnBoot = CompanionProfile.storedTemplateRetired();
let savedCompanionProfile = CompanionProfile.loadProfile();
let currentAvatarId = savedCompanionProfile.templateId;
let companionDisplayName = savedCompanionProfile.displayName;
let companionNameTouched = savedCompanionProfile.nameTouched;
// 動物角色（咪咪/旺財）先下架（Edward 2026-07-09：擬真臉引擎做不了卡通動物）——選過的自動回「溫柔型」寧寧、不留半殘狀態
const REMOVED_AVATARS = new Set(['munea-2d-mimi', 'munea-2d-wangcai', 'munea-2d-xiaoyun', 'munea-2d-ayuan']);   // V1 只留兩位擬真真人（Edward 2026-07-10）
if (REMOVED_AVATARS.has(currentAvatarId)) {
  currentAvatarId = 'nening-real-female';
  savedCompanionProfile.templateId = currentAvatarId;
  if (['咪咪', '旺財', '小昀', '阿原'].indexOf((companionDisplayName || '').trim()) >= 0) { companionDisplayName = '寧寧'; companionNameTouched = false; }
}
let currentChar = CompanionProfile.templateFor(currentAvatarId).backendChar; // 後端角色模板，決定腦＋聲音
let chatHistory = [];            // 多輪對話脈絡
let chatOpened = false;          // 這次進聊聊她有沒有先開過口
let chatAudio = null;
let companionBackendSyncing = false;
let accountBootstrapPromise = null;
let latestTrustedLocaleContext = null;
let activeChatSessionId = null;
let activeChatStartedAt = 0;
let activeChatTurnCount = 0;
let latestAiContext = null;
let latestAiContextSource = 'not loaded';
let latestRelationshipState = null;
const ACCOUNT_BOOTSTRAP_KEY = 'munea.accountBootstrapped.v1';
const ACCOUNT_BOOTSTRAP_USER_KEY = 'munea.accountBootstrappedUser.v1';
const ONBOARDING_COMPLETED_KEY = 'munea.onboardingCompleted.v1';
const AI_PROVIDER_CONSENT_KEY = 'munea.aiProviderConsent.v1';
const AI_PROVIDER_CONSENT_VERSION = '2026-07-02-ai-provider-v1';
const DEV_FIXTURE_MARKER_KEY = 'munea.developmentFixtures.v1';
// 開帳與個人資料重整（2026-07-24）：首登一次性彈個人資料卡的旗標——填了或跳過都算「問過」，
// 之後永不再自動彈；跳過者靠首頁「幫你留意」裡的一則提醒（見 syncProfileNudge）自己回來補。
// 2026-07-28 Edward 拍板：原本的獨立小卡＋關閉 X 整組退役，改收進留意卡輪播——
// 輪播 5.2 秒自己轉走＝天生不強迫，不需要 X（舊 X 被樣式蓋住等於沒用，是這次的起因）。
const PERSON_PROFILE_PROMPT_KEY = 'munea.personProfilePrompted.v1';

/* ===== AvatarRuntime：先把即時 avatar 的共用合約立起來 =====
 * mode=static-css 先用靜態圖 + CSS 呼吸/眨眼/聲波；之後 Ditto / LiveAvatar 只要接這層。 */
let speakTimer = null;
let visemeTimer = null;
let avatarSession = null;
const avatarRuntime = {
  modes: AVATAR_ENGINE_MODES,
  mode: AVATAR_ENGINE_MODES.STATIC_CSS,
  decision: null,
  state: 'idle',
  viseme: 'rest',
  character: currentChar,
  resolveMode(avatarId = currentAvatarId) {
    const forced = new URLSearchParams(location.search).get('avatar');
    if (forced === '2d') return AVATAR_ENGINE_MODES.TWO_D_VISEME;
    if (forced === 'static') return AVATAR_ENGINE_MODES.STATIC_CSS;
    if (Object.values(AVATAR_ENGINE_MODES).includes(forced)) return forced;
    return TWO_D_AVATARS.has(avatarId) ? AVATAR_ENGINE_MODES.TWO_D_VISEME : AVATAR_ENGINE_MODES.STATIC_CSS;
  },
  setMode(mode) {
    const valid = Object.values(AVATAR_ENGINE_MODES).includes(mode);
    this.mode = valid ? mode : AVATAR_ENGINE_MODES.STATIC_CSS;
    const sc = $('#chat');
    if (sc) sc.dataset.avatarMode = this.mode;
  },
  setDecision(decision) {
    this.decision = decision || null;
    if (this.decision && this.decision.selectedMode) this.setMode(this.decision.selectedMode);
  },
  setViseme(shape) {
    this.viseme = shape || 'rest';
    const sc = $('#chat');
    if (sc) sc.dataset.avatarViseme = this.viseme;
  },
  setState(st) {
    this.state = st;
    const sc = $('#chat');
    if (sc) {
      sc.dataset.state = st;
      sc.dataset.avatarMode = this.mode;
      sc.dataset.avatarViseme = this.viseme;
    }
    if (st !== 'speaking') this.stopMockViseme();
  },
  setCharacter(name, avatarId) {
    this.character = name;
    if (avatarId) currentAvatarId = avatarId;
    this.setMode(this.resolveMode(avatarId));
    this.setViseme('rest');
    const nm = $('#chatName'); if (nm) nm.textContent = name;
    const fimg = $('#faceImg');
    if (fimg && avatarId) {
      const template = templateFor(avatarId);
      fimg.src = template.fullAsset || template.homeAsset || template.thumbAsset || ('avatars/' + avatarId + '.png');
      fimg.classList.toggle('sq', !template.fullAsset);
    }
  },
  startMockViseme(ms) {
    this.stopMockViseme();
    if (this.mode !== AVATAR_ENGINE_MODES.TWO_D_VISEME) return;
    const shapes = ['open', 'wide', 'round', 'smile', 'open', 'rest'];
    let i = 0;
    this.setViseme(shapes[i]);
    visemeTimer = setInterval(() => {
      i = (i + 1) % shapes.length;
      this.setViseme(shapes[i]);
    }, 120);
    setTimeout(() => this.stopMockViseme(), ms);
  },
  // 真語音通話的嘴型：跟著她「實際的聲音大小」動（有聲音才動嘴、停頓就合嘴）— Edward 7/9 六角色全 avatar
  startLiveViseme(getLevel) {
    this.stopMockViseme();
    if (this.mode !== AVATAR_ENGINE_MODES.TWO_D_VISEME) return;
    const shapes = ['open', 'wide', 'round', 'smile'];
    let i = 0;
    visemeTimer = setInterval(() => {
      const lv = Math.max(0, Math.min(1, getLevel ? (getLevel() || 0) : 0));
      if (lv > 0.05) { i = (i + 1) % shapes.length; this.setViseme(shapes[i]); }
      else this.setViseme('rest');
    }, 110);
  },
  stopMockViseme() {
    clearInterval(visemeTimer);
    visemeTimer = null;
    this.setViseme('rest');
  },
  speak(text, audioMs = 0) {
    this.setState('speaking');
    clearTimeout(speakTimer);
    const ms = audioMs || Math.min(8000, Math.max(2200, (text ? text.length : 8) * 165));
    this.startMockViseme(ms);
    speakTimer = setTimeout(() => {
      if (this.state === 'speaking') {
        this.setState('idle');
        setLocalizedCallHint('ready');
      }
    }, ms);
    return ms;
  },
  onAudioEnd() {
    if (this.state === 'speaking') {
      this.setState('idle');
      setLocalizedCallHint('ready');
    }
  },
};
window.MuneaAvatarRuntime = avatarRuntime;

function setFaceState(st) { avatarRuntime.setState(st); }
function faceSpeak(text, audioMs = 0) {
  const ms = avatarRuntime.speak(text, audioMs);
  recordAvatarUsage(text, ms);
  return ms;
}
function setCallHint(text, busy) {
  const cap = $('#chatCaption');
  if (cap) { cap.textContent = text; cap.classList.toggle('cap-busy', !!busy); }
}
// ── 聊聊頁上方那兩行（2026-12-20 新設計）──
// 小字＝「寧寧・AI 健康管家」，接通後換成「寧寧・0:21」。大字＝一句話，只在他需要知道時出現；她在說話時留白（看她就好）。
// 大字只有 renderChatSay() 會寫。其他地方只告訴它現在是什麼狀況：撥號／接通／掛斷（chatPhase）、
// 通話中的狀態（setFaceStatus）、靜音（setMicMuted）、辦好一件事（announceVoiceDone）。
// 要說實話（2026-12-18 Edward「前面講話幾乎都沒有回應」）：還沒接通不寫「我在聽」；麥克風關著、聲音被擋住、線路在重接，都照實寫。
const CHAT_SAY_KEYS = Object.freeze({
  connected: 'voice.runtime.listening',
  ready: 'voice.runtime.listening',
  developerReady: 'voice.runtime.listening',
  listening: 'voice.runtime.listening',
  heard: 'voice.runtime.heard',
  thinking: 'voice.runtime.thinking',
  speaking: '',
  connecting: 'voice.connecting',
  reconnecting: 'voice.connecting',
  didNotHear: 'voice.runtime.didNotHear',
  playbackBlocked: 'voice.runtime.playbackBlocked',
  microphoneTapToResume: 'voice.runtime.microphoneTapToResume',
  microphonePermission: 'voice.runtime.microphonePermission',
});
// 這幾種要他知道或動手，字幕開著也要先讓這句出來
const CHAT_SAY_OVER_CAPTION = new Set(['connecting', 'reconnecting', 'didNotHear', 'playbackBlocked', 'microphoneTapToResume', 'microphonePermission']);
let chatSayState = '';
let chatDone = null, chatDoneTimer = 0;
let micMuted = false;
function chatPhase() {
  if (callConnected) return 'call';
  if (callDialing || callPreflightPending) return 'dialing';
  return _callEndState ? 'ended' : 'idle';
}
// 主機說剩 0 分鐘（不是手機自己猜的、也不是上次留下來的舊數字）才算用完。還沒問到、訪客、測試身分都照舊可以按開始。
function chatOutOfMinutes() {
  try { return isLoggedIn() && !_creditFromSnap && Number.isFinite(POINTS.serverRemaining) && POINTS.serverRemaining <= 0 && !isGatewayDeveloperProfile(); }
  catch (e) { return false; }
}
function renderChatSay() {
  try {
    const chat = document.getElementById('chat');
    const el = chat && chat.querySelector('.fn-status');
    if (!el) return;
    const phase = chatPhase();
    chat.dataset.phase = phase;
    const inCall = phase === 'call';
    const done = inCall ? chatDone : null;
    let text = '', dots = false;
    // 待機而且分鐘用完：直接講，底下換成去看方案／加買的那顆（2026-12-29）。以前要按了「開始聊聊」才知道。
    // 只換待機的字和按鈕；撥號鍵 #callToggle 本身不動，分鐘一回來就換它出來。
    const out = phase === 'idle' && chatOutOfMinutes(), outBtn = document.getElementById('chatOutBtn');
    chat.classList.toggle('no-minutes', out);
    if (outBtn) {
      outBtn.hidden = !out;
      outBtn.textContent = !out ? '' : (window.MMPLAN && window.MMPLAN.isFree()) ? muneaT('paywall.seePlans', '看看方案') : muneaT('settings.topUpCredits', '加買分鐘');
    }
    if (phase === 'idle') text = out ? muneaT('credits.exhaustedTitle', '') : muneaT('voice.call.offline', '');
    else if (phase === 'dialing') { text = muneaT('voice.call.dialing', ''); dots = true; }
    else if (done) text = done.title;
    else if (inCall && micMuted) text = voiceRuntimeCopy('microphoneMutedHint');
    else if (inCall && CHAT_SAY_KEYS[chatSayState]) {
      text = muneaT(CHAT_SAY_KEYS[chatSayState], '');
      dots = chatSayState === 'thinking' || chatSayState === 'connecting' || chatSayState === 'reconnecting';
    }
    if (dots) text = text.replace(/[。.…]+$/, '');   // 後面接會動的三點，不再留句點
    const caption = captionsOn && !!chat.querySelector('.face-caption-box')
      && !(inCall && (done || (micMuted && chatSayState !== 'speaking') || CHAT_SAY_OVER_CAPTION.has(chatSayState)));   // 關著麥克風聽她講，字幕照樣要看得到
    chat.classList.toggle('show-caption', caption);
    chat.classList.toggle('say-done', !!done);
    chat.classList.toggle('say-dots', dots);
    const detail = chat.querySelector('.fn-detail');
    if (detail) detail.textContent = done ? done.detail : '';
    if (el.textContent !== text) {
      el.textContent = text;
      const line = el.parentElement;
      line.classList.remove('in'); void line.offsetWidth; line.classList.add('in');   // 換一句就輕輕浮上來一次
    }
  } catch (e) {}
}
function setFaceStatus(state) {
  if (!Object.prototype.hasOwnProperty.call(CHAT_SAY_KEYS, state)) return;
  chatSayState = state;
  renderChatSay();
}
function setMicMuted(on) {
  micMuted = !!on;
  const b = document.getElementById('chatMic');
  if (b) { b.classList.toggle('off', micMuted); b.setAttribute('aria-pressed', micMuted ? 'true' : 'false'); }
  renderChatSay();
}
// 她在通話中辦好一件事：打勾＋一句話，下面一行寫實際設了什麼——她講的跟畫面寫的要對得上，他才知道哪個算數。
// 不在通話畫面時照舊跳一行提示。
function announceVoiceDone(title, details, toastText) {
  const chat = document.getElementById('chat');
  if (!callConnected || !chat || !chat.classList.contains('active')) {
    if (typeof toast === 'function') toast(toastText);
    return;
  }
  chatDone = { title, detail: details.filter(Boolean).join(' · ') };
  clearTimeout(chatDoneTimer);
  chatDoneTimer = setTimeout(() => { chatDone = null; renderChatSay(); }, 6000);
  try { window.MuneaFlatFace.softBlink(); } catch (e) {}
  renderChatSay();
}
function setLocalizedCallHint(state, busy = false) {
  setFaceStatus(state);
  const rendererCopy = muneaRendererCopy();
  const fallbackKeys = {
    connected: 'voice.call.connected',
    connecting: 'voice.connecting',
    developerConnecting: 'voice.call.developerConnecting',
    developerReady: 'voice.call.developerReady',
    firstWarmup: 'voice.call.firstWarmup',
    idleEnded: 'voice.call.idleEnded',
    idleWarning: 'voice.call.idleWarning',
    openingWarmup: 'voice.call.openingWarmup',
    ready: 'voice.ready',
    speaking: 'voice.call.speaking',
    unavailable: 'voice.call.unavailable',
  };
  const text = rendererCopy
    ? rendererCopy.callHint(state)
    : muneaT(fallbackKeys[state] || fallbackKeys.unavailable, '');
  setCallHint(text, busy);
}
const VOICE_RUNTIME_KEYS = Object.freeze({
  audioOnlyFallback: 'voice.runtime.audioOnlyFallback',
  degradedBody: 'voice.runtime.degradedBody',
  degradedTitle: 'voice.runtime.degradedTitle',
  didNotHear: 'voice.runtime.didNotHear',
  heard: 'voice.runtime.heard',
  listening: 'voice.runtime.listening',
  microphoneMuted: 'voice.runtime.microphoneMuted',
  microphoneMutedHint: 'voice.runtime.microphoneMutedHint',
  microphonePermission: 'voice.runtime.microphonePermission',
  microphoneTapToResume: 'voice.runtime.microphoneTapToResume',
  playbackBlocked: 'voice.runtime.playbackBlocked',
  recordingTapWhenDone: 'voice.runtime.recordingTapWhenDone',
  reconnecting: 'voice.runtime.reconnecting',
  recoveredBody: 'voice.runtime.recoveredBody',
  recoveredTitle: 'voice.runtime.recoveredTitle',
  thinking: 'voice.runtime.thinking',
});
function voiceRuntimeCopy(state) {
  const rendererCopy = muneaRendererCopy();
  if (rendererCopy && typeof rendererCopy.voiceRuntimeText === 'function') {
    return rendererCopy.voiceRuntimeText(state);
  }
  return muneaT(VOICE_RUNTIME_KEYS[state] || VOICE_RUNTIME_KEYS.reconnecting, '');
}
function setLocalizedRuntimeHint(state, busy = false) {
  setFaceStatus(state);
  setCallHint(voiceRuntimeCopy(state), busy);
}
function setLocalizedRuntimeCaption(state) {
  const rendererCopy = muneaRendererCopy();
  if (rendererCopy && typeof rendererCopy.voiceRuntimeCaption === 'function') {
    const caption = rendererCopy.voiceRuntimeCaption(state);
    setCaption(caption.title, caption.body);
    return;
  }
  if (state === 'recovered') {
    setCaption(voiceRuntimeCopy('recoveredTitle'), voiceRuntimeCopy('recoveredBody'));
    return;
  }
  setCaption(voiceRuntimeCopy('degradedTitle'), voiceRuntimeCopy('degradedBody'));
}
// 通話狀態卡（2026-07-23 排隊／全滿 → 2026-07-24 Edward 拍板 P0 擴成通用失敗卡）：
// 單行字幕（#chatCaption）已退役被 CSS 藏起來，setCallHint 在聊聊頁實際上看不到——
// 忙線／失敗都必須有自己看得懂的卡，不能只靠一句藏起來的字幕當「有講過」。
// mode: 'queued'（payload=queue 物件 {position, eta_s}）｜ 'full'（連排隊位子都滿）
// 2026-11-16：這張卡的標題與按鈕在 index.html 帶著預設字的標記（data-i18n＝「現在忙線中／取消排隊」）。
// 四語自動套字只要看到內容被改，就照標記把字套回去——結果每一種卡的標題、按鈕都被改回那兩句
//（實測：麥克風受阻卡顯示成「現在忙線中」＋「取消排隊」）。卡片的字由這兩個函式決定，先把標記拿掉。
function releaseBusyCardDefaultCopy(...elements) {
  elements.forEach(el => { if (el && el.hasAttribute('data-i18n')) el.removeAttribute('data-i18n'); });
}
function showBusyCard(mode, payload) {
  const card = $('#busyCard'); if (!card) return;
  card.dataset.mode = mode;
  const title = $('#busyCardTitle'), pos = $('#busyCardPos'), note = $('#busyCardNote'), btn = $('#busyCardBtn');
  releaseBusyCardDefaultCopy(title, btn);
  const rendererCopy = muneaRendererCopy();
  if (rendererCopy) {
    const q = payload || {};
    const localized = rendererCopy.queueCard({
      companion: cname(),
      etaSeconds: q.eta_s,
      mode,
      position: q.position,
    });
    card.dataset.action = localized.action;
    if (title) title.textContent = localized.title;
    if (pos) pos.textContent = localized.position;
    if (note) note.textContent = localized.note;
    if (btn) btn.textContent = localized.button;
    card.hidden = false;
    return;
  }
  if (mode === 'queued') {
    card.dataset.action = 'cancel';
    const q = payload || {};
    const position = Math.max(1, parseInt(q.position, 10) || 1);
    const preparing = position <= 1;   // 排第 1 位＝其實是在幫你準備、不是真的一堆人在排（Edward 2026-07-24 拍板）
    const eta = formatQueueEta(q.eta_s);
    if (title) title.textContent = preparing
      ? muneaT('voice.queue.preparingWithCompanion', '{companion}正在為你準備聊天室', { companion: cname() })
      : muneaT('voice.queue.busyWithCompanion', '現在比較多人在跟{companion}聊天', { companion: cname() });
    if (pos) pos.textContent = preparing
      ? ''
      : muneaT('voice.queue.position', '你排第 {count} 位', { count: position });
    let etaLine;
    if (eta === 'soon') {
      etaLine = preparing
        ? muneaT('voice.queue.etaPreparingSoon', '快好了，通常幾分鐘內就會自動接通。')
        : muneaT('voice.queue.etaWaitingSoon', '快好了，很快就輪到你。');
    } else if (typeof eta === 'number') {
      etaLine = preparing
        ? muneaT('voice.queue.etaPreparingMinutes', '大約再 {minutes} 分鐘會自動接通。', { minutes: eta })
        : muneaT('voice.queue.etaWaitingMinutes', '大約再 {minutes} 分鐘會輪到你。', { minutes: eta });
    } else {
      etaLine = preparing
        ? muneaT('voice.queue.etaPreparingUnknown', '通常幾分鐘內就好，準備好會自動接通。')
        : muneaT('voice.queue.etaWaitingUnknown', '輪到你會自動接通。');
    }
    if (note) note.textContent = muneaT(
      'voice.queue.note',
      '{eta}排隊不扣點數，暫時先別關掉這個畫面；準備好就會自動接通。',
      { eta: etaLine },
    );
    if (btn) btn.textContent = muneaT('voice.queue.cancel', '取消排隊');
  } else {
    // 'full'：連排隊的位子都滿了——講清楚請稍後再試，不再提供打字聊天出口（2026-11-09 Edward 拍板拿掉）
    card.dataset.action = 'dismiss';
    if (title) title.textContent = muneaT('voice.queue.fullTitle', '現在忙線中');
    if (pos) pos.textContent = '';
    if (note) note.textContent = muneaT(
      'voice.queue.fullBody',
      '想跟{companion}聊天的人比較多，請稍後再試試看。',
      { companion: cname() },
    );
    if (btn) btn.textContent = muneaT('common.okay', '知道了');
  }
  card.hidden = false;
}
// 排隊等待時間人話化（2026-07-24 P0）：後端 queue.eta_s 一直都有算、前端過去只讀 position 把它丟掉。
// 不給精確倒數（會顯得像在說謊）——只給粗略區間：快好了 / 大約幾分鐘 / 太久或缺值就不顯示數字。
function formatQueueEta(etaS) {
  const n = Number(etaS);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n < 90) return 'soon';
  if (n <= 600) return Math.ceil(n / 60);   // 10 分鐘內才給概數，且無條件進位（寧可講久一點、不要讓人覺得被騙）
  return null;   // 超過 10 分鐘或算不出來：只講準備／排隊敘事，不亂猜數字
}
function hideBusyCard() { const card = $('#busyCard'); if (card) card.hidden = true; }
// 通用失敗卡（2026-07-24 Edward 拍板 P0）：登入失效／帳號未就緒／服務設定異常／暖機超時／
// 斷線重連失敗／連線逾時／拿不到麥克風——這些過去全部只寫進被藏起來的 #chatCaption，使用者等於零回饋。
// 現在一律借 busyCard 的殼：標題講人話原因＋一句怎麼辦＋一顆按鈕。
function showCallStatusCard(stateOrOptions) {
  const rendererCopy = muneaRendererCopy();
  const opts = typeof stateOrOptions === 'string'
    ? (rendererCopy
      ? rendererCopy.callStatus(stateOrOptions)
      : {
        action: 'dismiss',
        btnText: muneaT('common.okay', ''),
        note: muneaT('voice.call.retryLater', ''),
        title: muneaT('voice.call.unavailable', ''),
      })
    : (stateOrOptions || {});
  const card = $('#busyCard'); if (!card) return;
  card.dataset.mode = 'error';
  card.dataset.action = opts.action || 'dismiss';
  const title = $('#busyCardTitle'), pos = $('#busyCardPos'), note = $('#busyCardNote'), btn = $('#busyCardBtn');
  releaseBusyCardDefaultCopy(title, btn);
  if (title) title.textContent = opts.title || muneaT('voice.call.unavailable', '');
  if (pos) pos.textContent = '';
  if (note) note.textContent = opts.note || muneaT('voice.call.retryLater', '');
  if (btn) btn.textContent = opts.button || opts.btnText || muneaT('common.okay', '');
  card.hidden = false;
}
// 等待中按鈕：加轉圈、鎖點擊（Edward 7/8：Loading 要有動態，不然像當機）
function setBtnBusy(b, text) {
  if (!b) return;
  if (!b.dataset.idleText) b.dataset.idleText = b.textContent;
  b.disabled = true; b.classList.add('busy-spin');
  if (text) b.textContent = text;
}
function clearBtnBusy(b, text) {
  if (!b) return;
  b.disabled = false; b.classList.remove('busy-spin');
  b.textContent = text || b.dataset.idleText || b.textContent;
  delete b.dataset.idleText;
}
function templateFor(avatarId = currentAvatarId) {
  return CompanionProfile.templateFor(avatarId);
}
function persistCompanionProfile() {
  savedCompanionProfile = CompanionProfile.saveProfile({
    templateId: currentAvatarId,
    displayName: companionDisplayName.trim() || templateFor().defaultName,
    nameTouched: companionNameTouched,
  });
}
function isStaticPreview() {
  return location.port === '8135' || location.protocol === 'file:';
}
// 新帳號第一次登入的頭幾秒：建帳號（/account-bootstrap，約 2–3 秒）還沒寫完，心情、吃藥、家人帶話、通知設定
// 這些請求就先到了，主機回 403 account_scope_missing，以前就這樣丟掉（2026-12-05 正式機一位新用戶一次掉 5 筆）。
// 兩道：① 送出前，建帳號還在路上就先等它（這裡）② 還是被擋，brainPost 等建好再送一次。
// 建帳號那一支自己要帶 { accountWait: false }，不然會等自己。
let accountScopeRetryFailedAt = 0;
let accountScopeRetryOkAt = 0;
// 這支手機上、這個人以前已經建好帳號範圍了嗎？建好的老用戶送出前不用等——
// 每次開 App 的登入事件都會再確認一次帳號（約 2.7 秒），讓老用戶的首頁資料全部跟著晚出來不值得。
function accountScopeAlreadyKnown() {
  try {
    const authUserId = currentAuthUserId();
    return Boolean(authUserId
      && storageGet(ACCOUNT_BOOTSTRAP_KEY) === 'true'
      && storageGet(ACCOUNT_BOOTSTRAP_USER_KEY) === authUserId);
  } catch (e) { return false; }
}
async function waitForAccountBootstrap(forceIfIdle) {
  try {
    if (!forceIfIdle && accountScopeAlreadyKnown()) return true;
    const pending = accountBootstrapPromise;
    if (pending) { const result = await pending; return !!(result && result.ok); }
    if (!forceIfIdle) return true;
    if (Date.now() - accountScopeRetryFailedAt < 10000) return false;
    // 剛重建成功過就不再重建：同一批被擋的請求各自重送一次就好，不用每一筆都再建一次帳號。
    if (Date.now() - accountScopeRetryOkAt < 5000) return true;
    const result = await syncAccountBootstrap('create', { reason: 'scope_missing_retry', force: true });
    if (result && result.ok) accountScopeRetryOkAt = Date.now();
    else accountScopeRetryFailedAt = Date.now();
    return !!(result && result.ok);
  } catch (e) { return false; }
}
// 通知模組（notify.js）不是模組檔、看不到這裡的函式，掛一份給它用。
try { window.__muneaWaitForAccount = waitForAccountBootstrap; } catch (e) {}
async function muneaAuthHeaders(base = {}, options = {}) {
  if (!hasDataConsent()) await waitForDataConsent();   // 還沒按同意就停在這裡等，按了才往下拿憑證、送出（2026-12-23）
  const headers = { ...base };
  const auth = window.MuneaAuth;
  if (auth && typeof auth.getAccessToken === 'function') {
    const token = await auth.getAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  // 放在拿完憑證之後：這時同一個登入事件的其他處理都跑過了，建帳號若要做，已經在路上。
  if (options.accountWait !== false && headers.Authorization) await waitForAccountBootstrap(false);
  // 2026-12-17（資安檢測 L3）：安裝包不再內建共用通行碼，這裡不再自動帶。
  // 已登入的請求靠上面的登入憑證過雲端大門；沒登入只會打公開接口（BRAIN_GUEST_PATHS）。
  return headers;
}
// ── 資料使用同意（資安檢測 L3：4.1.2.1.1 蒐集前同意／4.1.2.1.2 可拒絕蒐集／4.1.2.3.1 儲存前同意／4.1.2.3.2 可拒絕儲存）──
// 沒按過「同意」之前：同意畫面蓋住整個 App（不能登入、不能填資料），使用事件也不往雲端送。
// 內容有實質變動時把版本往上加，所有人會重新被問一次。
const DATA_CONSENT_KEY = 'munea.consent.data.v1';
const DATA_CONSENT_VERSION = '2026-12-20';
function readDataConsent() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DATA_CONSENT_KEY) || 'null');
    return parsed && parsed.version === DATA_CONSENT_VERSION && parsed.agreedAt ? parsed : null;
  } catch (e) { return null; }
}
function hasDataConsent() {
  return !!readDataConsent();
}
// 給 notify.js 這種獨立小程式問：現在是不是還在等他按同意（是的話不換頁、不送請求；2026-12-20）
window.__muneaDataConsentPending = () => !isStaticPreview() && !hasDataConsent();
// 已登入的人更新後第一次打開：同意畫面底下，開機該問主機的事都已經排好隊。
// 這些先「等」、不當成失敗；按了同意就從停下來的地方接著送，畫面不用整頁重新載入。
// 以前是擋掉，再靠整頁重新載入補回來——開場動畫會重播，而且 iPhone 重載時拿到的是還沒按同意的
// 舊資料，同意畫面又跳一次（2026-12-23 上架版 1.0.76）。
// 等的時候換了人（按不同意後登出、換帳號）：前一個人的請求作廢，不帶著別人的身分送出去。
const dataConsentHeld = new Set();   // 正在等同意的請求（路徑＋內容）：同一件事只留一份，放著不管也不會越積越多
let dataConsentWait = null;
let dataConsentDropped = 0;          // 在同意畫面按了「登出並清除」：在那之前排的隊全部作廢
async function waitForDataConsent() {
  const before = currentAuthUserId();
  const round = dataConsentDropped;
  if (!dataConsentWait) {
    dataConsentWait = new Promise(resolve => {
      window.addEventListener('munea:data-consent-given', () => { dataConsentWait = null; resolve(); }, { once: true });
    });
  }
  await dataConsentWait;
  if (round !== dataConsentDropped || (before && currentAuthUserId() !== before)) throw new Error('account_changed_before_consent');
}
// 雲端語音腦（正式／測試機）除了 /auth-status、/account-bootstrap 一律要登入（engine/server.py PUBLIC_POST_PATHS）。
// 沒有登入憑證還照送＝一定被擋：2026-11-28 正式線一位還沒登入的用戶 13 分鐘被擋 40 多次（心情、家人、提醒、事件…）。
// 拿完憑證才判斷（getAccessToken 會自己等登入狀態還原），已登入的人不會被誤擋；本機開發（相對路徑）不擋。
const BRAIN_GUEST_PATHS = new Set(['/auth-status', '/account-bootstrap']);
function brainRequestWouldBeRejected(path, headers) {
  // 還沒按過資料使用同意：任何請求都不送（含已登入的舊使用者）（4.1.2.1.2 拒絕後真的沒蒐集）。
  // 正常走不到這裡（前面的 waitForDataConsent 會先停住），這是最後一道。
  if (!hasDataConsent()) return true;
  if (headers && headers.Authorization) return false;
  if (BRAIN_GUEST_PATHS.has(path)) return false;
  return /^https:\/\//.test(brainURL(path));
}
async function companionProfileApi(action, profile) {
  if (isStaticPreview()) return null;
  const ctrl = new AbortController();
  let to = null;
  try {
    const headers = await muneaAuthHeaders({ 'Content-Type': 'application/json' });
    if (brainRequestWouldBeRejected('/companion-profile', headers)) return null;
    to = setTimeout(() => ctrl.abort(), 2500);   // 從真的要送出才計時：前面可能在等他按同意
    const r = await fetch(brainURL('/companion-profile'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ action, profile }),
      signal: ctrl.signal,
    });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(to);
  }
}
function applyCompanionProfile(profile, options = {}) {
  // 雲端存的若還是已下線的男生角色，不能被它「救回來」：照樣換成寧寧、回寫雲端
  const retired = !!(profile && CompanionProfile.isRetiredTemplate(profile.templateId));
  const normalized = CompanionProfile.normalizeProfile(profile);
  currentAvatarId = normalized.templateId;
  companionDisplayName = normalized.displayName;
  companionNameTouched = normalized.nameTouched;
  currentChar = templateFor(currentAvatarId).backendChar;
  if (options.persist !== false) persistCompanionProfile();
  syncCompanionUI();
  if (retired) noteRetiredCompanionMigration();
}
const RETIRED_COMPANION_NOTICE_KEY = 'munea.companionRetiredNotice.v1';
function noteRetiredCompanionMigration() {
  persistCompanionProfile();
  saveCompanionProfileToBackend();
  if (storageGet(RETIRED_COMPANION_NOTICE_KEY)) return;
  storageSet(RETIRED_COMPANION_NOTICE_KEY, new Date().toISOString());
  const companion = (companionDisplayName || '').trim() || templateFor().defaultName;
  setTimeout(() => toast(muneaT('companion.retiredNotice', '原本的男生角色先休息了，接下來由{companion}陪你；你們聊過的事都還記得。', { companion }), 6500), 1200);
}
async function loadCompanionProfileFromBackend() {
  const r = await companionProfileApi('load');
  if (r && r.ok && r.profile) applyCompanionProfile(r.profile);
}
async function saveCompanionProfileToBackend() {
  if (companionBackendSyncing) return;
  companionBackendSyncing = true;
  try {
    await companionProfileApi('save', savedCompanionProfile);
  } finally {
    companionBackendSyncing = false;
  }
}
function storageGet(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
function storageSet(key, value) {
  try { localStorage.setItem(key, value); } catch (e) {}
}
function readAiProviderConsent() {
  try {
    const raw = localStorage.getItem(AI_PROVIDER_CONSENT_KEY);
    if (!raw) return { agreed: false, version: AI_PROVIDER_CONSENT_VERSION };
    const parsed = JSON.parse(raw);
    return {
      agreed: parsed && parsed.agreed === true,
      version: parsed && parsed.version ? parsed.version : AI_PROVIDER_CONSENT_VERSION,
      agreedAt: parsed && parsed.agreedAt ? parsed.agreedAt : '',
      source: parsed && parsed.source ? parsed.source : 'unknown',
    };
  } catch (e) {
    return { agreed: false, version: AI_PROVIDER_CONSENT_VERSION };
  }
}
function saveAiProviderConsent(agreed, source = 'settings') {
  const payload = {
    agreed: agreed === true,
    version: AI_PROVIDER_CONSENT_VERSION,
    source,
    agreedAt: agreed === true ? new Date().toISOString() : '',
    updatedAt: new Date().toISOString(),
  };
  storageSet(AI_PROVIDER_CONSENT_KEY, JSON.stringify(payload));
  updateAiProviderConsentUI();
  trackProductEvent('ai_provider_consent_updated', {
    agreed: payload.agreed,
    source,
    consentVersion: AI_PROVIDER_CONSENT_VERSION,
  });
  return payload;
}
function updateAiProviderConsentUI() {
  const consent = readAiProviderConsent();
  window.MuneaAiProviderConsentState = consent;
}
function setupAiProviderConsentControls() {
  updateAiProviderConsentUI();
}
window.MuneaAiProviderConsent = {
  key: AI_PROVIDER_CONSENT_KEY,
  version: AI_PROVIDER_CONSENT_VERSION,
  read: readAiProviderConsent,
  save: saveAiProviderConsent,
};
function currentAuthUserId() {
  const auth = window.MuneaAuth || {};
  if (typeof auth.state === 'function') {
    const state = auth.state() || {};
    if (state.authUserId || state.userId) return state.authUserId || state.userId;
  }
  const user = auth.user || auth.currentUser || {};
  return auth.userId || auth.authUserId || user.id || user.userId || null;
}
function muneaDeviceTimeZone() {
  try {
    const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone || '').trim();
    if (tz) return tz;
  } catch (e) {}
  return 'Asia/Taipei';
}
function accountBootstrapPayload(action = 'create', extra = {}) {
  const authUserId = currentAuthUserId();
  const payload = {
    action,
    displayName: companionDisplayName.trim() || templateFor().defaultName,
    companionProfile: savedCompanionProfile,
    locale: muneaLocale(),
    // 手機真正的時區——不再寫死台北。這是後端唯一能知道「這個人在哪一國」的訊號，
    // 急難號碼靠它決定（2026-08-01：寫死台北會讓西班牙／美國／日本使用者被叫去打
    // 台灣的 119 跟 1925）。App 內其他地方（吃藥提醒、推播）本來就是這樣讀的，
    // 只有帳號建立這裡漏了。讀不到就退回台北，跟那些地方一致。
    timezone: muneaDeviceTimeZone(),
    preferredLanguages: muneaPreferredLanguages(),
    source: 'web-prototype',
    ...extra,
  };
  if (authUserId) payload.authUserId = authUserId;
  return payload;
}
function captureTrustedLocaleContext(response) {
  const account = response && response.store && response.store.account;
  const context = account && account.localeContext;
  if (!context || typeof context !== 'object' || Array.isArray(context)) return;
  latestTrustedLocaleContext = Object.freeze({ ...context });
}
async function syncAccountBootstrap(action = 'create', extra = {}) {
  // Only the fixture/direct-call profile skips cloud account creation. The
  // Gateway QA profile is still a real Supabase user and must be bootstrapped.
  if (isStaticPreview() || usesDevelopmentDirectCall()) return null;
  const authUserId = currentAuthUserId();
  const cachedForCurrentUser = Boolean(
    authUserId &&
    storageGet(ACCOUNT_BOOTSTRAP_KEY) === 'true' &&
    storageGet(ACCOUNT_BOOTSTRAP_USER_KEY) === authUserId
  );
  if (action !== 'preview' && cachedForCurrentUser && !extra.force) {
    return { ok: true, cached: true };
  }
  // Sign-in, app init and call preflight may arrive together. They must await
  // the same write instead of letting the call race ahead of account_members.
  if (accountBootstrapPromise) return accountBootstrapPromise;
  accountBootstrapPromise = (async () => {
    const response = await brainPost('/account-bootstrap', accountBootstrapPayload(action, extra));
    if (response && response.ok) {
      captureTrustedLocaleContext(response);
      storageSet(ACCOUNT_BOOTSTRAP_KEY, 'true');
      if (authUserId) storageSet(ACCOUNT_BOOTSTRAP_USER_KEY, authUserId);
      const store = response.store || {};
      if (store.primaryCareRecipientId) storageSet('munea.cloudPersonId', store.primaryCareRecipientId);
      if (store.familyGroup && store.familyGroup.id) storageSet('munea.familyGroupId', store.familyGroup.id);
      if (response.activeCompanionProfile) applyCompanionProfile(response.activeCompanionProfile);
      trackProductEvent('onboarding_completed', {
        bootstrapReason: extra.reason || action,
        bootstrapBackend: response.backend && response.backend.provider ? response.backend.provider : 'json',
      });
      try { syncPullAll(); } catch (e) {}
    } else if (response && response.error && response.error.code === 'auth_user_required') {
      storageSet(ACCOUNT_BOOTSTRAP_KEY, 'pending-auth');
    }
    return response;
  })();
  try {
    return await accountBootstrapPromise;
  } finally {
    accountBootstrapPromise = null;
  }
}
function syncCompanionUI() {
  const t = templateFor();
  if (!companionNameTouched) companionDisplayName = t.defaultName;
  const display = companionDisplayName.trim() || t.defaultName;
  const src = 'avatars/' + encodeURIComponent(currentAvatarId) + '.png';   // 代號是從畫面上讀來的，接進網址前先轉成安全字元
  const thumbSrc = t.thumbAsset || src;
  const homeSrc = thumbSrc;   // 首頁頭像＝選角色同一張臉、同一種取景（Edward 7/9：不再用另一張 hero 照）
  const fullSrc = t.fullAsset || homeSrc;
  // 這些位置顯示的是「你選的那個角色」的名字，會跟著換角色變。
  // index.html 把它們釘在女生角色的翻譯標記上（companion.nening.name），
  // 翻譯層每次重掃就蓋回寧寧／Lucía——於是換成男生後照片換了、名字沒換，
  // 甚至出現「Lucía」配男生照片、旁邊卻寫「Soy Mateo」的錯亂畫面
  // （Edward 2026-08-01 兩次抓到；中文版也一樣壞，不是外語才有的問題）。
  // 跟同日心情記錄、蘋果健康那兩個是同一個病：
  // **程式算出來的字不能同時掛翻譯標籤。**
  // 集中在這裡一次拔掉，之後新增顯示角色名的地方也只要加進這個清單。
  // .cname 那顆（用藥提醒說明裡的角色名）原本沒有任何程式在更新它，
  // 永遠停在女生角色的名字——用 $$ 一起收，新增的也自動涵蓋。
  const NAME_SLOTS = ['#companionHomeName', '#chatName', '#settingsCompanionName', '.cname'];
  NAME_SLOTS.forEach((sel) => {
    $$(sel).forEach((el) => {
      el.removeAttribute('data-i18n');
      el.textContent = display;
    });
  });
  const settingImg = $('#settingsCompanionImg'); if (settingImg) settingImg.src = thumbSrc;
  const nameInput = $('#companionNameInput');
  if (nameInput && document.activeElement !== nameInput && nameInput.value !== display) nameInput.value = display;
  const fimg = $('#faceImg'); if (fimg) { fimg.src = fullSrc; fimg.classList.toggle('sq', !t.fullAsset); }
  $$('.bc-avatar img, .mate-ava img').forEach(i => { i.src = homeSrc; });
  $$('.mr-face').forEach(i => { i.src = thumbSrc; });   // 同意卡、吃藥提醒卡的小臉也跟著角色（2026-10-28 沐沐回歸後抓到）
  // 狀態頁用藥卡那行小字要看他有沒有設藥，由 MMMED（index.html）決定；這裡只是角色名可能變了，請它照現況重畫。
  // 以前這裡直接寫「還沒設定用藥」：帳號資料從伺服器回來（會再跑一次這支）後，有設藥的人那行也被蓋成沒設藥（2026-11-26）。
  // 卡片藏著（正在看 7／30 天）就不動，切回今天時會重畫。
  const medCard = $('#medCard'); if (medCard && medCard.offsetParent && window.MMMED) { try { window.MMMED('today'); } catch (e) {} }
  const retentionNotice = $('#retentionNotice'); if (retentionNotice) retentionNotice.textContent = muneaT('history.retentionNotice', '可以往回看一年內的紀錄。', { companion: display });
  $$('#avatarPick .avo').forEach(o => o.classList.toggle('on', o.dataset.ava === currentAvatarId));
  avatarRuntime.setCharacter(display, currentAvatarId);
  // 聊聊頁會動的那層跟著換人（通話中不動，掛斷後下次進聊聊再換）
  try { if (window.MuneaFlatFace && window.MuneaFlatFace.root && !callConnected) window.MuneaFlatFace.setSkin(flatSkinFor()); } catch (e) {}
  renderCompanionGreeting();
  // 在聊聊頁換角色：待機動態跟著換人（通話中不動）
  try {
    const chatActive = document.getElementById('chat') && document.getElementById('chat').classList.contains('active');
    if (chatActive && typeof FaceIdle !== 'undefined' && (typeof callConnected === 'undefined' || !callConnected)) FaceIdle.start();
  } catch (e) {}
  renderAiDiagnostics();
}
function setCompanionName(name, opts) {
  companionDisplayName = (name || '').slice(0, 12);
  companionNameTouched = companionDisplayName.trim().length > 0;
  persistCompanionProfile();
  syncCompanionUI();
  if (!(opts && opts.skipBackend)) saveCompanionProfileToBackend();
}
function setCompanionTemplate(avatarId) {
  const templateId = CompanionProfile.normalizeTemplateId(avatarId);
  const t = templateFor(templateId);
  currentAvatarId = templateId;
  currentChar = t.backendChar;
  // 名字規則：只有「用戶自己取過的名字」才保留；名字若等於任一角色的預設名＝沒真的取過 → 跟著新角色走
  const defaults = Object.values(CompanionProfile.templates || {}).map(x => x.defaultName);
  const isCustom = companionNameTouched && defaults.indexOf((companionDisplayName || '').trim()) === -1;
  if (!isCustom) { companionDisplayName = t.defaultName; companionNameTouched = false; }
  persistCompanionProfile();
  chatHistory = [];
  chatOpened = false;
  voiceProvider.close();
  syncCompanionUI();
  saveCompanionProfileToBackend();
  syncAccountBootstrap('create', { reason: 'companion_template_updated' });
  const cap = $('#chatCaption');
  if (cap) cap.textContent = muneaT('chat.captionHint', '直接說，我在這裡');
}

function playB64(b64) {
  try {
    if (chatAudio) chatAudio.pause();
    chatAudio = new Audio('data:audio/wav;base64,' + b64);
    chatAudio.onended = () => avatarRuntime.onAudioEnd();
    chatAudio.play();
  } catch (e) {}
}
// 跟真腦講話；沒有伺服器（純靜態 demo）就回 null、讓畫面自己退回規則版
const BRAIN_PATIENCE = { '/chat': 30000, '/butler/post-turn': 45000, '/voice-session': 12000, '/visit-summary': 15000, '/care-week': 15000, '/safety-contacts': 15000, '/safety-alert': 15000, '/privacy-export': 30000, '/account-deletion': 30000, '/feedback': 20000 };  // 匯出與刪帳號主機要跑十幾張表，6 秒就放棄會變成「其實做完了、畫面說失敗」；回饋可能帶圖。摘要要撈記憶＋量測＋用藥三路，比一般請求慢（M1 PR-4c）；週摘要撈心情＋通話＋守護腦三路，一樣給長一點（補助案 B4）
// 管家腦雲端正式住址（台灣機房）——打包後的手機沒有「同一棟樓」可打相對路徑，一定要絕對網址
// 否則家人同步/邀請/資料權利/回饋全打空氣（7/9 上線體檢 B2 抓到的重傷）
// 7/16 Edward 拍板 B 案：正式包指真正式 munea-brain（測試機 -staging 留給開發包與 canary）
const BRAIN_URL_DEFAULT = 'https://munea-brain-491603544409.asia-east1.run.app';
// 判斷「是不是打包後的原生 App」：不是 http/https 開頭（capacitor:// file://）或有 Capacitor 殼＝真機
function isPackagedApp() {
  try {
    if (window.Capacitor && (window.Capacitor.isNativePlatform ? window.Capacitor.isNativePlatform() : true)) return true;
    return !/^https?:$/.test(location.protocol);
  } catch (e) { return false; }
}
// 開發捷徑（網址參數或本機設定改連線位置）只給開發包與一般瀏覽器用；上架的 App 一律不認
// （資安檢測 F4，2026-12-02）。開發包＝有 MUNEA_DEV_CONFIG.enabled，正式包沒有這塊設定。
// 瀏覽器也只在本機與區網認（2026-12-20）：雲端主機對外也提供同一份網頁，
// 不擋的話，別人傳一個帶參數的連結就能把登入資料改送到別台主機。store.js、notify.js 同一條規則。
function isDevPageHost() {
  return /^(?:localhost|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})$/.test(location.hostname);
}
function devShortcutsAllowed() {
  try {
    const dev = window.MUNEA_DEV_CONFIG || {};
    return dev.enabled === true || (!isPackagedApp() && isDevPageHost());
  } catch (e) { return false; }
}
// 引擎住址：①設過 munea.brainUrl 優先 ②真機沒設→走雲端正式 ③一般網頁（本機/區網有引擎同源）→相對路徑照舊
function brainURL(path) {
  try {
    const b = devShortcutsAllowed() ? localStorage.getItem('munea.brainUrl') : null;
    if (b) return b.replace(/\/$/, '') + path;
    if (b === '' ) return path;                 // 明確設空字串＝強制走同源（開發用）
    const dev = window.MUNEA_DEV_CONFIG || {};  // 開發包釘測試機（同 voiceUrl 那條線、正式包沒這塊設定）
    if (dev.enabled === true && dev.brainUrl) return String(dev.brainUrl).replace(/\/$/, '') + path;
    if (isPackagedApp()) return BRAIN_URL_DEFAULT + path;
    return path;
  } catch (e) { return path; }
}
async function isAccountScopeMissing(response) {
  try {
    const data = await response.clone().json();
    return !!(data && data.error && data.error.code === 'account_scope_missing');
  } catch (e) { return false; }
}
async function brainPost(url, body, retried = false) {
  if (isStaticPreview()) return null;
  // 加超時護欄：語音腦連不上時，不卡死畫面（§6.5 降級鐵律：對話不斷、老實退回）
  // 等待分級：聊天回話給足 30 秒（畫面有「我想一下」思考態撐場）、記憶整理背景 45 秒、其餘 6 秒
  const held = hasDataConsent() ? '' : url + JSON.stringify(body || null);
  if (held) {
    if (dataConsentHeld.has(held)) return null;
    dataConsentHeld.add(held);
  }
  const ctrl = new AbortController();
  let to = null;
  try {
    const guestPath = BRAIN_GUEST_PATHS.has(url);
    const headers = await muneaAuthHeaders({ 'Content-Type': 'application/json' }, { accountWait: !guestPath });
    // 計時從真的要送出才開始：等建帳號的那兩三秒不算在這支請求的耐心裡。
    to = setTimeout(() => ctrl.abort(), BRAIN_PATIENCE[url] || 6000);
    if (brainRequestWouldBeRejected(url, headers)) return null;
    const r = await fetch(brainURL(url), { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    if (!r.ok) {
      if (r.status === 403 && !retried && !guestPath && await isAccountScopeMissing(r) && await waitForAccountBootstrap(true)) {
        return brainPost(url, body, true);
      }
      return null;
    }
    return await r.json();
  } catch (e) { return null; }
  finally { if (to) clearTimeout(to); if (held) dataConsentHeld.delete(held); }
}

// ── 方案身分：向伺服器問「這個人現在是什麼方案」（伺服器說了算，App 關著時到期也靠這裡收回）──
// 2026-12-04 正式線：後台把帳號改成 Pro，iPhone 完全重開 App 仍顯示免費（分鐘數有更新）。本機重現出兩個洞：
//  ① 開 App 那一次常趕在登入狀態讀出來之前，被下面的 isLoggedIn() 跳過，之後沒人補問
//     （登入好了只補問分鐘數）→ init() 裡 munea:auth-state「登入好了」那一段現在會再問一次。
//  ② 問到了也沒重畫：renderPlanState 在 init() 裡面，這裡叫不到、錯誤被吞掉，手機記的值改了、
//     畫面還是舊的 → 改叫掛在 window 上的那兩支。
// 「問到」只認伺服器真的回了方案。被跳過、被擋、逾時、主機出錯都算沒問到：畫面與手機上記的值
// 都不動，稍後自己再問（最多兩次）；回到前景時也不受「30 秒內問過就省略」限制。
const PLAN_RETRY_DELAYS_MS = [4000, 20000];
const PLAN_ASK = { okAt: 0, okFor: '', inFlight: null, inFlightFor: '', retries: 0, timer: null };
function planAskUserId() {
  try { const st = authState(); return String((st && (st.authUserId || st.userId)) || ''); } catch (e) { return ''; }
}
function planConfirmedRecently(windowMs) {
  return PLAN_ASK.okAt > 0 && PLAN_ASK.okFor === planAskUserId() && Date.now() - PLAN_ASK.okAt < windowMs;
}
function schedulePlanRetry() {
  if (PLAN_ASK.timer || PLAN_ASK.retries >= PLAN_RETRY_DELAYS_MS.length) return;
  const delay = PLAN_RETRY_DELAYS_MS[PLAN_ASK.retries];
  PLAN_ASK.retries += 1;
  PLAN_ASK.timer = setTimeout(() => { PLAN_ASK.timer = null; void refreshServerPlanEntitlement(); }, delay);
}
async function refreshServerPlanEntitlement(opts) {
  // 還沒登入（或登入狀態還沒讀出來）：不問。登入好了 munea:auth-state 會再叫一次。
  if (!isLoggedIn()) return null;
  const uid = planAskUserId();
  if (PLAN_ASK.inFlight && PLAN_ASK.inFlightFor === uid) {
    if (!(opts && opts.fresh)) return PLAN_ASK.inFlight;   // 同一個人正在問：不重複送
    // 剛買完、剛輸入開通碼：路上那一次可能是「變更之前」送出去的，等它回來後一定要再問一次新的
    try { await PLAN_ASK.inFlight; } catch (e) {}
    if (!isLoggedIn() || planAskUserId() !== uid) return null;
  }
  const ask = (async () => {
    const result = await brainPost('/entitlements', { action: 'load' });
    const plan = result && result.billing && result.billing.activePlan;
    if (!['free', 'plus', 'pro'].includes(plan)) {
      if (isLoggedIn()) schedulePlanRetry();
      return null;
    }
    if (planAskUserId() !== uid) return null;   // 等回覆的時候換人了：不拿上一個人的方案蓋過去
    PLAN_ASK.okAt = Date.now();
    PLAN_ASK.okFor = uid;
    PLAN_ASK.retries = 0;
    if (PLAN_ASK.timer) { clearTimeout(PLAN_ASK.timer); PLAN_ASK.timer = null; }
    CREDIT_META.subscription = result.billing.subscription || null;
    renderSubscriptionEndDate(result.billing.subscription);
    let before = '';
    try { before = localStorage.getItem('munea.plan') || 'free'; localStorage.setItem('munea.plan', plan); } catch (e) {}
    // 方案變了，分鐘一定也跟著變（月額發下來了，或到期收回了）。手上那個月額數字是舊方案的：
    // 先收起來（方案卡那行先空著），並馬上再問一次分鐘——不然會出現「已經是 Pro、這個月還剩 0 分鐘」。
    if (plan !== before) {
      CREDIT_META.includedMonthly = null;
      try { saveCreditSnap(); } catch (e) {}
      try { void refreshServerCredits(); } catch (e) {}
    }
    try { if (window.__muneaRenderPlanState) window.__muneaRenderPlanState(); } catch (e) {}
    try { renderFreeMemberBadge(); } catch (e) {}   // 首頁右上角的「免費」標籤也照新方案收起來或露出來
    // 家人名單（人數上限跟著方案）只在方案真的變了才重畫：這支每次回到前景都會跑，不去動正在看的名單
    if (plan !== before) { try { if (window.__muneaAfterCircleSync) window.__muneaAfterCircleSync(); } catch (e) {} }
    return result;
  })();
  PLAN_ASK.inFlight = ask;
  PLAN_ASK.inFlightFor = uid;
  try { return await ask; }
  finally { if (PLAN_ASK.inFlight === ask) { PLAN_ASK.inFlight = null; PLAN_ASK.inFlightFor = ''; } }
}

// 機構開通碼視窗（web/src/seat-code.js，一般程式、看不到這個模組裡的東西）要用的工具借給它：
// 組後端網址、帶登入證與通行碼、登入把關、記產品事件、綁好後重讀方案。流程本身都在那支裡。
window.__muneaSeatCodeBridge = {
  brainURL,
  authHeaders: muneaAuthHeaders,
  isLoggedIn,
  requireLogin,
  track: trackProductEvent,
  refreshPlan: () => refreshMembershipFromServer(),   // 開通後方案與分鐘一起重讀
};

function renderSubscriptionEndDate(subscription) {
  const el = $('#setPlanRenewalDate');
  if (!el) return;
  const expiresAt = subscription && subscription.expiresAt;
  const expires = expiresAt ? new Date(expiresAt) : null;
  const active = subscription && subscription.status === 'active';
  if (!active || !expires || Number.isNaN(expires.getTime())) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  const date = new Intl.DateTimeFormat(muneaLocale(), {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(expires);
  el.textContent = muneaT('subscription.expiryDate', '訂閱到期日：{date}', { date });
  el.hidden = false;
}

function subscriptionSuccessMessage(plan, subscription) {
  const rendererCopy = muneaRendererCopy();
  const planLabel = rendererCopy ? rendererCopy.planLabel(plan) : (({ plus: 'Plus', pro: 'Pro' })[plan] || muneaT('purchase.planFallbackYours', '你的'));
  const expires = subscription && subscription.expiresAt ? new Date(subscription.expiresAt) : null;
  if (subscription && subscription.status === 'active' && expires && !Number.isNaN(expires.getTime())) {
    const date = new Intl.DateTimeFormat(muneaLocale(), {
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(expires);
    return muneaT('subscription.thankYou', '謝謝你訂閱 {plan}！方案已啟用。', { plan: planLabel })
      + ' ' + muneaT('subscription.expiryDate', '訂閱到期日：{date}', { date });
  }
  return muneaT('subscription.thankYou', '謝謝你訂閱 {plan}！方案已啟用。', { plan: planLabel });
}

// outcome（選填）：帶 owner 進來會在送出前核對人沒換；回來時 outcome.status 是主機的狀態碼，沒有＝根本沒連上
async function routineRemindersPost(body, outcome) {
  if (isStaticPreview()) return null;
  const ctrl = new AbortController();
  let to = null;
  try {
    const headers = await muneaAuthHeaders({ 'Content-Type': 'application/json' });
    if (brainRequestWouldBeRejected('/routine-reminders', headers)) return null;
    if (outcome && outcome.owner && String(currentAuthUserId() || '') !== outcome.owner) return null;
    to = setTimeout(() => ctrl.abort(), 6000);   // 從真的要送出才計時：前面可能在等他按同意
    const r = await fetch(brainURL('/routine-reminders'), {
      method: 'POST',
      headers,
      body: JSON.stringify(body || {}),
      signal: ctrl.signal
    });
    if (outcome) outcome.status = r.status;
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
  finally { clearTimeout(to); }
}
function stableReminderId(prefix, raw) {
  let h = 0;
  const s = String(raw || '');
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return prefix + Math.abs(h).toString(36);
}
function splitReminderSlots(value) {
  return String(value || '').split('\u3001').map(x => x.trim()).filter(Boolean);
}
// 自己選的時間（2026-12-28 Edward：「明天早上 7 點吃魚油」）：手機上時段直接寫「07:00」，一個時間一筆。
function medClock(slot) {
  const schedule = window.MuneaMedicationScheduleI18n;
  return (schedule && schedule.clockSlot && schedule.clockSlot(slot)) || '';
}
function medNearestMeal(slot) {
  const clock = medClock(slot);
  if (!clock) return slot;
  return window.MuneaMedicationScheduleI18n.nearestMeal(clock, MED_SLOT_DEF.map(def => ({ label: def[0], time: medSlotTime(def[1], def[2]) }))) || MED_SLOT_DEF[0][0];
}
function medScheduleTimes(med) {
  return splitReminderSlots(med && med.time).map(label => {
    const def = (typeof MED_SLOT_DEF !== 'undefined' ? MED_SLOT_DEF : []).find(x => x[0] === label);
    return { label, time: def ? medSlotTime(def[1], def[2]) : medClock(label) };
  });
}
// 新加的一律給新編號：同樣的藥再加一次＝新的療程。沿用舊編號會接著舊的開始日算（當天就過期、不提醒），
// 也會跟以前刪掉的那筆混在一起。上面照內容算的那種只留給很舊、沒有編號的資料。
function newReminderId(prefix) { return prefix + Date.now().toString(36) + '-' + secureRandomHex(4); }
function ensureMedReminderId(med) {
  if (!med.id) med.id = stableReminderId('med_', [med.name, med.time, med.days, med.by].join('|'));
  return med.id;
}
function ensureVisitReminderId(visit) {
  if (!visit.id) visit.id = stableReminderId('visit_', [visit.title, visit.dateISO, visit.time].join('|'));
  return visit.id;
}
// ── 提醒（吃藥、回診）的待送與合併（2026-12-24）──
// 以前存檔、刪除失敗就算了：雲端留著舊的，下次開 App 又把舊的拉回來。現在先記進待送清單，連上再補送。
const _reminderSending = new Map();
const _reminderTouched = new Map();   // 剛送成功的編號：比它早發出的那份清單是舊的，不能拿來蓋
const REMINDER_ACTIVE_ROWS = 200;
const REMINDER_BY_CLOUD = '\u96f2\u7aef';   // 雲端沒寫是誰加的時，手機上記成這個（不顯示，只拿來比對）
const REMINDER_ALL_ROWS = 500;        // 含已封存的
let _reminderRefresh = null;
let _reminderRefreshedAt = 0;
function isCloudReminderId(id) { return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(String(id)); }
function reminderIds(item) {
  return [item && item.id, item && item.cloudId].concat((item && item.aliases) || [])
    .filter(id => id !== undefined && id !== null && id !== '').map(String);
}
function reminderRowIds(row) { return reminderIds({ id: row.id, cloudId: (row.schedule || {}).originalReminderId }); }
// 一筆提醒的內容（不含編號）。拿來當版本：雲端那筆跟上次看到的一樣＝這段時間沒有別的手機動過。
function reminderContent(row) {
  const kind = REMINDER_KINDS[row && row.type];
  return kind ? JSON.stringify(Object.assign({}, kind.toLocal(row), { id: '' })) : '';
}
function seenReminderRow(row) { return [String((row.schedule || {}).originalReminderId || ''), reminderContent(row)]; }
// 按下去的當下，雲端那筆長什麼樣（上次拉回來看到的）。回 null＝還沒完整拉過，不知道。
function seenReminderContents(box, id, job) {
  if (!box.seen) return null;
  const ids = (job.ids || [id, job.reminder.id, (job.reminder.schedule || {}).originalReminderId]).map(String);
  return Object.keys(box.seen).filter(rowId => ids.includes(rowId) || ids.includes(box.seen[rowId][0])).map(rowId => box.seen[rowId][1]);
}
function queueReminder(box, id, job) {
  // 前一次的改動還沒送到又改一次：要對的仍是第一次改的時候看到的雲端
  const prior = box.reminders[id];
  box.reminders[id] = Object.assign({ at: Date.now(), rev: nextSyncRev(), seen: prior ? prior.seen : seenReminderContents(box, id, job), sent: prior ? prior.sent : [] }, job);
  if (prior && (prior.missed || !_reminderSending.has(id))) box.reminders[id].missed = true;
  if (prior && prior.wanted && job.action === 'save') box.reminders[id].wanted = true;
}
// 回傳主機的答覆；沒送到回 null，那一筆留在待送清單裡。
function pushReminder(id, job) {
  const box = readSyncOutbox();
  if (!box.owner) return sendReminder(id, job);
  queueReminder(box, id, job);
  return sendReminder(id, writeSyncOutbox(box) ? null : job);   // 手機存不進清單：至少這一次直接送
}
function sendReminder(id, direct, cloud) {
  // 同一個編號排隊送：後按的一定後到
  const run = (_reminderSending.get(id) || Promise.resolve()).then(() => sendReminderOnce(id, direct, cloud)).catch(() => null);
  _reminderSending.set(id, run);
  run.then(() => { if (_reminderSending.get(id) === run) _reminderSending.delete(id); });
  return run;
}
// 之前沒送到的，補送前先看雲端：那筆已經封存（或整筆不見）、或被別的手機改過，就以雲端為準、不送了。
function reminderChangedElsewhere(item, rows) {
  const targets = item.action === 'archive' ? item.ids : [String(item.reminder.id)];
  const hits = rows.filter(row => row && reminderRowIds(row).some(id => targets.includes(id)));
  const live = hits.filter(row => row.status !== 'archived');
  if (item.action !== 'archive' && !live.length) return hits.length > 0 || isCloudReminderId(targets[0]);
  return !!item.seen && live.some(row => !item.seen.concat(item.sent || []).includes(reminderContent(row)));
}
async function listAllReminders(owner) {
  const at = Date.now();
  const rows = await listRoutineReminders('', owner, REMINDER_ALL_ROWS);
  return rows && { rows, at };
}
// 記住手機這筆對應雲端哪一列；別的手機刪掉那列時，這裡才知道要跟著拿掉
function linkReminderRow(id, row) {
  const kind = REMINDER_KINDS[row && row.type];
  if (!kind || !isCloudReminderId(row.id)) return;
  try {
    const items = JSON.parse(localStorage.getItem(kind.store) || '[]') || [];
    const item = items.find(x => x && String(x.id) === id);
    if (!item || item.id === row.id || item.cloudId === row.id) return;
    item.cloudId = row.id;
    localStorage.setItem(kind.store, JSON.stringify(items));
  } catch (e) {}
}
// 他剛剛明講要加的（job.wanted），雲端那筆卻已經在別處刪掉或改掉：手機上這筆換新編號、當成新的一筆送，照片和打勾跟著走。
// 回 null＝新編號存不進手機，留著下次再說。
function renewWantedReminder(id, item, rows) {
  const type = item.reminder.type;
  const kind = REMINDER_KINDS[type];
  const next = newReminderId(type === 'medication' ? 'med_' : 'visit_');
  let local = null;
  try {
    const items = JSON.parse(localStorage.getItem(kind.store) || '[]') || [];
    local = items.find(x => x && String(x.id) === id);
    if (local) {
      const old = reminderIds(local);
      const alive = rows.some(row => row && row.status !== 'archived' && reminderRowIds(row).some(x => old.includes(x)));
      Object.assign(local, { id: next, aliases: old });
      delete local.cloudId;
      if (alive) { delete local.aliases; local.splitFrom = id; }   // 那筆還在、只是別處改過：兩筆都留，不能再對回去
      localStorage.setItem(kind.store, JSON.stringify(items));
    }
  } catch (e) { return null; }
  const service = type === 'medication' && local && window.MuneaMedication;
  if (service && local.splitFrom) service.copyMedicationRecords(id, local);
  else if (service) service.adoptMedicationIds();
  if (window.MuneaNotify) window.MuneaNotify.sync();   // 排好的通知也換成新編號
  const schedule = Object.assign({}, item.reminder.schedule);
  delete schedule.originalReminderId;
  return { id: next, reminder: Object.assign({}, item.reminder, { id: next, schedule }) };
}
async function sendReminderOnce(id, direct, cloud) {
  const owner = readSyncOutbox().owner;
  const waiting = () => (owner ? readSyncOutbox().reminders[id] : null);
  if (!direct && waiting() && (cloud || waiting().missed)) {
    const now = cloud || await listAllReminders(owner);
    if (!now || syncOutboxOwner() !== owner) return null;
    if (((_reminderTouched.get(id) || {}).at || 0) >= now.at) return null;   // 那份清單比剛送成功的還舊，不能拿來比，下次再說
    const box = readSyncOutbox();
    const item = box.reminders[id];
    if (item && item.wanted && reminderChangedElsewhere(item, now.rows)) {
      const renewed = renewWantedReminder(id, item, now.rows);
      if (!renewed) return null;
      const job = { action: 'save', reminder: renewed.reminder, seen: [] };
      const next = readSyncOutbox();
      delete next.reminders[id];
      queueReminder(next, renewed.id, job);
      const kept = writeSyncOutbox(next);
      if (!cloud) void refreshRoutineRemindersFromBackend();
      return sendReminder(renewed.id, kept ? null : job);
    }
    if (item && reminderChangedElsewhere(item, now.rows)) {
      // 其實送到過、之後在別處被刪：記下是哪一列，等一下跟著拿掉。照內容算的舊編號可能是更早刪的那筆，分不出來就留著。
      const mine = !/^(med|visit)_[0-9a-z]+$/.test(id) && now.rows.find(row => row && reminderRowIds(row).includes(id) && (item.sent || []).includes(reminderContent(row)));
      delete box.reminders[id];
      writeSyncOutbox(box);
      if (mine) linkReminderRow(id, mine);
      if (!cloud) void refreshRoutineRemindersFromBackend();
      return { ok: false, error: 'changed_elsewhere' };
    }
  }
  const item = direct || waiting();
  if (!item) return { ok: true };   // 前一趟已經把最新的送出去了
  const targets = item.action === 'archive' ? item.ids.slice() : [''];
  const content = item.action === 'save' ? reminderContent(item.reminder) : '';
  if (content && owner) {
    // 先記下送過什麼：主機收下了但回覆沒到，下次看到雲端是這個內容才知道是自己送的
    const box = readSyncOutbox();
    const mine = box.reminders[id];
    if (mine && !(mine.sent || []).includes(content)) { mine.sent = (mine.sent || []).concat(content).slice(-5); writeSyncOutbox(box); }
  }
  let data = null;
  for (const target of targets) {
    const outcome = { owner };
    data = await routineRemindersPost(target ? { action: 'archive', id: target } : { action: 'save', reminder: item.reminder }, outcome);
    const done = !!data && (data.ok !== false || (!!target && data.error === 'not_found'));
    if (!owner) { if (!done) return data; continue; }
    const box = readSyncOutbox();
    if (box.owner !== owner) return null;
    const left = box.reminders[id];
    const latest = left && (direct || left.rev === item.rev) ? left : null;
    if (done) {
      const row = target ? null : data.reminder;
      const mark = { at: Date.now(), action: item.action, seen: row && seenReminderRow(row) };
      [id, target, row && row.id].filter(Boolean).forEach(x => _reminderTouched.set(String(x), mark));
      if (box.seen && target) delete box.seen[target];
      if (box.seen && row && isCloudReminderId(row.id)) box.seen[row.id] = mark.seen;
      if (left && !latest) { left.missed = false; if (left.seen && row) left.seen = left.seen.concat(reminderContent(row)); }
      if (latest && target && latest.ids) latest.ids = latest.ids.filter(x => x !== target);
      if (latest && (!target || !(latest.ids && latest.ids.length))) delete box.reminders[id];
      if (row) linkReminderRow(id, row);
    } else if (left) {
      left.missed = true;
      if (latest && outcome.status) {
        holdSyncItem(latest);
        // 主機一直明講不收（不是忙、也不是登入問題）就不再送：藥和回診還在手機上
        const refused = outcome.status < 500 && ![401, 403, 408, 429].includes(outcome.status);
        if (refused && latest.tries >= 8) delete box.reminders[id];
      }
    }
    writeSyncOutbox(box);
    if (!done) return data;
  }
  return data;
}
async function flushReminderOutbox(cloud) {
  const waiting = readSyncOutbox();
  const due = Object.keys(waiting.reminders).filter(id => !((waiting.reminders[id].holdUntil || 0) > Date.now()));
  if (!due.length) return;
  const now = cloud || await listAllReminders(waiting.owner);
  if (!now) return;   // 看不到雲端現在的樣子就先不補送
  for (const id of due) {
    const before = (readSyncOutbox().reminders[id] || {}).rev;
    await sendReminder(id, null, now);
    const left = readSyncOutbox().reminders[id];
    if (left && left.rev === before && !(left.holdUntil > Date.now()) && !_reminderTouched.has(id)) return;   // 沒有答覆＝還沒連上，剩下的等下次
  }
}
function saveReminderItem(item, reminder, wanted) {
  if (item.cloudId) {
    // 用雲端編號存才改得到同一列；手機原本的編號要跟著帶，不然主機那邊的對應會掉，下次又變兩份
    reminder.id = item.cloudId;
    if (!isCloudReminderId(item.id)) reminder.schedule.originalReminderId = item.id;
  }
  // 收成一份之前多出來的那幾列內容已經舊了，改這筆的時候一起收掉
  (item.aliases || []).filter(isCloudReminderId).forEach(id => { void pushReminder(id, { action: 'archive', ids: [id] }); });
  return pushReminder(String(item.id), Object.assign({ action: 'save', reminder }, wanted ? { wanted: true } : {}));
}
function medReminder(med) {
  ensureMedReminderId(med);
  // 舊版 App 看到「07:00」整顆藥會從清單消失：雲端寫最接近的那一餐，實際時間放 clock
  const clock = medClock(med.time);
  const meal = clock && medNearestMeal(clock);
  const shared = window.MuneaMedicationScheduleI18n;
  const lead = med.startDate ? Math.round((new Date(med.startDate + 'T12:00:00') - new Date(careDayKey(new Date()) + 'T12:00:00')) / 86400000) : 0;
  const oldDays = shared && shared.daysForOldApp ? shared.daysForOldApp(med.days, lead) : med.days || '\u9577\u671f';
  return {
    id: med.id,
    title: med.name,
    type: 'medication',
    status: 'active',
    // 用藥照片只留本機、不上雲（隱私政策對外承諾）：schedule 不含照片欄位，合併時由 mergeReminderItems 保留。
    schedule: Object.assign({
      slotLabels: clock ? [meal] : splitReminderSlots(med.time),
      times: clock ? [{ label: meal, time: clock }] : medScheduleTimes(med),
      days: oldDays,
      by: med.by || '',
      source: 'munea-web'
    }, oldDays !== (med.days || '\u9577\u671f') ? { courseDays: med.days } : {}, clock ? { clock } : {}, med.startDate ? { startDate: med.startDate } : {})
  };
}
function visitReminder(visit) {
  ensureVisitReminderId(visit);
  return {
    id: visit.id,
    title: visit.title || '\u56de\u8a3a',
    type: 'check_in',
    status: 'active',
    schedule: {
      date: visit.dateISO,
      time: visit.time || '',
      label: visit.label || '',
      remindBefore: Number.isFinite(Number(visit.remindBefore)) ? Number(visit.remindBefore) : 120,
      source: 'munea-web'
    }
  };
}
// wanted：用講的再加一次、手機上剛好有同樣的一筆，沿用那筆存。一律算明講要加：
// 同一通裡叫兩次、中間剛好被別處刪掉也會回來——寧可多一筆，不可以少一顆藥。
function syncMedicationReminder(med, wanted) {
  return med && med.name ? saveReminderItem(med, medReminder(med), wanted) : Promise.resolve(null);
}
function syncVisitReminder(visit, wanted) {
  return visit && visit.dateISO ? saveReminderItem(visit, visitReminder(visit), wanted) : Promise.resolve(null);
}
function archiveReminderItem(item) {
  const ids = reminderIds(item);
  if (ids.length) void pushReminder(ids[0], { action: 'archive', ids });
}
function reminderToLocalMed(reminder) {
  const schedule = reminder.schedule || {};
  const labels = Array.isArray(schedule.slotLabels) ? schedule.slotLabels : splitReminderSlots(schedule.slotLabels || '');
  const fallbackLabels = Array.isArray(schedule.times) ? schedule.times.map(x => x && x.label).filter(Boolean) : [];
  // \u4e0d\u5f9e\u96f2\u7aef\u8b80 photo\uff1a\u7167\u7247\u662f\u672c\u6a5f\u8cc7\u6599\uff0c\u96f2\u7aef\u4e0d\u8a72\u6709\u3002\u820a\u5e33\u865f\u82e5\u9084\u6709\u6b98\u7559\u7684 schedule.photo \u4e5f\u4e00\u5f8b\u5ffd\u7565\u3002
  return Object.assign({
    id: reminder.id,
    name: reminder.title || '\u85e5',
    time: medClock(schedule.clock) || (labels.length ? labels : fallbackLabels).join('\u3001'),
    days: (typeof schedule.courseDays === 'string' && schedule.courseDays) || schedule.days || schedule.repeat || '\u9577\u671f',
    by: schedule.by || REMINDER_BY_CLOUD,
    photo: ''
  }, /^\d{4}-\d{2}-\d{2}$/.test(schedule.startDate || '') ? { startDate: schedule.startDate } : {});
}
function reminderToLocalVisit(reminder) {
  const schedule = reminder.schedule || {};
  const visit = {
    id: reminder.id,
    title: reminder.title || '\u56de\u8a3a',
    dateISO: schedule.date || '',
    time: schedule.time || '',
    label: schedule.label || ''
  };
  // 提前多久提醒是他自己選的：少讀這一欄，重開 App 就變回兩小時（2026-12-24）
  if (Number.isFinite(parseInt(schedule.remindBefore, 10))) visit.remindBefore = Number(schedule.remindBefore);
  return visit;
}
const REMINDER_KINDS = {
  medication: {
    store: 'munea.meds',
    toLocal: reminderToLocalMed,
    toCloud: medReminder,
    usable: med => !!(med.name && med.time),
    // 天數也算進去：同名同時段但一個吃三天、一個長期，是兩回事
    sameAs: med => [med.name, splitReminderSlots(med.time).sort().join('\u3001'), med.days || '\u9577\u671f'].concat(med.startDate || []).join('|'),
  },
  check_in: {
    store: 'munea.visits',
    toLocal: reminderToLocalVisit,
    toCloud: visitReminder,
    usable: visit => !!visit.dateISO,
    sameAs: visit => [visit.title, visit.dateISO, visit.time || ''].join('|'),
  },
};
// 很舊的沒有編號：用照內容算的那個（補傳時用的就是它），在副本上算，不動手機上那份
function localReminderId(kind, item) { return String(item.id || kind.toCloud(Object.assign({}, item)).id); }
// 編號對不起來時，什麼情況才把兩份當成同一筆（2026-12-24）：只有舊版留下的「手機自己的＋雲端那份複本（手機編號弄丟了）」。
// 併錯就少一顆藥，所以有一點對不上就留兩份。
function isLostReminderCopy(kind, own, copy) {
  const both = pick => [own, copy].map(group => pick(group) || '');
  const differ = values => values[0] !== values[1];
  const detail = field => group => group.item[field] || group.rows.map(row => (row.schedule || {})[field]).find(Boolean);
  if (!own.locals.some(item => !isCloudReminderId(item.id))) return false;             // 一邊要是這支手機自己加的
  if (!copy.ids.size || ![...copy.ids].every(isCloudReminderId)) return false;         // 另一邊有自己的手機編號＝也是有人自己加的
  if (differ(both(group => kind.sameAs(group.item)))) return false;
  if (/\d/.test(own.item.days || '')) return false;                                    // 有天數的療程：同樣的藥再吃一輪是新的一輪
  const photos = both(group => group.locals.map(item => item.photo).find(Boolean));
  if (photos[0] && photos[1] && differ(photos)) return false;                          // 同名靠照片分辨的兩顆藥
  if (differ(both(detail('dosage'))) || differ(both(detail('note')))) return false;
  // 複本會帶著原本是誰加的；雲端拉回來的空白寫成「雲端」
  return own.item.by === undefined || !differ(both(group => String(group.item.by || '').replace(REMINDER_BY_CLOUD, '')));
}
// 雲端的提醒和手機上的合成一份。手機編號是 med_xxx、主機回的是資料庫編號，以前對不起來就變兩份：
// 先用編號對（主機的 originalReminderId 就是手機原本的編號），剩下的看是不是弄丟編號的複本。
// 編號一律留手機原本那個——今天打的勾是記在那個編號底下；其他編號記進 aliases，打卡紀錄照它歸戶。
function mergeReminderItems(kind, rows, locals, state) {
  const groups = [];
  const absorb = (into, from) => {
    from.ids.forEach(id => into.ids.add(id));
    into.locals.push(...from.locals);
    into.rows.push(...from.rows);
    groups.splice(groups.indexOf(from), 1);
  };
  const place = (ids, list, value) => {
    const hits = groups.filter(group => ids.some(id => group.ids.has(id)));
    const group = hits[0] || { ids: new Set(), locals: [], rows: [] };
    if (!hits.length) groups.push(group);
    hits.slice(1).forEach(other => absorb(group, other));
    ids.forEach(id => group.ids.add(id));
    group[list].push(value);
  };
  locals.forEach(item => {
    if (!item) return;
    place([...new Set([localReminderId(kind, item)].concat(reminderIds(item)))], 'locals', item);
  });
  rows.forEach(row => {
    if (!reminderRowIds(row).some(id => state.archiving.has(id))) place(reminderRowIds(row), 'rows', row);   // 刪掉但還沒送到的不要復活
  });
  const settle = group => {
    const waiting = group.locals.find(item => reminderIds(item).some(id => state.saving.has(id)));
    if (waiting) group.locals = [waiting].concat(group.locals.filter(item => item !== waiting));
    group.rows.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const row = waiting ? null : group.rows[0];   // 手機上改了還沒送到：以手機為準
    group.item = group.locals.length ? Object.assign({}, ...group.locals.slice().reverse()) : kind.toLocal(group.rows[0]);
    if (row && group.locals.length) {
      const cloud = kind.toLocal(row);
      Object.keys(cloud).forEach(field => {
        if (field === 'id' || field === 'photo' || cloud[field] === '') return;
        if (field === 'by' && group.item.by && !(row.schedule || {}).by) return;
        group.item[field] = cloud[field];
      });
    }
  };
  groups.forEach(settle);
  // 剛好一對一才併；對得到兩份以上就分不出是哪一份的複本
  const pairs = groups.map(copy => [groups.filter(own => isLostReminderCopy(kind, own, copy)), copy])
    .filter(([owns, copy]) => owns.length === 1 && !groups.some(other => other !== copy && isLostReminderCopy(kind, owns[0], other)));
  pairs.forEach(([owns, copy]) => { absorb(owns[0], copy); settle(owns[0]); });
  return groups
    // 主機明講另一支手機已經刪掉的才拿掉；只是沒看到的不動，寧可多留一顆藥也不能少提醒一顆
    .filter(group => group.rows.length || !group.locals.every(item => item.cloudId && state.gone.has(String(item.cloudId))
      && !reminderIds(item).some(id => state.saving.has(id))))
    .map(group => {
      const present = id => id !== undefined && id !== null && id !== '';
      const byText = (a, b) => (String(a) < String(b) ? -1 : 1);
      const origins = group.rows.map(row => (row.schedule || {}).originalReminderId).filter(present).filter(id => !isCloudReminderId(id)).sort(byText);
      const own = group.locals.map(item => item.id).filter(present);
      const id = [origins[0], own.filter(x => !isCloudReminderId(x)).sort(byText)[0], own[0], group.rows[0] && group.rows[0].id].find(present);
      const item = group.item;
      if (present(id)) item.id = id;
      if (group.rows[0]) item.cloudId = String(group.rows[0].id);
      const aliases = present(id) ? [...group.ids].filter(x => x !== String(id) && x !== String(item.cloudId)) : [];
      if (aliases.length) item.aliases = aliases; else delete item.aliases;
      const photo = group.locals.map(x => x.photo).find(Boolean);
      if (photo) item.photo = photo;
      return item;
    });
}
function reminderMergeState(startedAt, goneRows) {
  const saving = new Set(), archiving = new Set();
  const jobs = readSyncOutbox().reminders;
  Object.keys(jobs).forEach(id => {
    if (jobs[id].action === 'archive') jobs[id].ids.forEach(x => archiving.add(String(x)));
    else [id, jobs[id].reminder && jobs[id].reminder.id].filter(Boolean).forEach(x => saving.add(String(x)));
  });
  _reminderTouched.forEach((mark, id) => { if (mark.at >= startedAt) (mark.action === 'archive' ? archiving : saving).add(id); });
  return { saving, archiving, gone: new Set((goneRows || []).map(row => String(row && row.id))) };
}
function applyReminderRows(type, active, state) {
  const kind = REMINDER_KINDS[type];
  let locals = [];
  try { locals = JSON.parse(localStorage.getItem(kind.store) || '[]') || []; } catch (e) {}
  if (!Array.isArray(locals)) locals = [];
  const before = JSON.stringify(locals);
  const rows = active.filter(row => row && row.type === type && kind.usable(kind.toLocal(row)));
  const after = JSON.stringify(mergeReminderItems(kind, rows, locals, state));
  if (after === before) return false;
  try { localStorage.setItem(kind.store, after); } catch (e) { return false; }
  return true;
}
// 記住這次看到的雲端：之後斷網改的東西，補送前拿來對「別的手機有沒有動過」。
function rememberReminderRows(rows, startedAt) {
  const box = readSyncOutbox();
  if (!box.owner) return;
  box.seen = {};
  rows.forEach(row => { if (row && row.id) box.seen[row.id] = seenReminderRow(row); });
  _reminderTouched.forEach((mark, id) => {   // 拉的時候剛好送成功的，那一筆以送成功的為準
    if (mark.at < startedAt || !isCloudReminderId(id)) return;
    if (mark.seen) box.seen[id] = mark.seen; else delete box.seen[id];
  });
  if (rows.length >= REMINDER_ACTIVE_ROWS) delete box.seen;   // 沒拉完整：看不到的不能當成沒有
  writeSyncOutbox(box);
}
// 舊版照內容算編號：同名同時段的兩顆藥（靠照片分辨）、重加的同一個療程會撞成同一個編號。後面那筆給新編號，兩筆都留，
// 今天打的勾和療程開始日兩筆都有。要不要上雲端由下面的補傳決定（splitFrom＝原本的編號，雲端那筆刪掉的話就不傳）。
// 很舊、沒有編號的也在這裡補上編號：打勾和開始日本來記在藥名底下（nameKey），搬到編號底下，療程才不會從今天重算。
// 回 false＝新編號存不進手機：這次就別往下合併，不然同編號的會被收成一筆。
function separateRepeatedReminders() {
  return Object.keys(REMINDER_KINDS).every(type => {
    const kind = REMINDER_KINDS[type];
    let items = [];
    try { items = JSON.parse(localStorage.getItem(kind.store) || '[]') || []; } catch (e) {}
    const used = new Set();
    const renamed = [];
    (Array.isArray(items) ? items : []).forEach(item => {
      if (!item || isCloudReminderId(item.id)) return;
      const id = localReminderId(kind, item), from = String(item.id || item.name);
      if (!item.id && type === 'medication') item.nameKey = from;
      if (used.has(id)) {
        Object.assign(item, { id: newReminderId(type === 'medication' ? 'med_' : 'visit_'), splitFrom: id });
        delete item.cloudId; delete item.aliases;
      } else {
        used.add(id);
        if (item.id) return;
        item.id = id;
      }
      renamed.push([from, item]);
    });
    if (!renamed.length) return true;
    try { localStorage.setItem(kind.store, JSON.stringify(items)); } catch (e) { return false; }
    const service = type === 'medication' && window.MuneaMedication;
    if (service) { renamed.forEach(([from, item]) => service.copyMedicationRecords(from, item)); service.adoptMedicationIds(); }
    return true;
  });
}
// 從沒上過雲端的藥和回診補傳一次（2026-12-24）：舊版送失敗就算了，那幾筆只在這支手機裡，換手機就不見。
// 主機那邊「存檔」會把封存的同一筆改回使用中，所以要先跟雲端全部的紀錄（含封存的）對過，
// 對得到任何一筆＝以前傳過，現在沒有就是在別處刪掉的，不可以補。分不出來的也不補。
function neverUploaded(kind, reminder, ids, rows, others, splitFrom) {
  if (ids.some(isCloudReminderId)) return false;   // 有過雲端編號
  return !rows.some(row => {
    if (splitFrom && row.status === 'archived' && reminderRowIds(row).includes(splitFrom)) return true;
    if (reminderRowIds(row).some(id => ids.includes(id))) return true;
    if (row.type !== reminder.type) return false;
    if (row.status !== 'archived' && others.has(String(row.id))) return false;   // 那筆確定是手機上另一顆的
    if (kind.sameAs(kind.toLocal(row)) === kind.sameAs(kind.toLocal(reminder))) return true;
    // 舊版在別支手機拿掉一個時段，會把手機原本的編號弄丟；藥名不能改，所以同名的就當作可能是它
    return row.type === 'medication' && !(row.schedule || {}).originalReminderId && row.title === reminder.title;
  });
}
// 舊版的藥單是整圈共用一格，家人的藥也會寫進這支手機，而且看不出是誰的。
// 所以只有確定從頭到尾只有自己一個人才補傳：主機剛給的名單只有本人，手機上也沒留下別人待過的痕跡。
// 有別人（或以前有過）＝這次登入不再補；名單沒拉到＝這次先不補，下次再看。
// 名單和家人的健康數字隨時會被新拉回來的蓋掉，所以每次要蓋之前都先看一眼。
function noteOthersInCircle() {
  const me = String(storageGet('munea.cloudPersonId') || '');
  if (!me) return;
  const mine = id => [me, muneaDeviceId()].includes(String(id || ''));
  let vitals = {};
  try { vitals = JSON.parse(localStorage.getItem('munea.famVitals') || '{}') || {}; } catch (e) {}
  if (Object.keys(vitals).every(mine) && localFamilyRelayMembers().every(m => !m || m.self || mine(m.personId))) return;
  const box = readSyncOutbox();
  if (!box.owner || box.backfilled) return;
  box.backfilled = true;
  writeSyncOutbox(box);
}
async function aloneInCircle(owner) {
  const me = String(storageGet('munea.cloudPersonId') || '');
  noteOthersInCircle();
  if (!me || readSyncOutbox().backfilled) return false;
  _circleFromHost = null;
  await refreshFamilyRelayMembers();
  const seen = _circleFromHost;
  return !!seen && seen.owner === owner && syncOutboxOwner() === owner && seen.group === famGroupId()
    && seen.ids.length === 1 && seen.ids[0] === me && !readSyncOutbox().backfilled;
}
function queueReminderBackfill(rows) {
  const box = readSyncOutbox();
  if (!box.owner || box.backfilled) return;
  // 紀錄多到一次拿不完時看不到更早刪掉的，分不出來就不補
  if (rows.length < REMINDER_ALL_ROWS) Object.keys(REMINDER_KINDS).forEach(type => {
    const kind = REMINDER_KINDS[type];
    let items = [];
    try { items = JSON.parse(localStorage.getItem(kind.store) || '[]') || []; } catch (e) {}
    items = (Array.isArray(items) ? items : []).filter(item => item && kind.usable(item));
    const others = new Set(items.filter(item => item.cloudId && !isCloudReminderId(item.id)).map(item => String(item.cloudId)));
    items.forEach(item => {
      const reminder = kind.toCloud(Object.assign({}, item));
      const id = String(reminder.id);
      if (!box.reminders[id] && neverUploaded(kind, reminder, reminderIds(Object.assign({}, item, { id })), rows, others, item.splitFrom)) queueReminder(box, id, { action: 'save', reminder });
    });
  });
  box.backfilled = true;   // 跟要補的那幾筆一起存：沒存成就下次再來，存成了就不會再補第二次
  writeSyncOutbox(box);
}
async function listRoutineReminders(status, owner, limit) {
  const data = await routineRemindersPost(Object.assign({ action: 'list', limit: limit || REMINDER_ACTIVE_ROWS }, status ? { status } : {}), { owner });
  return data && data.ok !== false && Array.isArray(data.reminders) ? data.reminders : null;
}
async function refreshRemindersOnce() {
  const owner = syncOutboxOwner();
  if (!owner || !separateRepeatedReminders()) return;
  await flushReminderOutbox();   // 先送再拉，拉回來的才是新的
  const startedAt = Date.now();
  const active = await listRoutineReminders('active', owner);
  if (!active || syncOutboxOwner() !== owner) return;
  const seen = new Set(active.map(row => String(row && row.id)));
  const missing = Object.keys(REMINDER_KINDS).some(type => {
    try { return (JSON.parse(localStorage.getItem(REMINDER_KINDS[type].store) || '[]') || []).some(item => item && item.cloudId && !seen.has(String(item.cloudId))); }
    catch (e) { return false; }
  });
  const goneRows = missing ? await listRoutineReminders('archived', owner) : [];
  if (syncOutboxOwner() !== owner) return;
  _reminderRefreshedAt = Date.now();
  rememberReminderRows(active, startedAt);
  const state = reminderMergeState(startedAt, goneRows);
  if (applyReminderRows('medication', active, state)) {
    if (window.MuneaMedication && window.MuneaMedication.adoptMedicationIds) window.MuneaMedication.adoptMedicationIds();
    updateMedCount();
  }
  if (applyReminderRows('check_in', active, state)) {
    if (window.__muneaRefreshVisitRow) window.__muneaRefreshVisitRow();
    if (window.__muneaRenderDailyTasks) window.__muneaRenderDailyTasks();
    if (window.MuneaNotify) window.MuneaNotify.sync();
  }
  if (readSyncOutbox().backfilled || !(await aloneInCircle(owner))) return;
  const everything = await listAllReminders(owner);
  if (!everything || syncOutboxOwner() !== owner) return;
  queueReminderBackfill(everything.rows);
  await flushReminderOutbox(everything);
}
function refreshRoutineRemindersFromBackend(options) {
  if (_reminderRefresh) return _reminderRefresh;
  const wait = (options && options.minIntervalMs) || 0;
  if (Date.now() - _reminderRefreshedAt < wait && !Object.keys(readSyncOutbox().reminders).length) return Promise.resolve();
  const run = refreshRemindersOnce().catch(() => {}).then(() => { if (_reminderRefresh === run) _reminderRefresh = null; });
  _reminderRefresh = run;
  return run;
}
window.__muneaRoutineReminderSync = { refresh: refreshRoutineRemindersFromBackend, saveMed: syncMedicationReminder, saveVisit: syncVisitReminder };

function localFamilyRelayMembers() {
  try {
    const items = JSON.parse(localStorage.getItem('munea.circleMembers') || '[]');
    return Array.isArray(items) ? items : [];
  } catch (e) { return []; }
}
// 一組邀請碼只能加入一位。名單變了（有人加入、離開），留在手機上的那組多半用掉了，丟掉，下次邀請拿新的（2026-12-30）；
// 不然第 2 位家人拿到用過的碼，會看到「找不到這組邀請碼」。
function forgetUsedInviteCode(before, after) {
  const others = list => (list || []).filter(m => m && !m.self).map(m => String(m.personId || m.name)).sort().join('\n');
  if (others(before) === others(after)) return;
  try { localStorage.removeItem('munea.inviteCode'); localStorage.removeItem('munea.inviteCodeAt'); } catch (e) {}
}
let _circleFromHost = null;   // 主機剛給的名單：誰登入、哪一圈、有哪些人
async function refreshFamilyRelayMembers() {
  if (!isLoggedIn()) return localFamilyRelayMembers();
  const owner = syncOutboxOwner(), group = famGroupId();
  const data = await brainPost('/family-members', { action: 'list', familyGroupId: group, limit: 100 });
  const remote = data && Array.isArray(data.members) ? data.members : [];
  if (!remote.length) return localFamilyRelayMembers();
  const old = localFamilyRelayMembers();
  const mine = muneaCloudPersonId();
  const members = remote.map((m, index) => {
    const name = String(m.displayName || m.name || '').trim() || muneaT('familyCircle.memberFallback', '家人');
    const previous = old.find(x => x.personId === m.personId || x.name === name) || {};
    return {
      name,
      relationship: m.relationship || previous.relationship || '家人',
      personId: m.personId || m.id,
      init: muneaInitial(name),
      // 這裡本來配的是 p-ma / p-ba / p-jie——這三個色號 CSS 裡從來沒有，
      // 所以四個家人裡有三個的頭像是沒有底色的（Edward 2026-08-01 從畫面上看出來）。
      // 改用真的存在的八色，同一份名單裡也就不會兩個人長得一樣。
      tint: (MUNEA_AVA_TINTS.indexOf(previous.tint) >= 0 ? previous.tint : MUNEA_AVA_TINTS[index % MUNEA_AVA_TINTS.length]),
      self: (m.personId || m.id) === mine,
    };
  });
  if (syncOutboxOwner() === owner) _circleFromHost = { owner, group, ids: members.map(m => String(m.personId || '')) };
  noteOthersInCircle();
  forgetUsedInviteCode(old, members);
  try { localStorage.setItem('munea.circleMembers', JSON.stringify(muneaAssignTints(members))); } catch (e) {}
  if (typeof window.__muneaAfterCircleSync === 'function') window.__muneaAfterCircleSync();
  return members;
}
function relayNameKey(value) {
  return String(value || '').replace(/[\s　]/g, '').replace(/^(我的|我們家)/, '').toLowerCase();
}
async function createFamilyRelay(recipientName, message) {
  const who = String(recipientName || '').trim().slice(0, 40);
  const content = String(message || '').trim().replace(/^[，,：:]*/, '').slice(0, 240);
  if (!isLoggedIn()) return { ok: false, error: 'login_required' };
  if (!who || content.length < 2) return { ok: false, error: 'recipient_or_message_required' };
  if (!muneaIsCleanSpeechText(content)) return { ok: false, error: 'message_not_clean_zh' };
  let members = await refreshFamilyRelayMembers();
  const key = relayNameKey(who);
  const matches = members.filter(m => !m.self && m.personId && [m.name, m.relationship].some(v => relayNameKey(v) === key));
  if (matches.length !== 1) {
    const error = matches.length > 1 ? 'recipient_ambiguous' : 'recipient_not_in_family_circle';
    if (typeof toast === 'function') toast(matches.length > 1 ? muneaT('familyCircle.recipientAmbiguous', '家庭圈裡有同名家人，請說完整名稱') : muneaT('familyCircle.recipientNotFound', '家庭圈裡找不到「{name}」，請先確認家人名稱', { name: who }));
    return { ok: false, error };
  }
  const target = matches[0];
  const data = await brainPost('/family-relays', {
    action: 'create',
    relay: {
      familyGroupId: famGroupId(),
      recipientPersonId: target.personId,
      recipientLabel: target.name,
      senderLabel: myFeedName(),
      content,
      source: 'voice-ai',
    },
  });
  if (!data || !data.ok || !data.relay) {
    if (typeof toast === 'function') toast(muneaT('chat.sendFailedToast', "這句話還沒送出去，請再試一次"));
    return { ok: false, error: (data && data.error) || 'relay_write_failed' };
  }
  announceVoiceDone(muneaT('voice.done.relay', '話傳出去了。'),
    [muneaT('voice.done.relayDetail', '{name}一打開就會看到', { name: target.name })],
    muneaT('familyCircle.relayQueuedToast', '傳出去了，{name}一打開就會看到', { companion: cname(), name: target.name }));
  return { ok: true, relayId: data.relay.id, recipientName: target.name, message: content };
}
async function claimNextFamilyRelay() {
  if (!isLoggedIn()) return null;
  const data = await brainPost('/family-relays', { action: 'claim' });
  const relay = data && data.ok && data.relay ? data.relay : null;
  if (!relay) return null;
  try {
    const receipts = JSON.parse(localStorage.getItem('munea.familyRelayReceipts') || '{}') || {};
    if (receipts[relay.id]) {
      const acknowledged = await finishFamilyRelayClaim(relay, 'ack');
      if (acknowledged) { delete receipts[relay.id]; localStorage.setItem('munea.familyRelayReceipts', JSON.stringify(receipts)); }
      return null;
    }
  } catch (e) {}
  return relay;
}
function rememberSpokenFamilyRelay(relay) {
  if (!relay || !relay.id) return;
  try {
    const receipts = JSON.parse(localStorage.getItem('munea.familyRelayReceipts') || '{}') || {};
    receipts[relay.id] = Date.now();
    const recent = Object.entries(receipts).sort((a, b) => b[1] - a[1]).slice(0, 30);
    localStorage.setItem('munea.familyRelayReceipts', JSON.stringify(Object.fromEntries(recent)));
  } catch (e) {}
}
async function finishFamilyRelayClaim(relay, action) {
  if (!relay || !relay.id || !relay.claimToken) return false;
  const data = await brainPost('/family-relays', { action, id: relay.id, claimToken: relay.claimToken });
  return !!(data && data.ok);
}
window.__muneaFamilyRelays = { create: createFamilyRelay, claim: claimNextFamilyRelay, finish: finishFamilyRelayClaim, refreshMembers: refreshFamilyRelayMembers };
// 首頁那張卡的重繪入口掛出來：驗收時要能在不打真電話的情況下看到「家人帶話」長什麼樣
window.__muneaHomeRelayView = { sync: () => syncHomeFamilyRelay(), load: () => loadHomeRelay(), preview: relay => { _muneaHomeRelay = relay || null; renderCompanionGreeting(); } };

// ===== 聊聊 AI 幫你把提醒設進 App（跟手動新增走同一份清單 + 同一套雲端/手機通知）· 2026-07-09 Edward =====
const INTEREST_TOPIC_KEYS = { '旅遊景點': 'legacyUi.topic.travel', '美食餐廳': 'legacyUi.topic.food', '影劇戲劇': 'legacyUi.topic.tv', '新聞時事': 'legacyUi.topic.news', '健康養生': 'legacyUi.topic.health', '運動': 'legacyUi.topic.sports', '懷舊老歌': 'legacyUi.topic.music', '園藝花草': 'legacyUi.topic.gardening', '歷史故事': 'legacyUi.topic.history', '寵物': 'legacyUi.topic.pets', '棋牌麻將': 'legacyUi.topic.games', '天氣節氣': 'legacyUi.topic.weather' };
function interestTopicLabel(t) { return INTEREST_TOPIC_KEYS[t] ? muneaT(INTEREST_TOPIC_KEYS[t], t) : t; }
function aiVisitLabel(dateISO, time) {
  try {
    const d = new Date(dateISO + 'T00:00');
    const hasTime = !!(time && /^\d{1,2}:\d{2}$/.test(time));
    if (!(muneaLocale() || 'zh-TW').startsWith('zh')) {
      let label = new Intl.DateTimeFormat(muneaLocale(), { month: 'numeric', day: 'numeric', weekday: 'short' }).format(d);
      if (hasTime) {
        const p = time.split(':').map(Number);
        label += ' ' + new Intl.DateTimeFormat(muneaLocale(), { hour: 'numeric', minute: '2-digit' }).format(new Date(2000, 0, 1, p[0], p[1]));
      }
      return label;
    }
    const md = (d.getMonth() + 1) + '/' + d.getDate();
    const wd = [muneaT('mood.weekdayShortSun', '日'), muneaT('mood.weekdayShortMon', '一'), muneaT('mood.weekdayShortTue', '二'), muneaT('mood.weekdayShortWed', '三'), muneaT('mood.weekdayShortThu', '四'), muneaT('mood.weekdayShortFri', '五'), muneaT('mood.weekdayShortSat', '六')][d.getDay()];
    let tstr = '';
    if (hasTime) {
      const p = time.split(':').map(Number), h = p[0], m = p[1];
      const ap = h < 12 ? muneaT('common.am', '上午') : muneaT('common.pm', '下午'), h12 = ((h + 11) % 12) + 1;
      tstr = ' ' + ap + ' ' + h12 + ':' + String(m).padStart(2, '0');
    }
    return md + '（' + wd + '）' + tstr;
  } catch (e) { return dateISO + (time ? ' ' + time : ''); }
}
// 提前多久提醒（分鐘）。舊資料沒有這個欄位 → 一律當成 120，維持既有行為。
// 放最外層是因為兩條路都要用：畫面上自己選、以及寧寧用講的幫他設（Edward 2026-08-01）。
var VISIT_LEAD_DEFAULT = 120;
var VISIT_LEAD_CHOICES = [0, 30, 60, 120, 1440];
// 講出來的說法。原本存檔提示寫死「前一天會提醒你」，
// 提前多久變成他自己選的之後，寫死就會說謊（正式機截圖抓到）。
function visitLeadSpoken(minutes) {
  switch (Number(minutes)) {
    case 0: return muneaT('visit.leadSpokenOnTime', '準時');
    case 30: return muneaT('visit.leadSpoken30m', '提前 30 分');
    case 60: return muneaT('visit.leadSpoken1h', '提前 1 小時');
    case 1440: return muneaT('visit.leadSpoken1d', '提前一天');
    default: return muneaT('visit.leadSpoken2h', '提前 2 小時');
  }
}
async function aiAddVisitReminder(a) {
  const rawTitle = String((a && a.title) || '').trim();
  // AI 語音辨識可能夾雜外文雜訊，存檔前先守門（Edward 2026-07-15 事故：aiAddVisitReminder / aiAddMedReminder 原本沒接共用守門）。
  // 退回去的預設名稱原本寫死中文「回診」——日文西文使用者被擋掉時，App 裡就會冒出一個中文詞（2026-08-01 實測看到）。
  const title = (rawTitle && muneaIsCleanSpeechText(rawTitle)) ? rawTitle : muneaT('visit.defaultTitle', '回診');
  const dateISO = String((a && a.dateISO) || '').trim();
  const time = String((a && a.time) || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, error: 'invalid_date_or_time' };
  const when = new Date(dateISO + 'T' + time + ':00');
  if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() - 60000) return { ok: false, error: 'reminder_time_in_past' };
  let arr = [];
  try { arr = JSON.parse(localStorage.getItem('munea.visits') || '[]') || []; } catch (e) {}
  if (!Array.isArray(arr)) arr = [];
  const label = aiVisitLabel(dateISO, time);
  // 提前多久只收畫面上有的那五種。她若聽成別的數字（例如 47 分），
  // 收下來就會變成「畫面上選不到、但存著的是它」——一律退回預設兩小時。
  const leadRaw = Number(a && a.remindBefore);
  const remindBefore = VISIT_LEAD_CHOICES.includes(leadRaw) ? leadRaw : VISIT_LEAD_DEFAULT;
  // 手機上已經有一模一樣的就沿用（她同一件事叫兩次不會變兩份）；刪掉之後再加的要是新的一筆
  const visit = { title, dateISO, time, label, remindBefore };
  const again = arr.find(v => v && String(v.id).startsWith('visit_') && REMINDER_KINDS.check_in.sameAs(v) === REMINDER_KINDS.check_in.sameAs(visit));
  Object.assign(visit, again ? Object.assign({}, again, visit) : { id: newReminderId('visit_') });
  arr = arr.filter(v => v !== again);
  arr.push(visit);
  try { localStorage.setItem('munea.visits', JSON.stringify(arr)); } catch (e) { return { ok: false, error: 'local_write_failed' }; }
  let cloud = null;
  try { cloud = await syncVisitReminder(visit, !!again); } catch (e) {}
  try { if (window.MuneaNotify) window.MuneaNotify.sync(); } catch (e) {}
  try { if (window.__muneaRefreshVisitRow) window.__muneaRefreshVisitRow(); } catch (e) {}
  try { if (window.__muneaRenderDailyTasks) window.__muneaRenderDailyTasks(); } catch (e) {}
  return { ok: true, title, label, remindBefore, reminderId: visit.id, persistence: cloud && cloud.ok ? 'cloud' : 'device' };
}
const CARE_Q_KEY = 'munea.careQuestions';
/* 上限 5 題（Edward 2026-07-29：「可以多點但不要超過 5 點」）。
   滿了**不可以默默丟掉最舊的**——寧寧答應要幫他記，偷偷刪掉等於毀約。
   滿了就講出來，讓他自己決定刪哪一題。 */
const CARE_Q_MAX = 10;
const CARE_Q_MAX_LEN = 60;      // 一題最長 60 字（跟工具描述一致）
function loadCareQuestions() {
  let arr = [];
  try { arr = JSON.parse(localStorage.getItem(CARE_Q_KEY) || '[]') || []; } catch (e) {}
  if (!Array.isArray(arr)) arr = [];
  return arr.filter(q => q && typeof q.text === 'string' && q.text);
}
function saveCareQuestions(arr) {
  // 這裡不再 slice——靜靜截掉等於把「答應記住的事」丟掉。滿了要在入口擋下並說明。
  try { localStorage.setItem(CARE_Q_KEY, JSON.stringify(arr)); return true; } catch (e) { return false; }
}
function openCareQuestions() {
  return loadCareQuestions().filter(q => !q.askedAt);
}
async function aiAddCareQuestion(a) {
  const raw = String((a && a.question) || '').trim().slice(0, CARE_Q_MAX_LEN);
  // 同一道共用守門：辨識雜訊／外文亂碼寧可拒收讓她再問一次，不存假問題（沿用 2026-07-15 事故的教訓）
  if (!raw || !muneaIsCleanSpeechText(raw)) return { ok: false, error: 'question_text_unclear' };
  const arr = loadCareQuestions();
  const norm = raw.replace(/\s+/g, '');
  if (arr.some(q => !q.askedAt && String(q.text || '').replace(/\s+/g, '') === norm)) {
    // 同一個問題重複記＝清單變垃圾場。回 ok（她已經跟長輩說要記了，不該讓她改口說失敗），但不重複塞。
    return { ok: true, question: raw, count: openCareQuestions().length, duplicate: true };
  }
  // 滿 5 題就明確回失敗，讓她當場講出來、問他要不要換掉哪一題。
  // **絕不默默擠掉最舊的那題**——她說了會記住，結果偷偷刪掉，比一開始就說「記不下了」糟得多。
  const openNow = openCareQuestions();
  if (openNow.length >= CARE_Q_MAX) {
    return { ok: false, error: 'question_list_full', count: openNow.length, max: CARE_Q_MAX };
  }
  const item = { id: 'q_' + Date.now().toString(36) + secureRandomHex(2), text: raw, createdAt: new Date().toISOString(), askedAt: '' };
  arr.push(item);
  if (!saveCareQuestions(arr)) return { ok: false, error: 'local_write_failed' };
  const count = openCareQuestions().length;
  // 閘門埋點（H1：就醫時刻是不是真痛點）——只記數量與長度，**不送問題內文**（健康疑問屬敏感內容，
  // trackProductEvent 本來就會剝 text/transcript/reply，這裡連欄位都不放）
  try { trackProductEvent('care_question_added', { questionCount: count, textLength: raw.length, via: 'voice' }); } catch (e) {}
  try { if (window.__muneaRefreshVisitRow) window.__muneaRefreshVisitRow(); } catch (e) {}
  try { if (typeof renderCareQuestions === 'function') renderCareQuestions(); } catch (e) {}
  try { if (window.MuneaNotify) window.MuneaNotify.sync(); } catch (e) {}
  return { ok: true, question: raw, count, persistence: 'device' };
}
window.__muneaOpenCareQuestions = openCareQuestions;
window.__muneaLoadCareQuestions = loadCareQuestions;
window.__muneaSaveCareQuestions = saveCareQuestions;

/* ===== 就診摘要（M1 · PR-4c）=====
   帶去給醫生看的一頁。三條設計決定寫在這裡，改動前先讀：

   ① **快照優先，不是每次現算**。診間網路常常爛，而且記憶層會淘汰舊資料
      （不重要的一次性事件放兩週就清掉）。所以產生過的摘要一律存快照，
      打開時先畫快照、背景再更新——離線打得開，且早期症狀不會憑空消失。
   ② **口袋問題在前端合併**。那份清單是裝置本機的（H1 期間刻意不上雲），
      後端不知道它的存在。客觀資料由後端組、主觀問題由前端接上去。
   ③ **不出現任何判定字眼與警示色**。後端 visit_summary.py 守了一遍，
      這裡再守一遍——畫面上加一個紅色驚嘆號，就等於我們在說「這個不正常」。 */
const VISIT_SUMMARY_SNAP_KEY = 'munea.visitSummary.v1';
const VISIT_SUMMARY_PERIOD_KEY = 'munea.visitSummaryPeriod';
const VISIT_SUMMARY_PERIODS = [7, 14, 30, 60];
// 每一筆直接寫「誰說的、哪裡來的」，不用符號加圖例（2026-12-20：醫師要分辨的是可信度，讀字比對圖例快，黑白印也看得懂）
const VISIT_SUMMARY_SOURCE = {
  symptom: () => muneaT('visit.source.said', '本人說的'),
  vital: () => muneaT('visit.source.measured', '在家量的'),
  med: () => muneaT('visit.source.medication', '用藥紀錄'),
};
function vsSourceLine(e) {
  const from = VISIT_SUMMARY_SOURCE[e.kind];
  return [from ? from() : '', e.detail].filter(Boolean).join('・');
}
let _rptPeriod = 0;
let _rptEditing = false;   // 診間閱讀狀態（乾淨）↔ 在家整理狀態（有刪除鍵）

function visitSummaryPeriod() {
  let stored = 0;
  try { stored = parseInt(localStorage.getItem(VISIT_SUMMARY_PERIOD_KEY) || '', 10); } catch (e) {}
  return VISIT_SUMMARY_PERIODS.indexOf(stored) >= 0 ? stored : 14;
}
function setVisitSummaryPeriod(days) {
  if (VISIT_SUMMARY_PERIODS.indexOf(days) < 0) return;
  try { localStorage.setItem(VISIT_SUMMARY_PERIOD_KEY, String(days)); } catch (e) {}
}
function loadVisitSummarySnapshot(days) {
  try {
    const all = JSON.parse(localStorage.getItem(VISIT_SUMMARY_SNAP_KEY) || '{}') || {};
    const snap = all[String(days)];
    return (snap && snap.summary) ? Object.assign({}, snap, { summary: localizeVisitSummary(snap.summary) }) : null;
  } catch (e) { return null; }
}
function saveVisitSummarySnapshot(days, summary) {
  try {
    const all = JSON.parse(localStorage.getItem(VISIT_SUMMARY_SNAP_KEY) || '{}') || {};
    all[String(days)] = { summary, savedAt: new Date().toISOString() };
    localStorage.setItem(VISIT_SUMMARY_SNAP_KEY, JSON.stringify(all));
  } catch (e) {}
}
async function fetchVisitSummary(days) {
  const r = await brainPost('/visit-summary', { periodDays: days });
  if (r && r.ok && r.summary) { saveVisitSummarySnapshot(days, r.summary); return localizeVisitSummary(r.summary); }   // 存原始那份：之後換語言還能重新組句
  return null;
}

/* 主機組好的句子是中文，而且是一整句。這裡改拿主機一起給的純數字，在手機上用介面的語言組
   （2026-12-20：英文、日文介面登入後，手機先組好的那份會被主機回來的中文句子整份換掉；
   PDF 拿整句去切兩欄，英文會切成「Blood｜pressure: latest…」）。畫面、複製的文字、PDF 三處同一種排法。
   舊快照或舊主機沒有純數字：非中文介面改用這支手機自己的量測；手機也沒有才留原句——
   不能因為翻不出來就少給醫生一筆。 */
/* 補充用的括號與冒號：中日文用全形，英文、西文用半形 */
function vsParen(s) { return !s ? '' : (/^(zh|ja)/.test(muneaLocale() || 'zh-TW') ? '（' + s + '）' : ' (' + s + ')'); }
function vsColon() { return /^(zh|ja)/.test(muneaLocale() || 'zh-TW') ? '：' : ': '; }
function usesServerWording() { return (muneaLocale() || 'zh-TW').startsWith('zh'); }
function vsFieldLabel(field) {
  if (field === 'bp') return muneaT('health.bloodPressure', '血壓');
  if (field === 'hr') return muneaT('health.heartRate', '心率');
  if (field === 'spo2') return muneaT('health.bloodOxygen', '血氧');
  return field === 'steps' ? muneaT('health.steps', '步數') : muneaT('health.sleep', '睡眠');
}
function vsFieldValue(field, value) {
  if (field === 'hr') return muneaT('visit.heartValue', '{n} 下', { n: value });
  if (field === 'spo2') return value + '%';
  if (field === 'steps') return Number(value).toLocaleString('en-US');   // 名稱已經是「步數」，後面不再跟一次單位
  if (field === 'sleepHours') return muneaT('status.hoursValue', '{hours} 小時', { hours: value });
  return String(value);
}
// 週摘要「守護提醒」同一個道理：中文介面用主機原句，其他語言用 factData 組句；認不得的種類留原句，不漏掉提醒。
function localizeCareAnomaly(a) {
  const d = a && a.factData;
  if (!d || usesServerWording()) return a || {};
  const call = muneaT('careWeek.suggestCall', '打個電話問候；這是觀察，不是判定。');
  if (d.code === 'lowMoodDays' || d.code === 'lowMoodRecords') {
    const vars = { count: d.count, level: d.level, dates: (d.dates || []).map(rptShortDate).join(muneaListSeparator()) };
    return { suggestion: call, fact: d.code === 'lowMoodDays'
      ? muneaT('careWeek.lowMoodDays', '心情連續 {count} 天在 {level} 級以下（{dates}）。', vars)
      : muneaT('careWeek.lowMoodRecords', '心情連續 {count} 次有紀錄都在 {level} 級以下（{dates}，中間幾天沒有紀錄）。', vars) };
  }
  if (d.code === 'moodBelowUsual') {
    return { suggestion: muneaT('careWeek.suggestCompare', '打個電話問候；這是跟他自己比，不是跟量表比。'), fact: muneaT('careWeek.moodBelowUsual', '最近 3 天心情平均 {recent} 級，比自己前 {days} 天的 {usual} 級低了 {drop} 級。', d) };
  }
  if (d.code === 'noContact' || d.code === 'noCallsAtAll') {
    return { suggestion: muneaT('careWeek.suggestReach', '確認一下人在不在、電話通不通。'), fact: d.code === 'noContact'
      ? muneaT('careWeek.noContact', '最後一次通話是 {last}，已經 {days} 天沒聯絡（設定：{limit} 天提醒）。', { last: rptShortDate(d.last), days: d.days, limit: d.limit })
      : muneaT('careWeek.noCallsAtAll', '這段期間沒有任何通話紀錄（設定：{limit} 天提醒）。', { limit: d.limit }) };
  }
  if (d.code === 'urgentConcern') {
    return { suggestion: muneaT('careWeek.suggestCheck', '打個電話，關心一下現在好不好。'),
      fact: muneaT('careWeek.urgentConcern', '這週通話中有 {count} 次提到需要馬上關心的事。', { count: d.count }) };
  }
  return a;
}
/* 一筆量測＝名稱、數字、一行補充。舊快照存的是整句，就整句當名稱，不硬切。 */
function vsVitalRow(v) {
  return v && typeof v === 'object' ? v : { label: String(v || ''), value: '', detail: '' };
}
function localizeVisitSummary(summary) {
  if (!summary) return summary;
  const usual = e => (e.usual ? muneaT('visit.usualValue', '平常 {value}', { value: vsFieldValue(e.field, e.usual) }) : '');
  const timeline = (summary.timeline || []).map(e => {
    if (e.kind === 'vital' && e.field) return Object.assign({}, e, { text: vsFieldLabel(e.field) + ' ' + vsFieldValue(e.field, e.value), detail: usual(e) });
    if (e.kind === 'med' && e.name) {
      return Object.assign({}, e, {
        text: muneaT('visit.medMissedEvent', '{name} 這段期間漏吃 {missed} 次', { name: e.name, missed: e.missed }),
        detail: muneaT('visit.medScheduledDetail', '共排 {scheduled} 次', { scheduled: e.scheduled }),
      });
    }
    return e;
  });
  if (Array.isArray(summary.vitalFacts)) {
    return Object.assign({}, summary, {
      timeline,
      vitals: summary.vitalFacts.map(f => ({ label: vsFieldLabel(f.field),
        value: vsFieldValue(f.field, f.value) + vsParen(rptShortDate(f.date)), detail: usual(f) })),
      baselineNote: summary.vitalFacts.some(f => f.usual)
        ? muneaT('visit.baselineNote', '「平常」＝他自己最近 {n} 天的數字，不做任何醫學比對', { n: summary.baselineDays || 14 }) : '',
    });
  }
  if (usesServerWording()) return summary;
  const local = summary.from && summary.to ? vsLocalVitals(summary) : [];
  return Object.assign({}, summary, { timeline }, local.length ? { vitals: local, baselineNote: '' } : {});
}

function rptEsc(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function rptShortDate(iso) {
  const m = String(iso || '').match(/^\d{4}-(\d{2})-(\d{2})$/);
  return m ? (parseInt(m[1], 10) + '/' + parseInt(m[2], 10)) : '';
}
/* 紙面要印的姓名（Edward 2026-07-30 拍板「要有」）。
   一張要遞給醫生的紙沒有名字，在診間很可能被拿錯、或跟別人的資料混在一起。

   刻意只取 name（個人資料的「名稱」）：
   · **不退回 nick**——「阿嬤」在診間對比病歷毫無用處，印一個看似有身分卻
     不能比對的名字，比留空更誤導
   · **不退回角色名**——那是 AI 的名字，不是病人的
   · 沒填就整個不印（不留「姓名：」的空欄位，空欄位在文件上看起來像漏填）

   刻意**不印生日、身分證號、地址**。Edward 拍板的是「要有姓名」，不是一整組
   身分資料。這張紙會被影印、被放在診間桌上——多一個識別欄位就多一分外洩代價。
   （若之後要處理同名比對，生日是標準做法，但那是另一個隱私決定。） */
function visitSummaryPatientName() {
  try {
    const p = JSON.parse(localStorage.getItem('munea.personProfile') || '{}') || {};
    const name = String(p.name || '').trim();
    return muneaSafeDisplayText(name, '');
  } catch (e) { return ''; }
}

/* 沒讀到的來源翻成人話。畫面、純文字、PDF 三處共用同一份對照，
   免得同一份摘要在三個地方講出不一樣的缺料清單。 */
function visitPartialNames(partial) {
  const label = {
    vitals: muneaT('visit.partialVitals', '在家量測'),
    medication: muneaT('visit.partialMedication', '用藥紀錄'),
    symptoms: muneaT('visit.partialSymptoms', '聊天中提到的狀況'),
  };
  return (partial || []).map(k => label[k] || k).join(muneaListSeparator());
}

/* ── 本機先組一份（Edward 2026-07-29：「不要顯示整理中」）─────────────
   原本整頁一起等 /visit-summary，等到最慢的那一塊，所以開頁一片空白。
   查過資料在哪：在家量的（munea.healthLog）、吃藥（munea.meds＋munea.medDone）
   本來就在這支手機裡，連日期範圍都能當場算——這三塊根本不必等網路。

   **刻意不在這裡重做時間軸的挑選邏輯。** 哪一筆數值算「有變化」、哪一句
   閒聊算「症狀」，規則長在 engine/visit_summary.py。在前端照抄一份，兩邊
   遲早會走鐘，屆時手機上看到的和印給醫師的 PDF 會是兩份不同的東西——
   這種東西不能有兩個版本。所以時間軸只認伺服器那一份，等它回來；
   等不到就明講等不到，不自己編一份。 */
function vsLocalDateRange(days) {
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86400000);
  const iso = d => d.getFullYear() + '-'
    + String(d.getMonth() + 1).padStart(2, '0') + '-'
    + String(d.getDate()).padStart(2, '0');
  return { from: iso(from), to: iso(to) };
}
const VS_VITAL_FIELDS = [
  { key: 'bp', label: () => muneaT('health.bloodPressure', '血壓') },
  { key: 'hr', label: () => muneaT('health.heartRate', '心跳') },
  { key: 'spo2', label: () => muneaT('health.bloodOxygen', '血氧') },
];
/* 在家量的：只做加總，不做判讀——最近一次的數字＋這段期間量了幾天。
   不比對任何標準值，不說高不說低（醫材紅線）。 */
function vsLocalVitals(range) {
  let log = {};
  try { log = JSON.parse(localStorage.getItem('munea.healthLog') || '{}') || {}; } catch (e) {}
  const days = Object.keys(log).filter(d => d >= range.from && d <= range.to).sort();
  if (!days.length) return [];
  const out = [];
  for (const field of VS_VITAL_FIELDS) {
    let latest = '';
    let count = 0;
    for (const d of days) {
      const row = log[d] || {};
      let value = '';
      if (field.key === 'bp') {
        if (Number.isFinite(row.bpSys) && Number.isFinite(row.bpDia)) value = row.bpSys + '/' + row.bpDia;
      } else if (Number.isFinite(row[field.key])) {
        value = String(row[field.key]);
      }
      if (value) { latest = value; count += 1; }
    }
    if (count) {
      out.push({ label: field.label(), value: vsFieldValue(field.key, latest), detail: muneaT('visit.measuredDays', '量了 {n} 天', { n: count }) });
    }
  }
  return out;
}
/* 藥實際吃了沒：排了幾次、吃了幾次。只給次數不給服藥率——
   百分比讀起來就是評分，評分就是判斷。 */
function vsLocalMedication(range) {
  const meds = (typeof loadMeds === 'function') ? loadMeds() : [];
  if (!meds.length) return [];
  const dayKeys = [];
  for (let d = new Date(range.from + 'T00:00:00'); ; d = new Date(d.getTime() + 86400000)) {
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
      + '-' + String(d.getDate()).padStart(2, '0');
    dayKeys.push(key);
    if (key >= range.to) break;
    if (dayKeys.length > 400) break;   // 保險絲：日期算錯也不要無限迴圈
  }
  const done = {};
  for (const key of dayKeys) {
    try { done[key] = JSON.parse(localStorage.getItem('munea.medDone.' + key) || '{}') || {}; }
    catch (e) { done[key] = {}; }
  }
  const out = [];
  for (const med of meds) {
    const slots = String(med.time || '').split('、').map(s => s.trim()).filter(Boolean);
    if (!slots.length) continue;
    let scheduled = 0;
    let taken = 0;
    for (const key of dayKeys) {
      // 還沒開始、已經結束的日子不算次數
      const planned = window.MuneaMedication ? window.MuneaMedication.slotsFor([med], key).length : slots.length;
      if (!planned) continue;
      for (const slot of slots) {
        scheduled += 1;
        if (done[key][slot + '|' + med.name]) taken += 1;
      }
    }
    if (scheduled) out.push({ name: med.name, scheduled, taken, missed: Math.max(0, scheduled - taken) });
  }
  return out;
}
function buildLocalVisitSummary(days) {
  const range = vsLocalDateRange(days);
  return {
    periodDays: days,
    from: range.from,
    to: range.to,
    timeline: [],
    timelineOmitted: 0,
    vitals: vsLocalVitals(range),
    medication: vsLocalMedication(range),
    baselineNote: '',
    partial: [],
    timelinePending: true,   // 時間軸還沒有：等伺服器，不是「沒事發生」
    fromDevice: true,
  };
}

let _rptAsking = false;   // 正在打新的一題：這時候資料讀回來也不重畫上面這塊，不然打到一半的字會不見
// 下一次看診的日期牌（就診提醒、就診摘要共用）
function visitDateTile(v) {
  const d = new Date(String(v.dateISO || '') + 'T00:00');
  if (Number.isNaN(d.getTime())) return '';
  const f = o => rptEsc(new Intl.DateTimeFormat(muneaLocale(), o).format(d));
  return '<span class="vi-day" aria-hidden="true"><i>' + f({ month: 'short' }) + '</i><b>' + d.getDate() + '</b><i>' + f({ weekday: 'short' }) + '</i></span>';
}
// 今天／明天／幾天後
function visitCountdown(v) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const n = Math.round((new Date(v.dateISO + 'T00:00') - today) / 86400000);
  return n === 0 ? muneaT('common.today', '今天') : n === 1 ? muneaT('common.tomorrow', '明天')
    : muneaT('appointment.inDays', '{count} 天後', { count: n });
}
function visitInfoHtml(v) {
  return visitDateTile(v) + '<div class="vi-info"><b>'
    + rptEsc(muneaSafeDisplayText(v.title, muneaT('visit.defaultTitle', '回診'))) + '</b><span>'
    + rptEsc([_clock12(v.time), visitCountdown(v)].filter(Boolean).join('・')) + '</span></div>';
}
function renderVisitQuestions() {
  const top = document.getElementById('rptTop');
  if (!top || (_rptAsking && document.getElementById('rptAskInput'))) return;
  const questions = (typeof openCareQuestions === 'function') ? openCareQuestions() : [];
  const parts = [];
  const visit = _muneaVisitWithinDays(3650);
  if (visit) parts.push('<div class="visit-item next">' + visitInfoHtml(visit) + '</div>');

  // 想問醫生的擺最上面——醫師最先想知道的是「這個病人今天想幹嘛」。
  // 刪除鍵收在「編輯」後面：在診間把手機遞給醫生時是乾淨的閱讀狀態，
  // 捲頁也不會誤觸，把準備了兩個禮拜的問題刪掉。
  parts.push('<h2 class="set-section vs-sec-act">'
    + rptEsc(muneaT('visit.questionsTitle', '這次想問醫生'))
    + (questions.length
      ? '<button type="button" id="rptEditToggle">' + rptEsc(_rptEditing
        ? muneaT('common.done', '完成') : muneaT('common.edit', '編輯')) + '</button>'
      : '')
    + '</h2>');
  if (questions.length) {
    // 題目用內文字級（長輩在診間拿著手機唸給醫生聽），編號讓他可以直接說「第二題」
    parts.push('<div class="set-list">');
    questions.forEach((q, i) => {
      parts.push('<div class="set-row"><span class="sr-ico">' + (i + 1) + '</span>'
        + '<span class="sr-main">' + rptEsc(muneaSafeDisplayText(q.text, '')) + '</span>'
        + (_rptEditing
          ? '<button class="vs-del" type="button" data-qid="' + rptEsc(q.id) + '" aria-label="'
            + rptEsc(muneaT('visit.deleteQuestionAria', '刪掉這一題')) + '">'
            + rptEsc(muneaT('common.delete', '刪除')) + '</button>'
          : '')
        + '</div>');
    });
    parts.push('</div>');
  } else {
    parts.push('<p class="vs-empty">' + rptEsc(muneaT('visit.questionsEmpty',
      '還沒有記下要問的問題。跟{companion}聊到身體上的疑問時，會幫你記下來。',
      { companion: (typeof cname === 'function' ? cname() : '寧寧') })) + '</p>');
  }
  // 滿了就不給加，並且講明為什麼——不能讓他按了沒反應
  if (questions.length >= CARE_Q_MAX) {
    parts.push('<p class="vs-note">' + rptEsc(muneaT('visit.questionsFullHint',
      '已經記滿 {n} 題了。想再加的話，先刪掉一題。', { n: CARE_Q_MAX })) + '</p>');
  } else if (_rptAsking) {
    parts.push('<form class="vs-ask" id="rptAskForm"><input class="chal-input" id="rptAskInput" maxlength="' + CARE_Q_MAX_LEN
      + '" autocomplete="off" aria-label="' + rptEsc(muneaT('visit.promptQuestion', '想問醫生什麼？')) + '" placeholder="'
      + rptEsc(muneaT('visit.promptQuestion', '想問醫生什麼？')) + '"><button type="submit" class="vs-ask-go">'
      + rptEsc(muneaT('visit.saveQuestion', '記下')) + '</button></form>');
  } else if (!_rptEditing) {
    parts.push('<button class="vs-add" type="button" id="rptAddQ">'
      + rptEsc(muneaT('visit.addQuestion', '＋ 加一題')) + '</button>');
  }
  top.innerHTML = parts.join('');
  const add = document.getElementById('rptAddQ');
  if (add) add.addEventListener('click', () => {
    _rptAsking = true;
    renderVisitQuestions();
    const input = document.getElementById('rptAskInput');
    if (input) input.focus();
  });
  const form = document.getElementById('rptAskForm');
  if (form) form.addEventListener('submit', e => { e.preventDefault(); addCareQuestionManually(); });
  const edit = document.getElementById('rptEditToggle');
  if (edit) edit.addEventListener('click', () => { _rptEditing = !_rptEditing; _rptAsking = false; renderVisitQuestions(); });
  top.querySelectorAll('.vs-del').forEach(btn => btn.addEventListener('click', () => removeCareQuestion(btn.dataset.qid)));
}
function renderVisitSummary(summary) {
  renderVisitQuestions();
  const body = document.getElementById('rptBody');
  if (!body) return;
  const parts = [];
  const sec = key => '<h2 class="set-section">' + rptEsc(key) + '</h2>';

  if (!summary) {
    parts.push(sec(muneaT('visit.timelineTitle', '這段期間發生的事')));
    parts.push('<p class="vs-empty">' + rptEsc(muneaT('visit.restUnavailable',
      '其他資料還沒讀到，等連上網路再看一次。')) + '</p>');
    body.innerHTML = parts.join('');
    return;
  }

  // ② 時間軸：每筆第二行寫來源（醫師要分辨的是可信度，不是嚴重度，所以不用顏色）。
  //    這一塊只認伺服器那一份——前端不自己挑哪筆算「有變化」，兩份規則會走鐘。
  parts.push(sec(muneaT('visit.timelineTitle', '這段期間發生的事')));
  parts.push('<div class="reader-card">');
  if (summary.timeline && summary.timeline.length) {
    summary.timeline.forEach(e => {
      parts.push('<div class="vs-line"><span class="d">' + rptShortDate(e.date) + '</span>'
        + '<span class="q">' + rptEsc(e.text) + '<em>' + rptEsc(vsSourceLine(e)) + '</em></span></div>');
    });
    // 截斷一定要說出來——悄悄少幾筆會讓醫師以為這就是全部
    if (summary.timelineOmitted > 0) {
      parts.push('<p class="vs-note">'
        + rptEsc(muneaT('visit.timelineOmitted', '另有 {n} 筆較早的紀錄沒有列出來。', { n: summary.timelineOmitted }))
        + '</p>');
    }
  } else if (summary.timelinePending) {
    // 還在讀 ≠ 沒事發生。這兩件事講反了，醫師會以為這段期間他都好好的。
    parts.push('<div class="vs-pend">'
      + '<i class="vs-dot"></i>' + rptEsc(muneaT('visit.timelineLoading', '聊天中提到的還在讀…')) + '</div>');
  } else if (summary.timelineFailed) {
    parts.push('<div class="vs-pend">'
      + '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 2l20 20"/><path d="M5.8 5.8A7 7 0 0 0 7 19h11.5c.5 0 1-.1 1.4-.2"/><path d="M21.5 16.4A4.5 4.5 0 0 0 17.5 10h-1.8A7 7 0 0 0 9.2 5.4"/></svg>' + rptEsc(muneaT('visit.timelineOffline', '這次沒連上，聊天中提到的沒有列進來')) + '</div>');
  } else {
    parts.push('<p class="vs-empty">'
      + rptEsc(muneaT('visit.timelineEmpty', '這段期間沒有記錄到特別的變化。')) + '</p>');
  }
  parts.push('</div>');

  if (summary.vitals && summary.vitals.length) {
    parts.push(sec(muneaT('visit.vitalsTitle', '在家量的')));
    parts.push('<div class="set-list">');
    summary.vitals.map(vsVitalRow).forEach(v => {
      parts.push('<div class="set-row"><span class="sr-main">' + rptEsc(v.label)
        + (v.detail ? '<small>' + rptEsc(v.detail) + '</small>' : '') + '</span>'
        + (v.value ? '<span class="sr-on">' + rptEsc(v.value) + '</span>' : '') + '</div>');
    });
    parts.push('</div>');
    if (summary.baselineNote) parts.push('<p class="vs-note">' + rptEsc(summary.baselineNote) + '</p>');
  }

  if (summary.medication && summary.medication.length) {
    parts.push(sec(muneaT('visit.medTitle', '藥實際吃了沒')));
    parts.push('<div class="set-list">');
    summary.medication.forEach(m => {
      parts.push('<div class="set-row"><span class="sr-main">' + rptEsc(m.name)
        + (m.missed ? '<small>' + rptEsc(muneaT('visit.medMissed', '其中 {n} 次沒吃', { n: m.missed })) + '</small>' : '')
        + '</span><span class="sr-on">'
        + rptEsc(muneaT('visit.medCounts', '排 {scheduled} 次 · 吃了 {taken} 次',
          { scheduled: m.scheduled, taken: m.taken })) + '</span></div>');
    });
    parts.push('</div>');
  }

  // 部分資料沒讀到要講——一份少了血壓的摘要看起來就像「他都沒量」
  if (summary.partial && summary.partial.length) {
    parts.push('<p class="vs-note">'
      + rptEsc(muneaT('visit.partialNote', '{names}這次沒有讀到，這一頁不是完整的。連上網路後再開一次。',
        { names: visitPartialNames(summary.partial) })) + '</p>');
  }

  body.innerHTML = parts.join('');
}

/* 長輩自己加一題。刻意**沒有**「子女代為新增」的入口——
   沐寧要降低子女的負擔，不是給子女一個做整理工的工具（Edward 2026-07-28）。 */
function addCareQuestionManually() {
  const open = openCareQuestions();
  if (open.length >= CARE_Q_MAX) {
    toast(muneaT('visit.questionsFull', '已經記滿 {n} 題了，先刪掉一題再加', { n: CARE_Q_MAX }));
    return;
  }
  const input = document.getElementById('rptAskInput');
  const text = String((input && input.value) || '').trim().slice(0, CARE_Q_MAX_LEN);
  if (!text) { _rptAsking = false; if (input) input.remove(); renderVisitQuestions(); return; }   // 沒打字就按＝收回去
  if (!muneaIsCleanSpeechText(text)) { toast(muneaT('visit.questionUnclear', '這句我看不懂，換個說法再試一次')); return; }
  const arr = loadCareQuestions();
  const norm = text.replace(/\s+/g, '');
  if (arr.some(q => !q.askedAt && String(q.text || '').replace(/\s+/g, '') === norm)) {
    toast(muneaT('visit.questionDuplicate', '這題已經在清單裡了')); return;
  }
  arr.push({ id: 'q_' + Date.now().toString(36) + secureRandomHex(2), text, createdAt: new Date().toISOString(), askedAt: '' });
  if (!saveCareQuestions(arr)) { toast(muneaT('visit.questionSaveFailed', '沒存起來，請再試一次')); return; }
  try { trackProductEvent('care_question_added', { questionCount: openCareQuestions().length, textLength: text.length, via: 'manual' }); } catch (e) {}
  _rptAsking = false;
  if (input) input.remove();
  renderVisitQuestions();
  try { if (window.MuneaNotify) window.MuneaNotify.sync(); } catch (e) {}
}
function removeCareQuestion(id) {
  if (!id) return;
  const arr = loadCareQuestions().filter(q => String(q.id) !== String(id));
  saveCareQuestions(arr);
  try { trackProductEvent('care_question_removed', { questionCount: openCareQuestions().length }); } catch (e) {}
  if (!openCareQuestions().length) _rptEditing = false;
  renderVisitQuestions();
  try { if (window.MuneaNotify) window.MuneaNotify.sync(); } catch (e) {}
}

/* 看診日過了，問題自動歸檔（Edward 2026-07-29：拿掉「看完醫生了」那顆按鈕，
   因為這一頁是歷史資料、不是待辦事項，不該要求他按「完成」）。

   歸檔＝標記 askedAt，**不刪除**。理由跟原本那顆按鈕一樣：他問過什麼是病史
   的一部分，只是不要再拿舊問題提醒他。判定用「問題建立時間早於某一次已過的
   就診」——早於那次看診才算問過了；看完診之後才記的，是要問下一次的。 */
/* 只留 60 天（Edward 2026-07-29：「最多就是儲存60天」）。
   60 天正好是天數選項的上限——超過那個範圍的紀錄，這一頁再也顯示不到，
   留著只是佔手機空間。問過的問題也一樣：歸檔是為了下次不再提醒他，
   不是要永久保存一份健康疑問清單在裝置上。 */
const VISIT_DATA_RETENTION_DAYS = 60;
function pruneVisitSummaryData() {
  const cutoff = Date.now() - VISIT_DATA_RETENTION_DAYS * 86400000;
  // ① 問過的問題：超過 60 天就清掉。**還沒問的一律留著**——
  //    他可能兩個月前就想問了，還沒輪到看診，那不是過期資料。
  try {
    const arr = loadCareQuestions();
    const kept = arr.filter(q => {
      if (!q || !q.askedAt) return true;
      const asked = Date.parse(q.askedAt);
      return !Number.isFinite(asked) || asked > cutoff;
    });
    if (kept.length !== arr.length) saveCareQuestions(kept);
  } catch (e) {}
  // ② 摘要快照：存太久的那份跟現況早就對不上，留著反而可能拿舊的給醫生看
  try {
    const all = JSON.parse(localStorage.getItem(VISIT_SUMMARY_SNAP_KEY) || '{}') || {};
    let changed = false;
    for (const key of Object.keys(all)) {
      const savedAt = Date.parse((all[key] || {}).savedAt || '');
      if (!Number.isFinite(savedAt) || savedAt <= cutoff) { delete all[key]; changed = true; }
    }
    if (changed) localStorage.setItem(VISIT_SUMMARY_SNAP_KEY, JSON.stringify(all));
  } catch (e) {}
}

function autoArchiveCareQuestions() {
  let visits = [];
  try { visits = JSON.parse(localStorage.getItem('munea.visits') || '[]') || []; } catch (e) {}
  if (!Array.isArray(visits) || !visits.length) return 0;
  const now = Date.now();
  let lastPassed = 0;
  for (const v of visits) {
    if (!v || !v.dateISO) continue;
    const at = new Date(v.dateISO + 'T' + (v.time || '09:00')).getTime();
    if (Number.isFinite(at) && at <= now && at > lastPassed) lastPassed = at;
  }
  if (!lastPassed) return 0;
  const arr = loadCareQuestions();
  const stamp = new Date(lastPassed).toISOString();
  let n = 0;
  arr.forEach(q => {
    if (q.askedAt) return;
    const created = Date.parse(q.createdAt || '');
    if (Number.isFinite(created) && created <= lastPassed) { q.askedAt = stamp; n += 1; }
  });
  if (n) {
    saveCareQuestions(arr);
    try { trackProductEvent('care_questions_auto_archived', { archivedCount: n }); } catch (e) {}
    try { if (window.MuneaNotify) window.MuneaNotify.sync(); } catch (e) {}
  }
  return n;
}

let _rptLastSummary = null;
async function openVisitSummary(source) {
  const page = document.getElementById('reportModal');
  if (!page) return;
  _rptEditing = false;   // 每次打開都回到閱讀狀態
  _rptAsking = false;
  { const top = document.getElementById('rptTop'); if (top) top.innerHTML = ''; }
  autoArchiveCareQuestions();
  pruneVisitSummaryData();
  _rptPeriod = visitSummaryPeriod();
  syncVisitSummaryTabs();
  page.classList.add('show');
  page.setAttribute('aria-hidden', 'false');
  try { trackProductEvent('visit_summary_opened', { periodDays: _rptPeriod, source: source || 'unknown' }); } catch (e) {}
  await loadVisitSummaryInto(_rptPeriod);
}
function closeVisitSummary() {
  const page = document.getElementById('reportModal');
  if (!page) return;
  page.classList.remove('show');
  page.setAttribute('aria-hidden', 'true');
}

/* 開頁順序（Edward 2026-07-29：「不要顯示整理中」）：
     1. 本機資料先畫——在家量的、吃藥、要問的問題都在這支手機裡，開頁就有東西
     2. 有上次的快照就用快照（診間離線時，時間軸也還在）
     3. 伺服器回來就換成完整那一份
   日期範圍當場算，不必等任何人。 */
async function loadVisitSummaryInto(days) {
  const line = document.getElementById('rptPeriodLine');
  const coverage = s => muneaT('visit.coverage', '涵蓋 {from} – {to}',
    { from: rptShortDate(s.from), to: rptShortDate(s.to) });

  const local = buildLocalVisitSummary(days);
  const snap = loadVisitSummarySnapshot(days);
  // 快照有完整時間軸，比本機這份多；但本機的數字是此刻最新的，所以疊上去。
  _rptLastSummary = snap && snap.summary
    ? Object.assign({}, snap.summary, {
        vitals: local.vitals.length ? local.vitals : snap.summary.vitals,
        baselineNote: local.vitals.length ? '' : snap.summary.baselineNote,   // 手機自己那份沒有「平常」，不留一句對不上的註腳
        medication: local.medication.length ? local.medication : snap.summary.medication,
        timelinePending: true,
      })
    : local;
  renderVisitSummary(_rptLastSummary);
  if (line) line.textContent = coverage(_rptLastSummary);

  const fresh = await fetchVisitSummary(days);
  if (fresh) {
    _rptLastSummary = fresh;
    renderVisitSummary(fresh);
    if (line) line.textContent = coverage(fresh);
    return;
  }
  // 連不上：本機那幾塊照樣留著給醫生看，但時間軸要明講是缺的，不能裝成「沒事發生」
  _rptLastSummary = Object.assign({}, _rptLastSummary, {
    timelinePending: false,
    timelineFailed: !(_rptLastSummary.timeline && _rptLastSummary.timeline.length),
  });
  renderVisitSummary(_rptLastSummary);
}
function syncVisitSummaryTabs() {
  document.querySelectorAll('#rptPeriodTabs .seg-btn').forEach(b => {
    b.classList.toggle('on', parseInt(b.dataset.days, 10) === _rptPeriod);
  });
}
window.__muneaOpenVisitSummary = openVisitSummary;

/* 摘要轉純文字——分享給家人、複製，也是 PDF 失敗時的退路。
   一樣只搬事實，不加任何一句解讀。 */
function visitSummaryAsText(summary) {
  const companion = (typeof cname === 'function' ? cname() : muneaT('app.shortName', '沐寧'));
  const footer = muneaT('visit.footer', '{companion}整理 · 家屬提供的紀錄，非醫療診斷', { companion });
  const patientName = visitSummaryPatientName();
  // 純文字版跟 PDF 是同一份摘要，姓名要一致——不然兩份給出去的東西身分不同
  const lines = [muneaT('visit.summaryTitle', '就診摘要') + (patientName ? ' · ' + patientName : '')];
  if (summary) lines.push(muneaT('visit.coverage', '涵蓋 {from} – {to}', { from: summary.from, to: summary.to }));
  const qs = (typeof openCareQuestions === 'function') ? openCareQuestions() : [];
  if (qs.length) {
    lines.push('', '【' + muneaT('visit.questionsTitle', '這次想問醫生') + '】');
    qs.forEach((q, i) => lines.push((i + 1) + '. ' + muneaSafeDisplayText(q.text, '')));
  }
  if (summary && summary.timeline && summary.timeline.length) {
    lines.push('', '【' + muneaT('visit.timelineTitle', '這段期間發生的事') + '】');
    summary.timeline.forEach(e => {
      lines.push(rptShortDate(e.date) + ' ' + e.text + vsParen(vsSourceLine(e)));
    });
    if (summary.timelineOmitted > 0) {
      lines.push(muneaT('visit.timelineOmitted', '另有 {n} 筆較早的紀錄沒有列出來。', { n: summary.timelineOmitted }));
    }
  }
  if (summary && summary.vitals && summary.vitals.length) {
    lines.push('', '【' + muneaT('visit.vitalsTitle', '在家量的') + '】');
    summary.vitals.map(vsVitalRow).forEach(v => lines.push(v.label + (v.value ? vsColon() + v.value : '') + (v.detail ? ' · ' + v.detail : '')));
    if (summary.baselineNote) lines.push(summary.baselineNote);
  }
  if (summary && summary.medication && summary.medication.length) {
    lines.push('', '【' + muneaT('visit.medTitle', '藥實際吃了沒') + '】');
    summary.medication.forEach(m => lines.push(m.name + vsColon()
      + muneaT('visit.medCounts', '排 {scheduled} 次 · 吃了 {taken} 次', { scheduled: m.scheduled, taken: m.taken })
      + (m.missed ? '　' + muneaT('visit.medMissed', '其中 {n} 次沒吃', { n: m.missed }) : '')));
  }
  if (summary && summary.partial && summary.partial.length) {
    lines.push('', muneaT('visit.partialNotePrint', '{names}這次沒有讀到，這一頁不是完整的。',
      { names: visitPartialNames(summary.partial) }));
  }
  lines.push('', footer);
  return lines.join('\n');
}

/* 摘要 → 一份自成一體的 A4 HTML，餵給原生外掛轉 PDF。
   為什麼要另外組一份、不直接印畫面：摘要面板是可滾動的子頁，直接印會拿到
   App 的殼＋被裁掉的捲動內容。這份只有摘要本身，版面完全可控、每一份長一樣。
   樣式全部行內寫死：離屏 webview 載入時 baseURL 是 nil，外部 CSS／字型根本不會被載到。

   ── 這一頁的設計前提（決定了下面每一個選擇）───────────────────
   ① 醫生大約 60 秒看完 → 可掃讀優先於好看。標題列、區塊標、數字對齊
      都是為了「眼睛一路往下不用回頭」。
   ② **診所印表機常常是黑白的** → 層級必須在灰階下就成立。顏色只作點綴，
      任何意義都同時由字重／級數／線條承載，不單靠顏色。
   ③ 不得有警示色（醫材紅線）——沒有紅、沒有橘、沒有底色分級。
      時間軸三種來源用「形狀」區分，因為醫師要分辨的是可信度不是嚴重度。
   ④ 字型吃系統：標題用襯線（沐寧頁面大標本來就是襯線，紙面也才有文件的重量），
      內文用系統無襯線。數字一律 tabular-nums 才對得齊。
   ⑤ 可能超過一頁（60 天資料多），所以每個區塊都不准被切開。 */
function visitSummaryAsHTML(summary) {
  const qs = (typeof openCareQuestions === 'function') ? openCareQuestions() : [];
  const companion = (typeof cname === 'function' ? cname() : muneaT('app.shortName', '沐寧'));
  const period = summary
    ? muneaT('visit.coverage', '涵蓋 {from} – {to}', { from: summary.from, to: summary.to })
    : '';
  const sec = label => '<h2>' + rptEsc(label) + '</h2>';
  const rows = [];

  // 抬頭走「信紙」結構：上面一行品牌，下面一行文件標題。
  //
  // Edward 2026-07-30 指正兩次：先是「報告沒有品牌 Logo 與名稱」，
  // 然後是「Logo 與 Logo 字不是有圖嗎？不要自己自創，要符合品牌設計規範」。
  // 我第一版整個省掉品牌（判斷錯了），第二版自己用向量重畫一個水滴（更錯——
  // 品牌標記不是可以自由發揮的東西）。這一版用**真的資產**與**官網的鎖定式**。
  //
  // 標記：web/src/visit-summary-logo.js（現行 App Icon 的透明圓角版 base64）。
  //   為什麼內嵌：ExportPlugin.swift 用 baseURL: nil 載這份 HTML，相對路徑會破圖。
  // 文字標：照官網 app-site/warm.css 的 .logo 鎖定式原樣搬過來——
  //   Poppins 700、字距 -.025em、「Mu」墨色 +「nea」主色、「沐寧」.78em 左距 .41em。
  //   這不是我挑的排版，是既有規範，所以照抄不改。
  //
  // 分兩行而不是塞進標題列，是因為醫生要先知道「這是什麼文件」——
  // 品牌是出處（安靜地放在信紙頭），標題才是主角。
  const brandLogo = (typeof window !== 'undefined' && window.MUNEA_VISIT_SUMMARY_LOGO) || '';
  // 文字標的字體：Poppins 700 只子集化 "Munea" 五個字母（0.8KB）。
  // 官網是從 Google CDN 載 Poppins，但這份 HTML 走 baseURL: nil 的離屏 webview，
  // 載不到任何外部資源——不內嵌的話字形會退回系統無襯線，文字標就不是品牌了
  // （Edward 2026-07-30：「Munea 的字粗字體也有問題」，根因就是這個）。
  const brandFont = (typeof window !== 'undefined' && window.MUNEA_VISIT_SUMMARY_WORDMARK_FONT) || '';
  const patientName = visitSummaryPatientName();
  rows.push('<header>'
    + '<div class="logo">'
    // 圖載不到時只是少一個標記，文字標照樣在——紙上不會出現破圖，也不會沒有出處
    +   (brandLogo ? '<img class="logo-mark" src="' + brandLogo + '" alt="" />' : '')
    +   '<span class="logo-word">Mu<b>nea</b><span class="logo-zh">沐寧</span></span>'
    + '</div>'
    + '<div class="title"><h1>' + rptEsc(muneaT('visit.summaryTitle', '就診摘要')) + '</h1>'
    // 姓名跟標題同一條基線：醫生拿起這張紙，先確認「這是誰的」再讀內容。
    // 沒填就整個不印——不留空欄位（文件上的空欄位看起來像漏填）。
    +   (patientName
      ? '<span class="patient">' + rptEsc(patientName) + '</span>'
      : '')
    +   '<span class="period">' + rptEsc(period) + '</span></div>'
    + '</header>');

  // ① 想問醫生＝這張紙存在的理由，所以是唯一有底色、字也最大的一塊
  if (qs.length) {
    rows.push('<section class="ask">' + sec(muneaT('visit.questionsTitle', '這次想問醫生')) + '<ul>');
    // 編號自己畫：::marker 的 color 在各家排版引擎支援不一致，
    // 用 span 才保證印出來是主色、而且對得齊
    qs.forEach((q, i) => rows.push('<li><span class="n">' + (i + 1) + '</span>'
      + rptEsc(muneaSafeDisplayText(q.text, '')) + '</li>'));
    rows.push('</ul></section>');
  }

  // ② 時間軸
  if (summary && summary.timeline && summary.timeline.length) {
    rows.push('<section>' + sec(muneaT('visit.timelineTitle', '這段期間發生的事')) + '<table class="tl">');
    summary.timeline.forEach(e => {
      rows.push('<tr><td class="d">' + rptEsc(rptShortDate(e.date)) + '</td>'
        + '<td>' + rptEsc(e.text) + '<span class="det">' + rptEsc(vsSourceLine(e)) + '</span></td></tr>');
    });
    rows.push('</table>');
    // 截斷一定要說出來——悄悄少幾筆會讓醫師以為這就是全部
    if (summary.timelineOmitted > 0) {
      rows.push('<p class="note">'
        + rptEsc(muneaT('visit.timelineOmitted', '另有 {n} 筆較早的紀錄沒有列出來。', { n: summary.timelineOmitted }))
        + '</p>');
    }
    rows.push('</section>');
  }

  // ③④ 在家量的 ＋ 藥實際吃了沒：**併排兩欄**。
  //     兩邊都是短清單，各佔一整列的話 A4 的寬度整片浪費，而且醫生的視線要
  //     橫跨整頁才讀到一個數字。併排之後兩塊都在視線範圍內，一眼看完。
  //     只有一邊有資料時自動吃滿整列。
  const hasVitals = !!(summary && summary.vitals && summary.vitals.length);
  const hasMeds = !!(summary && summary.medication && summary.medication.length);
  if (hasVitals || hasMeds) {
    rows.push('<div class="cols">');
    if (hasVitals) {
      rows.push('<section>' + sec(muneaT('visit.vitalsTitle', '在家量的')) + '<table class="kv">');
      summary.vitals.map(vsVitalRow).forEach(v => {
        rows.push(v.value
          ? '<tr><th>' + rptEsc(v.label) + '</th><td>' + rptEsc(v.value) + (v.detail ? '<span class="det">' + rptEsc(v.detail) + '</span>' : '') + '</td></tr>'
          : '<tr><td colspan="2" style="text-align:left">' + rptEsc(v.label) + '</td></tr>');
      });
      rows.push('</table>');
      if (summary.baselineNote) rows.push('<p class="note">' + rptEsc(summary.baselineNote) + '</p>');
      rows.push('</section>');
    }
    if (hasMeds) {
      // 只給次數不給服藥率——百分比讀起來就是評分，評分就是判斷
      rows.push('<section>' + sec(muneaT('visit.medTitle', '藥實際吃了沒')) + '<table class="kv">');
      summary.medication.forEach(m => {
        rows.push('<tr><th>' + rptEsc(m.name) + '</th><td>'
          + rptEsc(muneaT('visit.medCounts', '排 {scheduled} 次 · 吃了 {taken} 次',
            { scheduled: m.scheduled, taken: m.taken }))
          + (m.missed
            ? '<span class="det">' + rptEsc(muneaT('visit.medMissed', '其中 {n} 次沒吃', { n: m.missed })) + '</span>'
            : '')
          + '</td></tr>');
      });
      rows.push('</table></section>');
    }
    rows.push('</div>');
  }

  // 缺料要講——一份少了血壓的摘要看起來就像「他都沒量」
  if (summary && summary.partial && summary.partial.length) {
    rows.push('<p class="note incomplete">'
      + rptEsc(muneaT('visit.partialNotePrint', '{names}這次沒有讀到，這一頁不是完整的。',
        { names: visitPartialNames(summary.partial) })) + '</p>');
  }

  // 頁尾也帶品牌名——這張紙被影印、抬頭被裁掉的時候，出處還在。
  // 品牌名是專有名詞，不進 i18n 目錄（不該被翻譯），所以另外接在前面。
  rows.push('<footer><b>沐寧 Munea</b> · '
    + rptEsc(muneaT('visit.footer', '{companion}整理 · 家屬提供的紀錄，非醫療診斷', { companion }))
    + '</footer>');

  // lang 跟著 App 語系走：離屏 webview 的斷行與字型選擇吃這個屬性，
  // 寫死 zh-Hant 會讓日文那份用中文字形排版。
  const lang = muneaLocale() === 'zh-TW' ? 'zh-Hant' : muneaLocale();
  return '<!doctype html><html lang="' + rptEsc(lang) + '"><head><meta charset="utf-8">'
    + '<style>'
    // 取自 web/src/styles.css 的 :root（Edward 2026-07-03 定色），紙面只用其中最低限度的幾個
    // 取自 web/src/styles.css 的 :root（Edward 2026-07-03 定色），紙面只用其中最低限度的幾個
    // 定色照 docs/產品設計期待-對齊憲章.md，Edward 2026-07-30 拍板補充：
    // **主企業色是薄荷綠，不是深綠**；深綠依規範只准做文字強調。
    // 所以這裡不叫 --teal（那個名字會讓後人以為品牌主色是深綠），
    // 改用兩個講清楚用途的名字：
    //   --mint-deep   #2E8A83  薄荷綠的深階 → **線條與來源符號**，不當內文色
    //   --logo-orange #F4A261  Logo 上那顆橘（Edward 7/30 拍板）→ 只給品牌相關
    //
    // 為什麼區塊標回墨色、不用薄荷綠深階：實測 #2E8A83 對白紙是 4.13:1，
    // 而區塊標是 9.5pt 粗體——WCAG 的「大字」要 ≥11.5pt 粗體才算，所以這個
    // 組合沒過 AA（4.5:1）。憲章那條「不准淡色字配淡色底」就是在講這件事。
    // 憲章原文是「文字只用白／石墨黑」，所以文字回石墨黑（11.6:1），
    // 品牌與層級靠「線條＋字重＋級數」承載——這一頁本來就要求層級在灰階下
    // 也成立，那顏色對標題就只是裝飾，裝飾不該犧牲可讀性。
    //
    // 文字標的「nea」是例外，仍用薄荷綠深階：那是品牌鎖定式的一部分，
    // WCAG 對 logotype 明文豁免對比要求（1.4.3 例外條款），而且官網用的是
    // 更淡的 #3AA8A0——紙面已經加深一階了。
    + ':root{--ink:#3A352E;--muted:#5A6963;--mint-deep:#2E8A83;'
    +   '--logo-orange:#F4A261;--mint:#E8F2EE;--line:#D9D3C7}'
    // 內嵌字體要排在最前面，@font-face 必須先宣告才輪得到後面的 font-family
    + (brandFont
      ? '@font-face{font-family:"Munea Wordmark";src:url(' + brandFont + ') format("woff2");'
        + 'font-weight:700;font-style:normal;font-display:block}'
      : '')
    + '@page{size:A4;margin:15mm 14mm 12mm}'
    + '*{box-sizing:border-box}'
    // 底色要印得出來（WKWebView.createPDF 吃這個屬性），否則問題區塊會變全白
    + 'html{-webkit-print-color-adjust:exact;print-color-adjust:exact}'
    + 'body{margin:0;color:var(--ink);font-size:10.5pt;line-height:1.6;'
    +   'font-family:-apple-system,"PingFang TC","Hiragino Sans","Heiti TC",sans-serif;'
    +   'font-variant-numeric:tabular-nums}'

    // 抬頭：標題與期間同基線，下面一條 1.5pt 實線＝這一頁唯一的品牌動作
    + 'header{border-bottom:1.5pt solid var(--mint-deep);padding-bottom:5pt}'
    // 信紙頭：標記與品牌名，級數刻意壓小——出處不該跟文件標題爭
    // 品牌鎖定式：比例照官網 .logo（標記 30px 對字級 22px、間距 11px），
    // 換算成紙面級數後等比縮小。字型 Poppins 在離屏 webview 載不到，
    // 退回系統無襯線——字重與字距照規範，形不走樣。
    + '.logo{display:flex;align-items:center;gap:.5em;margin-bottom:3pt;'
    +   'font-family:"Munea Wordmark",Poppins,-apple-system,"PingFang TC",sans-serif;'
    +   'font-weight:700;font-size:10.5pt;letter-spacing:-.025em;color:var(--ink)}'
    + '.logo-mark{width:14.3pt;height:14.3pt;flex:none;object-fit:contain}'
    + '.logo-word{line-height:1;white-space:nowrap}'
    + '.logo-word b{color:var(--mint-deep);font-weight:700}'
    + '.logo-zh{font-family:"Noto Sans TC","PingFang TC",sans-serif;font-size:.78em;'
    +   'font-weight:700;letter-spacing:.04em;margin-left:.41em}'
    + '.title{display:flex;align-items:baseline;justify-content:space-between;gap:12pt}'
    + 'h1{font-size:18pt;font-weight:700;'
    +   'margin:0;line-height:1.2}'
    // 姓名比期間顯眼（它是身分不是註記），但比標題小——標題仍是文件主角。
    // margin-right:auto 把期間推到最右，姓名留在標題旁邊。
    + '.patient{font-size:11pt;font-weight:700;color:var(--ink);white-space:nowrap;'
    +   'margin-right:auto;padding-bottom:1pt}'
    + '.period{font-size:9pt;color:var(--muted);white-space:nowrap}'

    // 區塊標：不用 uppercase（對中文完全無效），字距只給極小值——
    // 中文被拉開字距看起來是排錯不是設計。層級靠「字重＋主色＋下方細線」建立，
    // 這三者在黑白印表機下也還在（線與字重不吃顏色）。
    + 'section{margin-top:12pt;page-break-inside:avoid;break-inside:avoid}'
    + 'h2{font-size:9.5pt;font-weight:700;letter-spacing:.02em;color:var(--ink);'
    +   'margin:0 0 4pt;padding-bottom:2pt;border-bottom:.5pt solid var(--line)}'

    // ① 想問醫生：唯一有底色、字最大的一塊（這張紙存在的理由）
    + '.ask{background:var(--mint);border-radius:2pt;padding:9pt 11pt 10pt;margin-top:10pt}'
    + '.ask h2{border-bottom-color:rgba(35,108,102,.28);margin-bottom:5pt}'
    + '.ask ul{margin:0;padding:0;list-style:none}'
    + '.ask li{position:relative;padding-left:18pt;font-size:11.5pt;line-height:1.5;margin:4pt 0}'
    + '.ask .n{position:absolute;left:0;top:0;width:13pt;text-align:right;'
    +   'font-weight:700;color:var(--ink)}'

    // 表格：只用細橫線，不用外框不用斑馬紋——紙上格線越少越好讀
    + 'table{width:100%;border-collapse:collapse}'
    + 'th,td{padding:3.5pt 0;vertical-align:baseline;border-bottom:.5pt solid var(--line);text-align:left}'
    + 'tr:last-child th,tr:last-child td{border-bottom:0}'
    + '.tl .d{width:34pt;color:var(--muted);font-size:9pt;white-space:nowrap}'
    + '.det{display:block;font-size:8.5pt;font-weight:400;color:var(--muted);margin-top:1pt}'

    // 在家量的／藥：併排兩欄，數值緊跟在項目後面不貼頁緣
    + '.cols{display:flex;gap:22pt;align-items:flex-start;'
    +   'page-break-inside:avoid;break-inside:avoid}'
    + '.cols>section{flex:1;min-width:0;margin-top:12pt}'
    + '.kv th{font-weight:400;color:var(--muted);white-space:nowrap;padding-right:10pt}'
    + '.kv td{text-align:right;font-weight:600}'

    + '.note{font-size:8.5pt;color:var(--muted);margin:4pt 0 0;line-height:1.5}'
    // 缺料那句要看得見（但不用警示色——一條左側細線就夠）
    + '.incomplete{margin-top:11pt;padding-left:7pt;border-left:2pt solid var(--line)}'

    + 'footer{margin-top:18pt;padding-top:5pt;border-top:.5pt solid var(--line);'
    +   'font-size:8.5pt;color:var(--muted);text-align:center}'
    + 'footer b{color:var(--mint-deep);font-weight:700}'
    + '</style></head><body>' + rows.join('') + '</body></html>';
}

/* 原生匯出外掛（ios/App/App/ExportPlugin.swift）。沒有就回 null，呼叫端自己退回文字分享。 */
function muneaExportPlugin() {
  return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Export) || null;
}
/* 安卓的存檔與分享（android/.../SaveFilePlugin.java）。沒有就回 null。 */
function muneaSaveFilePlugin() {
  return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.MuneaSaveFile) || null;
}
async function exportVisitSummaryPdf(summary) {
  const plugin = muneaExportPlugin();
  if (!plugin || typeof plugin.sharePdf !== 'function') return { ok: false, error: 'plugin_unavailable' };
  try {
    const stamp = summary && summary.to ? String(summary.to) : '';
    const r = await plugin.sharePdf({
      html: visitSummaryAsHTML(summary),
      filename: muneaT('visit.exportFilename', '就診摘要') + (stamp ? '-' + stamp : ''),
    });
    return { ok: true, completed: !!(r && r.completed) };
  } catch (e) {
    return { ok: false, error: (e && (e.code || e.message)) || 'export_failed' };
  }
}


// 有天數的療程是不是今天以前就開始了（開始日由 medication.js 第一次排到它時記下）
function medCourseStarted(med) {
  if (!/\d/.test(med.days || '')) return false;
  let starts = {};
  try { starts = JSON.parse(localStorage.getItem('munea.medStartDates.v1') || '{}') || {}; } catch (e) {}
  const start = starts[med.id + '|' + (med.time || '')];
  return !!start && start < _todayISO();
}
// 有天數的藥，今天該吃的時間都過了就從明天算起：晚上才說「吃一次中午的藥」，從今天算就一次都不會響。
function startMedCourse(med, now = new Date()) {
  const schedule = window.MuneaMedicationScheduleI18n;
  if (!schedule || med.startDate) return;   // 長期的也算：晚上八點才加的「早餐」，今天不能被算成漏一次
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const due = medScheduleTimes(med).map(slot => careClockMinutes(slot.time)).filter(minutes => minutes !== null);
  if (!due.length || due.some(minutes => minutes > nowMin)) return;
  try {
    const starts = JSON.parse(localStorage.getItem('munea.medStartDates.v1') || '{}') || {};
    starts[med.id + '|' + med.time] = careDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
    localStorage.setItem('munea.medStartDates.v1', JSON.stringify(starts));
  } catch (e) {}
}
async function aiAddMedReminder(a) {
  const rawName = String((a && a.name) || '').trim();
  const name = (rawName && muneaIsCleanDisplayText(rawName)) ? rawName : '';
  const asked = (a && Array.isArray(a.times)) ? a.times : [];
  const times = asked.map(medClock);
  if (times.includes('')) return { ok: false, error: 'medication_time_unclear' };   // 有一個時間看不懂就整筆不存，不要少存一次
  let slots = (a && Array.isArray(a.slots))
    ? a.slots.map(canonicalMedicationSlot).filter(Boolean)
    : [];
  slots = [...new Set(slots.concat(times))];
  if (!name || !slots.length) return { ok: false, error: 'medication_name_or_slots_required' };
  const shared = window.MuneaMedicationScheduleI18n;
  const days = shared && shared.spokenDuration ? shared.spokenDuration(a && a.days) : canonicalMedicationDuration(a && a.days);
  if (!days) return { ok: false, error: 'medication_days_unclear' };
  const now = new Date();
  const today = careDayKey(now);
  const from = String((a && a.startDate) || '').trim();
  if (from && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || careDayKey(new Date(from + 'T12:00:00')) !== from || from < today
    || from > careDayKey(new Date(now.getFullYear() + 1, now.getMonth(), now.getDate())))) return { ok: false, error: 'medication_start_date_unclear' };
  const saved = medTimesToSave(slots).map(time => addMedReminder(Object.assign(
    { name, time, days, by: '', photo: '' },
    from > today ? { startDate: from } : {},
  )));
  if (saved.some(item => !item)) return { ok: false, error: 'local_write_failed' };
  // 主機只等 8 秒：已經存在手機上了，網路慢就先回報，雲端那份待送清單會補
  let cloud = [];
  try {
    cloud = await Promise.race([
      Promise.all(saved.map(({ med, again }) => syncMedicationReminder(med, again).catch(() => null))),
      new Promise(resolve => setTimeout(resolve, 5000, [])),
    ]);
  } catch (e) {}
  try { if (typeof updateMedCount === 'function') updateMedCount(); } catch (e) {}
  try { if (typeof renderMedList === 'function') renderMedList(); } catch (e) {}
  try { if (window.MuneaNotify) window.MuneaNotify.sync(); } catch (e) {}
  return {
    ok: true, name, slots, reminderId: saved[0].med.id,
    // 她照這個唸回去：實際存成幾點、第一次是哪天幾點
    saved: saved.flatMap(({ med }) => medScheduleTimes(med).map(slot => ({ slot: slot.label, time: slot.time, first: medFirstDue(med, slot, now), days: med.days }))),
    persistence: cloud.length && cloud.every(item => item && item.ok) ? 'cloud' : 'device',
  };
}
// 三餐睡前的收成一筆，自己選的時間一個一筆（舊版 App 一筆只能對到一個餐別）
function medTimesToSave(slots) {
  const own = slots.filter(medClock), meals = slots.filter(slot => !medClock(slot));
  return (meals.length ? [meals.join('、')] : []).concat(own);
}
// 第一次會響的日子與時間
function medFirstDue(med, slot, now = new Date()) {
  if (!window.MuneaMedication || !slot.time) return '';
  for (let add = 0; add <= 370; add += 1) {
    const day = careDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + add));
    if (add === 0 && careClockMinutes(slot.time) <= now.getHours() * 60 + now.getMinutes()) continue;
    if (window.MuneaMedication.slotsFor([med], day).some(dose => dose.slot === slot.label)) return day + ' ' + slot.time;
  }
  return '';
}
function addMedReminder(wanted) {
  const meds = (typeof loadMeds === 'function') ? loadMeds() : [];
  // 手機上已經有一模一樣的就沿用（她同一件事叫兩次不會變兩份）；療程昨天以前就開始的，再加一次是新的一輪
  const same = REMINDER_KINDS.medication.sameAs;
  const again = meds.find(m => m && m.id && ['', REMINDER_BY_CLOUD].includes(m.by || '') && same(m) === same(wanted) && !medCourseStarted(m));
  const med = again || Object.assign({ id: newReminderId('med_') }, wanted);
  const nextMeds = meds.filter(m => m !== med);
  nextMeds.push(med);
  try { localStorage.setItem('munea.meds', JSON.stringify(nextMeds)); } catch (e) { return null; }
  if (!again) startMedCourse(med);
  return { med, again: !!again };
}
// ===== 她接起電話先關心的那一件（2026-12-21）=====
// 首頁卡片會說「早餐的藥，吃了嗎？」，電話裡她卻只會打招呼。現在接通時帶一個提示給她。
// 只送固定代號（哪一餐、今天或明天）：藥名、醫院名、備註都不送，旁邊有人時她也不會念出來。
// 同一件事同一天只問一次；她真的開口問了（伺服器回 care_opening_sent）才算問過。
const CARE_OPENING_KEY = 'munea.careOpening';
const CARE_OPENING_SLOT_ID = Object.freeze({ '早餐後': 'afterBreakfast', '午餐後': 'afterLunch', '晚餐後': 'afterDinner', '睡前': 'bedtime' });
const CARE_OPENING_LATE_MIN = 6 * 60;   // 過了六小時就不問了：早上的藥晚上才問，反而容易讓人補吃
const DOSE_EARLY_MIN = 3 * 60;          // 早於該吃的時間三小時以上，不替他打勾（多半是聽錯哪一餐）
function careDayKey(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function careClockMinutes(text) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(text || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
function careSlotDueMinutes(slot) {
  return careClockMinutes((medScheduleTimes({ time: slot })[0] || {}).time);
}
function careHintId(hint) { return hint ? hint.kind + ':' + (hint.slot || hint.when) : ''; }
function careOpeningAskedToday(day) {
  try {
    const saved = JSON.parse(localStorage.getItem(CARE_OPENING_KEY) || '{}') || {};
    return saved.day === day && Array.isArray(saved.ids) ? saved.ids : [];
  } catch (e) { return []; }
}
let careAskedSlot = '';   // 這通電話她開口問的是哪一餐（打勾時拿來對，免得勾到別餐）
function markCareOpeningAsked(hint, now = new Date()) {
  if (!hint) return;
  careAskedSlot = hint.kind === 'dose'
    ? (PILL_SLOT_ORDER.find(slot => CARE_OPENING_SLOT_ID[slot] === hint.slot) || '') : '';
  const day = careDayKey(now);
  const ids = careOpeningAskedToday(day);
  if (!ids.includes(careHintId(hint))) ids.push(careHintId(hint));
  try { localStorage.setItem(CARE_OPENING_KEY, JSON.stringify({ day, ids })); } catch (e) {}
}
// 現在最該關心哪一件：今天還沒到的看診 > 剛過時間還沒打勾的藥 > 明天的看診。沒有就回 null，照平常招呼。
function careOpeningHint(now = new Date()) {
  try {
    const day = careDayKey(now);
    const asked = careOpeningAskedToday(day);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const fresh = hint => (asked.includes(careHintId(hint)) ? null : hint);
    let visits = [];
    try { visits = JSON.parse(localStorage.getItem('munea.visits') || '[]') || []; } catch (e) {}
    if (!Array.isArray(visits)) visits = [];
    const tomorrow = careDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
    const visitToday = visits.some(v => {
      if (!v || v.dateISO !== day) return false;
      const at = careClockMinutes(v.time);
      return at === null ? nowMin < 12 * 60 : nowMin < at;   // 沒寫時間的只在上午問，下午多半已經看完
    });
    const first = visitToday && fresh({ kind: 'visit', when: 'today' });
    if (first) return first;
    let dose = null, doseLate = Infinity;
    const events = window.MuneaMedication ? window.MuneaMedication.dayEvents(loadMeds(), day) : [];
    PILL_SLOT_ORDER.forEach(slot => {
      const rows = events.filter(event => canonicalMedicationSlot(event.slot) === slot);
      const due = careSlotDueMinutes(slot);
      if (!rows.length || due === null || (slot === '睡前' && due < 12 * 60)) return;   // 過了半夜才睡的人，睡前那次算到隔天去了，不問
      const late = nowMin - due;
      if (late < 0 || late > CARE_OPENING_LATE_MIN || late >= doseLate) return;
      doseLate = late;   // 只看最近的這一餐；它吃過了就不回頭問更早的
      dose = rows.some(event => event.status !== 'taken' && event.status !== 'skipped')
        ? { kind: 'dose', slot: CARE_OPENING_SLOT_ID[slot] } : null;
    });
    if (dose && fresh(dose)) return dose;
    if (visits.some(v => v && v.dateISO === tomorrow)) return fresh({ kind: 'visit', when: 'tomorrow' });
    return null;
  } catch (e) { return null; }
}
// 他在電話裡說「吃了」→ 替他在今天的吃藥紀錄打勾，跟首頁按一下走同一條路（家人也看得到）
async function aiLogMedicationTaken(a, now = new Date()) {
  const slot = canonicalMedicationSlot(a && a.slot);
  if (!slot) return { ok: false, error: 'dose_slot_unclear' };
  if (!window.MuneaMedication) return { ok: false, error: 'app_action_unavailable' };
  const events = window.MuneaMedication.dayEvents(loadMeds(), careDayKey(now));
  const nowMin = now.getHours() * 60 + now.getMinutes();
  // 自己選時間的藥算在最接近的那一餐；離那個時間還有半小時以上的不算，免得「早上的吃了」把九點那次也勾掉
  const ownDue = event => careClockMinutes(medClock(event.slot));
  const inSlot = name => events.filter(event => medNearestMeal(canonicalMedicationSlot(event.slot)) === name);
  const openIn = name => inSlot(name).filter(event => event.status !== 'taken' && event.status !== 'skipped' && (ownDue(event) === null || ownDue(event) - nowMin <= 30));
  if (!inSlot(slot).length) return { ok: false, error: 'no_medicine_in_slot' };
  const open = openIn(slot);
  if (!open.length) return inSlot(slot).some(event => event.status === 'taken') || inSlot(slot).every(event => event.status === 'skipped')
    ? { ok: true, slot, already: true } : { ok: false, error: 'dose_not_due_yet' };
  const due = open.every(event => ownDue(event) !== null) ? null : careSlotDueMinutes(slot);
  if (due !== null && due - nowMin > DOSE_EARLY_MIN) return { ok: false, error: 'dose_not_due_yet' };
  // 睡前設在半夜以後的人：晚上說的「睡前那次」算到明天，今天這一格是昨晚的，不能勾
  if (slot === '睡前' && due !== null && due < 12 * 60 && nowMin >= 12 * 60) return { ok: false, error: 'dose_not_due_yet' };
  // 她剛問的那一餐還沒勾，送來的卻是另一餐、而且時間還沒到 → 多半填錯餐，先問清楚
  if (careAskedSlot && careAskedSlot !== slot && due !== null && nowMin < due && openIn(careAskedSlot).length) return { ok: false, error: 'dose_slot_unclear' };
  const saved = open.filter(event => window.MuneaMedication.setStatus(event, 'taken', 'voice'));
  if (saved.length !== open.length) return { ok: false, error: 'local_write_failed' };
  return { ok: true, slot, count: saved.length };
}
// 聊聊語音收到 AI 的「幫你做進 App」指令 → 執行 + 螢幕輕提示（寧寧的口頭確認由 AI 那頭講）
async function handleVoiceAction(action, args) {
  args = args || {};
  if (action === 'update_conversation_locale') {
    const locale = window.MuneaI18n
      ? window.MuneaI18n.normalize(args.locale)
      : String(args.locale || '');
    if (!['zh-TW', 'en', 'ja', 'es'].includes(locale)) {
      return { ok: false, error: 'unsupported_locale' };
    }
    const current = latestTrustedLocaleContext || {};
    const preferred = [
      locale,
      ...(Array.isArray(current.preferredLanguages)
        ? current.preferredLanguages
        : muneaPreferredLanguages()),
    ].filter((value, index, all) => value && all.indexOf(value) === index);
    const response = await brainPost('/account-bootstrap', accountBootstrapPayload('patch', {
      localeContext: {
        conversationLocale: locale,
        preferredLanguages: preferred,
      },
    }));
    if (!response || !response.ok) {
      return { ok: false, error: 'locale_preference_write_failed' };
    }
    captureTrustedLocaleContext(response);
    return { ok: true, locale, persistence: 'cloud' };
  }
  if (action === 'set_clinic_reminder') {
    const r = await aiAddVisitReminder({
      title: args.title, dateISO: args.date, time: args.time, remindBefore: args.remindBefore,
    });
    // 提前多久也要寫在畫面上：她講的跟畫面寫的必須一致，
    // 不然長輩不知道到底哪個算數。
    if (r.ok) {
      const lead = visitLeadSpoken(r.remindBefore);
      announceVoiceDone(muneaT('voice.done.visit', '看診提醒設好了。'), [r.title, r.label, lead],
        muneaT('visit.reminderSetToastWithLead', '看診提醒設好了：{title} · {label}（{lead}）',
          { title: r.title, label: r.label, lead }));
    } else if (typeof toast === 'function') {
      toast(muneaT('visit.reminderDateUnclear', '看診日期我沒抓到，你再說一次日期好嗎'));
    }
    return r;
  }
  if (action === 'add_care_question') {
    const r = await aiAddCareQuestion({ question: args.question });
    if (r.ok) {
      announceVoiceDone(muneaT('voice.done.question', '記下來了。'),
        [muneaT('voice.done.questionDetail', '看醫生前我會提醒你（{n} 個問題）', { n: r.count })],
        muneaT('visit.questionSaved', '記下來了，看醫生前我會提醒你（{n} 個問題）', { n: r.count }));
    } else if (typeof toast === 'function') {
      // 失敗有兩種，不能都說「我沒聽清楚」——清單滿了他再重講一百次也沒用，
      // 只會讓他覺得自己講話講不清楚。要講真正的原因。
      let msg;
      if (r.error === 'question_list_full') {
        msg = muneaT('visit.questionsFull', '已經記滿 {n} 題了，先刪掉一題再加', { n: r.max || CARE_Q_MAX });
      } else {
        msg = muneaT('visit.questionUnheard', '這個問題我沒聽清楚，你再說一次好嗎');
      }
      toast(msg);
    }
    return r;
  }
  if (action === 'log_medication_taken') {
    const r = await aiLogMedicationTaken({ slot: args.slot });
    if (r.ok) {
      const slot = localizedMedicationSlot(r.slot);
      announceVoiceDone(muneaT('voice.done.dose', '吃藥記好了。'), [slot],
        muneaT('medication.action.doseLogged', '吃藥記好了：{slot}', { slot }));
    } else if (typeof toast === 'function') {
      toast(muneaT('medication.action.doseNotLogged', '這次沒記到，請在首頁按一下「吃藥提醒」。'));
    }
    return r;
  }
  if (action === 'set_medication_reminder') {
    const r = await aiAddMedReminder({ name: args.name, slots: args.slots, times: args.times, startDate: args.startDate, days: args.days });
    if (r.ok) {
      const slots = localizedMedicationSlotList(r.slots);
      const added = loadMeds().find(med => med.id === r.reminderId);
      announceVoiceDone(muneaT('voice.done.medication', '用藥提醒設好了。'), [r.name, slots, added && medStartsLater(added) ? medCourseText(added) : ''], muneaT(
        'medication.action.added',
        '用藥提醒已設定：{slots}服用「{name}」',
        { slots, name: r.name },
      ));
    } else if (typeof toast === 'function') {
      toast(muneaT(
        'medication.action.missingSchedule',
        '還沒確認服藥時間，請再說一次。',
      ));
    }
    return r;
  }
  if (action === 'set_personal_event') {
    // 約會/聚餐/出遊 → 揪一攤活動帳本（7/16 Edward：這類事不准再進看診/用藥）
    const fn = window.__muneaAddPersonalEvent;
    const r = fn ? await fn({ title: args.title, dateISO: args.date, time: args.time, place: args.place }) : { ok: false, error: 'unsupported_action' };
    if (r.ok) {
      announceVoiceDone(muneaT('voice.done.event', '行程記好了。'), [r.title, r.label],
        muneaT('schedule.savedToast', '行程記好了：{title} · {label}', { title: r.title, label: r.label }));
    } else if (typeof toast === 'function') toast(muneaT('schedule.dateUnclear', '日期時間我沒抓到，你再說一次好嗎'));
    return r;
  }
  if (action === 'create_family_activity') {
    const fn = window.__muneaAddFamilyActivity;
    const r = fn ? await fn({
      kind: args.kind, dateISO: args.date, time: args.time, title: args.title,
      options: args.options, prizes: args.prizes, questionCount: args.questionCount,
      stepGoal: args.stepGoal,
    }) : { ok: false, error: 'unsupported_action' };
    if (r.ok) {
      announceVoiceDone(muneaT('voice.done.activity', '活動發出去了。'), [r.title, r.label],
        muneaT('activity.voiceCreated', '{title}發出去了：{label}', { title: r.title, label: r.label }));
    } else if (typeof toast === 'function') {
      // 缺東西要講清楚缺什麼——說「我沒聽清楚」會讓他重講一百次都沒用
      let msg;
      if (r.error === 'vote_needs_two_options') msg = muneaT('activity.voteNeedsTwoOptions', '投票至少要兩個選項');
      else if (r.error === 'vote_question_required') msg = muneaT('activity.voiceVoteQuestionNeeded', '要投什麼？先告訴我題目');
      else if (r.error === 'draw_prize_required') msg = muneaT('activity.fillPrizeFirst', '先填獎品，抽起來才有趣');
      else if (r.error === 'activity_time_in_past') msg = muneaT('activity.voicePastDate', '那個日子已經過了，換一天好嗎');
      // 種類不對是她那邊聽岔了、不是他講錯話——不可以回「日期我沒抓到」害他一直重講日期
      else if (r.error === 'unsupported_activity_kind') msg = muneaT('activity.voiceKindUnsupported', '這種活動我還開不了，家人那頁可以自己開');
      else msg = muneaT('activity.voiceDateUnclear', '日期我沒抓到，你再說一次好嗎');
      toast(msg);
    }
    return r;
  }
  if (action === 'send_family_relay') {
    return await createFamilyRelay(args.recipientName, args.message);
  }
  return { ok: false, error: 'unsupported_action' };
}
window.__muneaHandleVoiceAction = handleVoiceAction;

// 用講的設好提醒，但這支手機的通知沒開（2026-12-29：以前只有在畫面上設才會問，用講的設完就默默不響）。
// 通話中不跳視窗：先把實情放進回給寧寧的結果，讓她照實說；要不要開通知，沒在通話時才問，問一次。
const VOICE_REMINDER_KIND = { set_medication_reminder: 'medication', set_clinic_reminder: 'clinic', set_personal_event: 'family' };
let askNotifyLater = null;   // { kind, who }：等著要問的那一件，跟著帳號走
let askNotifyTimer = 0;
// 查通知跟存提醒同時進行、最多等 1 秒：語音主機只等 8 秒，不能讓「存好了」因為多查這一下而遲到。
// 手機答得慢，來不及告訴她的，掛斷後還是會問。
async function withRingNote(action, saving) {
  const kind = VOICE_REMINDER_KIND[action];
  const notify = window.MuneaNotify;
  if (!kind || !notify || !notify.notRingingNote) return saving;
  const who = planAskUserId();
  const checking = notify.notRingingNote(kind).catch(() => '');
  const inTime = Promise.race([checking, new Promise(resolve => setTimeout(resolve, 1000, ''))]);
  const result = await saving;
  if (!result || !result.ok) return result;
  checking.then(note => {
    if (!note || who !== planAskUserId() || (askNotifyLater && askNotifyLater.who === who)) return;
    askNotifyLater = { kind, who };
    askNotifySoon();
  });
  const note = await inTime;
  return note ? Object.assign({}, result, { willRing: false, message: note }) : result;
}
function freeToAskNotify() {
  const card = document.getElementById('busyCard');
  return !callConnected && !callDialing && !callPreflightPending && document.visibilityState !== 'hidden'
    && !(card && !card.hidden) && !document.querySelector('.modal-mask.show, .reader-page.show, .pts-pop');
}
function askNotifySoon() { clearTimeout(askNotifyTimer); askNotifyTimer = setTimeout(askNotifyWhenFree, 1500); }
// 每 1.5 秒看一次，直到問了、或換了帳號。真的要跳出來的那一刻才認領（claim）：還在通話、人不在畫面上、
// 別的視窗開著都不跳；手機一直沒回答也不會卡住，因為下一次照樣會看，而且只有一次認領得到。
function askNotifyWhenFree() {
  const ask = askNotifyLater;
  if (!ask) return;
  if (ask.who !== planAskUserId()) { askNotifyLater = null; return; }
  askNotifySoon();
  if (!freeToAskNotify()) return;
  const done = () => { if (askNotifyLater === ask) askNotifyLater = null; };
  const claim = () => {
    if (askNotifyLater !== ask || ask.who !== planAskUserId() || !freeToAskNotify()) return false;
    done();
    return true;
  };
  window.MuneaNotify.askInContext(ask.kind, claim).then(asked => { if (asked !== false) done(); }, done);
}

/* ===== VoiceProvider：先立合約，之後可換 Gemini Live / Interactions，不綁死 App 核心 ===== */
/* 識別碼用的亂數一律走 Web Crypto（作業系統提供的安全亂數），不用 Math.random。
   資安檢測（行動應用 App 基本資安檢測基準 V4.0，L3）要求亂數來自安全的亂數函式庫；畫面動畫、隨機挑題這類不涉安全的仍用 Math.random。（2026-12-17） */
function secureRandomHex(bytes = 8) {
  const n = Math.max(1, bytes | 0);
  try {
    const buf = new Uint8Array(n);
    window.crypto.getRandomValues(buf);
    return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    // 理論上走不到：iOS 15 以上的 WKWebView 與 Android WebView 都有 Web Crypto。真的沒有時不讓 App 停住，也不退回 Math.random。
    secureRandomHex._fallback = (secureRandomHex._fallback || 0) + 1;
    return (Date.now().toString(16) + secureRandomHex._fallback.toString(16)).padStart(n * 2, '0').slice(-n * 2);
  }
}
/* 0 到 max-1 的安全亂數整數（抽獎、洗牌這類要公平的地方用；拒絕取樣，避免取餘數造成偏差）。 */
function secureRandomInt(max) {
  const m = Math.floor(max);
  if (!(m > 1)) return 0;
  try {
    const limit = Math.floor(0x100000000 / m) * m;
    const buf = new Uint32Array(1);
    do { window.crypto.getRandomValues(buf); } while (buf[0] >= limit);
    return buf[0] % m;
  } catch (e) {
    return Date.now() % m;
  }
}
function makeSessionId(prefix = 'session') {
  return `${prefix}_${Date.now()}_${secureRandomHex(4)}`;
}
function developerConfig() {
  return window.MUNEA_DEV_CONFIG || {};
}
function isLocalDevHost() {
  return ['localhost', '127.0.0.1', ''].includes(location.hostname) || location.protocol === 'file:';
}
function isDeveloperBypassAllowed() {
  const cfg = developerConfig();
  return cfg.enabled === true && (cfg.allowNonLocalhost === true || isLocalDevHost());
}
function usesDevelopmentDirectCall() {
  const cfg = developerConfig();
  return isDeveloperBypassAllowed() && cfg.bypassCallControl === true;
}
// --gateway 開發包（2026-07-18 專用真測試帳號施工）：開發者模式開著、但不走本機直連假資料，
// 走真總機領證——這時「開發者鈕」該叫真帳號登入，不是造假證 session。
function isGatewayDeveloperProfile() {
  return isDeveloperBypassAllowed() && !usesDevelopmentDirectCall();
}
function developerFixtureDate(daysAgo) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function developerFixtureVitals(name, offset) {
  const log = {};
  for (let daysAgo = 27; daysAgo >= 0; daysAgo--) {
    const rhythm = 27 - daysAgo + offset;
    log[developerFixtureDate(daysAgo)] = {
      steps: 5200 + (rhythm % 7) * 510,
      sleepHours: +(6.3 + (rhythm % 5) * 0.3).toFixed(1),
      hr: 66 + (rhythm % 8),
      spo2: 96 + (rhythm % 3),
      bpSys: 116 + (rhythm % 7),
      bpDia: 72 + (rhythm % 5),
    };
  }
  const latest = log[developerFixtureDate(0)];
  // 開發示範也帶今日心情標籤（跟正式資料同格式），讓家人頁左「心情」右「平安燈」的分工看得出來
  // 六種心情各給一個人，家人頁一次看得完（Edward 2026-08-01 要檢查六種都顯示得出來）。
  // 原本只有開心／平穩／疲累三種輪流——焦慮與生氣根本沒機會出現在示範畫面上。
  const fixtureMoods = [
    ['開心', 'happy'], ['愉快', 'glad'], ['平靜', 'calm'],
    ['低落', 'down'], ['焦慮', 'anxious'], ['生氣', 'angry'],
  ];
  const mm = fixtureMoods[((offset / 2) | 0) % fixtureMoods.length];
  // 今天的藥（2026-12-21）：記了幾次／共幾次，三種講法（還沒吃完、都吃了、今天沒有藥）示範畫面都看得到
  const medPlans = [[2, 3], [3, 3], [0, 0], [1, 2], [0, 2], [2, 2]];
  const mp = medPlans[((offset / 2) | 0) % medPlans.length];
  return { name, nick: name, day: '今天', updatedAt: Date.now(), mood: { label: mm[0], key: mm[1], date: developerFixtureDate(0) }, med: { date: developerFixtureDate(0), taken: mp[0], expected: mp[1] }, ...latest, log };
}
function seedDeveloperFixtures(cfg) {
  if (cfg.seedFixtures !== true) return;
  const fixtureVersion = cfg.fixtureVersion || 'v1';
  if (storageGet(DEV_FIXTURE_MARKER_KEY) === fixtureVersion && cfg.resetFixturesOnLaunch !== true) return;
  const profileName = cfg.profileName || 'Demo';
  const members = [
    { name: profileName, init: profileName[0] || '我', tint: 'p-me', self: true },
    { name: '媽媽', init: '媽', tint: 'p-ama', self: false },
    { name: '爸爸', init: '爸', tint: 'p-zhi', self: false },
    { name: '姊姊', init: '姊', tint: 'p-mei', self: false },
    { name: '哥哥', init: '哥', tint: 'p-zhi', self: false },
    { name: '阿姨', init: '姨', tint: 'p-ama', self: false },
    { name: '舅舅', init: '舅', tint: 'p-mei', self: false },
  ];
  storageSet('munea.personProfile', JSON.stringify({ name: profileName, nick: profileName, birth: '1990 年 3 月', city: '台北市中山區', avatar: '' }));
  storageSet('munea.plan', cfg.plan || 'pro');
  storageSet('munea.ptsBought', String(Number.isFinite(+cfg.purchasedPoints) ? +cfg.purchasedPoints : 700));
  storageSet('munea.familyGroupId', 'fam-edward-development');
  storageSet('munea.cloudPersonId', 'dev-edward-person');
  storageSet('munea.circleMembers', JSON.stringify(members));
  storageSet('munea.famVitals', JSON.stringify({
    'dev-family-mother': developerFixtureVitals('媽媽', 0),
    'dev-family-father': developerFixtureVitals('爸爸', 2),
    'dev-family-sister': developerFixtureVitals('姊姊', 4),
    'dev-family-brother': developerFixtureVitals('哥哥', 6),
    'dev-family-aunt': developerFixtureVitals('阿姨', 8),
    'dev-family-uncle': developerFixtureVitals('舅舅', 10),
  }));
  storageSet('munea.familyFeed2', JSON.stringify([
    '<b>媽媽</b>要我提醒你：週末回家一起吃飯',
    '<b>爸爸</b>今天走了 7,200 步，狀態很穩',
    '<b>姊姊</b>傳了一個愛心，晚點想和你聊聊',
  ]));
  const activityEnd = new Date();
  activityEnd.setDate(activityEnd.getDate() + 2);
  storageSet('munea.activities', JSON.stringify([{
    id: Date.now(),
    kind: 'walk',
    owner: profileName,
    names: ['媽媽', '爸爸', '姊姊'],
    title: '全家一起走路',
    goal: 30000,
    startISO: developerFixtureDate(0),
    days: 2,
    dateISO: developerFixtureDate(-2),
    dueTime: '20:00',
    dueLabel: `${activityEnd.getMonth() + 1}/${activityEnd.getDate()} 20:00 截止`,
  }]));
  storageSet(DEV_FIXTURE_MARKER_KEY, fixtureVersion);
}
function applyDeveloperBypass() {
  const cfg = developerConfig();
  if (!isDeveloperBypassAllowed()) return;
  if (cfg.skipOnboarding === true) {
    storageSet(ONBOARDING_COMPLETED_KEY, 'true');
    // 開場三頁故事卡用的是另一個記號（見 ONBOARDING_INTRO_SEEN_KEY 的說明）。
    // 只蓋舊記號的話，測試包每次第一次開都還是會被三頁卡住——
    // 2026-10-28 Android 雲端流程測試第三輪就是這樣紅的。「跳過開場」要兩個記號一起蓋。
    // （init 在 DOMContentLoaded 才跑，整個模組早就載完，這裡拿得到下面宣告的常數。）
    storageSet(ONBOARDING_INTRO_SEEN_KEY, 'true');
  }
  seedDeveloperFixtures(cfg);
}
function authAnalyticsContext() {
  const auth = window.MuneaAuth;
  const state = auth && typeof auth.state === 'function' ? auth.state() : {};
  const cfg = developerConfig();
  const devBypass = isDeveloperBypassAllowed();
  const excluded = !!(state.developerMode || (devBypass && (cfg.analyticsExcluded === true || cfg.excludeAnalytics === true)));
  return {
    authProvider: state.provider || 'guest',
    developerMode: !!state.developerMode,
    analyticsExcluded: excluded,
    accountType: excluded ? 'developer' : 'user',
  };
}
function isAiDevDiagnosticsEnabled() {
  const debug = new URLSearchParams(location.search).get('debug');
  const auth = window.MuneaAuth;
  const state = auth && typeof auth.state === 'function' ? auth.state() : {};
  const cfg = developerConfig();
  return debug === 'ai' || debug === 'all' || state.developerMode || (isDeveloperBypassAllowed() && cfg.showAiDiagnostics !== false);
}
function compactList(value) {
  if (!value) return '-';
  if (Array.isArray(value)) return value.length ? value.join(', ') : '-';
  return String(value || '-');
}
function renderAiDiagnostics() {
  const panel = $('#aiDevPanel');
  if (!panel) return;
  const enabled = isAiDevDiagnosticsEnabled();
  panel.hidden = !enabled;
  if (!enabled) return;
  const ctx = latestAiContext || {};
  const persona = ctx.personaLayer || {};
  const relationship = ctx.relationship || {};
  const guardian = ctx.guardian || {};
  const perception = ctx.perception || {};
  const memory = ctx.memory || {};
  const setText = (id, value) => { const el = $(id); if (el) el.textContent = value == null || value === '' ? '-' : String(value); };
  setText('#aiDevPersona', persona.templateId || currentAvatarId);
  setText('#aiDevRapport', relationship.rapportLevel || (latestRelationshipState && latestRelationshipState.rapportLevel) || 'new');
  setText('#aiDevGuardian', guardian.riskLevel || 'none');
  setText('#aiDevMemory', memory.count == null ? '-' : memory.count);
  setText('#aiDevSource', latestAiContextSource);
  setText('#aiDevPerception', compactList(perception.domains));
  setText('#aiDevTone', compactList(relationship.toneOverrideKeys || (latestRelationshipState && Object.keys(latestRelationshipState.toneOverrides || {}))));
  const json = $('#aiDevJson');
  if (json) {
    json.textContent = JSON.stringify({
      aiContext: latestAiContext,
      relationshipState: latestRelationshipState,
      voiceProvider: voiceProvider.mode,
      avatarMode: avatarRuntime.mode,
      analytics: authAnalyticsContext(),
    }, null, 2);
  }
}
function setLatestAiContext(context, source, relationshipState) {
  if (context) latestAiContext = context;
  if (relationshipState) latestRelationshipState = relationshipState;
  if (source) latestAiContextSource = source;
  renderAiDiagnostics();
}
async function refreshAiDiagnostics() {
  const panel = $('#aiDevPanel');
  if (!panel || panel.hidden) return null;
  const button = $('#aiDevRefresh');
  if (button) button.textContent = 'Loading';
  try {
    const response = await brainPost('/persona/context', {
      companionProfile: savedCompanionProfile,
      char: currentChar,
      text: 'developer diagnostics refresh',
      ...authAnalyticsContext(),
    });
    if (response) {
      latestRelationshipState = response.relationshipState || latestRelationshipState;
      setLatestAiContext({
        personaLayer: {
          templateId: response.templateId,
          displayName: response.displayName,
          personaArchetype: response.persona && response.persona.personaArchetype,
        },
        relationship: {
          rapportLevel: response.relationshipState && response.relationshipState.rapportLevel,
          hasRelationshipMemory: !!(response.relationshipState && response.relationshipState.relationshipMemory),
          toneOverrideKeys: Object.keys((response.relationshipState && response.relationshipState.toneOverrides) || {}),
        },
        guardian: {
          riskLevel: response.safety && response.safety.riskLevel,
          action: response.safety && response.safety.forceSafetyBoundary ? 'boundary' : 'allow',
        },
        perception: { domains: [], needsCurrentFacts: false },
        memory: { count: 0 },
      }, 'persona-context refresh', response.relationshipState);
    } else if (!latestAiContext) {
      setLatestAiContext(null, isStaticPreview() ? 'static preview' : 'refresh unavailable');
    }
    return response;
  } finally {
    if (button) button.textContent = 'Refresh';
  }
}
function analyticsContext(extra = {}) {
  // 2026-08-13 帳面要說實話：avatarRuntime.mode / voiceProvider.mode 是舊引擎的欄位，
  // FlashHead 真通話不經過它們＝殘值永遠是 static-css / stt-chat-tts。8/12 晚追災情時
  // 這兩個假標籤把人帶去查「是不是被切到備用線」，浪費 20 分鐘。通話中依實況回報。
  let liveAvatarMode = avatarRuntime.mode;
  let liveVoiceProvider = voiceProvider.mode;
  try {
    if (typeof Avatar !== 'undefined' && Avatar.on) liveAvatarMode = 'flashhead-live';
    if (typeof LiveVoice !== 'undefined' && LiveVoice.on) liveVoiceProvider = 'gemini-live';
  } catch (e) {}
  return {
    templateId: currentAvatarId,
    avatarMode: liveAvatarMode,
    voiceProvider: liveVoiceProvider,
    voiceState: voiceProvider.state,
    companionTemplate: currentAvatarId,
    ...authAnalyticsContext(),
    ...extra,
  };
}
function trackProductEvent(eventName, properties = {}) {
  if (!eventName || isStaticPreview()) return Promise.resolve(null);
  if (!hasDataConsent()) return Promise.resolve(null);   // 還沒同意就不蒐集（4.1.2.1.2）
  const safeProperties = analyticsContext(properties);
  delete safeProperties.text;
  delete safeProperties.transcript;
  delete safeProperties.reply;
  return brainPost('/product-event', {
    eventName,
    sessionId: activeChatSessionId,
    source: 'web-prototype',
    properties: safeProperties,
  });
}
const VoiceCallDiagnostics = window.MuneaVoiceDiagnostics || null;
if (VoiceCallDiagnostics) {
  VoiceCallDiagnostics.setReporter((eventName, properties) => trackProductEvent(eventName, properties));
}
function voiceCallMark(stage, status, details) {
  try { return VoiceCallDiagnostics && VoiceCallDiagnostics.mark(stage, status, details); } catch (e) { return null; }
}
function voiceCallFail(stage, error, details) {
  try { return VoiceCallDiagnostics && VoiceCallDiagnostics.fail(stage, error, details); } catch (e) { return null; }
}
function voiceCallEnd(outcome, reason, details) {
  try { return VoiceCallDiagnostics && VoiceCallDiagnostics.end(outcome, { reason, ...(details || {}) }); } catch (e) { return null; }
}
function postTurnReview() {
  if (isStaticPreview() || !chatHistory.length) return Promise.resolve(null);
  return brainPost('/butler/post-turn', {
    history: chatHistory.slice(-12),
    char: currentChar,
    companionProfile: savedCompanionProfile,
    sessionId: activeChatSessionId,
    ...authAnalyticsContext(),
  }).then(response => {
    if (response) setLatestAiContext(response.aiContext, 'butler post-turn', response.relationshipState);
    if (!response && !postTurnReview._retried) {
      postTurnReview._retried = true;
      setTimeout(() => { postTurnReview().finally(() => { postTurnReview._retried = false; }); }, 10000);
    }
    return response;
  });
}

function isAvatarDebug() {
  return new URLSearchParams(location.search).get('debug') === 'avatar';
}
function requestedAvatarMode() {
  return avatarRuntime.resolveMode(currentAvatarId);
}
function premiumAvatarMode(mode = avatarRuntime.mode) {
  return mode === AVATAR_ENGINE_MODES.DITTO || mode === AVATAR_ENGINE_MODES.LIVE_AVATAR;
}
function avatarSessionPayload(action = 'start', extra = {}) {
  const mode = extra.mode || requestedAvatarMode();
  return {
    action,
    mode,
    requestedMode: mode,
    templateId: currentAvatarId,
    char: currentChar,
    displayName: companionDisplayName.trim() || templateFor().defaultName,
    ...extra,
  };
}
function updateAvatarDiagnostics(response) {
  const el = $('#avatarDiagnostics');
  if (!el) return;
  if (!isAvatarDebug()) {
    el.hidden = true;
    return;
  }
  const session = response && response.session ? response.session : avatarSession;
  if (!session) {
    el.hidden = false;
    el.textContent = 'avatar: local preview';
    return;
  }
  const fallback = session.fallbackReason ? ` / ${session.fallbackReason}` : '';
  el.hidden = false;
  el.textContent = `avatar: ${session.selectedMode} via ${session.provider || 'local-browser'}${fallback}`;
}
function applyAvatarSessionDecision(response) {
  if (!response || !response.ok || !response.session) {
    updateAvatarDiagnostics(response);
    return null;
  }
  avatarSession = response.session;
  avatarRuntime.setDecision(avatarSession);
  const sc = $('#chat');
  if (sc) {
    sc.dataset.avatarProvider = avatarSession.provider || 'local-browser';
    sc.dataset.avatarFallbackReason = avatarSession.fallbackReason || '';
  }
  updateAvatarDiagnostics(response);
  return avatarSession;
}
async function avatarSessionApi(action = 'start', extra = {}) {
  if (isStaticPreview()) {
    updateAvatarDiagnostics(null);
    return null;
  }
  return brainPost('/avatar-session', avatarSessionPayload(action, extra));
}
async function prepareAvatarSession(extra = {}) {
  avatarRuntime.setMode(requestedAvatarMode());
  const response = await avatarSessionApi('start', extra);
  const session = applyAvatarSessionDecision(response);
  trackProductEvent('avatar_session_started', {
    requestedMode: requestedAvatarMode(),
    selectedMode: session ? session.selectedMode : avatarRuntime.mode,
    provider: session ? session.provider : 'local-browser',
    fallbackReason: session ? session.fallbackReason : '',
  });
  return response;
}
async function recordAvatarUsage(text, audioMs = 0) {
  if (!premiumAvatarMode()) return;
  const durationMs = audioMs || Math.min(8000, Math.max(2200, (text ? text.length : 8) * 165));
  const response = await avatarSessionApi('complete', {
    mode: avatarRuntime.mode,
    selectedMode: avatarRuntime.mode,
    durationMs,
    estimatedDurationMs: durationMs,
  });
  const session = applyAvatarSessionDecision(response);
  trackProductEvent('avatar_session_completed', {
    durationMs,
    selectedMode: session ? session.selectedMode : avatarRuntime.mode,
    usageCommitted: !!(session && session.usageCommitted),
  });
}

const voiceProvider = {
  modes: VOICE_PROVIDER_MODES,
  mode: VOICE_PROVIDER_MODES.STT_CHAT_TTS,
  state: 'idle',
  session: null,
  setState(st) {
    this.state = st;
    const sc = $('#chat');
    if (sc) sc.dataset.voiceState = st;
  },
  async connect(context = {}) {
    this.setState('connecting');
    const session = await brainPost('/voice-session', {
      char: currentChar,
      companionProfile: savedCompanionProfile,
      locale: muneaLocale(),
      fallback: VOICE_PROVIDER_MODES.STT_CHAT_TTS,
      ...context,
    });
    this.session = session || {
      ok: false,
      provider: VOICE_PROVIDER_MODES.STATIC_FALLBACK,
      fallback: VOICE_PROVIDER_MODES.STT_CHAT_TTS,
      locale: muneaLocale(),
    };
    this.mode = this.session.provider || this.session.fallback || VOICE_PROVIDER_MODES.STT_CHAT_TTS;
    setLatestAiContext(this.session.aiContext, 'voice-session', this.session.relationshipState);
    this.setState('idle');
    return this.session;
  },
  async open(char) {
    if (!this.session) await this.connect({ char });
    return brainPost('/open', { char, locale: muneaLocale() });
  },
  async sendText({ history, char }) {
    this.setState('thinking');
    try {
      const response = await brainPost('/chat', { history, char, locale: muneaLocale(), companionProfile: savedCompanionProfile, userMood: (window.MM && window.MM.currentMood) ? window.MM.currentMood() : '', interests: loadInterests() });
      if (response) setLatestAiContext(response.aiContext, 'chat response', response.relationshipState);
      return response;
    } finally {
      this.setState('idle');
    }
  },
  async sendVoiceNote({ audio, mime, durationMs, char }) {
    this.setState('uploading');
    try {
      const response = await brainPost('/voice-note', { char, locale: muneaLocale(), audio, mime, durationMs, provider: this.mode });
      if (response) setLatestAiContext(response.aiContext, 'voice-note', response.relationshipState);
      return response;
    } finally {
      this.setState('idle');
    }
  },
  close() {
    this.session = null;
    this.setState('idle');
  },
};
window.MuneaVoiceProvider = voiceProvider;

// ===== 想聊的話題（興趣）：存本機、文字/語音聊天都帶給 AI 當開場方向＋接話素材 =====
const INTEREST_TOPICS = ['旅遊景點', '美食餐廳', '影劇戲劇', '新聞時事', '健康養生', '運動', '懷舊老歌', '園藝花草', '歷史故事', '寵物', '棋牌麻將', '天氣節氣'];
function loadInterests() {
  try { const a = JSON.parse(localStorage.getItem('munea.interests') || 'null'); return Array.isArray(a) ? a.filter(t => INTEREST_TOPICS.includes(t)).slice(0, 5) : []; }
  catch (e) { return []; }
}
function saveInterests(list) { try { localStorage.setItem('munea.interests', JSON.stringify((list || []).slice(0, 5))); } catch (e) {} }

// ===== 真即時語音（Gemini 3.1 Live）：MuneaVoiceProvider 的 live 模式 =====
// 架構：前端這支 → WebSocket 即時語音橋（engine/live_voice_server.py）。麥克風即時串流上去、聲音即時播回來、可打斷。
// 連哪裡：localStorage['munea.liveVoiceUrl']，沒設就走正式雲端（台灣機房 · 7/9 Edward 拍板正式上線推進）。
const LIVE_VOICE_URL_DEFAULT = 'wss://munea-voice-491603544409.asia-east1.run.app';
// 2026-12-17（資安檢測 L3 · 4.1.2.3.8）：安裝包裡不再有任何寫死的通行碼。
// 正式通話一律用總機發的短效通話票（CallControl.active.call_token）。
// 只有內部測舊的雲端臉／開發直連有門的測試機時，才從這台手機的本機設定讀一把開發用鑰匙；
// 沒設就是空字串＝什麼都不帶。
// 只收安全字元（英數、底線、連字號）；其他一律當作沒有——不讓手機本機設定裡的任意字串進到請求網址。
function devAvatarKey() {
  try {
    const k = String(localStorage.getItem('munea.devAvatarKey') || '').trim();
    return /^[A-Za-z0-9_-]{8,128}$/.test(k) ? k : '';
  } catch (e) { return ''; }
}
// 臉主機只認首頁連線白名單裡的那幾種（與 index.html 的 connect-src 一致）＋本機開發；其他主機回空字串＝不連。
const AVATAR_HOST_SUFFIXES = ['.run.app', '.glows.ai', '.proxy.runpod.net', '.modal.run'];
function avatarHealthUrl(base) {
  let u;
  try { u = new URL(String(base || '')); } catch (e) { return ''; }
  const host = u.hostname.toLowerCase();
  const known = u.protocol === 'https:' && AVATAR_HOST_SUFFIXES.some(suffix => host.endsWith(suffix));
  const local = u.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1');
  if (!known && !local) return '';
  const k = devAvatarKey();
  return u.origin + u.pathname.replace(/\/$/, '') + '/health' + (k ? ('?key=' + encodeURIComponent(k)) : '');
}
const CALL_CONTROL_URL_DEFAULT = 'https://munea-call-control-fiu65jd4da-de.a.run.app';
let _clientReleaseInfoPromise = null;
async function clientReleaseInfo() {
  if (_clientReleaseInfoPromise) return _clientReleaseInfoPromise;
  _clientReleaseInfoPromise = (async () => {
    const fallback = {
      version: String((window.MuneaVersion && window.MuneaVersion.current) || ''),
      build: '',
      protocol: Number((window.MuneaVersion && window.MuneaVersion.callProtocol) || 0),
    };
    try {
      const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
      if (!plugin || typeof plugin.getInfo !== 'function') return fallback;
      const info = await plugin.getInfo();
      return {
        version: String((info && info.version) || fallback.version),
        build: String((info && info.build) || ''),
        protocol: fallback.protocol,
      };
    } catch (e) { return fallback; }
  })();
  return _clientReleaseInfoPromise;
}
// 掛斷時送給總機的結帳可能沒送到（斷網、總機忙），以前就這樣丟掉，總機只能等逾時才收得掉這通。
// 所以先記在手機上，之後補送：網路恢復、回前景、下次開 App、撥下一通前。
// 只記結帳要用的欄位，不放健康或對話內容；換人或登出時跟著本機資料一起清掉。
const RELEASE_OUTBOX_KEY = 'munea.pendingReleases.v1';
const RELEASE_OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
function readReleaseOutbox() {
  try {
    const list = JSON.parse(localStorage.getItem(RELEASE_OUTBOX_KEY) || '[]');
    return Array.isArray(list) ? list.filter(entry => entry && entry.call_id) : [];
  } catch (e) { return []; }
}
function writeReleaseOutbox(list) {
  try {
    if (list.length) localStorage.setItem(RELEASE_OUTBOX_KEY, JSON.stringify(list.slice(-5)));
    else localStorage.removeItem(RELEASE_OUTBOX_KEY);
  } catch (e) {}
}
const CallControl = {
  active: null,
  pending: null,
  heartbeatTimer: null,
  cancelled: false,
  generation: 0,
  _releasing: new Set(),   // 正在送結帳的通話：補送時跳過，不重複送
  _flushing: null,
  url() {
    if (usesDevelopmentDirectCall()) return '';
    // Production must always use the release Gateway. A stale localStorage
    // override from an older test build must never route an installed App to
    // a retired controller or back to direct GPU access.
    const cfg = developerConfig();
    if (isDeveloperBypassAllowed() && cfg.callControlUrl) {
      return String(cfg.callControlUrl).replace(/\/$/, '');
    }
    return CALL_CONTROL_URL_DEFAULT;
  },
  async _headers(forceRefresh = false) {
    if (forceRefresh) {
      const auth = window.MuneaAuth;
      const token = auth && typeof auth.recoverRejectedSession === 'function'
        ? await auth.recoverRejectedSession()
        : null;
      if (!token) throw new Error('authentication_required');
      return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    }
    return muneaAuthHeaders({ 'Content-Type': 'application/json' });
  },
  async _fetch(endpoint, options = {}) {
    const send = async forceRefresh => fetch(endpoint, {
      ...options,
      headers: { ...(options.headers || {}), ...(await this._headers(forceRefresh)) },
    });
    const response = await send(false);
    if (response.status !== 401) return response;
    voiceCallMark('gateway_auth_recovery', 'pass', { endpoint: this.url() });
    return send(true);
  },
  async acquire(characterId) {
    const base = this.url();
    if (!base) throw new Error('call_control_not_configured');
    const generation = ++this.generation;
    this.cancelled = false;
    this._queueSeen = false;
    const idempotencyKey = (window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() : ('call-' + Date.now() + '-' + secureRandomHex(8));
    let accountRecoveryAttempted = false;
    const clientRelease = await clientReleaseInfo();
    while (!this.cancelled && generation === this.generation) {   // 排隊中取消又再撥：上一通不能再回來叫號
      const personId = storageGet('munea.cloudPersonId') || '';
      const requestBody = {
        character_id: characterId || 'default',
        idempotency_key: idempotencyKey,
        app_version: clientRelease.version,
        app_build: clientRelease.build,
        client_protocol: clientRelease.protocol,
      };
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(personId)) {
        requestBody.person_id = personId;
      }
      const response = await this._fetch(base + '/v1/calls', {
        method: 'POST',
        body: JSON.stringify(requestBody),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((result && result.detail) || ('call_control_http_' + response.status));
      if (this.cancelled || generation !== this.generation) {
        await this._disposeResult(result, 'cancelled_during_acquire');
        throw new Error('call_cancelled');
      }
      if (result.status === 'connect') {
        voiceCallMark('gateway_service_identity', 'pass', result.gateway_identity || {});
        if (clientRelease.protocol && Number(result.call_protocol || 0) !== clientRelease.protocol) {
          await this._disposeResult(result, 'incompatible_call_protocol');
          throw new Error('incompatible_call_protocol');
        }
        this.pending = null;
        this.active = result;
        this._startHeartbeat();
        return result;
      }
      if (result.status === 'queued') {
        this.pending = { call_id: result.call_id, idempotency_key: idempotencyKey };
        const queue = result.queue || {};
        // 忙線排隊（2026-07-23 Edward 拍板 B 案 → 2026-07-24 P0 補上 eta_s）：明著告訴用戶排第幾位／準備中、輪到自動接通
        showBusyCard('queued', queue);
        setCallPreflightPending(true, muneaT('voice.queue.pending', '排隊中…'));
        setCallHint(muneaT('voice.queue.wait', '輪到你時會自動接通。'), true);
        if (!this._queueSeen) {
          this._queueSeen = true;
          try { trackProductEvent('call_queue_shown', { position: queue.position || 1, depth: queue.depth || 0 }); } catch (e) {}
        }
        await new Promise(resolve => setTimeout(resolve, 3000));
        continue;
      }
      const reason = result.reason || 'capacity_unavailable';
      if (reason === 'account_not_ready' && !accountRecoveryAttempted) {
        accountRecoveryAttempted = true;
        voiceCallMark('gateway_account_recovery', 'pass', { endpoint: this.url() });
        const bootstrap = await syncAccountBootstrap('create', {
          reason: 'gateway_account_not_ready',
          force: true,
        });
        if (bootstrap && bootstrap.ok) continue;
      }
      throw new Error(reason);
    }
    throw new Error('call_cancelled');
  },
  async _disposeResult(result, reason) {
    if (!result || !result.call_id || !this.url()) return null;
    try {
      const isLease = result.status === 'connect' && result.lease_version;
      const suffix = isLease ? '/release' : '/cancel';
      const options = { method: 'POST', keepalive: true };
      if (isLease) {
        options.body = JSON.stringify({
          lease_version: result.lease_version,
          event_id: 'app-dispose-' + Date.now() + '-' + secureRandomHex(8),
          reason: reason || 'cancelled',
        });
      }
      const response = await this._fetch(this.url() + '/v1/calls/' + encodeURIComponent(result.call_id) + suffix, options);
      return await response.json().catch(() => null);
    } catch (e) { return null; }
  },
  async refreshToken() {
    const lease = this.active;
    if (!lease) return null;
    const response = await this._fetch(this.url() + '/v1/calls/' + encodeURIComponent(lease.call_id) + '/token', {
      method: 'POST',
      body: JSON.stringify({ lease_version: lease.lease_version }),
    });
    const result = await response.json().catch(() => ({}));
    // 等回覆時已經掛斷或換成下一通：這張票是上一通的，不能寫進現在這通
    if (!this.active || this.active.call_id !== lease.call_id) throw new Error('call_cancelled');
    if (!response.ok || result.status !== 'connect') throw new Error('call_token_refresh_failed');
    this.active = Object.assign({}, this.active, result);
    return this.active;
  },
  async _heartbeatOnce() {
    const lease = this.active;
    if (!lease) throw new Error('call_lease_missing');
    const response = await this._fetch(this.url() + '/v1/calls/' + encodeURIComponent(lease.call_id) + '/heartbeat', {
      method: 'POST',
      body: JSON.stringify({
        lease_version: lease.lease_version,
        event_id: 'app-heartbeat-' + Date.now() + '-' + secureRandomHex(8),
        component: 'app',
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error((result && result.detail) || ('heartbeat_http_' + response.status));
    if (this.active && this.active.call_id === lease.call_id && result.state) this.active.state = result.state;
    return result;
  },
  async waitUntilActive(timeoutMs = 15000) {
    const lease = this.active;
    if (!lease) throw new Error('call_lease_missing');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.cancelled || !this.active || this.active.call_id !== lease.call_id) throw new Error('call_cancelled');
      let result = null;
      try {
        result = await this._heartbeatOnce();
      } catch (e) {
        const reason = String(e && e.message || e);
        if (reason === 'call_cancelled' || reason === 'stale_lease' || reason === 'call_not_owned') throw e;
      }
      if (result && result.should_end) throw new Error(result.reason || 'lease_ended');
      if (result && result.state === 'active') return result;
      await new Promise(resolve => setTimeout(resolve, 750));
    }
    throw new Error('call_ready_timeout');
  },
  _startHeartbeat() {
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(async () => {
      const lease = this.active;
      if (!lease) return;
      try {
        const result = await this._heartbeatOnce();
        // 等回覆時已經掛斷或換成下一通：這是上一通的答案，不能拿來收現在的畫面
        if (!this.active || this.active.call_id !== lease.call_id) return;
        if (result.should_end) endCallByServer(result.reason);
      } catch (e) { /* 45s lease reaper is the final guard; one missed heartbeat is recoverable. */ }
    }, 15000);
  },
  async release(reason) {
    this.cancelled = true;
    this.generation += 1;
    clearInterval(this.heartbeatTimer); this.heartbeatTimer = null;
    const lease = this.active; const pending = this.pending;
    this.active = null; this.pending = null;
    try {
      if (lease) {
        const entry = {
          uid: currentAuthUserId(), at: Date.now(), call_id: lease.call_id, lease_version: lease.lease_version,
          event_id: 'app-release-' + Date.now() + '-' + secureRandomHex(8), reason: String(reason || 'ended').slice(0, 120),
        };
        // 先記再送：送到一半 App 被系統收掉，下次打開也補得回來
        if (entry.uid) writeReleaseOutbox(readReleaseOutbox().concat(entry));
        this._releasing.add(entry.call_id);
        try { return await this._postRelease(entry); }
        finally { this._releasing.delete(entry.call_id); }
      } else if (pending) {
        const response = await this._fetch(this.url() + '/v1/calls/' + encodeURIComponent(pending.call_id) + '/cancel', {
          method: 'POST', keepalive: true,
        });
        return await response.json().catch(() => null);
      }
    } catch (e) { /* Voice/Avatar callbacks and lease TTL provide idempotent cleanup. */ }
    return null;
  },
  async _postRelease(entry, signal) {
    const response = await this._fetch(this.url() + '/v1/calls/' + encodeURIComponent(entry.call_id) + '/release', {
      method: 'POST', keepalive: true, signal,
      body: JSON.stringify({ lease_version: entry.lease_version, event_id: entry.event_id, reason: entry.reason }),
    });
    const result = await response.json().catch(() => null);
    // 總機收下了，或明講這通不用再結，才清掉；其他情形（忙線、資料庫暫時出錯）留著補送
    const settled = response.ok && result
      && (result.ok !== false || ['unknown_call', 'stale_lease', 'call_not_owned'].includes(result.reason));
    if (settled) writeReleaseOutbox(readReleaseOutbox().filter(other => other.call_id !== entry.call_id));
    return result;
  },
  // 補送沒送到的結帳，回傳送成幾筆。同時只跑一輪。
  flushReleases() {
    if (!this._flushing) {
      this._flushing = this._flushReleases().catch(() => 0).then(sent => { this._flushing = null; return sent; });
    }
    return this._flushing;
  },
  async _flushReleases() {
    const uid = currentAuthUserId();
    if (!uid || !this.url()) return 0;   // 開 App 還在讀登入：先留著，讀出是誰再決定送或丟
    const all = readReleaseOutbox();
    const mine = all.filter(entry => entry.uid === uid && Date.now() - entry.at < RELEASE_OUTBOX_MAX_AGE_MS);
    if (mine.length !== all.length) writeReleaseOutbox(mine);
    let sent = 0;
    for (const entry of mine) {
      if (currentAuthUserId() !== uid) break;
      // 剛掛斷那一次還在路上就不重複送；超過 5 秒沒消息（切到背景常這樣）當作沒送到
      if (this._releasing.has(entry.call_id) && Date.now() - entry.at < 5000) continue;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 8000);
      try { await this._postRelease(entry, abort.signal); } catch (e) {}
      clearTimeout(timer);
      if (!readReleaseOutbox().some(other => other.call_id === entry.call_id)) sent += 1;
    }
    return sent;
  },
};
function setupReleaseRetry() {
  const flush = () => { CallControl.flushReleases().then(sent => { if (sent) refreshServerCredits(); }).catch(() => {}); };
  window.addEventListener('online', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });
  // 開 App 時要等登入讀出來才有憑證可送
  window.addEventListener('munea:auth-state', e => { if (e.detail && e.detail.status === 'signed-in') flush(); });
  flush();
}
function getLiveVoiceUrl() {
  if (CallControl.active) return (CallControl.active.voice && CallControl.active.voice.url) || '';
  try {
    const cfg = developerConfig();
    if (isDeveloperBypassAllowed() && cfg.voiceUrl) return String(cfg.voiceUrl);
  } catch (e) {}
  try { const u = devShortcutsAllowed() ? localStorage.getItem('munea.liveVoiceUrl') : null; if (u !== null) return u; } catch (e) {}
  return LIVE_VOICE_URL_DEFAULT;
}
// ===== 撥號前連線暖身 · 第一階段（2026-07-16 Edward「撥號前暖機 接續推進」）=====
// App 一開、回前景時，先把三條線（顯卡／語音／通話總機）的 DNS＋TLS 握手做完，
// 順便輕拍一下雲端讓沉睡的服務開始醒（雲端冷啟、顯卡快照喚醒都吃這第一下）——
// 使用者按「聊聊」時就省掉這些前置秒數。一次性、60 秒防抖、不輪詢：
// 尊重 7/9「只在聊聊頁探、不空燒顯卡」拍板，持續探測仍只在聊聊頁（Avatar.wake）。
let _connWarmLast = 0;
function preDialConnWarm(reason) {
  try {
    if (!hasDataConsent()) return;   // 還沒同意就不對外連線（同意畫面寫的是「不會蒐集」；2026-12-22）
    const now = Date.now();
    if (now - _connWarmLast < 60000) return;
    _connWarmLast = now;
    let n = 0;
    try {
      const a = getAvatarUrl();
      const h = a ? avatarHealthUrl(a) : '';
      if (h) { n++; fetch(h, { mode: 'cors', cache: 'no-store' }).catch(() => {}); }
    } catch (e) {}
    try {
      const v = getLiveVoiceUrl();
      if (v) { n++; fetch(v.split('?')[0].replace(/^ws/, 'http').replace(/\/$/, '') + '/health', { mode: 'no-cors', cache: 'no-store' }).catch(() => {}); }
    } catch (e) {}
    try {
      const c = CallControl.url();
      if (c) { n++; fetch(c + '/health', { mode: 'no-cors', cache: 'no-store' }).catch(() => {}); }
    } catch (e) {}
    try { trackProductEvent('conn_prewarm', { reason, targets: n }); } catch (e) {}
  } catch (e) {}
}
// ===== 雲端寧寧擬真臉（快照秒醒 · 7/9 定案主力）=====
// 平常全睡不計費；進聊聊頁先「預醒」（8–10 秒）、按通話時臉多半已就緒。
// 連哪裡：localStorage['munea.avatarUrl']（設空字串=關閉臉）；預設＝正式雲端服務。
const AVATAR_URL_DEFAULT = 'https://edwardt0303--munea-nening-avatar-nening-web.modal.run';
// 新引擎 FlashHead（2026-07-11 Edward 拍板轉正主線；同日「直接接到app裡面」＝預設就走它）：
// localStorage['munea.faceEngine'] 只剩「手動退回舊引擎」用（設 'ditto'）；不設＝FlashHead。
// 門牌＝台灣 GLOWS RTX 6000 Ada 常駐主卡（640、3 席、2026-07-13 正式驗收）。
// ⚠ 這台機器 Release 重開後號碼會變；正式 App 下一版會改只認 Call Gateway。
// 備援1（美國 RunPod 4090 常駐）：https://a535qiaoru5bno-8188.proxy.runpod.net
// 備援2（Modal L4 試作版、產能貼預算會截斷）：https://edwardt0303--munea-flashhead-avatar-dev-flashhead-web.modal.run
const FLASHHEAD_URL_DEFAULT = 'https://tw-07.access.glows.ai:26969';
const RETIRED_FLASHHEAD_URLS = new Set([
  'https://tw-06.access.glows.ai:26718',
]);
function faceEngine() {
  try { return localStorage.getItem('munea.faceEngine') || 'flashhead'; } catch (e) { return 'flashhead'; }
}
// 擬真角色 → 雲端臉引擎代號（2026-07-11 Edward 拍板 launch 兩角色）：寧寧=擬真女=a05、阿宏=擬真男=a06。
// 其餘（2D 四角色）回空字串＝不接 flashhead 臉、走 2D 動畫。全身立繪底圖也照這個對應換。
const FLASHHEAD_CHAR_MAP = { '寧寧': 'a05', '阿宏': 'a06' };
function flashheadCharFor(backendChar) { try { return FLASHHEAD_CHAR_MAP[backendChar] || ''; } catch (e) { return ''; } }
// 2026-10-29 Edward 拍板「臉在手機上跑、聲音在雲端」：寧寧／沐沐都是手機上的插圖（companion-face.js），
// 不再向雲端顯示卡要臉。總機把「臉的座位」登記成 phone://on-device-face（手機自己畫、名額不限），
// 這裡看到就回空字串＝不接雲端臉、聲音走本機播放、插圖跟著聲音動。
// 擬真人臉（FlashHead）程式碼停用不刪：localStorage munea.remoteFace=1 才會再接雲端臉（只供內部測舊臉）。
const ON_DEVICE_FACE_SCHEME = 'phone://';
function remoteFaceEnabled() {
  try { return localStorage.getItem('munea.remoteFace') === '1'; } catch (e) { return false; }
}
function getAvatarUrl() {
  if (CallControl.active) {
    const workerUrl = (CallControl.active.worker && CallControl.active.worker.url) || '';
    if (!workerUrl || workerUrl.indexOf(ON_DEVICE_FACE_SCHEME) === 0) return '';
    return remoteFaceEnabled() ? workerUrl : '';
  }
  if (!remoteFaceEnabled()) return '';
  try {
    const raw = devShortcutsAllowed() ? localStorage.getItem('munea.avatarUrl') : null;
    if (raw !== null) {
      const u = raw.replace(/\/$/, '');
      // 舊版曾把臨時 GLOWS 門牌寫進 localStorage；升版後要自動回到新主卡。
      if (RETIRED_FLASHHEAD_URLS.has(u)) localStorage.removeItem('munea.avatarUrl');
      else return u;
    }
  } catch (e) {}
  return faceEngine() === 'flashhead' ? FLASHHEAD_URL_DEFAULT : AVATAR_URL_DEFAULT;
}
// FlashHead 全身合成開關（2026-07-11）：開＝把 512 活臉搬進 9:16 全身立繪的判斷框（羽化貼回、先鋒參數）；
// 關＝活臉搬回原位、恢復照片模式（Ditto/掛斷用）。搬家後補一次 play()——iOS 換位可能暫停。
function _fhFitStage(frame) {
  const host = frame && frame.parentElement;
  if (!host) return;
  const hostWidth = host.clientWidth;
  const hostHeight = host.clientHeight;
  if (!hostWidth || !hostHeight) return;
  const scale = Math.max(hostWidth / 1080, hostHeight / 1920);
  frame.style.width = Math.ceil(1080 * scale) + 'px';
  frame.style.height = Math.ceil(1920 * scale) + 'px';
}
// 臉框素材預熱（2026-07-16 治「第一通黑閃」）：進聊聊頁／按撥號就先把全身立繪換成對的角色並解碼，
// 不要等接通那刻才裝圖——第一通冷開機時圖還沒解碼、臉框深色底會先露出來閃一下。
function _fhWarmArt() {
  try {
    // 2026-10-30：舊真人立繪不再打包進 App（ios-archive.sh／Android ignoreAssetsPattern 剔除 flashhead/），
    // 沒開 munea.remoteFace=1 就不預熱，免得手機去要一張不存在的圖。
    if (faceEngine() !== 'flashhead' || !remoteFaceEnabled()) return;
    const _fc = flashheadCharFor(currentChar) || 'a05';
    [['fhBg', 'flashhead/bg-'], ['fhPersonImg', 'flashhead/person-']].forEach(([id, prefix]) => {
      const img = document.getElementById(id);
      if (!img) return;
      const want = prefix + _fc + '.png';
      if (img.getAttribute('src') !== want) img.src = want;
      if (img.decode) { const p = img.decode(); if (p && p.catch) p.catch(() => {}); }
    });
  } catch (e) {}
}
// 撥號時就先把雲端臉播放器放進臉框（2026-07-16 治「第一通黑閃」）：接通那刻才搬 DOM 會讓影像圖層
// 整個重建、黑一格才回來；先搬好（臉框還藏著、看不見），接通時 _fhComposite 的搬移就變成不動作＝零重建。
function _fhPreParentVid() {
  try {
    if (faceEngine() !== 'flashhead') return;
    const ov = document.getElementById('fhOverlay');
    const vid = document.getElementById('faceVid');
    if (ov && vid && vid.parentElement !== ov) ov.appendChild(vid);
  } catch (e) {}
}
function _fhComposite(on, vid) {
  try {
    const frame = document.getElementById('fhFrame');
    const ov = document.getElementById('fhOverlay');
    if (!frame || !ov || !vid) return;
    if (on) {
      frame.hidden = false;
      _fhFitStage(frame);
      if (!window.__muneaFhStageObserver && typeof ResizeObserver !== 'undefined') {
        window.__muneaFhStageObserver = new ResizeObserver(() => {
          if (!frame.hidden) _fhFitStage(frame);
        });
        window.__muneaFhStageObserver.observe(frame.parentElement);
      }
      const _bg = document.getElementById('fhBg');   // 全身立繪底圖跟著角色換：擬真女 bg-a05、擬真男 bg-a06
      const _fc = flashheadCharFor(currentChar) || 'a05';
      if (_bg && _bg.getAttribute('src') !== 'flashhead/bg-' + _fc + '.png') _bg.src = 'flashhead/bg-' + _fc + '.png';
      const _pi = document.getElementById('fhPersonImg');   // 呼吸用人物去背層跟著換（與底圖同版位、由 scripts/build_flashhead_person_layer.py 產）
      if (_pi && _pi.getAttribute('src') !== 'flashhead/person-' + _fc + '.png') _pi.src = 'flashhead/person-' + _fc + '.png';
      // 模型與畫面都使用同一個原生正方形裁切，避免把人物長方形硬壓成 640x640。
      // a05 y=190、a06 y=209，來源均為 1080x1920；高度由 CSS aspect-ratio 固定為正方形。
      const _box = (_fc === 'a06') ? { top: '10.885417%' } : { top: '9.895833%' };
      ov.style.top = _box.top;
      ov.style.height = '';
      if (vid.parentElement !== ov) { ov.appendChild(vid); try { const p = vid.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
      vid.style.objectFit = ''; vid.style.background = '';
    } else {
      frame.hidden = true;
      const bg = document.querySelector('#chat .face-bg');
      if (bg && vid.parentElement !== bg) { bg.insertBefore(vid, document.getElementById('faceAud')); }
    }
  } catch (e) {}
}
// （2026-07-11 施工圖①：方案B「伺服器直送雲端臉」整套已拔除——7/10 退役死碼、聲音上行只走客戶端自己送這一條。）
// 同線收聲（2026-07-11 · 治「聲音先出、臉慢 3-5 秒」根因＝聲音和影像走兩條線）：
// 開＝App 從臉的那條線多收一軌聲音、從那裡播（跟影像天生同步、免手動猜 faceSyncMs）。
// 預設關＝現役零影響；上行照舊走「手機轉送」（Avatar.feed 一寸不動、不碰 7/10 那顆方案B 雷）。
// 保底：同線 3 秒沒出聲 → 自動退回本地播放（防「有臉沒聲」，比慢半拍更糟）。
function faceSameLineOn() {
  try {
    const v = localStorage.getItem('munea.faceSameLine');
    if (v !== null) return v === '1';                 // 手動設定最優先（=0 可在 FlashHead 模式下關同線）
    // 2026-11-05：臉改在手機上畫之後，faceEngine() 仍回 flashhead（本機沒存過設定的預設值），
    // 每通照樣走雲端臉的同線收聲、撥號時建一顆永不關的靜音引擎接進臉的播放器。
    // 真的接雲端臉（munea.remoteFace=1）才開同線；其餘聲音一律本機播放。
    return faceEngine() === 'flashhead' && remoteFaceEnabled();
  } catch (e) { return false; }
}
// 單一真相：「她現在正在出聲嗎」——Voice PCM 算出的播放水位是主時鐘；同線實際
// 解碼音量只准在預估句尾後的 bounded grace 內補正。Avatar 要先算嘴型才真正起播，
// 單靠 PCM 到達時間會提早約 0.4-0.9 秒開麥，喇叭尾音就會被當成使用者插話。
// grace 嚴格封頂 1.5 秒，避免遠端 idle 音軌的底噪再次把麥克風永久鎖死。
function speechActive() {
  try {
    const now = performance.now();
    const queued = (typeof LiveVoice !== 'undefined' && LiveVoice._playoutUntil && now < LiveVoice._playoutUntil);
    const sameLine = typeof LiveVoice !== 'undefined' && LiveVoice._sameLine && LiveVoice._sameLineFellBack !== true;
    const predictedEnd = Number((typeof LiveVoice !== 'undefined' && LiveVoice._playoutUntil) || 0);
    const decodedTail = !!(sameLine && predictedEnd && now <= predictedEnd + 1500
      && Number(Avatar && Avatar._faceAudLevel || 0) >= 0.06);
    if (queued || decodedTail) window.__muneaSpeechTs = now;
    const tailMs = sameLine ? 120 : 400;
    return !!(queued || decodedTail || (window.__muneaSpeechTs && (now - window.__muneaSpeechTs) < tailMs));
  } catch (e) { return false; }
}
const Avatar = {
  pc: null, ws: null, on: false, _waking: false, warm: false, _wakeGen: 0,
  _session: '', _lastError: '', _renderStream: null,
  _presentedFrames: 0, _frameProbeHandle: 0, _frameProbeVideo: null,
  _videoReady: false, _feedReady: false, _readyNotified: false,
  _notifyReady() {
    if (this._readyNotified || !this._videoReady || !this._feedReady) return;
    this._readyNotified = true;
    this._diagNote('影像+聲音上行都就緒');
    voiceCallMark('avatar_ready', 'pass');
    if (typeof window.__muneaOnFaceReady === 'function') window.__muneaOnFaceReady();
    try {
      if (typeof LiveVoice !== 'undefined' && LiveVoice.on) LiveVoice._requestFaceDirect();
    } catch (e) {}
  },
  _handlePcmAck(msg, basis = 'avatar_audio_ws_ack') {
    if (!msg || msg.type !== 'avatar_pcm_received' || Number(msg.turn) <= 0) return;
    const turn = Number(msg.turn);
    if (Number.isFinite(Number(msg.prebufferMs))) {
      this._lastPrebufferMs = Math.max(200, Math.min(350, Number(msg.prebufferMs)));
    }
    if (window.MuneaVoiceDiagnostics) window.MuneaVoiceDiagnostics.markTurn(
      turn, 'avatar_pcm_received', { basis, bytes: Number(msg.bytes) || 0,
        prebufferMs: this._lastPrebufferMs || 0 }
    );
    this._playoutArmedTurn = turn;
    this._directAckTurn = turn;
    this._playoutStatsBaseline = null;
    voiceCallMark('voice_turn_avatar_pcm', 'pass', { turn, bytes: Number(msg.bytes) || 0, basis });
  },
  showLiveFrame() {
    if (!this._videoReady) return false;
    const vid = document.getElementById('faceVid');
    const bg = document.querySelector('#chat .face-bg');
    if (!vid || !bg) return false;
    if (faceEngine() === 'flashhead') _fhComposite(true, vid);
    else _fhComposite(false, vid);
    bg.classList.add('livevid');
    return true;
  },
  _diag(msg) {  // 診斷小窗（設定 munea.debug=1 才顯示）：手機上排查「臉沒動」用
    try {
      if (localStorage.getItem('munea.debug') !== '1') return;
      const el = document.getElementById('avatarDiagnostics');
      if (el) { el.hidden = false; el.textContent = '臉: ' + msg; }
    } catch (e) {}
  },
  // 黑盒子：記整串同線聲音事件（帶時間），失敗時自動跳出來讓 Edward 截圖抓真兇（2026-07-12）
  _diagNote(msg, force) {
    try {
      if (!Avatar._diagTrail) Avatar._diagTrail = [];
      const t0 = Avatar._callT0 || Date.now();
      const el = ((Date.now() - t0) / 1000).toFixed(1);
      Avatar._diagTrail.push(el + 's ' + msg);
      if (Avatar._diagTrail.length > 10) Avatar._diagTrail.shift();
      const on = force || (function () { try { return localStorage.getItem('munea.debug') === '1'; } catch (e) { return false; } })();
      if (on) {
        const d = document.getElementById('avatarDiagnostics');
        if (d) { d.hidden = false; d.style.whiteSpace = 'pre-line'; d.style.maxHeight = '40vh'; d.style.overflow = 'auto'; d.textContent = muneaT('avatar.forceDiagHeader', '聲音診斷:') + '\n' + Avatar._diagTrail.join('\n'); }
      }
    } catch (e) {}
  },
  // 進聊聊頁就把顯卡叫醒（Edward 2026-07-09 方案二）：連續探健康到「醒了」為止（涵蓋 8-10 秒冷啟），
  // warm=true 後按通話臉就近乎即到。只在聊聊頁探、離頁就停（不空燒顯卡）。
  wake() {
    const u = getAvatarUrl(); if (!u) { this.warm = false; return; }
    if (this._waking) return;
    this._waking = true; this.warm = false;
    const gen = ++this._wakeGen;
    const onChat = () => { const c = document.getElementById('chat'); return c && c.classList.contains('active'); };
    const healthUrl = avatarHealthUrl(u);   // 不在白名單的主機回空字串 → 不連、當作沒醒
    const ping = () => (healthUrl ? fetch(healthUrl, { mode: 'cors' }) : Promise.resolve(null))
      .then(r => (r && r.ok) ? r.json() : null).catch(() => null);
    const poll = tries => {
      if (gen !== this._wakeGen) return;                 // 換角色/重進頁 → 舊輪作廢
      ping().then(j => {
        if (gen !== this._wakeGen) return;
        if (j && j.ok) { this.warm = true; this._waking = false; this._diag('顯卡就緒'); return; }  // 醒了、就緒
        if (tries > 0 && onChat()) { this._diag('喚醒顯卡中…'); setTimeout(() => poll(tries - 1), 1500); }
        else { this._waking = false; }                   // 離頁或等太久 → 停（按通話時 start 會再喚醒）
      });
    };
    poll(14);   // 最多約 21 秒（冷啟 8-10s 綽綽有餘）
  },
  async start() {
    const u = getAvatarUrl(); if (!u) return false;
    const vid = document.getElementById('faceVid'); if (!vid) return false;
    voiceCallMark('avatar_start', 'pass', { endpoint: u, engine: faceEngine() });
    this._lastError = ''; this._session = '';
    this._videoReady = false; this._feedReady = false; this._readyNotified = false;
    this._faceAudReceiver = null;
    this._renderStream = new MediaStream();
    vid.srcObject = this._renderStream;
    vid.muted = true;
    try {
      // 連線路線（7/9 手機實測補強）：家用網路直連即可；手機行動網路（5G/4G）常要走「中繼站」轉一手
      // 中繼＝公開測試中繼（正式上線換自家帳號的中繼、一行換）；munea.avatarRelay=1 可強制全走中繼（診斷用）
      // 2026-12-02（資安檢測 F1）：App 裡不再放任何中繼站帳密。中繼站一律用總機發的臨時帳密
      // （每通 2 分鐘有效，CallControl.active.ice_servers）；總機沒發就只剩直連。
      // 擬真臉重啟時的做法寫在 docs/擬真人臉-技術架構保留文件-2026-10-28.md「中繼站」一節。
      const legacyIceServers = [
        { urls: 'stun:stun.l.google.com:19302' },
      ];
      const leaseIceServers = CallControl.active && CallControl.active.ice_servers;
      const iceServers = Array.isArray(leaseIceServers) && leaseIceServers.length ? leaseIceServers : legacyIceServers;
      let forceRelay = false;
      try { forceRelay = localStorage.getItem('munea.avatarRelay') === '1'; } catch (e) {}
      this.pc = new RTCPeerConnection(forceRelay ? { iceServers, iceTransportPolicy: 'relay' } : { iceServers });
      this._diag('連線中（中繼' + (forceRelay ? '·強制' : '·備援') + '）');
      this.pc.addTransceiver('video', { direction: 'recvonly' });
      const _sameLine = faceSameLineOn();
      if (_sameLine) this.pc.addTransceiver('audio', { direction: 'recvonly' });   // 同線：臉那條線多收一軌聲音（跟影像同步）
      this.pc.ontrack = e => {
        // WebRTC 不保證 audio/video 的 ontrack 事件帶同一個 MediaStream 物件。
        // 明確把兩軌合進同一個 render stream，交給唯一播放器 faceVid，避免有影無聲或兩路時鐘漂移。
        // 支援該 API 的瀏覽器把同線 A/V 保留 160ms 抖動緩衝，吸收長測抓到的
        // 100ms 網路突波；音畫兩軌設同一目標，不另造第二個聲音時鐘。
        try {
          const receiver = e.receiver;
          if (receiver && 'jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 160;
          else if (receiver && 'playoutDelayHint' in receiver) receiver.playoutDelayHint = 0.16;
        } catch (e0) {}
        if (!this._renderStream) this._renderStream = new MediaStream();
        if (e.track && !this._renderStream.getTracks().some(track => track.id === e.track.id)) this._renderStream.addTrack(e.track);
        if (vid.srcObject !== this._renderStream) vid.srcObject = this._renderStream;
        if (_sameLine && e.track && e.track.kind === 'audio') {
          voiceCallMark('avatar_audio_track', 'pass', { enabled: e.track.enabled, muted: e.track.muted });
          this._attachFaceAudio(e.track);
          try { this._faceAudReceiver = e.receiver; } catch (er) {}
          try {
            const _sid = (e.streams && e.streams[0] && e.streams[0].id || '').slice(-4);
            Avatar._diagNote('聲音軌到 str=' + _sid + ' en=' + e.track.enabled + ' mu=' + e.track.muted);
          } catch (er) {}
          const _fa2 = document.getElementById('faceAud'); if (_fa2) _fa2.muted = true;
          const _pa = vid.play(); if (_pa && _pa.catch) _pa.catch(() => {});
          return;
        }
        if (e.track && e.track.kind === 'video') voiceCallMark('avatar_video_track', 'pass');
        if (_sameLine) {
          vid.muted = true;   // 招呼前的 1 秒路徑暖機通過後才解除；第一句不再拿來試播。
          try { Avatar._diagNote('影像軌到 合成流含音軌=' + this._renderStream.getAudioTracks().length); } catch (er) {}
          const _pv = vid.play();
          if (_pv && _pv.then) _pv.then(() => Avatar._diagNote('影音播放:成功')).catch((err) => {   // 被 iOS 擋（手勢斷鏈）→ 點畫面一下＝新手勢救回（先鋒 tap-to-play 的 App 版）
            Avatar._diagNote(muneaT('avatar.forcePlaybackBlocked', '影音播放:被擋({reason})', { reason: (err && err.name) || '' }), true);
            try { setLocalizedRuntimeHint('playbackBlocked', true); } catch (e2) {}
            try {
              document.getElementById('chat').addEventListener('click', () => {
                vid.muted = false; const _p3 = vid.play(); if (_p3 && _p3.catch) _p3.catch(() => {});
                try { setCallHint(''); setFaceStatus('ready'); } catch (e3) {}
              }, { once: true });
            } catch (e4) {}
          });
        }
        // 不在 ontrack 當下切畫面；第一個有效影格確認後，開場閘才會呼叫 showLiveFrame()。
        this._diag('影像軌到了，等待第一格');
      };
      this.pc.addEventListener('iceconnectionstatechange', () => {
        this._diag('線路 ' + this.pc.iceConnectionState);
        const iceState = this.pc.iceConnectionState;
        if (iceState === 'failed') voiceCallFail('avatar_ice', iceState);
        else voiceCallMark('avatar_ice_' + iceState, 'pass');
        // 第一通線路 failed 自救（Edward 2026-07-11）：臉連線失敗＝自動重連一次（等於幫用戶掛掉重撥）——他實測第二通總是成功
        if (this.pc.iceConnectionState === 'failed' && this.on && Date.now() - (Avatar._lastRetry || 0) > 20000) {
          Avatar._lastRetry = Date.now();
          this._diag('線路失敗 → 自動重連一次');
          try { this.stop(); } catch (e2) {}
          setTimeout(() => {
            if (typeof callConnected !== 'undefined' && !callConnected && !callDialing) return;   // 已掛斷就不重連
            const resume = CallControl.active ? CallControl.refreshToken() : Promise.resolve();
            resume.then(() => Avatar.start()).then(ok => {
              if (!ok) return;
              try {   // 通話已開場的情況下臉遲到加入：補亮會動的臉那層（開場那步早跑過、這裡要自己補）
                Avatar.showLiveFrame();
                FaceIdle.stop();
              } catch (e3) {}
            }).catch(() => {});
          }, 800);
        }
      });
      const o = await this.pc.createOffer(); await this.pc.setLocalDescription(o);
      // 2026-07-29 接通提速第 2 刀：舊版「等收集完全部連線候選再送（demo-live 同款）、
      // 上限 3 秒」——名單裡掛著多台中繼站（含公用備援），行動網路上幾乎每次都等好等滿，
      // 是真機 trail「5.9 秒影像軌才到」的最大單一成分。改成夠用就先送：
      // 湊到第一條「走得出去」的路線（經 STUN 或中繼）＋0.8 秒緩衝就出發；
      // 3 秒上限與收集完成照舊。量測記號 avatar_ice_gather 上真機直接看省多少。
      await new Promise(res => {
        if (this.pc.iceGatheringState === 'complete') return res();
        const gatherT0 = performance.now();
        let usable = 0, settled = false;
        const done = () => {
          if (settled) return; settled = true;
          try { this.pc.removeEventListener('icegatheringstatechange', chk); } catch (e2) {}
          try { this.pc.removeEventListener('icecandidate', onCand); } catch (e2) {}
          clearInterval(tick); clearTimeout(cap);
          try { voiceCallMark('avatar_ice_gather', 'pass', { ms: Math.round(performance.now() - gatherT0), usable }); } catch (e2) {}
          res();
        };
        const maybe = () => {
          if (this.pc.iceGatheringState === 'complete') return done();
          if (usable > 0 && (performance.now() - gatherT0) >= 800) return done();
        };
        const chk = () => maybe();
        const onCand = (e) => {
          // host 候選只在同網段有用；能出門的是經 STUN（srflx）或中繼（relay）那幾條
          if (e && e.candidate && /typ (srflx|relay)/.test(String(e.candidate.candidate || ''))) usable += 1;
          maybe();
        };
        this.pc.addEventListener('icegatheringstatechange', chk);
        this.pc.addEventListener('icecandidate', onCand);
        const tick = setInterval(maybe, 200);
        const cap = setTimeout(done, 3000);
      });
      // 帶上目前選的角色（六角色 · 7/9）；角色不吃擬真引擎時服務會說不行 → 自動退回 2D 動畫
      // FlashHead 測試模式不帶角色（它目前只有測試臉、帶中文名會被拒連）——擬真女底圖入庫後再帶
      let _cq = '';
      try {
        if (faceEngine() === 'flashhead') {
          const _fc = flashheadCharFor(currentChar);   // 寧寧→a05、阿宏→a06；2D 角色回空＝不帶（服務用預設 a05）
          if (_fc) _cq = '&char=' + encodeURIComponent(_fc);
        } else if (typeof currentChar === 'string' && currentChar) {
          _cq = '&char=' + encodeURIComponent(currentChar);
        }
      } catch (e) {}
      const _leaseToken = CallControl.active && CallControl.active.call_token;
      // 優先用這通的短效通話票；沒有票才看本機有沒有開發用鑰匙（devAvatarKey），都沒有就不帶。
      const _devKey = _leaseToken ? '' : devAvatarKey();
      const _avatarAuth = _leaseToken ? ('token=' + encodeURIComponent(_leaseToken)) : (_devKey ? ('key=' + encodeURIComponent(_devKey)) : '');
      voiceCallMark('avatar_offer_requested', 'pass', { endpoint: u, authMode: _leaseToken ? 'call_token' : (_devKey ? 'dev_key' : 'none') });
      const r = await fetch(u + '/offer?' + _avatarAuth + _cq, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sdp: this.pc.localDescription.sdp, type: this.pc.localDescription.type }) });
      const a = await r.json();
      if (!r.ok || a.error) {
        this._lastError = a.code || ('http_' + r.status);
        throw new Error(a.error || 'avatar offer failed');
      }
      this._session = a.session || '';
      if (!this._session) { this._lastError = 'missing_session'; throw new Error('avatar session missing'); }
      voiceCallMark('avatar_offer_accepted', 'pass', { httpStatus: r.status });
      await this.pc.setRemoteDescription(a);
      // 聲音上行：App 自己開一條 WS 把語音送去雲端臉（下面 feed()/reset() 會用到）
      this.ws = new WebSocket(u.replace(/^http/, 'ws') + '/audio?' + _avatarAuth + '&session=' + encodeURIComponent(this._session));
      this.ws.binaryType = 'arraybuffer';
      this.ws.onmessage = event => {
        try {
          const msg = JSON.parse(String(event.data || ''));
          this._handlePcmAck(msg);
        } catch (e) {}
      };
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('avatar audio feed timeout')), 6000);
        this.ws.onopen = () => {
          clearTimeout(timer);
          this.on = true; this._feedReady = true;
          this._diagNote('聲音上行就緒');
          voiceCallMark('avatar_audio_feed_open', 'pass');
          this._notifyReady();
          resolve();
        };
        this.ws.onerror = () => { clearTimeout(timer); reject(new Error('avatar audio feed failed')); };
      });
      return true;
    } catch (e) {
      voiceCallFail('avatar_start', this._lastError || e, { endpoint: u });
      this.stop();
      return false;
    }
  },
  beginTurn(turn) {
    try {
      if (!this.on || !this.ws || this.ws.readyState !== 1) return;
      this.ws.send('reset');
      const id = Math.max(0, Number(turn) || 0);
      this._pendingPlayoutTurn = id;
      this._audioTurn = id;
      this._playoutArmedTurn = 0;
      this._directAckTurn = 0;
      this._playoutStatsBaseline = null;
      if (id) this.ws.send('turn:' + id);
    } catch (e) {}
  },
  beginDirectTurn(turn) {
    const id = Math.max(0, Number(turn) || 0);
    this._pendingPlayoutTurn = id;
    this._audioTurn = id;
    // Avatar ACK travels back on a different websocket and can beat the Voice
    // PCM event by a few milliseconds. Preserve that ACK for the same turn;
    // otherwise diagnostics would miss the real first WebRTC playout.
    if (this._directAckTurn !== id) this._playoutArmedTurn = 0;
    this._playoutStatsBaseline = null;
  },
  feed(buf) { try { if (this.on && this.ws && this.ws.readyState === 1) this.ws.send(buf); } catch (e) {} },
  reset() { try { if (this.on && this.ws && this.ws.readyState === 1) this.ws.send('reset'); } catch (e) {} },
  finish() { try { if (this.on && this.ws && this.ws.readyState === 1) this.ws.send('finish'); } catch (e) {} },
  _markFaceWebrtcPlayout(turn, basis) {
    if (!turn || this._pendingPlayoutTurn !== turn || this._playoutArmedTurn !== turn) return;
    this._pendingPlayoutTurn = 0;
    this._playoutArmedTurn = 0;
    if (window.MuneaVoiceDiagnostics) window.MuneaVoiceDiagnostics.markTurn(
      turn, 'webrtc_playout', { basis }
    );
    voiceCallMark('voice_turn_webrtc_playout', 'pass', { turn, basis });
  },
  async _probeFaceWebrtcPlayout(player) {
    const turn = this._pendingPlayoutTurn;
    if (!turn || this._playoutArmedTurn !== turn || this._playoutStatsBusy ||
        !player || player.muted || player.paused) return;
    const now = performance.now();
    if (now - (this._playoutStatsAt || 0) < 80) return;
    const receiver = this._faceAudReceiver;
    if (!receiver || !receiver.getStats) return;
    this._playoutStatsAt = now;
    this._playoutStatsBusy = true;
    try {
      let emitted = null;
      const stats = await receiver.getStats();
      stats.forEach(report => {
        if (report.type !== 'inbound-rtp' || (report.kind !== 'audio' && report.mediaType !== 'audio')) return;
        if (Number.isFinite(Number(report.jitterBufferEmittedCount))) {
          emitted = Math.max(Number(emitted) || 0, Number(report.jitterBufferEmittedCount));
        }
      });
      if (this._pendingPlayoutTurn !== turn || this._playoutArmedTurn !== turn || emitted === null) return;
      if (this._playoutStatsBaseline === null) {
        this._playoutStatsBaseline = emitted;
      } else if (emitted > this._playoutStatsBaseline) {
        this._markFaceWebrtcPlayout(turn, 'webrtc_jitter_buffer_emitted_player_active');
      }
    } catch (e) {
      // Safari versions without the counter still use the decoded-RMS path below.
    } finally {
      this._playoutStatsBusy = false;
    }
  },
  // 同線：把臉那條線多帶的聲音軌接到 faceAud 播出，並持續量音量（給 LiveVoice 3 秒保底判斷用）
  _attachFaceAudio(track) {
    try {
      const aud = document.getElementById('faceAud'); if (!aud) return;
      const ms = new MediaStream([track]);
      // faceAud 只做音量儀表；真正聲音固定由 faceVid 播放。
      // 如果這裡也解除靜音，同一遠端音軌會被兩個 media element 同時播放而重疊。
      aud.srcObject = ms; aud.muted = true;
      const p = aud.play(); if (p && p.catch) p.catch(() => {});
      this._diag('聲音到了（同線）');
      try {
        this._faceAudCtx = new AudioContext();
        const src = this._faceAudCtx.createMediaStreamSource(ms);
        const an = this._faceAudCtx.createAnalyser(); an.fftSize = 512;
        src.connect(an); this._faceAudAnalyser = an;   // 只接分析器、不接喇叭（聲音由 <audio> 播、這裡純量）
        const data = new Uint8Array(an.fftSize);
        this._faceAudMaxLevel = 0;
        const loop = () => {
          if (!this._faceAudAnalyser) return;
          an.getByteTimeDomainData(data);
          let s = 0; for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; s += v * v; }
          const rms = Math.sqrt(s / data.length);
          this._faceAudLevel = rms;
          if (rms > (this._faceAudMaxLevel || 0)) this._faceAudMaxLevel = rms;
          const player = document.getElementById('faceVid');
          if (rms > 0.015 && this._pendingPlayoutTurn &&
              this._playoutArmedTurn === this._pendingPlayoutTurn &&
              player && !player.muted && !player.paused) {
            const turn = this._pendingPlayoutTurn;
            this._markFaceWebrtcPlayout(turn, 'decoded_remote_audio_player_active');
          }
          this._probeFaceWebrtcPlayout(player);
          this._faceAudRaf = requestAnimationFrame(loop);
        };
        loop();
      } catch (e) {}
    } catch (e) {}
  },
  // ── 臉部影像流看門（2026-07-16 Edward 真機：嘴巴卡頓→整個畫面凍住不再動；伺服器 faceaudio_send_err=0
  //    ＝凍在 App 端影像流。既有恢復只有「ICE 變 failed 才重連」，幀流停掉但 ICE 還 connected 時沒人管）──
  // 判停邏輯：只在「有聲音輸出（speechActive＝LiveVoice 自己收到的音訊帳，不依賴臉）但連續 4 秒沒有新幀」
  // 時判 stall——靜默期引擎 idle feed 幀本來就疏、不累計、不誤判。
  _frameProgress() {
    const vid = document.getElementById('faceVid');
    if (!vid) return -1;
    // Long-lived iOS MediaStreams can stop updating the legacy decoded-frame
    // counters while frames are still being presented. The compositor callback
    // is the authoritative witness for the freeze watchdog.
    if ((this._presentedFrames || 0) > 0) return this._presentedFrames;
    try {
      if (vid.getVideoPlaybackQuality) {
        const q = vid.getVideoPlaybackQuality();
        if (q && typeof q.totalVideoFrames === 'number' && q.totalVideoFrames > 0) return q.totalVideoFrames;
      }
    } catch (e) {}
    if (typeof vid.webkitDecodedFrameCount === 'number' && vid.webkitDecodedFrameCount > 0) return vid.webkitDecodedFrameCount;
    return vid.currentTime || 0;   // 最後備援：MediaStream 的 currentTime（幀停走時多數瀏覽器跟著停）
  },
  _startFramePresentationProbe(vid) {
    if (!vid || typeof vid.requestVideoFrameCallback !== 'function') return;
    try {
      if (this._frameProbeHandle && this._frameProbeVideo &&
          typeof this._frameProbeVideo.cancelVideoFrameCallback === 'function') {
        this._frameProbeVideo.cancelVideoFrameCallback(this._frameProbeHandle);
      }
    } catch (e) {}
    this._frameProbeVideo = vid;
    this._presentedFrames = 0;
    const tick = (_now, metadata) => {
      if (!this.on || this._frameProbeVideo !== vid) return;
      const reported = Number(metadata && metadata.presentedFrames) || 0;
      this._presentedFrames = Math.max(this._presentedFrames + 1, reported);
      this._frameProbeHandle = vid.requestVideoFrameCallback(tick);
    };
    this._frameProbeHandle = vid.requestVideoFrameCallback(tick);
  },
  _armFaceWatch() {
    clearInterval(this._faceWatchT);
    try {
      const sessionKey = String((typeof activeChatSessionId !== 'undefined' && activeChatSessionId) || 'unknown');
      if (this._faceWatchSession !== sessionKey) { this._faceWatchSession = sessionKey; this._faceRebuilds = 0; this._faceFellBack = false; }
    } catch (e) {}
    this._faceStallMs = 0;
    this._faceProgressLast = -1;
    this._faceWatchT = setInterval(() => this._faceWatchTick(1000), 1000);
  },
  _faceWatchTick(stepMs) {
    if (!this.on) { clearInterval(this._faceWatchT); return; }
    const progress = this._frameProgress();
    if (progress !== this._faceProgressLast) { this._faceProgressLast = progress; this._faceStallMs = 0; return; }   // 有新幀＝健康
    if (!speechActive()) return;   // 只在「有聲音輸出但無新幀」時累計（靜默期 idle feed 幀疏、不算 stall）
    this._faceStallMs += stepMs;
    if (this._faceStallMs < 4000) return;
    this._faceStallMs = 0;
    voiceCallFail('face_stream_stalled', 'no_new_frames_4s_while_audio', { rebuilds: this._faceRebuilds || 0 });
    try { trackProductEvent('face_stream_stalled', { rebuilds: this._faceRebuilds || 0 }); } catch (e) {}
    try { this._diagNote(muneaT('avatar.forceFaceFrozen', '臉凍住(有聲4秒無新幀)'), true); } catch (e) {}
    // 正式 Gateway 把 Voice+Avatar 綁在同一張 lease。通話中關閉一條仍然 connected
    // 的 Avatar WebRTC，Avatar 會正確回報 component release，但舊總機會把整通標成
    // stale_lease，接著 App 就失去麥克風。正式通話只能做保留 transport 的視覺降級。
    if (CallControl.active) { this._fallbackVoiceOnly('stall_preserve_paired_lease'); return; }
    if ((this._faceRebuilds || 0) >= 2) { this._fallbackVoiceOnly('stall_after_rebuilds'); return; }   // 重建額度用完 → 降級純語音
    this._faceRebuilds = (this._faceRebuilds || 0) + 1;
    this._rebuildFace();
  },
  // 重建臉部連線：沿用「第一通線路 failed 自救」同一條路（refreshToken → 重新 /offer → 補亮）。
  _rebuildFace() {
    try { this.stop(); } catch (e) {}
    setTimeout(() => {
      if (typeof callConnected !== 'undefined' && !callConnected && !callDialing) return;   // 已掛斷就不重連
      const resume = CallControl.active ? CallControl.refreshToken() : Promise.resolve();
      resume.then(() => Avatar.start()).then(ok => {
        if (!ok) { Avatar._fallbackVoiceOnly('rebuild_failed'); return; }
        try {   // 通話已開場、臉重新加入：補亮會動的臉那層（開場那步早跑過、這裡自己補）
          Avatar.showLiveFrame();
          FaceIdle.stop();
        } catch (e) {}
      }).catch(() => { try { Avatar._fallbackVoiceOnly('rebuild_failed'); } catch (e) {} });
    }, 800);
  },
  // 降級成純語音繼續通話：同線聲音改走本地播放、隱藏活臉、立繪待機頂上。
  // 注意：正式 paired lease 中不可 close Avatar transport；close 會被總機視為整通釋放。
  _fallbackVoiceOnly(reason) {
    if (this._faceFellBack) return;
    this._faceFellBack = true;
    voiceCallMark('face_fallback_voice_only', 'pass', { reason: String(reason || 'face_stream_stalled'), rebuilds: this._faceRebuilds || 0 });
    try { trackProductEvent('face_fallback_voice_only', { reason: String(reason || ''), rebuilds: this._faceRebuilds || 0 }); } catch (e) {}
    try { this._diagNote(muneaT('avatar.forceFaceGiveUp', '臉救不回→降級純語音繼續'), true); } catch (e) {}
    // 關鍵：同線模式的聲音出口在臉那條線上——不切回本地播放，臉一收聲音會跟著死。
    try {
      if (typeof LiveVoice !== 'undefined' && LiveVoice._sameLine) {
        LiveVoice._sameLineFellBack = true;
        try { localStorage.setItem('munea.sameLineFellBack', String(Date.now())); } catch (e) {}
      }
    } catch (e) {}
    try { const _fa = document.getElementById('faceAud'); if (_fa) _fa.muted = true; } catch (e) {}
    try {
      const _fv = document.getElementById('faceVid');
      if (_fv) {
        _fv.muted = true;
        _fhComposite(false, _fv);
      }
      const _bg = document.querySelector('#chat .face-bg');
      if (_bg) _bg.classList.remove('livevid');
    } catch (e) {}
    try { clearInterval(this._faceWatchT); } catch (e) {} this._faceStallMs = 0;
    // 故意不呼叫 this.stop()：保留 pc/ws/session，直到使用者真的掛斷才釋放 paired lease。
    voiceCallMark('avatar_transport_preserved', 'pass', { reason: String(reason || '') });
    try { FaceIdle.start(); } catch (e) {}   // 立繪待機動畫頂上，不留凍格
    try { setLocalizedRuntimeHint('audioOnlyFallback'); } catch (e) {}
  },
  stop() {
    this.on = false;
    this._pendingPlayoutTurn = 0; this._audioTurn = 0; this._playoutArmedTurn = 0; this._directAckTurn = 0;
    this._playoutStatsBaseline = null; this._playoutStatsBusy = false; this._playoutStatsAt = 0;
    this._videoReady = false; this._feedReady = false; this._readyNotified = false;
    try { clearInterval(this._faceWatchT); } catch (e) {} this._faceStallMs = 0;   // 臉部看門一起收
    try {
      if (this._frameProbeHandle && this._frameProbeVideo &&
          typeof this._frameProbeVideo.cancelVideoFrameCallback === 'function') {
        this._frameProbeVideo.cancelVideoFrameCallback(this._frameProbeHandle);
      }
    } catch (e) {}
    this._frameProbeHandle = 0; this._frameProbeVideo = null; this._presentedFrames = 0;
    try { if (this.ws) this.ws.close(); } catch (e) {}
    try { if (this.pc) this.pc.close(); } catch (e) {}
    this.ws = this.pc = null; this._session = '';
    const vid = document.getElementById('faceVid');
    if (vid) { try { vid.srcObject = null; } catch (e) {} }
    this._renderStream = null;
    this._faceAudReceiver = null;
    // 同線收聲一起收
    try { if (this._faceAudRaf) cancelAnimationFrame(this._faceAudRaf); } catch (e) {}
    this._faceAudAnalyser = null; this._faceAudRaf = 0; this._faceAudLevel = 0; this._faceAudMaxLevel = 0;
    try { if (this._faceAudCtx) this._faceAudCtx.close(); } catch (e) {}
    this._faceAudCtx = null;
    const aud = document.getElementById('faceAud'); if (aud) { try { aud.srcObject = null; } catch (e) {} }
    const bg = document.querySelector('#chat .face-bg'); if (bg) bg.classList.remove('livevid');
    _fhComposite(false, document.getElementById('faceVid'));   // 掛斷＝收全身合成、活臉歸位、照片回來
  },
};
window.MuneaAvatar = Avatar;
// 有真影格在播才蓋上照片（無縫接手；斷了自動退回照片）
document.addEventListener('DOMContentLoaded', () => {
  const vid = document.getElementById('faceVid');
  if (vid) vid.addEventListener('playing', () => {
    // 會動的臉線路通了＝「臉就緒」候選。⚠ 第一通冷開機時 'playing' 會在「真畫面到之前」就響，
    // 這時亮出來＝整屏粉紅（空畫面被手機渲染成粉色、Edward 2026-07-11 真機抓到）。
    // 修法：等到「真的解出第一格畫」（畫面有寬度＋播放時間有在走）才發就緒信號。
    const _confirmRealFrame = (tries) => {
      if (vid.videoWidth > 0 && vid.currentTime > 0.05) {
        Avatar._facePlaying = true;
        Avatar._videoReady = true;
        Avatar._startFramePresentationProbe(vid);
        voiceCallMark('avatar_first_frame', 'pass', { width: vid.videoWidth, height: vid.videoHeight });
        Avatar._notifyReady();
        Avatar._armFaceWatch();   // 首幀確認就開臉部看門（重建成功回來也會重新武裝）：有聲 4 秒無新幀＝凍住
        return;
      }
      if (tries > 0) setTimeout(() => _confirmRealFrame(tries - 1), 250);   // 最多再等 25 秒（冷開機窗）——沒真畫面就不亮、待機動畫繼續頂著
    };
    _confirmRealFrame(100);
  });
});

const LiveVoice = {
  ws: null, ac: null, mic: null, proc: null, playCtx: null, playHead: 0, on: false,
  micLevel: 0, playLevel: 0, onCaption: null, onReady: null, micOpen: false, _openMicAfterGreet: false, _capBuf: '',
  _openingCaptureActive: false, _openingCapture: null, _openingVoiceDetectedAt: 0, _openingHeardShown: false,
  _primePipelinePromise: null, _primeCancelled: false,
  _faceDirect: false, _faceDirectRequested: false, _faceDirectSession: '', _faceDirectTurn: 0,
  _requestFaceDirect() {
    const callToken = CallControl.active && CallControl.active.call_token;
    const session = Avatar._session || '';
    const url = getAvatarUrl();
    if (!this._sameLine || !callToken || !Avatar.on || !session || !url ||
        !this.ws || this.ws.readyState !== 1) return false;
    if (this._faceDirectRequested && this._faceDirectSession === session) return true;
    try {
      this._faceDirect = false;
      this._faceDirectRequested = true;
      this._faceDirectSession = session;
      this.ws.send(JSON.stringify({ type: 'faceaudio', on: true, url, session }));
      voiceCallMark('voice_face_direct_requested', 'pass', { endpoint: url });
      return true;
    } catch (e) {
      this._faceDirectRequested = false;
      this._faceDirectSession = '';
      voiceCallFail('voice_face_direct_requested', e);
      return false;
    }
  },
  _beginOpeningCapture() {
    if (this._openingCaptureActive && this._openingCapture) return;
    const policy = window.MuneaVoiceTurnPolicy;
    this._openingCaptureActive = true;
    this._openingCapture = policy && typeof policy.createOpeningCapture === 'function'
      ? policy.createOpeningCapture() : null;
    this._openingVoiceDetectedAt = 0;
    this._openingHeardShown = false;
  },
  prime() {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this._micUnavailableReason = (!window.isSecureContext && !['localhost', '127.0.0.1'].includes(location.hostname))
          ? 'https_required'
          : 'media_unavailable';
        return false;
      }
      if (!this.playCtx || this.playCtx.state === 'closed') this.playCtx = new AudioContext({ sampleRate: 24000 });
      this.playHead = this.playCtx.currentTime;
      if (!this.ac || this.ac.state === 'closed') this.ac = new AudioContext();
      this._primeCancelled = false;
      this._beginOpeningCapture();
      this._resumeAudio();
      const currentTrack = this.mic && this.mic.getAudioTracks && this.mic.getAudioTracks()[0];
      const pipelineAlive = !!(this.proc && currentTrack && currentTrack.readyState === 'live');
      if (!pipelineAlive && !this._primeMicPromise) {
        this._primeMicPromise = navigator.mediaDevices.getUserMedia({ audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
          channelCount: { ideal: 1 },
          sampleRate: { ideal: 48000 },
          } })
          .then(stream => ({ stream })).catch(error => ({ error }));
      }
      // Start the real microphone graph inside the original user gesture,
      // before account/Gateway/Voice waits.  micOpen remains false, so the
      // processor keeps only the bounded local opening buffer and sends no
      // private speech until the authenticated Voice socket is ready.
      if (!pipelineAlive && !this._primePipelinePromise) {
        this._primePipelinePromise = this._setupMicPipeline(this._primeMicPromise, true);
      }
      return true;
    } catch (e) { return false; }
  },
  _resumeAudio() {
    // iPhone 切到背景再回來，聲音引擎會停在 'interrupted'（只有 iPhone 有這個狀態）；
    // 原本只救 'suspended'，被打斷的引擎就一直停著。
    [this.ac, this.playCtx, CallChime._ctx].forEach(ctx => {
      try { if (ctx && (ctx.state === 'suspended' || ctx.state === 'interrupted')) { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); } } catch (e) {}
    });
  },
  // ── 撥號前確認聲音引擎的時鐘真的在走（2026-11-16）──────────────────────────
  // 11/13 真機（1.0.71）：App 從背景回來後的下一通，引擎自稱 running、麥克風 live，
  // 但時鐘停在 0、一包都送不出去，撥出去 18 秒後整通被收掉；#660 的「換一顆新引擎」
  // 時鐘一樣不走。所以改成：向總機叫號之前先量時鐘，不走就由輕到重一層一層救，
  // 每層做完重新量；全部沒用才請使用者把 App 關掉重開（目前唯一有真機證據的解法）。
  // 順序與量測在 voice-audio-clock.js；這裡只提供每一層的實際動作。
  _audioSessionPlugin() {
    const p = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AudioSession;
    return (p && typeof p.reactivate === 'function') ? p : null;
  },
  _audioClockWait(promise, ms) {
    return Promise.race([
      Promise.resolve(promise).catch(() => null),
      new Promise(resolve => setTimeout(() => resolve(null), ms)),
    ]);
  },
  // 第 1 層的動作：暫停再恢復。WebKit 已知「狀態 running、時鐘不走」時這招有效；
  // resume() 在這種狀況可能永遠不回來，所以每一步都限時，不能卡住撥號。
  async _audioClockKick() {
    const contexts = [this.ac, this.playCtx, CallChime._ctx].filter(ctx => ctx && ctx.state !== 'closed');
    await Promise.all(contexts.map(async ctx => {
      try { if (ctx.state === 'running') await this._audioClockWait(ctx.suspend(), 250); } catch (e) {}
      try { await this._audioClockWait(ctx.resume(), 250); } catch (e) {}
    }));
  },
  // 第 4 層的動作：網頁這層整組重來——停掉所有軌道、關掉舊引擎，再重新要麥克風＋建新引擎。
  async _audioClockRebuild() {
    if (this._primeCancelled) return { primed: false };   // 使用者已取消：不可以再把麥克風打開
    try { if (this.proc) this.proc.disconnect(); } catch (e) {}
    try { if (this._micSrc) this._micSrc.disconnect(); } catch (e) {}
    try { if (this.mic) this.mic.getTracks().forEach(t => t.stop()); } catch (e) {}
    try { if (this.ac) this.ac.close(); } catch (e) {}
    try { if (this.playCtx) this.playCtx.close(); } catch (e) {}
    try { if (CallChime._ctx) CallChime._ctx.close(); } catch (e) {}
    this.proc = this._micSrc = this.mic = this.ac = this.playCtx = null;
    this._avAnalyser = null; this._playGain = null; CallChime._ctx = null;
    this._primeMicPromise = null; this._primePipelinePromise = null;
    CallChime.arm();
    if (!this.prime()) return { primed: false };
    const pipeline = await this._audioClockWait(this._primePipelinePromise, 4000);
    return { primed: true, microphone: !!(pipeline && pipeline.ok) };
  },
  _audioClockLayers() {
    return [
      { name: 'web_suspend_resume', run: () => this._audioClockKick() },
      {
        // iPhone 16.4 起網頁可以指定聲音工作階段類型；切一次等於請系統重新設定收放音。
        name: 'web_audio_session',
        available: () => !!(navigator.audioSession && 'type' in navigator.audioSession),
        run: async () => {
          const session = navigator.audioSession;
          const before = String(session.type || '');
          try { session.type = 'auto'; } catch (e) {}
          session.type = 'play-and-record';
          await this._audioClockKick();
          return { before, after: String(session.type || '') };
        },
      },
      {
        // 原生層：請 App 外殼把系統的聲音工作階段重新走一次（AudioSessionPlugin.swift）。
        name: 'native_audio_session',
        available: () => !!this._audioSessionPlugin(),
        run: async () => {
          const res = await this._audioClockWait(this._audioSessionPlugin().reactivate(), 2500);
          await this._audioClockKick();
          if (!res) return { answered: false };
          return {
            answered: true, pulsed: !!res.pulsed, failedStep: String(res.failedStep || ''), errorCode: Number(res.errorCode) || 0,
            captureBefore: String(res.captureBefore || ''), captureAfter: String(res.captureAfter || ''), unmuted: !!res.unmuted,
          };
        },
      },
      { name: 'web_rebuild', run: () => this._audioClockRebuild() },
    ];
  },
  async ensureAudioClock() {
    const Clock = window.MuneaVoiceAudioClock;
    if (!Clock || typeof Clock.ensure !== 'function') return { ok: true, outcome: 'no_module' };
    // 先等麥克風接好再量：剛要到麥克風那一下系統會重設收放音，太早量會誤判。
    // 第一次用要等使用者按「允許」，等太久就不量、照原本流程走。
    const pipelinePromise = this._primePipelinePromise;
    const pipeline = pipelinePromise ? await this._audioClockWait(pipelinePromise, 4000) : { ok: true };
    if (this._primeCancelled || !this.ac) return { ok: true, outcome: 'cancelled' };
    if (!pipeline || !pipeline.ok) {
      voiceCallMark('audio_clock_preflight', 'skipped', { reason: pipeline ? 'microphone_unavailable' : 'microphone_pending' });
      return { ok: true, outcome: 'skipped' };
    }
    const events = {
      stalled: 'voice_audio_clock_stalled',
      step: 'voice_audio_clock_step',
      recovered: 'voice_audio_clock_recovered',
      unrecovered: 'voice_audio_clock_unrecovered',
    };
    const report = (kind, details) => {
      const props = Object.assign({}, details);
      // 原生層回來的小物件攤平成一層，後台好查；只有狀態，沒有任何聲音內容
      if (props.detail && typeof props.detail === 'object') Object.assign(props, props.detail);
      delete props.detail;
      if (kind === 'stalled') {
        const track = this.mic && this.mic.getAudioTracks && this.mic.getAudioTracks()[0];
        Object.assign(props, {
          audioState: this.ac ? this.ac.state : null,
          playState: this.playCtx ? this.playCtx.state : null,
          chimeState: CallChime._ctx ? CallChime._ctx.state : null,
          playTime: this.playCtx ? +Number(this.playCtx.currentTime || 0).toFixed(2) : null,
          trackState: track ? track.readyState : null,
          trackMuted: track ? !!track.muted : null,
          sinceForegroundMs: this._foregroundAt ? Date.now() - this._foregroundAt : null,
          nativeLayer: !!this._audioSessionPlugin(),
          webSessionType: navigator.audioSession ? String(navigator.audioSession.type || '') : 'unsupported',
        });
        // 原生層看到的麥克風狀態（進背景前／回前景時／現在）一起附上；問不到就照送，不等它
        const plugin = this._audioSessionPlugin();
        if (plugin && typeof plugin.status === 'function') {
          this._audioClockWait(plugin.status(), 800).then(native => {
            if (native) Object.assign(props, {
              capture: String(native.capture || ''), captureAtResign: String(native.captureAtResign || ''),
              captureAtResume: String(native.captureAtResume || ''), resumeUnmuted: !!native.resumeUnmuted,
            });
            try { trackProductEvent(events[kind], props); } catch (e) {}
          });
          return;
        }
      }
      try { trackProductEvent(events[kind], props); } catch (e) {}
    };
    const result = await Clock.ensure({
      measure: () => Clock.measure(this.ac),
      layers: this._audioClockLayers(),
      report,
      isCancelled: () => !!this._primeCancelled,
    });
    if (result.outcome === 'healthy') {
      voiceCallMark('audio_clock_preflight', 'pass', { waitedMs: result.first && result.first.waitedMs });
    } else if (result.outcome === 'recovered') {
      voiceCallMark('audio_clock_preflight', 'pass', { recoveredBy: result.recoveredBy, trail: result.trail, totalMs: result.totalMs });
    } else if (result.outcome === 'unrecovered') {
      voiceCallFail('audio_clock_preflight', 'audio_clock_stuck', { trail: result.trail, totalMs: result.totalMs, audioState: this.ac && this.ac.state });
    } else if (result.outcome === 'not_running_passthrough') {
      // 引擎不是 running（例如還在等使用者點一下）：不擋撥號，交給既有的「點一下畫面」處理
      voiceCallMark('audio_clock_preflight', 'fallback', { trail: result.trail, totalMs: result.totalMs, audioState: this.ac && this.ac.state });
    }
    return result;
  },
  _setMicOpen(open) {
    this.micOpen = !!open && !micMuted;   // 他關著麥克風時斷線重接，不可以自己打開（畫面寫著「我聽不到」）
    clearTimeout(this._micWatchT);
    if (!this.micOpen) return;
    this._resumeAudio();
    const sentAtOpen = this._micPackets || 0;
    this._micWatchT = setTimeout(() => {
      if (!this.micOpen || (this._micPackets || 0) > sentAtOpen) return;
      this._resumeAudio();
      try { trackProductEvent('voice_mic_stalled', { audioState: this.ac && this.ac.state, trackState: this.mic && this.mic.getAudioTracks()[0] && this.mic.getAudioTracks()[0].readyState }); } catch (e) {}
      // 軌已經被系統結束（例：拿下藍牙耳機）：叫醒引擎沒用，先自己把麥克風要回來；
      // 要不回來 _recoverMicMidCall 會自己接上「請點一下畫面」。軌還好好的就照舊只提示。
      const verdict = this._micRecoveryDecision();
      if (verdict.cause) this._recoverMicMidCall('mic_watch');
      if (!verdict.rebuild) this._showMicTapHint();
    }, 1800);
  },
  // 「請點一下畫面」＋點了之後的處理（開麥看門、通話中復原失敗都走這裡）。
  _showMicTapHint() {
    setLocalizedRuntimeHint('microphoneTapToResume');
    this._micTapHintShown = true;
    if (this._micGestureBound) return;
    this._micGestureBound = true;
    const recover = () => {
      this._micGestureBound = false;
      this._micTapHintShown = false;
      this._resumeAudio();
      // 軌已經不是 live：趁這一下點擊把麥克風重新要回來（親手點的不受自動重建的次數與間隔限制）
      this._recoverMicMidCall('tap', { userGesture: true });
      setLocalizedRuntimeHint('listening');
    };
    try { document.getElementById('chat').addEventListener('click', recover, { once: true }); } catch (e) {}
  },
  _sendMicBuffer(buf) {
    if (!this.ws || this.ws.readyState !== 1 || !buf) return;
    this._watchUplink(this.ws, buf.byteLength || 0);
    this.ws.send(buf);
    this._micPackets = (this._micPackets || 0) + 1;
    if (!this._firstMicPacketRecorded) {
      this._firstMicPacketRecorded = true;
      voiceCallMark('microphone_first_packet', 'pass', { bytes: buf.byteLength || 0, silent: buf === this._silentBuf });
    }
  },
  // 線兩頭都死掉時不會有斷線通知，畫面會一直停在「在聽」（12/29 重演：等了一分鐘都沒發現）。
  // 看得出來的只有：連續 15 秒，一點聲音都沒有真的送出去。只要還有在送，再慢、積再多都不切。
  // 不能再短：上傳塞 8～12 秒會自己好，太早重接會弄丟他剛講的那句。
  // 不能只看積壓有沒有變少：剛送出的那塊會先算進去，慢線也會越積越多，兩種都會誤切。
  _watchUplink(ws, bytes) {
    const now = Date.now(), up = ws._uplink || (ws._uplink = { given: 0, gone: -1, at: now, moved: now });
    const gone = up.given - (ws.bufferedAmount || 0);   // 真的離開手機的量
    if (gone > up.gone || now - up.at > 1000) up.moved = now;   // 停送過一陣子（她在講話）就重新算
    up.gone = gone; up.at = now; up.given += bytes;   // 只跟上一次比：插話這類文字也會積在裡面，跟最高點比會誤切慢線
    if (now - up.moved < 15000) return;
    up.moved = now;
    // 死掉的線叫它關也等不到回音，直接走斷線那條路，會自動接回來。排到下一輪，不讓正在送聲音的那段程式跑到一半線就不見
    setTimeout(() => ws.onclose({ code: 0, reason: 'uplink_stuck', wasClean: false }), 0);
  },
  _markOpeningHeard(source, peakRms, threshold) {
    if (this._openingHeardShown || (this._playbackTurn || 0) > 0) return;
    this._openingHeardShown = true;
    setLocalizedRuntimeHint('heard');
    voiceCallMark('opening_user_voice_acknowledged', 'pass', {
      source: source || 'microphone',
      peakRms: +Math.max(0, Number(peakRms) || 0).toFixed(4),
      threshold: +Math.max(0, Number(threshold) || 0).toFixed(4),
    });
  },
  _noteUserMicActivity(rms, frameMs, speakerActive) {
    if (speakerActive || !this.micOpen) { this._userSpeechMs = 0; return; }
    const floor = Math.max(0, Number(this._bargeState && this._bargeState.noiseFloor) || 0.006);
    // 2026-08-12 底線 0.018→0.024（Edward 1.0.68 實機「收音太敏感」＋當晚總帳實證）：
    // 那通 160 秒裡「偵測到人聲」35 次、其中 13 次等了 4 秒一個字都認不出＝環境聲
    // （電視/回音殘響）在 0.02~0.04 這帶反覆觸發「聽到了」提示與插話候選；他真正
    // 講話的音量都在 0.06~0.12。0.024 切在兩群中間：小聲講話（0.03+）照樣過，
    // 底噪那帶不再一直誤報。安靜房間的自適應底噪乘 3 本來就會把門檻抬高，這裡
    // 只動「最低保證」那一格。
    const threshold = Math.min(0.04, Math.max(0.024, floor * 3));
    if (rms >= threshold) {
      this._lastHumanVoiceAt = Date.now();
      this._userSpeechQuietMs = 0;
      this._userSpeechMs = (this._userSpeechMs || 0) + frameMs;
      this._userSpeechPeak = Math.max(this._userSpeechPeak || 0, rms);
      if (!this._userSpeechLatched && this._userSpeechMs >= 150) {
        this._userSpeechLatched = true;
        this._pendingUserSpeech = { startedAt: performance.now(), peakRms: this._userSpeechPeak, threshold };
        this._markOpeningHeard('live_microphone', this._userSpeechPeak, threshold);
        try { trackProductEvent('voice_user_speech_detected', { peakRms: +this._userSpeechPeak.toFixed(4), threshold: +threshold.toFixed(4) }); } catch (e) {}
        clearTimeout(this._userSpeechWatchT);
        this._userSpeechWatchT = setTimeout(() => {
          const pending = this._pendingUserSpeech;
          if (!pending) return;
          this._pendingUserSpeech = null;
          try { trackProductEvent('voice_user_speech_unrecognized', { waitMs: Math.round(performance.now() - pending.startedAt), peakRms: +pending.peakRms.toFixed(4), queuedBytes: (this.ws && this.ws.bufferedAmount) || 0 }); } catch (e) {}
        }, 4000);
      }
      return;
    }
    this._userSpeechMs = Math.max(0, (this._userSpeechMs || 0) - frameMs * 1.5);
    if (!this._userSpeechLatched) return;
    this._userSpeechQuietMs = (this._userSpeechQuietMs || 0) + frameMs;
    if (this._userSpeechQuietMs >= 600) {
      this._userSpeechLatched = false;
      this._userSpeechQuietMs = 0;
      this._userSpeechPeak = 0;
    }
  },
  _ackUserSpeech() {
    const pending = this._pendingUserSpeech;
    if (!pending) return;
    this._pendingUserSpeech = null;
    clearTimeout(this._userSpeechWatchT);
    try { trackProductEvent('voice_user_speech_recognized', { waitMs: Math.round(performance.now() - pending.startedAt), peakRms: +pending.peakRms.toFixed(4) }); } catch (e) {}
  },
  _takeAssistantAudio(data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 2 || data.byteLength % 2 !== 0) return null;
    if (this._assistantAudioStarted) return data;
    if (!this._assistantAudioPending) this._assistantAudioPending = [];
    this._assistantAudioPending.push(new Uint8Array(data));
    this._assistantAudioPendingBytes = (this._assistantAudioPendingBytes || 0) + data.byteLength;
    if (this._assistantAudioPendingBytes < 960) {
      if (!this._tinyAudioRecorded) {
        this._tinyAudioRecorded = true;
        try { trackProductEvent('voice_tiny_audio_buffered', { bytes: this._assistantAudioPendingBytes, minimumBytes: 960 }); } catch (e) {}
      }
      return null;
    }
    const combined = new Uint8Array(this._assistantAudioPendingBytes);
    let offset = 0;
    this._assistantAudioPending.forEach(chunk => { combined.set(chunk, offset); offset += chunk.byteLength; });
    this._assistantAudioPending = [];
    this._assistantAudioPendingBytes = 0;
    this._assistantAudioStarted = true;
    return combined.buffer;
  },
  _resetAssistantAudioGate() {
    this._assistantAudioPending = [];
    this._assistantAudioPendingBytes = 0;
    this._assistantAudioStarted = false;
    this._tinyAudioRecorded = false;
  },
  _resetBargeInDetector() {
    const policy = window.MuneaVoiceTurnPolicy;
    const floor = this._bargeState && this._bargeState.noiseFloor;
    this._bargeState = policy ? policy.createState(floor) : null;
    this._bargePreRoll = [];
    this._bargeInActive = false;
    this._bargeProposalPending = false;
    this._bargeSpeechOnsetAt = 0;
    this._duckPreRoll = [];
    this._duckPostRoll = [];
  },
  _stopAssistantPlayback() {
    clearTimeout(this._speakTimer);
    (this._srcs || []).forEach(source => { try { source.stop(); } catch (e) {} });
    this._srcs = [];
    if (this.playCtx) this.playHead = this.playCtx.currentTime;
    this.playLevel = 0; this._mouthLevels = [];
    if (this._mouthWords) this._mouthWords.clear();
    this.speaking = false;
    this._playoutUntil = performance.now();
    this._newAvatarTurn = true;
    this._turnHasScheduledAudio = false;
    this._capBuf = '';
    this._resetAssistantAudioGate();
    this._setFaceAudioMuted(true);
    Avatar.reset();
  },
  _ensureLocalPlaybackGain() {
    if (!this.playCtx || this.playCtx.state === 'closed') return null;
    if (this._playGain && this._playGain.context === this.playCtx) return this._playGain;
    try {
      const gain = this.playCtx.createGain();
      gain.gain.value = 1;
      gain.connect(this._avAnalyser || this.playCtx.destination);
      this._playGain = gain;
      return gain;
    } catch (e) { return null; }
  },
  // 收集一小段持續人聲，再交給 Voice 判斷是不是插話（2026-08-11）。
  //
  // 為什麼要多這一關：Edward 8/8 真機「整句話頻繁出現斷字、卡住一個字跳針」。
  // 舊行為＝一判定你插話就硬停播放＋清空臉那邊的緩衝，代價是**要重新囤半秒才出得了聲**。
  // 判對了沒事（你本來就要講話），**判錯了就是斷字**——而在手機開擴音的情況下，
  // 她自己的聲音繞回麥克風本來就容易被誤判。
  //
  // 1.0.62 證明「先壓低 24dB」仍是可聽的斷字：手機擴音的回音會反覆觸發候選，
  // 即使 Voice 最後拒絕，使用者已經先聽到每句被壓扁。候選期不准碰播放；只有
  // Voice 回 barge_in_ack accepted 後才停止聲音，讓伺服器成為唯一裁決者。
  _maybeBargeIn(rms, threshold, sustainMs, preRoll, detectedSpeechMs) {
    if (this._bargeInActive || this._duckPendingAt) return;
    const policy = window.MuneaVoiceTurnPolicy;
    // 第一步只收證據，不壓音量、不砍話、不清緩衝。
    this._duckPendingAt = performance.now();
    this._duckPreRoll = Array.isArray(preRoll) ? preRoll.slice() : [];
    this._duckPostRoll = [];
    voiceCallMark('barge_in_candidate_observing', 'pass', { rms: Math.round(rms*1000)/1000, sustainMs, playbackChanged: false });
    var self=this;
    // 第二步：再看短暫確認窗。真人插話會持續講；回音殘響撐不了那麼久。
    const confirmMs = policy ? policy.DEFAULTS.duckConfirmMs : 110;
    this._duckConfirmT = setTimeout(function(){
      self._duckPendingAt = 0;
      // This is only a proposal trigger. The App never decides who spoke and
      // never cuts playback here; the Voice speaker arbiter owns the verdict.
      if (self._duckPostRoll.length >= 3) {
        const confirmedSpeechMs = self._bargeSpeechOnsetAt
          ? Math.max(0, performance.now() - self._bargeSpeechOnsetAt)
          : Math.max(0, Number(detectedSpeechMs) || 0) + confirmMs;
        const evidence = self._duckPreRoll.concat(self._duckPostRoll);
        self._beginBargeIn(
          rms, threshold, sustainMs, evidence, confirmedSpeechMs,
          self._duckPostRoll.length,
        );   // 送候選；是否為真人插話只由 Voice 裁決
      } else {
        voiceCallMark('barge_in_candidate_abandoned', 'pass', { recoveredMs: confirmMs });
      }
    }, confirmMs);
  },
  _beginBargeIn(rms, threshold, sustainMs, preRoll, detectedSpeechMs, postDuckFrames = 0) {
    if (this._bargeInActive || this._bargeProposalPending) return;
    this._bargeProposalPending = true;
    try { clearTimeout(this._duckConfirmT); } catch (e) {}
    this._duckPendingAt = 0;
    const policy = window.MuneaVoiceTurnPolicy;
    // Two-phase barge-in: ask the server to buffer the following evidence,
    // deliver the retained microphone onset, then commit the interruption.
    // WebSocket ordering guarantees the server judges after hearing evidence.
    const evidence = Array.isArray(preRoll) ? preRoll : [];
    const payload = {
      rms: +rms.toFixed(4),
      candidate_threshold: +threshold.toFixed(4),
      sustain_ms: Math.max(0, Number(sustainMs) || 0),
      evidence_frames: evidence.length,
      // Candidate observation no longer ducks playback. Declaring these as
      // post-duck evidence would make Voice use the lower quiet-room threshold
      // on loudspeaker echo and recreate the self-interruption server-side.
      post_duck_frames: 0,
      candidate_tail_frames: Math.max(0, Number(postDuckFrames) || 0),
      post_duck_sustain_ms: policy ? policy.DEFAULTS.duckEvidenceMs : 80,
      detected_speech_ms: Math.round(Math.max(0, Number(detectedSpeechMs) || 0)),
      timing_basis: 'audio_callback_estimate',
      playback_unchanged: true,
    };
    try { this.ws.send(JSON.stringify({ type: 'barge_in_start', ...payload })); } catch (e) {}
    evidence.forEach(frame => this._sendMicBuffer(frame));
    try { this.ws.send(JSON.stringify({ type: 'barge_in', ...payload })); } catch (e) {}
    try { trackProductEvent('voice_barge_in_candidate', payload); } catch (e) {}
    voiceCallMark('barge_in_candidate_sent', 'pass', {
      detectedSpeechMs: payload.detected_speech_ms,
      openingGuard: payload.sustain_ms > ((policy && policy.DEFAULTS.sustainMs) || 150),
      timingBasis: payload.timing_basis,
    });
  },
  // 開場誰先說（2026-11-05 Edward 拍板 A，推翻 8/8 的「使用者先說」）：
  // 8/8 那次是因為她的招呼要繞雲端顯示卡算嘴型、接通後像當機；臉改在手機上畫之後這個理由不在了，
  // 而長輩接通後一片安靜，容易以為沒接通或不知道要說什麼。所以接通就請她先開口：
  // 有家人託她轉達就先轉達，沒有就一句稱呼＋問候。使用者搶先說話，伺服器那 1 秒會讓他先。
  greet() {
    try {
      if (!(this.ws && this.ws.readyState === 1)) return;
      const relay = this._pendingRelay || null;
      // 2026-11-05 Edward 拍板 A：改回她先開口（一句稱呼＋問候）。8/8 改成「使用者先說」的理由是
      // 招呼要繞雲端顯示卡算嘴型、接通後像當機；臉改在手機上畫之後這個理由已不存在。
      // 伺服器收到後先等 1 秒：這 1 秒內使用者已經開口，就不招呼、讓他先說（_warm_then_greet）。
      // 2026-12-21：沒有家人的話要轉達，就看今天有沒有一件事該先關心（藥吃了沒、要看醫生）。
      careAskedSlot = '';
      this._careHint = relay ? null : careOpeningHint();
      this.ws.send(JSON.stringify({ type: 'greet', relay, care: this._careHint }));
      voiceCallMark('greeting_requested', 'pass', { reason: relay ? 'family_relay' : (this._careHint ? 'care' : 'opening') });
    } catch (e) { voiceCallFail('greeting_requested', e); }
  },   // 她先開口：有家人傳話先轉達，沒有就一句稱呼＋問候（使用者 1 秒內先說就讓他）
  async prepareRelay() {
    if (this._pendingRelay) return this._pendingRelay;
    this._relaySpokenId = null;
    try { this._pendingRelay = await claimNextFamilyRelay(); } catch (e) { this._pendingRelay = null; }
    return this._pendingRelay;
  },
  async _finishRelay(action) {
    const relay = this._pendingRelay;
    if (!relay || this._relayFinishing) return false;
    this._relayFinishing = true;
    let ok = false;
    try { ok = await finishFamilyRelayClaim(relay, action); } catch (e) {}
    this._relayFinishing = false;
    if (ok || action === 'release') this._pendingRelay = null;
    if (action === 'ack' && ok) {
      this._relaySpokenId = null;
      try {
        const receipts = JSON.parse(localStorage.getItem('munea.familyRelayReceipts') || '{}') || {};
        delete receipts[relay.id]; localStorage.setItem('munea.familyRelayReceipts', JSON.stringify(receipts));
      } catch (e) {}
    } else if (action === 'ack' && this._pendingRelay) {
      clearTimeout(this._relayAckRetry);
      this._relayAckRetry = setTimeout(() => this._finishRelay('ack'), 5000);
    }
    return ok;
  },
  nudge(level) { try { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ type: 'nudge', level: level || 1 })); } catch (e) {} },   // 使用者一直沒講話 → 請 AI 溫柔提醒（省點 · Edward 2026-07-10）
  // 通話記憶由語音機收線時代存（#788 起等到存完）。App 掛斷不再自己送一份——同一通存兩次，
  // 而且 App 這份只有內部一行摘要。舊版 App 仍會送 /butler/post-turn，後端照收、照對帳。
  _f2i(f) { const b = new Int16Array(f.length); for (let i = 0; i < f.length; i++) { let s = Math.max(-1, Math.min(1, f[i])); b[i] = s < 0 ? s * 0x8000 : s * 0x7fff; } return b; },
  _down(buf, inR, outR) { if (outR >= inR) return buf; const r = inR / outR, len = Math.round(buf.length / r), o = new Float32Array(len); let i = 0, j = 0; while (j < len) { const n = Math.round((j + 1) * r); let s = 0, c = 0; for (; i < n && i < buf.length; i++) { s += buf[i]; c++; } o[j++] = c ? s / c : 0; } return o; },
  _toSpeaking() { if (this.speaking) return; this.speaking = true; if (this.onSpeak) this.onSpeak(); },
  _playbackLeadSeconds() {
    // The first answer arrives while the iPhone audio route and Avatar WebRTC
    // jitter buffer are still settling. A 480 ms queue is intentionally used
    // for that first turn; later turns keep the existing low-latency behavior.
    const base = (this._playbackTurn || 0) <= 1 ? 0.48 : 0.22;
    return Math.min(0.72, base + Math.min(3, this._playbackUnderruns || 0) * 0.08);
  },
  // 每 40 毫秒記一格「幾點播出、多大聲」，臉照播放時鐘查，嘴巴才會跟著她真正出聲的時間動
  _noteMouthLevels(f, startAt) {
    if (!this._mouthLevels) this._mouthLevels = [];
    for (let from = 0; from < f.length; from += 960) {
      const to = Math.min(f.length, from + 960);
      let sum = 0;
      for (let i = from; i < to; i++) sum += f[i] * f[i];
      this._mouthLevels.push({ at: startAt + from / 24000, until: startAt + to / 24000, rms: Math.sqrt(sum / (to - from)) });
    }
    if (!this._mouthWords && typeof window !== 'undefined' && window.MuneaMouthWords) this._mouthWords = new window.MuneaMouthWords();
    if (this._mouthWords) this._mouthWords.audio(f, startAt, this._mouthClock());
  },
  // 臉要看播放時鐘的哪一刻：扣掉喇叭的延遲；嘴巴張開要一點時間，提早 30 毫秒
  _mouthClock() {
    const ctx = this.playCtx;
    return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0) + 0.03;
  },
  // 此刻她在講的字是什麼嘴形；不知道回 null，臉就只看音量
  mouthWordNow() { return this.playCtx && this._mouthWords ? this._mouthWords.at(this._mouthClock()) : null; },
  feelingNow() { return this.playCtx && this._mouthWords && this._mouthWords.feel ? this._mouthWords.feel.at(this._mouthClock(), speechActive()) : null; },
  // 此刻喇叭播到的音量；兩段聲音中間的空檔是 0，沒有紀錄（聲音不是從這裡播）回 -1
  mouthLevelNow() {
    const levels = this._mouthLevels;
    if (!this.playCtx || !levels || !levels.length) return -1;
    const at = this._mouthClock();
    while (levels.length > 1 && levels[0].until <= at) levels.shift();
    return at >= levels[0].at && at < levels[0].until ? levels[0].rms : 0;
  },
  _scheduleLocalPlayback(f) {
    const b = this.playCtx.createBuffer(1, f.length, 24000); b.getChannelData(0).set(f);
    const s = this.playCtx.createBufferSource(); s.buffer = b; s.connect(this._ensureLocalPlaybackGain() || this._avAnalyser || this.playCtx.destination);
    const now = this.playCtx.currentTime;
    let offset = 0.18;
    try {
      if (typeof Avatar !== 'undefined' && Avatar.on) {
        const flashhead = (typeof faceEngine === 'function' && faceEngine() === 'flashhead');
        let ms = flashhead ? 200 : parseInt(localStorage.getItem('munea.faceSyncMs') || '900', 10);
        if (isNaN(ms) || ms < 0 || ms > 3000) ms = flashhead ? 200 : 900;
        offset = ms / 1000;
      }
    } catch (e) {}
    offset = Math.max(offset, this._playbackLeadSeconds());
    if (!this._turnHasScheduledAudio) {
      this.playHead = now + offset;
      this._turnHasScheduledAudio = true;
    } else if (this.playHead < now + 0.06) {
      this._playbackUnderruns = (this._playbackUnderruns || 0) + 1;
      const ranOutAt = this.playHead;
      this.playHead = now + this._playbackLeadSeconds();
      try {
        trackProductEvent('voice_playback_underrun', {
          turn: this._playbackTurn, count: this._playbackUnderruns,
          gapMs: Math.round((this.playHead - ranOutAt) * 1000),   // 他聽到的停頓
          lateMs: Math.round((now - ranOutAt) * 1000),            // 聲音晚到多少；負的＝還剩一點點沒播完
        });
      } catch (e) {}
    }
    this._noteMouthLevels(f, this.playHead);
    s.start(this.playHead); this.playHead += b.duration;
    if (!this._srcs) this._srcs = [];
    this._srcs.push(s); s.onended = () => { const k2 = this._srcs.indexOf(s); if (k2 >= 0) this._srcs.splice(k2, 1); this._toListening(); };
    this._toListening();
  },
  _setFaceAudioMuted(muted) {
    // faceAud 永久靜音，只當 analyser 的 MediaStream 來源；faceVid 是唯一同線播放器。
    try { const meter = document.getElementById('faceAud'); if (meter) meter.muted = true; } catch (e) {}
    try { const player = document.getElementById('faceVid'); if (player) player.muted = !!muted; } catch (e) {}
  },
  async _faceAudioSnapshot() {
    let bytes = 0, audioLevel = -1, hasStats = false;
    try {
      const receiver = Avatar._faceAudReceiver;
      if (receiver && receiver.getStats) {
        const stats = await receiver.getStats();
        stats.forEach(r => {
          if (r.type !== 'inbound-rtp' || (r.kind !== 'audio' && r.mediaType !== 'audio')) return;
          hasStats = true;
          if (typeof r.bytesReceived === 'number') bytes = r.bytesReceived;
          if (typeof r.audioLevel === 'number') audioLevel = r.audioLevel;
        });
      }
    } catch (e) {}
    return { bytes, audioLevel, hasStats };
  },
  async prepareOpeningAudioPath(waitMs = 600) {
    if (!this._sameLine) {
      this._sameLineWarmup = false;
      return { mode: 'local_audio', verified: true, receiverAttached: false };
    }
    this._sameLineWarmup = true;
    this._setFaceAudioMuted(true);
    const receiverDeadline = Date.now() + Math.max(0, Math.min(600, waitMs || 0));
    while (this.on && !Avatar._faceAudReceiver && Date.now() < receiverDeadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const after = await this._faceAudioSnapshot();
    const receiverAttached = !!Avatar._faceAudReceiver;
    // WebRTC 的音訊軌本來就持續送靜音；只確認接收器已掛上即可。
    // 舊版另外送 1 秒零 PCM 給 Avatar，會建立一個假的模型回合，可能與
    // 第一個真回答競爭 feeder／GPU 佇列，造成開頭反覆起音又被切掉。
    const stable = receiverAttached;
    this._sameLineWarmup = false;
    if (stable) {
      this._sameLineFellBack = false;
      this._setFaceAudioMuted(false);
    } else {
      this._sameLineFellBack = true;
      this._setFaceAudioMuted(true);
    }
    const mode = stable ? 'receiver_ready' : 'local_fallback';
    try { trackProductEvent('voice_sameline_warmup', { result: stable ? 'ready' : mode, bytes: after.bytes, audioLevel: after.audioLevel, hasStats: after.hasStats, receiverAttached, stage: 'before_first_user_turn', syntheticPcm: false }); } catch (e) {}
    return { mode, verified: stable, receiverAttached };
  },
  // ── 同線聲音「中途斷續」監測＋自動退回（2026-07-29 · 穩定度）──
  // 背景：同線模式下聲音繞三趟（伺服器→手機→臉機→WebRTC回手機），只要上行或臉機
  // 慢一下，使用者聽到的就是「卡一下／吃掉一個字」。而既有保底只在「開頭 3 秒完全沒聲」
  // 才退回本地播放——只擋「死掉」、沒擋「斷續」，跟伺服器端 7/29 修掉的是同一類設計漏洞。
  // 真機數據佐證（正式庫 sameline_check）：Edward 7/28 的通話全部走同線（result: kept），
  // 但通話中段沒有任何量測——他回報的卡卡正好發生在沒人看的地方。
  // 判法：每 200ms 問一次連線「聲音位元組有沒有在增加」（getStats，iPhone 讀得到；
  // 不用音量量表——iPhone Web Audio 讀遠端串流恆為 0，7/12 已踩過）。
  // 「她此刻應該在講話」（_playoutUntil 未到）而位元組不動連續兩拍＝一次斷續；
  // 一通累積 2 次＝這條線不可靠，退回本地播放（聲音穩定優先，臉可能慢半拍——
  // 跟伺服器端同一個取捨：長輩主要用聽的）。每次斷續都回報後台，之後不用截圖就有數據。
  _sameLineFallBackNow(reason) {
    // 2026-07-29 深夜 Edward 真機（1.0.46 · 22:15 通）抓到第一版的錯：這裡原本只把
    // 同線那軌靜音、聲音改走手機播——但**臉還在雲端自己的時鐘上繼續演**，聲音跟嘴
    // 從此兩個時鐘、越走越歪（「查詢後嘴巴慢慢對不上」）；切換瞬間兩條出聲路的音量
    // 也不同（「忽大忽小」）。教訓：**切聲音就要一起收臉**——不留一張說謊的嘴。
    // 改為整套走 Avatar._fallbackVoiceOnly（收掉活臉、換待機立繪、掛提示、標記同線退回），
    // 跟「影像凍住救不回」同一條已驗證的降級路。
    this._sameLineFellBack = true;
    this._slFallbackAfterTurn = '';
    try { clearTimeout(this._slBoundaryFallbackT); } catch (e) {}
    this._slBoundaryFallbackT = null;
    try { trackProductEvent('sameline_fellback', { reason: String(reason || '') }); } catch (e) {}
    try { Avatar._diagNote(muneaT('avatar.forceSameLineFallback', '同線退回本地({reason})→臉一起收、換待機', { reason }), true); } catch (e) {}
    try { Avatar._fallbackVoiceOnly('sameline_' + String(reason || 'stutter')); } catch (e) {
      // 後備（降級路本身出錯時至少把聲音顧好）：靜音同線那軌、防兩邊一起出聲（7/11 教訓）
      try { const _fa = document.getElementById('faceAud'); if (_fa) _fa.muted = true; } catch (e2) {}
      try { const _fv = document.getElementById('faceVid'); if (_fv) _fv.muted = true; } catch (e2) {}
      try { localStorage.setItem('munea.sameLineFellBack', String(Date.now())); } catch (e2) {}
    }
  },
  _queueSameLineBoundaryFallback(reason, detail) {
    // 位元組統計的短停頓只能觀測，不能拆掉本通 Avatar。1.0.62 的查詢「有聲無嘴」
    // 就是這個 heuristic 在第二次 microstall 後排程 voice-only fallback。真正 4 秒
    // 無影格的硬故障仍由 Avatar._faceWatchTick 處理，兩者不得混為一談。
    if (!this._sameLine || this._sameLineFellBack === true) return;
    try { trackProductEvent('sameline_fallback_suppressed', { reason: String(reason || 'quality'), ...(detail || {}) }); } catch (e) {}
  },
  _scheduleSameLineBoundaryFallback() {
    const reason = this._slFallbackAfterTurn;
    if (!reason || !this.on || this._sameLineFellBack === true) return;
    try { clearTimeout(this._slBoundaryFallbackT); } catch (e) {}
    const waitMs = Math.max(0, Math.min(30000, (this._playoutUntil || 0) - performance.now() + 160));
    this._slBoundaryFallbackT = setTimeout(() => {
      this._slBoundaryFallbackT = null;
      if (!this.on || this._sameLineFellBack === true) return;
      this._sameLineFallBackNow(reason);
    }, waitMs);
  },
  _armSameLineStutterWatch() {
    if (this._slStutterT) return;
    this._slPrevBytes = -1; this._slStallStreak = 0; this._slStalls = 0; this._slSlowLeads = 0;
    // 2026-08-01 量測修正（Edward 7/31 深夜回報「斷斷續續」，翻紀錄卻查無實據）：
    // 這支表把「她這輪還沒開口」跟「講到一半斷掉」混成同一個數字。每輪伺服器一送
    // 聲音，_playoutUntil 就往前推＝「她應該在講了」，但臉機要 1-2 秒才開始把聲音
    // 送回來，於是每一輪固定誤記一次斷續（7/31 那通 6 輪剛好 6 次）。
    // 拆成兩個各自誠實的數字：①臉機這輪隔多久才開口（sameline_face_lead_ms）
    // ②真的開口以後中途斷了幾次（sameline_audio_stall，開口後才起算）。
    this._slFaceStarted = false; this._slTurnStartAt = 0;
    this._slStutterT = setInterval(async () => {
      if (!this.on || !this._sameLine || this._sameLineFellBack === true) {
        clearInterval(this._slStutterT); this._slStutterT = null; return;
      }
      const now = performance.now();
      // 只在「她此刻應該正在講話」的時間窗內量；剩不到 400ms 的句尾不算（自然收尾）
      if (!this._playoutUntil || now > this._playoutUntil - 400) {
        this._slStallStreak = 0; this._slPrevBytes = -1;
        this._slFaceStarted = false; this._slTurnStartAt = 0;
        return;
      }
      if (!this._slTurnStartAt) this._slTurnStartAt = now;   // 這一輪開始該有聲音了（±0.2 秒）
      let bytes = -1;
      try {
        const rcv = Avatar._faceAudReceiver;
        if (rcv && rcv.getStats) {
          const st = await rcv.getStats();
          st.forEach(r => { if (r.type === 'inbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio') && typeof r.bytesReceived === 'number') bytes = r.bytesReceived; });
        }
      } catch (e) {}
      if (bytes < 0) return;   // 讀不到就不判（寧可漏一拍、不誤退）
      if (!this._slFaceStarted) {
        // 這一輪臉機還沒開始送聲音回來：這段不算斷續，只量它讓人等了多久。
        if (this._slPrevBytes >= 0 && (bytes - this._slPrevBytes) >= 80) {
          this._slFaceStarted = true;
          const leadMs = Math.round(now - this._slTurnStartAt);
          const leadLimitMs = (this._playbackTurn || 0) <= 1 ? 1800 : 1200;
          try { trackProductEvent('sameline_face_lead_ms', { ms: leadMs, turn: this._playbackTurn || 0 }); } catch (e) {}
          if (leadMs > leadLimitMs) {
            this._slSlowLeads = (this._slSlowLeads || 0) + 1;
            try { trackProductEvent('sameline_face_slow', { ms: leadMs, limitMs: leadLimitMs, count: this._slSlowLeads, turn: this._playbackTurn || 0 }); } catch (e) {}
            if (leadMs >= 2500 || this._slSlowLeads >= 2) this._queueSameLineBoundaryFallback('slow_face_lead', { ms: leadMs, count: this._slSlowLeads });
          } else {
            this._slSlowLeads = 0;
          }
        }
        this._slPrevBytes = bytes;
        return;
      }
      const byteDelta = this._slPrevBytes >= 0 ? (bytes - this._slPrevBytes) : -1;
      if (byteDelta >= 0 && byteDelta < 80) {
        this._slStallStreak += 1;
        if (this._slStallStreak === 2) {   // 連續兩拍（約 400ms）幾乎沒聲進來＝約 1-2 個字
          this._slStalls += 1;
          try { trackProductEvent('sameline_audio_stall', { count: this._slStalls, durationMs: 400, byteDelta, turn: this._playbackTurn || 0 }); } catch (e) {}
          try { trackProductEvent('sameline_audio_microstall', { count: this._slStalls, durationMs: 400, byteDelta, turn: this._playbackTurn || 0 }); } catch (e) {}
          // 只記錄、不動手：這偵測器在真機上每通可能誤觸發——
          // 她每輪開口前臉機要 1-2 秒處理，那段「該講卻沒聲」被誤算成斷流（turn 2/3/7
          // 的 telemetry 全是這型）。自動切換帶來的雪崩（忽大忽小/臉不同步/回音自斷）
          // 比它要治的斷續傷害大得多（Edward 7/30 親測退步）。保留計數與事件、
          // 拿真數據把「輪首處理延遲」跟「真斷流」分開之後，才考慮放回自動切換。
          if (this._slStalls >= 2 && !this._slWouldFallbackSent) {
            this._slWouldFallbackSent = true;
            try { trackProductEvent('sameline_would_fallback', { turn: this._playbackTurn || 0 }); } catch (e) {}
            this._queueSameLineBoundaryFallback('repeated_microstall', { count: this._slStalls });
          }
        }
      } else {
        this._slStallStreak = 0;
      }
      this._slPrevBytes = bytes;
    }, 200);
  },
  _notePlayout(byteLength) {
    const now = performance.now();
    const useSameLine = this._sameLine && !this._sameLineWarmup && this._sameLineFellBack !== true;
    const sameLineDelay = Math.max(200, Math.min(350,
      Number(Avatar._lastPrebufferMs) || ((this._playbackTurn || 0) <= 1 ? 350 : 200)));
    const delay = useSameLine ? sameLineDelay : Math.round(this._playbackLeadSeconds() * 1000);
    if (!this._playoutUntil || this._playoutUntil < now) this._playoutUntil = now + delay;
    this._playoutUntil += (byteLength / (24000 * 2)) * 1000;
  },
  _toListening() {
    clearTimeout(this._speakTimer);
    const remain = Math.max(0, (this._playoutUntil || 0) - performance.now());
    if (remain > 80) {
      this._speakTimer = setTimeout(() => this._toListening(), remain + 120);
      return;
    }
    this.speaking = false; this.playLevel = 0;
    if (this._relaySpokenId && this._pendingRelay && this._relaySpokenId === this._pendingRelay.id) this._finishRelay('ack');
    if (this._openMicAfterGreet) { this._setMicOpen(true); this._openMicAfterGreet = false; }
    if (this.onListen) this.onListen();
  },
  // 全零靜音包（正式開麥前餵給上行）：長度跟真收音包一致。內容永遠是 0，你的聲音絕不會提早上傳。
  _silentUplinkFrame(inputLen) {
    const rate = (this.ac && this.ac.sampleRate) || 48000;
    const len = Math.max(1, Math.round(inputLen * 16000 / rate));
    if (!this._silentBuf || this._silentBufLen !== len) { this._silentBufLen = len; this._silentBuf = new Int16Array(len).buffer; }
    return this._silentBuf;
  },
  _captureOpeningMicFrame(buf, rms, frameMs) {
    if (!this._openingCaptureActive || !buf) return;
    const policy = window.MuneaVoiceTurnPolicy;
    if (!policy || typeof policy.captureOpeningFrame !== 'function') return;
    const observed = policy.captureOpeningFrame(this._openingCapture, buf, rms, frameMs);
    this._openingCapture = observed.state;
    if (!observed.detectedNow) return;
    this._openingVoiceDetectedAt = performance.now();
    this._markOpeningHeard('pre_ready_buffer', rms, observed.threshold);
    voiceCallMark('opening_user_voice_detected', 'pass', {
      rms: +Math.max(0, Number(rms) || 0).toFixed(4),
      threshold: +Math.max(0, Number(observed.threshold) || 0).toFixed(4),
      bufferedMs: Math.round(observed.state.bufferedMs || 0),
    });
  },
  _drainOpeningMicCapture() {
    const policy = window.MuneaVoiceTurnPolicy;
    this._openingCaptureActive = false;
    if (!policy || typeof policy.drainOpeningCapture !== 'function') {
      this._openingCapture = null;
      return { frames: [], bufferedMs: 0, detected: false, candidate: false };
    }
    const drained = policy.drainOpeningCapture(this._openingCapture);
    this._openingCapture = drained.state;
    return drained;
  },
  // 把「麥克風 → 降採樣 → 上行」的送音迴圈接上目前的 mic stream（start 建管、看門狗重建都走這裡）。
  _attachMicProcessor() {
    const src = this.ac.createMediaStreamSource(this.mic);
    this._micSrc = src;
    this.proc = this.ac.createScriptProcessor(2048, 1, 1);
    src.connect(this.proc); this.proc.connect(this.ac.destination);
    this._micFrameAt = Date.now();   // 「收音程式最後一次被叫到」從接上這一刻起算
    this._watchMicTrack();           // 這顆軌被系統結束（例：拿下藍牙耳機）→ 自動把麥克風要回來
    // Echo cancellation handles normal speaker leakage. While the assistant
    // speaks, a sustained near-field voice opens a short pre-roll path so
    // the user can barge in without streaming every speaker echo frame.
    this.proc.onaudioprocess = e => {
      this._micFrameAt = Date.now();   // 她講話時本來就不送封包，所以「管線還活著」看這個，不看封包數
      const inp = e.inputBuffer.getChannelData(0);
      if (!this.micOpen) {
        // 收音管不等人（2026-07-16 蟲 b 根治）：還沒「正式開麥」也讓上行從 WebSocket open 那一刻
        // 就是活的——伺服器不再看到 in_bytes=0、看門狗能分辨「管線死了」跟「還沒開麥」。
        // 降頻保活（PR #136 review 帳單題）：守門期間不全速灌靜音，每 500ms 才送一小包全零
        // （42.7ms 音訊 ≈ 1 token；只為保活＋uplink 偵測）；開麥後才全速送真音訊——
        // 開場與按靜音期間的 Gemini 輸入 token 從每分鐘 ~1500 降到 ~128、幾乎不增帳。
        // 內容守門照舊：開麥前送的是全零、不是真收音，你的聲音絕不會在她招呼前灌進去（Edward 2026-07-09 規則不變）。
        if (this._openingCaptureActive) {
          let openingEnergy = 0;
          for (let i = 0; i < inp.length; i++) openingEnergy += inp[i] * inp[i];
          const openingRms = Math.sqrt(openingEnergy / inp.length);
          const openingFrameMs = (inp.length / this.ac.sampleRate) * 1000;
          const openingBuf = this._f2i(this._down(inp, this.ac.sampleRate, 16000)).buffer;
          this.micLevel = Math.min(1, openingRms * 8);
          this._captureOpeningMicFrame(openingBuf, openingRms, openingFrameMs);
        } else {
          this.micLevel = 0;
        }
        const nowMs = performance.now();
        if (!this._silentKeepaliveAt || nowMs - this._silentKeepaliveAt >= 500) {
          this._silentKeepaliveAt = nowMs;
          this._sendMicBuffer(this._silentUplinkFrame(inp.length));
        }
        return;
      }
      let s = 0; for (let i = 0; i < inp.length; i++) s += inp[i] * inp[i];
      const rms = Math.sqrt(s / inp.length);
      this.micLevel = Math.min(1, rms * 8);   // 即時音量→收音波頻高度
      const buf = this._f2i(this._down(inp, this.ac.sampleRate, 16000)).buffer;
      const speakerActive = speechActive();
      const policy = window.MuneaVoiceTurnPolicy;
      const frameMs = (inp.length / this.ac.sampleRate) * 1000;
      this._noteUserMicActivity(rms, frameMs, speakerActive);
      // 開場前兩輪 iPhone 回音消除還沒收斂、回音殘留最強 → 插話判定拉嚴一級（openingSustainMs）
      const _opening = (this._playbackTurn || 0) <= 1;
      const sustainOpts = policy && _opening
        ? { sustainMs: policy.DEFAULTS.openingSustainMs } : undefined;
      // 預捲格數跟著門檻走：門檻拉長（開場 300ms）預捲也要跟著蓋過去，不然判定成功時開頭已被丟掉
      // ＝「回長話第一句沒反應」根因之一（2026-07-16 Edward 真機三訴②）
      const _preFrames = policy ? (_opening ? policy.DEFAULTS.openingPreRollFrames : policy.DEFAULTS.preRollFrames) : 6;

      if (speakerActive && this._bargeInActive) {
        this._sendMicBuffer(buf);
        return;
      }
      if (speakerActive && this._bargeProposalPending) return;
      if (speakerActive && policy) {
        this._postGuardUntil = performance.now() + policy.DEFAULTS.postSpeechGuardMs;   // 她一停口即進守門期
        if (this._duckPendingAt) {
          // Only fresh frames captured after the speaker was ducked can prove
          // that a nearby user is still speaking.  The old path spliced these
          // frames away and later judged the original speaker-echo pre-roll.
          // These are evidence only. Voice owns the sole speaker verdict.
          this._duckPostRoll.push(buf);
          while (this._duckPostRoll.length > 6) this._duckPostRoll.shift();
          return;
        }
        this._bargePreRoll.push(buf);
        while (this._bargePreRoll.length > _preFrames) this._bargePreRoll.shift();
        const observedAt = performance.now();
        const previousSpeechMs = Math.max(0, Number(this._bargeState && this._bargeState.speechMs) || 0);
        const observed = policy.observe(this._bargeState, rms, frameMs, true, sustainOpts);
        this._bargeState = observed.state;
        if (observed.state.speechMs > 0 && previousSpeechMs <= 0) {
          // Web Audio hands us a completed buffer. Approximate physical onset
          // at that buffer's start, then keep a monotonic wall-clock through
          // brief dips instead of reporting only the configured sustain value.
          this._bargeSpeechOnsetAt = observedAt - frameMs;
        } else if (observed.state.speechMs <= 0) {
          this._bargeSpeechOnsetAt = 0;
        }
        if (!observed.shouldInterrupt) return;
        const preRoll = this._bargePreRoll.splice(0);
        const sustainMs = sustainOpts ? sustainOpts.sustainMs : policy.DEFAULTS.sustainMs;
        const detectedSpeechMs = this._bargeSpeechOnsetAt
          ? Math.max(0, performance.now() - this._bargeSpeechOnsetAt)
          : observed.state.speechMs;
        // 先壓音量短暫確認，確定真的是他在講才砍話（誤判就只是音量抖一下，不再斷字）
        this._maybeBargeIn(rms, observed.threshold, sustainMs, preRoll, detectedSpeechMs);
        return;
      }
      if (speakerActive) { this.micLevel = 0; return; }
      // 講完後守門期（治「前 10 秒斷續/怪收音」）：她句中停頓（GLOWS 偶發 1.8~2s 供聲卡點）
      // 或剛講完的空檔，收音不裸放行——不然回音/環境噪音會被上游當成有人講話、把她打斷。
      // 真人講話走跟插話同一套「持續人聲＋預捲」判定，開頭字由預捲補回、不掉字。
      if (policy && performance.now() < (this._postGuardUntil || 0)) {
        this._bargePreRoll.push(buf);
        while (this._bargePreRoll.length > _preFrames) this._bargePreRoll.shift();
        const guarded = policy.observe(this._bargeState, rms, frameMs, true, sustainOpts);
        this._bargeState = guarded.state;
        if (!guarded.shouldInterrupt) return;
        this._postGuardUntil = 0;
        const preRoll = this._bargePreRoll.splice(0);
        preRoll.forEach(frame => this._sendMicBuffer(frame));
        return;
      }
      if (policy) {
        this._bargeState = policy.observe(this._bargeState, rms, frameMs, false).state;
        this._bargeSpeechOnsetAt = 0;
      }
      this._sendMicBuffer(buf);
    };
  },
  // 收音管「先建後招呼」（2026-07-16 蟲 b 根治）：getUserMedia 一回來就把送音迴圈建好待命，
  // 不等 WebSocket onopen、更不等她招呼講完——管線本身不等任何人，守門只管內容。
  async _setupMicPipeline(micPromise, allowBeforeStart = false) {
    try {
      const liveTrack = this.mic && this.mic.getAudioTracks && this.mic.getAudioTracks()[0];
      if (this.proc && liveTrack && liveTrack.readyState === 'live') return { ok: true, reused: true };
      const micResult = await micPromise;
      if (this._primeMicPromise === micPromise) this._primeMicPromise = null;
      if (!micResult || !micResult.stream) return { ok: false, error: (micResult && micResult.error) || 'microphone_unavailable' };
      if (this._primeCancelled || (!this.on && !allowBeforeStart)) {
        try { micResult.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
        return { ok: false, error: 'call_cancelled' };
      }
      this.mic = micResult.stream;
      voiceCallMark('microphone_ready', 'pass', { trackState: this.mic.getAudioTracks()[0] && this.mic.getAudioTracks()[0].readyState });
      this._resumeAudio();
      this._attachMicProcessor();
      return { ok: true };
    } catch (e) { return { ok: false, error: e }; }
  },
  // 收音管重建（看門狗用）：3 秒一包都沒送出＝音訊圖真的死了（iOS AudioContext 卡住／軌道悶掉），
  // 整組拆掉重來：新 getUserMedia＋新送音迴圈；AudioContext 卡死就換一顆新的。
  // 2026-12-19：開場看門與通話中復原（換聲音裝置）共用這一組重建。同一時間只跑一組，
  // 免得同時多要一支麥克風、送出兩份聲音。reason 有值＝通話中的復原：次數用 _micRecoveries
  // 另外算，不佔開場看門那 2 次額度（_micRebuilds）。
  async _rebuildMicPipeline(reason) {
    const busy = this._micRebuilding;
    if (busy && Date.now() - busy.at < 8000) return false;   // 超過 8 秒還沒回來的當它卡死，讓下一組接手
    const ticket = this._micRebuilding = { at: Date.now() };
    try { return await this._rebuildMicPipelineOnce(reason, ticket); }
    finally { if (this._micRebuilding === ticket) this._micRebuilding = null; }
  },
  async _rebuildMicPipelineOnce(reason, ticket) {
    if (!reason) this._micRebuilds = (this._micRebuilds || 0) + 1;
    const attempt = reason ? (this._micRecoveries || 0) : this._micRebuilds;
    const info = reason ? { attempt, reason } : { attempt };
    const callSocket = this.ws;   // 重建到一半這通掛了又撥下一通、或被下一組重建接手：晚到的麥克風不可以再接上去
    try { if (this.proc) this.proc.disconnect(); } catch (e) {}
    try { if (this._micSrc) this._micSrc.disconnect(); } catch (e) {}
    try { if (this.mic) this.mic.getTracks().forEach(t => t.stop()); } catch (e) {}
    this.proc = null; this._micSrc = null; this.mic = null;
    // 2026-11-05 正式線實錘：引擎回報 'running'、麥克風 'live'，收音程式卻一次都沒被叫到
    //（iPhone 背景回來後的假 running）。重建時不再相信狀態，一律換一顆新的。
    try {
      const wedged = this.ac;
      this.ac = new AudioContext();
      try { if (wedged) wedged.close(); } catch (e) {}
    } catch (e) {}
    this._resumeAudio();
    let stream = null, error = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
        channelCount: { ideal: 1 },
        sampleRate: { ideal: 48000 },
      } });
    } catch (err) { error = err; }
    if (!this.on || this.ws !== callSocket || this._micRebuilding !== ticket) { try { if (stream) stream.getTracks().forEach(t => t.stop()); } catch (e) {} return false; }
    if (!stream) { voiceCallFail('microphone_uplink_rebuilt', error || 'rebuild_getusermedia_failed', info); return false; }
    this.mic = stream;
    try { this._attachMicProcessor(); } catch (e) { voiceCallFail('microphone_uplink_rebuilt', e, info); return false; }
    voiceCallMark('microphone_uplink_rebuilt', 'pass', info);
    try { trackProductEvent('voice_mic_uplink_rebuilt', info); } catch (e) {}
    // 重建成功、正在收音 → 蓋掉稍早的「請點一下畫面」提示。通話中的復原只在那句提示真的亮著時才動畫面上的字
    //（她正在講話時不可以被改寫成「我在聽」）。
    if (this.micOpen && (!reason || this._micTapHintShown)) { this._micTapHintShown = false; setLocalizedRuntimeHint('listening'); }
    return true;
  },
  // ── 通話中換聲音裝置（2026-12-19）─────────────────────────────────────────
  // 戴上／拿下藍牙耳機、耳機沒電、被另一台裝置接走：系統可能把麥克風軌結束掉，或讓收音程式停擺。
  // 以前沒有任何地方在看：開場看門（_armUplinkWatch）送出第一包就收工，開麥看門（_setMicOpen）
  // 只在剛接通時跑一次，所以通話中途出事就一路「她聽不到我」到掛斷。這裡補三個入口：
  //   1. 軌被系統結束（_watchMicTrack）
  //   2. 裝置清單變了（_onAudioDeviceChange，等 1.2 秒路徑換好再看）
  //   3. 開麥看門發現軌已經不是 live、或使用者點了畫面（_setMicOpen／_showMicTapHint）
  // 該不該重建由 voice-audio-clock.js 的 micRecoveryDecision 決定：一通最多自動 3 次、間隔 2 秒。
  // 以上是讀程式的推論，真機換耳機還沒驗過；所以每一步都留診斷事件，只記狀態與數量，
  // 絕不記裝置名稱（名稱常帶人名，是個資）。
  _micTrackNow() {
    return (this.mic && this.mic.getAudioTracks && this.mic.getAudioTracks()[0]) || null;
  },
  _micRecoveryRules() {
    const Clock = window.MuneaVoiceAudioClock;
    return (Clock && typeof Clock.micRecoveryDecision === 'function' && Clock.MIC_RECOVERY) ? Clock : null;
  },
  // options.full：連「被靜音」「收音程式停擺」一起看（只有換裝置那條路用；其餘只看軌是不是 live）
  _micRecoveryDecision(options) {
    const rules = this._micRecoveryRules();
    if (!rules) return { rebuild: false, cause: '', blockedBy: 'no_module' };
    const opts = options || {};
    const track = this._micTrackNow();
    const now = Date.now();
    const state = {
      // 收音管還在等第一次要麥克風（_primeMicPromise）時不插手，那段歸撥號流程與開場看門管
      callActive: !!(this.on && this.ws && this.ws.readyState === 1 && !this._primeMicPromise),
      trackState: track ? track.readyState : 'none',
      rebuilding: !!this._micRebuilding,
      hidden: document.visibilityState === 'hidden',
      userGesture: !!opts.userGesture,
      recoveries: this._micRecoveries || 0,
      lastRecoveryAt: this._micRecoverAt || 0,
      now,
    };
    if (opts.full) {
      state.trackMuted = !!(track && track.muted);
      state.stalled = !!this._micFrameAt && now - this._micFrameAt > rules.MIC_RECOVERY.stallMs;
    }
    return rules.micRecoveryDecision(state);
  },
  async _recoverMicMidCall(reason, options) {
    const decision = this._micRecoveryDecision(options);
    clearTimeout(this._micRecoverRetryT);
    if (!decision.rebuild) {
      if (decision.blockedBy === 'cooldown' || decision.blockedBy === 'page_hidden') {
        // 剛重建過、或畫面不在前面：不是放棄，等一下重新看一次（那時好了就不動）
        const rules = this._micRecoveryRules();
        this._micRecoverRetryT = setTimeout(() => { if (this.on) this._recoverMicMidCall(reason, options); }, rules.MIC_RECOVERY.minGapMs);
      } else if (decision.blockedBy === 'limit_reached') {
        this._showMicTapHint();   // 自動的額度用完：留給使用者點一下（點的不受額度限制）
      }
      return Object.assign({ rebuilt: false }, decision);
    }
    this._micRecoveries = (this._micRecoveries || 0) + 1;
    this._micRecoverAt = Date.now();
    const rebuilt = await this._rebuildMicPipeline(reason);
    if (!rebuilt && this.on) this._showMicTapHint();
    return Object.assign({ rebuilt: !!rebuilt }, decision);
  },
  _watchMicTrack() {
    const track = this._micTrackNow();
    if (!track || typeof track.addEventListener !== 'function') return;
    track.addEventListener('ended', () => {
      // 自己呼叫 stop() 不會觸發這個事件；會進來的是系統把軌收走。已經換過的舊軌、掛斷後的都不理。
      if (!this.on || this._micTrackNow() !== track) return;
      // 先記一筆再動手（重建卡住也看得到這件事發生過）；重建的結果看 voice_mic_uplink_rebuilt 帶 reason 的那筆
      const planned = this._micRecoveryDecision();
      try {
        trackProductEvent('voice_mic_track_ended', {
          audioState: this.ac ? this.ac.state : null,
          micOpen: !!this.micOpen,
          willRebuild: planned.rebuild, blockedBy: planned.blockedBy, recoveries: this._micRecoveries || 0,
        });
      } catch (e) {}
      this._recoverMicMidCall('track_ended');
    }, { once: true });
  },
  _bindAudioDeviceWatch() {
    this._unbindAudioDeviceWatch();
    const devices = navigator.mediaDevices;
    if (!devices || typeof devices.addEventListener !== 'function') return;
    const handler = () => this._onAudioDeviceChange();
    try { devices.addEventListener('devicechange', handler); this._deviceChangeHandler = handler; } catch (e) {}
  },
  _unbindAudioDeviceWatch() {
    clearTimeout(this._deviceChangeT); clearTimeout(this._micRecoverRetryT);
    const handler = this._deviceChangeHandler;
    this._deviceChangeHandler = null;
    try { if (handler) navigator.mediaDevices.removeEventListener('devicechange', handler); } catch (e) {}
  },
  _onAudioDeviceChange() {
    if (!this.on) return;
    this._resumeAudio();
    // 換一次裝置，系統常連發好幾個通知：等最後一個過後、路徑換好了再看一次
    clearTimeout(this._deviceChangeT);
    const rules = this._micRecoveryRules();
    this._deviceChangeT = setTimeout(() => { this._afterAudioDeviceChange(); }, rules ? rules.MIC_RECOVERY.settleMs : 1200);
  },
  async _afterAudioDeviceChange() {
    if (!this.on) return;
    this._resumeAudio();
    const track = this._micTrackNow();
    const props = {
      trackState: track ? track.readyState : 'none',
      trackMuted: track ? !!track.muted : null,
      audioState: this.ac ? this.ac.state : null,
      playState: this.playCtx ? this.playCtx.state : null,
      sinceFrameMs: this._micFrameAt ? Date.now() - this._micFrameAt : null,
      micOpen: !!this.micOpen,
    };
    const planned = this._micRecoveryDecision({ full: true });
    // 重建最多等 4 秒；等不到也照樣把這筆記下來（rebuilt 留空＝還沒有結果）
    const outcome = await this._audioClockWait(this._recoverMicMidCall('device_change', { full: true }), 4000);
    const verdict = outcome || planned;
    Object.assign(props, {
      cause: verdict.cause, blockedBy: verdict.blockedBy,
      rebuilt: outcome ? outcome.rebuilt : null, recoveries: this._micRecoveries || 0,
    });
    // 只數有幾個收音／放音裝置。不讀、不記裝置名稱與代號。
    try {
      const list = await this._audioClockWait(navigator.mediaDevices.enumerateDevices(), 800);
      if (Array.isArray(list)) {
        props.inputs = list.filter(device => device && device.kind === 'audioinput').length;
        props.outputs = list.filter(device => device && device.kind === 'audiooutput').length;
      }
    } catch (e) {}
    voiceCallMark('audio_device_changed', 'skip', props);   // skip＝只在這通的紀錄留一筆，不算成功也不算失敗的關卡
    try { trackProductEvent('voice_audio_device_changed', props); } catch (e) {}
  },
  // 收音管看門（蟲 b「整通零上行」根治）：WebSocket open 後 3 秒還沒送出第一包（開麥前也該有靜音包）
  // ＝管線根本沒活 → 記診斷並自動重建，最多 2 次；之後留給既有「點一下畫面」手勢兜底。
  _armUplinkWatch() {
    clearTimeout(this._uplinkWatchT);
    this._uplinkWatchT = setTimeout(async () => {
      if (!this.on || !this.ws || this.ws.readyState !== 1) return;
      if ((this._micPackets || 0) > 0) return;                      // 有包＝管線活著，看門收工
      voiceCallFail('microphone_uplink_slow', 'no_uplink_3000ms', { rebuilds: this._micRebuilds || 0, audioState: this.ac && this.ac.state });
      try {
        const track = this.mic && this.mic.getAudioTracks && this.mic.getAudioTracks()[0];
        // 引擎時鐘有沒有在走、麥克風是不是被系統靜音：分辨「假 running」跟「收不到聲」
        trackProductEvent('voice_mic_uplink_stalled', {
          rebuilds: this._micRebuilds || 0, audioState: this.ac && this.ac.state,
          acTime: this.ac ? +Number(this.ac.currentTime || 0).toFixed(2) : null,
          trackMuted: track ? !!track.muted : null,
          chimeState: CallChime._ctx ? CallChime._ctx.state : null,
        });
      } catch (e) {}
      if ((this._micRebuilds || 0) >= 2) return;                    // 重建額度用完 → 不再重試
      await this._rebuildMicPipeline();
      if (this.on) this._armUplinkWatch();                          // 重建後再看 3 秒，確認真的有包流出
    }, 3000);
  },
  // 死線看門（蟲 c 根治 · 2026-07-16 鐵證：connected→ready 後 30 秒 closed、in/out 都 0、連開場白都沒觸發）：
  // phase='ready_timeout'：open 後 10 秒連 ready 都沒等到（半死 socket / 腦開機卡死）；
  // phase='no_audio_both_ways'：ready 後 5 秒她的開場音訊沒來、上行也一包沒送出（雙向死線）。
  // 兩者都不讓用戶乾等 30 秒 readiness gate——關掉 socket 走既有 onDrop 自動重連路，一通最多重接一次。
  // 健康通話不會誤殺：收音管先建後招呼，open 後零點幾秒就有上行（至少是靜音包）。
  _armDeadLineWatch(phase, waitMs) {
    clearTimeout(this._deadLineWatchT);
    this._deadLineWatchT = setTimeout(() => {
      if (!this.on || !this.ws || this.ws.readyState !== 1) return;
      // 2026-08-08 Edward 拍板改「使用者先說」之後，判斷要跟著改：
      // 她不再主動開口，所以「她沒出聲」變成**正常現象**，不能再當成線死掉的證據。
      // 現在唯一能證明線活著的是上行——麥克風在 ready 就開，健康的通話零點幾秒內
      // 就有封包（安靜時是靜音包）。上行一包都沒有，才是真的死線。
      // 2026-08-18：這裡原本寫成「上行有封包 **或** 她已經出過聲」就算線活著。
      // 但她每通都會出聲，等於這道保險絲永遠不會響——8/13 之後每一通都是
      // in_bytes=0（你的麥克風一格都沒送到伺服器），她照樣自己講了 23 秒 ×3 輪，
      // 而這道本來該喊「你的聲音沒送出去」的看門，因為她有出聲就閉嘴了。
      // 上面那段註解其實已經寫對了：**唯一能證明線活著的是上行**。程式跟著改。
      // 她的聲音只證明「她那邊好」，不證明「你講得出去」——兩件事不能互相頂替。
      const lineAlive = phase === 'ready_timeout'
        ? !!this.ready
        : (this._micPackets || 0) > 0;
      if (lineAlive) return;
      // ready 已經證明 Voice socket 與模型都活著；此時只有麥克風上行尚未產生封包。
      // 關 socket 會觸發 Voice 收線，再讓 Call Control 把整個 lease 結束，原本設計的
      // 自動重連反而拿到 stale_lease、畫面閃一下後誤顯示忙線。收音管看門會繼續重建，
      // 這裡保留已就緒的 Voice／Avatar 與席位，不再用「零上行」硬砍整通。
      if (phase === 'no_audio_both_ways') {
        voiceCallFail('dead_line_kept_open', 'microphone_uplink_pending', {
          micPackets: this._micPackets || 0,
          rebuilds: this._micRebuilds || 0,
          audioState: this.ac && this.ac.state,
        });
        try { this._resumeAudio(); } catch (e) {}
        setLocalizedRuntimeHint('microphonePermission');
        return;
      }
      const sessionKey = String((typeof activeChatSessionId !== 'undefined' && activeChatSessionId) || 'unknown');
      if (this._deadLineSessionId === sessionKey) {
        voiceCallFail('dead_line_reconnect', 'dead_line_persisted', { phase });
        return;   // 這通已重接過仍是死線 → 交給 30 秒 readiness gate 收整通、不無限重接
      }
      this._deadLineSessionId = sessionKey;
      voiceCallFail('dead_line_reconnect', phase + '_' + waitMs + 'ms');
      try { trackProductEvent('voice_dead_line_reconnect', { phase }); } catch (e) {}
      setLocalizedRuntimeHint('reconnecting', true);
      try { this.ws.close(); } catch (e) { try { this.stop(); } catch (e2) {} }   // close → onclose → onDrop 自動重連
    }, waitMs);
  },
  async start(onListen, onSpeak, onDrop) {
    let url = getLiveVoiceUrl();
    if (!url) { voiceCallFail('voice_endpoint', 'missing_voice_url'); return false; }
    // 帶上目前選的角色（決定聲音＋個性；漏帶會永遠是寧寧——7/8 Edward 抓的蟲）
    try { if (typeof currentChar === 'string' && currentChar) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'char=' + encodeURIComponent(currentChar); } catch (e) {}
    // 把使用者改過的名字帶給語音伺服器，讓 AI 知道自己現在叫什麼
    try { const nm = (typeof cname === 'function' ? cname() : ''); if (nm) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'name=' + encodeURIComponent(nm); } catch (e) {}
    try { const _md = (window.MM && window.MM.currentMood) ? window.MM.currentMood() : ''; if (_md) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'mood=' + encodeURIComponent(_md); } catch (e) {}
    // 帶上他挑的興趣話題，讓 AI 開場就聊得對味
    try { const _ts = loadInterests(); if (_ts.length) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'topics=' + encodeURIComponent(_ts.join(',')); } catch (e) {}
    // AI 怎麼稱呼「你」＝個人資料的家人稱呼優先、沒填用名稱（7/9 Edward 拍板：不吃帳號）
    try {
      const _pp = JSON.parse(localStorage.getItem('munea.personProfile') || '{}');
      const _uad = ((_pp.nick || '').trim() || (_pp.name || '').trim());
      if (_uad) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'user=' + encodeURIComponent(_uad);
      // 所在地（可到區）→ 讓寧寧推薦附近真的吃得到的餐廳、聊在地話題（不再亂猜位置 · 7/9 Edward）
      const _loc = (_pp.city || '').trim();
      if (_loc) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'loc=' + encodeURIComponent(_loc);
    } catch (e) {}
    // 能力握手：告訴伺服器「這版 App 接得住 AI 幫你設提醒」→ 只有新版才拿到設提醒工具，舊版不會被假成功（2026-07-09 Edward）
    url += (url.indexOf('?') >= 0 ? '&' : '?') + 'cap_rem=1';
    // 能力握手：「接得住 AI 幫你記行程」（揪一攤）→ 約會/聚餐不再被硬塞成看診提醒（2026-07-16 Edward）
    url += '&cap_evt=1';
    // 能力握手：「接得住 AI 幫你記要問醫生的問題」（口袋問題）→ 舊版不會拿到工具（M1 PR-3）
    url += '&cap_ask=1';
    // 能力握手：「接得住他說藥吃了就替他打勾」（2026-12-21）→ 舊版不會拿到工具
    url += '&cap_dose=1';
    url += '&cap_med_time=1';   // 吃藥提醒收得下「幾點」和「哪天開始」（2026-12-28）
    const _clientRelease = await clientReleaseInfo();
    url += '&app_version=' + encodeURIComponent(_clientRelease.version || '');
    url += '&app_build=' + encodeURIComponent(_clientRelease.build || '');
    url += '&client_protocol=' + encodeURIComponent(_clientRelease.protocol || 0);
    // 熟識度：帶上「聊過幾通」→ 越熟開場越簡短、像老朋友（Edward 2026-07-10「隨熟識度思考語句量」）
    try { url += '&fam=' + (parseInt(localStorage.getItem('munea.callCount') || '0', 10) || 0); } catch (e) {}
    // 當日開場路線：關係熟識度不能代替「今天已問過幾次」。同一通斷線重連沿用原路線，不誤算新通話。
    try {
      if (this._openingSessionId !== activeChatSessionId) {
        const now = new Date();
        const day = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
        let daily = {}; try { daily = JSON.parse(localStorage.getItem('munea.dailyCallOpening') || '{}') || {}; } catch (e2) {}
        this._openingSessionId = activeChatSessionId;
        this._openingDayKey = day;
        this._openingDayCall = daily.day === day ? Math.max(0, parseInt(daily.count || '0', 10) || 0) : 0;
        this._openingRecorded = false;
      }
      url += '&day_call=' + Math.max(0, this._openingDayCall || 0);
    } catch (e) {}
    // Production uses a short-lived token bound to this call's Voice+Avatar lease.
    // 2026-12-17（資安檢測 L3）：以前沒有票就改帶內建通行碼，現在安裝包裡沒有那把碼了——
    // 沒拿到通話票就不連（回 false，走跟「沒有語音網址」同一條既有的失敗路）。
    // 唯一例外是開發直連（開發包＋bypassCallControl，連的是本機引擎）：不帶票，本機有設開發用鑰匙才帶。
    const _callToken = CallControl.active && CallControl.active.call_token;
    if (!_callToken && !usesDevelopmentDirectCall()) { voiceCallFail('voice_socket_connecting', 'call_token_missing'); return false; }
    const _devVoiceKey = _callToken ? '' : devAvatarKey();
    if (_callToken) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(_callToken);
    else if (_devVoiceKey) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'key=' + encodeURIComponent(_devVoiceKey);
    // 網址會整條留在雲端的連線記錄裡；稱呼、心情、所在地、通話憑證改放連線標頭，網址只剩主機位址（2026-12-24）
    const [voiceAddress, voiceParams = ''] = url.split('?');
    url = voiceAddress;
    const voiceProtocols = ['munea.v1', btoa(voiceParams).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')];
    voiceCallMark('voice_socket_connecting', 'pass', { endpoint: url, authMode: _callToken ? 'call_token' : (_devVoiceKey ? 'dev_key' : 'none') });
    this.on = true;
    this.ready = false;   // 伺服器真的接上腦（Gemini session 開好）才會回 ready
    // 這裡是「連線剛建立、還沒接通」的初始值——此時本來就還不該送聲音。
    // 真正接通（markConnected）之後會立刻開麥，不再等她把招呼講完（2026-08-08）。
    this.micOpen = false; this._openMicAfterGreet = false;
    this._topicSaved = false; this._userBuf = '';   // 每通電話重新抓「你聊了什麼」
    this._playoutUntil = 0; this._newAvatarTurn = true; this._micPackets = 0; this._micRebuilds = 0; this._silentKeepaliveAt = 0;
    this._micRecoveries = 0; this._micRecoverAt = 0; this._micTapHintShown = false;   // 通話中復原（換聲音裝置）的次數每通重算
    this._playbackTurn = 0; this._playbackUnderruns = 0; this._turnHasScheduledAudio = false; this._mouthLevels = []; this._turnReceived = true;
    if (this._mouthWords) this._mouthWords.clear();
    this._voiceTurnId = 0; this._localVoiceTurnId = 0; this._lastHumanVoiceAt = 0;
    this._slFallbackAfterTurn = ''; this._slSlowLeads = 0; this._slWouldFallbackSent = false;
    try { clearTimeout(this._slBoundaryFallbackT); } catch (e) {} this._slBoundaryFallbackT = null;
    this._firstAudioRecorded = false; this._firstMicPacketRecorded = false;
    this._serviceIdentity = null;
    this._uplinkOk = false; this.onUplinkOk = null;   // 「你的聲音我收到了」：每通重新證明
    this._uplinkAckSupported = false;                 // 這通的伺服器會不會回上行證明（ready 訊息裡宣告）
    this._firstUserCaptionRecorded = false; this._firstAssistantCaptionRecorded = false;
    // prime() may already have captured the user's first words while account
    // and Gateway preflight ran. Never replace that buffer here.
    this._beginOpeningCapture();
    this._userSpeechMs = 0; this._userSpeechQuietMs = 0; this._userSpeechPeak = 0; this._userSpeechLatched = false; this._pendingUserSpeech = null;
    clearTimeout(this._userSpeechWatchT); this._resetAssistantAudioGate();
    this._dropAssistantAudio = false; this._resetBargeInDetector();
    this.onListen = onListen; this.onSpeak = onSpeak; this.onDrop = onDrop; this.speaking = false; this._speakTimer = null;
    // iOS 只保證在使用者點下通話按鈕的同步呼叫鏈內允許啟動音訊。
    // 先建立並喚醒 AudioContext，也立刻要求麥克風；不要等 WebSocket onopen 才做。
    if (!this.prime()) { this.on = false; voiceCallFail('microphone_requested', this._micUnavailableReason || 'microphone_prime_failed'); return false; }
    // 收音管先建後招呼（蟲 b 根治）：管線跟 WebSocket 握手「並行」建，不再等 onopen 才動工。
    // 送音迴圈建好就開始跑（ws 還沒 open 時 _sendMicBuffer 自然丟包），open 那一刻立即有上行。
    const micPipelineReady = this._primePipelinePromise || this._setupMicPipeline(this._primeMicPromise);
    try { this.ws = new WebSocket(url, voiceProtocols); this.ws.binaryType = 'arraybuffer'; }
    catch (e) { this.on = false; voiceCallFail('voice_socket_construct', e, { endpoint: url }); return false; }
    // 瀏覽器的關閉通知會晚到，那時可能已經在講下一通：每個處理都先確認自己還是目前這條連線
    const ws = this.ws;
    const isCurrent = () => this.ws === ws;
    return await new Promise(resolve => {
      let settled = false;
      const done = ok => { if (!settled) { settled = true; resolve(ok); } };
      this.ws.onopen = async () => {
        if (!isCurrent()) { done(false); return; }
        voiceCallMark('voice_socket_open', 'pass', { endpoint: url });
        this._sameLine = faceSameLineOn(); this._sameLineFellBack = false; this._sameLineWatchStarted = false;   // 同線收聲狀態每通重置
        this._faceDirect = false; this._faceDirectRequested = false; this._faceDirectSession = ''; this._faceDirectTurn = 0;
        this._sameLineWarmup = this._sameLine;
        if (this._sameLineWarmup) this._setFaceAudioMuted(true);
        this._requestFaceDirect();
        try { clearTimeout(this._sameLineWatch); } catch (e) {}
        const micSetup = await micPipelineReady;   // 管線多半早就建好了，這裡只是收結果
        if (!isCurrent()) { done(false); return; }
        if (!micSetup.ok) {
          voiceCallFail('microphone_ready', micSetup.error || 'microphone_unavailable');
          setLocalizedRuntimeHint('microphonePermission'); try { this.ws.close(); } catch (e) {} done(false); return;
        }
        this._resumeAudio();
        this._armUplinkWatch();                        // open 後 3 秒沒有第一包 → 自動重建收音管（最多 2 次）
        this._bindAudioDeviceWatch();                  // 通話中換聲音裝置（藍牙耳機戴上／拿下）→ 檢查麥克風還在不在
        this._armDeadLineWatch('ready_timeout', 10000);   // open 後 10 秒連 ready 都沒到 → 死線重接
        if (this.onConnecting) this.onConnecting();   // 線接上了、腦還在開機 → 顯示「撥通中」載入動態
        done(true);
      };
      this.ws.onmessage = async ev => {
        if (!isCurrent()) return;
        if (typeof ev.data === 'string') {
          try {
            const o = JSON.parse(ev.data);
            if (o.type === 'service_identity') {
              this._serviceIdentity = o;
              voiceCallMark('voice_service_identity', 'pass', {
                version: o.version || '', commit: o.commit || '',
                callProtocol: Number(o.callProtocol) || 0,
                voiceProtocol: o.voiceProtocol || '',
                voiceEngine: o.voiceEngine || '',
                voiceModel: o.voiceModel || '',
                voiceName: o.voiceName || '',
              });
            }
            if (o.type === 'faceaudio_status') {
              const wasDirect = this._faceDirect === true;
              this._faceDirect = o.on === true;
              if (wasDirect && !this._faceDirect) this._newAvatarTurn = true;
              voiceCallMark('voice_face_direct_status', this._faceDirect ? 'pass' : 'fallback', {
                reason: o.reason || '', turn: Number(o.turn) || 0,
              });
              try { trackProductEvent('voice_face_direct_status', {
                result: this._faceDirect ? 'direct' : 'app_relay', reason: o.reason || '',
              }); } catch (e) {}
            }
            if (o.type === 'avatar_pcm_received') {
              Avatar._handlePcmAck(o, 'voice_direct_avatar_ack');
            }
            if (o.type === 'faceaudio_turn' && Number(o.turn) > 0) {
              this._faceDirectTurn = Number(o.turn);
              if (this._sameLine && this._faceDirect) Avatar.beginDirectTurn(this._faceDirectTurn);
            }
            if (o.type === 'interrupted' && this.playCtx) {
              this._dropAssistantAudio = true;
              this._stopAssistantPlayback();
            }
            if (o.type === 'barge_in_ack') {
              // Voice is the sole speaker arbiter. The App only ducks and sends
              // evidence; playback may stop only after this accepted verdict.
              const accepted = o.accepted !== false;
              this._bargeProposalPending = false;
              if (accepted) {
                this._bargeInActive = true;
                // 她那句已經整句收完、只是還在播：停掉就好。再等「這輪結束」等不到，會把她下一句整句丟掉。
                if (!this._turnReceived) this._dropAssistantAudio = true;
                this._stopAssistantPlayback();
                this._postGuardUntil = 0;   // 主機確認是他在講、她也停了：小聲的和講完後的安靜都要送出去，不然會一直等他講完
                window.__muneaSpeechTs = 0;   // 她已經停了：不再多算 0.4 秒「她在出聲」，不然安靜照樣送不出去、他同一句話還會被當成第二次插話
                if (this.onListen) this.onListen();
              } else {
                this._dropAssistantAudio = false;
                this._resetBargeInDetector();
              }
              try {
                trackProductEvent(o.accepted === false ? 'voice_barge_in_rejected' : 'voice_barge_in_accepted', {
                  reason: o.reason || null,
                  evidenceMs: Number(o.evidence_ms) || 0,
                  evidenceBasis: o.evidence_basis || '',
                });
              } catch (e) {}
              voiceCallMark('barge_in_server_ack', 'pass', {
                accepted: o.accepted !== false,
                reason: o.reason || '',
                evidenceMs: Number(o.evidence_ms) || 0,
                evidenceBasis: o.evidence_basis || '',
              });
              this._capBuf = '';
            }
            if (o.type === 'voice_turn_timing' && Number(o.turn) > 0) {
              const turn = Number(o.turn);
              this._voiceTurnId = turn;
              if (window.MuneaVoiceDiagnostics) {
                if (o.stage === 'vad_stop' && this._lastHumanVoiceAt) {
                  window.MuneaVoiceDiagnostics.markTurn(turn, 'last_human_voice', {
                    observedAt: this._lastHumanVoiceAt,
                    basis: 'client_mic_rms',
                  });
                }
                window.MuneaVoiceDiagnostics.markTurn(turn, o.stage, {
                  afterLastVoiceMs: o.afterLastVoiceMs !== null && o.afterLastVoiceMs !== undefined && Number.isFinite(Number(o.afterLastVoiceMs)) ? Number(o.afterLastVoiceMs) : null,
                  afterVadMs: o.afterVadMs !== null && o.afterVadMs !== undefined && Number.isFinite(Number(o.afterVadMs)) ? Number(o.afterVadMs) : null,
                  targetMs: o.targetMs !== null && o.targetMs !== undefined && Number.isFinite(Number(o.targetMs)) ? Number(o.targetMs) : null,
                  turnClass: o.class || '',
                  slowCaller: !!o.slowCaller,
                  basis: o.basis || 'voice_server_monotonic',
                });
              }
              voiceCallMark('voice_turn_' + o.stage, 'pass', { turn, targetMs: Number(o.targetMs) || 0 });
            }
            if (o.type === 'caption' && o.who === 'nening' && o.text && !this._dropAssistantAudio) {   // 寧寧說的話→字幕逐字（累積成一句）
              if (!this._firstAssistantCaptionRecorded) { this._firstAssistantCaptionRecorded = true; voiceCallMark('assistant_first_caption', 'pass'); }
              this._capBuf = (this._capBuf || '') + o.text;
              if (this.onCaption) this.onCaption(this._capBuf);
              if (this._mouthWords) this._mouthWords.caption(o.text);
            }
            if (o.type === 'uplink_ok') {
              // 伺服器親口說「你的聲音我收到了」＝上行證明。叮聲與「接通了」等這一句。
              this._uplinkOk = true;
              voiceCallMark('uplink_confirmed', 'pass');
              if (this.onUplinkOk) { try { this.onUplinkOk(); } catch (e) {} }
            }
            if (o.type === 'ready') {
              const expectedCall = Number((window.MuneaVersion && window.MuneaVersion.callProtocol) || 0);
              const expectedVoice = String((window.MuneaVersion && window.MuneaVersion.voiceProtocol) || '');
              const identity = this._serviceIdentity || {};
              if ((expectedCall && Number(identity.callProtocol || 0) !== expectedCall)
                  || (expectedVoice && String(identity.voiceProtocol || '') !== expectedVoice)) {
                voiceCallFail('voice_protocol_mismatch', 'incompatible_voice_service', {
                  expectedCall, actualCall: Number(identity.callProtocol || 0),
                  expectedVoice, actualVoice: String(identity.voiceProtocol || ''),
                });
                setLocalizedRuntimeHint('reconnecting', true);
                try { this.ws.close(4412, 'incompatible voice protocol'); } catch (e) {}
                return;
              }
              const openingCapture = this._drainOpeningMicCapture();
              this._uplinkAckSupported = o.uplinkAck === true;   // 這版伺服器會回「你的聲音我收到了」
              this.ready = true; voiceCallMark('voice_ready', 'pass', { uplinkAck: this._uplinkAckSupported });
              this._armDeadLineWatch('no_audio_both_ways', 5000);
              // 2026-08-08 Edward：「有一通可以講，但撥通後就又都不能講了」。
              // 開麥本來掛在接通那條路的尾巴（markConnected 之後），但那條路上有兩道
              // 「狀態變了就直接離開」的檢查——一旦命中就整段跳過，麥克風永遠關著。
              // 間歇性正是這樣來的：同一份程式，有時走到、有時沒走到。
              // 改成掛在這裡：腦一接上就開麥。這是「能收音」的最早時機，
              // 而且它在 ready 事件本身，沒有任何提早離開的分支繞得過去。
              if (openingCapture.frames.length) {
                openingCapture.frames.forEach(frame => this._sendMicBuffer(frame));
                voiceCallMark('opening_user_voice_flushed', 'pass', {
                  frames: openingCapture.frames.length,
                  bufferedMs: openingCapture.bufferedMs,
                  detected: openingCapture.detected,
                  candidate: openingCapture.candidate,
                  complete: openingCapture.complete,
                  observedQuietMs: openingCapture.observedQuietMs,
                  waitAfterDetectionMs: this._openingVoiceDetectedAt
                    ? Math.round(performance.now() - this._openingVoiceDetectedAt) : null,
                });
                if (openingCapture.complete) {
                  this.ws.send(JSON.stringify({
                    type: 'audio_end',
                    reason: 'opening_local_boundary',
                    trailing_silence_ms: openingCapture.retainedTailMs,
                  }));
                  voiceCallMark('opening_user_turn_closed', 'pass', {
                    bufferedMs: openingCapture.bufferedMs,
                    observedQuietMs: openingCapture.observedQuietMs,
                    retainedTailMs: openingCapture.retainedTailMs,
                  });
                }
              }
              // Flush the preserved opening utterance (and its boundary when
              // complete) before live callbacks can append newer microphone
              // frames. The next real audio frame reopens Gemini's input stream.
              this._setMicOpen(true); this._openMicAfterGreet = false;
              if (this.onReady) this.onReady(); this._toListening();
              try { localStorage.setItem('munea.lastChatAt', String(Date.now())); } catch (e2) {}
            }   // 腦開機完成 → 語音就緒＋立刻開麥；記下「聊過了」；ready 後 5 秒雙向無聲＝死線重接
            if (o.type === 'caption' && o.who === 'user' && o.text) {
              this._ackUserSpeech();
              if (this.playCtx && this._mouthWords && this._mouthWords.feel) this._mouthWords.feel.him(o.text, this._mouthClock());
              if (!this._firstUserCaptionRecorded) { this._firstUserCaptionRecorded = true; voiceCallMark('asr_first_caption', 'pass'); }
              if (!this._topicSaved) {
                // 首頁「記得你說…」的在地記憶：抓這通電話你說的第一句話
                this._userBuf = (this._userBuf || '') + o.text;
                // 只存「乾淨、像一句話」的內容當首頁話題，擋語音辨識亂碼／英數雜訊（Edward 2026-07-12）
                const clean = this._userBuf.replace(/\s+/g, '');
                const cjk = (clean.match(/[一-龥]/g) || []).length;
                const looksClean = clean.length >= 5 && clean.length <= 16 && muneaIsCleanSpeechText(clean);   // 改用共用嚴格守門：出現任一日文/韓文/俄文字元就擋（Edward 2026-07-14 事故：「アラ」混在中文裡、比例式守門放行）
                if (looksClean) { try { localStorage.setItem('munea.lastTopic', clean.slice(0, 16)); } catch (e3) {} this._topicSaved = true; }
                else if (clean.length >= 24) { this._topicSaved = true; }   // 累積夠長仍不乾淨＝這通沒有適合話題、別硬塞亂碼
              }
            }
            if (o.type === 'turn_complete') {
              this._turnReceived = true;
              const interruptedTurn = !!this._dropAssistantAudio;
              this._dropAssistantAudio = false;
              this._resetBargeInDetector();
              if (interruptedTurn) Avatar.reset();
              else if (!this._faceDirect) Avatar.finish(); // direct route 由 Voice 在最後 PCM 後送 finish，避免跨 WS 亂序
              if (!interruptedTurn && this._slFallbackAfterTurn) this._scheduleSameLineBoundaryFallback();
              this._newAvatarTurn = true;
              this._resetAssistantAudioGate();
              this._toListening(); this._capBuf = '';
              if (this._mouthWords) this._mouthWords.endTurn();
            }   // 她講完 → 換你講、麥克風重開、字幕緩衝清空
            if (o.type === 'relay_spoken' && o.id) { this._relaySpokenId = o.id; rememberSpokenFamilyRelay(this._pendingRelay); }
            if (o.type === 'care_opening_sent') { markCareOpeningAsked(this._careHint); this._careHint = null; }
            if (o.type === 'relay_interrupted' && o.id && this._pendingRelay && o.id === this._pendingRelay.id) this._finishRelay('release');
            if (o.type === 'relay_rejected' && o.id && this._pendingRelay && o.id === this._pendingRelay.id) this._finishRelay('release');
            if (o.type === 'action' && o.action) {   // AI 要「幫你做進 App」（設看診/用藥提醒）→ 執行
              let result = { ok: false, error: 'app_action_unavailable' };
              try {
                if (window.__muneaHandleVoiceAction) result = await withRingNote(o.action, window.__muneaHandleVoiceAction(o.action, o.args || {}));
              } catch (eAct) { result = { ok: false, error: String(eAct && eAct.message || 'app_action_failed') }; }
              try {
                if (isCurrent() && ws.readyState === 1) ws.send(JSON.stringify({   // 做完時可能已換下一通，結果不能回給別通
                  type: 'action_result', id: o.id, action: o.action, ok: !!(result && result.ok),
                  result: result && result.ok ? result : undefined,
                  error: result && !result.ok ? (result.error || 'app_action_failed') : undefined,
                }));
              } catch (eAck) {}
            }
          } catch (e) {}
          return;
        }
        if (!this.playCtx) return;
        this._turnReceived = false;   // 這一輪的聲音還在來；收到 turn_complete 才算整句收完
        if (this._dropAssistantAudio) return;
        const audioData = this._takeAssistantAudio(ev.data);
        if (!audioData) return;
        if (!this._firstAudioRecorded) {
          this._firstAudioRecorded = true;
          voiceCallMark('voice_first_audio', 'pass', { bytes: audioData.byteLength });
        }
        if (this._newAvatarTurn) {
          if (this._slFallbackAfterTurn && this._sameLineFellBack !== true) {
            this._sameLineFallBackNow(this._slFallbackAfterTurn);
          }
          const timingTurn = (this._sameLine && this._faceDirect && this._faceDirectTurn) ||
            this._voiceTurnId || ((this._localVoiceTurnId || 0) + 1);
          this._localVoiceTurnId = timingTurn;
          if (this._sameLine && this._faceDirect) Avatar.beginDirectTurn(timingTurn);
          else Avatar.beginTurn(timingTurn);       // App relay 才由手機清上一輪；direct route 由 Voice 排序 reset→PCM
          this._slFaceStarted = false; this._slTurnStartAt = 0; this._slPrevBytes = -1; this._slStallStreak = 0;
          if (this._sameLine && !this._sameLineWarmup && this._sameLineFellBack !== true) this._setFaceAudioMuted(false);
          if (this._openMicAfterGreet) { this._setMicOpen(true); this._openMicAfterGreet = false; }
          this._newAvatarTurn = false;
          this._playoutUntil = 0;
          this._playbackTurn = (this._playbackTurn || 0) + 1;   // 斷過聲就整通都多留一點緩衝，不每輪從頭再斷一次
          this._turnHasScheduledAudio = false;
        }
        this._notePlayout(audioData.byteLength);     // Gemini 會快轉送完資料；用「音訊實際長度」算何時真的播完
        if (this._sameLineWarmup) this._setFaceAudioMuted(true);
        if (!(this._sameLine && this._faceDirect)) Avatar.feed(audioData); // direct route 不再繞手機二次上行
        this._toSpeaking();                                        // 收到她的聲音 → 進入「她在說」
        const i16 = new Int16Array(audioData), f = new Float32Array(i16.length);
        for (let k = 0; k < i16.length; k++) f[k] = i16[k] / 0x8000;
        let ps = 0; for (let k = 0; k < f.length; k++) ps += f[k] * f[k];
        this.playLevel = Math.min(1, Math.sqrt(ps / f.length) * 3.4);   // 即時音量→講話波頻高度
        // 同線模式：聲音只從 faceVid（臉那條線）出，faceAud 只量測、永久靜音。
        // 保底：頭一段講話若 3 秒內完全沒收到同線音軌 → 之後這通改回本地播放。
        if (this._sameLine && !this._sameLineWarmup && this._sameLineFellBack !== true) {
          if (!this._sameLineWatchStarted) {
            this._sameLineWatchStarted = true;
            try { Avatar._faceAudMaxLevel = 0; } catch (e) {}
            this._sameLineWatch = setTimeout(async () => {
              let mx = 0; try { mx = Avatar._faceAudMaxLevel || 0; } catch (e) {}
              // iPhone 上 Web Audio 讀遠端串流會恆為 0（Safari 已知坑）→ 不能只信量表 mx。
              // 第二證人：連線「真的有沒有收到聲音位元組」（getStats，iPhone 讀得到）——有流量＝同線活著、別退回。
              let bytes = 0, alevel = -1, hasStats = false;
              try {
                const rcv = Avatar._faceAudReceiver;
                if (rcv && rcv.getStats) {
                  const st = await rcv.getStats();
                  st.forEach(r => { if (r.type === 'inbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) { hasStats = true; if (typeof r.bytesReceived === 'number') bytes = r.bytesReceived; if (typeof r.audioLevel === 'number') alevel = r.audioLevel; } });
                }
              } catch (e) {}
              const streamAlive = (bytes > 3000) || (alevel > 0.001);   // 連線收到夠多聲音位元組＝真的有聲在傳
              try { Avatar._diagNote('3秒查:量表=' + mx.toFixed(3) + ' 流量=' + bytes + 'B 音量=' + (alevel < 0 ? '無' : alevel.toFixed(3)) + (hasStats ? '' : '(無stats)')); } catch (e) {}
              try { trackProductEvent('sameline_check', { result: (mx < 0.015 && !streamAlive) ? 'fellback' : 'kept', mx: +(mx || 0).toFixed(3), bytes: bytes, audioLevel: alevel, hasStats: hasStats, trail: (Avatar._diagTrail || []).join(' | ') }); } catch (e) {}   // 回報後台=不用靠截圖也拿得到真機診斷（Codex 2026-07-12 建議）
              if (mx < 0.015 && !streamAlive) {
                this._sameLineFellBack = true;
                // 關鍵：退回本地播放的同時「把同線那軌靜音」——不然引擎晚點醒過來、兩邊一起出聲＝回答重疊（Edward 2026-07-11 真機抓到）
                try { const _fa = document.getElementById('faceAud'); if (_fa) _fa.muted = true; } catch (e) {}
                try { const _fv = document.getElementById('faceVid'); if (_fv) _fv.muted = true; } catch (e) {}   // 聲音改走影像播放器後（1.24.4）：退回時它也要閉嘴、同理防重疊
                try { Avatar._diagNote(muneaT('avatar.forceNoSoundFallback', '判定真沒聲→退回本地(會慢)'), true); } catch (e) {}
                try { localStorage.setItem('munea.sameLineFellBack', String(Date.now())); } catch (e) {}
              } else {
                try { Avatar._diagNote(muneaT('avatar.forceSameLineAlive', '同線活著→維持不退回') + (mx < 0.015 ? muneaT('avatar.forceIphoneWorkaround', '(繞過iPhone坑)') : ''), mx < 0.015); } catch (e) {}
              }
            }, 3000);
          }
          this._armSameLineStutterWatch();   // 中途斷續監測（2026-07-29）：開頭 3 秒查只擋「死掉」，這支擋「斷續」
          this._toListening();                                    // 依實際應播完時間換手，不再用「資料停止到貨」誤判句尾
          return;                                                  // 不本地排程（聲音由 faceAud 出）
        }
        this._scheduleLocalPlayback(f);                            // 本地備援同樣等排程音訊真的播完才開麥
      };
      this.ws.onclose = event => {
        if (!isCurrent()) { done(false); return; }
        const wasOpen = this.on;
        if (wasOpen) voiceCallFail('voice_socket_closed', 'ws_' + (event.code || 0), { closeCode: event.code || 0, closeReason: event.reason || '', wasClean: !!event.wasClean });
        done(false); this.stop(); if (wasOpen && onDrop) onDrop();
      };
      this.ws.onerror = () => { if (!isCurrent()) { done(false); return; } voiceCallFail('voice_socket_error', 'websocket_error', { endpoint: url }); done(false); };
    });
  },
  stop() {
    if (this._pendingRelay) this._finishRelay(this._relaySpokenId ? 'ack' : 'release');
    this.on = false;
    this._primeCancelled = true;
    this.ready = false;
    clearTimeout(this._speakTimer); clearTimeout(this._micWatchT); clearTimeout(this._userSpeechWatchT); this._playoutUntil = 0; this._newAvatarTurn = true;
    clearTimeout(this._uplinkWatchT); clearTimeout(this._deadLineWatchT);   // 收音管看門＋死線看門一起收
    this._unbindAudioDeviceWatch();                                          // 換聲音裝置的監聽與待辦一起收
    this.micOpen = false; this._openMicAfterGreet = false;
    this._openingCaptureActive = false; this._openingCapture = null; this._openingVoiceDetectedAt = 0;
    try { clearTimeout(this._duckConfirmT); } catch (e) {}
    this._duckPendingAt = 0;
    this._sameLineWarmup = false;
    this._faceDirect = false; this._faceDirectRequested = false; this._faceDirectSession = ''; this._faceDirectTurn = 0;
    this._pendingUserSpeech = null; this._resetAssistantAudioGate();
    this._dropAssistantAudio = false; this._resetBargeInDetector();
    try { clearTimeout(this._sameLineWatch); } catch (e) {} this._sameLineWatchStarted = false;   // 同線保底計時器一起收
    try { clearInterval(this._slStutterT); } catch (e) {} this._slStutterT = null;   // 中途斷續監測一起收（2026-07-29）
    try { clearTimeout(this._slBoundaryFallbackT); } catch (e) {} this._slBoundaryFallbackT = null; this._slFallbackAfterTurn = '';
    try { Avatar.stop(); } catch (e) {}   // 掛斷＝臉一起收（所有掛斷路徑都走這裡）
    try { const c = document.getElementById('chat'); if (c && c.dataset.state === 'connecting') c.dataset.state = 'idle'; } catch (e) {}
    try { if (this.proc) this.proc.disconnect(); } catch (e) {}
    try { if (this._micSrc) this._micSrc.disconnect(); } catch (e) {}
    try { if (this.mic) this.mic.getTracks().forEach(t => t.stop()); } catch (e) {}
    const pendingMic = this._primeMicPromise; this._primeMicPromise = null; this._primePipelinePromise = null;
    if (pendingMic) pendingMic.then(r => { try { if (r && r.stream) r.stream.getTracks().forEach(t => t.stop()); } catch (e) {} });
    try { if (this.ws) this.ws.close(); } catch (e) {}
    try { if (this.ac) this.ac.close(); } catch (e) {}
    try { if (this.playCtx) this.playCtx.close(); } catch (e) {}
    try { if (window.MuneaAvSyncMeter) MuneaAvSyncMeter.stop(); } catch (e) {}   // 延遲量測器一起收
    this._avAnalyser = null;                                                      // playCtx 關了→分析器作廢，下通重建
    this._playGain = null;
    this.ws = this.ac = this.mic = this.proc = this._micSrc = this.playCtx = null;
  },
};
window.MuneaLiveVoice = LiveVoice;

// ── 聲↔臉 延遲量測器（Edward 2026-07-10：肉眼抓延遲太累、改用機器量）─────────────────
// 原理：同一個時鐘下，同時盯「播出去的聲音何時起」＋「臉的嘴巴那塊畫面何時開始動」，
// 兩個「開始」時間相減＝這句話的延遲秒數。左下角小字直接顯示（近幾句平均＋建議補償值）。
// 進階：munea.avSyncAuto=1 時，量到多少就自動把「聲音等臉」的時間補到剛好對齊（代價：她回話會慢一點）。
// 2026-07-11 施工圖②降級為隱藏除錯工具：munea.debug=1 才啟動，預設完全不跑（不建 canvas、不取像素、不顯示浮層）——
// 預設開著時它每幀取像素白燒長輩舊 iPhone CPU、螢光浮層又像 bug（Edward 抱怨的閃爍元凶）。
const AvSyncMeter = {
  on: false, _raf: 0, _video: null, _canvas: null, _ctx: null, _prev: null, _overlay: null,
  _audioHot: false, _videoHot: false, _pendA: false, _tA: 0, _samples: [], _lastTune: 0,
  start(videoEl) {
    if (this.on) return;
    try {
      // 2026-08-12（Edward：長通話聲嘴會漂、但 6 分鐘內的自動驗收都過）：從 debug 專用
      // 改成整通都量、逐輪把「聲音起→嘴巴動」的差記進帳（av_onset_lag_ms），拿他真機
      // 長通話的帳看第幾分鐘開始歪。浮層照舊只有 munea.debug=1 才顯示；平時無畫面、
      // 且只在「她正在講話」的時間窗內取像素（見 _loop），不整通燒電。
      this._video = videoEl || document.getElementById('faceVid');
      this._canvas = document.createElement('canvas'); this._canvas.width = 48; this._canvas.height = 48;
      this._ctx = this._canvas.getContext('2d', { willReadFrequently: true });
      if (localStorage.getItem('munea.debug') === '1') {
        this._overlay = document.createElement('div');
        this._overlay.style.cssText = 'position:fixed;left:10px;bottom:12px;z-index:99999;background:rgba(12,14,20,.78);color:#fff;font:600 12px/1.5 -apple-system,system-ui,sans-serif;padding:7px 10px;border-radius:10px;pointer-events:none;white-space:pre;letter-spacing:.2px;';
        this._overlay.textContent = '延遲量測：聽聲音、看嘴巴中…';
        document.body.appendChild(this._overlay);
      }
      this._samples = []; this._prev = null; this._audioHot = this._videoHot = this._pendA = false;
      this.on = true; this._loop();
    } catch (e) {}
  },
  _ensureAnalyser() {
    if (LiveVoice._avAnalyser || !LiveVoice.playCtx) return LiveVoice._avAnalyser || null;
    try {
      const a = LiveVoice.playCtx.createAnalyser(); a.fftSize = 512; a.smoothingTimeConstant = 0.2;
      a.connect(LiveVoice.playCtx.destination); LiveVoice._avAnalyser = a;   // 之後的每段聲音都會串過它（透明、不改音）
    } catch (e) {}
    return LiveVoice._avAnalyser || null;
  },
  _audioRms() {
    const a = this._ensureAnalyser(); if (!a) return 0;
    const buf = new Uint8Array(a.fftSize); a.getByteTimeDomainData(buf);
    let s = 0; for (let i = 0; i < buf.length; i += 2) { const v = (buf[i] - 128) / 128; s += v * v; }
    return Math.sqrt(s / (buf.length / 2));   // 0~1 播出去的聲音能量
  },
  _mouthMotion() {
    const v = this._video; if (!v || !v.videoWidth) return 0;
    try {
      const sw = v.videoWidth, sh = v.videoHeight;
      this._ctx.drawImage(v, sw * 0.30, sh * 0.33, sw * 0.40, sh * 0.17, 0, 0, 48, 48);   // 嘴巴區＝高度33-50%（7/10 錄影逐格驗證：55%以下是胸口、之前盯錯位置才一直不出數字）
      const cur = this._ctx.getImageData(0, 0, 48, 48).data; let m = 0, n = 0;
      if (this._prev) { for (let i = 0; i < cur.length; i += 8) { m += Math.abs(cur[i] - this._prev[i]); n++; } }
      this._prev = cur;
      return n ? (m / n / 255) : 0;   // 0~1 嘴巴那塊畫面的變化量
    } catch (e) { return 0; }
  },
  _loop() {
    if (!this.on) return;
    const now = performance.now();
    // 她的聲音有兩條可能的路：舊 relay（伺服器 PCM 給 App 播、看 _playoutUntil）
    // 與現役直送（聲音只在臉的音軌上、App 沒有 PCM——8/13 抓到儀表整通空帳的原因：
    // 只等 _playoutUntil 的話，直送模式永遠等不到）。臉音軌的音量 Avatar._faceAudLevel
    // 每次醒來都看一眼（便宜、不取像素），兩條路哪條有聲就開窗。
    const faceLevel = Number((typeof Avatar !== 'undefined' && Avatar._faceAudLevel) || 0);
    if (faceLevel > 0.02) this._lastFaceHotAt = now;
    const playoutWindow = (typeof LiveVoice !== 'undefined' && LiveVoice._playoutUntil && now < LiveVoice._playoutUntil + 1200);
    const faceWindow = this._lastFaceHotAt && (now - this._lastFaceHotAt) < 1200;
    if (!playoutWindow && !faceWindow) {
      this._audioHot = this._videoHot = this._pendA = false; this._prev = null;
      this._raf = 0; setTimeout(() => { if (this.on && !this._raf) this._loop(); }, 300);
      return;
    }
    const ar = Math.max(this._audioRms(), faceLevel), mm = this._mouthMotion();
    if ((ar > 0.045 || faceLevel > 0.03) && !this._audioHot) { this._audioHot = true; this._tA = now; this._pendA = true; }   // 聲音：靜→起
    else if (ar < 0.02) this._audioHot = false;
    if (mm > 0.028 && !this._videoHot) {                                                                  // 嘴巴：靜→動
      this._videoHot = true;
      if (this._pendA) {
        const d = (now - this._tA) / 1000;
        if (d > 0.05 && d < 5.5) {
          this._samples.push(d); if (this._samples.length > 6) this._samples.shift(); this._pendA = false;
          // 逐輪記帳：整通的「聲音起→嘴巴動」序列。長通話會不會越漂越多，帳一拉開看斜率就知道。
          try { trackProductEvent('av_onset_lag_ms', { ms: Math.round(d * 1000), turn: (typeof LiveVoice !== 'undefined' && LiveVoice._playbackTurn) || 0 }); } catch (e) {}
          this._render(); this._maybeTune();
        }
      }
    } else if (mm < 0.014) this._videoHot = false;
    this._raf = requestAnimationFrame(() => this._loop());
  },
  _avg() { const n = this._samples.length; return n ? this._samples.reduce((a, b) => a + b, 0) / n : 0; },
  _render() {
    if (!this._overlay) return;
    const n = this._samples.length, last = n ? this._samples[n - 1] : 0, avg = this._avg();
    const curW = parseInt(localStorage.getItem('munea.faceSyncMs') || '900', 10);
    const suggest = Math.max(0, Math.min(2800, Math.round(curW + avg * 1000)));   // 想對齊該把「聲音等臉」設多少
    const auto = ((localStorage.getItem('munea.avSyncAuto') || '1') === '1') ? '（自動補償中）' : '';   // 7/11 起預設開：量到差多少就自動補多少
    this._overlay.textContent = `臉比聲音慢 ${last.toFixed(1)}s（這句）\n近 ${n} 句平均 ${avg.toFixed(1)}s${auto}\n對齊建議：聲音等臉 ${suggest}ms`;
  },
  _maybeTune() {
    // 舊水管拆除（1.24.6）：新引擎＝臉聲同線原生對齊、退回也用寫死小等待——校時器只准看、不准動手
    //（它是舊雙管世界的拐杖，在新世界會把聲音越推越後＝嘴先動的機制源；量測顯示照舊、供機器人成績單用）
    if (!this._overlay) return;   // 2026-08-12 整通量測上線後的保險：沒開 debug 浮層＝純記帳模式，絕不動手調時間
    try { if (typeof faceEngine === 'function' && faceEngine() === 'flashhead') return; } catch (e) {}
    if ((localStorage.getItem('munea.avSyncAuto') || '1') !== '1') return;   // 7/11 起預設開（Edward 拍板對齊為正解）；munea.avSyncAuto=0 可關
    if (this._samples.length < 3) return;
    const now = performance.now(); if (now - this._lastTune < 4000) return;   // 每 4 秒最多調一次、給它時間穩
    const sorted = this._samples.slice().sort((a, b) => a - b), med = sorted[Math.floor(sorted.length / 2)];
    const curW = parseInt(localStorage.getItem('munea.faceSyncMs') || '900', 10);
    const newW = Math.max(0, Math.min(2800, Math.round(curW + med * 1000)));   // D=臉lag−等待 → 等待+=D 一步對齊
    if (Math.abs(newW - curW) > 120) {
      try { localStorage.setItem('munea.faceSyncMs', String(newW)); } catch (e) {}
      this._lastTune = now; this._samples = [];   // 換了等待時間 → 清掉重量、看新的對齊結果
    }
  },
  stop() {
    this.on = false; if (this._raf) cancelAnimationFrame(this._raf);
    if (this._overlay) { try { this._overlay.remove(); } catch (e) {} this._overlay = null; }
    this._prev = null; this._samples = [];
  },
};
window.MuneaAvSyncMeter = AvSyncMeter;

/* 收到你的聲音（2026-12-20 新設計；前身是 8/10 的「點線」波紋）：長輩一開口，麥克風鍵就透出奶油黃（奶油黃＝你的聲音）。
   規矩照舊：① 只有長輩講話才會亮——寧寧出聲時一律歸零，擴音的回音漏進麥克風也不算；② 撥號中一律不亮，
   接通了才動。不畫圖、不改大小，只調那一層顏色的深淺。 */
const FaceWave = {
  raf: 0, cur: 0, _shown: 0,
  // 靜音門檻（2026-08-01）：安靜房間的底噪經過 micLevel 放大約落在 0.05-0.1，
  // 低於這條線一律當作沒聲音＝不亮。調高＝更安靜但小聲說話會慢半拍才亮。
  QUIET_FLOOR: 0.12,
  // 該亮多少：她在出聲就一律 0；否則看麥克風、扣掉底噪門檻。
  // 拆成純函式方便驗（吃兩個數字、吐一個數字，不碰畫面）。
  gate(micLevel, herVoiceOn) {
    if (herVoiceOn) return 0;
    const v = Math.max(0, Math.min(1, Number(micLevel) || 0));
    return v < FaceWave.QUIET_FLOOR ? 0 : (v - FaceWave.QUIET_FLOOR) / (1 - FaceWave.QUIET_FLOOR);
  },
  level() {
    // 撥號中一律不亮（Edward 8/12：「撥號中就開始在收音了，有問題」）。
    // 麥克風確實從撥號手勢就先錄著——那是為了不漏掉他的第一句話（接通立刻補送）；
    // 但畫面不該在還沒接通時就亮收音回饋，看起來像偷聽。錄歸錄、畫面等真的接通才動。
    try {
      const sc = document.getElementById('chat');
      if (sc && sc.dataset.state === 'connecting') return 0;
    } catch (e) {}
    let her = false;
    try { her = typeof speechActive === 'function' && speechActive(); } catch (e) {}
    const mic = (typeof LiveVoice !== 'undefined' && LiveVoice.micLevel) || 0;
    return this.gate(mic, her);
  },
  _paint(v) {
    if (v === this._shown) return;
    if (v && this._shown && Math.abs(v - this._shown) < 0.03) return;   // 差一點點就不重畫
    const b = document.getElementById('chatMic'); if (!b) return;
    this._shown = v;
    b.style.setProperty('--voice', v.toFixed(2));
  },
  start() {
    if (this.raf) return;
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      this.cur += (this.level() - this.cur) * 0.35;          // 平滑起落，不閃
      if (this.cur < 0.004) this.cur = 0;
      this._paint(this.cur ? Math.min(1, 0.3 + this.cur * 1.4) : 0);
    };
    this.raf = requestAnimationFrame(loop);
  },
  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0; this.cur = 0;
    this._paint(0);
  },
};
window.MuneaFaceWave = FaceWave;

/* 接通提示音（2026-08-12 · Edward 1.0.66/67 實機「第一句等很久、以為當機、會再問一次」）：
   長輩按下通話後有一段安靜的等待（領顯卡、暖機、她準備開口），眼睛沒盯著字幕就以為當機。
   在「真的接通、可以講話了」那一刻給一聲很輕的兩音提示（本地合成、零延遲、不走模型），
   把「線通了」跟「她開口」在耳朵上拆開——聽到叮聲就知道沒當機，也就不會再問第二次
   引發插話連鎖。音量刻意壓低（比她說話小很多），只做信號、不做鈴聲。 */
const CallChime = {
  _ctx: null,
  // 建聲音引擎要在使用者手勢裡做（瀏覽器規矩）：撥號那一下就是手勢
  arm() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      // 上一通在背景被掛斷時，這顆會卡在 'interrupted'／'closed'：直接換一顆新的（現在就在撥號手勢裡）。
      if (this._ctx && this._ctx.state !== 'running' && this._ctx.state !== 'suspended') {
        try { this._ctx.close(); } catch (e) {}
        this._ctx = null;
      }
      if (!this._ctx) this._ctx = new AC();
      if (this._ctx.state === 'suspended') { const p = this._ctx.resume(); if (p && p.catch) p.catch(() => {}); }
    } catch (e) {}
  },
  play() {
    try {
      const ctx = this._ctx; if (!ctx || ctx.state !== 'running') return;
      const t0 = ctx.currentTime + 0.02;
      [[659.25, 0], [880, 0.13]].forEach(([freq, at]) => {   // E5→A5 上行兩音＝「通了」的語感
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'sine'; osc.frequency.value = freq;
        gain.gain.setValueAtTime(0, t0 + at);
        gain.gain.linearRampToValueAtTime(0.055, t0 + at + 0.02);
        gain.gain.linearRampToValueAtTime(0, t0 + at + 0.14);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(t0 + at); osc.stop(t0 + at + 0.16);
      });
    } catch (e) {}
  },
};

// 進聊聊頁：她像朋友一樣「主動先開口」（帶記憶＋今日狀態）
let callConnected = false;
let callDialing = false;
let callPreflightPending = false;
// 每通電話一個流水號（2026-12-24）：撥號時換新號碼，掛斷或取消就作廢，這通的計時器一起清掉。
// 撥號途中每一段等待回來都先對號碼，不是目前這通就不動作——
// 以前撥號→取消→再撥，第二通會被第一通的 30 秒計時器掛掉。
const CallTurn = {
  no: 0,
  _timers: new Set(),
  begin() { this.end(); return this.no; },
  isCurrent(no) { return no === this.no; },
  later(no, fn, ms) {
    const id = setTimeout(() => { this._timers.delete(id); if (this.isCurrent(no)) fn(); }, ms);
    this._timers.add(id);
    return id;
  },
  end() { this.no += 1; this._timers.forEach(id => clearTimeout(id)); this._timers.clear(); },
};
function setCallPreflightPending(on, pendingLabel = muneaT('voice.call.end', '')) {
  callPreflightPending = on;
  try { CallKeepAwake.sync(); } catch (e) { console.warn('[keepAwake]', e); }
  if (!on) hideBusyCard();   // 排隊卡跟著撥號前置狀態走：接通／取消／失敗任何一條路離開排隊就收卡
  // 2026-08-01：撥號前置一結束、又沒真的撥起來（失敗／取消／被擋），把提早切過去的
  // 「撥通中」畫面收回待機——配合 connectCall 開頭「先切畫面再跑網路」那一刀。
  if (!on && !callDialing && !callConnected) {
    try {
      const _c = document.getElementById('chat');
      if (_c && _c.dataset.state === 'connecting') _c.dataset.state = 'idle';
    } catch (e) {}
  }
  renderChatSay();
  const b = $('#callToggle'); if (!b) return;
  b.setAttribute('aria-busy', on ? 'true' : 'false');
  const lbl = $('#callToggleLabel');
  if (lbl && on) lbl.textContent = pendingLabel;
  else if (lbl && !callDialing) lbl.textContent = callConnected
    ? muneaT('voice.call.end', '')
    : muneaT('voice.call.start', '');
}
// 撥號中：上面寫「撥號中」＋三點，按鈕已經是「結束通話」（隨時可以取消）；真的接通才開始計時（Edward 7/9）
function setCallDialing(on) {
  if (on) setCallPreflightPending(false);
  callDialing = on;
  try { CallKeepAwake.sync(); } catch (e) { console.warn('[keepAwake]', e); }
  renderChatSay();
  const b = $('#callToggle'); if (!b) return;
  b.classList.toggle('dialing', on);
  const lbl = $('#callToggleLabel');
  if (lbl) lbl.textContent = (on || callConnected)
    ? muneaT('voice.call.end', '')
    : muneaT('voice.call.start', '');
}
// 通話中螢幕不睡（2026-11-08 Edward：「開啟聊聊時應該都要判定是通話中，螢幕不應該跳保護程式」）。
// 撥號前置／撥通中／通話中任一成立就叫手機別自動鎖屏；三個都結束才放回去。
// iPhone／Android 走 App 自帶的原生小外掛 KeepAwake（iOS isIdleTimerDisabled、Android FLAG_KEEP_SCREEN_ON）；
// 瀏覽器（官網試用、開發）退而用標準的螢幕喚醒鎖，拿不到就算了——不能讓這件事影響通話。
const CallKeepAwake = {
  on: false,
  _web: null,
  _plugin() { return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.KeepAwake) || null; },
  sync() {
    const want = !!(callPreflightPending || callDialing || callConnected);
    if (want === this.on) return;
    this.on = want;
    const p = this._plugin();
    if (p) {
      try {
        const done = want ? p.keepAwake() : p.allowSleep();
        if (done && typeof done.catch === 'function') done.catch(err => console.warn('[keepAwake] native', err));
      } catch (err) { console.warn('[keepAwake] native', err); }
      return;
    }
    this._webLock(want);
  },
  // 回到前景時強制再套一次（2026-11-16）：sync() 看到「想要的跟記著的一樣」就不動，
  // 但離開畫面那段時間系統可能已經把「不睡」收回去——仍在通話就重新要一次。
  reassert() {
    const want = !!(callPreflightPending || callDialing || callConnected);
    this.on = want;
    if (!want) return false;
    const p = this._plugin();
    if (p) {
      try {
        const done = p.keepAwake();
        if (done && typeof done.catch === 'function') done.catch(err => console.warn('[keepAwake] native', err));
      } catch (err) { console.warn('[keepAwake] native', err); }
      return true;
    }
    if (!this._web) this._webLock(true);
    return true;
  },
  async _webLock(want) {
    try {
      if (!want) { if (this._web) { const l = this._web; this._web = null; await l.release(); } return; }
      if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function' && document.visibilityState === 'visible') {
        this._web = await navigator.wakeLock.request('screen');
        this._web.addEventListener('release', () => { this._web = null; });
      }
    } catch (err) { console.warn('[keepAwake] web', err); }
  },
};
// 回到前景、還在通話就再要一次「不睡」：網頁版的喚醒鎖切到背景會被系統收走，
// 手機 App 也重新套用一次（reassert 不看記著的狀態，一律重設）。
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { try { CallKeepAwake.reassert(); } catch (e) { console.warn('[keepAwake]', e); } }
});
function setCallToggle(connected) {
  callConnected = connected;
  callDialing = false;
  setCallPreflightPending(false);
  try { CallKeepAwake.sync(); } catch (e) { console.warn('[keepAwake]', e); }
  const _b0 = $('#callToggle'); if (_b0) _b0.classList.remove('dialing');
  // 新的一通從乾淨的狀態開始；掛斷後把這通的東西收乾淨：靜音歸零（不然下一通畫面寫著靜音、其實在收音）、
  // 字幕框拿掉（不然待機畫面還留著上一通最後一句）。
  chatSayState = ''; chatDone = null; clearTimeout(chatDoneTimer);
  if (!connected) {
    setMicMuted(false);
    const box = document.querySelector('.face-caption-box'); if (box) box.remove();
  }
  renderChatSay();
  const b = $('#callToggle');
  if (!b) return;
  b.classList.toggle('start', !connected);
  b.classList.toggle('end', connected);
  const pts = document.querySelector('.hud-pill.pts');
  if (pts) pts.style.display = (connected || ptsPillHidden()) ? 'none' : '';   // 通話中讓畫面乾淨；免費 0 點不掛牌
  const lbl = $('#callToggleLabel');
  if (lbl) lbl.textContent = connected
    ? muneaT('voice.call.end', '')
    : muneaT('voice.call.start', '');
}

// ===== 待機動態（Edward 7/9 供片）：進聊聊頁播「打招呼」一次 → 「待機」循環；按通話即停回靜態，交給語音＋雲端臉 =====
// 2026-09-30：寧寧改成扁平插畫（companion-face.js 在最上層自己動），照片的打招呼／待機影片退役；
// 男生角色已下線。沒有動態素材的角色 FaceIdle 會自動停在靜態圖。
const FACE_MOTION = {
  'munea-2d-xiaoyun': { hello: 'avatars/motion/xiaoyun-hello.mp4', idles: ['avatars/motion/xiaoyun-idle.mp4'] },
  'munea-2d-mimi': { hello: 'avatars/motion/mimi-hello.mp4', idles: ['avatars/motion/mimi-idle.mp4', 'avatars/motion/mimi-idle2.mp4'] },   // 咪咪有兩段待機（含舔鼻子）輪著播
};
function currentFaceTemplate() {
  try {
    const P = window.MuneaCompanionProfile;
    const raw = (typeof currentAvatarId !== 'undefined' && currentAvatarId)
      ? currentAvatarId
      : (((P && P.loadProfile ? P.loadProfile() : null) || {}).templateId || '');
    return P && P.normalizeTemplateId ? P.normalizeTemplateId(raw) : (raw || 'nening-real-female');
  } catch (e) { return 'nening-real-female'; }
}
const FaceIdle = {
  // 輪播引擎：打招呼一次 → 多段待機輪流（咪咪有兩段）。兩支播放器輪班：下一段永遠先在底下備好、
  // 真的出畫面才交叉淡入，上一段停在最後一格墊著——任何換片點都沒有黑格、不閃頻（Edward 7/9）
  vA: null, vB: null, active: false, _gen: 0, _front: null, _back: null, _idles: null, _nextIdx: 0,
  _mk(suffix) {
    const img = document.getElementById('faceImg');
    if (!img || !img.parentElement) return null;
    const v = document.createElement('video');
    v.id = 'faceIdle' + suffix; v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'auto';
    v.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .28s ease;pointer-events:none';
    img.insertAdjacentElement('afterend', v);   // 蓋在靜態照上、壓在雲端臉(faceVid)下
    v.onended = () => { if (FaceIdle.active && v === FaceIdle._front) FaceIdle._swap(); };
    return v;
  },
  ensure() {
    if (!this.vA) this.vA = this._mk('A');
    if (!this.vB) this.vB = this._mk('B');
    return this.vA && this.vB;
  },
  _preloadNext() {
    if (!this._idles || !this._idles.length) return;   // 只有打招呼片：播完停在最後一格
    // 把下一段待機片裝進待命的那支播放器（單段角色＝同一支片重複裝、換片點一樣淡接）
    const src = this._idles[this._nextIdx % this._idles.length];
    this._back.loop = false; this._back.style.opacity = '0'; this._back.src = src;
    try { this._back.load(); } catch (e) {}
  },
  _swap() {
    const gen = this._gen;
    const front = this._front, back = this._back;
    const cross = () => {
      if (gen !== this._gen) return;
      back.style.opacity = '1';                                                          // 新片淡入（舊片停最後一格墊著）
      setTimeout(() => { if (gen === this._gen) front.style.opacity = '0'; }, 200);      // 疊 0.2 秒再讓舊片淡出
      this._front = back; this._back = front;
      this._nextIdx++;
      setTimeout(() => { if (gen === this._gen) this._preloadNext(); }, 650);            // 等淡出完全結束才裝下一段（裝片會重置畫面、不能在交疊中做）
    };
    back.play().then(() => requestAnimationFrame(() => requestAnimationFrame(cross))).catch(cross);
  },
  start(tplId) {
    const m = FACE_MOTION[tplId || currentFaceTemplate()];
    if (!this.ensure()) return;
    if (!m) { this.stop(); return; }             // 沒動態素材的角色維持靜態圖
    const gen = ++this._gen;                     // 換角色/重進頁時作廢舊流程
    this.active = true;
    this._idles = m.idles || []; this._nextIdx = 0;
    this._front = this.vA; this._back = this.vB;
    const A = this._front;
    A.loop = false; A.src = m.hello;
    this._preloadNext();                         // 第一段待機先備好
    const showA = () => { if (gen === this._gen) A.style.opacity = '1'; A.removeEventListener('playing', showA); };
    A.addEventListener('playing', showA);
    A.play().catch(() => {
      // 被省電規則暫時擋下（例如分頁在背景）：半秒後再試一次，仍不行就維持靜態圖
      setTimeout(() => { if (this.active && gen === this._gen) A.play().catch(() => { if (gen === this._gen) this.stop(); }); }, 600);
    });
  },
  stop() {
    this.active = false; this._gen++; this._idles = null;
    [this.vA, this.vB].forEach(v => {
      if (!v) return;
      try { v.pause(); } catch (e) {}
      v.style.opacity = '0'; v.removeAttribute('src'); try { v.load(); } catch (e) {}
    });
  },
};

async function enterChat() {
  setCallToggle(false);
  // 2026-07-28（Edward 回報「二度撥通會看到上一段對話」）：這裡原本只把字幕框藏起來、
  // 沒有清掉裡面的字——上一通最後一句就一直留在框裡，下次撥通又把框顯示出來，
  // 一接通就看到上一通的對話。直接整個拿掉，要用時 setCaption 會重建一個乾淨的。
  const box = document.querySelector('.face-caption-box');
  if (box) box.remove();
  setFaceState('idle');
  _fhWarmArt();   // 全身立繪先換對角色並解碼（第一通接通時不再有解碼空窗＝不黑閃）
  if (typeof callConnected === 'undefined' || !callConnected) FaceIdle.start();   // 待機動態輪播（通話中不搶）
}

async function openVoiceSession() {
  if (chatOpened) return;
  chatOpened = true;
  activeChatSessionId = makeSessionId('voice');
  activeChatStartedAt = Date.now();
  activeChatTurnCount = 0;
  setFaceState('idle');
  setCallHint(muneaT('voice.connecting', '正在連線...'));
  await prepareAvatarSession();
  trackProductEvent('voice_session_started', {
    locale: muneaLocale(),
    requestedAvatarMode: requestedAvatarMode(),
  });
  const r = await voiceProvider.open(currentChar);
  if (r && r.reply) {
    setLocalizedCallHint('speaking');
    chatHistory.push({ role: 'model', text: r.reply });
    if (r.audio) playB64(r.audio); else speakChat(r.reply);
    faceSpeak(r.reply);
  } else {
    const fallback = muneaT('voice.fallback', '我在這裡，今天過得好嗎？想聊什麼都可以。');
    setLocalizedCallHint('ready');
    faceSpeak(fallback);
  }
}

// ===== 通話結束卡（2026-11-20 Edward 核可設計稿 P6）=====
// 正常講完、回到聊聊畫面時：「今天聊了幾分鐘」＋下次還能聊多少＋一顆「好」（2026-12-20 起寫在上方那兩行的位置）。
// 只是事後告知，收線本身一行都不改（completeChatSession 只多叫一次 queueCallEndCard）。
// 刻意不放寧寧說的話：「明天再跟我說運動會的事」這種話我們保證不了她真的會做。
// 失敗、取消、點數用完、免費體驗用完都有自己的提示，不出這張。
const CALL_END_NORMAL_REASONS = new Set(['ended', 'user_ended', 'idle_timeout']);
const TALK_TODAY_KEY = 'munea.talkToday';
let _callEndState = null;   // { callMinutes, fresh, before }：fresh＝通話後的新餘額已經回來了；before＝這通開始扣款前的餘額
function muneaTodayStamp() { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
// 這台裝置今天一共聊了多久（秒）：只在本機加總，跨日自動歸零
function addTalkTodaySec(sec) {
  let total = Math.max(0, Math.round(Number(sec) || 0));
  try {
    const saved = JSON.parse(localStorage.getItem(TALK_TODAY_KEY) || 'null');
    if (saved && saved.d === muneaTodayStamp()) total += Math.max(0, Number(saved.s) || 0);
    localStorage.setItem(TALK_TODAY_KEY, JSON.stringify({ d: muneaTodayStamp(), s: total }));
  } catch (e) {}
  return total;
}
// 下次還能聊多少：後端沒給的就不講（回 null＝整張卡不出現）
function callEndHeadline(state) {
  const used = state && !state.fresh ? state.callMinutes : 0;   // 新餘額還沒回來前，先扣掉這通的分鐘估一下
  const before = (state && !state.fresh && state.before) || callBudgetNow();   // 從扣款前的餘額估：通話中問到的主機已經扣過
  const nf = new Intl.NumberFormat(muneaLocale());
  const fam = muneaFamilyShare();
  const plan = (window.MMPLAN && typeof window.MMPLAN.get === 'function') ? window.MMPLAN.get() : 'free';
  if (fam) {
    return muneaT('callEnd.monthLeft', '{minutes} minutes left this month.', {
      minutes: nf.format(Math.max(0, (before.familyLeft === null ? muneaNonNegInt(fam.monthRemaining) : before.familyLeft) - used)),
    });
  }
  if (plan !== 'free') {
    const left = Math.max(0, Math.round(before.points) - (before.known ? used : 0));
    return muneaT('callEnd.monthLeft', '{minutes} minutes left this month.', { minutes: nf.format(left) });
  }
  // 2026-11-26 Edward：免費＝註冊送一次分鐘（沒有每天／每週、沒有天數），用完就要訂閱或加買
  const a = muneaAllowance();
  if (!a || a.mode !== 'free_once') return null;
  const left = Math.max(0, ((before.allowanceLeft === null ? muneaNonNegInt(a.remaining) : before.allowanceLeft) || 0) - used);
  return left > 0
    ? muneaT('callEnd.freeLeft', 'You have {minutes} free minutes left.', { minutes: nf.format(left) })
    : muneaT('callEnd.freeUsedUp', 'Your free minutes are used up. Subscribe to keep talking.');
}
function hideCallEndCard() {
  _callEndState = null;
  const card = document.getElementById('callEndCard');
  if (card) card.hidden = true;
  renderChatSay();
}
function renderCallEndCard(opts) {
  const card = document.getElementById('callEndCard');
  if (!card || !_callEndState) return;
  if (opts && opts.fresh) _callEndState.fresh = true;
  const headline = callEndHeadline(_callEndState);
  if (!headline) { hideCallEndCard(); return; }
  const todaySec = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem(TALK_TODAY_KEY) || 'null');
      return saved && saved.d === muneaTodayStamp() ? Number(saved.s) || 0 : 0;
    } catch (e) { return 0; }
  })();
  const todayMin = Math.max(_callEndState.callMinutes, Math.round(todaySec / 60));
  const today = document.getElementById('callEndToday');
  const next = document.getElementById('callEndNext');
  const ok = document.getElementById('callEndOk');
  if (today) today.textContent = muneaT('callEnd.todayTalked', 'You talked for {minutes} min today', {
    minutes: new Intl.NumberFormat(muneaLocale()).format(todayMin),
  });
  if (next) next.textContent = headline;
  if (ok) ok.textContent = muneaT('callEnd.ok', 'OK');
  card.hidden = false;
  renderChatSay();
}
window.__muneaRenderCallEndCard = renderCallEndCard;
function showCallEndCard(sec, before) {
  const callMinutes = Math.max(1, Math.round((Number(sec) || 0) / 60));
  addTalkTodaySec(sec);
  _callEndState = { callMinutes, fresh: false, before: before && before.known ? before : null };
  renderCallEndCard();
}
// 收線那一刻只記下來，畫面在收線動作全部跑完後才畫（不插隊、不影響收線順序）
function queueCallEndCard(sec, before) { setTimeout(() => { try { showCallEndCard(sec, before); } catch (e) {} }, 0); }
function completeChatSession(reason = 'ended') {
  CallTurn.end();
  const trackedSession = Boolean(activeChatSessionId && activeChatStartedAt);
  const serverAuthoritative = Boolean(CallControl.url());
  // background_release＝離開畫面滿 5 秒由 App 收線（不是使用者按的）。已接通的照樣算「講完」、
  // 還在撥號的照樣算「取消」——跟改名前一樣，不會被算進失敗率；差別只在原因看得出是誰掛的。
  const completedReasons = new Set(['ended', 'user_ended', 'background_release', 'idle_timeout', 'out_of_points', 'free_signup_trial_exhausted']);
  const diagnosticOutcome = (reason === 'user_cancelled' || (reason === 'background_release' && !callConnected))
    ? 'cancelled'
    : (callConnected && completedReasons.has(reason) ? 'completed' : 'failed');
  voiceCallEnd(diagnosticOutcome, reason, {
    connected: callConnected,
    durationMs: activeChatStartedAt ? Math.max(0, Date.now() - activeChatStartedAt) : 0,
  });
  try {
    const releaseResult = CallControl.release(reason);
    if (serverAuthoritative && releaseResult && releaseResult.then) {
      releaseResult.then(result => {
        try { trackProductEvent('call_control_released', {
          reason,
          billedCredits: result && result.billed_credits,
          billableSeconds: result && result.billable_seconds,
        }); } catch (e) {}
        try { refreshServerCredits(); } catch (e) {}
      });
    }
  } catch (e) {}
  if (_callSec > 3 && trackedSession && !serverAuthoritative) {
    const mins = Math.max(1, Math.round(_callSec / 60));
    POINTS.used = Math.min(POINTS.total, POINTS.used + mins * 1);
    pushWallet();
    renderPoints();
  updateMedCount();
    toast(muneaT('voice.call.goodbye', ''));
  }
  // 通話結束卡（P6）：只有正常講完（自己掛、對方收、太久沒聲音自動收）才排一張；收線流程照舊往下走
  try { if (callConnected && CALL_END_NORMAL_REASONS.has(reason) && _callSec > 3) queueCallEndCard(_callSec, _callBudget); } catch (e) {}
  _callBudget = null;
  stopCallTimer();
  if (!activeChatSessionId || !activeChatStartedAt) return;
  const durationMs = Math.max(0, Date.now() - activeChatStartedAt);
  trackProductEvent('voice_session_completed', {
    reason,
    durationMs,
    turnCount: activeChatTurnCount,
    meaningful: durationMs >= 60000 || activeChatTurnCount >= 3,
  });
  activeChatSessionId = null;
  activeChatStartedAt = 0;
  activeChatTurnCount = 0;
}

// 離開畫面滿 5 秒由 App 收線（2026-11-16）。原本的做法是「替使用者按一次通話鍵」，結束原因
// 被記成 user_ended，跟使用者自己掛的分不出來——螢幕自動鎖造成的斷線，後台看起來像他自己掛的，
// 回到畫面也沒有任何說明。現在改成自己收線、原因記 background_release。
// 收線動作跟通話鍵一模一樣（席位照樣釋放、已經講的時間照樣由總機結算），只差兩件事：
// 不走「好好聊完 → 請你評分」那條路；回到畫面時說明一次。
let _backgroundReleaseNotice = false;
function releaseCallForBackground(source) {
  if (!(callConnected || callDialing || callPreflightPending)) return false;
  const wasConnected = callConnected;
  LiveVoice.stop(); FaceWave.stop(); completeChatSession('background_release'); chatOpened = false;
  setCallToggle(false);
  if (!wasConnected) {
    stopCallTimer();
    const chatEl = document.getElementById('chat'); if (chatEl) chatEl.dataset.state = 'idle';
    setFaceState('idle');
  }
  if (window.__muneaStopListen) window.__muneaStopListen();
  FaceIdle.start();
  _backgroundReleaseNotice = true;
  return true;
}
// 回到畫面：剛剛若是因為離開畫面被收線，用提示卡說明一次（只這一次）。
// 不在收線當下出卡——撥號流程收尾時會把卡收掉，等使用者回來再出才看得到。
function showBackgroundReleaseNotice() {
  if (!_backgroundReleaseNotice) return false;
  _backgroundReleaseNotice = false;
  if (callConnected || callDialing || callPreflightPending) return false;   // 已經又在撥了就不打擾
  showCallStatusCard('backgroundEnded');
  return true;
}

// 底部分頁列的黑色膠囊（2026-12-19 新設計）：量出選中那一格的位置與寬度寫給 .tab-pill，
// 滑過去的動態由 styles.css 的 transition 負責（系統開「減少動態」時那邊會關掉，直接切）。
// 膠囊裡那份白色的圖示與字（.tab-ghost）要跟底下的按鈕排得一模一樣，所以「哪一格是選中的」也在這裡同步過去。
// 分頁列藏起來的時候（聊聊頁、連接裝置頁）量不到；下次露出來直接落在定位，不從舊位置滑過去。
let _tabPillSnap = true;
function syncTabPill() {
  const bar = document.getElementById('tabBar');
  const pill = bar && bar.querySelector('.tab-pill');
  if (!pill) return;
  const active = bar.querySelector('.tab-btn.active');
  const activeView = active ? active.dataset.view : '';
  pill.querySelectorAll('.tab-ghost').forEach(g => g.classList.toggle('active', g.dataset.view === activeView));
  if (!active || !active.offsetWidth) { _tabPillSnap = true; return; }
  if (_tabPillSnap) pill.style.transition = 'none';
  pill.style.setProperty('--pill-x', active.offsetLeft + 'px');
  pill.style.setProperty('--pill-w', active.offsetWidth + 'px');
  bar.classList.add('pill-on');
  if (_tabPillSnap) {
    void pill.offsetWidth;   // 先讓瀏覽器把「不滑」的位置畫出來，再把滑動接回去
    pill.style.transition = '';
    _tabPillSnap = false;
  }
}

function showView(id) {
  // 2026-07-30 Edward 拍板：訪客可以進聊聊頁看看（看得到誰要陪他講話、畫面長什麼樣），
  // 關卡從「門口」移到「開始通話」那一刻（見 connectCall 開頭與 #callToggle）。
  // 7/9 拍板 A 的原意沒有被放寬——免費 5 分鐘一樣要綁帳號才給，只是不再攔在門口。
  const t = $('#toast'); if (t) t.classList.remove('show');
  $$('.modal-mask.show').forEach(m => { if (m.id !== 'dataConsentSheet') m.classList.remove('show'); });   // 同意畫面不能被換頁順手關掉
  // 回到首頁就去看有沒有家人帶話——長輩不會為了看訊息特地去按什麼，話要自己送到他眼前
  if (id === 'home') { try { syncHomeFamilyRelay(); } catch (e) {} setTimeout(() => { try { renderHomeGreeting(); } catch (e) {} }, 0); }
  // 2026-11-05 Edward 拍板 C：語音機器沒人用會睡（醒來要 3–6 秒）。進聊聊頁就先輕拍一下，
  // 等他按撥號時已經醒了；不常駐、不多花錢。preDialConnWarm 自帶 60 秒防抖，開 App／回前景已會拍。
  if (id === 'chat') { try { preDialConnWarm('chat_view'); } catch (e) {} }
  if (id === 'chat' && chatOutOfMinutes()) { try { void refreshServerCredits(); } catch (e) {} }   // 寫著「用完了」就再問一次，剛補進來的分鐘不能被擋在外面
  if (id === 'status') {
    renderStatusCharts();
    if (typeof window.__muneaRefreshMedicationUi === 'function') window.__muneaRefreshMedicationUi();
    if (window.__muneaStatusEnter) window.__muneaStatusEnter();   // 進頁面時柱子長出來；連線卡要不要出現由 MMDEV 照真的讀到什麼決定
  }
  if (id === 'family') {
    try { syncPullAll(); } catch (e) {}   // 進家人頁先拉最新動態
    if (window.__muneaSweepActs) { try { window.__muneaSweepActs(); } catch (e) {} }   // 順手收掉到期的活動卡（不用重開 App）
    const va = $('#viewAll');
    if (va && !va.classList.contains('active')) {
      $$('#family .fam-view').forEach(v => v.classList.remove('active'));
      va.classList.add('active');
    }
  }
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  if (window.__muneaApplyUserAvatar) window.__muneaApplyUserAvatar();
  setTimeout(refreshHscrollHints, 60); // 分頁切換後重算「右邊還有」提示
  const overlay = OVERLAYS.includes(id);
  $('#tabBar').classList.toggle('hidden', overlay);
  $$('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.view === id));
  syncTabPill();
  const el = $('#' + id); if (el) el.scrollTop = 0;
  if (id === 'chat') { Avatar.wake(); enterChat(); startFlatFace(); }   // 進聊聊頁＝手機插圖開始動；雲端臉已停用（getAvatarUrl 回空＝wake 什麼都不做）
  else {
    if (typeof FaceIdle !== 'undefined') FaceIdle.stop();   // 離開聊聊頁＝待機動態停、省電
    if (window.MuneaFlatFace) window.MuneaFlatFace.stop();
  }
}

// 扁平插畫寧寧（companion-face.js）：講話判斷與「真的正在播的聲音」由這裡接給它。
// 通話聲音走雲端臉那條線時，iPhone 讀不到那條線的即時波形，但讀得到連線統計裡的播出音量。
function flatSkinFor(avatarId = currentAvatarId) {
  const t = templateFor(avatarId);
  const s = (t && t.flatSkin) || { dir: 'avatars/ningning-rig/', bg: '#BADDD6' };
  return { dir: s.dir, bg: s.bg, aspect: 1536 / 2752 };
}
function startFlatFace() {
  const face = window.MuneaFlatFace;
  if (!face) return;
  face.setSkin(flatSkinFor());   // 誰在陪就換誰的圖（寧寧／沐沐）
  face.speaking = () => {
    try { return !!callConnected && speechActive(); } catch (e) { return false; }
  };
  face.listening = () => {   // 他正在講：收音那邊每一格都在算，這裡只是讀結果
    try { return !!callConnected && !!LiveVoice.micOpen && !!LiveVoice._userSpeechLatched; } catch (e) { return false; }
  };
  face.levelNow = () => LiveVoice.mouthLevelNow();
  face.wordNow = () => LiveVoice.mouthWordNow();
  face.feelNow = () => { try { return callConnected ? LiveVoice.feelingNow() : null; } catch (e) { return null; } };
  face.sampleLevel = async () => {
    try {
      if (!LiveVoice._sameLine) return -1;
      const snap = await LiveVoice._faceAudioSnapshot();
      return snap && snap.hasStats ? snap.audioLevel : -1;
    } catch (e) { return -1; }
  };
  face.start();
}
// 開 App 後先把她備好（圖都在手機裡，共約 170KB）：第一次切進聊聊時，她才會跟畫面一起浮現。
// 要先告訴它現在是誰在陪，不然選沐沐的人會先看到一下寧寧。
function warmFlatFace() {
  const face = window.MuneaFlatFace;
  if (!face || face.root) return;
  face.skin = flatSkinFor();
  face.mount(document.querySelector('#chat .face-bg'));
}
try { setTimeout(warmFlatFace, 1200); } catch (e) {}

// 登入把關（7/9 Edward 拍板）：聊聊＋家人連線類要登入·用到才問；solo（今日健康/心情/提醒）免登入
// 回 true=已登入可繼續；回 false=擋下並跳「先登入」提示（不是一開 App 就擋登入牆）
function isLoggedIn() { try { const st = authState(); return !!(st && st.status === 'signed-in'); } catch (e) { return false; } }
function requireLogin(reasonText, feature) {
  try {
    if (isLoggedIn()) return true;
    if (typeof openAuthSheet === 'function') openAuthSheet();
    if ($('#authSheet')) $('#authSheet').classList.toggle('for-chat', feature === 'chat');   // 從聊聊來的那句已經講了送 5 分鐘，上面那段就收起來
    if (typeof setAuthMessage === 'function') {
      setAuthMessage(reasonText || muneaT('auth.signInRequired', '請使用 Google 或 Apple 登入'), 'ok');
    }
    try { trackProductEvent('login_gate_shown', { feature: feature || 'family' }); } catch (e) {}
    return false;
  } catch (e) { return true; }   // 判斷出錯就不擋（不因把關 bug 卡死使用者）
}
function requireLoginForFamily(reasonText) { return requireLogin(reasonText, 'family'); }
// 登入後帳號卡標題顯示什麼（Edward 2026-07-14 問）：優先真名（Google／Apple 登入都會給），
// 沒名字就用 email 的 @ 前面那段，再沒有才退回「已登入」。
function authDisplayName(state) {
  if (!state) return '';
  if (state.name) return String(state.name).trim();
  if (state.email) return String(state.email).split('@')[0];
  return '';
}
// 帳號卡右上角「唯一」的身份標籤（Edward 2026-07-14：只留一顆、統一右上，不要兩顆）
// 開發測試帳號 → TEST · FREE/PLUS/PRO；否則 FREE / PLUS / PRO
let _memBadgePlan = 'free';
function renderMemBadge(plan) {
  if (plan) _memBadgePlan = String(plan).toLowerCase();
  const mb = $('#memBadge');
  if (!mb) return;
  let dev = false;
  try { dev = !!authState().developerMode; } catch (e) {}
  const key = dev ? 'test' : _memBadgePlan;
  // 2026-11-25：免費帳號的標籤跟著語言講（中文「免費」，不再是英文大寫 FREE）；Plus／Pro 是方案名、寫成 Plus／Pro；開發測試帳號照舊 TEST · FREE/PLUS/PRO
  mb.textContent = dev ? ('TEST · ' + (_memBadgePlan || 'free').toUpperCase())
    : (key === 'free' || !key ? muneaT('settings.badge.free', 'FREE') : key.charAt(0).toUpperCase() + key.slice(1));
  mb.className = 'mem-badge ' + key;
}
function authState() {
  const auth = window.MuneaAuth;
  return auth && typeof auth.state === 'function' ? auth.state() : { status: 'guest' };
}
function localPersonAvatar() {
  try { return (JSON.parse(localStorage.getItem('munea.personProfile') || '{}')).avatar || ''; } catch (e) { return ''; }
}
// 個人資料卡是否已經有「真資料」（不是全空白）——首登彈卡與「讓寧寧更認識你」小卡都靠這個判斷，
// 只看使用者會填的三格重點（家人稱呼／生日／所在地），不含名稱與照片（那兩格不影響「問過沒」判斷）。
function personProfileHasData(p) {
  const src = p || (function () { try { return JSON.parse(localStorage.getItem('munea.personProfile') || '{}'); } catch (e) { return {}; } })();
  return !!(src && (String(src.nick || '').trim() || String(src.city || '').trim() || String(src.birth || '').trim()));
}
// 首頁「免費會員」標示（Edward 2026-07-24 拍板）：只在真的登入且是免費方案時顯示，不動方案邏輯本身。
function renderFreeMemberBadge() {
  const el = $('#homeMemberBadge');
  if (!el) return;
  let dev = false;
  try { dev = !!authState().developerMode; } catch (e) {}
  const free = !window.MMPLAN || typeof window.MMPLAN.isFree !== 'function' || window.MMPLAN.isFree();
  const show = isLoggedIn() && !dev && free;
  el.hidden = !show;
}
// 首頁「幫你留意」裡的個人資料提醒該不該出現：問過（首登彈過）但當時跳過、後續也還沒補填才出現。
// 一填完（稱呼／生日／所在地任一格有值）就自動不再出現——雲端資料合併回來也走同一條判斷。
function shouldShowProfileNudge() {
  return isLoggedIn() && storageGet(PERSON_PROFILE_PROMPT_KEY) === 'true' && !personProfileHasData();
}
// 只有「該不該出現」的答案真的翻面才重算寧寧卡
let _profileNudgeOn = null;
function syncProfileNudge() {
  const on = shouldShowProfileNudge();
  if (on === _profileNudgeOn) return;
  _profileNudgeOn = on;
  renderCompanionGreeting();
}
function renderAuthAvatar(state = authState(), signedIn = state.status === 'signed-in') {
  const box = $('#authAvatar');
  const img = $('#authAvatarImg');
  if (!box || !img) return;
  const meta = state && state.user && state.user.user_metadata ? state.user.user_metadata : {};
  const accountPhoto = signedIn ? (state.avatarUrl || meta.avatar_url || meta.picture || meta.photo_url || '') : '';
  const uploadedPhoto = signedIn ? localPersonAvatar() : '';
  const source = accountPhoto || uploadedPhoto;
  box.classList.toggle('guest', !signedIn);
  box.classList.toggle('has-photo', !!source);
  if (!source) {
    img.hidden = true;
    img.removeAttribute('src');
    img.dataset.source = '';
    img.onerror = null;
    return;
  }
  img.hidden = false;
  img.dataset.source = accountPhoto ? 'account' : 'local';
  img.onerror = () => {
    if (img.dataset.source === 'account' && uploadedPhoto && uploadedPhoto !== img.src) {
      img.dataset.source = 'local';
      img.src = uploadedPhoto;
      return;
    }
    img.hidden = true;
    img.removeAttribute('src');
    box.classList.remove('has-photo');
  };
  img.src = source;
}
function setAuthMessage(text = '', type = '') {
  const el = $('#authMessage');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-error', type === 'error');
  el.classList.toggle('is-ok', type === 'ok');
}
function setAuthMessageState(state, type = '') {
  const rendererCopy = muneaRendererCopy();
  const localized = {
    cancelled: () => muneaT('auth.cancelled', '已取消登入'),
    inProgress: () => muneaT('auth.inProgress', '正在前往登入…'),
    unavailable: () => muneaT('auth.unavailable', '目前無法登入，請稍後再試。'),
  };
  const resolvedState = localized[state] ? state : 'unavailable';
  setAuthMessage(
    rendererCopy
      ? rendererCopy.authMessage(resolvedState)
      : localized[resolvedState](),
    type,
  );
}
function localizeAuthTerms() {
  const terms = $('#authSheet .auth-terms');
  const link = terms && terms.querySelector('a');
  if (terms && link) {
    // 使用條款與隱私權政策各自成連結：同意畫面上兩份文件都要點得到（上線後合規要求）
    const combinedText = muneaT('auth.termsLink', '使用條款與隱私權政策');
    const termsText = muneaT('auth.termsLinkTerms', '使用條款');
    const privacyText = muneaT('auth.termsLinkPrivacy', '隱私權政策');
    // 連接詞從完整句切出來：en/es 需要前後空格，而字典值不允許留白邊
    const joiner = combinedText.startsWith(termsText) && combinedText.endsWith(privacyText)
      ? combinedText.slice(termsText.length, combinedText.length - privacyText.length)
      : muneaT('auth.termsJoiner', '與');
    link.textContent = termsText;
    link.setAttribute('href', '#');
    link.removeAttribute('target');
    link.removeAttribute('rel');
    const privacyLink = document.createElement('a');
    privacyLink.textContent = privacyText;
    privacyLink.setAttribute('href', '#');
    const aiNote = document.createElement('span');   // AI 處理說明自己一行，不接在條款後面用破折號帶過
    aiNote.className = 'auth-ai';
    aiNote.textContent = muneaT('auth.aiProcessingDisclosure', '語音與文字會由 Munea 的 AI 系統處理，部分服務位於境外。');
    terms.replaceChildren(
      document.createTextNode(`${muneaT('auth.termsPrefix', '繼續即代表同意')} `),
      link,
      document.createTextNode(joiner),
      privacyLink,
      aiNote,
    );
    if (link.dataset.readerBound !== '1') {
      link.dataset.readerBound = '1';
      link.addEventListener('click', event => {
        event.preventDefault();
        closeAuthSheet();
        openInAppReader('terms');
      });
    }
    privacyLink.addEventListener('click', event => {
      event.preventDefault();
      closeAuthSheet();
      openInAppReader('privacy');
    });
  }
  const close = $('#authCloseBtn');
  if (close) close.setAttribute('aria-label', muneaT('accessibility.close', '關閉'));
}
function openAuthSheet() {
  const sheet = $('#authSheet');
  if (!sheet) return;
  localizeAuthTerms();
  // 每次打開都重新判斷一次：萬一手機上的登入外掛比畫面晚一步準備好，開機那次會誤藏 Apple 鍵。
  try { syncAuthProviderButtons(); } catch (e) {}
  sheet.classList.add('show');
  sheet.setAttribute('aria-hidden', 'false');
  sheet.classList.remove('for-chat');
  setAuthMessage('');
  const devBtn = $('#authDeveloperBtn');
  if (devBtn) {
    devBtn.hidden = !isDeveloperBypassAllowed();
    if (!devBtn.hidden) {
      devBtn.textContent = isGatewayDeveloperProfile()
        ? muneaT('auth.testAccount', devBtn.dataset.labelGateway || '使用測試帳號登入')
        : muneaT('auth.developerMode', devBtn.dataset.labelDefault || '使用開發者模式');
    }
  }
}
function closeAuthSheet() {
  const sheet = $('#authSheet');
  if (!sheet) return;
  sheet.classList.remove('show');
  sheet.setAttribute('aria-hidden', 'true');
}
// 通用「下拉關閉」手勢：抓每個彈窗頂部的把手往下拖，過門檻就關、沒過就彈回（Edward 7/7：所有類似彈窗都要有）
function enableSheetDrag() {
  let active = null, startY = 0, dy = 0;
  const modalOf = m => m && m.querySelector('.modal');
  const move = clientY => {
    if (!active) return;
    dy = Math.max(0, clientY - startY);
    const m = modalOf(active); if (m) m.style.transform = 'translateY(' + dy + 'px)';
  };
  const end = () => {
    if (!active) return;
    const mask = active, m = modalOf(mask); active = null;
    if (m) {
      m.style.transition = 'transform .28s cubic-bezier(.22,.9,.32,1)';
      if (dy > 88) { m.style.transform = 'translateY(100%)'; setTimeout(() => { mask.classList.remove('show'); m.style.transform = ''; m.style.transition = ''; }, 250); }
      else { m.style.transform = ''; setTimeout(() => { if (m) m.style.transition = ''; }, 300); }
    }
    dy = 0;
  };
  document.querySelectorAll('.modal-mask').forEach(mask => {
    const grab = mask.querySelector('.modal-grab');
    if (!grab || grab.dataset.drag) return;
    grab.dataset.drag = '1';
    grab.style.touchAction = 'none';                 // 把手上不觸發捲動
    const down = clientY => { active = mask; startY = clientY; dy = 0; const m = modalOf(mask); if (m) m.style.transition = 'none'; };
    grab.addEventListener('touchstart', e => down(e.touches[0].clientY), { passive: true });
    grab.addEventListener('mousedown', e => { e.preventDefault(); down(e.clientY); });
  });
  window.addEventListener('touchmove', e => { if (active) { move(e.touches[0].clientY); if (e.cancelable) e.preventDefault(); } }, { passive: false });
  window.addEventListener('touchend', end);
  window.addEventListener('mousemove', e => { if (active) move(e.clientY); });
  window.addEventListener('mouseup', end);
}
// 2026-11-08（個資漏洞修補）：登出或切換帳號時，上一個人留在本機的個人資料若沒清乾淨，
// 共用裝置（例：家裡共用一台平板）換人登入就會看到前一個人的健康紀錄、用藥、緊急聯絡人、
// 家人圈、個人資料、AI 使用同意紀錄——新登入的人也會因為舊的同意記號還在而跳過該看的
// 同意畫面。原則：帳號一變，就把「跟這個人綁定」的本機資料全部清掉，只留「跟這台裝置
// 綁定」的偏好設定；清掉的東西雲端有備份的會在下次登入重新同步回來（見 syncPullAll／
// syncPersonProfileCloud／configureMedicationService／MuneaHealth.refresh 等），本機
// 沒有雲端備份的（例如緊急聯絡人挑選）也本就不該留給下一個登入的人看到。
//
// 下面是「裝置偏好」白名單——換人登入／登出都不清：
//   字體大小、隱藏字幕、除錯旗標、顯示引擎與音畫同步等技術調校、開發用的伺服器網址、
//   教學／系統通知「已看過」記號、App 評分提示的節流記號、天氣快取、A/V 回退技術標記、
//   App Store 購買交易的技術去重記錄（跟 Apple ID／裝置綁定，不是跟沐寧帳號綁定）。
// 白名單以外，只要是 `munea.` 開頭的本機資料，一律視為「跟這個人綁定」，換人就清。
const ACCOUNT_SCOPE_KEEP_KEYS = new Set([
  'munea.deviceId',
  'munea.debug',
  'munea.fontScale',
  'munea.captions',
  'munea.faceEngine',
  'munea.faceSameLine',
  'munea.faceSyncMs',
  'munea.avSyncAuto',
  'munea.avatarRelay',
  'munea.avatarUrl',
  'munea.remoteFace',
  'munea.devAvatarKey',
  'munea.brainUrl',
  'munea.liveVoiceUrl',
  'munea.developmentFixtures.v1',
  'munea.onboardingCompleted.v1',
  'munea.onboardingIntroSeen.v1',
  'munea.consent.data.v1',
  'munea.companionRetiredNotice.v1',
  'munea.reviewCoolOff',
  'munea.wxCache',
  'munea.sameLineFellBack',
  'munea.store.processedTransactions.v1',
  'munea.store.verifyFailures.v2',
]);
// 'munea.admin.*' 是獨立的後台主控台（web/src/admin.js），不隨 App 打包、不會真的出現在這裡，
// 留著純屬防呆；'munea.reviewAsked.*' 是評分提示的節流記號，不是個人資料。
const ACCOUNT_SCOPE_KEEP_PREFIXES = ['munea.reviewAsked.', 'munea.admin.'];
const ACCOUNT_SCOPE_LAST_USER_KEY = 'munea.lastAuthUser';
const ACCOUNT_SCOPE_SIGNED_OUT_MARK = '__signed_out__';
function isAccountScopeKeepKey(key) {
  if (key === ACCOUNT_SCOPE_LAST_USER_KEY) return true; // 機制本身的記號，由呼叫端改寫新值
  if (ACCOUNT_SCOPE_KEEP_KEYS.has(key)) return true;
  return ACCOUNT_SCOPE_KEEP_PREFIXES.some(p => key.indexOf(p) === 0);
}
function clearAccountScopedLocalData() {
  [window.localStorage, window.sessionStorage].forEach(store => {
    if (!store) return;
    try {
      const keys = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && k.indexOf('munea.') === 0 && !isAccountScopeKeepKey(k)) keys.push(k);
      }
      keys.forEach(k => { try { store.removeItem(k); } catch (e2) {} });
    } catch (e) {}
  });
  if (typeof resetSyncMemory === 'function') resetSyncMemory();
}
function syncAccountScopedCaches(state) {
  try {
    const uid = String((state && (state.authUserId || state.userId)) || '');
    const last = localStorage.getItem(ACCOUNT_SCOPE_LAST_USER_KEY) || '';
    if (uid === last) return;
    // 只在兩種情況清：①真的按了登出（event＝SIGNED_OUT）②換成另一個人登入（前後兩個都有身分、而且不同）。
    // App 剛打開、登入狀態還沒讀出來時也會短暫回報「沒登入」；網路不穩、登入過期也一樣——
    // 那些都不是「換人」，清下去會把本人只存在手機上的紀錄（例如吃藥打勾）整批弄丟。
    // 第一次記到身分（last 是空的）也不清：手機上的東西本來就是這個人的。
    const explicitSignOut = !uid && String((state && state.event) || '') === 'SIGNED_OUT';
    const switchedUser = !!uid && !!last && uid !== last;
    if (!explicitSignOut && !switchedUser) {
      if (uid) localStorage.setItem(ACCOUNT_SCOPE_LAST_USER_KEY, uid);
      return;
    }
    clearAccountScopedLocalData();
    // 真的登出後記一個「已登出」記號：下一個不管誰登入都算換人、再清一次（中間訪客留下的也清掉）
    localStorage.setItem(ACCOUNT_SCOPE_LAST_USER_KEY, uid || ACCOUNT_SCOPE_SIGNED_OUT_MARK);
    if (uid && typeof refreshServerPlanEntitlement === 'function') refreshServerPlanEntitlement();
    // 本機清乾淨後，首頁幾張卡與提醒排程要跟著刷新，不然舊資料的畫面會留到下次切頁才消失。
    try { if (typeof renderDailyTasks === 'function') renderDailyTasks(); } catch (e2) {}
    _homeMoodReply = null;
    try { renderFamilyFeed(); renderHomeGreeting(); } catch (e2) {}
    try { if (typeof renderPoints === 'function') renderPoints(); } catch (e2) {}
    // 狀態頁照現在（已清空）的本機資料重畫：心情、健康數字、用藥卡都重讀，不留上一個人的字在畫面上。
    try { if (typeof window.__muneaRefreshMedicationUi === 'function') window.__muneaRefreshMedicationUi(); } catch (e2) {}
    // 家人頁也一樣：名單、全家狀態、活動牆都照現在（已清空）的本機資料重畫，不留上一個人的家人與活動在畫面上。
    try { if (typeof window.__muneaAfterCircleSync === 'function') window.__muneaAfterCircleSync(); } catch (e2) {}
    try { if (typeof window.__muneaRepaintActs === 'function') window.__muneaRepaintActs(); } catch (e2) {}
    // 原生端（iOS/Android）已排的用藥／回診／行程本機提醒也要跟著取消——否則上一個人的
    // 提醒還是會在這台裝置上跳出來（sync() 會用現在（已清空）的本機資料重新計算待排清單）。
    try { if (window.MuneaNotify && typeof window.MuneaNotify.sync === 'function') window.MuneaNotify.sync(); } catch (e2) {}
  } catch (e) {}
}
function updateAuthUI() {
  // 7/9 正式化：示範假登入（陳秀英）拆除——畫面只反映真實登入狀態
  const state = authState();
  syncAccountScopedCaches(state);
  let signedIn = state.status === 'signed-in';
  renderAuthAvatar(state, signedIn);
  const card = $('#authCard');
  if (card) card.dataset.authState = signedIn ? 'signed-in' : 'guest';
  // 還沒登入：登入這張放最上面（首頁沒有登入鈕，進設定就要看得到）；登入後四格在前、帳號在後
  const setHero = card && card.closest('.set-hero'), setTiles = $('#settings .set-tiles');
  if (setHero && setTiles) {   // 順序對就不動，免得每次更新都重播進場動畫
    if (signedIn && setTiles.nextElementSibling !== setHero) setTiles.after(setHero);
    if (!signedIn && setHero.nextElementSibling !== setTiles) setTiles.before(setHero);
  }
  const status = $('#authStatusText');
  if (status) status.textContent = signedIn
    ? (authDisplayName(state) || muneaT('auth.signedIn', '已登入'))
    : muneaT('auth.guestMode', '訪客模式');
  const email = $('#authEmailText');
  // 信箱太長要折行時從 @ 前面折，不從單字中間斷
  if (email) email.innerHTML = signedIn && state.email ? muneaEscapeHtml(state.email).replace('@', '<wbr>@') : '';
  const signIn = $('#authSignInBtn');
  if (signIn) signIn.hidden = signedIn;
  const signOut = $('#authSignOutBtn');
  if (signOut) signOut.hidden = !signedIn;
  renderMemBadge();
  renderFreeMemberBadge();
  syncProfileNudge();
  // 剛登入完就去看有沒有人留話給他——不必等他自己切分頁（登出時這支會把卡片收乾淨）
  try { syncHomeFamilyRelay(); } catch (e) {}
  renderAiDiagnostics();
}
// Android 沒有 Apple 登入這條路（見 auth.js appleSignInAvailable）：按了只會失敗的鍵不要給。
function syncAuthProviderButtons() {
  const appleBtn = $('#authAppleBtn');
  if (!appleBtn) return;
  const auth = window.MuneaAuth;
  const available = !(auth && typeof auth.appleSignInAvailable === 'function') || auth.appleSignInAvailable();
  appleBtn.hidden = !available;
}
async function signInWithAuthProvider(provider) {
  // 7/9 正式化：沒設定好就老實說、不再假裝登入成功
  if (authState().configured === false) {
    setAuthMessageState('unavailable', 'error');
    return;
  }
  const auth = window.MuneaAuth;
  if (!auth) return setAuthMessageState('unavailable', 'error');
  setAuthMessageState('inProgress', 'ok');
  trackProductEvent('auth_sign_in_started', { provider });
  const method = provider === 'apple' ? auth.signInWithApple : auth.signInWithGoogle;
  const result = method ? await method() : { ok: false, error: { code: 'unsupported_provider' } };
  const code = String(result && result.error && result.error.code || 'unknown').replace(/[^a-z0-9_.-]/gi, '').slice(0, 64) || 'unknown';
  const fallbackFrom = String(result && result.fallbackFrom || '').replace(/[^a-z0-9_.-]/gi, '').slice(0, 64);
  if (result && result.ok) {
    if (fallbackFrom) {
      trackProductEvent('auth_sign_in_fallback_started', { provider, from: fallbackFrom, path: result.authPath || '' });
      return setAuthMessageState('inProgress', 'ok');
    }
    return setAuthMessageState('inProgress', 'ok');
  }
  trackProductEvent('auth_sign_in_failed', { provider, code, fallbackFrom });
  // 比對結尾而非整串：Apple 與 Google 各自回 <provider>_sign_in_cancelled／_in_progress，
  // 寫死 google_ 開頭會讓 Apple 使用者按到一半退出時看到紅字「登入失敗」——取消不是失敗。
  if (code.endsWith('_sign_in_cancelled')) return setAuthMessageState('cancelled', 'info');
  if (code.endsWith('_sign_in_in_progress')) return setAuthMessageState('inProgress', 'ok');
  setAuthMessageState('unavailable', 'error');
}
async function signInDeveloperMode() {
  const auth = window.MuneaAuth;
  if (!auth) return setAuthMessage(muneaT('auth.devNotEnabled', '開發者模式尚未啟用'), 'error');
  // --gateway profile：真帳號真登入拿真 JWT、過總機驗證——不是造假證（Build 43 安全洞已補死，永不重開）。
  if (isGatewayDeveloperProfile()) {
    if (typeof auth.signInWithTestAccount !== 'function') return setAuthMessage(muneaT('auth.devNotEnabled', '開發者模式尚未啟用'), 'error');
    const result = await auth.signInWithTestAccount({ reason: 'settings_auth_sheet_gateway' });
    if (result && result.ok) {
      trackProductEvent('auth_developer_signed_in', { provider: 'test-account' });
      updateAuthUI();
      closeAuthSheet();
      return;
    }
    const code = String((result && result.error && result.error.code) || 'unknown');
    setAuthMessage(
      code === 'test_account_credentials_missing' ? muneaT('auth.devTestMissing', '測試帳號憑證未設定') : muneaT('auth.devTestFailed', '測試帳號登入失敗（{code}）', { code }),
      'error',
    );
    return;
  }
  if (typeof auth.signInAsDeveloper !== 'function') return setAuthMessage(muneaT('auth.devNotEnabled', '開發者模式尚未啟用'), 'error');
  const result = await auth.signInAsDeveloper({ reason: 'settings_auth_sheet' });
  if (result && result.ok) {
    trackProductEvent('auth_developer_signed_in', { provider: 'dev-bypass' });
    updateAuthUI();
    closeAuthSheet();
    return;
  }
  setAuthMessage(muneaT('auth.devNotAllowed', '此環境不可使用開發者模式'), 'error');
}
async function signOutAuth() {
  const auth = window.MuneaAuth;
  if (!auth || typeof auth.signOut !== 'function') return;
  await auth.signOut();
  trackProductEvent('auth_signed_out', {});
  updateAuthUI();
}
function setupAuthControls() {
  if ($('#authSignInBtn')) $('#authSignInBtn').addEventListener('click', openAuthSheet);
  if ($('#authSignOutBtn')) $('#authSignOutBtn').addEventListener('click', async () => {
    const state = authState();
    if (state.status === 'signed-in') { await signOutAuth(); return; }
    updateAuthUI();
  });
  if ($('#authCloseBtn')) $('#authCloseBtn').addEventListener('click', closeAuthSheet);
  if ($('#authAppleBtn')) $('#authAppleBtn').addEventListener('click', () => signInWithAuthProvider('apple'));
  syncAuthProviderButtons();
  if ($('#authGoogleBtn')) $('#authGoogleBtn').addEventListener('click', () => signInWithAuthProvider('google'));
  if ($('#authDeveloperBtn')) $('#authDeveloperBtn').addEventListener('click', signInDeveloperMode);
  const sheet = $('#authSheet');
  if (sheet) sheet.addEventListener('click', e => { if (e.target === sheet) closeAuthSheet(); });
  updateAuthUI();
}

// 首頁天氣：真的查（open-meteo 免費氣象站、不用鑰匙）——查得到才顯示、查不到整塊不出現，不擺假太陽
(function homeWeather() {
  const wrap = document.getElementById('homeWxWrap'), wx = document.getElementById('homeWx');
  if (!wrap || !wx) return;
  const CK = 'munea.wxCache';
  try { const c = JSON.parse(localStorage.getItem(CK) || 'null'); if (c && Date.now() - c.t < 1800000) { wx.textContent = c.text; wrap.style.display = ''; return; } } catch (e) {}
  function wtxt(code) {
    const M = [[0, '☀ ' + muneaT('weather.clear', '晴')], [1, '🌤 ' + muneaT('weather.mostlyClear', '晴時多雲')], [2, '⛅ ' + muneaT('weather.cloudy', '多雲')], [3, '☁ ' + muneaT('weather.overcast', '陰')], [45, '🌫 ' + muneaT('weather.fog', '有霧')], [51, '🌦 ' + muneaT('weather.drizzle', '毛毛雨')], [61, '🌧 ' + muneaT('weather.rain', '有雨')], [71, '❄ ' + muneaT('weather.snow', '下雪')], [80, '🌧 ' + muneaT('weather.showers', '陣雨')], [95, '⛈ ' + muneaT('weather.thunder', '雷雨')]];
    let t = '⛅ ' + muneaT('weather.cloudy', '多雲'); for (const [c, s] of M) if (code >= c) t = s; return t;
  }
  function ok(text) { wx.textContent = text; wrap.style.display = ''; try { localStorage.setItem(CK, JSON.stringify({ t: Date.now(), text })); } catch (e) {} }
  function byCoords(lat, lon) {
    return fetch('https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon + '&current=temperature_2m,weather_code&timezone=auto')
      .then(r => r.json()).then(j => {
        const c = j && j.current;
        if (!c || typeof c.temperature_2m !== 'number') throw new Error('no-data');
        ok(wtxt(c.weather_code || 0) + ' ' + Math.round(c.temperature_2m) + '°');
      });
  }
  function byCity(city) {
    return fetch('https://geocoding-api.open-meteo.com/v1/search?count=' + 1 + '&language=' + encodeURIComponent(window.MuneaI18n ? window.MuneaI18n.weatherLanguage() : 'zh') + '&name=' + encodeURIComponent(city))
      .then(r => r.json()).then(j => {
        const g = j && j.results && j.results[0];
        if (!g) throw new Error('no-city');
        return byCoords(g.latitude, g.longitude);
      });
  }
  let city = '';
  try { const p = JSON.parse(localStorage.getItem('munea.personProfile') || 'null'); city = ((p && p.city) || '').trim(); } catch (e) {}
  // 7/9 隱私修正（送審前）：拿掉精確定位（GPS）備援，只用「個人資料」設定的縣市查天氣——沒設城市就整塊不顯示，不再問使用者要精確位置
  (city ? byCity(city) : Promise.reject(new Error('no-profile-city')))
    .catch(() => { /* 沒設所在地＝不顯示天氣，只留日期 */ });
})();

function _muneaSameCalendarDate(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function _muneaDaysBetween(a, b) {
  const A = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime();
  const B = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime();
  return Math.round((A - B) / 86400000);
}
function _muneaDayOfYear(d) {
  const start = new Date(d.getFullYear(), 0, 0);
  return Math.floor((d - start) / 86400000);
}
function _muneaAskByHour(h) {
  if (h >= 18 || h < 5) return muneaT('greet.askNight', '睡前跟我聊聊今天？');
  if (h >= 5 && h < 11) return muneaT('greet.askMorning', '走走回來，說給我聽？');
  if (h >= 11 && h < 14) return muneaT('greet.askNoon', '來跟我聊聊今天？');
  return muneaT('greet.askAfternoon', '傍晚散個步，回來跟我聊？');
}
// 順位 0：只取家人動態最上面一則，格式要真的是「XX要我提醒你：YYY」，內容再過一次乾淨中文守門
// ——這裡是全家人都看得到的位置，比首頁話題本身更危險（Edward 2026-07-14）
// 首頁那張卡上的家人帶話（Edward 2026-07-31）
//
// 舊寫法是撈「家人動態牆」的第一則、再用比對句子的方式猜哪句是傳話（`^(.+?)要我提醒你`）——
// 那等於拿畫面上的文字反推資料：中文文案改一個字就失靈，換成英日西更是整條認不出來。
// 而且動態牆是 App 自己產的句子，真正的傳話根本不在裡面——長輩只有在「開始聊聊」時
// 才聽得到寧寧唸，首頁完全看不到。現在直接跟雲端拿真的那一則。
//
// 沒有「我知道了」這種確認鍵（Edward 2026-07-31）：長輩不必為了讓話消失而學按什麼。
// 話送到眼前就算送到了，接著自然被日子蓋過去——
//   ① 去聊過天：那件事已經在對話裡談過了，卡片回到平常的問候
//   ② 有新的一則帶話：新的蓋掉舊的，一次只講一件事
//   ③ 放到隔天：昨天的叮嚀今天再貼一次只會變成噪音
// 顯示當下就回報送達，所以要自己在手機裡留一份——雲端不會再給同一則。
const HOME_RELAY_KEY = 'munea.homeRelay';
const HOME_RELAY_TTL_MS = 24 * 60 * 60 * 1000;
let _muneaHomeRelay = null;
function homeRelayText(relay) {
  if (!relay) return '';
  const body = muneaSafeDisplayText(relay.content, '', 240);   // 伺服器最多收 240 字，這裡要跟它一樣長，不然長的那則會整則不見
  if (!body) return '';
  const who = muneaSafeDisplayText(relay.senderLabel, '') || muneaT('familyCircle.someoneInFamily', '家人');
  return muneaT('familyCircle.relayLine', '{name}要我提醒你：{body}', { name: who, body });
}
function loadHomeRelay() {
  try {
    const saved = JSON.parse(localStorage.getItem(HOME_RELAY_KEY) || 'null');
    if (!saved || !saved.at || !homeRelayText(saved)) return null;
    if (Date.now() - saved.at > HOME_RELAY_TTL_MS) return null;          // ③ 隔天就不再貼
    if (+(localStorage.getItem('munea.lastChatAt') || 0) > saved.at) return null;  // ① 聊過了
    return saved;
  } catch (e) { return null; }
}
function saveHomeRelay(relay) {
  try {
    if (!relay) localStorage.removeItem(HOME_RELAY_KEY);
    else localStorage.setItem(HOME_RELAY_KEY, JSON.stringify({
      id: relay.id, senderLabel: relay.senderLabel, content: relay.content, at: Date.now(),
    }));
  } catch (e) {}
}
async function syncHomeFamilyRelay() {
  const had = !!_muneaHomeRelay;
  if (typeof isLoggedIn === 'function' && !isLoggedIn()) {
    _muneaHomeRelay = null;
    saveHomeRelay(null);
    if (had) renderCompanionGreeting();
    return;
  }
  _muneaHomeRelay = loadHomeRelay();          // 先貼上手機裡留著的那則，畫面不會空一拍
  if (had !== !!_muneaHomeRelay) renderCompanionGreeting();
  let relay = null;
  try { relay = await claimNextFamilyRelay(); } catch (e) { relay = null; }
  if (!homeRelayText(relay)) return;
  _muneaHomeRelay = relay;                    // ② 新的蓋掉舊的
  saveHomeRelay(relay);
  renderCompanionGreeting();
  // 話已經在他眼前了＝送到了。回報放在畫面之後，網路慢也不會讓卡片晚一步出現。
  try {
    await finishFamilyRelayClaim(relay, 'ack');
    rememberSpokenFamilyRelay(relay);         // 記下這則已經到了，通話時不必再唸一次
  } catch (e) {}
}
// 下一次要吃的藥：時段＋那個時段還沒吃的藥名。跟「今天的計畫」的吃藥那一列同一套算法（renderPillTask）。
// due＝提醒時間到了還沒吃；keys＝按「我吃過了」要一起記下的那幾種（跟提醒彈窗的 keys 同一個寫法）
function _muneaNextPillToday(now = new Date()) {
  try {
    const meds = loadMeds();
    if (!meds.length || !window.MuneaMedication) return null;
    const open = window.MuneaMedication.dayEvents(meds, pillDateKey())
      .filter(event => event.status !== 'taken' && event.status !== 'skipped');
    if (!open.length) return null;
    const slot = open[0].slot;
    const mine = open.filter(event => event.slot === slot);
    const names = mine.map(event => muneaSafeDisplayText(event.medicationName, '')).filter(Boolean);
    const time = (medScheduleTimes({ time: canonicalMedicationSlot(slot) })[0] || {}).time || '';
    const clock = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    return { slot, names, time, due: !!time && clock >= time, keys: mine.map(event => event.slot + '|' + event.medicationName) };
  } catch (e) { return null; }
}
// 幾天內（含今天）最近一筆回診
function _muneaVisitWithinDays(days) {
  try {
    const arr = JSON.parse(localStorage.getItem('munea.visits') || 'null');
    if (!Array.isArray(arr)) return null;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let best = null, bestDiff = Infinity;
    arr.forEach(v => {
      if (!v || !v.dateISO) return;
      const d = new Date(v.dateISO + 'T00:00');
      if (isNaN(d)) return;
      const diff = Math.round((d - today) / 86400000);
      if (diff >= 0 && diff <= days && diff < bestDiff) { bestDiff = diff; best = v; }
    });
    return best;
  } catch (e) { return null; }
}
// 「今天還沒聊」的那一句：好幾天沒聊 > 天氣 > 家常問候輪替（用當年第幾天 mod 輪替，不連兩天一樣）。
// 回診與用藥 2026-12-19 起各自是獨立的一則（buildHomeSlides），不在這裡再講一次。
function _muneaNotChattedTodayLine(now, ask) {
  try {
    const lastAt = +(localStorage.getItem('munea.lastChatAt') || 0);
    const gapDays = lastAt ? _muneaDaysBetween(now, new Date(lastAt)) : null;
    if (gapDays !== null && gapDays >= 3) {
      const v = { days: gapDays, ask };
      const leads = [
        muneaT('greet.gap1', '{days}天沒聊了，{ask}', v), muneaT('greet.gap2', '有{days}天沒聽你說話了，{ask}', v), muneaT('greet.gap3', '隔了{days}天沒聊，{ask}', v),
        muneaT('greet.gap4', '{days}天沒你的消息了，{ask}', v), muneaT('greet.gap5', '{days}天沒說到話了，{ask}', v), muneaT('greet.gap6', '好些天沒聊了，都{days}天了，{ask}', v)
      ];
      return leads[_muneaDayOfYear(now) % leads.length];
    }
    let wxText = '';
    try { const c = JSON.parse(localStorage.getItem('munea.wxCache') || 'null'); if (c && c.text) wxText = c.text; } catch (e3) {}
    if (wxText) {
      const v = { wx: wxText, ask };
      const leads = [muneaT('greet.wx1', '今天{wx}，{ask}', v), muneaT('greet.wx2', '{wx}，出門記得看天氣，{ask}', v)];
      return leads[_muneaDayOfYear(now) % leads.length];
    }
    const v = { ask };
    const chat = [
      muneaT('greet.chat1', '上次聊得很開心，我都記得你——{ask}', v), muneaT('greet.chat2', '今天有什麼新鮮事嗎，{ask}', v), muneaT('greet.chat3', '想到什麼都可以跟我說，{ask}', v),
      muneaT('greet.chat4', '我在這裡，{ask}', v), muneaT('greet.chat5', '今天過得還好嗎，{ask}', v), muneaT('greet.chat6', '有空的話，{ask}', v), muneaT('greet.chat7', '我一直都在，{ask}', v)
    ];
    return chat[_muneaDayOfYear(now) % chat.length];
  } catch (e) { return ask; }
}
// 順位 3「今天已經聊過」的收尾句：不帶逼問、不再重複問「要不要聊」
function _muneaChattedTodayLine(now) {
  const lines = [
    muneaT('greet.done1', '今天聊得很開心，我都記得。'), muneaT('greet.done2', '有你陪我聊聊，今天很好。'), muneaT('greet.done3', '想到什麼都可以再找我。'),
    muneaT('greet.done4', '今天說的話我都記著了。'), muneaT('greet.done5', '先歇著吧，我一直都在。'), muneaT('greet.done6', '謝謝你今天陪我聊天。'),
    muneaT('greet.done7', '今天先到這裡，想聊隨時找我。'), muneaT('greet.done8', '有你在，今天特別好。')
  ];
  return lines[_muneaDayOfYear(now) % lines.length];
}

// ===== 寧寧卡：她今天要跟你說的事，一疊最多三則（2026-12-19 新設計）=====
// 順位：家人帶話 > 時間到了還沒吃的藥／剛記好的藥 > 剛點的心情她回一句 > 第一次見面的自我介紹 > 今明兩天的看診 > 下一次的藥 > 兩週內的看診 > 個人資料還沒填 > 連續吃藥 > 平常的問候。
// 每一則都是手機裡真的有的資料；沒有就少一則，不拿示範句子補滿。
const HOME_SLIDE_MAX = 3;
const HOME_CARD_MS = 6000;          // 多久自己換下一則
const HOME_CARD_RELAY_MS = 12000;   // 家人帶話字多、也最重要，停久一點
let _homeCardTurned = false;        // 他翻過、或已經自動換過：之後重算才停在原來那一則
const HOME_VISIT_DAYS = 14;         // 回診幾天前開始提（2026-12-29 從 3 天放寬：要請假、要記問題，三天太趕）
const HOME_TAKEN_MS = 10 * 60 * 1000;   // 「記好了」留多久；之後回到「接下來，晚餐的藥」
const HOME_CARD_HINT_KEY = 'munea.homeCardHinted';
const _homeCard = { at: 0, slides: [], html: '', timer: 0, startedAt: 0, left: HOME_CARD_MS, held: false, busy: false };
let _homeMoodReply = null;          // { i, text, day, locale }：只在今天、同一個語言下有效
let _homeTaken = null;              // { day, at, doses }：剛按了「我吃過了」（不管從哪裡按的）；doses＝這一下記的那幾筆，「按錯了」只收回它們
function homeCardCalm() {
  try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
}
// 今天讀到的血氧（帳本優先；帳本還沒寫進今天時，看今天讀過的那份 Apple 健康摘要）。沒有就是 0。
function _muneaTodaySpo2() {
  try {
    const log = JSON.parse(localStorage.getItem('munea.healthLog') || '{}') || {};
    let v = +((log[_todayISO()] || {}).spo2) || 0;
    if (!(v > 0)) {
      const raw = JSON.parse(localStorage.getItem('munea.health.last') || 'null');
      if (raw && raw.s && raw.t && _muneaSameCalendarDate(new Date(raw.t), new Date())) v = +raw.s.spo2 || 0;
    }
    return v > 0 ? Math.round(v) : 0;
  } catch (e) { return 0; }
}
function buildHomeSlides(now = new Date()) {
  const slides = [];
  const relayText = homeRelayText(_muneaHomeRelay);
  if (relayText) slides.push({ kind: 'relay', text: relayText });
  const pill = _muneaNextPillToday(now);
  const taken = !!_homeTaken && _homeTaken.day === _todayISO() && Math.abs(now.getTime() - _homeTaken.at) < HOME_TAKEN_MS;
  if (taken) slides.push(homeTakenSlide(pill));
  else if (pill && pill.due) {
    // 提醒時間已經過了就不說「接下來」，改成問一聲；下面那顆主按鈕同時換成「我吃過了」
    slides.push({
      kind: 'pill', due: pill.keys,
      title: muneaT('home.hero.pillLateTitle', '{slot}的藥，吃了嗎？', { slot: medSlotLabel(pill.slot) }),
      body: [pill.names.join(muneaListSeparator()), muneaT('home.hero.pillLateBody', '吃過了就按一下，我記下來。')].filter(Boolean).join('\n'),
    });
  }
  if (_homeMoodReply && _homeMoodReply.day === _todayISO() && _homeMoodReply.locale === muneaLocale()) {
    slides.push({ kind: 'mood', title: _homeMoodReply.text, body: muneaT('home.cheer.mood', '今天的心情記好了，謝謝你願意照顧自己的感受。'), mood: _homeMoodReply.i });
  }
  // 血氧（2026-12-21 照畫布）：狀態頁不再擺血氧那一格，今天讀到偏低（跟原本那格標「偏低」同一個門檻：低於 95）
  // 才由寧寧在這裡開口講一次。只講讀到的數字和「休息、晚點再量、不舒服跟家人說」，不猜原因、不下診斷。
  const spo2 = _muneaTodaySpo2();
  if (spo2 && spo2 < 95) {
    slides.push({
      kind: 'spo2',
      title: muneaT('home.hero.spo2LowTitle', '今天血氧 {value}%，偏低一些', { value: spo2 }),
      body: muneaT('home.hero.spo2LowBody', '先休息一下，晚點再量一次。不舒服的話，跟家人說一聲。'),
    });
  }
  const lastAt = +(localStorage.getItem('munea.lastChatAt') || 0);
  if (!lastAt) {
    slides.push({
      kind: 'greeting',
      title: muneaT('home.hero.introTitle', '你好，我是{companion}', { companion: cname() }),
      body: muneaT('home.hero.introBody', '平常陪你聊聊，也幫你記著吃藥和回診。點下面，跟我認識一下？'),
    });
  }
  const pushVisit = visit => {
    // 招呼卡引用看診標題前守門（Edward 2026-07-15 事故）
    const title = muneaSafeDisplayText(visit.title, '') || muneaSafeDisplayText(visit.label, '') || muneaT('visit.defaultTitle', '回診');
    const date = [_visitDayShort(visit), _clock12(visit.time)].filter(Boolean).join(' ');
    const days = Math.round((new Date(visit.dateISO + 'T00:00') - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
    const asks = openCareQuestions().length;
    slides.push({
      kind: 'visit',
      title: days <= 0 ? muneaT('home.care.visitToday', '{title}，就是今天', { title })
        : days === 1 ? muneaT('home.care.visitTomorrow', '{title}，就是明天', { title })
          : muneaT('home.care.visitInDays', '{title}，還有 {count} 天', { title, count: days }),
      body: date + '\n' + (asks
        ? muneaT('home.hero.visitAsk', '想問醫生的 {count} 題，都記好了。', { count: asks })
        : muneaT('home.hero.visitNote', '有想問醫生的嗎？先記下來。')),
    });
  };
  const soonVisit = _muneaVisitWithinDays(1), laterVisit = soonVisit ? null : _muneaVisitWithinDays(HOME_VISIT_DAYS);
  if (soonVisit) pushVisit(soonVisit);
  const streak = realMedStreak();
  if (pill && !pill.due && !taken) {
    const lines = [pill.names.join(muneaListSeparator()), muneaT('home.hero.pillBody', '吃完跟我說一聲。')].filter(Boolean);
    if (streak >= 3) lines.push(streakLine(streak));
    slides.push({ kind: 'pill', title: muneaT('home.hero.pillTitle', '接下來，{slot}的藥', { slot: medSlotLabel(pill.slot) }), body: lines.join('\n') });
  }
  // 三天內排在問候前面；更早只是先提一下，固定排第二則（下面），不讓同一件事連占主卡兩個禮拜
  const visitSoonish = !!_muneaVisitWithinDays(3);
  if (laterVisit && visitSoonish) pushVisit(laterVisit);
  if (shouldShowProfileNudge()) {
    slides.push({
      kind: 'profile',
      title: muneaT('home.profilePromptTitle', '個人資料'),
      body: muneaT('home.profilePromptBody', '填個稱呼、生日、所在地，叫得更順口、天氣也報得準。'),
      link: muneaT('home.profilePromptAction', '去填寫'),
    });
  }
  // 真的有連續打勾才講——沒設藥、沒吃過就不要稱讚一個沒發生的習慣（Edward 2026-08-02）
  if (!pill && streak >= 1) {
    slides.push({ kind: 'streak', title: muneaT('home.care.medicationRhythm', '準時吃藥有節奏'), body: streakLine(streak) });
  }
  if (lastAt) {
    if (_muneaSameCalendarDate(new Date(lastAt), now)) {
      slides.push({ kind: 'greeting', title: _muneaChattedTodayLine(now) });
    } else {
      // 問候句在文字檔裡是「一句話＋邀請」連在一起寫的；卡片上拆成兩行：大字說事、小字邀他聊
      const ask = _muneaAskByHour(now.getHours());
      const lead = _muneaNotChattedTodayLine(now, '\u0001').split('\u0001')[0].replace(/[\s，、,。：:—–-]+$/, '');
      slides.push(lead ? { kind: 'greeting', title: lead, body: ask } : { kind: 'greeting', title: ask });
    }
  }
  if (laterVisit && !visitSoonish) { pushVisit(laterVisit); slides.splice(1, 0, slides.pop()); }
  return slides.slice(0, HOME_SLIDE_MAX);
}
// 「記好了」那一則：下面一行寫下一次什麼時候；同一餐還有別的藥沒記，就照實講、按鈕留著
function homeTakenSlide(next) {
  // 「我吃過了」跟平常的「開始聊聊」在同一個位置，順手按錯很容易；這張卡還在的時候都能收回
  const slide = { kind: 'taken', title: muneaT('home.hero.takenTitle', '記好了'), link: muneaT('home.hero.takenUndo', '按錯了') };
  if (next && next.due) {
    slide.due = next.keys;
    slide.body = muneaT('home.hero.takenMore', '還有{names}，吃了也按一下。', { names: next.names.join(muneaListSeparator()) || medSlotLabel(next.slot) });
  } else if (next) {
    const slot = medSlotLabel(next.slot), time = _clock12(next.time);
    slide.body = !time || slot === time
      ? muneaT('home.hero.takenNextAt', '下一次是{time}。', { time: slot })
      : muneaT('home.hero.takenNext', '下一次是{slot}，{time}。', { slot, time });
  } else {
    const sum = window.MuneaMedication ? window.MuneaMedication.daySummary(pillDateKey(), loadMeds()) : null;
    slide.body = sum && sum.taken < sum.expected
      ? muneaT('home.hero.takenNoMore', '今天沒有要再吃的藥了。')   // 有一次說了「這次不吃」：不能寫成都吃完了
      : muneaT('home.hero.takenAll', '今天的藥都吃完了。');
  }
  return slide;
}
function homeSlideHtml(slide) {
  const esc = muneaEscapeHtml;
  let inner = '';
  if (slide.kind === 'relay') {
    // 話太長會收成四行：切掉的後半可能正是重點（幾點回診、東西放哪），所以給「看全部」
    inner = '<div class="bc-msg"><span class="bc-msg-t">' + esc(slide.text) + '</span></div>' +
      '<button class="bc-relay-more" type="button" hidden>' + esc(muneaT('home.relayMore', '看全部')) + '</button>';
  } else {
    inner = '<p class="bc-h">' + esc(slide.title) + '</p>' +
      (slide.body ? '<p class="bc-p">' + esc(slide.body).replace(/\n/g, '<br>') + '</p>' : '') +
      (slide.link ? '<button class="bc-link" type="button" data-go="' + slide.kind + '">' + esc(slide.link) + '</button>' : '');
  }
  return '<div class="bc-slide" data-kind="' + slide.kind + '">' + inner + '</div>';
}
function renderCompanionGreeting(now = new Date(), focusKind = '') {
  const card = $('#butlerCard'), box = $('#bcSlides');
  if (!card || !box) return;
  let slides = [];
  try { slides = buildHomeSlides(now); } catch (e) { slides = []; }
  // 任何讀取失敗，只靠名字與時段拼出最保守的泛用句——這張卡不會空著
  if (!slides.length) slides = [{ kind: 'greeting', title: cname() + '，' + _muneaAskByHour(now.getHours()) }];
  const html = slides.map(homeSlideHtml).join('');
  const before = _homeCard.slides[_homeCard.at];
  if (html !== _homeCard.html) {
    // 內容真的變了才重畫；正在看的那一則還在就停在那一則，不把人切走。新的家人帶話例外：直接翻到它。
    const hadRelay = _homeCard.slides.find(x => x.kind === 'relay');
    const newRelay = slides[0].kind === 'relay' && (!hadRelay || hadRelay.text !== slides[0].text);
    const keep = before && _homeCardTurned ? slides.findIndex(x => x.kind === before.kind) : -1;
    _homeCard.at = newRelay ? 0 : Math.max(0, keep);
    _homeCard.slides = slides;
    _homeCard.html = html;
    box.innerHTML = html;
    if (newRelay) card.classList.remove('relay-open');
  }
  if (focusKind) {
    const i = slides.findIndex(x => x.kind === focusKind);
    if (i >= 0) { _homeCard.at = i; _homeCardTurned = true; }
  }
  paintHomeCard();
  armHomeCard();
}
// 把現在這一則擺上來：只切換標記，不重建節點
function paintHomeCard() {
  const card = $('#butlerCard');
  if (!card) return;
  const n = _homeCard.slides.length, at = _homeCard.at, slide = _homeCard.slides[at] || {};
  card.dataset.n = String(n);
  card.dataset.at = String(at);
  $$('#bcSlides .bc-slide').forEach((el, i) => { el.classList.toggle('on', i === at); el.toggleAttribute('inert', i !== at); });
  const count = $('#bcCount');
  if (count) {
    count.hidden = n < 2;
    count.textContent = (at + 1) + '／' + n;
    count.setAttribute('aria-label', muneaT('home.hero.nextAria', '第 {at} 則，共 {total} 則，點一下看下一則', { at: at + 1, total: n }));
  }
  if (slide.kind === 'mood') card.dataset.mood = String(slide.mood);
  if (slide.kind === 'taken') card.dataset.mood = 'taken';
  card.classList.toggle('mood-on', slide.kind === 'mood' || slide.kind === 'taken');
  // 卡片只有一顆主按鈕：吃藥時間到了是「我吃過了」、回診那一則是「準備回診」，其他時候都是「開始聊聊」
  const buttons = [$('#startCall'), $('#bcTaken'), $('#bcVisit')];
  const want = slide.due && slide.due.length ? 1 : slide.kind === 'visit' ? 2 : 0;
  if (buttons.every(Boolean) && buttons[want].hidden) { buttons.forEach((b, i) => { b.hidden = i !== want; }); _homeCard.swappedAt = performance.now(); }
  card.classList.toggle('has-relay', slide.kind === 'relay');
  const msg = $('#bcSlides .bc-msg-t'), more = $('#bcSlides .bc-relay-more');
  if (msg && more) more.hidden = !(slide.kind === 'relay' && !card.classList.contains('relay-open') && msg.scrollHeight > msg.clientHeight + 1);
}
// 現在該不該自己換：只有一則、手指按著、正在看全文、開著別的頁或彈窗、系統設了減少動態、正在等他按「我吃過了」——都不換
function homeCardCanRotate() {
  const card = $('#butlerCard');
  return _homeCard.slides.length > 1 && !(_homeCard.slides[_homeCard.at] || {}).due && !_homeCard.held && !_homeCard.busy && !homeCardCalm() && !document.hidden
    && !!card && !card.classList.contains('relay-open') && !!$('#home.active') && !document.querySelector('.modal-mask.show');
}
function pauseHomeCard() {
  clearTimeout(_homeCard.timer);
  if (_homeCard.startedAt) _homeCard.left = Math.max(700, _homeCard.left - (Date.now() - _homeCard.startedAt));
  _homeCard.startedAt = 0;
}
function runHomeCard() {
  clearTimeout(_homeCard.timer);
  _homeCard.startedAt = 0;
  if (_homeCard.slides.length < 2 || homeCardCalm()) return;
  _homeCard.startedAt = Date.now();
  _homeCard.timer = setTimeout(() => { if (homeCardCanRotate()) moveHomeCard(1); else if (!_homeCard.held && !_homeCard.busy) armHomeCard(); }, _homeCard.left);
}
function armHomeCard() {
  const slide = _homeCard.slides[_homeCard.at];
  _homeCard.left = slide && slide.kind === 'relay' ? HOME_CARD_RELAY_MS : HOME_CARD_MS;
  if (!_homeCard.held && !_homeCard.busy) runHomeCard();
}
// 換一張：往左撥＝最上面那張甩出去、繞到最後面，底下兩張往前遞補；往右撥＝最後那張從右邊抽出來蓋回最上面。
const HOME_CARD_P1 = 'translateY(-11px) scale(.94)', HOME_CARD_P2 = 'translateY(-22px) scale(.88)';
const HOME_CARD_SPRING = 'cubic-bezier(.3,1.5,.5,1)';
function homeCardGhost(card, face) {
  const ghost = face.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
  ghost.classList.add('bc-ghost');
  ghost.style.cssText = 'background:' + getComputedStyle(face).backgroundColor;
  // 心情色那一層照它當下的樣子定住：卡片一換成別則，底下的心情標記就拿掉了，不定住會在半空中突然變色
  const wash = ghost.querySelector('.bc-wash');
  if (wash) wash.style.cssText = card.classList.contains('mood-on') ? 'clip-path:none;background:' + getComputedStyle(face.querySelector('.bc-wash')).backgroundColor : 'display:none';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  card.appendChild(ghost);
  return ghost;
}
function moveHomeCard(step, fromTransform = 'none') {
  const card = $('#butlerCard'), face = $('#bcFace'), n = _homeCard.slides.length;
  if (!card || !face || n < 2 || _homeCard.busy) return;
  clearTimeout(_homeCard.timer);
  _homeCard.startedAt = 0;
  card.classList.remove('relay-open');
  _homeCardTurned = true;
  const go = () => { _homeCard.at = (_homeCard.at + step + n) % n; paintHomeCard(); };
  if (homeCardCalm() || !face.animate) { go(); armHomeCard(); return; }
  _homeCard.busy = true;
  const back1 = card.querySelector('.bc-back-1'), back2 = card.querySelector('.bc-back-2');
  const last = n > 2 ? HOME_CARD_P2 : HOME_CARD_P1, lastBack = n > 2 ? back2 : back1;
  const D = 820;
  let ghost = null, anim = null;
  if (step > 0) {
    ghost = homeCardGhost(card, face);
    go();
    face.animate([{ transform: HOME_CARD_P1 }, { transform: 'none' }], { duration: 460, easing: HOME_CARD_SPRING });
    if (n > 2) back1.animate([{ transform: HOME_CARD_P2 }, { transform: HOME_CARD_P1 }], { duration: 460, easing: HOME_CARD_SPRING });
    lastBack.style.opacity = '0';
    ghost.querySelectorAll(':scope > :not(.bc-wash)').forEach(el => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, delay: 220, fill: 'forwards' }));
    anim = ghost.animate([
      { transform: fromTransform, zIndex: 2, easing: 'cubic-bezier(.3,0,.5,1)' },
      { transform: 'translate(-84%,-3%) rotate(-12deg)', zIndex: 2, offset: .42, easing: 'cubic-bezier(.3,0,.2,1)' },
      { transform: 'translate(-84%,-3%) rotate(-12deg)', zIndex: -4, offset: .42, easing: 'cubic-bezier(.3,0,.2,1)' },
      { transform: last, zIndex: -4 }], { duration: D, fill: 'forwards' });   // 甩到最外面那一刻才換到最底層，跟動作綁在一起
  } else {
    // 抽出來的那張就是「上一則」：先換好內容、拍下它的樣子，再讓它從後面繞到前面
    const old = homeCardGhost(card, face);
    go();
    ghost = homeCardGhost(card, face);
    face.style.visibility = 'hidden';
    old.animate([{ transform: fromTransform }, { transform: 'none', offset: .3 }, { transform: HOME_CARD_P1 }], { duration: D, fill: 'forwards', easing: 'cubic-bezier(.4,0,.2,1)' });
    old.querySelectorAll(':scope > :not(.bc-wash)').forEach(el => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, delay: D * .4, fill: 'forwards' }));
    anim = ghost.animate([
      { transform: last, zIndex: -4, easing: 'cubic-bezier(.3,0,.5,1)' },
      { transform: 'translate(84%,-3%) rotate(12deg)', zIndex: -4, offset: .46, easing: 'cubic-bezier(.3,0,.2,1)' },
      { transform: 'translate(84%,-3%) rotate(12deg)', zIndex: 3, offset: .46, easing: 'cubic-bezier(.3,0,.2,1)' },
      { transform: 'none', zIndex: 3 }], { duration: D, fill: 'forwards' });
    anim.finished.then(() => old.remove(), () => old.remove());
  }
  const done = () => {
    if (ghost) ghost.remove();
    ghost = null;
    lastBack.style.opacity = '';
    face.style.visibility = '';
    _homeCard.busy = false;
    armHomeCard();
  };
  anim.finished.then(done, done);
}
function setupHomeCard() {
  const card = $('#butlerCard'), face = $('#bcFace');
  if (!card || !face) return;
  let sx = 0, sy = 0, dx = 0, drag = false, locked = false;
  const tilt = x => 'translateX(' + x + 'px) rotate(' + (x * .045).toFixed(2) + 'deg)';
  const release = () => { _homeCard.held = false; };
  face.addEventListener('pointerdown', e => {
    if (_homeCard.busy || e.button || e.target.closest('button')) return;
    sx = e.clientX; sy = e.clientY; dx = 0; drag = true; locked = false;
    _homeCard.held = true; pauseHomeCard();   // 手指按著就停錶，放開從剩下的時間接著走
  });
  window.addEventListener('pointermove', e => {
    if (!drag) return;
    const x = e.clientX - sx, y = e.clientY - sy;
    if (!locked) {
      if (Math.abs(x) < 8 && Math.abs(y) < 8) return;
      if (Math.abs(y) > Math.abs(x) || _homeCard.slides.length < 2) { drag = false; release(); runHomeCard(); return; }   // 上下滑是捲頁面
      locked = true;
    }
    dx = x;
    if (!homeCardCalm()) face.style.transform = tilt(dx < 0 ? dx : dx * .35);
  });
  const up = () => {
    if (!drag) return;
    drag = false; release();
    const from = face.style.transform || 'none';
    face.style.transform = '';
    if (dx < -64) moveHomeCard(1, from);
    else if (dx > 64) moveHomeCard(-1, from);
    else {
      if (from !== 'none' && face.animate) face.animate([{ transform: from }, { transform: 'none' }], { duration: 340, easing: HOME_CARD_SPRING });
      runHomeCard();
    }
  };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  // 卡片剛自己翻過來、那顆按鈕才換字：這一下多半是要按原本那顆，不算數（不能誤記成吃過了，也不能誤撥電話）
  card.addEventListener('click', e => {
    if (e.target.closest('.video-btn') && performance.now() - (_homeCard.swappedAt || 0) < 700) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  card.addEventListener('click', e => {
    if (e.target.closest('#bcCount')) { moveHomeCard(1); return; }
    if (e.target.closest('#bcVisit')) { openVisitSummary('home-card'); return; }
    if (e.target.closest('#bcTaken')) {
      markDosesTaken((_homeCard.slides[_homeCard.at] || {}).due);
      return;
    }
    const more = e.target.closest('.bc-relay-more');
    if (more) { card.classList.add('relay-open'); more.hidden = true; pauseHomeCard(); return; }
    const link = e.target.closest('.bc-link');
    if (!link) return;
    if (link.dataset.go === 'taken') { undoJustTaken(); return; }
    if (link.dataset.go === 'profile') { fillPersonProfile(); $('#profileModal').classList.add('show'); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) armHomeCard(); });
  window.addEventListener('resize', paintHomeCard);
  // 第一次有兩則以上時，卡片自己往左晃一下再回來，告訴他這疊可以撥——這台手機只做一次
  setTimeout(() => {
    try {
      if (!homeCardCanRotate() || localStorage.getItem(HOME_CARD_HINT_KEY)) return;
      localStorage.setItem(HOME_CARD_HINT_KEY, '1');
      face.animate([{ transform: 'none' }, { transform: 'translateX(-26px) rotate(-1.8deg)', offset: .4 }, { transform: 'none' }], { duration: 900, easing: 'cubic-bezier(.4,0,.3,1)' });
    } catch (e) {}
  }, 2200);
}

// 「我吃過了」只有這一個動作：提醒彈窗、寧寧卡都走這裡，把那幾種藥一起記下
function markDosesTaken(keys) {
  for (const key of keys || []) {
    const dose = window.MuneaMedication.findDose(loadMeds(), key, pillDateKey());
    if (dose) window.MuneaMedication.setStatus(dose, 'taken', 'notification');
  }
}
function undoJustTaken() {
  const doses = (_homeTaken && _homeTaken.doses) || [];
  doses.forEach(dose => window.MuneaMedication.setStatus(dose, 'scheduled', 'home-undo'));
}
// 吃藥有變動，首頁當場接住：剛記好的，卡片換成「記好了」、那一列的圓圈填成黑勾停一下再換下一次、次數跳一下
// what：'taken'＝剛記了一筆／'undone'＝他取消或改了／''＝背景更新（雲端拉回、換日排程），只重算、不打斷正在停的那一下
function showDoseOnHome(what, dose) {
  if (what === 'taken') {
    // 同一餐好幾種藥是一口氣記的：一秒內的算同一下，收回時一起收回
    const same = _homeTaken && (!dose || Date.now() - _homeTaken.at < 1000) ? _homeTaken.doses : [];
    _homeTaken = { day: _todayISO(), at: Date.now(), doses: dose ? same.concat(dose) : same };
  }
  if (what === 'undone') { _homeTaken = null; releasePillRow(); }
  if ($('#medRemindModal.show')) return;   // 提醒彈窗還蓋著首頁：等它收起來再換，他才看得到（#medTaken 收彈窗時會再叫一次）
  const card = $('#butlerCard'), item = $('#taskCard .task-item[data-task="pill"]');
  if (what !== 'taken') { renderPillTask(); renderCompanionGreeting(); return; }
  holdPillRow(item);
  if (card) { card.classList.remove('mood-on'); void card.offsetWidth; }   // 先收掉再漫開；連按兩次也看得到
  renderCompanionGreeting(new Date(), 'taken');
}
const PILL_HOLD_MS = 1100;
let _pillHold = 0;
function holdPillRow(item) {
  clearTimeout(_pillHold);
  _pillHold = 0;
  const seen = item && item.style.display !== 'none' && $('#home.active') && !homeCardCalm();
  if (seen && _muneaNextPillToday()) { item.classList.add('just-done'); _pillHold = setTimeout(() => { releasePillRow(); renderPillTask(); }, PILL_HOLD_MS); }
  renderPillTask();
  if (seen) popHomeNode(item.querySelector('.task-check'), 1.3);
}
function releasePillRow() {
  clearTimeout(_pillHold);
  _pillHold = 0;
  $$('#taskCard .just-done').forEach(el => el.classList.remove('just-done'));
}
function popHomeNode(node, size) {
  if (node && node.animate && !homeCardCalm()) node.animate([{ transform: 'scale(1)' }, { transform: 'scale(' + size + ')', offset: .4 }, { transform: 'scale(1)' }], { duration: 420, easing: 'cubic-bezier(.3,.7,.3,1)' });
}

function renderHomeGreeting() {
  const now = new Date();
  const h = now.getHours();
  renderCompanionGreeting(now);

  const meta = $('#metaDate');
  if (meta) {
    meta.textContent = new Intl.DateTimeFormat(muneaLocale(), {
      month: 'long',
      day: 'numeric',
      weekday: 'short',
    }).format(now);
  }
  const big = $('#greetBig');
  let greeting = muneaT('home.greetingHello', '你好');
  if (h >= 5 && h < 11) greeting = muneaT('home.greetingMorning', '早安');
  else if (h >= 11 && h < 18) greeting = muneaT('home.greetingAfternoon', '午安');
  else if (h >= 18 && h < 22) greeting = muneaT('home.greetingEvening', '晚上好');
  else greeting = muneaT('home.greetingLate', '夜深了');
  const name = homeGreetingName();
  if (!big) return;
  if (!name) { big.textContent = greeting; return; }
  // 名字自己包一塊：一行放不下時整個名字一起換行，不會切成「幸／子さん」，逗號也不會跑到行首
  const [before, after = ''] = muneaT('home.greetingNamed', '{greeting}，{name}', { greeting, name: '\u0001' }).split('\u0001');
  const who = document.createElement('span');
  who.className = 'greet-name';
  who.textContent = name + after;
  big.replaceChildren(before, who);
}
// 問候後面叫他的名字：先用他自己填的稱呼，沒填稱呼才用姓名；都沒填就只有問候，不拿「家人」「訪客」硬湊
function homeGreetingName() {
  try {
    const p = JSON.parse(localStorage.getItem('munea.personProfile') || '{}') || {};
    return muneaSafeDisplayText(String(p.nick || p.name || '').trim(), '');
  } catch (e) { return ''; }
}
renderHomeGreeting();

function loadMeds() {
  // 沒設用藥就是空的——首頁不該有吃藥任務、用藥管理顯示空狀態（Edward 2026-07-07）
  try { return JSON.parse(localStorage.getItem('munea.meds')) || []; } catch (e) { return []; }
}
function updateMedCount() {
  const count = loadMeds().length;
  const n = count === 1 ? muneaT('settings.medicationCountOne', '{count} 種藥', { count }) : muneaT('settings.medicationCount', '{count} 種藥', { count });
  const el = $('#medCountLabel');
  if (el) el.textContent = n;
  const el2 = $('#medCountSettings');
  if (el2) el2.textContent = count ? n : '';   // 設定頁四格的第二行只寫真的：還沒設藥就不出現
  renderPillTask();
  if (window.MuneaNotify) window.MuneaNotify.sync(); // 用藥變動 → 重排 App 關著也會響的提醒
}
const PILL_SLOT_ORDER = ['早餐後', '午餐後', '晚餐後', '睡前'];
const PILL_SLOT_KEYS = Object.freeze({
  '早餐後': 'medication.slot.afterBreakfast',
  '午餐後': 'medication.slot.afterLunch',
  '晚餐後': 'medication.slot.afterDinner',
  '睡前': 'medication.slot.bedtime',
});
function localizedMedicationSlot(slot) {
  const label = String(slot || '').trim();
  const key = PILL_SLOT_KEYS[label];
  if (!key && medClock(label)) return _clock12(medClock(label));   // 「07:00」
  return key ? muneaT(key, label) : label;
}
function canonicalMedicationSlot(slot) {
  const label = String(slot || '').trim();
  if (PILL_SLOT_KEYS[label]) return label;
  if (medClock(label)) return medClock(label);
  const stableIds = {
    afterBreakfast: '早餐後',
    afterLunch: '午餐後',
    afterDinner: '晚餐後',
    'after-breakfast': '早餐後',
    'after-lunch': '午餐後',
    'after-dinner': '晚餐後',
    bedtime: '睡前',
  };
  if (stableIds[label]) return stableIds[label];
  const normalized = window.MuneaMedicationScheduleI18n?.normalizeSlot(label);
  if (normalized && stableIds[normalized]) return stableIds[normalized];
  return Object.keys(PILL_SLOT_KEYS).find(
    canonical => localizedMedicationSlot(canonical).toLocaleLowerCase(muneaLocale())
      === label.toLocaleLowerCase(muneaLocale()),
  ) || '';
}
function localizedMedicationSlotList(slots) {
  const values = (Array.isArray(slots) ? slots : String(slots || '').split('、'))
    .map(canonicalMedicationSlot)
    .filter(Boolean)
    .map(localizedMedicationSlot);
  try {
    return new Intl.ListFormat(muneaLocale(), { style: 'long', type: 'conjunction' }).format(values);
  } catch (e) {
    return values.join('、');
  }
}
function localizedMedicationDuration(duration) {
  const raw = canonicalMedicationDuration(duration);
  const dayMatch = raw.match(/^(\d+)\s*天$/);
  if (dayMatch) {
    const count = new Intl.NumberFormat(muneaLocale()).format(Number(dayMatch[1]));
    return muneaT('medication.duration.days', '{count} 天', { count });
  }
  if (raw === '長期') return muneaT('medication.duration.longTerm', '長期');
  if (raw === '每天') return muneaT('medication.duration.daily', '每天');
  return raw;
}
function canonicalMedicationDuration(duration) {
  const raw = String(duration || '').trim();
  if (!raw) return muneaT('medication.duration.longTerm', '長期');
  return window.MuneaMedicationScheduleI18n?.normalizeDuration(raw) || raw;
}
function pillDateKey() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const WEEK_STEPS = [4200, 5100, 3600, 6200, 5500, 0, 0]; // 一~日；今天=第5天
function renderStatusCharts(force = false) {
  const wb = document.getElementById('weekBars');
  if (force && wb) delete wb.dataset.done;
  if (wb && !wb.dataset.done) {
    const mx = Math.max(...WEEK_STEPS, 1);
    const names = Array.from({ length: 7 }, (_, index) => (
      new Intl.DateTimeFormat(muneaLocale(), { weekday: 'narrow' })
        .format(new Date(2024, 0, 7 + index))
    ));
    wb.innerHTML = WEEK_STEPS.map((v, i) => {
      const kind = i === 4 ? 'today' : (i > 4 ? 'future' : (v >= 5000 ? 'hi' : ''));
      const hpx = v ? Math.max(10, Math.round(v / mx * 74)) : 8;
      return '<div class="cbar ' + kind + '"><i style="height:' + hpx + 'px"></i><b>' + names[i] + '</b></div>';
    }).join('');
    wb.dataset.done = '1';
  }
  const mb = document.getElementById('monthBars');
  if (force && mb) delete mb.dataset.done;
  if (mb && !mb.dataset.done) {
    let html = '';
    for (let d = 1; d <= 30; d++) {
      const v = d <= 23 ? (30 + ((d * 37) % 60)) : 0; // 過去23天示範值、未來留白
      const kind = d === 23 ? 'today' : (d > 23 ? 'future' : (v >= 70 ? 'hi' : ''));
      html += '<div class="cbar ' + kind + '"><i style="height:' + Math.max(6, Math.round(v / 90 * 44)) + 'px"></i></div>';
    }
    mb.innerHTML = html;
    mb.dataset.done = '1';
  }
}
function renderPillTask() {
  const card = document.querySelector('.task-item[data-task="pill"]');
  const title = $('#pillTitle'), sub = $('#pillSub');
  if (!card || !title || !sub) return;
  const meds = loadMeds();
  const add = $('#firstMedRow');
  if (add) add.hidden = meds.length > 0;   // 一種藥都還沒設：第一列放入口（2026-12-29：以前首頁沒有、要自己找到設定頁）
  if (!meds.length) {
    // 沒設定用藥就不該有這個任務——整條收起來，不留佔位（Edward 2026-07-07）
    releasePillRow();
    card.style.display = 'none';
    card.classList.remove('done');
    if (typeof refreshTaskProgress === 'function') refreshTaskProgress();
    return;
  }
  card.style.display = '';
  let slots = [];
  if (window.MuneaMedication) {
    slots = window.MuneaMedication.dayEvents(meds, pillDateKey()).map(event => ({
      ...event,
      name: event.medicationName,
      key: event.slot + '|' + event.medicationName,
    }));
  } else {
    let done = {};
    try { done = JSON.parse(localStorage.getItem('munea.medDone.' + pillDateKey())) || {}; } catch (e) {}
    for (const med of meds) {
      for (const raw of String(med.time).split('、')) {
        const slot = raw.trim();
        if (slot) slots.push({ slot, name: med.name, key: slot + '|' + med.name, photo: med.photo || '', status: done[slot + '|' + med.name] ? 'taken' : 'scheduled' });
      }
    }
    slots.sort((a, b) => PILL_SLOT_ORDER.indexOf(a.slot) - PILL_SLOT_ORDER.indexOf(b.slot));
  }
  const total = slots.length;
  if (!total) {
    // 有設藥、但今天一次都不用吃（明天才開始、療程吃完了）：整條收起來。
    // 以前會打勾寫「都完成了・今天 0 次都記到了」，散步走完還會跟家人說「今天把該做的都完成了」（2026-12-30 查到）
    releasePillRow();
    card.style.display = 'none';
    card.classList.remove('done');
    if (typeof refreshTaskProgress === 'function') refreshTaskProgress();
    return;
  }
  const doneN = slots.filter(s => s.status === 'taken').length;
  const next = slots.find(s => s.status !== 'taken' && s.status !== 'skipped');
  // 右邊的時間＝下一次提醒的時間，跟提醒通知同一個來源；以前畫面檔寫死 14:00，每個人都看到一樣的假時間（2026-12-19 查到）
  const pillTime = $('#pillTime');
  const countText = '\u0001' + doneN;
  // 剛按「我吃過了」：打了勾的這一列先停住讓他看到，只有次數先變；時間到（PILL_HOLD_MS）才換成下一次的藥
  if (_pillHold) {
    const n = sub.querySelector('.task-count');
    if (n) { n.textContent = muneaT('medication.taskProgress', '{slot} · {done}/{total} 次', { slot: '', done: countText, total }).split('\u0001')[1]; popHomeNode(n, 1.25); }
    return;
  }
  if (pillTime) pillTime.textContent = next ? _clock12((medScheduleTimes({ time: canonicalMedicationSlot(next.slot) })[0] || {}).time) : '';
  if (next) {
    const genericName = muneaT('medication.genericName', '藥');
    const rawName = String(next.name || '').trim();
    const shortSource = muneaLocale() === 'zh-TW'
      ? rawName.split(/\s+/)[0]
      : rawName;
    const shortName = muneaSafeDisplayText(shortSource, genericName);
    title.textContent = muneaT('medication.takeName', '吃{name}', { name: shortName });
    // 「1/3 次」自己一塊、不拆開：放不下時整塊換行，「次」不會單獨掉到第二行。
    // 自己選時間的藥，右邊已經寫了幾點，這裡就不再寫一次。
    const [lead, tail] = muneaT('medication.taskProgress', '{slot} · {done}/{total} 次', {
      slot: medClock(next.slot) ? '' : localizedMedicationSlot(next.slot),
      done: countText,
      total,
    }).split('\u0001');
    const count = document.createElement('span');
    count.className = 'task-count';
    count.textContent = tail;
    sub.replaceChildren(medClock(next.slot) ? '' : lead, count);
    card.classList.remove('done');
  } else {
    title.textContent = muneaT('medication.allDone', '都完成了');
    sub.textContent = muneaT('medication.completedToday', '今天 {total} 次都記到了', { total });
    card.classList.add('done');
  }
  const _pico = card.querySelector('.task-ico');
  if (_pico) { const _pph = medPhotoUrl(next && next.photo); if (_pph) { _pico.style.backgroundImage = 'url(' + _pph + ')'; _pico.style.backgroundSize = 'cover'; _pico.style.backgroundPosition = 'center'; _pico.classList.add('med-photo-ico'); _pico.onclick = ev => { ev.stopPropagation(); showMedPhoto(_pph, next.name); }; } else { _pico.style.backgroundImage = ''; _pico.classList.remove('med-photo-ico'); _pico.onclick = null; } }
  if (typeof refreshTaskProgress === 'function') refreshTaskProgress();
}
// 回診只在「當天」變成今日任務；其餘日子不顯示（Edward 2026-07-07）
function _todayISO() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function visitToday() {
  let arr = null;
  try { arr = JSON.parse(localStorage.getItem('munea.visits') || 'null'); } catch (e) {}
  if (!Array.isArray(arr)) return null;
  const today = _todayISO();
  return arr.filter(v => v && v.dateISO === today).sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')))[0] || null;
}
// 串清單的寫法各國不一樣：中文日文用「、」不留空格，英文西班牙文要「逗號＋一個空格」。
// 文案表不准存前後有空白的值（守門擋著、避免文案末尾藏看不見的空格），
// 所以空格在這裡補——英文西文原本被串成「Riverside;Park;Market」（2026-08-01 截圖看見）。
function muneaListSeparator() {
  const locale = muneaLocale();
  const sep = muneaT('common.listSeparator', '、');
  return (locale === 'en' || locale === 'es') ? sep + ' ' : sep;
}
// 給人看的時間只有這一種寫法：中文、日文「14:30」（24 小時制，Edward 2026-07-14），英文「2:30 PM」。
// 2026-12-29 收成一種；原本就診寫「下午 2:30」、自選吃藥時間寫「下午 14:30」，跟首頁的 14:30 混著看。存檔、比大小、排鬧鐘仍用 24 小時的 HH:MM，不經過這裡。
function _clock12(tv) {
  const p = String(tv || '').split(':'); const hh = parseInt(p[0], 10), mm = +p[1] || 0;
  if (isNaN(hh)) return '';
  const date = new Date(2024, 0, 1, hh, mm);
  // 整點原本會省略分鐘，四個語系印出來差很多：
  //   中文「下午8時」／英文「8 PM」／日文「20時」／西班牙文只剩一個「20」。
  // 西班牙文那個看起來像壞掉（2026-08-01 Edward 指出）。一律帶分鐘就四語一致。
  const locale = muneaLocale();
  if (/^zh/i.test(locale)) return String(date.getHours()).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  return new Intl.DateTimeFormat(locale, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}
// 只要「7/14（週二）」——不帶標題、不帶時間（Edward 2026-07-14）
function _visitDayShort(v) {
  if (!v) return '';
  if (v.dateISO) {
    const d = new Date(v.dateISO + 'T00:00');
    if (!isNaN(d.getTime())) {
      return new Intl.DateTimeFormat(muneaLocale(), {
        month: 'numeric',
        day: 'numeric',
        weekday: 'short',
      }).format(d);
    }
  }
  return String(v.label || '').split(/\s*(?:[上下]午|\d{1,2}:\d{2})/)[0].trim();  // 舊資料兜底（「下午 2:30」和「14:30」兩種都有）
}
function renderVisitTask() {
  const card = document.getElementById('visitTask');
  if (!card) return;
  const v = visitToday();
  if (!v) { card.style.display = 'none'; card.classList.remove('done'); if (typeof refreshTaskProgress === 'function') refreshTaskProgress(); return; }
  card.style.display = '';
  const t = $('#visitTaskTitle'), s = $('#visitTaskSub'), tm = $('#visitTaskTime');
  if (t) t.textContent = muneaSafeDisplayText(v.title, '') || muneaSafeDisplayText(v.label, '') || muneaT('visit.defaultTitle', '回診');   // 今天的計畫：回診列標題守門（Edward 2026-07-15 事故）
  // 副標給一個點開的理由——有記問題就講幾題，沒有就回到原本的提醒（M1 PR-4c）
  let sub = _visitDayShort(v) || muneaT('visit.defaultNote', '記得帶健保卡與用藥資料');
  try {
    const qn = (typeof openCareQuestions === 'function') ? openCareQuestions().length : 0;
    if (qn > 0) sub = muneaT('visit.openForQuestions', '點開看這次要問的 {n} 個問題', { n: qn });
  } catch (e) {}
  if (s) s.textContent = sub;
  if (tm) tm.textContent = _clock12(v.time) || muneaT('common.today', '今天');
  if (typeof refreshTaskProgress === 'function') refreshTaskProgress();
}
// 行程（揪一攤約會/聚餐）跟回診同一條規矩：只在「當天」進今日任務（Edward 7/16「今天的行程才顯示今天」）
function eventToday() {
  let arr = null;
  try { arr = JSON.parse(localStorage.getItem('munea.activities') || 'null'); } catch (e) {}
  if (!Array.isArray(arr)) return null;
  const today = _todayISO();
  return arr.filter(a => a && a.kind === 'event' && a.dateISO === today)
    .sort((x, y) => String(x.time || '').localeCompare(String(y.time || '')))[0] || null;
}
function renderEventTask() {
  const card = document.getElementById('eventTask');
  if (!card) return;
  const ev = eventToday();
  if (!ev) { card.style.display = 'none'; card.classList.remove('done'); if (typeof refreshTaskProgress === 'function') refreshTaskProgress(); return; }
  card.style.display = '';
  const t = $('#eventTaskTitle'), s = $('#eventTaskSub'), tm = $('#eventTaskTime');
  if (t) t.textContent = muneaSafeDisplayText(ev.title, '') || muneaT('event.familyTitle', '和家人的約');
  if (s) s.textContent = muneaSafeDisplayText(ev.place, '') || muneaT('event.arriveOnTime', '記得準時赴約');
  if (tm) tm.textContent = _clock12(ev.time) || muneaT('common.today', '今天');
  if (typeof refreshTaskProgress === 'function') refreshTaskProgress();
}
// 首頁「今天的計畫」整組重算：用藥（有設才有）＋回診（當天才有）＋行程（當天才有）＋走走
function renderDailyTasks() { renderPillTask(); renderVisitTask(); renderEventTask(); }
window.__muneaRenderDailyTasks = renderDailyTasks;
// Apple 健康的步數 → 首頁走路任務（原生端 health.js 讀到步數後呼叫）
function renderWalkProgress(n) {
  n = Math.max(0, Math.round(+n || 0));
  const card = document.querySelector('.task-item[data-task="walk"]');
  if (!card) return;
  const goal = (window.MuneaHealth && window.MuneaHealth.GOAL) || 500;
  const sub = document.getElementById('walkSub');
  const chip = document.getElementById('walkChip');
  if (sub) sub.removeAttribute('data-i18n');
  if (chip) chip.removeAttribute('data-i18n');
  const count = new Intl.NumberFormat(muneaLocale()).format(n);
  const formattedGoal = new Intl.NumberFormat(muneaLocale()).format(goal);
  if (sub) {
    sub.textContent = n >= goal
      ? muneaT('home.walkProgressMet', '今天走了 {count} 步，達標了', { count })
      : muneaT('home.walkProgress', '今天走了 {count} / {goal} 步', {
        count,
        goal: formattedGoal,
      });
  }
  if (chip) {
    chip.textContent = n >= goal
      ? muneaT('home.walkGoalMet', '達標')
      : muneaT('home.walkSteps', '{count} 步', { count });
  }
  card.dataset.steps = String(n);
  if (n >= goal) card.classList.add('done'); // 走到目標就自動完成
  if (typeof refreshTaskProgress === 'function') refreshTaskProgress();
  // 步數也記進數據日記帳（供 7/30 天真趨勢）
  try {
    if (!isLoggedIn()) throw 'guest';
    const day = _todayISO();
    mergeHealthHistory([{ date: day, steps: n }]);
  } catch (e) {}
}
window.__muneaSetSteps = renderWalkProgress;

const HEALTH_LOG_RETENTION_DAYS = 365;
function mergeHealthHistory(days, syncCloud = true) {
  if (!isLoggedIn() || !Array.isArray(days)) return {};
  let log = {};
  try { log = JSON.parse(localStorage.getItem('munea.healthLog') || '{}') || {}; } catch (e) {}
  const fields = ['bpSys', 'bpDia', 'hr', 'spo2', 'sleepHours', 'steps'];
  for (const item of days) {
    if (!item || !/^\d{4}-\d{2}-\d{2}$/.test(String(item.date || ''))) continue;
    const current = Object.assign({}, log[item.date] || {});
    for (const field of fields) {
      const value = Number(item[field]);
      if (Number.isFinite(value) && value >= 0) current[field] = value;
    }
    if (Object.keys(current).length) log[item.date] = current;
  }
  const keys = Object.keys(log).sort();
  while (keys.length > HEALTH_LOG_RETENTION_DAYS) delete log[keys.shift()];
  try { localStorage.setItem('munea.healthLog', JSON.stringify(log)); } catch (e) {}
  if (syncCloud) pushOwnHealthLog(log);
  return log;
}
window.__muneaSetHealthHistory = function (days) { return mergeHealthHistory(days, true); };

// 健康讀取診斷（2026-11-15）：health.js 每次真的讀過 Apple 健康就發 munea:health-read，
// 這裡記成 health_read 事件——只有「讀到哪幾項、有沒有錯、旗子開沒開」，沒有任何數值。
// 起因：Edward 真機回報「連了卻沒資料」時，後台完全看不到他的手機到底讀到了什麼。
// 有變化才記（同樣的結果 6 小時內不重複），不讓事件表被每次切回前景灌爆。
let _healthReadLastSignature = '';
let _healthReadLastAt = 0;
window.addEventListener('munea:health-read', event => {
  try {
    const d = (event && event.detail) || {};
    const fields = Array.isArray(d.fields) ? d.fields.filter(name => typeof name === 'string').slice(0, 12) : [];
    const signature = [d.connected ? 1 : 0, d.hasError ? 1 : 0, fields.slice().sort().join(',')].join('|');
    if (signature === _healthReadLastSignature && Date.now() - _healthReadLastAt < 6 * 3600 * 1000) return;
    _healthReadLastSignature = signature;
    _healthReadLastAt = Date.now();
    trackProductEvent('health_read', {
      trigger: String(d.trigger || ''),
      healthConnected: !!d.connected,
      healthFields: fields.join(','),
      healthFieldCount: fields.length,
      healthReadError: !!d.hasError,
    });
  } catch (e) {}
});

function muneaCloudPersonId() {
  try { return localStorage.getItem('munea.cloudPersonId') || muneaDeviceId(); }
  catch (e) { return muneaDeviceId(); }
}
// 今天的吃藥進度，給家人頁「全家狀態」那一格用（2026-12-21 照畫布：每人一格＝今天的心情＋今天的藥）。
// 只有幾次、記了幾次，不帶藥名、時段、備註——家庭動態本來就只講時段不講藥名，這裡更少。
// 同意畫面已經寫明健康圈互相看得到吃藥紀錄。沒設藥＝expected 0（家人那邊寫「今天沒有藥」）。
function myMedToday() {
  try {
    const meds = loadMeds();
    const date = _todayISO();
    if (!Array.isArray(meds) || !meds.length) return { date, taken: 0, expected: 0 };
    const sum = window.MuneaMedication ? window.MuneaMedication.daySummary(date, meds) : null;
    if (!sum) return null;   // 有設藥、今天卻算不出來：寧可不送，也不讓家人看到錯的數字
    return { date, taken: Math.max(0, +sum.taken || 0), expected: Math.max(0, +sum.expected || 0) };
  } catch (e) { return null; }
}
function pushOwnHealthLog(log, options) {
  try {
    const opts = options || {};
    const pf = JSON.parse(localStorage.getItem('munea.personProfile') || '{}');
    const personId = muneaCloudPersonId();
    const keys = Object.keys(log || {}).sort();
    const day = keys[keys.length - 1] || _todayISO();
    const current = (log || {})[day] || {};
    const mine = {};
    const mood = myMoodToday();
    const med = myMedToday();
    // 主機按人整份合併（engine/server.py family_state save 的 vitals）：每次都要送整份，只送 med 會把數據蓋掉
    mine[personId] = Object.assign({ name: (pf.name || '').trim(), nick: (pf.nick || '').trim(), day, updatedAt: Date.now(), log }, current, mood ? { mood } : {}, med ? { med } : {});
    syncPush('vitals', mine);
    if (!opts.skipSafety) maybeNotifySafetyContactsFromVitals(current);
  } catch (e) {}
}
// 健康數據超出留意範圍時通知緊急聯絡人（2026-11-09）：warn 判定沿用「平安燈」同一套門檻
// （vitalsToDisplay，定義在 init() 裡，透過 window.__muneaVitalsToDisplay 匯出給這支頂層函式用），
// 不在這裡另開一套數字，避免兩套門檻日後各自改、彼此飄掉。只送「category=vitals」這個粗分類，
// 不把血壓/心率等數值帶進請求——伺服器那邊組文案本來就不碰這些數值。
function maybeNotifySafetyContactsFromVitals(current) {
  try {
    const toDisplay = window.__muneaVitalsToDisplay;
    const d = typeof toDisplay === 'function' ? toDisplay(current) : null;
    const spo2Low = !!(+((current || {}).spo2) && +current.spo2 < 90);
    if (d && ((d.bp && d.bp.warn) || (d.hr && d.hr.warn) || spo2Low)) requestSafetyAlert('vitals');
  } catch (e) {}
}
function requestSafetyAlert(category) {
  // 有沒有設聯絡人只問主機（2026-12-23）：以前先看這支手機上的名單，換手機、重裝、登出再登入都會是空的，
  // 主機明明有名單卻誰也不通知。沒設的話主機回 0 位、什麼都不發；沒連上就隔一下再送，主機會去重。
  if (!isLoggedIn()) return;
  const send = left => brainPost('/safety-alert', { category })   // 是誰、哪個家庭圈由登入身分決定；手機記的可能是舊的，帶錯會被擋
    .catch(() => null).then(data => { if (!(data && data.ok) && left > 0) setTimeout(() => send(left - 1), 15000); });
  try { send(2); } catch (e) {}
}
// 自己的今日心情摘要（loadMoodWeekReal 寫入）：只留 {label, key, date} 粗標籤、觀察細節不出這支手機
function myMoodToday() {
  try {
    const m = JSON.parse(localStorage.getItem('munea.myMoodToday') || 'null');
    return (m && m.key && m.date === _todayISO()) ? m : null;
  } catch (e) { return null; }
}
// Apple 健康的完整摘要 → 狀態頁「今天」的真數值（原生端 health.js 讀到後呼叫）
// s = { available, steps, hr, spo2, bpSys, bpDia, sleepHours }；缺哪項就不動哪項（示範值留著、不清空）
window.__muneaSetHealth = function (s) {
  if (!s || s.available === false) return;
  const num = v => (typeof v === 'number' && isFinite(v) && v > 0) ? v : null;
  const put = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  const judge = (id, txt, warn) => { if (window.MMJUDGE) window.MMJUDGE(id, txt, warn); };   // 標籤的畫法只有一份（index.html）
  const sys = num(s.bpSys), dia = num(s.bpDia), hr = num(s.hr), spo2 = num(s.spo2),
        sleep = num(s.sleepHours), steps = num(s.steps);
  if (sys && dia) {
    const hi = sys >= 140 || dia >= 90, lo = sys < 90;
    put('bpNum', Math.round(sys) + '/' + Math.round(dia));
    const bpTile = document.getElementById('bpTile');
    if (bpTile) bpTile.hidden = false;   // 狀態頁的血壓格有數字才出現（2026-12-21 照畫布）
    judge('bpChip', hi ? muneaT('health.high', '偏高') : lo ? muneaT('health.low', '偏低') : muneaT('health.stable', '穩定'), hi || lo);
    put('bpSub', hi ? muneaT('health.bpHighRetryHint', '比平常高一點，晚點再量一次') : lo ? muneaT('health.bpLowHint', '偏低一些，起身動作放慢') : '');
  }
  if (hr) {
    const odd = hr < 50 || hr > 100;
    put('hrNum', String(Math.round(hr)));
    judge('hrChip', odd ? muneaT('health.attention', '注意') : muneaT('health.normal', '正常'), odd);
  }
  if (spo2) {
    put('spo2Num', String(Math.round(spo2)));
    judge('spo2Chip', spo2 < 95 ? muneaT('health.low', '偏低') : muneaT('health.normal', '正常'), spo2 < 95);
  }
  if (sleep) put('sleepNum', String(Math.round(sleep * 10) / 10));
  if (steps) put('stepsNum', Math.round(steps).toLocaleString());
  // 安全通知（真的動）：數據掉出危險範圍 → 寫進家人動態（雲端同步、家人打開沐寧就看到）；同類 6 小時最多一次
  try {
    const danger = [];
    if (sys && (sys >= 180 || sys < 90)) danger.push('血壓 ' + Math.round(sys) + (dia ? '/' + Math.round(dia) : ''));
    if (hr && (hr > 120 || hr < 45)) danger.push('心率 ' + Math.round(hr));
    if (spo2 && spo2 < 90) danger.push('血氧 ' + Math.round(spo2) + '%');
    if (danger.length) {
      const last = +(localStorage.getItem('munea.safetyAlertAt') || 0);
      if (Date.now() - last > 21600000) {
        localStorage.setItem('munea.safetyAlertAt', String(Date.now()));
        let who = '家人';
        try { const pf = JSON.parse(localStorage.getItem('munea.personProfile') || '{}'); who = pf.nick || pf.name || '家人'; } catch (e2) {}
        pushFamilyFeed('⚠️ <b>' + who + '</b>的' + danger.join('、') + '超出安全範圍，打通電話關心一下');
        try { trackProductEvent('safety_alert_recorded', { kinds: danger.length }); } catch (e2) {}
      }
    }
  } catch (e) {}
  // 數據日記帳：今天的數據記成歷史（日期為鍵、留 365 天），狀態頁 7/30 天分頁就從這裡長出真趨勢
  // 7/9 Edward 拍板：只有登入的會員才記每天的數據 → 之後才有 7/30 天趨勢（訪客看得到今天、但不累積歷史）
  try {
    if (!isLoggedIn()) throw 'guest';   // 訪客不記歷史（今日即時數字上面已顯示）
    const day = _todayISO();
    const cur = {};
    if (sys) cur.bpSys = Math.round(sys);
    if (dia) cur.bpDia = Math.round(dia);
    if (hr) cur.hr = Math.round(hr);
    if (spo2) cur.spo2 = Math.round(spo2);
    if (sleep) cur.sleepHours = Math.round(sleep * 10) / 10;
    if (steps) cur.steps = Math.round(steps);
    mergeHealthHistory([Object.assign({ date: day }, cur)]);
  } catch (e) {}
};
function renderMedList() { renderMedSlots(); paintMedStart(); void paintMedQuiet(); }
// 從哪天開始：平常自己算好寫出來（選的時間今天都過了就是明天），要改才點
function paintMedStart() {
  const input = $('#medStart'), text = $('#medStartText');
  if (!input || !text) return;
  const now = new Date(), today = careDayKey(now), nowMin = now.getHours() * 60 + now.getMinutes();
  const times = [...document.querySelectorAll('#medTimeChips .mchip.on')].map(chip => chip.dataset.t).filter(Boolean);
  const due = times.length ? medScheduleTimes({ time: times.join('、') }).map(slot => careClockMinutes(slot.time)).filter(minutes => minutes !== null) : [];
  if (input.value && input.value < today) input.value = '';
  const start = input.value || (due.length && due.every(minutes => minutes <= nowMin) ? careDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)) : today);
  const away = Math.round((new Date(start + 'T12:00:00') - new Date(today + 'T12:00:00')) / 86400000);
  input.min = today;
  text.textContent = muneaT('medication.course.from', '{date}開始', { date: away < 2
    ? new Intl.RelativeTimeFormat(muneaLocale(), { numeric: 'auto' }).format(away, 'day')
    : new Intl.DateTimeFormat(muneaLocale(), { month: 'numeric', day: 'numeric' }).format(new Date(start + 'T12:00:00')) });
}
// 提醒其實不會響（手機沒開通知，或沐寧的提醒關著）就在藥單最上面講實話，按了直接去打開；會響就不出現
async function paintMedQuiet() {
  const row = $('#medQuiet');
  if (!row) return;
  let note = '';
  try { if (window.MuneaNotify) note = await window.MuneaNotify.notRingingNote('medication'); } catch (e) {}
  row.hidden = !note || !loadMeds().length;
  const promise = document.querySelector('#medMgrModal .med-sub [data-i18n="medicationManager.subtitle"]');
  if (promise) promise.hidden = !row.hidden;   // 「時間到，手機會通知你」這句同時收起來，不能兩句互相打架
}
// 剛打開（或關掉）通知：等提醒那邊存好再看一次。狀態沒變就不看——看的時候會去問手機，
// 問完又會收到同一個消息；不擋的話，每 0.6 秒問一次、永遠不停（2026-12-29 雲端模擬器抓到）。
let _medQuietPermission = '';
function recheckMedQuiet(event) {
  const state = JSON.stringify((event && event.detail) || {});
  if (state === _medQuietPermission) return;
  _medQuietPermission = state;
  setTimeout(paintMedQuiet, 600);
}
// 今天的藥（2026-12-29）：狀態頁那一格點下去看這裡。看就只是看；要記、要收回，都對著「那一餐的那一種藥」按。
// 以前點那一格就直接記下一筆，全記完再點又收回一筆：想看一眼的人會不小心改到自己的紀錄。
let _medTodayLast = { key: '', at: 0 };
function renderMedToday() {
  const box = $('#medTodayList');
  if (!box || !window.MuneaMedication) return;
  const esc = muneaEscapeHtml, groups = [];
  window.MuneaMedication.dayEvents(loadMeds(), pillDateKey()).forEach(dose => {
    const last = groups[groups.length - 1];
    if (last && last.slot === dose.slot) last.doses.push(dose); else groups.push({ slot: dose.slot, doses: [dose] });
  });
  box.innerHTML = groups.map(group => {
    const own = medClock(group.slot), label = own ? medPartOfDay(own) : medSlotLabel(group.slot);
    const time = _clock12((medScheduleTimes({ time: canonicalMedicationSlot(group.slot) })[0] || {}).time);
    return '<div class="ms-group"><div class="ms-head"><b>' + esc(label) + '</b><span>' + esc(time) + '</span></div>' + group.doses.map(dose => {
      const taken = dose.status === 'taken';
      const name = muneaSafeDisplayText(dose.medicationName, muneaT('medication.genericName', '藥物'));
      const act = taken ? muneaT('home.hero.takenUndo', '按錯了') : muneaT('medicationReminder.taken', '我吃過了');
      const state = taken ? muneaT('home.hero.takenTitle', '記好了') : muneaT('mood.notRecorded', '還沒記錄');
      return '<div class="ms-med mt-dose' + (taken ? ' taken' : '') + '"><span class="task-check" aria-hidden="true"><svg class="ic" viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg></span><b>' + esc(name) + '</b>'
        + '<button type="button" data-dose="' + esc(dose.doseKey) + '" data-to="' + (taken ? 'scheduled' : 'taken') + '" aria-label="' + esc([label, name, state, act].join(' ')) + '">' + esc(act) + '</button></div>';
    }).join('') + '</div>';
  }).join('');
}
function openMedToday() {
  renderMedToday();
  $('#medTodayModal').classList.add('show');
}
window.__muneaOpenMedToday = openMedToday;
// 有藥但今天還沒開始：那一格寫最快的那一種從哪天開始
window.__muneaMedStartsText = meds => {
  const next = meds.map(med => [medStartsLater(med), med]).filter(item => item[0]).sort((a, b) => (a[0] < b[0] ? -1 : 1))[0];
  return next ? medCourseText(next[1]) : '';
};
function pressMedToday(button) {
  const key = button.dataset.dose;
  // 按完同一個位置會換成「按錯了」：連按兩下不能剛記好又收回
  if (_medTodayLast.key === key && Date.now() - _medTodayLast.at < 700) return;
  const dose = window.MuneaMedication.dayEvents(loadMeds(), pillDateKey()).find(event => event.doseKey === key);
  if (!dose) return;
  _medTodayLast = { key, at: Date.now() };
  window.MuneaMedication.setStatus(dose, button.dataset.to, button.dataset.to === 'taken' ? 'status' : 'status-undo');
  renderMedToday();
  const again = [...document.querySelectorAll('#medTodayList button')].find(node => node.dataset.dose === key);
  if (!again) return;
  again.focus({ preventScroll: true });
  if (button.dataset.to === 'taken') popHomeNode(again.parentElement.querySelector('.task-check'), 1.3);
}
const MED_SLOT_DEF = [
  ['早餐後', 'b', 30], ['午餐後', 'l', 30], ['晚餐後', 'd', 30], ['睡前', 's', -30]
];
// 用藥時段的「畫面顯示名」（Edward 2026-07-29：直接寫餐別，不要寫飯前飯後——
// 藥該飯前還飯後吃是醫生決定的，App 不該替使用者預設）。
// 內部值維持「早餐後」等舊字串不動：那是用藥資料、推播、語音腦共用的代號，
// 改掉會對不上使用者既有的藥單。所有給人看的地方一律走 medSlotLabel()。
const MED_SLOT_LABEL = {
  '早餐後': () => muneaT('medication.slot.afterBreakfast', '早餐'),
  '午餐後': () => muneaT('medication.slot.afterLunch', '中餐'),
  '晚餐後': () => muneaT('medication.slot.afterDinner', '晚餐'),
  '睡前': () => muneaT('medication.slot.bedtime', '睡前'),
};
function medSlotLabel(slot) { return MED_SLOT_LABEL[slot] ? MED_SLOT_LABEL[slot]() : localizedMedicationSlot(slot); }
window.__muneaMedSlotLabel = medSlotLabel;   // 狀態頁用藥卡（index.html）也要顯示餐別名：以前直接印內部代號，英日文畫面看得到中文「早餐後」
function medSlotTime(rtKey, offset) {
  let rt = { b: '07:30', l: '12:00', d: '18:00', s: '22:00' };
  try { rt = Object.assign(rt, JSON.parse(localStorage.getItem('munea.routine') || '{}')); } catch (e) {}
  let parts = (rt[rtKey] || '08:00').split(':').map(Number);
  const total = (parts[0] * 60 + parts[1] + offset + 1440) % 1440;
  return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
}
// 自己選的時間，清單左邊寫「早上」、右邊寫 07:00
function medPartOfDay(clock) {
  const hour = Number(clock.slice(0, 2));
  if (hour < 5) return muneaT('medication.part.night', '半夜');
  if (hour < 11) return muneaT('medication.part.morning', '早上');
  if (hour < 13) return muneaT('medication.part.noon', '中午');
  if (hour < 18) return muneaT('medication.part.afternoon', '下午');
  return muneaT('medication.part.evening', '晚上');
}
function medStartsLater(med) {
  let start = med.startDate || '';
  if (!start) {
    try { start = (JSON.parse(localStorage.getItem('munea.medStartDates.v1') || '{}') || {})[med.id + '|' + med.time] || ''; } catch (e) {}
  }
  return start > careDayKey(new Date()) ? start : '';
}
// 吃多久；還沒開始的寫清楚哪天開始：「只有明天」「明天開始」「12/31起 7 天」
function medCourseText(med) {
  const days = localizedMedicationDuration(med.days), start = medStartsLater(med);
  if (!start) return days;
  const at = new Date(start + 'T12:00:00'), now = new Date();
  const date = start === careDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
    ? new Intl.RelativeTimeFormat(muneaLocale(), { numeric: 'auto' }).format(1, 'day')
    : new Intl.DateTimeFormat(muneaLocale(), { month: 'numeric', day: 'numeric' }).format(at);
  const count = window.MuneaMedicationScheduleI18n ? window.MuneaMedicationScheduleI18n.durationDays(med.days) : null;
  if (count === 1) return muneaT('medication.course.only', '只有{date}', { date });
  if (!count) return muneaT('medication.course.from', '{date}開始', { date });
  return muneaT('medication.course.fromFor', '{date}起 {days}', { date, days });
}
// 改了自己選的時間：那個時間的藥一起改，今天打的勾跟著走
function changeOwnMedTime(from, to) {
  if (!to || to === from) return;
  const meds = loadMeds();
  const moved = meds.filter(med => med.time === from);
  moved.forEach(med => { med.time = to; });
  try { localStorage.setItem('munea.meds', JSON.stringify(meds)); } catch (e) { return; }
  moved.forEach(med => {
    if (window.MuneaMedication) window.MuneaMedication.moveSlot(med, from);
    syncMedicationReminder(med);
  });
}
// 藥物照片只認自己拍下來壓好的那種格式；不是就當作沒有照片，不把別的字接進畫面
function medPhotoUrl(raw) {
  const url = String(raw || '');
  return /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url) ? url : '';
}
function showMedPhoto(raw, name) {
  const url = medPhotoUrl(raw);
  if (!url) return;
  let lb = document.getElementById('medLightbox');
  if (!lb) { lb = document.createElement('div'); lb.id = 'medLightbox'; lb.className = 'med-lightbox'; document.body.appendChild(lb); lb.addEventListener('click', ev => { if (ev.target === lb || ev.target.classList.contains('mlb-close')) lb.classList.remove('show'); }); }
  lb.innerHTML = '<div class="mlb-card"><img src="' + muneaEscapeHtml(url) + '" alt=""><div class="mlb-name">' + muneaEscapeHtml(muneaSafeDisplayText(name, '')) + '</div><button type="button" class="mlb-close">' + muneaEscapeHtml(muneaT('common.close', '關閉')) + '</button></div>';   // 藥物照片燈箱名稱守門（Edward 2026-07-15 事故）
  lb.classList.add('show');
}
function canvasToJpeg(cv) { let q = 0.82; let url = cv.toDataURL('image/jpeg', q); while (url.length > 180000 && q > 0.4) { q -= 0.16; url = cv.toDataURL('image/jpeg', q); } return url; }
function looksLikeImage(file) { return !!file && (/^image\//.test(file.type || '') || /\.(jpe?g|png|heic|heif|webp|gif|bmp)$/i.test(file.name || '')); }
function resizeSquare(file, cb, onErr) {
  if (!looksLikeImage(file)) { if (onErr) onErr(); return; }
  const r = new FileReader();
  r.onerror = () => { if (onErr) onErr(); };
  r.onload = () => { const img = new Image(); img.onload = () => { try { const S = 512; const side = Math.min(img.width, img.height); const sx = (img.width - side) / 2, sy = (img.height - side) / 2; const cv = document.createElement('canvas'); cv.width = S; cv.height = S; cv.getContext('2d').drawImage(img, sx, sy, side, side, 0, 0, S, S); cb(canvasToJpeg(cv)); } catch (e) { if (onErr) onErr(); } }; img.onerror = () => { if (onErr) onErr(); }; img.src = r.result; };
  r.readAsDataURL(file);
}
// 剛存好的那一筆原地亮一下，讓人看到東西放到哪裡去了
function markJustAdded(rows) {
  rows.forEach(row => row.classList.add('just-added'));
  if (rows[0]) rows[0].scrollIntoView({ block: 'nearest', behavior: homeCardCalm() ? 'auto' : 'smooth' });
}
let _medEditing = false;      // 「編輯」打開時才看得到移除：平常誤觸不會把藥刪掉
let _medFormOpen = false;     // 已經有藥時，新增的表單收著，按「新增一種藥」才打開
function renderMedSlots() {
  const box = $('#medSlots');
  if (!box) return;
  const meds = loadMeds();
  if (!meds.length) { _medEditing = false; _medFormOpen = false; }
  // 只列有藥的時段；沒排的時段不佔位子，要加就在下面的表單選（2026-12-20）
  const own = [...new Set(meds.map(m => medClock(m.time)).filter(Boolean))];
  const defs = MED_SLOT_DEF.map(def => [...def, medSlotTime(def[1], def[2])]).concat(own.map(clock => [clock, '', 0, clock]));
  // 有自己選的時間就照幾點排；睡前過了半夜的仍排最後
  const order = def => careClockMinutes(def[3]) + (def[1] === 's' && careClockMinutes(def[3]) < 720 ? 1440 : 0);
  if (own.length) defs.sort((a, b) => order(a) - order(b));
  const groups = defs.map(def => {
    const slot = def[0], k = def[1], off = def[2];
    const inSlot = meds.filter(m => String(m.time).split('、').map(x => x.trim()).includes(slot));
    if (!inSlot.length) return '';
    const label = k ? localizedMedicationSlot(slot) : medPartOfDay(slot);
    const rows = inSlot.map(m => {
      const safeName = muneaSafeDisplayText(m.name, muneaT('medication.genericName', '藥物'));
      const removeLabel = muneaT('medicationManager.removeSlot', '從{slot}移除{name}', { slot: k ? label : _clock12(slot), name: safeName });
      return '<div class="ms-med" data-name="' + muneaEscapeHtml(m.name) + '">'
        + (medPhotoUrl(m.photo) ? '<span class="ms-thumb" data-name="' + muneaEscapeHtml(m.name) + '" style="background-image:url(' + muneaEscapeHtml(medPhotoUrl(m.photo)) + ')"></span>' : '')
        + '<b>' + muneaEscapeHtml(safeName) + '</b>'
        + (_medEditing
          ? '<button type="button" class="ms-del" data-slot="' + muneaEscapeHtml(slot) + '" data-name="' + muneaEscapeHtml(m.name) + '" aria-label="' + muneaEscapeHtml(removeLabel) + '">' + muneaEscapeHtml(muneaT('medicationManager.remove', '移除')) + '</button>'
          : '<span>' + muneaEscapeHtml(medCourseText(m)) + '</span>')
        + '</div>';
    }).join('');   // 用藥管理清單顯示名守門（data-name 保留原文供刪除比對，Edward 2026-07-15 事故）
    const reminderTime = def[3];
    return '<div class="ms-group" data-slot="' + muneaEscapeHtml(slot) + '"><div class="ms-head"><b>' + muneaEscapeHtml(label) + '</b>'
      + '<label class="ms-time-control"><span class="ms-time-display" aria-hidden="true">' + muneaEscapeHtml(_clock12(reminderTime)) + '</span>'
      + '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'
      + '<input type="time" class="ms-time" data-own="' + (k ? '' : slot) + '" data-k="' + k + '" data-off="' + off + '" value="' + reminderTime + '" aria-label="' + muneaEscapeHtml(muneaT('medicationManager.reminderTime', '提醒時間')) + '" /></label></div>'
      + rows + '</div>';
  }).join('');
  box.innerHTML = groups ? '<h2 class="set-section vs-sec-act">' + muneaEscapeHtml(muneaT('medicationManager.listTitle', '你的藥'))
    + '<button type="button" id="medEditToggle">' + muneaEscapeHtml(_medEditing ? muneaT('common.done', '完成') : muneaT('common.edit', '編輯')) + '</button></h2>' + groups : '';
  const open = !groups || _medFormOpen;
  const form = $('#medForm'), opener = $('#medAddOpen');
  if (form) { form.hidden = !open; form.classList.toggle('first', !groups); }
  if (opener) opener.hidden = open;
  // 選時段的時候就看得到幾點會響
  document.querySelectorAll('#medTimeChips .mchip').forEach(chip => {
    const def = MED_SLOT_DEF.find(d => d[0] === chip.dataset.t);
    if (def) chip.dataset.time = _clock12(medSlotTime(def[1], def[2]));
  });
}

function setElementOwnText(element, text) {
  if (!element) return;
  // 這個元素裡若已經有掛翻譯標記的子節點，那段字翻譯層會自己處理——
  // 這裡再補一次就會變成同一句印兩次（外語版才看得到，中文版永遠測不出來）。
  // 2026-08-01 Edward 在西班牙文版看到「Informar de un problemaInformar de un problema」，
  // 追下去是四處都犯：意見分類四顆鈕、選圖片、三條健康警訊、我吃過了。
  // 與其一處一處刪，在這裡擋住整類——之後誰再呼叫都不會重複。
  if (element.querySelector && element.querySelector('[data-i18n]')) return;
  const textNodes = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE);
  if (textNodes.length) {
    textNodes[0].textContent = text;
    textNodes.slice(1).forEach(node => node.remove());
    return;
  }
  element.appendChild(document.createTextNode(text));
}

function renderMedicationReminderCopy(medication) {
  const modal = document.getElementById('medRemindModal');
  if (!modal) return;
  const med = medication || {};
  const canonicalSlot = canonicalMedicationSlot(med.time) || '早餐後';
  const slot = localizedMedicationSlot(canonicalSlot);
  const name = muneaSafeDisplayText(
    med.name,
    muneaT('medication.genericName', '藥物'),
  );
  // 存使用者原本的藥名（沒有就存空的），不存「藥物」這個代稱——
  // 不然開機時用中文代稱存進去，切到英日西語後重畫，代稱還是中文。
  modal.dataset.medicationName = String(med.name || '');
  modal.dataset.medicationSlot = canonicalSlot;
  if ($('#medDueSay')) $('#medDueSay').textContent = muneaT(
    'medicationReminder.dueSay',
    '{slot}的藥，時間到了',
    { slot },
  );
  if ($('#medDueName')) $('#medDueName').textContent = name;
  if ($('#medDueDesc')) $('#medDueDesc').textContent = muneaT(
    'medicationReminder.description',
    '照藥袋或醫師說的吃。',
    { slot },
  );
  // 他自己拍過這種藥，就直接看照片認；一次好幾種時用原本的藥丸圖
  const photo = $('#medDuePhoto');
  if (photo) {
    const ok = !!medPhotoUrl(med.photo);
    photo.style.backgroundImage = ok ? 'url(' + med.photo + ')' : '';
    photo.classList.toggle('has', ok);
  }
}

function medicationReminderSpeech(medication) {
  const med = medication || {};
  const canonicalSlot = canonicalMedicationSlot(med.time) || '早餐後';
  return muneaT(
    'medicationReminder.speech',
    '{name}是{slot}的藥，時間到了。服用後跟我說一聲。',
    {
      name: muneaSafeDisplayText(
        med.name,
        muneaT('medication.genericName', '藥物'),
      ),
      slot: localizedMedicationSlot(canonicalSlot),
    },
  );
}

function localizeMedicationSurfaces() {
  const manager = document.getElementById('medMgrModal');
  if (manager) {
    const title = manager.querySelector('.modal > h2');
    if (title) title.textContent = muneaT('medication.title', '用藥');
    const subtitle = manager.querySelectorAll('.med-sub span');
    if (subtitle[0]) subtitle[0].textContent = muneaT('medicationManager.subtitle', '時間到，手機會通知你。');
    if (subtitle[1]) subtitle[1].textContent = muneaT('medicationManager.disclaimer', '只幫你記時間，藥怎麼吃請聽醫師或藥師的。');
    const addLabel = manager.querySelector('.field-label.sect-new');
    if (addLabel) addLabel.textContent = muneaT('medicationManager.addMedicine', '新增一種藥');
    const nameInput = document.getElementById('medName');
    if (nameInput) nameInput.placeholder = muneaT('medication.namePlaceholder', '照著藥袋上的名字打');
    const photoLabel = manager.querySelector('#medPhotoBtn > [data-i18n]');
    if (photoLabel) photoLabel.textContent = muneaT('medicationManager.photo', '加一張藥的照片（選填）');
    const scheduleLabel = document.getElementById('medTimeChips')?.previousElementSibling;
    if (scheduleLabel) scheduleLabel.textContent = muneaT(
      'medicationManager.scheduleMultiple',
      '什麼時候吃（可以多選）',
    );
    const durationLabel = document.getElementById('medDayChips')?.previousElementSibling;
    if (durationLabel) durationLabel.textContent = muneaT('medicationManager.duration', '吃多久');
    document.querySelectorAll('#medTimeChips .mchip:not(.own)').forEach(chip => {
      chip.textContent = localizedMedicationSlot(chip.dataset.t);
    });
    document.querySelectorAll('#medDayChips .mchip').forEach(chip => {
      chip.textContent = localizedMedicationDuration(chip.dataset.d);
    });
    const addButton = document.getElementById('medAddBtn');
    if (addButton) addButton.textContent = muneaT('medicationManager.add', '加入提醒');
    const closeButton = document.getElementById('medMgrClose');
    if (closeButton) closeButton.setAttribute(
      'aria-label',
      muneaT('medicationManager.close', '關閉用藥提醒'),
    );
    renderMedSlots();
  }

  const reminder = document.getElementById('medRemindModal');
  if (reminder) {
    const closeButton = reminder.querySelector('.mx-close');
    if (closeButton) closeButton.setAttribute(
      'aria-label',
      muneaT('common.close', '關閉'),
    );
    const taken = document.getElementById('medTaken');
    setElementOwnText(taken, muneaT('medicationReminder.taken', '我吃過了'));
    const snooze = document.getElementById('medSnooze');
    if (snooze) snooze.textContent = muneaT(
      'medicationReminder.snooze',
      '{minutes} 分鐘後再提醒',
      { minutes: new Intl.NumberFormat(muneaLocale()).format(10) },
    );
    renderMedicationReminderCopy({
      name: reminder.dataset.medicationName,
      time: reminder.dataset.medicationSlot,
    });
  }
}

window.__medicationI18nTest = {
  showManager: medication => {
    const med = medication || {
      name: muneaT('medication.genericName', '藥物'),
      time: '早餐後',
      days: '長期',
    };
    localStorage.setItem('munea.meds', JSON.stringify([med]));
    localizeMedicationSurfaces();
    document.getElementById('medMgrModal')?.classList.add('show');
  },
  showReminder: medication => {
    renderMedicationReminderCopy(medication);
    localizeMedicationSurfaces();
    document.getElementById('medRemindModal')?.classList.add('show');
  },
  reminderSpeech: medication => medicationReminderSpeech(medication),
  canonicalSlot: slot => canonicalMedicationSlot(slot),
  canonicalDuration: duration => canonicalMedicationDuration(duration),
};

// 分鐘資訊（2026-11-20 付費頁／設定方案卡／通話結束卡共用）。全部從後端讀、讀不到就是 null，
// 畫面一律「有才顯示、沒有就退回舊樣子」——後端欄位還沒上線時，不可以編一個數字出來。
//   allowance   ＝/credits/balance 的免費額度（2026-11-26 起只有 free_once＝註冊送一次；plan＝有訂閱）
//   familyShare ＝舊後端（#732）回的家人圈共用月分鐘。2026-11-25／26 Edward：沒有共享帳號／共用分鐘這個概念，
//     畫面只拿圈主自己的方案月額來顯示，被邀請的家人一律不看；後端 #752 關掉後就不再回。
//   includedMonthly＝walletSummary 裡「方案每月給的」還剩多少（不含加買的）
function resetCreditMeta() {
  CREDIT_META.allowance = null;
  CREDIT_META.familyShare = null;
  CREDIT_META.includedMonthly = null;
  CREDIT_META.purchased = null;
  CREDIT_META.subscription = null;
  _creditFromSnap = false;
}
// 2026-11-26 Edward：「頁面不應該剛點進去是舊設計、過幾秒才換新設計」。
// 分鐘資訊要等 /credits/balance 回來（幾秒），這段時間方案卡以前會先露出舊排法再跳。
// 改成：每次伺服器回來就把這幾個欄位記在手機上（記帳號 id），下次開 App 先用上次的畫，伺服器回來只更新數字。
// 只有本人看得到自己的分鐘；登出就刪；換成別的帳號登入時 id 對不上就不用。
const CREDIT_SNAP_KEY = 'munea.creditSnap.v1';
const CREDIT_SNAP_DROP_EVENTS = ['SIGNED_OUT', 'SESSION_REJECTED', 'DEV_SESSION_REJECTED'];
let _creditFromSnap = false;   // 畫面上的分鐘是不是手機上的快照（伺服器還沒回）
function saveCreditSnap() {
  try {
    const uid = authState().userId;
    if (!uid) return;
    localStorage.setItem(CREDIT_SNAP_KEY, JSON.stringify({
      uid, allowance: CREDIT_META.allowance, includedMonthly: CREDIT_META.includedMonthly, purchased: CREDIT_META.purchased,
      // 訂閱只留畫面用得到的兩格（狀態、到期日）；產品編號、蘋果交易編號不放在手機的快照裡
      subscription: CREDIT_META.subscription && typeof CREDIT_META.subscription === 'object'
        ? { status: CREDIT_META.subscription.status || null, expiresAt: CREDIT_META.subscription.expiresAt || null }
        : null,
      // 主機上次說的合計分鐘。開 App 主機還沒回之前先用它，不用手機自己加減出來的數字
      //（那個算法是「方案月額－本機記的已用＋本機累計買過」，後台發的、別台手機用掉的都不知道）。
      total: Number.isFinite(POINTS.serverRemaining) ? POINTS.serverRemaining : null,
    }));
  } catch (e) {}
}
function clearCreditSnap() { try { localStorage.removeItem(CREDIT_SNAP_KEY); } catch (e) {} }
// 開 App 還在讀登入（INITIAL）時也先用：快照只有登出才刪，所以這時手機上的快照一定是上一個登入的人自己的。
// 讀到登入結果後再比一次帳號 id，不同人就丟掉。
function restoreCreditSnap() {
  try {
    const st = authState();
    const known = st && st.status === 'signed-in' && st.userId;
    const booting = st && st.status === 'guest' && st.event === 'INITIAL';
    if (!known && !booting) return false;
    const snap = JSON.parse(localStorage.getItem(CREDIT_SNAP_KEY) || 'null');
    if (!snap || typeof snap !== 'object') return false;
    if (known && snap.uid !== st.userId) { clearCreditSnap(); resetCreditMeta(); return false; }
    if (CREDIT_META.allowance === null && snap.allowance && typeof snap.allowance === 'object') CREDIT_META.allowance = snap.allowance;
    // 快照裡是 null＝當時就不知道月額剩多少；不能還原成 0（Number(null) 是 0，畫面會寫「這個月還剩 0 分鐘」）
    if (CREDIT_META.includedMonthly === null && snap.includedMonthly !== undefined && snap.includedMonthly !== null) CREDIT_META.includedMonthly = muneaNonNegInt(snap.includedMonthly);
    if (CREDIT_META.purchased === null && typeof snap.purchased === 'number') CREDIT_META.purchased = muneaNonNegInt(snap.purchased);
    if (CREDIT_META.subscription === null && snap.subscription && typeof snap.subscription === 'object') CREDIT_META.subscription = snap.subscription;
    if (!Number.isFinite(POINTS.serverRemaining) && typeof snap.total === 'number' && Number.isFinite(snap.total)) {
      POINTS.serverRemaining = Math.max(0, snap.total);
    }
    _creditFromSnap = true;
    return true;
  } catch (e) { return false; }
}
function muneaNonNegInt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null;
}
function muneaAllowance() {
  const a = CREDIT_META.allowance;
  if (!a || typeof a !== 'object') return null;
  if (!['free_once', 'plan'].includes(a.mode)) return null;
  return a;
}
function muneaFamilyShare() {
  const f = CREDIT_META.familyShare;
  if (!f || typeof f !== 'object' || f.shared !== true) return null;
  // 2026-11-25 Edward：「沒有共享帳號這個概念」→ 畫面上每個人只看自己的方案；被邀請的家人不顯示圈主的分鐘
  if (f.role === 'member') return null;
  if (muneaNonNegInt(f.monthGrant) === null || muneaNonNegInt(f.monthRemaining) === null) return null;
  return f;
}
// 免費帳號還能聊幾秒——伺服器說了算（2026-11-26：免費＝註冊送一次分鐘，各帳號各扣各的）。App 不能比伺服器先把人擋掉：
// 有伺服器餘額（total）或 allowance 就照它算；都沒有（未登入、連不上、舊後端）回 null，交給 MMPLAN 本機判斷。
// 通話中從「這通開始扣款前」的快照（_callBudget）往下減已經講的秒數。
function muneaServerFreeRemainSec() {
  const budget = (_callTimerInt && _callBudget) || callBudgetNow();
  const minutes = budget.known ? budget.points : budget.allowanceLeft;
  if (minutes === null) return null;
  const inCall = _callTimerInt ? _callSec : 0;
  return Math.max(0, Math.round(minutes * 60) - inCall);
}
window.__muneaServerFreeRemainSec = () => { try { return muneaServerFreeRemainSec(); } catch (e) { return null; } };
// 免費分鐘用完：只有一種說法（註冊送的用完了，訂閱或加買就能繼續）
function muneaFreeUpsell() {
  if (!window.MMPLAN) return;
  {
    window.MMPLAN.upsell('chat-daily');
  }
}
// 「12/1」這種短日期：跟著語言走（英文 12/1、日文 12/1、西文 1/12）
function muneaShortDate(value) {
  if (!value) return '';
  const raw = String(value);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(raw + 'T12:00:00') : new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  // 「1/9」容易被讀成分數，也分不出哪個是月：中日文寫「1 月 9 日」，其他語言用月份縮寫（Jan 9）
  const locale = muneaLocale();
  try {
    const text = new Intl.DateTimeFormat(locale, { month: /^(?:zh|ja)/.test(locale) ? 'long' : 'short', day: 'numeric' }).format(d);
    return /^zh/.test(locale) ? text.replace(/\d+/g, ' $& ').trim() : text;
  }
  catch (e) { return (d.getMonth() + 1) + '/' + d.getDate(); }
}
const POINTS = { total: 0, used: 0, serverRemaining: null,    // 方案與雲端錢包載入後再填入，不預設舊方案額度
  get bought() { try { return +localStorage.getItem('munea.ptsBought') || 0; } catch (e) { return 0; } } };
const LOW_PTS = 30;
window.__ptsTest = {
  setCreditMeta: meta => {
    const m = meta || {};
    if ('allowance' in m) CREDIT_META.allowance = m.allowance;
    if ('familyShare' in m) CREDIT_META.familyShare = m.familyShare;
    if ('includedMonthly' in m) CREDIT_META.includedMonthly = m.includedMonthly;
    if ('subscription' in m) CREDIT_META.subscription = m.subscription;
    try { if (window.__muneaRenderPlanState) window.__muneaRenderPlanState(); } catch (e) {}
  },
  showCallEnd: sec => { _callEndState = null; showCallEndCard(sec); renderCallEndCard({ fresh: true }); },
  setUsed: v => { POINTS.used = v; renderPoints(); },
  setRemaining: v => { POINTS.serverRemaining = Math.max(0, Number(v) || 0); renderPoints(); },
  showExhausted: () => __muneaShowPointsPopup(),
  showFreeUsedUp: () => __muneaShowCallCreditBlocked(),
  showIdleChat: () => {
    document.querySelectorAll('.screen').forEach(screen => screen.classList.remove('active'));
    const chat = document.getElementById('chat');
    if (chat) {
      chat.classList.add('active');
      chat.dataset.state = 'idle';
    }
    setCallToggle(false);
    localizeChatControls();
  },
  showQueued: () => {
    showBusyCard('queued', { position: 3, eta_s: 121 });
    setCallPreflightPending(true, muneaT('voice.queue.pending', '排隊中…'));
  },
  showFreeMinute: () => {
    setCallPreflightPending(false);
    toast(muneaT(
      'credits.freeTrialOneMinute',
      '免費體驗剩約 1 分鐘，慢慢說完沒關係。',
    ));
  },
  showVoiceRuntimeCaption: state => {
    captionsOn = true;
    applyCaptionState();
    setLocalizedRuntimeCaption(state);
  },
  showVoiceRuntimeHint: state => {
    setLocalizedRuntimeHint(state);
    return document.getElementById('chatCaption')?.textContent || '';
  },
  ff: s => { _callSec = s; },
};
window.__medRefresh = () => updateMedCount();
function ptsLeft() {
  return Number.isFinite(POINTS.serverRemaining)
    ? POINTS.serverRemaining
    : POINTS.total - POINTS.used + POINTS.bought;
}
function refreshLowState() {
  // 「點數快用完了、到這裡加值」只對付費會員成立：免費不吃點數、也沒有加值鈕可按，
  // 對他們喊這句＝叫他去按一個不存在的鈕（免費 0 點時 0 < 30 會誤觸發、原本就在發生）。
  const low = !(window.MMPLAN && window.MMPLAN.isFree()) && ptsLeft() < LOW_PTS;
  const pts = document.querySelector('.hud-pill.pts');
  if (pts) pts.classList.toggle('low', low);
  const strip = document.getElementById('lowPtsStrip');
  if (strip) strip.style.display = low ? '' : 'none';
}
function pushWallet() { syncPush('wallet', { grant: POINTS.total, used: POINTS.used, bought: POINTS.bought }); }
// 點數牌：只要手上有點就一定看得到餘額（Edward 7/17 拍板）。
// 只有「免費 + 真的 0 點」才收起來——免費走一次性 5 分鐘體驗、不吃點數，
// 這時掛「剩 0 點」會被誤會成「沒點數不能聊」。
function ptsPillHidden() { return !!(window.MMPLAN && window.MMPLAN.isFree()) && ptsLeft() <= 0; }
function rebuildSettingsPointsLabel(formattedLeft) {
  const label = document.querySelector('.plan-card .pts-label');
  const balance = $('#ptsLeft');
  const usage = label ? label.querySelector('.pts-used') : null;
  const grant = $('#setPlanGrant');
  const used = $('#ptsUsed');
  if (!label || !balance || !usage || !grant || !used) return;

  const balanceMarker = '__MUNEA_CREDITS__';
  const balanceCopy = muneaT(
    'settings.creditsBalance',
    '點數 {credits} 點',
    { credits: balanceMarker },
  );
  const balanceParts = balanceCopy.split(balanceMarker);
  balance.textContent = formattedLeft;
  label.replaceChildren(
    document.createTextNode(balanceParts[0] || ''),
    balance,
    document.createTextNode(balanceParts.slice(1).join(balanceMarker) || ''),
    document.createTextNode(' '),
    usage,
  );

  const grantMarker = '__MUNEA_GRANT__';
  const usedMarker = '__MUNEA_USED__';
  const usageCopy = muneaT(
    'settings.monthlyGrantUsed',
    '每月送 {grant} · 已用 {used}',
    { grant: grantMarker, used: usedMarker },
  );
  const usageParts = usageCopy.split(grantMarker);
  const afterGrant = (usageParts[1] || '').split(usedMarker);
  grant.textContent = new Intl.NumberFormat(muneaLocale()).format(Number(grant.textContent) || 0);
  used.textContent = new Intl.NumberFormat(muneaLocale()).format(POINTS.used);
  usage.replaceChildren(
    document.createTextNode(usageParts[0] || ''),
    grant,
    document.createTextNode(afterGrant[0] || ''),
    used,
    document.createTextNode(afterGrant.slice(1).join(usedMarker) || ''),
  );
}
function renderPoints() {
  const left = ptsLeft();
  const formattedLeft = new Intl.NumberFormat(muneaLocale()).format(left);
  const hud = document.querySelector('.hud-pill.pts');
  if (hud) {
    hud.textContent = muneaT('settings.creditsBalance', '點數 {credits} 點', { credits: formattedLeft });
    hud.style.display = ptsPillHidden() ? 'none' : '';
  }
  rebuildSettingsPointsLabel(formattedLeft);
  // 餘額變了 → 設定頁那列點數（要不要露出來、說明句寫什麼）跟著重算。
  // 伺服器餘額（/credits/balance）回來時只會走到這裡，不會經過 renderPlanState。
  try { if (window.__muneaRenderCreditRow) window.__muneaRenderCreditRow(); } catch (e) {}
  if ($('#ptsBar')) $('#ptsBar').style.width = (POINTS.total > 0 ? Math.round(POINTS.used / POINTS.total * 100) : 0) + '%';
  refreshLowState();
  try { renderChatSay(); } catch (e) {}   // 分鐘用完／又有分鐘了，聊聊待機那句話和按鈕跟著換
}

// 主機給的錢包摘要（月額剩多少、加買剩多少、合計）→ 寫進畫面用的那幾個數字。
// 兩個來源走同一支：/credits/balance 的回答，以及買完當下主機驗證通過時順手帶回來的那份
// （2026-12-04：以前買完只改手機上的累計數、不看主機帶回來的，畫面上的分鐘要等下次回到前景才變）。
// 回傳 true＝有拿到合計並且套上了。
function applyServerWalletSummary(summary) {
  if (!summary || typeof summary !== 'object') return false;
  const included = summary.includedMonthly;
  CREDIT_META.includedMonthly = included === null || included === undefined || included === ''
    ? null
    : muneaNonNegInt(included);
  // 加買的分鐘（不會過期、月額用完才扣）：方案卡要另外寫一行，不然買了在設定頁看不到
  const bought = summary.purchased;
  CREDIT_META.purchased = bought === null || bought === undefined || bought === '' ? null : muneaNonNegInt(bought);
  const rawTotal = summary.total;
  const total = Number(rawTotal);
  const hasTotal = rawTotal !== null && rawTotal !== undefined && rawTotal !== '' && Number.isFinite(total);
  if (hasTotal) POINTS.serverRemaining = Math.max(0, total);
  raiseCallBudget();
  _creditFromSnap = false;
  saveCreditSnap();
  return hasTotal;
}
function renderAfterCreditChange() {
  try { renderPoints(); } catch (e) {}
  try { if (window.__muneaRenderPlanCard) window.__muneaRenderPlanCard(); } catch (e) {}
  try { if (window.__muneaRenderTopUpLeft) window.__muneaRenderTopUpLeft(); } catch (e) {}
  try { if (window.__muneaRenderCallEndCard) window.__muneaRenderCallEndCard({ fresh: true }); } catch (e) {}
}
// 同時送出好幾次時只認「最後送出的那一次」：先送的回得慢，不能拿舊答案蓋掉新答案
// （例：開 App 問了一次還沒回，使用者買了分鐘又問一次——慢回來的那個是買之前的數字）。
let _creditAskSeq = 0;
async function refreshServerCredits() {
  if (!isLoggedIn()) return null;
  const seq = ++_creditAskSeq;
  const uid = planAskUserId();
  const result = await brainPost('/credits/balance', {});
  if (seq !== _creditAskSeq || planAskUserId() !== uid) return result;   // 有更新的一次在路上，或等回覆時換人了
  if (result && typeof result === 'object') {
    CREDIT_META.allowance = result.allowance && typeof result.allowance === 'object' ? result.allowance : null;
    CREDIT_META.familyShare = result.familyShare && typeof result.familyShare === 'object' ? result.familyShare : null;
    if (!applyServerWalletSummary(result.walletSummary)) {
      // 主機沒帶錢包摘要：月額那格照舊當作「不知道」，其餘（免費額度等）仍要記下來
      if (!result.walletSummary) CREDIT_META.includedMonthly = null;
      _creditFromSnap = false;
      saveCreditSnap();
    }
  }
  renderAfterCreditChange();
  return result;
}
// 會員身分或分鐘剛變（買了、恢復了、輸入開通碼了）：方案與分鐘「一起」向主機問回來。
// 以前各問各的——買完只問方案、開通碼只問方案——畫面會出現「已經是 Pro、這個月還剩 0 分鐘」。
function refreshMembershipFromServer() {
  let plan = null;
  let credits = null;
  try { plan = refreshServerPlanEntitlement({ fresh: true }); } catch (e) {}
  try { credits = refreshServerCredits(); } catch (e) {}
  return Promise.all([Promise.resolve(plan).catch(() => null), Promise.resolve(credits).catch(() => null)]);
}

let _callTimerInt = null, _callSec = 0;
let _lowWarned = false, _zeroSaid = false, _freeWarned = false, _lastMinuteWarned = false;
let _brainDegraded = false;
// 這通開始扣款前的餘額（2026-12-24）。主機在接通時與之後每次心跳就已經扣款，所以通話中再問到的
// 餘額是扣過的；拿它再減一次已講的時間＝同一分鐘扣兩次，還有分鐘就被當成用完。
// 整通倒數與結束卡的估算都從這份往下減，掛斷後才換成主機的新餘額。
let _callBudget = null;
function callBudgetNow() {
  const allowance = muneaAllowance();
  const family = muneaFamilyShare();
  return {
    points: ptsLeft(),
    known: Number.isFinite(POINTS.serverRemaining),   // 主機給的，不是手機自己加減的
    allowanceLeft: allowance && allowance.mode === 'free_once' ? muneaNonNegInt(allowance.remaining) : null,
    familyLeft: family ? muneaNonNegInt(family.monthRemaining) : null,
  };
}
function takeCallBudget() { _callBudget = callBudgetNow(); }
// 通話中主機的餘額只會被扣少；比快照還多＝有分鐘進帳（撥號時剛加買、月額剛發），這通要一起算進去，
// 不然帳上還有分鐘就被切斷。快照記的是扣款前，所以把已經扣掉的分鐘加回去；預告也重新來過。
function raiseCallBudget() {
  if (!_callBudget || !_callBudget.known) return;
  const fresh = callBudgetNow();
  if (!fresh.known || !(fresh.points > _callBudget.points)) return;
  const charged = _callTimerInt ? Math.max(1, Math.ceil(_callSec / 60)) : 0;
  const addBack = minutes => (minutes === null ? null : minutes + charged);
  _callBudget = { points: fresh.points + charged, known: true, allowanceLeft: addBack(fresh.allowanceLeft), familyLeft: addBack(fresh.familyLeft) };
  _lowWarned = false; _lastMinuteWarned = false; _freeWarned = false;
}
function callBudgetTick() {
  if (window.MMPLAN && window.MMPLAN.isFree()) return;   // 免費用「單次時間試用」、不吃點數
  const left = (_callBudget ? _callBudget.points : ptsLeft()) - Math.floor(_callSec / 60);
  // 預告要讓每個人都看得到（2026-12-15）：原本只寫進字幕框，而字幕預設是關的——
  // 付費的人等於完全沒預告就被切斷。改成一律用畫面上那條提示講（跟免費體驗剩 1 分鐘同一條、同一個樣子）。
  // 2026-12-20 新的聊聊頁把字幕放在大字的位置：不再同時寫進字幕，免得同一句話在畫面上出現兩次。
  const sayLow = (minutesLeft) => {
    const minutes = new Intl.NumberFormat(muneaLocale()).format(minutesLeft);
    const title = muneaT('credits.lowTitle', '點數快用完了，大概還能聊 {minutes} 分鐘', { minutes });
    toast(title, 4200);
  };
  // 最後一分鐘：再講一次，並悄悄請她自然收尾——跟免費體驗同一個做法，不再講到一半被切。
  if (!_lastMinuteWarned && left <= 1 && left > 0) {
    _lastMinuteWarned = true; _lowWarned = true;
    sayLow(left);
    try {
      if (LiveVoice && LiveVoice.on && LiveVoice.ws && LiveVoice.ws.readyState === 1) {
        LiveVoice.ws.send(JSON.stringify({ type: 'text', text: '（系統悄悄話，請不要唸出這段、也不要提到系統或倒數：這通電話只剩大約一分鐘，請自然地把話題暖心收尾，溫柔說今天先聊到這。）' }));
      }
    } catch (e) {}
  }
  if (!_lowWarned && left <= 15 && left > 0) {
    _lowWarned = true;
    sayLow(left);
  }
  if (!_zeroSaid && left <= 0) {
    _zeroSaid = true;
    __muneaPointsOut();                                  // 點數用完 → 停止聊天 + 跳補點數
  }
}
function renderPointsPopupCopy(root) {
  const popup = root || document.getElementById('mm-pts');
  if (!popup) return;
  const title = popup.querySelector('[data-points-copy="title"]');
  const body = popup.querySelector('[data-points-copy="body"]');
  const go = popup.querySelector('[data-points-action="top-up"]');
  const no = popup.querySelector('[data-points-action="dismiss"]');
  if (title) title.textContent = muneaT('credits.exhaustedTitle', '點數用完了');
  // 有月額度的人先講「哪天會再給幾分鐘」，不是只叫他買
  const next = typeof window.__muneaTopUpFacts === 'function' ? window.__muneaTopUpFacts() : null;
  if (body) body.textContent = next && next.next
    ? muneaT('credits.exhaustedNext', 'You get {minutes} more on {date}. To keep talking now, buy more minutes.', { date: next.next, minutes: next.grant })
    : muneaT('credits.exhaustedBody', "You've used up your minutes. Buy more to keep talking with Munea.");
  if (go) go.textContent = muneaT('settings.topUpCredits', '補充點數');
  if (no) no.textContent = muneaT('common.notNow', '先不用');
}
function __muneaShowPointsPopup(){
  var old=document.getElementById('mm-pts'); if(old) old.remove();
  var m=document.createElement('div'); m.id='mm-pts';
  m.className='pts-pop';
  m.innerHTML='<div class="pts-card" role="dialog" aria-modal="true"><span class="pts-ico"><svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></span>'
    +'<h3 data-points-copy="title"></h3><p data-points-copy="body"></p>'
    +'<button class="modal-btn" type="button" data-points-action="top-up"></button>'
    +'<button class="modal-btn quiet" type="button" data-points-action="dismiss"></button></div>';
  document.body.appendChild(m);
  renderPointsPopupCopy(m);
  m.addEventListener('click',function(e){ if(e.target===m||e.target.closest('[data-points-action="dismiss"]')) m.remove(); });
  var go=m.querySelector('[data-points-action="top-up"]');
  // 走設定頁「加買分鐘」那顆鍵同一條路：會向商店要價格、確認欄從乾淨狀態開始。
  // 直接把單打開的話，這次開 App 還沒載過商店價格的人會卡在「正在載入商品…」按不下去。
  if(go) go.addEventListener('click',function(){ m.remove(); var open=document.getElementById('topUpBtn'); if(open){ open.click(); return; } var tm=document.getElementById('topUpModal'); if(tm) tm.classList.add('show'); });
}
function __muneaShowCallCreditBlocked(){
  if (window.MMPLAN && window.MMPLAN.isFree()) {
    muneaFreeUpsell();
    return;
  }
  __muneaShowPointsPopup();
}
function __muneaPointsOut(){
  try { if (typeof LiveVoice !== 'undefined' && LiveVoice && LiveVoice.stop) LiveVoice.stop(); } catch (e) {}
  try { completeChatSession('out_of_points'); } catch (e) {}
  try { chatOpened = false; } catch (e) {}
  try { setCallToggle(false); } catch (e) {}
  stopCallTimer();
  __muneaShowPointsPopup();
}
function __muneaFreeChatOut__setCool() { try { localStorage.setItem('munea.reviewCoolOff', '1'); setTimeout(() => localStorage.removeItem('munea.reviewCoolOff'), 3600000); } catch (e) {} }
function __muneaFreeChatOut(){ __muneaFreeChatOut__setCool();
  try { if (typeof LiveVoice !== 'undefined' && LiveVoice && LiveVoice.stop) LiveVoice.stop(); } catch (e) {}
  try { completeChatSession('free_signup_trial_exhausted'); } catch (e) {}
  try { chatOpened = false; } catch (e) {}
  try { setCallToggle(false); } catch (e) {}
  stopCallTimer();
  toast(muneaT('credits.freeTrialEnded', '免費分鐘用完了。'));
  try { FaceIdle.start(); } catch (e) {}   // 收線後回到待機輪播
  muneaFreeUpsell();
}
// 連線救不回來：收整通、回待機、跳「連線中斷」卡
function endCallDisconnected(reason) {
  try { LiveVoice.stop(); } catch (e) {}
  try { FaceWave.stop(); } catch (e) {}
  try { completeChatSession(reason); } catch (e) {}
  chatOpened = false; setCallToggle(false); stopCallTimer();
  const chatEl = document.getElementById('chat'); if (chatEl) chatEl.dataset.state = 'idle';
  setFaceState('idle'); setLocalizedCallHint('unavailable');
  showCallStatusCard('disconnected');
  try { FaceIdle.start(); } catch (e) {}
}
// 主機要這通結束（2026-12-24）：以前只停聲音，畫面還停在通話中、也沒說原因。
// 分鐘用完走原本「用完」那兩條（免費的人沒有加值鍵，不能叫他去按）；其他原因當斷線處理。
function endCallByServer(reason) {
  const why = String(reason || 'lease_ended');
  if (why.indexOf('insufficient_credits') < 0) { endCallDisconnected(why); return; }
  if (window.MMPLAN && window.MMPLAN.isFree()) __muneaFreeChatOut();
  else __muneaPointsOut();
}
function startCallTimer() {
  stopCallTimer(); _callSec = 0;
  if (!_callBudget || !_callBudget.known) takeCallBudget();
  const el = $('#callTimer');
  _callTimerInt = setInterval(() => {
    callBudgetTick();
    if (window.MMPLAN && window.MMPLAN.isFree()) {
      window.MMPLAN.chatTick();
      const _rem = window.MMPLAN.chatRemainSec();
      // 快到了先溫柔預告（剩 1 分鐘）：畫面提示＋悄悄請角色自然收尾，不再無預警斷線
      if (_rem > 0 && _rem <= 60 && !_freeWarned) {
        _freeWarned = true;
        toast(muneaT(
          'credits.freeTrialOneMinute',
          '免費體驗剩約 1 分鐘，慢慢說完沒關係。',
        ));
        try {
          if (LiveVoice && LiveVoice.on && LiveVoice.ws && LiveVoice.ws.readyState === 1) {
            LiveVoice.ws.send(JSON.stringify({ type: 'text', text: '（系統悄悄話，請不要唸出這段、也不要提到系統或倒數：免費體驗只剩大約一分鐘，請自然地把話題暖心收尾，溫柔說今天先聊到這。）' }));
          }
        } catch (e) {}
      }
      if (_rem <= 0) { __muneaFreeChatOut(); return; }
    }
    _callSec++;
    if (el) el.textContent = Math.floor(_callSec / 60) + ':' + String(_callSec % 60).padStart(2, '0');
  }, 1000);
}
function stopCallTimer() {
  _lowWarned = false; _zeroSaid = false; _freeWarned = false; _lastMinuteWarned = false; _brainDegraded = false; if (_callTimerInt) { clearInterval(_callTimerInt); _callTimerInt = null; } const el = $('#callTimer'); if (el) el.textContent = '0:00'; }
// 字幕（逐字稿）預設「關」——依產品規劃，聊聊像視訊通話、只留必要狀態；字幕是給重聽長輩的可選輔助。
let captionsOn = false;
try { captionsOn = localStorage.getItem('munea.captions') === '1'; } catch (e) {}
function applyCaptionState() {
  const b = document.getElementById('captionToggle');
  const chat = document.getElementById('chat');
  if (b) { b.classList.toggle('off', !captionsOn); b.setAttribute('aria-pressed', captionsOn ? 'true' : 'false'); }
  if (chat) chat.classList.toggle('captions-on', captionsOn);
  if (!captionsOn) { const box = document.querySelector('.face-caption-box'); if (box) box.remove(); }
  renderChatSay();
}
function localizeChatControls() {
  const captions = document.getElementById('captionToggle');
  if (captions) captions.setAttribute('aria-label', muneaT('accessibility.toggleCaptions', '字幕開關'));
  const microphone = document.getElementById('chatMic');
  if (microphone) microphone.setAttribute('aria-label', muneaT('accessibility.toggleMicrophone', '靜音'));

  // 通話鍵的字（2026-08-01）：它原本掛 data-i18n="voice.call.start"，於是通話中程式改成
  // 「結束通話」之後，巡邏的翻譯層會把它打回「開始聊聊」——正在通話的人看到一顆寫著
  // 「開始聊聊」的鍵。標籤拿掉了，換語言就由這裡重畫，並且要照當下是不是在通話講對的字。
  const callLabel = document.getElementById('callToggleLabel');
  const phase = chatPhase();
  if (callLabel) callLabel.textContent = (phase === 'call' || phase === 'dialing')
    ? muneaT('voice.call.end', '結束通話')
    : muneaT('voice.call.start', '開始聊聊');
  renderChatSay();
}
function setCaption(text, hint) {
  if (!captionsOn) return;                 // 字幕關閉時不顯示逐字稿
  let box = document.querySelector('.face-caption-box');
  if (!box) {
    box = document.createElement('div');
    box.className = 'face-caption-box';
    document.getElementById('chat')?.appendChild(box);
  }
  box.innerHTML = muneaEscapeHtml(text) + (hint ? '<small>' + muneaEscapeHtml(hint) + '</small>' : '');   // 逐字稿與提示都是純文字：一律跳脫（2026-12-02）
  box.classList.toggle('has-note', !!hint);
  renderChatSay();
  box.scrollTop = box.scrollHeight;   // 字幕最多三行，永遠停在最新那句；往上滑看得到前面
}

let _toastTimer = null;
// 每台裝置一個身份、每個家庭一個編號：同步時帶上，別人家的動態不會混進來（真帳號上線後改綁帳號）
function muneaDeviceId() {
  try {
    let d = localStorage.getItem('munea.deviceId');
    if (!d) { d = 'dev-' + secureRandomHex(5) + Date.now().toString(36); localStorage.setItem('munea.deviceId', d); }
    return d;
  } catch (e) { return 'dev-anon'; }
}
function famGroupId() {
  try {
    let g = localStorage.getItem('munea.familyGroupId');
    if (!g) { g = 'fam-' + muneaDeviceId(); localStorage.setItem('munea.familyGroupId', g); }
    return g;
  } catch (e) { return 'fam-anon'; }
}
function myFeedName() { try { const p2 = JSON.parse(localStorage.getItem('munea.personProfile') || '{}'); return (p2.nick || p2.name || '').trim() || '家人'; } catch (e) { return '家人'; } }
// ── 待送清單（2026-12-24）──
// 斷網、主機忙、登入過期時改的東西先記在手機上，連上再補送；還沒送成功以前，雲端的舊值不可以蓋回來。
// 存在 localStorage（安裝版是手機加密的存放處）；登出、換帳號、刪帳號時跟其他 munea.* 一起清掉。
//   base      上次跟雲端一致的家庭活動與動態：分得出「我剛加的」和「家人刪掉的」靠它
//   circle    手機上每則動態、每個活動是哪一圈的（空的＝認不出）
//   family    家人狀態，一把鑰匙只留最新一筆
//   reminders 吃藥與回診提醒，一個編號只留最後一個動作（存檔或刪除）
//   backfilled 從沒上過雲端的提醒已經補過一次（或圈裡有別人，不補）
//   seen      上次拉回來時，雲端每一筆提醒的手機編號與內容
const SYNC_OUTBOX_KEY = 'munea.syncOutbox.v1';
const SYNC_OUTBOX_FAMILY_TTL_MS = 7 * 24 * 3600 * 1000;   // 過期的家人狀態不再送；提醒沒有期限
let _syncRevSeq = 0;
function nextSyncRev() { _syncRevSeq += 1; return Date.now().toString(36) + '-' + _syncRevSeq; }
// 清單綁登入的人。斷網開 App 時登入狀態讀不出來，用上次登入的那位；純訪客不存（東西本來就只在手機上）。
function syncOutboxOwner() {
  const uid = currentAuthUserId();
  if (uid) return String(uid);
  const last = storageGet(ACCOUNT_SCOPE_LAST_USER_KEY) || '';
  return last === ACCOUNT_SCOPE_SIGNED_OUT_MARK ? '' : last;
}
function readSyncOutbox() {
  const box = { owner: syncOutboxOwner(), base: {}, circle: {}, family: {}, reminders: {} };
  if (!box.owner) return box;
  try {
    const saved = JSON.parse(localStorage.getItem(SYNC_OUTBOX_KEY) || 'null');
    if (!saved || saved.owner !== box.owner) return box;
    ['base', 'circle', 'family', 'reminders'].forEach(part => { if (saved[part] && typeof saved[part] === 'object') box[part] = saved[part]; });
    if (saved.backfilled) box.backfilled = true;
    if (saved.seen) box.seen = saved.seen;
    Object.keys(box.family).forEach(key => {
      const item = box.family[key];
      if (!(Date.now() - item.at < SYNC_OUTBOX_FAMILY_TTL_MS) || !meantForThisCircle(key, item)) delete box.family[key];
    });
  } catch (e) {}
  return box;
}
// 動態和活動是說給當時那一圈聽的：人已經換到別圈（或不知道是哪一圈）就不送、也不合併
function meantForThisCircle(key, item) { return !FAMILY_SHARED_LISTS[key] || item.group === famGroupId(); }
function writeSyncOutbox(box) {
  if (!box.owner) return false;
  try { localStorage.setItem(SYNC_OUTBOX_KEY, JSON.stringify(box)); return true; } catch (e) { return false; }
}
// 主機有回話、但沒收下：隔久一點再試（1、2、4…最多 30 分鐘），不要每次同步都再撞一次
function holdSyncItem(item) {
  item.tries = (item.tries || 0) + 1;
  item.holdUntil = Date.now() + Math.min(30, Math.pow(2, item.tries - 1)) * 60000;
}
// 登出、換帳號：手機上的清單由帳號清理刪掉，這裡把記在記憶體裡的也清乾淨，前一個人的東西不會用下一個人的身分送出去
function resetSyncMemory() {
  _syncPushTimers.forEach(timer => clearTimeout(timer));
  [_syncPushTimers, _syncPushLastSent, _familyPushedAt, _familyNotStored, _reminderTouched].forEach(memory => memory.clear());
  _familyRebindAt = 0;
  _familySeen = null;
  _syncPullCompletedAt = 0;
  _reminderRefresh = null;
  _reminderRefreshedAt = 0;
  _circleFromHost = null;
}
// 加入、退出健康圈：還沒送到的活動與動態是說給原本那一圈聽的，不要帶進新的圈
function forgetSharedFamilyChanges() {
  const box = readSyncOutbox();
  Object.keys(FAMILY_SHARED_LISTS).forEach(key => { delete box.family[key]; });
  box.base = {};
  writeSyncOutbox(box);
}

// 吃藥、回診是每個人自己的，走 /routine-reminders；健康圈名單的正本在 /family-members。
// 主機的家人狀態一個圈只有一格，傳上去會互相蓋掉，所以這幾把不上傳也不套用（2026-12-24）。
const FAMILY_SYNC_RETIRED = new Set(['meds', 'visit', 'visits', 'circle']);
const FAMILY_SHARED_LISTS = { activities: 'munea.activities', familyFeed: 'munea.familyFeed2' };   // 全家共用、大家都會改的兩份清單
const FAMILY_REBIND_INTERVAL_MS = 6 * 3600 * 1000;
const FAMILY_SEEN_FRESH_MS = 10000;
let _familySeen = null;   // 上次看到主機那一格是什麼時候、哪一圈
const _syncPushTimers = new Map();
const _syncPushLastSent = new Map();
const _familySending = new Set();
const _familyPushedAt = new Map();    // 剛送成功的時間：比它早發出的那次拉取是舊的
const _familyNotStored = new Set();   // 主機明講不收的鑰匙（例如 familyBook）：只留在手機上，不裝作有同步
let _familyRebind = null;
let _familyRebindAt = 0;
let _syncPullPromise = null;
let _syncPullCompletedAt = 0;
let _familySyncTimer = null;
let _familyVisibilityBound = false;
let _lastPlanRecheckAt = 0;   // 回前景重新確認會員身分的節流時間戳
// 家庭狀態上傳被後端拒收：每把鑰匙＋狀態碼 10 分鐘內只記一次（只記鑰匙名與狀態碼，不帶內容）。
const _familySyncRejectedAt = new Map();
function noteFamilySyncRejected(key, status) {
  try {
    const id = String(key) + '|' + String(status);
    const last = _familySyncRejectedAt.get(id) || 0;
    if (Date.now() - last < 10 * 60 * 1000) return;
    _familySyncRejectedAt.set(id, Date.now());
    trackProductEvent('family_sync_rejected', { stateKey: String(key), httpStatus: Number(status) || 0 });
  } catch (e) {}
}
function familyScope() { return famGroupId() + '|' + muneaCloudPersonId(); }
function familySaveBody(key, value) {
  // 健康數字是 { 自己的編號: 內容 }：排隊之後編號可能換過（重新對帳），送出前一律換成現在這個
  const own = key === 'vitals' ? { [muneaCloudPersonId()]: Object.values(value || {})[0] || {} } : value;
  return JSON.stringify({ action: 'save', key, value: own, familyGroupId: famGroupId(), personId: muneaCloudPersonId() });
}
// ── 每則動態、每個活動是哪一圈的（2026-12-24）──
// 上傳是整份蓋掉主機那一格。換了圈，手機上還留著舊圈的，不能跟著上去：只送現在這一圈的，
// 別圈的、舊版留下來認不出的都不送，手機上照留。記號跟待送清單存在一起，不上傳、不顯示。
function sharedItemId(item) { return String(item && typeof item === 'object' ? item.id : item); }
function localSharedList(key) {
  try { const items = JSON.parse(localStorage.getItem(FAMILY_SHARED_LISTS[key]) || '[]'); return Array.isArray(items) ? items : []; } catch (e) { return []; }
}
// 回跟 items 一樣長的一排圈代號。沒記過的：清單已經在記了＝剛加的，算現在這一圈；從來沒記過＝舊版留下來的，認不出。
// sending：要送出的那份每一筆都記過了，還查不到的就是送的路上才刪掉的，不算這一圈的。
function sharedCircles(box, key, items, sending) {
  const marks = (box.circle[key] || []).slice(), fresh = box.circle[key] && !sending ? famGroupId() : '';
  return items.map(item => {
    const at = marks.findIndex(mark => mark[0] === sharedItemId(item));
    return at < 0 ? fresh : marks.splice(at, 1)[0][1];
  });
}
function setSharedCircles(box, key, items, circles) { box.circle[key] = items.map((item, i) => [sharedItemId(item), circles[i] || '']); }
function ownSharedItems(box, key, items) {
  const circles = sharedCircles(box, key, items, true);
  return items.filter((item, i) => circles[i] === famGroupId());
}
// 要改清單之前先叫：舊版留下來的這時候記成認不出，之後多出來的才知道是剛加的。
// text＝剛發的那則動態：每天的吃藥打勾是同一句話，要明講是新的這句，不能認成舊圈那句。
function noteSharedItems(key, text) {
  if (isDeveloperBypassAllowed()) return;
  const box = readSyncOutbox();
  if (!box.circle[key]) setSharedCircles(box, key, localSharedList(key), []);
  if (text !== undefined) box.circle[key].unshift([sharedItemId(text), famGroupId()]);
  writeSyncOutbox(box);
}
function familyBaseKey(key, group) { return key + '|' + group; }
function syncPush(key, value) {
  if (isDeveloperBypassAllowed()) return;
  if (FAMILY_SYNC_RETIRED.has(key) || _familyNotStored.has(key)) return;
  try {
    const box = readSyncOutbox();
    const waiting = box.family[key];
    const previous = _syncPushLastSent.get(key);
    const shared = !!FAMILY_SHARED_LISTS[key];
    if (shared) setSharedCircles(box, key, value, sharedCircles(box, key, value));
    if (!waiting && previous && previous.body === familySaveBody(key, shared ? ownSharedItems(box, key, value) : value) && Date.now() - previous.at < 30000) return;
    box.family[key] = { value, at: Date.now(), rev: nextSyncRev(), missed: !!(waiting && waiting.missed), group: famGroupId() };
    writeSyncOutbox(box);
    if (_syncPushTimers.has(key)) clearTimeout(_syncPushTimers.get(key));
    _syncPushTimers.set(key, setTimeout(() => { _syncPushTimers.delete(key); void sendFamilyKey(key); }, 350));
  } catch (e) {}
}
// 15 秒上限：不設的話，網路斷在半路會讓後面的同步一直排隊。從真的要送出才計時，前面可能在等他按同意。
async function familyStatePost(owner, makeBody) {
  const headers = await muneaAuthHeaders({ 'Content-Type': 'application/json' });
  if (String(currentAuthUserId() || '') !== owner) return { status: 0 };   // 等的時候換了人：不能用別人的身分送
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 15000);
  try {
    if (brainRequestWouldBeRejected('/family/state', headers)) return { status: 0 };
    const response = await fetch(brainURL('/family/state'), { method: 'POST', headers, body: makeBody(), signal: ctrl.signal });
    const data = await response.json().catch(() => null);
    return { status: response.status, ok: response.ok && !!data && data.ok !== false, data };
  } finally { clearTimeout(to); }
}
async function postFamilyKey(key, item, owner) {
  try {
    let scope = '', body = '';
    const response = await familyStatePost(owner, () => {
      if (!meantForThisCircle(key, item)) throw new Error('circle_changed');   // 等著送的時候換了圈
      scope = familyScope();
      body = familySaveBody(key, FAMILY_SHARED_LISTS[key] ? ownSharedItems(readSyncOutbox(), key, item.value) : item.value);
      return body;
    });
    if (!response.status) return { status: 0 };
    // 主機不收的鑰匙回的是「200＋ok:false」：不可以當成送成功
    const ok = response.ok && !!response.data && response.data.ok === true;
    if (!ok) noteFamilySyncRejected(key, response.status);
    return { ok, status: response.status, scope, body, error: response.data && response.data.error };
  } catch (e) { return { status: 0 }; }
}
// 主機說「這個家人圈／這個人不是你的」：手機記的編號舊了。重新對帳一次、換成正確的再送；六小時內不重複對。
// expired：主機說的是「你已經不在那一圈了」（被移出、跨家庭資格過期），還沒送到的動態是說給原本那一圈聽的，不帶過去。
function rebindFamilyScope(expired) {
  if (_familyRebind) return _familyRebind;
  if (Date.now() - _familyRebindAt < FAMILY_REBIND_INTERVAL_MS) return Promise.resolve(false);
  _familyRebindAt = Date.now();
  const run = Promise.resolve(syncAccountBootstrap('create', { reason: 'family_scope_rejected', force: true }))
    .then(result => { const ok = !!(result && result.ok); if (ok && expired) forgetSharedFamilyChanges(); return ok; }).catch(() => false);
  _familyRebind = run;
  run.then(() => { if (_familyRebind === run) _familyRebind = null; });
  return run;
}
async function sendFamilyKey(key, merged) {
  if (_familySending.has(key)) return;   // 正在送的那趟結束時會自己看有沒有更新的
  _familySending.add(key);
  let next = '';
  try { next = await sendFamilyKeyOnce(key, merged); } catch (e) {} finally { _familySending.delete(key); }
  if (next === 'again') return sendFamilyKey(key);
  if (next === 'pull') void syncPullAll({ force: true });
}
async function sendFamilyKeyOnce(key, merged) {
  const owner = syncOutboxOwner();
  const item = readSyncOutbox().family[key];
  if (!item) return '';
  // 共用清單曾經沒送到、或不是剛剛才看過這一圈的：這段時間家人可能也改了，直接送會把他們的蓋掉。
  // 先拉回來合併，拉完會補送（flushFamilyOutbox）。
  const seen = !!_familySeen && _familySeen.group === famGroupId() && Date.now() - _familySeen.at < FAMILY_SEEN_FRESH_MS;
  if (FAMILY_SHARED_LISTS[key] && !merged && (item.missed || !seen)) return 'pull';
  let sent = await postFamilyKey(key, item, owner);
  const expired = sent.error === 'family_access_expired';
  if ((sent.status === 403 || expired || sent.error === 'vitals_person_not_allowed') && (sent.scope !== familyScope() || await rebindFamilyScope(expired))) {
    if (!FAMILY_SHARED_LISTS[key]) sent = await postFamilyKey(key, item, owner);
    else {
      const box = readSyncOutbox();
      if (box.owner === owner && box.family[key]) { box.family[key].missed = true; writeSyncOutbox(box); }
      return 'pull';   // 換了家人圈，那邊的清單不一樣：一樣先拉回來合併
    }
  }
  const box = readSyncOutbox();
  if (box.owner !== owner) return '';
  const latest = box.family[key];
  const newer = !!latest && latest.rev !== item.rev;   // 送的時候他又改了
  if (sent.ok) {
    _syncPushLastSent.set(key, { body: sent.body, at: Date.now() });
    _familyPushedAt.set(key, Date.now());
    if (FAMILY_SHARED_LISTS[key]) box.base[familyBaseKey(key, item.group)] = JSON.parse(sent.body).value;
    if (newer) latest.missed = false; else delete box.family[key];
  } else if (sent.error === 'key_not_allowed') {
    _familyNotStored.add(key);
    delete box.family[key];
  } else if (latest) {
    latest.missed = true;
    if (sent.status && !newer) holdSyncItem(latest);
  }
  writeSyncOutbox(box);
  return newer && !_familyNotStored.has(key) ? 'again' : '';
}
// 拉取成功＝連得上：把還沒送到的補送出去
function flushFamilyOutbox() {
  const waiting = readSyncOutbox().family;
  Object.keys(waiting).forEach(key => {
    if (_syncPushTimers.has(key) || (waiting[key].holdUntil || 0) > Date.now()) return;
    void sendFamilyKey(key, true);
  });
}
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const asObject = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);
// 三方合併：base＝上次一致的那份、mine＝手機、theirs＝雲端。手機動過的以手機為準，沒動過的照雲端。
function mergeFamilyFeed(base, mine, theirs) {
  const take = (bag, text) => { const at = bag.indexOf(text); if (at < 0) return false; bag.splice(at, 1); return true; };
  const dropped = base.slice(), known = base.slice();
  const added = mine.filter(text => !take(dropped, text));     // 剩在 dropped 的＝手機上移除的
  const arrived = theirs.filter(text => !take(known, text));
  const kept = theirs.filter(text => !take(dropped, text));
  return added.filter(text => !take(arrived, text)).concat(kept).slice(0, 3);   // 其實已經送到的不要變兩則
}
function mergeActivityFields(base, mine, theirs) {
  const out = Object.assign({}, theirs);
  new Set(Object.keys(base).concat(Object.keys(mine))).forEach(field => {
    if (sameJson(base[field], mine[field])) return;
    // 投票、出席、答題是「每個人一格」：只帶自己改的那格，不蓋掉家人剛投的
    if (asObject(mine[field]) && asObject(out[field])) out[field] = mergeActivityFields(asObject(base[field]) || {}, mine[field], out[field]);
    else if (mine[field] === undefined) delete out[field];
    else out[field] = mine[field];
  });
  return out;
}
function mergeActivities(base, mine, theirs) {
  const index = list => new Map(list.filter(Boolean).map(act => [String(act.id), act]));
  const was = index(base), own = index(mine), cloud = index(theirs);
  const kept = theirs.filter(act => act && (own.has(String(act.id)) || !was.has(String(act.id))))   // 手機上刪掉的不要復活
    .map(act => (own.has(String(act.id)) ? mergeActivityFields(was.get(String(act.id)) || {}, own.get(String(act.id)), act) : act));
  const added = mine.filter(act => act && !cloud.has(String(act.id)) && !was.has(String(act.id)));   // 上次有、現在雲端沒有＝家人刪了
  return kept.concat(added);
}
function applyFamilyState(state, startedAt) {
  noteOthersInCircle();
  const box = readSyncOutbox();
  const before = JSON.stringify(box);
  const save = (name, value) => { try { localStorage.setItem(name, JSON.stringify(value)); } catch (e) {} };
  const has = key => state[key] !== undefined && state[key] !== null;
  const outdated = key => (_familyPushedAt.get(key) || 0) >= startedAt;
  Object.keys(FAMILY_SHARED_LISTS).forEach(key => {
    if (outdated(key)) return;
    const waiting = box.family[key];
    if (!waiting && !has(key)) return;
    const list = value => (Array.isArray(value) ? value : []);
    const merge = key === 'familyFeed' ? mergeFamilyFeed : mergeActivities;
    const theirs = list(state[key]);
    const group = famGroupId(), baseKey = familyBaseKey(key, group);
    const here = waiting ? list(waiting.value) : localSharedList(key);
    const circles = sharedCircles(box, key, here);
    // 認不出的，主機這一圈有就是這一圈的。活動有編號，編號一樣就是同一個；動態只有內容，記著是別圈的不動它。
    const left = theirs.map(sharedItemId);
    here.forEach((item, i) => {
      const at = circles[i] === group || !circles[i] || key === 'activities' ? left.indexOf(sharedItemId(item)) : -1;
      if (at >= 0) { left.splice(at, 1); circles[i] = group; }
    });
    // 雲端連這一格都還沒有（剛換到正確的家人圈）：沒有「家人刪掉的」這回事，手機上的全部留著
    const merged = waiting ? merge(has(key) ? list(box.base[baseKey]) : [], here.filter((item, i) => circles[i] === group), theirs) : theirs;
    const next = merged.concat(here.filter((item, i) => circles[i] !== group));   // 不是這一圈的留在手機
    setSharedCircles(box, key, next, merged.map(() => group).concat(circles.filter(circle => circle !== group)));
    save(FAMILY_SHARED_LISTS[key], next);
    box.base[baseKey] = theirs;
    if (!waiting) return;
    if (sameJson(merged, theirs)) delete box.family[key];
    else if (!sameJson(next, waiting.value)) { waiting.value = next; waiting.rev = nextSyncRev(); }
  });
  if (has('routine') && !box.family.routine && !outdated('routine')) save('munea.routine', state.routine);
  if (has('vitals') && asObject(state.vitals)) {
    const me = muneaCloudPersonId();
    const waiting = box.family.vitals;
    const mine = waiting && Object.values(waiting.value || {})[0];
    const cloudLog = asObject(state.vitals[me] && state.vitals[me].log) || {};
    save('munea.famVitals', mine ? Object.assign({}, state.vitals, { [me]: mine }) : state.vitals);
    // 手機上有還沒送到（或剛剛才送到）的：雲端只用來補手機沒有的日子，不蓋手機上的數字
    let local = {};
    try { local = ((mine || outdated('vitals')) && JSON.parse(localStorage.getItem('munea.healthLog') || '{}')) || {}; } catch (e) {}
    const days = Object.keys(cloudLog).map(date => Object.assign({ date }, cloudLog[date] || {}, local[date] || {}));
    if (days.length) {
      const log = mergeHealthHistory(days, false);
      if (mine && Object.keys(log).length) mine.log = log;
    }
  }
  if (state.wallet && typeof state.wallet.used === 'number' && !box.family.wallet && !outdated('wallet')) {
    POINTS.used = state.wallet.used;
    try { localStorage.setItem('munea.ptsBought', String(state.wallet.bought || 0)); } catch (e) {}
  }
  if (JSON.stringify(box) !== before) writeSyncOutbox(box);
}
function syncPullAll(options) {
  if (isDeveloperBypassAllowed()) return;
  const opts = options || {};
  const minIntervalMs = Number.isFinite(opts.minIntervalMs) ? opts.minIntervalMs : 30000;
  if (!opts.force && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (_syncPullPromise) return _syncPullPromise;
  if (!opts.force && Date.now() - _syncPullCompletedAt < minIntervalMs) return Promise.resolve();
  _syncPullPromise = (async () => {
   const owner = syncOutboxOwner();
   let familyOk = false;
   try {
    let group = '';
    const load = () => familyStatePost(owner, () => { group = famGroupId(); return JSON.stringify({ action: 'load', familyGroupId: group }); });
    let startedAt = Date.now();
    let r = await load();
    // 被移出健康圈、跨家庭資格過期時主機回「200＋family_access_expired」，跟 403 是同一回事
    const expired = !!r.data && r.data.error === 'family_access_expired';
    if ((r.status === 403 || expired) && await rebindFamilyScope(expired)) { startedAt = Date.now(); r = await load(); }
    if (r.ok && group !== famGroupId()) { startedAt = Date.now(); r = await load(); }   // 拉到一半換了圈：剛剛那份是舊圈的
    familyOk = !!r.ok && syncOutboxOwner() === owner && group === famGroupId();
    if (familyOk && asObject(r.data && r.data.state)) { applyFamilyState(r.data.state, startedAt); _familySeen = { group, at: startedAt }; }
   } catch (e) {}
   try {
    if (syncOutboxOwner() !== owner || !isLoggedIn()) return;   // 拉到一半換了人：不能把前一位的資料寫進來
    // 藥和回診是自己的，家人狀態拉不到也要照樣同步；換手機、另一支手機改過的從這裡來
    void refreshRoutineRemindersFromBackend({ minIntervalMs: 5 * 60 * 1000 });
    try { await refreshFamilyRelayMembers(); } catch (e) {}
    if (typeof updateMedCount === 'function') updateMedCount();
    if (typeof renderPoints === 'function') renderPoints();
    if (typeof renderVisitRow === 'function') try { renderVisitRow(); } catch (e) {}
    renderFamilyFeed();
    renderHomeGreeting();
    if (familyOk) flushFamilyOutbox();
   } catch (e) {
   } finally {
     _syncPullCompletedAt = Date.now();
     _syncPullPromise = null;
   }
  })();
  return _syncPullPromise;
}
function configureMedicationService() {
  if (!window.MuneaMedication) return Promise.resolve([]);
  const scope = isLoggedIn() ? muneaCloudPersonId() : 'guest';
  return window.MuneaMedication.configure({
    scope,
    meds: loadMeds,
    post: body => brainPost('/medication-doses', body),
  }).catch(() => []);
}
let _lastMedFeed = { key: '', at: 0, lines: {} };   // lines：這次開著 App 時，每一餐發給家人的那一句（收回時才找得到是哪一則）
function handleMedicationChange(event) {
  const dose = event && event.detail ? event.detail : {};
  const background = ['cloud-refresh', 'configured', 'schedule', 'legacy-import', 'missed-reconciliation'].includes(dose.source);
  showDoseOnHome(background ? '' : dose.status === 'taken' ? 'taken' : 'undone', dose);
  if (typeof window.__muneaRefreshMedicationUi === 'function') window.__muneaRefreshMedicationUi();
  // 家人頁那一格的「今天的藥 2／3」：自己打勾或取消時補推一次（雲端拉回、排程、匯入不算他自己動的，不推）
  if (isLoggedIn() && !['cloud-refresh', 'configured', 'schedule', 'legacy-import'].includes(dose.source)) {
    let log = {};
    try { log = JSON.parse(localStorage.getItem('munea.healthLog') || '{}') || {}; } catch (e) {}
    pushOwnHealthLog(log, { skipSafety: true });
  }
  // 收回了：這一餐一筆都不剩，剛剛發給家人的「已記錄早餐服藥」也要拿掉，不能讓家人以為吃了
  const feedKey = (dose.date || '') + '|' + (dose.slot || '');
  if (!background && dose.status === 'scheduled' && _lastMedFeed.lines[feedKey]
    && !window.MuneaMedication.dayEvents(loadMeds(), dose.date).some(event => event.slot === dose.slot && event.status === 'taken')) {
    removeFamilyFeedItem(loadFeed().indexOf(_lastMedFeed.lines[feedKey]), true);
    delete _lastMedFeed.lines[feedKey];
    if (_lastMedFeed.key === feedKey) _lastMedFeed.key = '';
  }
  if (dose.status !== 'taken' || ['cloud-refresh', 'configured', 'schedule', 'legacy-import'].includes(dose.source)) return;
  trackProductEvent('routine_reminder_completed', {
    reminderType: 'medication',
    doseKey: dose.doseKey || '',
    source: dose.source || 'app',
  });
  // 家庭圈只分享服藥時段，不分享藥名，兼顧照護與用藥隱私。同一餐好幾種藥一起打勾，只說一次。
  if (['notification', 'voice'].includes(dose.source) && _lastMedFeed.key === feedKey && Date.now() - _lastMedFeed.at < 5000) return;
  if (dose.source === 'status' && _lastMedFeed.lines[feedKey]) return;   // 「今天的藥」是一種一種按的
  _lastMedFeed.key = feedKey;
  _lastMedFeed.at = Date.now();
  _lastMedFeed.lines[feedKey] = pushFamilyFeed('<b>' + myFeedName() + '</b>已記錄' + (dose.slot ? medSlotLabel(dose.slot) : '這次') + '服藥，' + cname() + '有看著');
}
// 真的連續按下「吃了」幾天（Edward 2026-08-02 送審前抓到）。
//
// 這格本來是無條件顯示、天數用「今天幾號減一」湊出來的——8/3 就說你連續 2 天準時吃藥。
// 剛下載的人連一顆藥都還沒設，第一次打開就被稱讚吃藥很規律，那是憑空捏造。
// 現在從今天往回數真的打勾紀錄；今天還沒吃不算中斷（早上打開 App 很正常）。
function realMedStreak() {
  try {
    const meds = JSON.parse(localStorage.getItem('munea.meds') || '[]');
    if (!Array.isArray(meds) || !meds.length) return 0;   // 藥都還沒設，沒有規律可言
    const dayHasDose = (d) => {
      try {
        const done = JSON.parse(localStorage.getItem('munea.medDone.' + isoOf(d)) || '{}');
        return !!done && Object.keys(done).some(k => done[k]);
      } catch (e) { return false; }
    };
    const cursor = new Date();
    if (!dayHasDose(cursor)) cursor.setDate(cursor.getDate() - 1);   // 今天還沒吃≠斷了
    let streak = 0;
    for (let i = 0; i < 60 && dayHasDose(cursor); i += 1) { streak += 1; cursor.setDate(cursor.getDate() - 1); }
    return streak;
  } catch (e) { return 0; }
}
function streakLine(n) {
  if (n >= 10) {
    return muneaT(
      'home.care.medicationStreakLong',
      'You took your medication on time {days} days this month. Great consistency—keep it up.',
      { days: n },
    );
  }
  if (n >= 3) {
    return muneaT(
      'home.care.medicationStreakMedium',
      'You took your medication on time {days} days this month. Your routine is taking shape.',
      { days: n },
    );
  }
  return muneaT(
    'home.care.medicationStreakStart',
    'You started tracking your medication. That is a good start.',
  );
}
function plain(s) { return String(s == null ? '' : s).replace(/<[^>]+>/g, ''); }
// 家人動態（2026-12-19 從首頁「幫你留意」搬到家人頁「家庭活動」下面）：最新的在上，最多三則。
// 動態牆是空的就整張收起來，不編一則家人的消息給他看（Edward 2026-08-02）。
// 蘋果 UGC 審核要求（7/9）：每一則都能「移除這則／檢舉」。原文一律過守門才顯示（Edward 2026-07-15 事故），
// 被擋下的那則不顯示，但位置（data-remove／data-report 的編號）照原陣列，不會刪錯別則。
function renderFamilyFeed() {
  const card = $('#famFeedCard'), body = $('#famFeedBody');
  if (!card || !body) return;
  const rows = loadFeed()
    .map((raw, idx) => ({ idx, text: muneaSafeDisplayText(plain(raw), '') }))
    .filter(row => row.text);
  card.hidden = !rows.length;
  const remove = muneaEscapeHtml(muneaT('home.care.remove', '移除這則')), report = muneaEscapeHtml(muneaT('home.care.report', '檢舉'));
  body.innerHTML = rows.map(row => '<div class="feed-item"><p>' + muneaEscapeHtml(row.text) + '</p>' +
    '<div class="feed-acts"><button type="button" data-remove="' + row.idx + '">' + remove + '</button>' +
    '<button type="button" data-report="' + row.idx + '">' + report + '</button></div></div>').join('');
}
function loadFeed() {
  try { const a = JSON.parse(localStorage.getItem('munea.familyFeed2')) || []; return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function pushFamilyFeed(text) {
  noteSharedItems('familyFeed', text);
  const a = loadFeed();
  a.unshift(text);
  while (a.length > 3) a.pop();
  try { localStorage.setItem('munea.familyFeed2', JSON.stringify(a)); } catch (e) {}
  syncPush('familyFeed', a);
  renderFamilyFeed();
  return text;
}
// 蘋果 UGC 審核要求（7/9）：家人動態/傳話/塗鴉要能「移除」「檢舉」——都是真動作，不是假成功
function removeFamilyFeedItem(idx, quiet) {
  const a = loadFeed();
  if (idx < 0 || idx >= a.length) return;
  a.splice(idx, 1);
  try { localStorage.setItem('munea.familyFeed2', JSON.stringify(a)); } catch (e) {}
  syncPush('familyFeed', a);
  renderFamilyFeed();
  if (!quiet) toast(muneaT('notification.removedToast', "已經移除這則了"));
}
const _feedReporting = new Set();
async function reportFamilyFeedItem(idx, button) {
  const raw = loadFeed()[idx];
  if (raw === undefined || _feedReporting.has(raw)) return;
  const content = plain(raw), owner = syncOutboxOwner();
  _feedReporting.add(raw);
  setBtnBusy(button, muneaT('common.sending', '傳送中…'));
  // 真的送進引擎既有的意見收件箱（會叮 #munea-營運、進 /admin/feedback 清單），主機收下才說收到（2026-12-24）
  const sent = await brainPost('/feedback', { type: 'bug', category: '檢舉動態', text: '【檢舉家人動態】' + content, appVersion: (window.MuneaVersion && window.MuneaVersion.current) || '', plan: (window.MMPLAN && window.MMPLAN.get()) || '' });
  clearBtnBusy(button);
  _feedReporting.delete(raw);
  if (syncOutboxOwner() !== owner) return;   // 等的時候換了人：前一位的動態不寫進下一位的手機紀錄
  if (!(sent && sent.ok)) { toast(feedbackNotSentText()); return; }   // 沒送到：這則留著，才能再檢舉一次；不想看到可以先移除
  try {
    const log = JSON.parse(localStorage.getItem('munea.feedReported') || '[]');
    log.unshift({ text: content, at: Date.now() });
    localStorage.setItem('munea.feedReported', JSON.stringify(log.slice(0, 50)));
  } catch (e) {}
  const a = loadFeed(), at = a.indexOf(raw);   // 等的時候動態可能換過位置，照內容找，不照編號
  if (at >= 0) {
    a.splice(at, 1);
    try { localStorage.setItem('munea.familyFeed2', JSON.stringify(a)); } catch (e) {}
    syncPush('familyFeed', a);
    renderFamilyFeed();
  }
  toast(muneaT('notification.reportedToast', "已收到，我們會處理；這則也先收起來了"));
}
function feedbackNotSentText() {
  return isLoggedIn() ? muneaT('common.cloudRetryToast', '現在連不上雲端，等網路好一點再試一次。') : muneaT('notification.signInRequired', '請先登入，或稍後再試一次。');
}

function toast(text, duration = 2600) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => t.classList.remove('show'), duration);
}
window.__muneaToast = toast;   // 給非模組的獨立小程式（如 notify.js 的場景化通知說明）借用同一顆提示條，不要各寫一份

// 版本顯示 + 「版本更新」彈窗（讀 window.MuneaVersion 這個單一真相）
function applyAppVersion() {
  const V = window.MuneaVersion; if (!V) return;
  const n = document.getElementById('verRowNum'); if (n) n.textContent = V.current;
  const subtitle = document.getElementById('versionSubtitle');
  if (subtitle) subtitle.textContent = muneaT(
    'settings.versionReleaseNotes',
    '版本 {version} · 看更新內容',
    { version: V.current },
  );
}
function openVersionSheet() {
  const V = window.MuneaVersion || { current: '—', channel: '', changelog: [] };
  const cur = document.getElementById('verCurrent'); if (cur) cur.textContent = V.current;
  const ch = document.getElementById('verChannel'); if (ch) ch.textContent = V.channel || '';
  const list = document.getElementById('changelogList');
  if (list) {
    // 只列這一版的內容（外語版本來就是這樣）。整份紀錄是給開發用的：裡面有內部用語，
    // 舊版的收費說明也跟現在不一樣，不能拿給使用者看。
    list.innerHTML = (V.changelog || []).slice(0, 1).map(rel =>
      '<div class="cl-rel"><div class="cl-head"><b>v' + rel.version + '</b>' +
      (rel.title ? '<span class="cl-title">' + rel.title + '</span>' : '') +
      '<span class="cl-date">' + (rel.date || '') + '</span></div><ul>' +
      (rel.items || []).map(i => '<li>' + i + '</li>').join('') + '</ul></div>'
    ).join('');
  }
  const m = document.getElementById('versionSheet'); if (m) m.classList.add('show');
  localizeCanonicalLegacyPanels();
}

// ===== 健康頁：分層排版（今日總結＋想提醒你＋都很穩）· 對應「健康照護-數據告警AI提醒-設計」=====
// [ENGINE] 正式版：值/燈號由守護腦判定＋真 Apple 健康帶入；read 由管家腦生成。
const METRIC_ICON = {
  bp:     '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/><path d="M3.2 12H9l.5-1 2 4.5 2-7 1.5 3.5h5.3"/>',
  hr:     '<path d="M3 12h4l2-6 4 12 2-6h6"/>',
  spo2:   '<path d="M12 3s6 6 6 11a6 6 0 0 1-12 0c0-5 6-11 6-11z"/>',
  steady: '<path d="M13 4a2 2 0 1 0 0 0M8 21l2-6 3 2 1 4M14 11l-3-2-3 2-2 4M15 13l3 1"/>',
  sleep:  '<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/>',
  act:    '<path d="M4 16v-2.4c0-2.1-1-3.1-1-5.6 0-2.7 1.5-6 4.5-6C9.4 2 10 3.8 10 5.5c0 3.1-2 5.7-2 8.7V16a2 2 0 1 1-4 0Z"/><path d="M20 20v-2.4c0-2.1 1-3.1 1-5.6 0-2.7-1.5-6-4.5-6C14.6 6 14 7.8 14 9.5c0 3.1 2 5.7 2 8.7V20a2 2 0 1 0 4 0Z"/>',
  med:    '<path d="M10.5 20.5 3.5 13.5a5 5 0 0 1 7-7l7 7a5 5 0 0 1-7 7z"/><path d="M8.5 8.5l7 7"/>',
};
const HEALTH_METRICS = {
  bp:     { name: () => muneaT('health.bloodPressure', '血壓'), val: () => '128', unit: () => '/82', status: 'ok',   read: () => muneaT('demo.status.readBp', '這週血壓都很穩，維持得很好。'), trend: [126,130,128,124,128,127,128] },
  hr:     { name: () => muneaT('health.heartRate', '心率'), val: () => '72',  unit: () => ' ' + muneaT('health.unit.times', '次'), status: 'ok',   read: () => muneaT('demo.status.readHr', '心跳平穩，沒有不規則的狀況。'), trend: [70,72,71,73,72,70,72] },
  spo2:   { name: () => muneaT('health.bloodOxygen', '血氧'), val: () => '97',  unit: () => '%',   status: 'ok',   read: () => muneaT('demo.status.readSpo2', '血氧很足，呼吸順順的。'), trend: [97,98,97,96,97,97,97] },
  steady: { name: () => muneaT('health.walkSteadiness', '走路穩定度'), val: () => muneaT('health.low', '偏低'), unit: () => '', status: 'warn', read: () => muneaT('demo.status.readSteady', '這週走路穩定度有點降，走慢些、扶著點。要不要我提醒家人多留意？'), trend: [3,3,2,2,2,2,2] },
  sleep:  { name: () => muneaT('health.sleep', '睡眠'), val: () => '7.5', unit: () => ' ' + muneaT('health.unit.hours', '時'), status: 'ok',   read: () => muneaT('demo.status.readSleep', '睡得不錯，這週平均 7.4 小時。'), trend: [7.2,7.5,6.8,7.6,7.4,7.5,7.5] },
  act:    { name: () => muneaT('health.activity', '活動'), val: () => '20',  unit: () => ' ' + muneaT('health.unit.minutes', '分'), status: 'ok',   read: () => muneaT('demo.status.readAct', '今天有出門走走，很好；回來記得喝口水。'), trend: [12,18,9,20,15,22,20] },
  med:    { name: () => muneaT('medication.title', '用藥'), val: () => '2',   unit: () => '/3',  status: 'warn', read: () => muneaT('demo.status.readMed', '今天還剩 1 次沒吃，到時間我會叫你。'), trend: [1,1,1,0,1,1,1] },
};
const METRIC_ORDER = ['bp', 'hr', 'spo2', 'steady', 'sleep', 'act', 'med'];
const STATUS_WORD = { ok: () => muneaT('health.statusSteady', '穩'), warn: () => muneaT('health.attention', '注意'), alert: () => muneaT('health.statusCareful', '要小心') };
function metricSvg(key) { return '<svg class="ic" viewBox="0 0 24 24">' + (METRIC_ICON[key] || '') + '</svg>'; }
function renderHealthDashboard() {
  const dots = document.getElementById('heroDots'), focus = document.getElementById('focusList'), calm = document.getElementById('calmStrip');
  if (!dots || !focus || !calm) return;
  const warns = METRIC_ORDER.filter(k => HEALTH_METRICS[k].status !== 'ok');
  const oks = METRIC_ORDER.filter(k => HEALTH_METRICS[k].status === 'ok');
  // 寧寧的話隨時段變（招牌記憶點：像記得你的時間）
  const head = document.getElementById('thHead'), sub = document.getElementById('thSub');
  if (head && sub) {
    const h = new Date().getHours();
    const part = h < 11 ? muneaT('health.dashMorning', '早安，昨晚睡得不錯。') : h < 17 ? muneaT('health.dashAfternoon', '午後了，記得起來走走。') : muneaT('health.dashEvening', '今天辛苦了，早點歇著。');
    if (!warns.length) { head.textContent = muneaT('health.dashAllGoodTitle', '今天一切都好'); sub.textContent = muneaT('health.dashAllGoodSub', '{part}每一項我都看著，放心。', { part }); }
    else { head.textContent = muneaT('health.dashSteadyTitle', '今天大致都穩'); sub.textContent = muneaT('health.dashWatchSub', '{part}有 {count} 件事我幫你盯著。', { part, count: warns.length }); }
  }
  // HERO 燈號：短橫條（綠=穩會呼吸、珊瑚=注意恆亮）
  dots.innerHTML = METRIC_ORDER.map(k => '<i class="' + HEALTH_METRICS[k].status + '"></i>').join('');
  // 想請你留意：大卡
  focus.innerHTML = warns.map(k => {
    const m = HEALTH_METRICS[k];
    return '<button class="focus-card ' + m.status + '" type="button" data-metric="' + k + '">' +
      '<span class="fc-ico">' + metricSvg(k) + '</span>' +
      '<div class="fc-body"><div class="fc-top"><b>' + m.name() + '</b><span class="fc-val">' + m.val() + '<small>' + m.unit() + '</small></span></div>' +
      '<div class="fc-read">' + m.read() + '</div></div>' +
      '<span class="fc-chev"><svg class="ic" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></span></button>';
  }).join('');
  // 其他都很穩：安靜清單列
  calm.innerHTML = oks.map(k => {
    const m = HEALTH_METRICS[k];
    return '<button class="calm-row" type="button" data-metric="' + k + '">' +
      '<span class="cr-ico">' + metricSvg(k) + '</span>' +
      '<span class="cr-name">' + m.name() + '</span>' +
      '<span class="cr-val">' + m.val() + '<small>' + m.unit() + '</small></span>' +
      '<span class="cr-dot"></span></button>';
  }).join('');
}
function renderMetricDetail(key) {
  const box = document.getElementById('metricDetail');
  if (!box) return;
  document.querySelectorAll('#status [data-metric]').forEach(t => t.classList.toggle('open', t.dataset.metric === key));
  if (box.dataset.open === key) { box.hidden = true; box.dataset.open = ''; document.querySelectorAll('#status [data-metric]').forEach(t => t.classList.remove('open')); return; }
  const m = HEALTH_METRICS[key];
  if (!m) { box.hidden = true; return; }
  const max = Math.max(...m.trend), min = Math.min(...m.trend);
  const bars = m.trend.map((v, i) => {
    const h = max === min ? 60 : 22 + Math.round((v - min) / (max - min) * 58);
    return `<i style="height:${h}%" class="${i === m.trend.length - 1 ? 'now' : ''}"></i>`;
  }).join('');
  const days = [muneaT('mood.weekdayShortMon', '一'), muneaT('mood.weekdayShortTue', '二'), muneaT('mood.weekdayShortWed', '三'), muneaT('mood.weekdayShortThu', '四'), muneaT('mood.weekdayShortFri', '五'), muneaT('mood.weekdayShortSat', '六'), muneaT('mood.weekdayShortSun', '日')];
  box.innerHTML =
    `<div class="md-head"><b>${muneaT('health.metricWeekTitle', '{name} · 這週', { name: m.name() })}</b><span class="md-status ${m.status}">${STATUS_WORD[m.status]()}</span></div>` +
    `<div class="md-chart">${bars}</div>` +
    `<div class="md-days">${days.map(d => '<span>' + d + '</span>').join('')}</div>` +
    `<div class="md-read"><span class="md-face"><img src="${(templateFor().thumbAsset) || 'avatars/ningning-face.webp'}" alt=""></span><span>${m.read()}</span></div>`;
  box.hidden = false; box.dataset.open = key;
  try { box.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
}
function initHealthDashboard() {
  renderHealthDashboard();
  const status = document.getElementById('status');
  if (status) status.addEventListener('click', e => {
    const el = e.target.closest('.focus-card[data-metric], .calm-row[data-metric]');
    if (el) renderMetricDetail(el.dataset.metric);
  });
}

// [ENGINE] 原型用瀏覽器內建語音；正式版換中文（台灣）/英文語音接點
function cname() {
  try {
    // 使用者沒自己取過名字時，一律現查當下語言的預設名——不能用開頁那一刻存下來的。
    // 2026-08-01：companionDisplayName 是在載入時就定住的，那一刻語言檔往往還沒讀完，
    // 於是英文／西班牙文使用者會看到中文的「寧寧」夾在句子中間
    // （例：「Your family says they'll visit this weekend. 寧寧 saved the message for you.」）。
    // 自己取過名字的人不受影響——那是他選的字，不該被語言蓋掉。
    if (!companionNameTouched) {
      const live = String((CompanionProfile.templateFor(currentAvatarId) || {}).defaultName || '').trim();
      if (live) return live;
    }
    return (companionDisplayName || muneaT('companion.nening.name', '寧寧')).trim() || muneaT('companion.nening.name', '寧寧');
  } catch (e) { return muneaT('companion.nening.name', '寧寧'); }
}
function hint(text) {
  // 聊聊以外不出聲（只出文字提示，禁止在此接語音）（2026-07-03 Edward 拍板）：只顯示提示
  toast(text);
}
function speakChat(text) {
  // 寧寧只用她本人的聲音（真語音 playB64）。沒有真聲音時，絕不用系統的機械聲代打——
  // 改用一則輕量文字提示，不破壞「是寧寧在講話」的感覺。
  toast(text);
}

// 今天的計畫：打勾 → 寧寧鼓勵（不是賺幣，是被看見）
const CHEERS = {
  pill: () => muneaT('home.cheer.pill', '藥吃了，你真棒，我幫你記到存摺裡，家人也看得到。'),
  visit: () => muneaT('home.cheer.visit', '回診辛苦了，醫生說的我幫你記著，回家歇一下。'),
  event: () => muneaT('home.cheer.event', '這個約赴完了吧？跟喜歡的人吃頓飯最好了，回來跟我說說。'),
  walk: () => muneaT('home.cheer.walk', '出去走走最好了，回來記得喝口水。'),
};
// 首頁點了一張臉（index.html 的心情引擎已經記好、正在演）：小球飛到寧寧那裡時，她在卡片上回一句、心情色從她身上漫開
window.__muneaMoodRecorded = function (mood, info) {
  if (!info || !info.note) return;
  setTimeout(() => {
    _homeMoodReply = { i: info.i, text: info.note, day: _todayISO(), locale: muneaLocale() };
    $('#butlerCard')?.classList.remove('mood-on');
    renderCompanionGreeting(new Date(), 'mood');
  }, info.delay || 0);
};
window.__muneaPostMood = function (body) { return brainPost('/wellbeing/log', body || {}); };
window.__muneaPullMood = function (body) { return brainPost('/wellbeing/recent', body || { limit: 400 }); };
// 全部做完那一句一天只說一次：步數達標會自動打勾，不記日期的話每開一次 App 就再祝賀、再發一則家人動態
const TASKS_CELEBRATED_KEY = 'munea.tasksCelebrated';
function refreshTaskProgress() {
  const all = $$('#taskCard .task-item');
  const items = all.filter(i => i.style.display !== 'none');
  const done = items.filter(i => i.classList.contains('done')).length;
  all.forEach(i => i.classList.toggle('is-first', i === items[0]));
  const empty = $('#taskEmpty');
  if (empty) empty.hidden = items.length > 0;
  const tp = $('#taskProgress');
  if (tp) {
    const text = done + '／' + items.length, more = !tp.hidden && done > +(tp.dataset.done || 0);
    tp.hidden = !items.length;   // 沒有任務可數就不顯示 0／0
    tp.textContent = text;
    tp.dataset.done = String(done);
    if (more) popHomeNode(tp, 1.25);
    tp.classList.toggle('full', items.length > 0 && done === items.length);
  }
  // 至少兩件、全部做完才跟家人說（只有「出門走走」一件時，走到就好，不算「該做的都完成了」）
  if (items.length > 1 && done === items.length && localStorage.getItem(TASKS_CELEBRATED_KEY) !== _todayISO()) {
    try { localStorage.setItem(TASKS_CELEBRATED_KEY, _todayISO()); } catch (e) {}
    setTimeout(() => toast(muneaT('home.allTasksDoneToast', '今天{count}件都完成了，我跟家人說一聲', { count: items.length })), 250);
    if (typeof pushFamilyFeed === 'function') pushFamilyFeed('<b>' + myFeedName() + '</b>今天把該做的都完成了，給他一個讚');
  }
  const pillTask = document.querySelector('.task-item[data-task="pill"]');
  const pv = $('#statPillVal');
  const pdone = pillTask && pillTask.classList.contains('done');
  const medSummary = window.MuneaMedication ? window.MuneaMedication.daySummary(pillDateKey(), loadMeds()) : null;
  const medTaken = medSummary ? medSummary.taken : (pdone ? 3 : 2);
  const medExpected = medSummary ? medSummary.expected : 3;
  if (pv && pillTask) pv.innerHTML = medTaken + '<small>/' + medExpected + '</small>';
  const dots = document.querySelectorAll('#pillDots i');
  if (dots.length) dots.forEach((d2, i2) => d2.classList.toggle('f', i2 < medTaken));
  const hint = $('#statPillHint');
  if (hint) { const remaining = Math.max(0, medExpected - medTaken); hint.textContent = remaining ? muneaT('medication.remainingCount', '剩 {count} 次', { count: remaining }) : muneaT('medication.allTaken', '都吃了'); hint.className = 'st-trend ' + (remaining ? 'warn' : 'ok'); }
}

let _uncheckArm = null;
function toggleTask(item) {
  if (item.dataset.task === 'pill' && window.MuneaMedication) {
    if (item.classList.contains('just-done')) return;   // 剛打勾、還停在這一次：手抖多按一下，不能把下一次的也記成吃了
    if (item.classList.contains('done')) {
      // 防手抖：完成整天用藥後，第二次確認才取消最後一筆。
      if (_uncheckArm === item) {
        _uncheckArm = null;
        window.MuneaMedication.undoLast(loadMeds(), 'home-undo');
        toast(muneaT('medication.undoLastDose', '好，已取消最後一筆服藥紀錄。'));
      } else {
        _uncheckArm = item;
        toast(muneaT('medication.allDoneUndoHint', "今天的藥已完成，再按一次才會取消最後一筆。"));
        setTimeout(() => { if (_uncheckArm === item) _uncheckArm = null; }, 3000);
      }
      return;
    }
    window.MuneaMedication.markNext(loadMeds(), 'home');
    return;
  }
  // 看診任務：點開＝就診摘要，不是打勾（M1 PR-4c）。長輩按小勾勾很難按；
  // 「看完醫生了」要順手把口袋問題標記問過，那在摘要頁底部用大按鈕做。
  if (item.dataset.task === 'visit') {
    if (typeof openVisitSummary === 'function') openVisitSummary('daily-task');
    return;
  }
  if (item.classList.contains('done')) {
    // 防手抖：取消「已完成」要按兩次（第一次只提示、3 秒內再按才真的取消）
    if (_uncheckArm === item) {
      _uncheckArm = null;
      item.classList.remove('done');
      refreshTaskProgress();
      toast(muneaT('medication.cancelDoseToast', '好，先取消這筆，等等再完成也可以。'));
    } else {
      _uncheckArm = item;
      toast(muneaT('home.taskDoneUndoHint', "這件已經完成了，再按一次才會取消。"));
      setTimeout(() => { if (_uncheckArm === item) _uncheckArm = null; }, 3000);
    }
    return;
  }
  item.classList.add('done');
  refreshTaskProgress();
  hint(CHEERS[item.dataset.task] ? CHEERS[item.dataset.task]() : muneaT('home.taskCheerDefault', '做得很好。'));
}

// 心情圖譜 v2（六類）；之後接 /wellbeing/trend 真資料
const MOODS = {
  happy:  { label: () => muneaT('mood.happy', '開心'), bg: '#FBE7D2', fg: '#C25716', face: 'M9 10h.01M15 10h.01M8 14s1.5 2.5 4 2.5 4-2.5 4-2.5' },
  glad:   { label: () => muneaT('mood.glad', '愉快'), bg: '#F6ECD4', fg: '#9A6E14', face: 'M9 10h.01M15 10h.01M8.5 14.5s1.2 1.8 3.5 1.8 3.5-1.8 3.5-1.8' },
  calm:   { label: () => muneaT('mood.steady', '平穩'), bg: '#E8F2EE', fg: '#1E7169', face: 'M9 10h.01M15 10h.01M9 15h6' },
  tired:  { label: () => muneaT('mood.tired', '疲累'), bg: '#EEEFEA', fg: '#5F6A61', face: 'M9 10h.01M15 10h.01M9.5 15.5h5' },
  down:   { label: () => muneaT('mood.low', '低落'), bg: '#E4EBF3', fg: '#3F5F80', face: 'M9 10h.01M15 10h.01M8.5 15.5s1.2-1.8 3.5-1.8 3.5 1.8 3.5 1.8' },
  upset:  { label: () => muneaT('mood.upset', '煩躁'), bg: '#ECE1F0', fg: '#6E4488', face: 'M8.5 9.5l2 1M15.5 9.5l-2 1M8.5 15.5s1.2-1.5 3.5-1.5 3.5 1.5 3.5 1.5' },
  // 家人要看得到他點的完整六種，不是被歸納成三四類（Edward 2026-08-01）。
  // 「焦慮」以前根本沒有位置、被 || 'calm' 掃進「平穩」——他明明點了焦慮，家人看到一切安好。
  // 「生氣」以前併進「煩躁」——被惹毛跟悶著氣不是同一件事，想關心他的家人需要分得出來。
  anxious: { label: () => muneaT('mood.anxious', '焦慮'), bg: '#FAECD8', fg: '#985C15', face: 'M8.6 9.1l2 .9M15.4 9.1l-2 .9M9 11h.01M15 11h.01M9.2 15.6q1.4-1.2 2.8 0t2.8 0' },
  angry:  { label: () => muneaT('mood.angry', '生氣'), bg: '#F7DEDB', fg: '#B0392D', face: 'M8.4 8.9l2.2 1.2M15.6 8.9l-2.2 1.2M9.2 11.4h.01M14.8 11.4h.01M8.8 16.4c1.7-1.9 4.7-1.9 6.4 0' },
};
const MOOD_WEEK_DEMO = [
  { d: '五', mood: 'happy', chats: [{ m: 'happy', t: () => muneaT('demo.mood.fri', '聊到孫子回來，笑聲不斷') }] },
  { d: '六', mood: 'glad',  chats: [{ m: 'glad', t: () => muneaT('demo.mood.sat', '天氣好，去公園走了一圈回來心情不錯') }] },
  { d: '日', mood: 'calm',  chats: [{ m: 'calm', t: () => muneaT('demo.mood.sun', '平常的一天，聊了午餐吃什麼') }] },
  { d: '一', mood: 'down',  chats: [{ m: 'down', t: () => muneaT('demo.mood.mon', '翻到老伴的照片，聊著聊著有點想念') }] },
  { d: '二', mood: 'tired', chats: [{ m: 'tired', t: () => muneaT('demo.mood.tue', '昨晚沒睡好，講話比較沒力氣') }] },
  { d: '三', mood: 'glad',  chats: [{ m: 'glad', t: () => muneaT('demo.mood.wed', '韓劇大結局，聊得很起勁') }] },
  { d: '今天', mood: 'happy', mixed: true, chats: [
    { m: 'upset', t: () => muneaT('demo.mood.todayAm', '早上：推銷電話一直來，有點火氣，陪她抱怨了一會兒') },
    { m: 'happy', t: () => muneaT('demo.mood.todayPm', '傍晚：小寶來電話說畢業了，笑得合不攏嘴') } ] },
];
let MOOD_WEEK = MOOD_WEEK_DEMO;
// 心情詞 → 家人頁的粗標籤（Edward 2026-08-01 修）
//
// 這張表以前只認「聊聊觀察」用的六個詞（開心／愉快／平穩／疲累／低落／煩躁），但使用者
// 自己在情緒球點的是另一組（開心／愉悅／平靜／低落／焦慮／生氣）——雲端原字送回來，
// 這裡對不上就一律 || 'calm'。結果他點愉悅、焦慮、生氣，家人頁全都顯示「平穩」。
//
// 現在兩套詞都收。**焦慮與生氣一定要分開**：焦慮是「他不安」、煩躁是「他被惹毛」，
// 對想關心他的家人來說是完全不同的訊號，不能混成一格。
const MOOD_ZH2KEY = {
  '開心': 'happy',
  '愉快': 'glad', '愉悅': 'glad',
  '平穩': 'calm', '平靜': 'calm',
  '疲累': 'tired',
  '低落': 'down',
  '焦慮': 'anxious', '緊張': 'anxious',
  '生氣': 'angry', '憤怒': 'angry',
  '煩躁': 'upset',
};
async function loadMoodWeekReal() {
  try {
    // 2026-11-17：這支以前只帶 Content-Type、沒帶通行碼也沒帶登入證，正式環境每次都被後端薄門擋（403）。
    const trendHeaders = await muneaAuthHeaders({ 'Content-Type': 'application/json' });
    if (brainRequestWouldBeRejected('/wellbeing/trend', trendHeaders)) return null;
    const r = await fetch(brainURL('/wellbeing/trend'), { method: 'POST', headers: trendHeaders, body: JSON.stringify({ days: 7 }) });
    if (!r.ok) return null;
    const d = await r.json();
    const daily = d.daily || [];
    if (!daily.length) return null;
    const wd = ['日', '一', '二', '三', '四', '五', '六'];
    const now = new Date();
    const todayIso = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    try { cacheMyMoodToday(daily, todayIso); } catch (e) {}
    return daily.map(x => ({
      d: x.date === todayIso ? '今天' : wd[new Date(x.date + 'T00:00').getDay()],
      mood: MOOD_ZH2KEY[x.mood] || 'calm',
      mixed: !!x.mixed,
      chats: (x.signals || []).map(s => ({ m: MOOD_ZH2KEY[s.mood] || 'calm', t: s.oneLine || '' })).filter(c => c.t),
    })).filter(x => x.chats.length);
  } catch (e) { return null; }
}
// 7/16 心情真串接：把「今天的粗心情標籤」存本機＋（變了就）補推一次家庭帳本。
// 為什麼只有粗標籤：心情觀察細節（聊了什麼、每句觀察）留在本人手機與本人帳，家人只看得到「開心／平穩／疲累」這種詞——隱私線在這裡。
function cacheMyMoodToday(daily, todayIso) {
  const today = (daily || []).find(x => x && x.date === todayIso);
  if (!today || !today.mood) return;
  const record = { label: today.mood, key: MOOD_ZH2KEY[today.mood] || 'calm', date: todayIso };
  let prev = null;
  try { prev = JSON.parse(localStorage.getItem('munea.myMoodToday') || 'null'); } catch (e) {}
  try { localStorage.setItem('munea.myMoodToday', JSON.stringify(record)); } catch (e) {}
  if (!isLoggedIn()) return;
  if (!prev || prev.key !== record.key || prev.date !== record.date) {
    let log = {};
    try { log = JSON.parse(localStorage.getItem('munea.healthLog') || '{}') || {}; } catch (e) {}
    pushOwnHealthLog(log);   // 沒接健康裝置也照推：帳本按人合併、家人至少看得到心情
  }
}
// 一個 session 只跟引擎拿一次心情週報（狀態頁心情卡與家庭心情同步共用同一份）
function fetchMoodWeekOnce() {
  if (!window.__moodRealPromise) window.__moodRealPromise = loadMoodWeekReal();
  return window.__moodRealPromise;
}
// 開機閒時抓一次：家人頁的心情同步不必等使用者自己點進狀態頁
setTimeout(() => { try { if (isLoggedIn()) fetchMoodWeekOnce(); } catch (e) {} }, 3000);
function moodFaceSvg(key, size) {
  const m = MOODS[key] || MOODS.calm;
  return '<svg class="ic" viewBox="0 0 24 24" style="color:' + m.fg + ';width:' + size + 'px;height:' + size + 'px"><circle cx="12" cy="12" r="9"/><path d="' + m.face + '"/></svg>';
}
function renderMoodWeek() {
  const wrap = $('#moodWeek');
  if (!wrap) return;
  // 真的還沒有紀錄時，不可以拿示範資料充數（Edward 2026-08-01 拍板）。
  // 那組示範寫著「聊到孫子回來，笑聲不斷」「翻到老伴的照片，聊著聊著有點想念」——
  // 剛裝好 App 的人打開家人頁就會看到這一週，子女會以為是真的。
  // 最後那句對伴侶還健在、或剛失去伴侶的人，傷的不只是準確度。
  // 標準跟健康數據一致：讀不到就說讀不到，不假裝有。
  if (MOOD_WEEK === MOOD_WEEK_DEMO) {
    wrap.innerHTML = '<div class="mood-week-empty">'
      + muneaEscapeHtml(muneaT(
        'mood.weekAccumulating',
        '還沒有足夠的紀錄。多聊幾次、或在下面點個心情，這裡就會長出你自己的一週。',
      ))
      + '</div>';
    // 以前在這裡就 return、下面那段「抓真的」永遠跑不到——有紀錄的人也一直看到「還沒有足夠的紀錄」
    // （11/17 體檢查到、12/8 複查仍在）。沒登入不抓；抓到滿三天才換上去。
    try {
      if (isLoggedIn()) {
        fetchMoodWeekOnce().then(real => {
          if (real && real.length >= 3 && MOOD_WEEK === MOOD_WEEK_DEMO) { MOOD_WEEK = real; renderMoodWeek(); }
        }).catch(() => {});
      }
    } catch (e) {}
    return;
  }
  wrap.innerHTML = MOOD_WEEK.map((day, i) => {
    const m = MOODS[day.mood];
    const today = day.d === '今天';
    return '<button class="md' + (today ? ' today' : '') + '" data-i="' + i + '">' +
      '<span class="mcirc" style="background:' + m.bg + '">' + moodFaceSvg(day.mood, 22) +
      (day.mixed ? '<span class="mixdot"></span>' : '') + '</span>' +
      '<span class="mday">' + moodDayShort(day.d) + '</span></button>';
  }).join('');
  wrap.querySelectorAll('.md').forEach(b => b.addEventListener('click', () => showMoodDay(+b.dataset.i)));
  showMoodDay(MOOD_WEEK.length - 1);
  fetchMoodWeekOnce().then(real => {
    if (real && real.length >= 3 && MOOD_WEEK !== real) { MOOD_WEEK = real; renderMoodWeek(); }
  });
}
const MOOD_WEEKDAY_KEYS = { '一': 'mood.weekdayShortMon', '二': 'mood.weekdayShortTue', '三': 'mood.weekdayShortWed', '四': 'mood.weekdayShortThu', '五': 'mood.weekdayShortFri', '六': 'mood.weekdayShortSat', '日': 'mood.weekdayShortSun' };
function moodDayShort(d) {
  if (d === '今天') return muneaT('common.today', '今天');
  return MOOD_WEEKDAY_KEYS[d] ? muneaT(MOOD_WEEKDAY_KEYS[d], d) : d;
}
function moodDayLabel(d) {
  if (d === '今天') return muneaT('common.today', '今天');
  return MOOD_WEEKDAY_KEYS[d] ? muneaT('mood.weekdayLabel', '週{day}', { day: muneaT(MOOD_WEEKDAY_KEYS[d], d) }) : d;
}
function showMoodDay(i) {
  const day = MOOD_WEEK[i];
  const box = $('#moodDayDetail');
  if (!box || !day) return;
  box.innerHTML = '<div class="dd-date">' + muneaT('mood.dayChatsCount', '{day} · 聊了 {count} 次', { day: moodDayLabel(day.d), count: day.chats.length }) + '</div>' +
    day.chats.map(c => '<div class="dd-row">' + moodFaceSvg(c.m, 19) + '<span>' + muneaEscapeHtml(typeof c.t === 'function' ? c.t() : c.t) + '</span></div>').join('');
}
const MOOD_DAY_LINES = {
  happy: () => muneaT('mood.dayHappy', '那天聊得很開心，聲音都亮亮的'),
  glad: () => muneaT('mood.dayGlad', '心情不錯，話匣子開著'),
  calm: () => muneaT('mood.dayCalm', '平平穩穩的一天'),
  tired: () => muneaT('mood.dayTired', '有點累，講話比較小聲'),
  down: () => muneaT('mood.dayDown', '悶悶的，多陪了一會兒'),
  upset: () => muneaT('mood.dayUpset', '有點火氣，抱怨完就好多了'),
};
function renderMoodMonth() {
  const wrap = $('#moodMonth');
  if (!wrap || wrap.childElementCount) return;
  const seq = ['calm','glad','happy','calm','tired','glad','calm','down','calm','glad','happy','glad','calm','calm','tired','glad','calm','happy','glad','calm','down','tired','glad','calm','happy','glad','calm','happy'];
  const now = new Date();
  const daysInM = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const todayD = now.getDate();
  let html = '';
  for (let i = 0; i < daysInM; i++) {
    const day = i + 1;
    if (day > todayD) { html += '<span class="mm-cell future"></span>'; continue; }
    const k = seq[i % seq.length];
    html += '<button class="mm-cell" data-k="' + k + '" data-d="' + day + '" style="background:' + MOODS[k].bg + ';color:' + MOODS[k].fg + '">' + day + '</button>';
  }
  wrap.innerHTML = html + '<div class="mm-note">' + muneaT('mood.mapUpTo', '記到今天（{date}）為止', { date: (now.getMonth() + 1) + '/' + todayD }) + '</div>';
  wrap.addEventListener('click', e => {
    const c = e.target.closest('.mm-cell');
    if (!c) return;
    wrap.querySelectorAll('.mm-cell').forEach(x => x.classList.remove('on'));
    c.classList.add('on');
    const box = $('#moodDayDetail');
    if (box) box.innerHTML = '<div class="dd-date">' + (now.getMonth() + 1) + '/' + c.dataset.d + ' · ' + MOODS[c.dataset.k].label() + '</div>' +
      '<div class="dd-row">' + moodFaceSvg(c.dataset.k, 19) + '<span>' + (MOOD_DAY_LINES[c.dataset.k] ? MOOD_DAY_LINES[c.dataset.k]() : '') + '</span></div>';
    $('#moodDayDetail').style.display = '';
  });
}

const _hscrollUpdaters = [];
function refreshHscrollHints() { _hscrollUpdaters.forEach(u => u()); }
function setupHscrollHints() {
  $$('.hscroll-wrap').forEach(w => {
    const sc = w.querySelector('.fam-switch, .avatar-pick');
    if (!sc) return;
    const update = () => {
      if (!sc.clientWidth) return; // 分頁隱藏中不判定
      const atEnd = sc.scrollLeft + sc.clientWidth >= sc.scrollWidth - 8;
      w.classList.toggle('at-end', atEnd);
    };
    sc.addEventListener('scroll', update, { passive: true });
    _hscrollUpdaters.push(update);
    update();
  });
  window.addEventListener('resize', refreshHscrollHints);
}

// 撥號前發現聲音引擎卡死、每一層都救不回來（2026-11-16）：這通不撥出去，
// 明講「把 App 關掉再打開」——11/13 真機唯一確定有效的解法——不讓人空等 18 秒。
function abortCallForStuckAudio() {
  voiceCallEnd('failed', 'audio_clock_stuck');
  try { LiveVoice.stop(); } catch (e) {}
  setCallPreflightPending(false); setCallDialing(false); stopCallTimer();
  setLocalizedCallHint('unavailable');
  showCallStatusCard('audioRestart');
}
async function connectCall() {
  // 真的要撥號才要求登入（Edward 2026-07-30：訪客能進聊聊頁看，點「開始通話」才跳登入）。
  // 守門放在這裡＝所有撥號入口的共同關卡（通話鈕／同意跨境後接著撥／選完話題後接著撥），
  // 少一條路都不會漏。免費 5 分鐘綁帳號的原則不變，只是把關卡從門口移到這一刻。
  if (!requireLogin(muneaT(
    'auth.chatSignInRequired',
    '請先使用 Google 或 Apple 登入才能使用聊聊。登入後送你 5 分鐘。',
  ), 'chat')) return;
  if (callPreflightPending || callDialing || callConnected) return;
  const turn = CallTurn.begin();
  const isThisCall = () => CallTurn.isCurrent(turn);
  setCallPreflightPending(true);
  CallChime.arm();   // 提示音引擎要趁這個手勢建好，等接通那刻才響得出來
  // 2026-08-01（Edward 真機：「按下去會 lag 一陣子才轉撥通中，會以為當機」）：
  // 畫面的「撥通中」原本要等帳號確認／點數／向總機叫號整趟跑完（那幾支各 0.7-1.2 秒）
  // 才切——手指按下去到畫面有反應中間空白一大段。改成**先把畫面切過去、再去跑那些事**；
  // 任何一條失敗路徑會經過 setCallPreflightPending(false)，那裡負責把畫面切回待機。
  try {
    const _chatEl0 = document.getElementById('chat');
    if (_chatEl0 && _chatEl0.dataset.state !== 'connecting') _chatEl0.dataset.state = 'connecting';
    setLocalizedCallHint('connecting', true);
  } catch (e) {}
  hideBusyCard();   // 上一輪的「全滿」卡若還留著，重撥就收掉
  // Give immediate, cancellable feedback before any optional network work.
  const developmentDirectCall = usesDevelopmentDirectCall();
  try {
    if (VoiceCallDiagnostics) VoiceCallDiagnostics.start({
      appVersion: window.MuneaVersion && window.MuneaVersion.current,
      routeMode: developmentDirectCall ? 'development_direct' : 'gateway',
      gatewayEndpoint: CallControl.url(),
      voiceEndpoint: getLiveVoiceUrl(),
      avatarEndpoint: getAvatarUrl(),
      faceEngine: faceEngine(),
    });
  } catch (e) {}
  // 撥通中＝保持角色的待機動畫（Edward 2026-07-09 二次拍板：不定格照片、也不動照片）。
  // 硬規則：聲音＋會動的臉「兩邊都真的就緒」才一起開場——寧可讓用戶等，也不要開場後像當機。
  // 同線聲音的 iPhone 解鎖（2026-07-11）：iPhone 不准「沒經過使用者手指」的聲音自動播——
  // 同線那軌之前一直被擋、每通都退回本地播放。趁「開始通話」這根手指先讓 faceAud 播一下取得許可。
  try {
    Avatar._callT0 = Date.now(); Avatar._diagTrail = [];   // 黑盒子每通歸零
    Avatar._diagNote('按下開始通話');
    _fhWarmArt();        // 立繪再保險解碼一次（進頁時沒跑到也補得上）
    _fhPreParentVid();   // 播放器先進臉框：接通時不再搬 DOM＝不重建圖層、不黑一格（第一通黑閃修正）
    if (faceSameLineOn()) {
      const _fv = document.getElementById('faceVid');
      if (_fv) {
        // 趁「這根手指」餵一段無聲的真聲音給影像播放器並播——iPhone 才會把「出聲許可」記在它身上；
        // 之前只對「還沒裝聲音的空播放器」喊 play 不算數（真串流一秒後到、手指許可已過期又被擋）＝延遲根因之一。
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          Avatar._primeCtx = Avatar._primeCtx || new AC();
          try { if (Avatar._primeCtx.state === 'suspended') Avatar._primeCtx.resume(); } catch (e2) {}
          const dst = Avatar._primeCtx.createMediaStreamDestination();
          const g = Avatar._primeCtx.createGain(); g.gain.value = 0;
          const osc = Avatar._primeCtx.createOscillator(); osc.connect(g); g.connect(dst); osc.start();
          _fv.srcObject = dst.stream; _fv.muted = false;   // 無聲音軌、不影響待機影片（待機片在另一層）
          const _p2 = _fv.play();
          if (_p2 && _p2.then) _p2.then(() => Avatar._diagNote('解鎖影像播放器:成功')).catch((er) => Avatar._diagNote(muneaT('avatar.forceUnlockBlocked', '解鎖:被擋({reason})', { reason: (er && er.name) || '' }), true));
        } catch (e3) { try { _fv.muted = false; const _p3 = _fv.play(); if (_p3 && _p3.catch) _p3.catch(() => {}); } catch (e4) {} Avatar._diagNote('解鎖:改用簡易法'); }
      }
      const _fa = document.getElementById('faceAud');
      if (_fa) { _fa.muted = false; const _p = _fa.play(); if (_p && _p.catch) _p.catch(() => {}); }
    }
  } catch (e) {}
  // Keep the iOS user gesture alive before the queue/network wait starts.
  voiceCallMark('microphone_requested', 'pass');
  if (!LiveVoice.prime()) {
    setCallPreflightPending(false);
    voiceCallFail('microphone_requested', LiveVoice._micUnavailableReason || 'microphone_prime_failed');
    voiceCallEnd('failed', LiveVoice._micUnavailableReason || 'microphone_prime_failed');
    const micHttpsOnly = LiveVoice._micUnavailableReason === 'https_required';
    setLocalizedCallHint('unavailable');
    showCallStatusCard(micHttpsOnly ? 'microphoneHttps' : 'microphonePermission');
    return;
  }
  // 2026-11-16：向總機叫號之前，先確認聲音引擎的時鐘真的在走（App 從背景回來後會卡死，
  // 撥出去只會空等 18 秒被收線）。跟下面的帳號／點數前置同時跑；結果在叫號前才收。
  // 檢查本身出錯一律放行，不能因為這道檢查讓原本打得通的電話打不出去。
  const _audioClockReady = LiveVoice.ensureAudioClock().catch(() => ({ ok: true, outcome: 'check_failed' }));
  // 前置並行（2026-07-29 接通提速）：家人傳話準備、帳號確認、點數同步原本一條龍
  // 等完才向總機叫號——行動網路一趟來回幾百毫秒、串起來破秒。改成同時跑，語意不變：
  // 傳話仍最多等 1.2 秒（從這裡就開始計時、跟其他前置重疊）、帳號沒好照樣擋在叫號前、
  // 點數不足照樣不佔席位。
  const _relayReady = developmentDirectCall ? null : Promise.race([
    LiveVoice.prepareRelay().catch(() => {}),
    new Promise(resolve => setTimeout(resolve, 1200)),
  ]);
  if (typeof FaceIdle !== 'undefined' && !FaceIdle.active) FaceIdle.start();   // 進頁已在播就延續、不重啟（免重播招呼）
  if (developmentDirectCall) {
    setCallDialing(true);
    setLocalizedCallHint('developerConnecting', true);
    await _audioClockReady;
    if (!isThisCall()) return;
    if ((await _audioClockReady).ok === false) { abortCallForStuckAudio(); return; }
  } else {
    // 點數是否足夠這件事只在後端靜默判斷，畫面維持一般撥號觀感，不對用戶顯示「查點數」字樣（Edward 2026-07-20拍板）。
    setLocalizedCallHint('connecting', true);
    try {
      // A verified Auth session is not enough for Call Control: its durable
      // lease RPC also requires the account_members/person graph. Await the
      // idempotent bootstrap so a fresh login cannot race the first call.
      const _preflightT0 = performance.now();
      let creditState = null;
      // 帳號確認與點數同步並行（各自一趟網路來回，疊起來只花較慢那趟的時間）。
      // 跨月或年繳方案可能在這次通話前進入新點數週期；點數照樣在叫號前同步完。
      const [accountReady] = await Promise.all([
        syncAccountBootstrap('create', { reason: 'call_preflight' }),
        (async () => {
          // 上一通的結帳還沒送到就先補送，餘額才對；最多等 2.5 秒，不能因此打不出去
          try { await Promise.race([CallControl.flushReleases(), new Promise(resolve => setTimeout(resolve, 2500))]); } catch (e0) {}
          try { creditState = await refreshServerCredits(); } catch (e0) {}
        })(),
      ]);
      if (!accountReady || !accountReady.ok) throw new Error('account_not_ready');
      const rawAvailableCredits = creditState && creditState.walletSummary && creditState.walletSummary.total;
      const availableCredits = Number(rawAvailableCredits);
      if (rawAvailableCredits !== null && rawAvailableCredits !== undefined && rawAvailableCredits !== '' && Number.isFinite(availableCredits)) {
        voiceCallMark('credits_checked', availableCredits > 0 ? 'pass' : 'fail', { remaining: Math.max(0, availableCredits) });
        // 開發者 Gateway 模式（真登入、非直連）：仍照查、照記錄，但 0 點不擋——Edward 講了幾百遍卡在這裡測不了聊聊。
        // 正式用戶（非開發者旁路）完全不受影響，0 點依然照擋。
        if (availableCredits <= 0 && !isGatewayDeveloperProfile()) throw new Error('insufficient_credits');
      }
      await _audioClockReady;
      // 前置檢查途中按了取消（可能已經又撥了下一通）——這通不再往下走
      if (!isThisCall()) return;
      // 聲音引擎每一層都救不回來 → 不叫號、不佔席位、不扣點，請使用者把 App 關掉重開
      if ((await _audioClockReady).ok === false) { abortCallForStuckAudio(); return; }
      // 用戶可能在前置檢查途中就按了取消／離開（排隊可取消上線後，取消會把 preflight 收掉）——不再往下向總機叫號
      if (!callPreflightPending && !callDialing && !callConnected) return;
      // 撥號中就是撥號中：不把「安排通話／安排席位」這種後台調度字眼推到畫面上，
      // 按鈕與字幕一路維持「連線中…」直到真的進入撥號（Edward 2026-07-20 拍板）。
      // 例外＝真的滿載在排隊（Edward 2026-07-22 拍板 B 案）：排隊卡明講第幾位，這不是後台字眼、是誠實狀態。
      setCallPreflightPending(true);
      // 傳話準備若還沒好，補等到 1.2 秒上限為止（多半已在上面並行期間完成＝零等待）
      if (_relayReady) { try { await _relayReady; } catch (e0) {} }
      if (!isThisCall()) return;
      voiceCallMark('preflight_parallel', 'pass', { ms: Math.round(performance.now() - _preflightT0) });
      voiceCallMark('gateway_requested', 'pass', { endpoint: CallControl.url() });
      const lease = await CallControl.acquire(typeof currentChar === 'string' ? currentChar : 'default');
      if (!lease || !lease.voice || !lease.voice.url || !lease.worker || !lease.worker.url) {
        throw new Error('paired_service_unavailable');
      }
      takeCallBudget();   // 主機一接通就開始扣，趁還沒扣先記下餘額
      setCallDialing(true);
      voiceCallMark('gateway_assigned', 'pass', {
        gatewayCallId: lease.call_id || '',
        voiceEndpoint: lease.voice.url,
        avatarEndpoint: lease.worker.url,
      });
    } catch (e) {
      // 這通已經取消：收尾在取消當下就做完了，這裡再動手會把下一通的席位還掉
      if (!isThisCall()) return;
      const reason = String(e && e.message || e);
      // 用戶自己取消排隊／撥號：取消當下畫面與席位都已收好（completeChatSession → release），這裡靜靜退場即可
      if (reason === 'call_cancelled') { setCallPreflightPending(false); setCallDialing(false); return; }
      const authRequired = reason.indexOf('authentication_required') >= 0;
      voiceCallFail('gateway_assigned', reason, { endpoint: CallControl.url() });
      voiceCallEnd('failed', reason);
      try { await CallControl.release(reason); } catch (e2) {}
      if (!isThisCall()) return;   // 結帳還沒回來就取消並再撥了：下面這些收尾會收到新的那一通
      LiveVoice.stop(); setCallPreflightPending(false); setCallDialing(false); stopCallTimer();
      setLocalizedCallHint('unavailable');
      // 無聲失敗全部接上看得見的卡（2026-07-24 Edward 拍板 P0）：#chatCaption 被藏起來，光靠上面那句字幕使用者實際上看不到，
      // 每種失敗都要有標題講原因＋一句怎麼辦＋一顆按鈕；點數不足已有專屬彈窗（__muneaShowCallCreditBlocked），不重複打擾。
      const accountNotReady = reason.indexOf('account_not_ready') >= 0;
      const queueFull = reason.indexOf('queue_full') >= 0;
      const insufficientCredits = reason.indexOf('insufficient_credits') >= 0;
      const controlNotConfigured = reason.indexOf('call_control_not_configured') >= 0;
      if (queueFull) {
        showBusyCard('full');   // 連排隊的位子都滿了：明講忙線、請稍後再試＋「先用文字聊」出口（Edward 7/22 B 案／7/24 P0 加出口）
      } else if (authRequired) {
        showCallStatusCard('authExpired');
      } else if (accountNotReady) {
        showCallStatusCard('accountPreparing');
      } else if (controlNotConfigured) {
        showCallStatusCard('serviceUpdating');
      } else if (!insufficientCredits) {
        showCallStatusCard('serviceBusy');
      }
      if (authRequired) setTimeout(() => { try { openAuthSheet(); } catch (e2) {} }, 0);
      if (insufficientCredits) setTimeout(__muneaShowCallCreditBlocked, 0);
      try { trackProductEvent('call_control_rejected', { reason }); } catch (e2) {}
      return;
    }
  }
  let _connectedOnce = false;
  const markConnected = () => { if (_connectedOnce) return; _connectedOnce = true; setCallToggle(true); startCallTimer(); };
  // 每通電話都從一張乾淨的字幕開始（同 enterChat：只切顯示／隱藏會把上一通的字帶進來）。
  // 拿掉之後由 setCaption 重建；字幕開關關著時 setCaption 本來就不會建，所以原本
  // 「關字幕就隱藏」的行為不變。
  const box = document.querySelector('.face-caption-box');
  if (box) box.remove();
  // 真即時語音（Gemini 3.1 Live）：麥克風即時串流、寧寧真聲音即時回、可打斷
  if (getLiveVoiceUrl()) {
    chatOpened = true;
    activeChatSessionId = makeSessionId('voice');
    activeChatStartedAt = Date.now();
    activeChatTurnCount = 0;
    voiceCallMark('app_session_created', 'pass', { sessionId: activeChatSessionId });
    setFaceState('idle');
    // 新引擎首通冷開機較久（喚醒優化交先鋒車道）——誠實預告、不讓人以為當機（Edward 2026-07-11「等20秒」）
    setLocalizedCallHint(faceEngine() === 'flashhead' && remoteFaceEnabled() && !Avatar.warm ? 'firstWarmup' : 'connecting', true);
    trackProductEvent('voice_session_started', { locale: muneaLocale(), mode: 'live' });
    const chatEl = document.getElementById('chat');
    if (chatEl) chatEl.dataset.state = 'connecting';
    FaceWave.start();   // 撥通中就先把波紋畫出來（靜止的一排小點）＝接通了畫面不是空的（Edward 8/10）

    // ===== 兩邊都就緒才開場（Edward 2026-07-09 二次拍板）=====
    let _voiceReady = false, _faceReady = false, _started = false, _activationInFlight = false;
    const noFace = !getAvatarUrl();          // 沒接雲端臉的角色（或關閉）＝不必等臉
    if (noFace) _faceReady = true;
    const stillOn = () => isThisCall() && (callDialing || callConnected);
    const beginConversation = async () => {
      if (_started || _activationInFlight || !_voiceReady || !_faceReady) return;
      if (!stillOn()) { clearTimeout(_gateTimeout); return; }   // 已取消/掛斷 → 別誤開場
      _activationInFlight = true;
      try {
        voiceCallMark('gateway_activation_wait', 'pass');
        setLocalizedCallHint(developmentDirectCall ? 'developerReady' : 'connecting', true);
        if (!developmentDirectCall) await CallControl.waitUntilActive(15000);
      } catch (e) {
        if (!isThisCall()) return;   // 取消後才失敗的等待：不能拿來收下一通
        voiceCallFail('gateway_activation', e);
        _activationInFlight = false;
        clearTimeout(_gateTimeout);
        try { LiveVoice.stop(); } catch (e2) {}
        try { FaceWave.stop(); } catch (e2) {}
        try { completeChatSession(String(e && e.message || e)); } catch (e2) {}
        chatOpened = false; setCallDialing(false); stopCallTimer();
        const ce = document.getElementById('chat'); if (ce) ce.dataset.state = 'idle';
        setFaceState('idle'); setLocalizedCallHint('unavailable');
        // 撥號時還夠、接通那一刻才發現不夠（同時有另一支手機在用）：講分鐘的事，不說是服務沒接通
        if (String(e && e.message || e).indexOf('insufficient_credits') >= 0) setTimeout(__muneaShowCallCreditBlocked, 0);
        else showCallStatusCard('activationPending');
        try { FaceIdle.start(); } catch (e2) {}
        return;
      }
      if (!stillOn()) { clearTimeout(_gateTimeout); return; }
      setLocalizedCallHint('openingWarmup', true);
      voiceCallMark('opening_audio_warmup', 'pass');
      const openingAudio = noFace
        ? { mode: 'no_avatar', verified: true, receiverAttached: false }
        : await LiveVoice.prepareOpeningAudioPath(600);
      // Silent warmup is advisory: some Avatar workers do not emit RTP for
      // zero PCM. A connected receiver continues on the same-line route and
      // real opening audio is checked by the watchdog; no receiver uses local
      // playback immediately. Neither case should tear down a healthy call.
      voiceCallMark('opening_audio_ready', 'pass', openingAudio);
      await new Promise(resolve => setTimeout(resolve, 250));
      _activationInFlight = false;
      if (!stillOn()) { clearTimeout(_gateTimeout); return; }
      _started = true;
      clearTimeout(_gateTimeout);
      try { localStorage.setItem('munea.callCount', String((parseInt(localStorage.getItem('munea.callCount') || '0', 10) || 0) + 1)); } catch (e) {}   // 聊過幾通＋1 → 下通開場更像老朋友（熟識度）
      try {
        if (!LiveVoice._openingRecorded && LiveVoice._openingDayKey) {
          localStorage.setItem('munea.dailyCallOpening', JSON.stringify({ day: LiveVoice._openingDayKey, count: (LiveVoice._openingDayCall || 0) + 1 }));
          LiveVoice._openingRecorded = true;
        }
      } catch (e) {}
      // ===== 接通狀態＝能講話才算（Edward 8/13 拍板 UX 規矩）=====
      // 「畫面說接通就必須能說話；還不能說話就維持撥號中」。所以整個接通動作
      // （切狀態、開始計時、叮聲、亮提示、她可開場）通通移到「上行證明」之後：
      // 伺服器親口回「你的聲音我收到了」（uplink_ok）才一次全做——只有一個時刻、
      // 只有一種真相，不再有「畫面接通了、其實聾著」的 2~3 秒縫。
      // 麥克風在 ready 就開著送（不送就永遠等不到證明）；這裡先補一次保險。
      LiveVoice._setMicOpen(true);
      LiveVoice._openMicAfterGreet = false;
      {
        let _went = false;
        let _proofT = 0;
        const _goConnected = (basis) => {
          if (_went || !isThisCall()) return; _went = true;
          clearTimeout(_proofT); LiveVoice.onUplinkOk = null;
          if (!callDialing && !callConnected) return;    // 等證明的空檔掛斷了：別對著已收線的畫面接通
          markConnected();                               // 現在才切「通話中」並開始計時——跟能講話同一刻
          voiceCallMark('call_connected', 'pass', { basis });
          CallChime.play();                              // 「線通了」用耳朵就聽得到
          setLocalizedCallHint('connected');             // 接通了、可以直接講——她會先招呼一句
          voiceCallMark('connected_ux_shown', basis === 'uplink_ok' ? 'pass' : 'warn', { basis });
          if (!noFace) Avatar.showLiveFrame();           // 第一個有效影格確認後才切換，撥號中不露出黑色視訊層
          try { FaceIdle.stop(); } catch (e) {}
          // greet()：她先開口（家人傳話優先；沒有就招呼一句）。使用者搶先說話，伺服器會讓他先。
          LiveVoice.greet();
        };
        // 新伺服器（ready 有宣告 uplinkAck）：等真的證明、最多 6 秒；等不到＝這通就是
        // 接不通，誠實收線亮「服務尚未完成接通」卡，絕不假裝接通。
        // 舊伺服器（沒宣告）：沒有證明可等，2.5 秒保底照舊接通、帳記 warn。
        const _ackCapable = LiveVoice._uplinkAckSupported === true;
        const _failHonestly = () => {
          if (_went) return; _went = true;
          LiveVoice.onUplinkOk = null;
          voiceCallFail('uplink_never_proven', 'no_uplink_proof_6000ms');
          try { LiveVoice.stop(); } catch (e2) {}
          try { FaceWave.stop(); } catch (e2) {}
          try { completeChatSession('uplink_never_proven'); } catch (e2) {}
          chatOpened = false; setCallDialing(false); stopCallTimer();
          const ce = document.getElementById('chat'); if (ce) ce.dataset.state = 'idle';
          setFaceState('idle'); setLocalizedCallHint('unavailable');
          showCallStatusCard('activationPending');       // 「服務尚未完成接通」＝實話
          try { FaceIdle.start(); } catch (e2) {}
        };
        _proofT = CallTurn.later(turn,
          () => (_ackCapable ? _failHonestly() : _goConnected('timeout')),
          _ackCapable ? 6000 : 2500,
        );
        if (LiveVoice._uplinkOk) _goConnected('uplink_ok');
        else LiveVoice.onUplinkOk = () => _goConnected('uplink_ok');
      }
      try { if (window.MuneaAvSyncMeter && typeof Avatar !== 'undefined' && Avatar.on) MuneaAvSyncMeter.start(); } catch (e) {}   // 接了會動的臉才量延遲（左下角讀數 · Edward 2026-07-10）
      // 省點提醒（Edward 2026-07-10）：通話開著卻一直沒人講話 → 寧寧兩段式溫柔提醒、再久自動掛斷、不浪費點數。
      // 時鐘只算「真沉默」（使用者＋AI 都沒講）；使用者一開口整個歸零。11 秒一階。
      const _autoEndCall = () => {
        setLocalizedCallHint('idleEnded');
        try { LiveVoice.stop(); } catch (e) {} try { FaceWave.stop(); } catch (e) {}
        try { completeChatSession('idle_timeout'); } catch (e) {}
        chatOpened = false; setCallToggle(false); stopCallTimer();
        const ce = document.getElementById('chat'); if (ce) ce.dataset.state = 'idle';
        setFaceState('idle'); if (window.__muneaStopListen) window.__muneaStopListen();
        try { FaceIdle.start(); } catch (e) {}
      };
      let _idleLast = Date.now(), _idleStage = 0;
      const _idleGapMs = 30000;   // Edward 2026-07-10 拍板：第一次提醒 30 秒、第二次再過 30 秒（自動收線再 30 秒）
      const _idleMon = setInterval(() => {
        if (!stillOn()) { clearInterval(_idleMon); return; }      // 通話結束 → 自我終止
        if (LiveVoice.micLevel > 0.08) { _idleLast = Date.now(); _idleStage = 0; return; }   // 使用者在講 → 全歸零
        if (speechActive()) { _idleLast = Date.now(); return; }   // AI 在講（單一真相 speechActive：本地喇叭或臉那條線都認）→ 時鐘後推、階段保留
        if (Date.now() - _idleLast < _idleGapMs) return;                               // 還沒到 30 秒真沉默
        // Edward 2026-07-11 拍板：提醒做不好就拿掉、不要再吵——兩段提醒全停（nudge 不再呼叫），
        // 只留第三段「沉默 90 秒安靜收線」。要復原提醒＝把下兩行換回 LiveVoice.nudge(1)/nudge(2)。
        if (_idleStage === 0) { _idleStage = 1; _idleLast = Date.now(); }
        else if (_idleStage === 1) {
          _idleStage = 2; _idleLast = Date.now();
          // 2026-08-01（Edward 真機：「不講話怎麼自己就斷了」）：兩段語音提醒 7/11 已拿掉，
          // 於是 90 秒沉默的自動收線變成「毫無預警忽然斷掉」＝很像當機。這裡補一句
          // **畫面上的**預告（不出聲，維持 7/11「不要再吵」的決定），最後 30 秒才收線。
          try { setLocalizedCallHint('idleWarning'); } catch (e) {}
          try { trackProductEvent('voice_idle_warning_shown', { afterMs: _idleGapMs * 2 }); } catch (e) {}
        }
        // 2026-08-08 Edward 拍板：「現在只要不講話就會自動掐斷通話，拿掉這個機制」。
        // 改成「你先說她才回」之後，接通後的安靜變成常態——使用者可能只是在想要講什麼，
        // 卻被當成離開而收線；被系統掛掉的感覺跟當機沒兩樣。
        // 現在沉默只留畫面上的提示（上面那段），**不再自動掛斷**。
        // 代價講明：使用者忘記掛斷就會一直計費，靠的是他自己按結束。
        // 要復原＝把下面這行換回 `clearInterval(_idleMon); _autoEndCall();`
        else { _idleLast = Date.now(); }                                               // 沉默不再收線，時鐘往後推、繼續等他
      }, 1500);
    };
    const tryStart = () => { beginConversation().catch(() => {}); };
    window.__muneaOnFaceReady = () => { _faceReady = true; tryStart(); };
    // 準備逾時絕不「假裝就緒」硬開場。舊規則 25 秒後強制放行，正是顯卡未好就撥通、首句變形的來源。
    const _gateTimeout = CallTurn.later(turn, () => {
      if (_started) return;
      voiceCallFail('readiness_gate', 'readiness_timeout', { voiceReady: _voiceReady, faceReady: _faceReady });
      try { LiveVoice.stop(); } catch (e) {}
      chatOpened = false; setCallDialing(false); stopCallTimer();
      const ce = document.getElementById('chat'); if (ce) ce.dataset.state = 'idle';
      setFaceState('idle'); setLocalizedCallHint('unavailable');
      showCallStatusCard('readinessPending');
      try { completeChatSession('readiness_timeout'); } catch (e) {}
      try { FaceIdle.start(); } catch (e) {}
      try { trackProductEvent('voice_readiness_timeout', { voiceReady: _voiceReady, faceReady: _faceReady }); } catch (e) {}
    }, 30000);

    let _userSpoke = false;
    LiveVoice.onReady = () => {   // 語音伺服器接上腦＝語音就緒
      _voiceReady = true; tryStart();
      // 斷線接回來、他還沒講過話：新的這條線不知道要先開口，沒人出聲會一直安靜，再請她招呼一次
      if (_started && callConnected && !_userSpoke) LiveVoice.greet();
    };
    LiveVoice.onConnecting = () => { if (chatEl) chatEl.dataset.state = 'connecting'; setLocalizedCallHint('connecting', true); };
    // 開場後才顯示狀態（撥通中維持待機動畫、不搶戲）
    const onListen = () => { if (!_started) return; if (chatEl) chatEl.dataset.state = 'listening'; setFaceState('listening'); setLocalizedCallHint('ready'); FaceWave.start(); };
    // 她講話時波紋不跟著跳（Edward 8/10）——波紋只代表「我聽到你」；她在說話有嘴形＋聲音就夠了。
    const onSpeak = () => { if (!_started) return; if (chatEl) chatEl.dataset.state = 'speaking'; setFaceState('speaking'); setLocalizedCallHint('speaking'); FaceWave.start(); avatarRuntime.startLiveViseme(() => LiveVoice.playLevel); };
    LiveVoice.onCaption = (t) => setCaption(t);   // 字幕開啟時，寧寧說的話逐字上字幕
    // 斷線自動接回：掉了就自動重連；多次失敗則收整通，不退成純語音。
    let _reconnects = 0;
    const onDrop = () => {
      _userSpoke = _userSpoke || LiveVoice._firstUserCaptionRecorded === true;
      if (!stillOn()) return;                             // 使用者已掛斷/取消 → 不重連
      if (_reconnects++ > 6) {                            // Voice＋Avatar 是同一項服務；任一邊斷線就收整通
        endCallDisconnected('reconnect_failed');
        return;
      }
      setLocalizedCallHint('connecting', true);
      CallTurn.later(turn, () => {
        if (!stillOn()) return;
        const resume = CallControl.active ? CallControl.refreshToken() : Promise.resolve();
        // 等票的時候掛斷了就停手，不然會把麥克風又打開
        resume.then(() => (stillOn() ? LiveVoice.start(onListen, onSpeak, onDrop) : false)).catch(() => onDrop());
      }, 500);
    };
    LiveVoice.start(onListen, onSpeak, onDrop).then(ok => {
      if (!ok && callDialing && isThisCall()) voiceCallFail('voice_start', 'voice_start_failed');
    }).catch(error => { if (isThisCall()) voiceCallFail('voice_start', error); });
    Avatar.start().then(ok => {
      if (ok || Avatar._lastError !== 'capacity_full' || !isThisCall()) return;
      try { LiveVoice.stop(); } catch (e) {}
      chatOpened = false; setCallDialing(false); stopCallTimer();
      if (chatEl) chatEl.dataset.state = 'idle';
      setFaceState('idle'); setLocalizedCallHint('unavailable');
      showBusyCard('full');   // 影像席位全滿跟排隊全滿是同一類「都滿了」，一併給「先用文字聊」出口（2026-07-24 P0）
      try { completeChatSession('avatar_capacity_full'); } catch (e) {}
      try { trackProductEvent('avatar_capacity_full', { mode: 'voice_avatar_required' }); } catch (e) {}
      try { FaceIdle.start(); } catch (e) {}
    }).catch(() => {});   // 影像滿載不退純語音；下一版接 Gateway 後顯示排隊位置
    return;
  }
  setCaption(
    muneaT('voice.call.connectedCaption', ''),
    muneaT('voice.call.listeningPrompt', ''),
  );
  markConnected();   // 簡單陪聊模式（無雲端語音）＝立即可講
  openVoiceSession();
  setTimeout(() => { if (window.__muneaStartListen) window.__muneaStartListen(); }, 400);
}

let legalRoutingManifestsPromise = null;
function isLocalI18nDraftPreview() {
  const config = window.MUNEA_DEV_CONFIG || {};
  const localOrigin = ['localhost', '127.0.0.1', ''].includes(window.location.hostname)
    || window.location.protocol === 'file:';
  const queryLocale = new URLSearchParams(window.location.search).get('lang');
  const requestedLocale = config.i18nPreviewLocale || queryLocale;
  return localOrigin
    && config.enabled === true
    && ['zh-TW', 'en', 'ja', 'es'].includes(requestedLocale)
    && requestedLocale === muneaLocale();
}
function trustedLegalRegion() {
  const region = latestTrustedLocaleContext && latestTrustedLocaleContext.legalRegion;
  return /^[A-Z]{2}$/.test(String(region || '').trim().toUpperCase())
    ? String(region).trim().toUpperCase()
    : null;
}
async function fetchJsonDocument(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Unable to load ${path}: HTTP ${response.status}`);
  return response.json();
}
function legalRoutingManifests() {
  if (!legalRoutingManifestsPromise) {
    legalRoutingManifestsPromise = Promise.all([
      fetchJsonDocument('src/i18n/catalog-manifest.json'),
      fetchJsonDocument('legal/manifest.json'),
    ]).then(([catalogManifest, legalManifest]) => ({ catalogManifest, legalManifest }))
      .catch(error => {
        legalRoutingManifestsPromise = null;
        throw error;
      });
  }
  return legalRoutingManifestsPromise;
}
async function resolveInAppLegalPage(kind) {
  const routing = window.MuneaLegalRouting;
  if (!routing || typeof routing.resolveLegalPage !== 'function') {
    throw new Error('Legal routing is unavailable');
  }
  const manifests = await legalRoutingManifests();
  return routing.resolveLegalPage({
    kind,
    ...manifests,
    locale: muneaLocale(),
    legalRegion: trustedLegalRegion(),
    allowDraft: isLocalI18nDraftPreview(),
  });
}
function setReaderStatus(body, text) {
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  body.replaceChildren(paragraph);
}
async function openInAppReader(kind, options) {
  const reader = $('#readerPage');
  const body = $('#readerBody');
  if (!reader || !body) return;
  const titleKey = kind === 'terms' ? 'reader.termsTitle' : 'reader.privacyTitle';
  const titleFallback = kind === 'terms' ? muneaT('auth.termsLinkTerms', '使用條款') : muneaT('auth.termsLinkPrivacy', '隱私權政策');
  $('#readerTitle').textContent = muneaT(titleKey, titleFallback);
  reader.dataset.returnToConsent = options && options.returnToConsent ? (options.returnToConsent === 'data' ? 'data' : '1') : '';
  setReaderStatus(body, muneaT('reader.loading', '內容載入中…'));
  reader.classList.add('show');
  reader.setAttribute('aria-hidden', 'false');
  try {
    const route = await resolveInAppLegalPage(kind);
    const response = await fetch(route.path);
    if (!response.ok) throw new Error(`Unable to load legal page: HTTP ${response.status}`);
    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const secs = [...doc.querySelectorAll('.privacy-section')];
    if (!secs.length) throw new Error('Legal page has no readable sections');
    body.innerHTML = secs.map(s2 => '<h4>' + (s2.querySelector('h2')?.textContent || '') + '</h4>' +
      [...s2.querySelectorAll('p, ul')].map(x => x.outerHTML.replace(/<h2.*?<\/h2>/, '')).join('')).join('');
    body.querySelectorAll('a').forEach(a => { const b2 = document.createElement('strong'); b2.textContent = a.textContent; a.replaceWith(b2); });
  } catch (e) {
    setReaderStatus(body, muneaT('reader.loadError', '無法載入內容，請稍後再試。'));
  }
  const scroll = body.closest('.reader-scroll');
  if (scroll) scroll.scrollTop = 0;
}

function closeInAppReader() {
  const reader = $('#readerPage');
  if (!reader) return;
  const returnTo = reader.dataset.returnToConsent;
  const returnToConsent = returnTo === '1';
  reader.dataset.returnToConsent = '';
  reader.classList.remove('show');
  reader.setAttribute('aria-hidden', 'true');
  if (returnToConsent) {
    const sheet = $('#consentSheet');
    if (sheet) sheet.classList.add('show');
  }
  if (returnTo === 'data') showDataConsentIfNeeded();
}

// ── 購買紀錄（資安檢測 L3：4.1.3.2.2 交易記錄／4.1.3.2.3 預授權交易記錄）──
// 資料只來自伺服器驗過的商店收據（/purchases/history），App 不自己記帳；沿用條款的閱讀頁，不另做版面。
function purchaseAmountText(row) {
  const milli = row ? row.priceMilli : null;
  const currency = row ? row.currency : null;
  if (typeof milli !== 'number' || !Number.isFinite(milli) || !currency) {
    return muneaT('purchaseHistory.amountUnknown', 'See the store receipt for the amount');
  }
  const amount = milli / 1000;
  // 台灣人看慣的寫法是「NT$599」（Intl 的 TWD 只會給「$599.00」或「TWD 599」）
  if (currency === 'TWD' && Number.isInteger(amount)) return 'NT$' + new Intl.NumberFormat(muneaLocale()).format(amount);
  try { return new Intl.NumberFormat(muneaLocale(), { style: 'currency', currency }).format(amount); }
  catch (e) { return amount + ' ' + currency; }
}
function purchasePlanName(plan) {
  if (plan === 'pro') return muneaT('subscription.planPro', 'Pro');
  if (plan === 'plus') return muneaT('subscription.planPlus', 'Plus');
  return '';
}
function purchaseItemName(row) {
  if (row && row.kind === 'subscription') {
    const plan = purchasePlanName(row.plan);
    const productId = String(row.productId || '');
    if (/\.yearly$/.test(productId)) return muneaT('purchaseHistory.itemSubscriptionYearly', '{plan} yearly subscription', { plan });
    if (/\.monthly$/.test(productId)) return muneaT('purchaseHistory.itemSubscriptionMonthly', '{plan} monthly subscription', { plan });
    return muneaT('purchaseHistory.itemSubscription', '{plan} subscription', { plan });
  }
  const credits = Math.round(Number(row && row.credits) || 0);
  return muneaT('purchaseHistory.itemCredits', '{credits} extra minutes', {
    credits: new Intl.NumberFormat(muneaLocale()).format(credits),
  });
}
function purchaseDateText(value, dateOnly) {
  const d = value ? new Date(value) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const style = dateOnly ? { dateStyle: 'medium' } : { dateStyle: 'medium', timeStyle: 'short' };
  try { return new Intl.DateTimeFormat(muneaLocale(), style).format(d); }
  catch (e) { return d.toISOString().slice(0, dateOnly ? 10 : 16).replace('T', ' '); }
}
function purchaseStoreName(store) {
  return store === 'google' ? 'Google Play' : 'Apple App Store';
}
function renderPurchaseHistory(body, result) {
  const heading = text => { const h = document.createElement('h4'); h.textContent = text; return h; };
  const para = text => { const p = document.createElement('p'); p.textContent = text; return p; };
  const nodes = [];
  const sub = result && result.subscription;
  if (!(sub && sub.status === 'active') && !((result && result.purchases) || []).length) {
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'empty-go';
    go.textContent = muneaT('purchaseHistory.seePlans', 'See plans');
    go.addEventListener('click', () => {
      const back = $('#readerBack');
      if (back) back.click();
      const plans = $('#managePlanBtn'); if (plans) plans.click();
    });
    body.replaceChildren(para(muneaT('purchaseHistory.empty', 'No purchases yet.')), go);
    return;
  }
  nodes.push(heading(muneaT('purchaseHistory.subscriptionHeading', 'Subscription and auto-renewal')));
  if (sub && sub.status === 'active') {
    const date = purchaseDateText(sub.expiresAt, true);
    nodes.push(para(muneaT('purchaseHistory.subscriptionActive',
      'You are subscribed to {plan}. It renews automatically on {date}, and the store charges you then.',
      { plan: purchasePlanName(sub.plan), date })));
    nodes.push(para(muneaT('purchaseHistory.subscriptionCancelHint',
      'To stop auto-renewal, go back and tap “Manage subscription”.')));
  } else {
    nodes.push(para(muneaT('purchaseHistory.subscriptionNone', 'You have no active subscription, so nothing renews automatically.')));
  }
  nodes.push(heading(muneaT('purchaseHistory.listHeading', 'Every purchase')));
  const rows = (result && Array.isArray(result.purchases)) ? result.purchases : [];
  if (!rows.length) {
    nodes.push(para(muneaT('purchaseHistory.empty', 'No purchases yet.')));
  } else {
    const list = document.createElement('ul');
    list.className = 'purchase-history-list';
    rows.forEach(row => {
      const item = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = purchaseItemName(row);
      item.appendChild(name);
      if (row.status === 'refunded') {
        item.appendChild(document.createTextNode('（' + muneaT('purchaseHistory.refunded', 'Refunded') + '）'));
      }
      // 一行一件事（時間／金額與商店），窄螢幕與放大字都不會斷在奇怪的地方
      const when = purchaseDateText(row.purchasedAt);
      if (when) {
        item.appendChild(document.createElement('br'));
        item.appendChild(document.createTextNode(when));
      }
      item.appendChild(document.createElement('br'));
      item.appendChild(document.createTextNode(purchaseAmountText(row) + '・' + purchaseStoreName(row.store)));
      list.appendChild(item);
    });
    nodes.push(list);
  }
  body.replaceChildren(...nodes);
}
async function openPurchaseHistory() {
  const reader = $('#readerPage');
  const body = $('#readerBody');
  if (!reader || !body) return;
  $('#readerTitle').textContent = muneaT('purchaseHistory.title', 'Purchase history');
  reader.dataset.returnToConsent = '';
  setReaderStatus(body, muneaT('reader.loading', '內容載入中…'));
  reader.classList.add('show');
  reader.setAttribute('aria-hidden', 'false');
  const scroll = body.closest('.reader-scroll');
  if (scroll) scroll.scrollTop = 0;
  const auth = window.MuneaAuth && typeof window.MuneaAuth.state === 'function' ? window.MuneaAuth.state() : {};
  if (!auth.authUserId) {
    setReaderStatus(body, muneaT('purchaseHistory.signInRequired', 'Sign in to see your purchase history.'));
    return;
  }
  let result = null;
  try { result = await brainPost('/purchases/history', {}); } catch (e) { result = null; }
  if (!result || result.ok !== true) {
    setReaderStatus(body, muneaT('purchaseHistory.loadError', 'Your purchase history could not be loaded. Please try again later.'));
    return;
  }
  renderPurchaseHistory(body, result);
}
// 截圖與測試用：網頁預覽沒有伺服器，直接塞一份資料看畫面（安裝版不開這個口）
if (devShortcutsAllowed()) {
  window.__purchaseHistoryTest = {
    show: result => {
      const reader = $('#readerPage');
      const body = $('#readerBody');
      if (!reader || !body) return false;
      $('#readerTitle').textContent = muneaT('purchaseHistory.title', 'Purchase history');
      reader.classList.add('show');
      reader.setAttribute('aria-hidden', 'false');
      renderPurchaseHistory(body, result);
      return true;
    },
  };
}

function applyTaskAccessibilityLabels() {
  document.querySelectorAll('#taskCard svg').forEach(s2 => s2.setAttribute('aria-hidden', 'true'));
  document.querySelectorAll('#taskCard .task-check').forEach(s2 => {
    s2.setAttribute('aria-label', muneaT('accessibility.markComplete', '標示完成'));
  });
}

function setupCriticalConsentControls() {
  const sheet = $('#consentSheet');
  if (!sheet || sheet.dataset.controlsBound === '1') return;
  sheet.dataset.controlsBound = '1';

  const close = sheet.querySelector('.mx-close');
  if (close) close.addEventListener('click', e => {
    e.stopPropagation();
    sheet.classList.remove('show');
  });
  const agree = $('#consentAgree');
  if (agree) agree.addEventListener('click', () => {
    try { localStorage.setItem('munea.consent.crossborder', new Date().toISOString()); } catch (e) {}
    try { trackProductEvent('crossborder_consent_given', {}); } catch (e) {}
    sheet.classList.remove('show');
    connectCall();
  });
  const detail = $('#consentDetail');
  if (detail) detail.addEventListener('click', e => {
    e.preventDefault();
    sheet.classList.remove('show');
    openInAppReader('privacy', { returnToConsent: true });
  });
  const readerBack = $('#readerBack');
  if (readerBack && readerBack.dataset.controlsBound !== '1') {
    readerBack.dataset.controlsBound = '1';
    readerBack.addEventListener('click', closeInAppReader);
  }
}
document.addEventListener('DOMContentLoaded', setupCriticalConsentControls);

// 資料使用同意畫面：第一次開 App（開場三頁之後）或條款版本更新後的下一次開啟會出現。
// 「不同意」＝停在這一頁、什麼都不蒐集也不存；已登入的人另外給「登出並清除這支手機的資料」。
function showDataConsentIfNeeded() {
  const sheet = $('#dataConsentSheet');
  if (!sheet || isStaticPreview() || hasDataConsent()) return false;
  const ask = $('#dataConsentAsk');
  const declined = $('#dataConsentDeclined');
  if (ask) ask.hidden = false;
  if (declined) declined.hidden = true;
  sheet.classList.add('show');
  return true;
}
function setupDataConsentControls() {
  const sheet = $('#dataConsentSheet');
  if (!sheet || sheet.dataset.controlsBound === '1') return;
  sheet.dataset.controlsBound = '1';
  const ask = $('#dataConsentAsk');
  const declined = $('#dataConsentDeclined');
  const signedInNote = $('#dataConsentDeclinedSignedIn');
  const signOutBtn = $('#dataConsentSignOut');
  const isSignedIn = () => { try { return authState().status === 'signed-in'; } catch (e) { return false; } };
  const agree = $('#dataConsentAgree');
  if (agree) agree.addEventListener('click', () => {
    storageSet(DATA_CONSENT_KEY, JSON.stringify({ version: DATA_CONSENT_VERSION, agreedAt: new Date().toISOString() }));
    sheet.classList.remove('show');
    try { window.dispatchEvent(new CustomEvent('munea:data-consent-given')); } catch (e) {}   // 同意前點的通知，現在才帶他過去
    try { trackProductEvent('data_consent_given', { consentVersion: DATA_CONSENT_VERSION }); } catch (e) {}
    // 同意前排隊等著的請求聽到上面那個通知就自己接著送，這裡不重新載入（重載會把開場動畫再播一次）。
    preDialConnWarm('consent');
  });
  const decline = $('#dataConsentDecline');
  if (decline) decline.addEventListener('click', () => {
    const signedIn = isSignedIn();
    if (signedInNote) signedInNote.hidden = !signedIn;
    if (signOutBtn) signOutBtn.hidden = !signedIn;
    if (ask) ask.hidden = true;
    if (declined) declined.hidden = false;
  });
  const back = $('#dataConsentBack');
  if (back) back.addEventListener('click', () => {
    if (declined) declined.hidden = true;
    if (ask) ask.hidden = false;
  });
  if (signOutBtn) signOutBtn.addEventListener('click', async () => {
    signOutBtn.disabled = true;
    dataConsentDropped += 1;
    try { await signOutAuth(); } catch (e) {}
    try { clearAccountScopedLocalData(); } catch (e) {}
    signOutBtn.disabled = false;
    if (signedInNote) signedInNote.hidden = true;
    signOutBtn.hidden = true;
    toast(muneaT('consent.declinedCleared', '已登出，這支手機上的資料清掉了。'));
  });
  const detail = $('#dataConsentDetail');
  if (detail) detail.addEventListener('click', e => {
    e.preventDefault();
    sheet.classList.remove('show');
    openInAppReader('privacy', { returnToConsent: 'data' });
  });
}
document.addEventListener('DOMContentLoaded', setupDataConsentControls);

function init() {
  // 體驗捷徑：網址帶 ?voiceUrl= / ?avatarUrl= → 寫進本機設定後生效（一鍵體驗 bat 用）
  // 上架的 App 不認任何網址捷徑（devShortcutsAllowed，資安檢測 F4）
  if (devShortcutsAllowed()) try {
    if (new URLSearchParams(location.search).get('debug')) document.body.classList.add('debug');
    const _q = new URLSearchParams(location.search);
    if (_q.get('voiceUrl') !== null) localStorage.setItem('munea.liveVoiceUrl', _q.get('voiceUrl'));
    if (_q.get('avatarUrl') !== null) localStorage.setItem('munea.avatarUrl', _q.get('avatarUrl'));
    if (_q.get('brainUrl') !== null) localStorage.setItem('munea.brainUrl', _q.get('brainUrl'));
    if (_q.get('faceEngine') !== null) localStorage.setItem('munea.faceEngine', _q.get('faceEngine'));   // 換臉引擎捷徑：?faceEngine=flashhead / ditto（空字串=回預設）
    // 視覺檢查台（機器人測試員的眼睛）：?callmock=1 ＝ 直接擺出「通話中」畫面（全身合成+live 狀態），
    // 拍照模式瀏覽器拍圖驗「滿版/無紗/無框」——不連線、不出聲、純畫面。
    if (_q.get('callmock') === '1' || _q.get('photomock') === '1') setTimeout(() => { try {
      document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
      const _c = document.getElementById('chat'); _c.classList.add('active'); _c.dataset.state = 'speaking';
      if (_q.get('callmock') === '1') {   // callmock=活臉層；photomock=純底圖照片層（看有沒有上下漸層紗）
        const _f = document.getElementById('fhFrame'); if (_f) _f.hidden = false;
        document.querySelector('#chat .face-bg').classList.add('livevid');
      }
    } catch (e) {} }, 600);
  } catch (e) {}
  // 內頁真版印章：通話畫面角落顯示網頁內容真版本（防 iOS 外殼標籤新、內頁舊）。
  // 2026-07-18 Edward 拍板 A：只有開發包／我們自己在瀏覽器測時顯示，正式包一律藏——
  // 這是給打包驗版用的除錯標籤，長輩看到只會困惑（正式包＝沒有 MUNEA_DEV_CONFIG）。
  try {
    const _vs = document.getElementById('webVerStamp');
    if (_vs && window.MuneaVersion) {
      const _showStamp = (typeof isDeveloperBypassAllowed === 'function' && isDeveloperBypassAllowed())
        || (typeof isPackagedApp === 'function' && !isPackagedApp());
      _vs.textContent = _showStamp
        ? muneaT('version.webBuild', 'Web v{version}', { version: MuneaVersion.current })
        : '';
    }
  } catch (e) {}
  window.addEventListener('munea:medication-change', handleMedicationChange);
  window.addEventListener('munea:medication-change', () => { if ($('#medTodayModal.show')) renderMedToday(); });
  const __pullPromise = Promise.resolve(syncPullAll());
  const __medicationPromise = __pullPromise.then(configureMedicationService);
  refreshServerPlanEntitlement();
  refreshServerCredits();
  checkSafetyContactAssignment();
  if (_familySyncTimer) clearInterval(_familySyncTimer);
  _familySyncTimer = setInterval(() => { try { syncPullAll(); } catch (e) {} }, 120000);   // 家人動態每 2 分鐘拉一次（傳話/告警跨裝置到達）
  if (!_familyVisibilityBound) {
    _familyVisibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      syncPullAll({ minIntervalMs: 30000 });
      // 回到前景時也重新確認會員身分與點數（2026-07-30 Edward 抓到）。
      // 原本只有「完全關掉 App 再開」「換帳號」「點進管理方案」這三種時機才問伺服器，
      // 所以後台改了方案、手機切回來卻還是舊身分——顯示的是本機記著的值，它根本沒問過。
      // 30 秒節流，避免切來切去一直打。
      // 方案那一題的 30 秒只算「真的問到」的那一次（2026-12-04）：上一次被跳過或沒問到，回來就再問。
      if (!planConfirmedRecently(30000)) {
        try { void refreshServerPlanEntitlement(); } catch (e) {}
      }
      const now = Date.now();
      if (now - _lastPlanRecheckAt >= 30000) {
        _lastPlanRecheckAt = now;
        try { void refreshServerCredits(); } catch (e) {}
      }
    });
  }
  applyTaskAccessibilityLabels();
  syncCompanionUI();
  setupHscrollHints();
  renderPoints();
  updateMedCount();
  renderVisitTask();
  if (window.MuneaHealth) window.MuneaHealth.boot(); // 之前連過 Apple 健康就靜默帶回今天步數
  renderFamilyFeed();
  if ($('#famFeedBody')) $('#famFeedBody').addEventListener('click', e => {
    const rm = e.target.closest('[data-remove]');
    if (rm) { removeFamilyFeedItem(+rm.dataset.remove); return; }
    const rp = e.target.closest('[data-report]');
    if (rp) reportFamilyFeedItem(+rp.dataset.report, rp);
  });
  setupHomeCard();
  if (location.hash.slice(1) === 'pick') {
    const sheet = $('#companionSheet');
    const mask = sheet && sheet.closest('.modal-mask');
    if (mask) { showView('settings'); mask.classList.add('show'); }
  }
  // 關閉聊聊（X）＝有通話先掛斷結算，再回首頁；沒通話就直接回
  if ($('#chatExit')) $('#chatExit').addEventListener('click', () => {
    if (callConnected || callDialing || callPreflightPending) {   // 排隊／前置中離開也要真取消，不留幽靈佔位
      const wasConnected = callConnected;
      LiveVoice.stop(); completeChatSession(wasConnected ? 'user_ended' : 'user_cancelled'); chatOpened = false; setCallToggle(false); if (window.__muneaStopListen) window.__muneaStopListen();
      if (wasConnected) {
        try { const n = +(localStorage.getItem('munea.stat.chatsCompleted') || 0) + 1; localStorage.setItem('munea.stat.chatsCompleted', String(n)); } catch (e2) {}
        setTimeout(() => window.__muneaMaybeAskReview('chat_completed'), 800);   // 自己掛斷＝好好聊完 → 開心時刻
      }
    }
    FaceWave.stop();
    showView('home');
  });
  // Android 返回鍵（2026-12-15）：原本在 App 裡完全沒作用——關不了彈窗、退不了子頁，
  // Android 的人會以為 App 當掉。規矩＝「關掉最上面那一層」，而且一律去按那一層自己的關閉鍵，
  // 讓各頁原本的收尾（例如條款看完回同意窗、聊聊離開先結算）照跑，不另寫一套。
  // 由上到下：置中小窗 → 藥品大圖 → 底部彈窗 → 全螢幕子頁 → 家人子頁 → 連接裝置／聊聊 → 其他分頁回首頁 → 首頁才把 App 收到背景。
  // 通話中按返回不掛斷（誤觸一次就斷線太傷），畫面上的 X 才是離開。iPhone 沒有這顆鍵，不受影響。
  function handleBackKey() {
    const shown = el => !!el && el.getClientRects().length > 0;
    const press = el => { if (shown(el)) { el.click(); return true; } return false; };
    // 資料同意只能選「同意」或「不同意」，返回鍵不可以繞過去（那一頁本來就沒有關閉鍵）：照首頁的做法收到背景
    const consent = document.getElementById('dataConsentSheet');
    if (consent && consent.classList.contains('show')) return 'minimize';
    for (const id of ['mm-pts', 'mm-upsell', 'mm-popup']) {
      const pop = document.getElementById(id);
      if (pop) { pop.click(); if (document.getElementById(id)) pop.remove(); return 'popup'; }
    }
    const lightbox = document.getElementById('medLightbox');   // 動態建立的，不在 index.html 裡
    if (lightbox && lightbox.classList.contains('show')) { if (!press(lightbox.querySelector('.mlb-close'))) lightbox.classList.remove('show'); return 'lightbox'; }
    const masks = $$('.modal-mask.show');
    if (masks.length) {
      const mask = masks[masks.length - 1];
      const closer = [...mask.querySelectorAll('.mx-close, .auth-close, [id$="Close"], [id$="CloseX"], [id$="CloseBtn"]')].find(shown);
      if (closer) closer.click();
      if (mask.classList.contains('show')) mask.dispatchEvent(new MouseEvent('click', { bubbles: true }));   // 沒有關閉鍵的，等同點外面
      if (mask.classList.contains('show')) mask.classList.remove('show');
      return 'sheet';
    }
    const pages = $$('.reader-page.show');
    if (pages.length) {
      const page = pages[pages.length - 1];
      const closer = [...page.querySelectorAll('.nav-back, .sub-x')].find(shown);
      if (closer) closer.click();
      if (page.classList.contains('show')) { page.classList.remove('show'); page.setAttribute('aria-hidden', 'true'); }
      return 'page';
    }
    const onboarding = document.getElementById('onboarding');
    if (onboarding && !onboarding.hidden) return 'minimize';
    const active = document.querySelector('.screen.active');
    const id = active ? active.id : 'home';
    if (id === 'chat') {
      if (callConnected || callDialing || callPreflightPending) return 'in-call';
      return press($('#chatExit')) ? 'chat' : 'minimize';
    }
    if (id === 'connect') return press($('#connectBack')) ? 'connect' : 'minimize';
    if (id === 'family') {
      if (press(document.querySelector('#viewMood.active #moodBack'))) return 'family-sub';
      if (press(document.querySelector('#viewPerson.active #personBack'))) return 'family-sub';
      if (press(document.querySelector('#viewBook.active #bookBack'))) return 'family-sub';
    }
    if (id !== 'home') { showView('home'); return 'home'; }
    return 'minimize';
  }
  window.__muneaHandleBackKey = handleBackKey;   // 給檢查與網頁預覽實走用；不是使用者入口
  try {
    const cap = window.Capacitor;
    const appPlugin = cap && cap.Plugins && cap.Plugins.App;
    const isAndroid = !!(cap && typeof cap.getPlatform === 'function' && cap.getPlatform() === 'android');
    if (isAndroid && appPlugin && typeof appPlugin.addListener === 'function') {
      appPlugin.addListener('backButton', () => {
        let result = 'minimize';
        try { result = handleBackKey(); } catch (e) {}   // 出錯就當首頁處理（收到背景），不寫系統日誌
        if (result === 'minimize' && typeof appPlugin.minimizeApp === 'function') { try { appPlugin.minimizeApp(); } catch (e) {} }
      });
    }
  } catch (e) {}
  setupReleaseRetry();   // 上次掛斷沒送到的結帳，在這裡補送
  // iOS WebView 在音訊路由／系統面板切換時可能短暫 hidden。舊版立刻 click 掛斷，會把
  // 短暫切換誤當成使用者離開。改成穩定背景 5 秒才收線；回前景就取消。
  let _hangupOnLeaveT = null;
  const _cancelHangupOnLeave = () => { clearTimeout(_hangupOnLeaveT); _hangupOnLeaveT = null; };
  const _hangupOnLeave = (source = 'visibility_hidden') => {
    _cancelHangupOnLeave();
    if (!(callConnected || callDialing || callPreflightPending)) return;
    _hangupOnLeaveT = setTimeout(() => {
      _hangupOnLeaveT = null;
      if (document.visibilityState !== 'hidden') return;
      try { trackProductEvent('voice_background_release', { source, hiddenMs: 5000 }); } catch (e) {}
      try { releaseCallForBackground(source); } catch (e) {}
    }, 5000);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') _hangupOnLeave('visibility_hidden');
    else { _cancelHangupOnLeave(); try { LiveVoice._resumeAudio(); } catch (e) {} LiveVoice._foregroundAt = Date.now(); try { showBackgroundReleaseNotice(); } catch (e) {} }
  });
  window.addEventListener('pagehide', () => _hangupOnLeave('pagehide'));
  // 忙線／失敗卡按鈕：排隊＝取消排隊（走通話鍵同一條取消線）；登入失效＝重新登入；
  // 聽不到你的聲音＝再試一次（重新開始收音，2026-11-09 取代原本跳系統文字輸入框的做法）；其餘＝知道了、收卡
  if ($('#busyCardBtn')) $('#busyCardBtn').addEventListener('click', () => {
    const card = $('#busyCard'); const action = card && card.dataset.action;
    hideBusyCard();
    if (action === 'cancel' && !callConnected && (callDialing || callPreflightPending)) { try { $('#callToggle').click(); } catch (e) {} }
    else if (action === 'reopen-auth') { setTimeout(() => { try { openAuthSheet(); } catch (e2) {} }, 0); }
    else if (action === 'retry-microphone') { setTimeout(() => { try { startVoiceCapture(); } catch (e2) {} }, 0); }
  });
  // 分鐘用完時的那顆鍵：走現有的方案頁／加買分鐘，不碰撥號
  if ($('#chatOutBtn')) $('#chatOutBtn').addEventListener('click', () => { const door = $(circlePlan() === 'free' ? '#managePlanBtn' : '#topUpBtn'); if (door) door.click(); });
  if ($('#callToggle')) $('#callToggle').addEventListener('click', () => {
    // 撥通中（含排隊／前置連線）再按一次＝取消撥號、回到待機
    if ((callDialing || callPreflightPending) && !callConnected) {
      LiveVoice.stop(); FaceWave.stop(); completeChatSession('user_cancelled'); chatOpened = false;
      setCallToggle(false); stopCallTimer();
      const chatEl = document.getElementById('chat'); if (chatEl) chatEl.dataset.state = 'idle';
      setFaceState('idle'); if (window.__muneaStopListen) window.__muneaStopListen();
      FaceIdle.start();
      return;
    }
    // 訪客按「開始通話」＝立刻跳登入，不要先問跨境同意／聊天話題再回頭要他登入（那順序很莫名）。
    // connectCall 開頭也有同一道關卡兜底，這裡是為了把提示提早到第一次點擊。
    if (!callConnected && !isLoggedIn()) {
      requireLogin(muneaT(
        'auth.chatSignInRequired',
        '請先使用 Google 或 Apple 登入才能使用聊聊。登入後送你 5 分鐘。',
      ), 'chat');
      return;
    }
    if (!callConnected && !localStorage.getItem('munea.consent.crossborder')) { $('#consentSheet').classList.add('show'); return; }
    // 第一次開聊前輕問一次「想聊什麼話題」（可跳過、之後在設定隨時改；只問這一次）
    if (!callConnected && !localStorage.getItem('munea.interestsAsked') && !loadInterests().length && window.__muneaOpenInterests) { window.__muneaOpenInterests(true); return; }
    if (!callConnected) { connectCall(); }
    else { LiveVoice.stop(); FaceWave.stop(); completeChatSession('user_ended'); chatOpened = false; setCallToggle(false); if (window.__muneaStopListen) window.__muneaStopListen(); FaceIdle.start(); }
  });
  // 通話結束卡：按「好」收起；再按通話鍵或離開聊聊也一併收起（另掛監聽，不動通話鍵本身的邏輯）
  if ($('#callEndOk')) $('#callEndOk').addEventListener('click', () => hideCallEndCard());
  if ($('#callToggle')) $('#callToggle').addEventListener('click', () => hideCallEndCard());
  if ($('#chatExit')) $('#chatExit').addEventListener('click', () => hideCallEndCard());
  if ($('#captionToggle')) $('#captionToggle').addEventListener('click', () => {
    captionsOn = !captionsOn;
    try { localStorage.setItem('munea.captions', captionsOn ? '1' : '0'); } catch (e) {}
    applyCaptionState();
    toast(captionsOn
      ? muneaT('voice.caption.enabled', '字幕已開啟')
      : muneaT('voice.caption.disabled', '字幕已關閉'));
  });
  applyCaptionState();
  localizeChatControls();
  localizeMedicationSurfaces();
  enableSheetDrag();               // 所有彈窗支援下拉關閉手勢
  refreshTaskProgress();
  renderFamilyFeed();
  applyDeveloperBypass();
  setupAuthControls();
  setupAiProviderConsentControls();
  if (window.MuneaAuth && typeof window.MuneaAuth.init === 'function') {
    const authInit = window.MuneaAuth.init();
    window.addEventListener('online', () => { syncPullAll({ minIntervalMs: 0 }); });   // 網路回來就先補送，不等兩分鐘那一輪
    // 登入結果出來後方案卡也要重畫一次：開 App 時可能先用了快照，得照真正的登入結果收回或保留
    const afterAuth = () => { updateAuthUI(); try { if (window.__muneaRenderPlanCard) window.__muneaRenderPlanCard(); } catch (e) {} };
    // 用藥卡開 App 時先照「上次登入的人」那份畫（medication.js）；登入狀態確認完其實沒登入（過期、被登出）就換回訪客那份。
    // 有登入的那條由下面 munea:auth-state 的 configureMedicationService() 接手。
    const settleMedicationScope = () => {
      try { if (!isLoggedIn() && window.MuneaMedication && window.MuneaMedication.scope() !== 'guest') configureMedicationService(); } catch (e) {}
    };
    if (authInit && typeof authInit.then === 'function') authInit.then(afterAuth).catch(afterAuth).then(settleMedicationScope);
  }
  window.addEventListener('munea:auth-state', e => {
    const detail = e.detail || {};
    updateAuthUI();
    if (detail.status === 'signed-in') {
      restoreCreditSnap();
      try { if (window.__muneaRenderPlanCard) window.__muneaRenderPlanCard(); } catch (err) {}
      closeAuthSheet();
      // 登入狀態讀出來了 → 補問一次方案（2026-12-04）。開 App 那一次通常比登入狀態早，被跳過了；
      // 以前這裡只補問分鐘數，所以後台改了方案、完全重開 App 還是舊的。
      // 開 App 時這個事件常連來兩次（讀出登入狀態、驗完登入證各一次）：30 秒內同一個人已經問到就不重問。
      if (!planConfirmedRecently(30000)) void refreshServerPlanEntitlement();
      syncAccountBootstrap('create', { reason: 'auth_signed_in', force: true })
        .then(result => { if (result && result.ok) refreshServerCredits(); return syncPersonProfileCloud(); })
        .then(() => { maybeShowFirstRunProfilePrompt(); renderFreeMemberBadge(); })
        .catch(() => {});
    } else {
      POINTS.serverRemaining = null;
      resetCreditMeta();
      if (CREDIT_SNAP_DROP_EVENTS.includes(detail.event)) clearCreditSnap();
      renderPoints();
      try { if (window.__muneaRenderPlanCard) window.__muneaRenderPlanCard(); } catch (e) {}
    }
    if (detail.status === 'signed-in') {
      try { if (window.MuneaHealth && typeof window.MuneaHealth.refresh === 'function') window.MuneaHealth.refresh(); } catch (e) {}
    }
    configureMedicationService();
  });
  if (companionRetiredOnBoot) noteRetiredCompanionMigration();
  loadCompanionProfileFromBackend().finally(() => {
    if (storageGet(ONBOARDING_COMPLETED_KEY) === 'true' || storageGet(ACCOUNT_BOOTSTRAP_KEY) === 'pending-auth') {
      syncAccountBootstrap('create', { reason: 'app_init' });
    }
  });
  avatarRuntime.setState('idle');
  $('#tabBar').addEventListener('click', e => { const b = e.target.closest('.tab-btn'); if (b) showView(b.dataset.view); });
  // 分頁列的字換語言、換字級、螢幕轉向時寬度會變，黑膠囊跟著重新對位
  if (window.ResizeObserver) {
    const tabPillObserver = new ResizeObserver(() => syncTabPill());
    tabPillObserver.observe($('#tabBar'));
    $$('.tab-btn').forEach(b => tabPillObserver.observe(b));
  } else window.addEventListener('resize', syncTabPill);
  syncTabPill();
  renderAiDiagnostics();
  if ($('#aiDevRefresh')) $('#aiDevRefresh').addEventListener('click', () => refreshAiDiagnostics());

  // 首頁「跟寧寧聊聊」＝ 進全屏臉「待命」；使用者自己按「開始通話」才啟動、才開始扣點（Edward 7/7：不自動通話）
  if ($('#startCall')) $('#startCall').addEventListener('click', () => {
    // 訪客直接進聊聊頁（Edward 2026-07-30），登入關卡留到頁內按「開始通話」那一刻。
    // 已登入的人維持原本的點數／方案把關——先擋在首頁，免得進去了才發現沒點數可撥。
    if (isLoggedIn()) {
      if (window.MMPLAN && window.MMPLAN.isFree()) { if (window.MMPLAN.chatRemainSec() <= 0) { muneaFreeUpsell(); return; } }
      else if (typeof ptsLeft === 'function' && ptsLeft() <= 0) { __muneaShowPointsPopup(); return; }
    }
    showView('chat');
  });
  // （提醒改為彈窗版；埋點併入 B1 排程處理器）

  // 連接裝置（狀態頁資料條 / 設定裝置區 → 串接三方裝置引導）
  if ($('#setDevices')) $('#setDevices').addEventListener('click', () => { window.__connectFrom = 'settings'; showView('connect'); });
  if ($('#companionRow')) $('#companionRow').addEventListener('click', () => $('#companionSheet').classList.add('show'));
  if ($('#companionCloseBtn')) $('#companionCloseBtn').addEventListener('click', () => $('#companionSheet').classList.remove('show'));
  if ($('#quizCloseX')) $('#quizCloseX').addEventListener('click', () => $('#quizModal').classList.remove('show'));
  if ($('#companionSheet')) $('#companionSheet').addEventListener('click', e => { if (e.target === $('#companionSheet')) $('#companionSheet').classList.remove('show'); });
  const RT_DEF = { b: '07:30', l: '12:00', d: '18:00', s: '22:00' };
  function loadRoutine() { try { return Object.assign({}, RT_DEF, JSON.parse(localStorage.getItem('munea.routine') || '{}')); } catch (e) { return Object.assign({}, RT_DEF); } }
  function saveRoutine(rt) { try { localStorage.setItem('munea.routine', JSON.stringify(rt)); } catch (e) {} syncPush('routine', rt); if (window.MuneaNotify) window.MuneaNotify.sync(); }
  function shiftTime(t, mins) {
    let [h, m] = t.split(':').map(Number);
    let total = (h * 60 + m + mins + 1440) % 1440;
    return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
  }
  let _pfPendingAvatar = '';
  const PF_DEF = { name: '', nick: '', birth: '', city: '', country: '', updatedAt: '' };   // 7/9 正式化：不再預設示範身分（陳秀英/阿嬤）——空欄位＋提示字自己填；updatedAt 給雲端合併判斷「較新者勝」用（2026-07-24）
  function loadPersonProfile() { try { return Object.assign({}, PF_DEF, JSON.parse(localStorage.getItem('munea.personProfile') || '{}')); } catch (e) { return Object.assign({}, PF_DEF); } }
  // 所在地：不叫長輩填表——聊天講過一次她就記起來（2026-07-31 Edward 拍板）。
  // 這裡只做兩件事：把她記得的顯示出來、讓他改得掉（個資法：用戶有權查看與更正）。
  // 各國行政區清單沒有消失，只是換了用途——從「給用戶挑」變成引擎那側
  // 「聽到的地名對回哪個縣市」的對照（世田谷区→東京都才報得出天氣）。
  function fillPfLocation(city) {
    const box = $('#pfCityFree');
    if (box) box.value = (city || '').trim();
    const hint = $('#pfLocationHint');
    if (hint) {
      hint.textContent = (city || '').trim()
        ? muneaT('profile.locationEditHint', '打錯或搬家了，在這裡改就好')
        : muneaT('profile.locationNotYet', '還沒聊到——聊天時說一次就好，就會記起來');
    }
  }
  function pfLocationValue() { return (($('#pfCityFree') && $('#pfCityFree').value) || '').trim(); }
  function pfCountryValue() { return (loadPersonProfile().country || '').toUpperCase(); }
  // 舊資料相容：以前存的是「台北市大安區」這種合成字串，拆回縣市＋區給雲端欄位用。
  // 拆不出來也沒關係——整串原文照樣送上去，引擎那側自己會對照。
  function parsePfCity(city) {
    const text = (city || '').trim();
    const book = (window.MUNEA_REGIONS && window.MUNEA_REGIONS.TW) || null;
    if (!text || !book) return { county: '', district: text };
    for (const county of Object.keys(book.regions)) {
      if (text.indexOf(county) === 0) {
        return { county, district: text.slice(county.length).replace(/^[,\s]+/, '') };
      }
    }
    return { county: '', district: text };
  }

  function fillPersonProfile() {
    const p = loadPersonProfile();
    if ($('#pfName')) $('#pfName').value = p.name;
    if ($('#pfNick')) $('#pfNick').value = p.nick;
    const ys = $('#pfBirthY'), ms = $('#pfBirthM');
    if (ys && !ys.options.length) {
      const nowY = new Date().getFullYear();
      let yh = '';
      for (let y = nowY - 5; y >= 1920; y--) yh += '<option value="' + y + '">' + muneaT('profile.yearOption', '{year} 年', { year: y }) + '</option>';
      ys.innerHTML = yh;
      let mh = '';
      for (let m = 1; m <= 12; m++) mh += '<option value="' + m + '">' + muneaT('profile.monthOption', '{month} 月', { month: m }) + '</option>';
      ms.innerHTML = mh;
    }
    const mt = String(p.birth || '').match(/(19|20)(\d{2}).*?(\d{1,2})/);
    if (ys) ys.value = mt ? mt[1] + mt[2] : '1954';
    if (ms) ms.value = mt ? String(+mt[3]) : '3';
    fillPfLocation(p.city);
    _pfPendingAvatar = p.avatar || '';
    if (typeof renderPfAvatar === 'function') renderPfAvatar(p.avatar, p.nick);
  }
  // 個人資料上雲同步（開帳與個人資料重整 2026-07-24 拍板）：本機 schema（birth="YYYY 年 M 月"字串、
  // city=縣市＋區合併字串）跟 Brain /person-profile 的結構化欄位（birthYear/birthMonth/county/district）
  // 互轉，換裝置登入同帳號資料都在；照片不上雲（沿用需求單拍板）。
  function personProfileToCloudPayload(p) {
    const my = p || loadPersonProfile();
    const ym = String(my.birth || '').match(/(\d{4}).*?(\d{1,2})/);
    const loc = parsePfCity(my.city || '');
    return {
      name: my.name || '',
      nick: my.nick || '',
      birthYear: ym ? parseInt(ym[1], 10) : null,
      birthMonth: ym ? parseInt(ym[2], 10) : null,
      county: loc.county || '',
      district: loc.district || '',
      country: (my.country || '').toUpperCase() || '',
      updatedAt: my.updatedAt || '',
    };
  }
  function cloudProfileToLocal(cloud, existing) {
    const base = existing || loadPersonProfile();
    const cloudCountry = (cloud.country || base.country || '').toUpperCase();
    // 中日地名直接相連、西英中間空白（跟 pfLocationValue 同一條規矩）
    const cityJoin = (cloudCountry === 'JP' || cloudCountry === 'TW' || !cloudCountry) ? '' : ' ';
    const city = cloud.county ? (cloud.county + (cloud.district ? cityJoin + cloud.district : '')) : base.city;
    const birth = cloud.birthYear ? (cloud.birthYear + ' 年 ' + (cloud.birthMonth || 1) + ' 月') : base.birth;
    return Object.assign({}, base, {
      name: cloud.name || base.name,
      nick: cloud.nick || base.nick,
      birth: birth,
      city: city,
      country: cloudCountry || base.country || '',
      updatedAt: cloud.updatedAt || base.updatedAt,
    });
  }
  function pushPersonProfileToCloud(p) {
    if (isStaticPreview() || usesDevelopmentDirectCall() || !isLoggedIn()) return Promise.resolve(null);
    return brainPost('/person-profile', { action: 'save', profile: personProfileToCloudPayload(p) }).catch(() => null);
  }
  let _personProfileCloudSyncPromise = null;
  // 開機／登入後跑一次：雲端有較新資料就合併回本機（換裝置場景）；
  // 本機比雲端新（或雲端根本沒資料）就把本機資料補上雲（既有用戶/離線先存的場景）。
  function syncPersonProfileCloud() {
    if (isStaticPreview() || usesDevelopmentDirectCall() || !isLoggedIn()) return Promise.resolve(null);
    if (_personProfileCloudSyncPromise) return _personProfileCloudSyncPromise;
    _personProfileCloudSyncPromise = (async () => {
      try {
        const resp = await brainPost('/person-profile', { action: 'load' });
        const cloud = resp && resp.ok && resp.profile ? resp.profile : null;
        const local = loadPersonProfile();
        const localAt = local.updatedAt ? (Date.parse(local.updatedAt) || 0) : 0;
        const cloudAt = cloud && cloud.updatedAt ? (Date.parse(cloud.updatedAt) || 0) : 0;
        const cloudHasData = !!(cloud && (cloud.nick || cloud.name || cloud.county || cloud.birthYear));
        const localHasData = personProfileHasData(local);
        if (cloudHasData && cloudAt >= localAt) {
          const merged = cloudProfileToLocal(cloud, local);
          try { localStorage.setItem('munea.personProfile', JSON.stringify(merged)); } catch (e) {}
          if (typeof applyUserAvatar === 'function') applyUserAvatar();
          return merged;
        }
        if (localHasData && (!cloudHasData || localAt > cloudAt)) {
          if (!local.updatedAt) {
            local.updatedAt = new Date().toISOString();
            try { localStorage.setItem('munea.personProfile', JSON.stringify(local)); } catch (e) {}
          }
          await pushPersonProfileToCloud(local);
          return local;
        }
        return local;
      } catch (e) {
        return null;
      }
    })();
    return _personProfileCloudSyncPromise.finally(() => { _personProfileCloudSyncPromise = null; });
  }
  // 首登一次性彈個人資料卡（Edward 2026-07-24 拍板）：關掉首登視覺（banner＋跳過鈕），
  // 回到「一般模式」（設定頁點『個人資料』進來時用的就是這個乾淨版）。
  function closeProfileFirstRunUi() {
    const banner = $('#pfFirstRunBanner'); if (banner) banner.hidden = true;
    const disclosure = $('#pfFirstRunDisclosure'); if (disclosure) disclosure.hidden = true;
    const skip = $('#pfSkipBtn'); if (skip) skip.hidden = true;
    const modal = $('#profileModal'); if (modal) modal.classList.remove('pf-first-run');
  }
  function openProfileModalFirstRun() {
    fillPersonProfile();
    // 名稱預填：Google/Apple 帳號帶的名字（使用者還沒填過個人資料時，這是唯一能預填的來源）。
    try {
      const st = authState();
      const nameInput = $('#pfName');
      if (nameInput && !nameInput.value && st && st.name) nameInput.value = String(st.name).trim().slice(0, 12);
    } catch (e) {}
    const banner = $('#pfFirstRunBanner');
    if (banner) {
      banner.textContent = muneaT('profile.firstRunBanner', '填了這些，{companion}會用你習慣的稱呼、合你的節奏跟你說話，也能報你那邊的天氣。', { companion: cname() });
      banner.hidden = false;
    }
    // 沙利曼 Gate 5：資料在按「存好」當下就上傳，告知必須早於上傳（放在存好鈕正上方），
    // 不能只靠聊聊前的同意卡把關——那時個人資料早就已經存過雲了。
    const disclosure = $('#pfFirstRunDisclosure'); if (disclosure) disclosure.hidden = false;
    const skip = $('#pfSkipBtn'); if (skip) skip.hidden = false;
    const modal = $('#profileModal');
    if (modal) { modal.classList.add('pf-first-run'); modal.classList.add('show'); }
    storageSet(PERSON_PROFILE_PROMPT_KEY, 'true');
    try { trackProductEvent('person_profile_first_prompt_shown', {}); } catch (e) {}
  }
  // 登入成功＋帳號 bootstrap＋雲端個人資料合併都跑完才判斷要不要彈：
  // 已問過＝不管；還沒問過但（本機或剛從雲端合併回來的）資料已經有內容＝視同舊用戶問過，靜靜補記旗標、不彈；
  // 真的全空白才是「首登真新用戶」，這時才彈。
  function maybeShowFirstRunProfilePrompt() {
    if (!isLoggedIn()) return;
    if (storageGet(PERSON_PROFILE_PROMPT_KEY) === 'true') { syncProfileNudge(); return; }
    if (personProfileHasData(loadPersonProfile())) {
      storageSet(PERSON_PROFILE_PROMPT_KEY, 'true');
      syncProfileNudge();
      return;
    }
    openProfileModalFirstRun();
  }
  if ($('#pfSaveBtn')) $('#pfSaveBtn').addEventListener('click', () => {
    const p = {
      name: ($('#pfName').value || '').trim() || PF_DEF.name,
      nick: ($('#pfNick').value || '').trim() || PF_DEF.nick,
      birth: ($('#pfBirthY') && $('#pfBirthY').value ? $('#pfBirthY').value + ' 年 ' + $('#pfBirthM').value + ' 月' : PF_DEF.birth),
      city: pfLocationValue() || PF_DEF.city,
      country: pfCountryValue(),
      avatar: _pfPendingAvatar,
      updatedAt: new Date().toISOString(),
    };
    try { localStorage.setItem('munea.personProfile', JSON.stringify(p)); } catch (e) {}
    if (typeof applyUserAvatar === 'function') applyUserAvatar();
    pushPersonProfileToCloud(p);
    closeProfileFirstRunUi();
    storageSet(PERSON_PROFILE_PROMPT_KEY, 'true');
    syncProfileNudge();
    renderHomeGreeting();   // 剛填好的稱呼馬上叫得出來
    $('#profileModal').classList.remove('show');
    toast(p.name ? muneaT('profile.savedWithName', '存好了，{name}，資料我記著。', { name: p.name }) : muneaT('profile.savedToast', '存好了，資料我記著。'));
  });
  if ($('#pfSkipBtn')) $('#pfSkipBtn').addEventListener('click', () => {
    closeProfileFirstRunUi();
    storageSet(PERSON_PROFILE_PROMPT_KEY, 'true');
    $('#profileModal').classList.remove('show');
    syncProfileNudge();
    try { trackProductEvent('person_profile_first_prompt_skipped', {}); } catch (e) {}
  });
  // 2026-07-28：獨立小卡的「點卡片」與「關閉 X」兩顆事件隨小卡一起退役——
  // 提醒 2026-12-19 起是寧寧卡其中一則（buildHomeSlides 的 profile），點「去填寫」開同一張 #profileModal。
  if ($('#profileRow')) $('#profileRow').addEventListener('click', () => { fillPersonProfile(); $('#profileModal').classList.add('show'); });
  if ($('#profileClose')) $('#profileClose').addEventListener('click', () => $('#profileModal').classList.remove('show'));
  if ($('#profileModal')) $('#profileModal').addEventListener('click', e => { if (e.target === $('#profileModal')) $('#profileModal').classList.remove('show'); });
  function renderPfAvatar(av, nick) {
    const box = $('#pfAvatar'); if (!box) return;
    box.style.backgroundImage = av ? 'url(' + av + ')' : '';
    box.classList.toggle('has-photo', !!av);
    if ($('#pfAvatarClear')) $('#pfAvatarClear').hidden = !av;
  }
  function resizeAvatar(file, cb, onErr) {
    if (!looksLikeImage(file)) { if (onErr) onErr(); return; }
    const r = new FileReader();
    r.onerror = () => { if (onErr) onErr(); };
    r.onload = () => { const img = new Image(); img.onload = () => { try { const max = 320; let w = img.width, h = img.height; const sc = Math.min(max / w, max / h, 1); const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(w * sc)); cv.height = Math.max(1, Math.round(h * sc)); cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); cb(canvasToJpeg(cv)); } catch (e) { if (onErr) onErr(); } }; img.onerror = () => { if (onErr) onErr(); }; img.src = r.result; };
    r.readAsDataURL(file);
  }
  function applyUserAvatar() {
    let av = ''; try { av = (JSON.parse(localStorage.getItem('munea.personProfile') || '{}')).avatar || ''; } catch (e) {}
    // 還沒上傳照片就用帳號的頭像（Google／Apple 登入時就帶回來了 · Edward 2026-07-30）——
    // 剛登入的人不必先去填個人資料才有臉。自己上傳過的永遠優先。
    if (!av) {
      try {
        const st = authState();
        const meta = (st && st.user && st.user.user_metadata) || {};
        if (st && st.status === 'signed-in') av = st.avatarUrl || meta.avatar_url || meta.picture || meta.photo_url || '';
      } catch (e) {}
    }
    document.querySelectorAll('.init-ava.p-ama').forEach(el => {
      if (av) { el.style.backgroundImage = 'url(' + av + ')'; el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center'; el.style.color = 'transparent'; }
      else { el.style.backgroundImage = ''; el.style.color = ''; }
    });
    renderAuthAvatar(authState(), isLoggedIn());
  }
  window.__muneaApplyUserAvatar = applyUserAvatar;
  if ($('#pfAvatarBtn')) $('#pfAvatarBtn').addEventListener('click', () => { if ($('#pfAvatarFile')) $('#pfAvatarFile').click(); });
  if ($('#pfAvatarFile')) $('#pfAvatarFile').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (!f) return; const box = $('#pfAvatar'); if (box) box.classList.add('processing'); resizeAvatar(f, dataUrl => { if (box) box.classList.remove('processing'); _pfPendingAvatar = dataUrl; renderPfAvatar(dataUrl); }, () => { if (box) box.classList.remove('processing'); toast(muneaT('profile.photoUnreadable', "這張照片讀不到，換一張相簿裡的照片試試")); }); });
  if ($('#pfAvatarClear')) $('#pfAvatarClear').addEventListener('click', () => { _pfPendingAvatar = ''; renderPfAvatar('', ($('#pfNick') && $('#pfNick').value) || '我'); });
  applyUserAvatar();
  // 全家健康圈
  // Edward 2026-07-31 拍板：免費也能有 1 位家人（本人＋1＝2）。
  // 原本免費＝只有自己，等於免費版根本沒有家庭圈——那個分頁打開永遠是空的，
  // 使用者體驗不到價值就不會想升級。付費牆本來就在點數（免費只有一次 5 分鐘），不在人數。
  // 2 人＝一對夫妻／一對親子夠體驗，三代同堂或多個子女輪流照顧就得升 Plus，分界剛好。
  const CIRCLE_LIMITS = { free: 2, plus: 4, pro: 12 };                       // 含本人：免費 2、Plus 4、Pro 12
  const circlePlanLabel = plan => plan === 'free' ? muneaT('subscription.planFree', '免費') : plan === 'pro' ? 'Pro' : 'Plus';
  const PLAN_POINTS = { free: 0, plus: 100, pro: 200 };                       // 每月贈點（2026-07-17 Edward 拍板：每分鐘 6 元錨）
  function circlePlan() { try { return localStorage.getItem('munea.plan') || 'free'; } catch (e) { return 'free'; } }
  // 全家健康圈：就是一個家庭、大家平等（不分發起人/付款人/照護對象）；本人只標「本人」、其他人可移除
  // 7/9 正式化：不再預設示範四人家庭——圈子從「只有本人」開始，家人用邀請碼真的加進來
  // 剛登入、還沒填個人資料的人也要有像樣的身分（Edward 2026-07-30）：
  // 取名順序＝個人資料的名稱／稱呼 → 帳號帶回來的真名（Google／Apple 登入時就給了）→ 「我」。
  // 刻意不用 email 前綴當名字（authDisplayName 會退到那步）——「edwardt0303」不是人願意被叫的稱呼，
  // 印在家庭名單上更怪。填了個人資料就永遠以個人資料為準。
  function selfAccountName() {
    try {
      const st = authState();
      if (st && st.status === 'signed-in' && st.name) return String(st.name).trim();
    } catch (e) {}
    return '';
  }
  function circleSelfMember() {
    let nm = '';
    try { const p = JSON.parse(localStorage.getItem('munea.personProfile') || '{}'); nm = (p.name || p.nick || '').trim(); } catch (e) {}
    if (!nm) nm = selfAccountName();
    const ini = (nm || muneaT('common.meInitial', '我'))[0] || muneaT('common.meInitial', '我');
    return { name: nm || muneaT('common.meInitial', '我'), init: ini, tint: MUNEA_SELF_TINT, self: true };
  }
  // 本人那筆的稱呼與頭像一律以「個人資料」為準（Edward 2026-07-30 在名單上看到英文「Primary user」）。
  // 為什麼要覆寫：雲端同步回來的家庭圈成員，後端對本人的預設名是英文 "Primary user"
  //（engine/server.py 與 supabase_adapter.py 的 displayName 兜底值），會蓋掉使用者自己填的稱呼，
  // 連頭像首字母都跟著變成「P」。本人是誰只有他自己說得準，不該讓後端的兜底值改寫。
  // tint 也一起釘回 p-ama——照片是靠 applyUserAvatar() 找 .init-ava.p-ama 套上去的，換了色就套不到。
  function loadCircle() {
    let arr = [];
    try { const v = JSON.parse(localStorage.getItem('munea.circleMembers')); if (Array.isArray(v)) arr = v; } catch (e) {}
    if (!arr.length) return [circleSelfMember()];
    const me = circleSelfMember();
    // 每個畫面都經過這裡，所以配色放在這一關——不管名單是雲端來的、舊版存的、
    // 還是根本沒帶顏色，拿到手的一定是「八個真的存在的色號、同一家人不撞色」。
    return muneaAssignTints(arr.map(m => (m && m.self) ? Object.assign({}, m, { name: me.name, init: me.init, tint: me.tint }) : m));
  }
  // 一個人一個顏色，只在這裡決定（2026-12-20）：健康圈、活動、記錄簿、緊急聯絡人、家人頁都問它。
  // 以前有兩套——健康圈照名單順序配、活動用名字算——同一個人換一頁就換一個顏色。
  // 本人固定一色；圈裡的人照健康圈配好的那一色；不在圈裡的（退出了、很久以前的紀錄）用名字算。
  // 收名字或整筆成員都可以。記錄簿舊資料的名字只留前 8 個字，所以也認得被截短的名字。
  function personTint(who) {
    const name = String((who && typeof who === 'object') ? who.name : (who || ''));
    if ((who && who.self) || name === '你') return MUNEA_SELF_TINT;
    const circle = loadCircle();
    const hit = circle.find(m => m.name === name) || (name.length === 8 && circle.find(m => String(m.name).slice(0, 8) === name));
    if (hit) return hit.self ? MUNEA_SELF_TINT : muneaSafeTint(hit.tint, hit.name);
    return muneaSafeTint('', name);
  }
  // 只存在這支手機上：名單正本在主機的 /family-members，加入、移除、退出都由主機改，再拉回來（2026-12-24）
  function saveCircle(a2) {
    noteOthersInCircle();
    forgetUsedInviteCode(localFamilyRelayMembers(), a2);
    try { localStorage.setItem('munea.circleMembers', JSON.stringify(a2)); } catch (e) {}
  }
  window.__muneaAfterCircleSync = function () { try { renderFamRoster(); renderFcRoster(); updateSafetyCount(); } catch (e) {} };
  function renderFcRoster() {
    const box = $('#fcRoster'); if (!box) return;
    const members = loadCircle(); const plan = circlePlan(); const limit = CIRCLE_LIMITS[plan] || 4;
    const cnt = $('#fcCount'); if (cnt) cnt.textContent = muneaT('familyCircle.countLine', '{count} 位，{plan} 最多 {limit} 位', { count: members.length, plan: circlePlanLabel(plan), limit });
    const alone = members.filter(m => !m.self).length === 0;
    if (alone) setCircleManaging(false);
    if ($('#fcManageBtn')) $('#fcManageBtn').hidden = alone;   // 只有自己一個人：沒有人可以移除，也沒有圈可以退
    box.innerHTML = members.map(m => {
      const action = m.self
        ? `<span class="fc-you">${muneaT('familyCircle.you', '本人')}</span>`
        : `<button type="button" class="fc-remove" data-name="${muneaEscapeHtml(m.name)}" data-person-id="${muneaEscapeHtml(m.personId || '')}">${muneaT('familyCircle.remove', '移除')}</button>`;
      // 2026-11-18：名字是家人自己取的、從雲端同步來的——不跳脫就能把程式碼塞進別人的畫面（資安預檢 D3）
      return '<div class="rl"><span class="init-ava ' + personTint(m) + '">' + muneaEscapeHtml(muneaMemberInitial(m)) + '</span><b>' + muneaEscapeHtml(m.name) + '</b>' + action + '</div>';
    }).join('');
    if (typeof window.__muneaApplyUserAvatar === 'function') window.__muneaApplyUserAvatar();
    // 「退出這個健康圈」只在圈裡真的還有別人時才給（Edward 2026-07-30）：
    // 圈裡只剩自己一個人的時候，沒有圈可以退——按下去只會把自己從自己的名單移除，
    // 對使用者來說就是「按了沒事發生」。這種按鍵擺在那裡只會讓人以為壞掉。
    const leave = $('#fcLeaveBtn');
    if (leave) leave.hidden = alone;
    const inv = $('#fcInviteBtn');
    if (inv) {
      const full = members.length >= limit;
      inv.textContent = full
        ? muneaT('familyCircle.limitReached', '{plan} 已達上限 · 升級可加更多', {
          plan: circlePlanLabel(plan),
        })
        : muneaT('legacyUi.familyInvite', '邀請家人加入');   // 跟畫面檔同一個翻譯鍵：沒滿的時候字不變
      inv.dataset.full = full ? '1' : '';
    }
  }
  // 平常只看得到「誰在圈裡」；移除家人、退出這個圈都收在「管理」後面（2026-12-20：六顆灰鈕太吵）
  function setCircleManaging(on) {
    const box = $('#famCircleModal'); if (!box) return;
    box.classList.toggle('managing', !!on);
    const btn = $('#fcManageBtn'); if (!btn) return;
    btn.setAttribute('aria-pressed', String(!!on));
    btn.textContent = on ? muneaT('common.done', '完成') : muneaT('familyCircle.manage', '管理');
  }
  function openCircle() { setCircleManaging(false); renderFcRoster(); $('#famCircleModal').classList.add('show'); }
  if ($('#fcManageBtn')) $('#fcManageBtn').addEventListener('click', () => setCircleManaging(!$('#famCircleModal').classList.contains('managing')));
  // 移除家人：點一下「移除」→變紅「確定移除」、再點才移（App 內確認、不用系統醜彈窗）
  if ($('#fcRoster')) $('#fcRoster').addEventListener('click', e => {
    const rm = e.target.closest('.fc-remove'); if (!rm) return;
    if (rm.dataset.arm !== '1') {
      rm.dataset.arm = '1';
      rm.classList.add('arm');
      rm.textContent = muneaT('familyCircle.confirmRemove', '確定移除');
      setTimeout(() => {
        rm.dataset.arm = '';
        rm.classList.remove('arm');
        rm.textContent = muneaT('familyCircle.remove', '移除');
      }, 3000);
      return;
    }
    // 家裡可能有兩位同名：有雲端編號就認編號，只存在這支手機上的才認名字；本人永遠不在移除的範圍
    const personId = rm.dataset.personId || '';
    const isTarget = m => !m.self && (personId ? String(m.personId || '') === personId : (!m.personId && m.name === rm.dataset.name));
    const target = loadCircle().find(isTarget) || {};
    const removeLocally = () => {
      saveCircle(loadCircle().filter(m => !isTarget(m)));
      renderFcRoster(); renderFamRoster(); updateSafetyCount();   // 家人頁與緊急聯絡人跟著同步（單一名單）
      toast(muneaT('familyCircle.removedToast', '已把 {name} 移出全家健康圈。', { name: rm.dataset.name }));
    };
    // 2026-11-18：以前只改自己畫面上的名單，伺服器上的成員關係沒動，被移除的人照樣看得到全家的
    // 健康紀錄、下次同步還會被加回來（補助案 B4 查核）。有雲端身分的家人一定先讓伺服器真的移除，
    // 成功了才從畫面拿掉；沒有雲端身分的（只存在這支手機上的名字）才直接從畫面拿掉。
    if (!target.personId || !isLoggedIn()) { removeLocally(); return; }
    (async () => {
      rm.disabled = true;
      const r = await brainPost('/family/membership', { action: 'remove', targetPersonId: target.personId });
      rm.disabled = false;
      rm.dataset.arm = ''; rm.classList.remove('arm'); rm.textContent = muneaT('familyCircle.remove', '移除');
      if (r && r.ok) { removeLocally(); try { syncPullAll({ force: true }); } catch (e) {} return; }
      const code = r && r.error;
      toast(code === 'family_owner_required'
        ? muneaT('familyCircle.removeOwnerOnly', '只有建立這個健康圈的人可以移除家人。')
        : muneaT('familyCircle.removeFailed', '沒有移除成功，請確認網路後再試一次。'));
    })();
  });
  // 免費也能加入別人的圈（Edward 2026-07-31）：不開這道，免費 A 邀請免費 B 時 B 會被擋在門外，
  // 邀請發得出去卻沒人接得到＝整件事失效。人數由圈主的方案決定，伺服器端另有 circle_full 把關。
  if ($('#fcJoinBtn')) $('#fcJoinBtn').addEventListener('click', () => { if (!requireLoginForFamily(muneaT('familyCircle.joinLoginPrompt', '先登入，才能加入家人的健康圈。'))) return; $('#famCircleModal').classList.remove('show'); if ($('#joinCircleModal')) $('#joinCircleModal').classList.add('show'); });
  if ($('#joinCircleClose')) $('#joinCircleClose').addEventListener('click', () => $('#joinCircleModal').classList.remove('show'));
  if ($('#joinCircleModal')) $('#joinCircleModal').addEventListener('click', e => { if (e.target === $('#joinCircleModal')) $('#joinCircleModal').classList.remove('show'); });
  // 只有主機真的說「查無此碼」才請他核對數字；其他原因照實講，不讓家人白白去對一組沒錯的邀請碼。
  // 沒有回覆（斷線、逾時、主機出錯）時 brainPost 給的是 null。
  function joinFailText(j) {
    if (!j) return muneaT('common.cloudRetryToast', '現在連不上雲端，等網路好一點再試一次。');
    switch (j.error) {
      case 'invitation_not_found':
      case 'short_code_required':
        return muneaT('familyCircle.inviteCodeNotFound', '找不到這組邀請碼，跟家人核對一下數字。');
      case 'too_many_attempts':
        return muneaT('familyCircle.joinTooManyToast', '試太多次了，請晚一點再試。');
      case 'family_plan_required':
        return muneaT('familyCircle.joinNotOpenToast', '邀請碼沒有錯，是我們這邊還沒辦法讓你加入，請晚一點再試。');
      default:   // family_membership_provision_failed 等：碼是對的，沒接好的是我們
        return muneaT('familyCircle.joinOurSideToast', '是我們這邊沒接好，不是邀請碼的問題，請再試一次。');
    }
  }
  if ($('#joinCircleBtn')) $('#joinCircleBtn').addEventListener('click', async () => {
    if (!requireLoginForFamily(muneaT('familyCircle.loginToJoin', '先登入，才能加入家人的健康圈。'))) return;   // 雙保險：訪客不能入別人的圈
    // 2026-07-31：免費也能加入別人的圈（見上方 #fcJoinBtn 的說明）。人數上限由圈主的方案決定，
    // 伺服器端 accept 那關會用邀請碼帶的 maxMembers 擋 circle_full，這裡不重複判斷。
    const code = ($('#joinCodeInput').value || '').trim();
    if (!code || code.replace(/\D/g, '').length < 4) { toast(muneaT('familyCircle.invitePlaceholderHint', "把家人給你的邀請碼打進去（例：MUNEA-284753）")); return; }
    const btn = $('#joinCircleBtn');
    if (typeof setBtnBusy === 'function') setBtnBusy(btn, muneaT('familyCircle.joining', '加入中'));
    try {
      const p = loadPersonProfile();
      // Use the common API helper so the verified bearer token is sent.  A
      // join code proves an invitation, never the caller's identity.
      const j = await brainPost('/family/invitations', { action: 'accept', shortCode: code, inviteeName: p.nick || p.name || '' });
      if (j && j.ok && j.invitation && j.invitation.familyGroupId) {
        try { localStorage.setItem('munea.familyGroupId', j.invitation.familyGroupId); } catch (e) {}
        // 主機收下邀請時已經把你放進名單，這裡把新的名單、活動、動態拉回來
        forgetSharedFamilyChanges();
        await syncPullAll({ force: true });
        const mem = loadCircle();
        const meName = p.nick || p.name || muneaT('common.meInitial', '我');
        if (!mem.some(m => m.self || m.name === meName)) { mem.push({ name: meName, init: meName[0], tint: 'p-bao', self: true }); saveCircle(mem); }
        renderFamRoster(); renderFcRoster();
        $('#joinCircleModal').classList.remove('show'); $('#joinCodeInput').value = '';
        toast(muneaT('familyCircle.joinedToast', "加入了！你們現在在同一個全家健康圈，動態會互相看得到。"));
      } else if (j && j.error === 'invitation_expired') {
        toast(muneaT('familyCircle.inviteExpiredToast', "這組邀請碼過期了，請家人重新產一組給你。"));
      } else if (j && j.error === 'circle_full') {
        toast(muneaT('familyCircle.circleFullToast', "這個全家健康圈人數已滿，請家人升級方案後再邀請你。"));
      } else {
        toast(joinFailText(j));
      }
    } catch (e) {
      toast(muneaT('common.cloudRetryToast', '現在連不上雲端，等網路好一點再試一次。'));
    }
    if (typeof clearBtnBusy === 'function') clearBtnBusy(btn); else if (btn) btn.textContent = muneaT('familyCircle.joinCircleButton', '加入全家健康圈');
  });
  if ($('#fcLeaveBtn')) $('#fcLeaveBtn').addEventListener('click', () => {
    const b = $('#fcLeaveBtn');
    if (b.dataset.arm !== '1') { b.dataset.arm = '1'; b.classList.add('arm'); b.textContent = muneaT('familyCircle.leaveConfirm', '再按一次確認退出'); setTimeout(() => { b.dataset.arm = ''; b.classList.remove('arm'); b.textContent = muneaT('familyCircle.leaveAction', '退出這個健康圈'); }, 4000); return; }
    b.dataset.arm = ''; b.classList.remove('arm'); b.textContent = muneaT('familyCircle.leaveAction', '退出這個健康圈');
    // 2026-11-18：以前這裡只關視窗、跳「已退出」——伺服器上的成員關係沒動，對方照樣看得到你的健康紀錄，
    // 下次同步還會把你加回來（補助案 B4 查核）。現在一定先讓伺服器真的撤銷，成功了才說已退出。
    if (!isLoggedIn()) { toast(muneaT('familyCircle.leaveFailed', '沒有退出成功，請確認網路後再試一次。')); return; }
    (async () => {
      if (typeof setBtnBusy === 'function') setBtnBusy(b, muneaT('familyCircle.leaving', '退出中'));
      const r = await brainPost('/family/membership', { action: 'leave' });
      if (typeof clearBtnBusy === 'function') clearBtnBusy(b, muneaT('familyCircle.leaveAction', '退出這個健康圈'));
      if (!r || !r.ok) {
        const code = r && r.error;
        toast(code === 'owner_cannot_leave'
          ? muneaT('familyCircle.ownerCannotLeave', '這個健康圈是你建立的，沒有圈可以退出；要讓家人離開，請在名單上移除。')
          : muneaT('familyCircle.leaveFailed', '沒有退出成功，請確認網路後再試一次。'));
        return;
      }
      if (r.familyGroupId) storageSet('munea.familyGroupId', r.familyGroupId);
      saveCircle([circleSelfMember()]);
      forgetSharedFamilyChanges();
      renderFcRoster(); renderFamRoster(); updateSafetyCount();
      $('#famCircleModal').classList.remove('show');
      toast(muneaT('familyCircle.leftToast', '已退出這個健康圈。想再回來，請家人重新邀請你。'));
      try { syncPullAll({ force: true }); } catch (e) {}
    })();
  });
  if ($('#famCircleRow')) $('#famCircleRow').addEventListener('click', openCircle);
  // 移除家人／封鎖入口也放在家人頁顯眼處（不用鑽進設定才找得到，Edward 7/9 UGC 審核要求）——開的是同一個管理視窗
  if ($('#famManageBtn')) $('#famManageBtn').addEventListener('click', openCircle);
  if ($('#famCircleClose')) $('#famCircleClose').addEventListener('click', () => $('#famCircleModal').classList.remove('show'));
  if ($('#famCircleModal')) $('#famCircleModal').addEventListener('click', e => { if (e.target === $('#famCircleModal')) $('#famCircleModal').classList.remove('show'); });

  // ── 本週摘要（補助案 B4 第三項：家人圈管理／提醒設定都做過了，這是最後一塊）────────
  // 入口在「全家狀態」標題旁；看哪位家人開著就打哪位的 personId，「全家」分頁時看自己
  // （本人的事看自己最安全；要看別人，/care-week 後端自己核對是不是同一個健康圈）。
  function cwActivePersonName() {
    const btn = document.querySelector('.fam-switch-item.active');
    const person = btn ? btn.dataset.person : 'all';
    return (!person || person === 'all' || person === 'invite') ? '' : person;
  }
  function cwPersonContext() {
    const name = cwActivePersonName();
    if (!name) return { personId: null, self: true, label: circleSelfMember().name };
    const member = loadCircle().find(m => m.name === name);
    if (!member || member.self || !member.personId) return { personId: null, self: !!(member && member.self), label: name };
    return { personId: member.personId, label: name };
  }
  function cwWeekdayShort(dateISO) {
    const wdFmt = new Intl.DateTimeFormat(muneaLocale(), { weekday: 'narrow' });   // 跟狀態頁的心情週圖同一種寫法，日文「月曜」在大字時會折成兩行
    const wd = [0, 1, 2, 3, 4, 5, 6].map(n => wdFmt.format(new Date(2026, 1, 1 + n)));
    const d = new Date(String(dateISO || '') + 'T12:00:00');
    return Number.isNaN(d.getTime()) ? '' : wd[d.getDay()];
  }
  function cwMoodDotColor(level) {
    if (level == null) return 'var(--soft)';
    if (level >= 4) return 'var(--mood-0)';   // 跟首頁六張臉同一組顏色：好＝黃、普通＝藍、低＝橘
    if (level >= 3) return 'var(--mood-2)';
    return 'var(--mood-4)';
  }
  // 每一段跟 /care-week 回的事實一一對應，不多加一句解讀；partial 寫到哪一段就在那一段老實說沒讀到
  // （mood 這個 key 同時蓋「心情」跟「他自己提到的身體狀況」——兩段都是從同一次撈心情訊號來的）。
  function cwSectionsHTML(data) {
    const week = data.week, anomalies = data.anomalies || [], partial = data.partial || [];
    const sec = title => '<h2 class="set-section">' + rptEsc(title) + '</h2>';
    const partialLine = key => partial.includes(key)
      ? '<p class="vs-note">' + rptEsc(muneaT('careWeek.partial', '這一段這次沒讀到，不是沒事發生。')) + '</p>'
      : '';

    const care = [];
    if (!anomalies.length) {
      care.push('<p class="vs-empty">' + rptEsc(muneaT('careWeek.anomaliesEmpty', '這週沒有要特別留意的。')) + '</p>');
    } else {
      anomalies.forEach(a => {
        const said = localizeCareAnomaly(a);
        care.push('<div class="vs-line"><span class="q">' + rptEsc(said.fact || '')
          + (said.suggestion ? '<em>' + rptEsc(said.suggestion) + '</em>' : '') + '</span></div>');
      });
    }
    const careBlock = sec(muneaT('careWeek.anomaliesTitle', '守護提醒')) + '<div class="reader-card">' + care.join('') + partialLine('safety') + '</div>';

    const m = week.mood || {}, mood = [];
    if (m.empty) {
      mood.push('<p class="vs-empty">' + rptEsc(muneaT('careWeek.moodEmpty', '這週沒有心情紀錄。')) + '</p>');
    } else {
      mood.push('<div class="mood-mini">' + (m.daily || []).map(day =>
        '<div class="mm-day"><div class="mm-dot" style="background:' + cwMoodDotColor(day.level) + '"></div>'
        + '<div class="mm-lab">' + rptEsc(cwWeekdayShort(day.date)) + '</div></div>'
      ).join('') + '</div>');
      if (m.lowestDay) {
        mood.push('<p class="vs-note">' + rptEsc(muneaT('careWeek.lowestDay',
          '最低的一天 {date}，他說：{said}',
          { date: rptShortDate(m.lowestDay.date) || m.lowestDay.date, said: m.lowestDay.said || muneaT('careWeek.noWordsLeft', '（沒有留下一句話）') })) + '</p>');
      }
    }
    const moodBlock = sec(muneaT('careWeek.moodTitle', '心情')) + '<div class="reader-card">' + mood.join('') + partialLine('mood') + '</div>';

    const c = week.contact || {};
    const tile = (label, value) => '<div class="cw-tile"><span>' + rptEsc(label) + '</span><b>' + rptEsc(value) + '</b></div>';
    const contactBlock = sec(muneaT('careWeek.contactTitle', '聯絡')) + (c.empty
      ? '<div class="reader-card"><p class="vs-empty">' + rptEsc(muneaT('careWeek.contactEmpty', '這週沒有通話紀錄。')) + '</p>' + partialLine('contact') + '</div>'
      : '<div class="cw-tiles">' + tile(muneaT('careWeek.callsTile', '聊天'), muneaT('careWeek.callsValue', '{count} 次', { count: c.calls }))
        + tile(muneaT('careWeek.gapTile', '最久沒聊'), muneaT('careWeek.gapValue', '{count} 天', { count: c.longestGapDays })) + '</div>'
        + '<p class="vs-note">' + rptEsc(muneaT('careWeek.lastCall', '上次聊天 {last}', { last: rptShortDate(c.lastCallDate) || '—' })) + '</p>' + partialLine('contact'));

    const h = week.spokenHealth || {};
    const spokenBlock = sec(muneaT('careWeek.spokenHealthTitle', '他自己提到的身體狀況')) + '<div class="reader-card">'
      + (h.empty ? '<p class="vs-empty">' + rptEsc(muneaT('careWeek.spokenHealthEmpty', '這週沒特別提。')) + '</p>'
        : (h.items || []).map(item => '<div class="vs-line"><span class="q">' + rptEsc(item) + '</span></div>').join(''))
      + partialLine('mood') + '</div>';

    // 有要留意的就放第一段；沒有就收在最後一句帶過
    const rest = moodBlock + contactBlock + spokenBlock;
    return anomalies.length ? careBlock + rest : rest + careBlock;
  }
  async function openCareWeekModal() {
    const modal = $('#careWeekModal');
    if (!modal) return;
    const ctx = cwPersonContext();
    modal.classList.add('show');
    const sub = $('#cwSubtitle'), body = $('#cwBody');
    if (sub) sub.textContent = ctx.self ? '' : muneaT('careWeek.subtitleLoading', '正在整理{name}這週的狀況…', { name: ctx.label });   // 看自己時不寫名字（日文會變成「私さん」）
    if (body) body.innerHTML = '<div class="vs-pend">'
      + '<i class="vs-dot"></i>' + rptEsc(muneaT('careWeek.loading', '整理中…')) + '</div>';
    try { trackProductEvent('care_week_opened', { hasPersonId: !!ctx.personId }); } catch (e) {}
    const data = await brainPost('/care-week', ctx.personId ? { days: 7, personId: ctx.personId } : { days: 7 });
    if (!data || !data.ok || !data.week) {
      if (sub) sub.textContent = ctx.self ? '' : ctx.label;
      if (body) body.innerHTML = '<p class="vs-empty">' + rptEsc(muneaT('careWeek.loadFailed', '這次沒讀到，待會再開一次看看。')) + '</p>';
      return;
    }
    const week = data.week;
    const name = week.displayName || ctx.label;
    const from = rptShortDate(week.period.start), to = rptShortDate(week.period.end);
    if (sub) sub.textContent = ctx.self ? from + ' – ' + to : muneaT('careWeek.subtitlePeriod', '{name}｜{from} – {to}', { name, from, to });
    if (body) body.innerHTML = cwSectionsHTML(data);
  }
  function closeCareWeekModal() {
    const modal = $('#careWeekModal');
    if (modal) modal.classList.remove('show');
  }
  if ($('#careWeekBtn')) $('#careWeekBtn').addEventListener('click', () => { openCareWeekModal(); });
  if ($('#careWeekClose')) $('#careWeekClose').addEventListener('click', closeCareWeekModal);
  if ($('#careWeekModal')) $('#careWeekModal').addEventListener('click', e => { if (e.target === $('#careWeekModal')) closeCareWeekModal(); });
  window.__muneaOpenCareWeek = openCareWeekModal;

  // 免費也能邀請（Edward 2026-07-31）：不再一律擋，改成只有「圈滿了」才擋——
  // 免費上限 2（本人＋1 位），滿了照樣提示升級，所以升級動機沒有被拿掉，只是往後移了一位。
  if ($('#fcInviteBtn')) $('#fcInviteBtn').addEventListener('click', e => { if (!requireLoginForFamily(muneaT('familyCircle.loginToInvite', '先登入，家人才連得到你。'))) return; if (e.currentTarget.dataset.full) { toast(muneaT('familyCircle.fullUpgradeToast', '全家健康圈滿了，升級方案可以邀請更多家人。')); return; } $('#famCircleModal').classList.remove('show'); if ($('#inviteFamModal')) { fillInvCode(true); $('#inviteFamModal').classList.add('show'); } });
  // 邀請碼：跟雲端拿真的（6 位數、72 小時內有效、綁自己的家庭編號）；連不上雲端就先給本機碼並提示
  async function ensureCloudInvite() {
    // 已有 48 小時內拿到的雲端碼就沿用（雲端碼 72 小時有效，留 24 小時緩衝）
    try {
      const at = +(localStorage.getItem('munea.inviteCodeAt') || 0);
      const cached = localStorage.getItem('munea.inviteCode') || '';
      if (/^MUNEA-\d{6}$/.test(cached) && Date.now() - at < 172800000) return { code: cached, error: null };
    } catch (e) {}
    try {
      // Plan, circle id, owner and member limit are derived on the server.
      // Do not send client-controlled authority fields with an invite request.
      const j = await brainPost('/family/invitations', { action: 'create' });
      if (j && j.ok && j.invitation && j.invitation.shortCode) {
        const code = 'MUNEA-' + j.invitation.shortCode;
        try { localStorage.setItem('munea.inviteCode', code); localStorage.setItem('munea.inviteCodeAt', String(Date.now())); } catch (e) {}
        return { code, error: null };
      }
      // 雲端有回但拒絕：把理由帶回去，畫面照理由講人話（不再混成一句）
      if (j && j.error) return { code: null, error: String(j.error) };
    } catch (e) {}
    return { code: null, error: 'network' };   // 連不上雲端
  }
  // 雲端拒絕理由 → 給用戶看的人話（2026-07-17 Edward 指示：說法要照理由講、不能一句混）
  const INVITE_FAIL_TEXT = {
    auth_required: () => muneaT('familyCircle.failAuth', '先登入帳號，才能邀請家人。'),
    family_cloud_identity_required: () => muneaT('familyCircle.failAuth', '先登入帳號，才能邀請家人。'),
    family_owner_required: () => muneaT('familyCircle.failOwner', '只有家庭健康圈的圈主能建立邀請碼。'),
    family_plan_required: () => muneaT('familyCircle.failPlan', '免費方案的家人圈最多 2 個人，包含你。升級後可以邀請更多家人。'),
    network: () => muneaT('familyCircle.failNetwork', '網路不通，請檢查連線後再試一次。'),
  };
  function fillInvCode(withCloud) {
    const el = $('#invCode'); if (!el) return;
    const limitNote = $('#invLimitNote');   // 一行講完：這組碼多久有效、圈裡最多幾位
    if (limitNote) limitNote.textContent = muneaT('invite.planLimit', '72 小時內有效，{plan} 最多 {limit} 位。', { plan: circlePlanLabel(circlePlan()), limit: CIRCLE_LIMITS[circlePlan()] || 4 });
    const note = $('#invTempNote');
    // There is no offline invitation mode: a locally generated code cannot
    // carry verified identity, entitlement or membership provisioning.
    el.textContent = withCloud ? muneaT('common.creating', '建立中…') : '—';
    if (note) note.style.display = 'none';
    if (!withCloud) return;
    ensureCloudInvite().then(r => {
      if (r.code) { el.textContent = r.code; if (note) note.style.display = 'none'; return; }  // 拿到正式碼＝乾淨顯示
      el.textContent = '—';
      if (r.error === 'family_plan_required' && window.MMPLAN && typeof window.MMPLAN.upsell === 'function') {
        // 跟入口那道門同一套：方案不夠就直接帶去看升級方案，不留人在死畫面
        const mask = $('#inviteFamModal'); if (mask) mask.classList.remove('show');
        window.MMPLAN.upsell('family-invite');
        return;
      }
      // INVITE_FAIL_TEXT 的每個值都是「函式」（四語化後改成用時才取翻譯），這裡少了呼叫的括號，
      // 等於把整段程式碼當文字塞進畫面——Edward 2026-07-31 在邀請視窗上看到
      // "() => muneaT('familyCircle.failNetwork', '網路不通…')" 印在那裡。
      // 加上 () 才會拿到真正的句子；再加型別判斷，之後若有人把某個值改回純字串也不會再壞一次。
      if (note) {
        const pick = INVITE_FAIL_TEXT[r.error] || INVITE_FAIL_TEXT.network;
        note.textContent = typeof pick === 'function' ? pick() : String(pick);
        note.style.display = '';
      }
    });
  }
  if ($('#inviteFamModal')) $('#inviteFamModal').addEventListener('click', e => { if (e.target === $('#inviteFamModal')) $('#inviteFamModal').classList.remove('show'); });
  if ($('#inviteCloseX')) $('#inviteCloseX').addEventListener('click', () => $('#inviteFamModal').classList.remove('show'));
  function shownInvCode() {
    const code = ((($('#invCode') || {}).textContent) || '').trim();
    return /^MUNEA-\d{6}$/.test(code) ? code : '';
  }
  if ($('#invShareBtn')) $('#invShareBtn').addEventListener('click', () => {
    if (!shownInvCode()) { toast(muneaT('familyCircle.inviteCodeNotReady', '邀請碼還沒建立好，先看畫面上寫的原因處理一下。')); return; }
    const text = muneaT('familyCircle.shareText', '我在用「沐寧 Munea」，AI 健康管家陪全家顧健康。我的家庭圈邀請碼是 {code}，打開沐寧的「家人」，點右上角、再點「我有邀請碼」輸入，我們就連上了！', { code: shownInvCode() });
    const saver = muneaSaveFilePlugin();
    if (navigator.share) { navigator.share({ text }).catch(() => {}); }
    else if (saver) { saver.shareText({ text }).catch(() => toast(muneaT('visit.exportUnsupported', '這台裝置沒辦法匯出，晚點在手機上試'))); }
    else { location.href = 'sms:?&body=' + encodeURIComponent(text); }
  });
  if ($('#invCopyBtn')) $('#invCopyBtn').addEventListener('click', () => {
    const code = shownInvCode();
    if (!code) { toast(muneaT('familyCircle.inviteCodeNotReady', '邀請碼還沒建立好，先看畫面上寫的原因處理一下。')); return; }
    (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(code) : Promise.reject()).then(
      () => toast(muneaT('familyCircle.inviteCopiedToast', "邀請碼複製好了，貼給家人")),
      () => toast(muneaT('familyCircle.yourCodeToast', '你的邀請碼：{code}', { code }))
    );
  });
  fillInvCode(false);
  if ($('#connectBack')) $('#connectBack').addEventListener('click', () => showView(window.__connectFrom || 'status'));
  $$('#connect .cn-btn').forEach(b => b.addEventListener('click', async () => {
    // Apple 健康：在 App 裡就真的去要 iPhone 授權；網頁預覽則走原本示範切換
    if (b.id === 'cnHealthBtn' && window.MuneaHealth && window.MuneaHealth.available()) {
      setBtnBusy(b, muneaT('health.connecting', '連接中'));
      const r = await window.MuneaHealth.connect();
      if (r && r.ok) {
        clearBtnBusy(b);
        trackProductEvent('health_connected', { empty: !!r.empty, needsHealthApp: !!r.needsHealthApp });
        // 按鍵長什麼樣、下一步該做什麼，統一交給 health.js 依狀態決定（整頁只有這一顆鍵）。
        // 這裡只負責講一句人話，不要在這邊自己改按鍵文字，否則兩邊會打架。
        if (typeof window.MuneaHealth.renderConnectionState === 'function') {
          window.MuneaHealth.renderConnectionState();
        }
        // 一項都沒讀到就不要承諾會幫她留意——蘋果不會告訴我們是沒授權還是本來就沒紀錄，
        // 所以只講現況跟怎麼打開，不亂猜原因
        hint(r.empty
          ? (r.needsHealthApp
            ? muneaT('health.hintAskedOnce', '這個授權視窗只會跳一次，之後要改都在「健康」App 裡。按上面那顆鍵我帶你過去。')
            : muneaT('health.hintEmpty', '連上了，但我還讀不到資料。按上面那顆鍵去「健康」App 把項目打開就好。'))
          : muneaT('health.hintConnected', '好，連上 Apple 健康了，步數和身體數據我會自動幫你留意。'));
      } else {
        clearBtnBusy(b, b.dataset.label || muneaT('health.connect', '連接'));
        hint(r && r.reason === 'unavailable' ? muneaT('health.noDeviceData', '這台裝置沒有健康資料可讀。') : muneaT('health.connectRetryHint', '沒有連上，晚點在「連接裝置」再試一次也可以。'));
      }
      return;
    }
    // 下面是網頁預覽的示範切換。App 裡沒有健康外掛時走到這裡，不可以假裝連上（2026-12-22：Android 按一下就顯示「✓ 已連接」）
    if (window.MuneaHealth && window.MuneaHealth.isNative && window.MuneaHealth.isNative()) {
      hint(muneaT('health.noDeviceData', '這台裝置沒有健康資料可讀。'));
      return;
    }
    const on = b.classList.toggle('done');
    b.textContent = on ? ('✓ ' + muneaT('health.connectedShort', '已連接')) : (b.dataset.label || muneaT('health.connect', '連接'));
    if (on) { hint(muneaT('health.connectedToast', "好，連上了，之後健康資料我會自動留意。")); try { localStorage.setItem('munea.devicesOn', '1'); } catch (e2) {} }
  }));

  // 今天一起完成（任務打勾）
  $('#taskCard').addEventListener('click', e => { const it = e.target.closest('.task-item'); if (it) toggleTask(it); });

  // 家人互動回應（親情循環）
  const reactRow = $('#reactRow');
  if (reactRow) reactRow.addEventListener('click', e => {
    const b = e.target.closest('.react-btn');
    if (!b || b.classList.contains('sent')) return;
    reactRow.querySelectorAll('.react-btn.sent').forEach(x => x.classList.remove('sent'));
    b.classList.add('sent');
    hint(muneaT('familyCircle.relaySentHint', '送出去了，會在家人動態幫你帶到。', { companion: cname() }));
    const who = document.getElementById('ptName')?.textContent || '家人';
    pushFamilyFeed(`<b>你</b>給${who}${b.dataset.react || '送上心意'}，${cname()}會在下次聊天時帶到`);
  });

  // 全家健康圈：切換成員看健康（7/9 正式化：示範看板已拆、一律吃真同步數據）
  // 家人真數據（7/9 Edward「數據真同步」）：從家人水管拉回的 munea.famVitals 依名字對人
  function famVitalsFor(name) {
    try {
      const all = JSON.parse(localStorage.getItem('munea.famVitals') || '{}');
      let best = null;
      for (const pid in all) {
        const v = all[pid];
        if (!v || typeof v !== 'object') continue;
        if ((v.name && v.name === name) || (v.nick && v.nick === name)) {
          if (!best || (v.updatedAt || 0) > (best.updatedAt || 0)) best = v;
        }
      }
      return best;
    } catch (e) { return null; }
  }
  // 家人「心情」標籤（7/16 Edward 拆混淆）：只認他自己裝置同步上來的當天／昨天粗標籤；
  // 沒有＝整顆不顯示——不再擺一顆人人相同的「平穩」，跟右邊的平安燈徹底分工
  function famMoodFor(rv) {
    const m = rv && rv.mood;
    if (!m || !m.key || !MOODS[m.key]) return null;
    const y = new Date(); y.setDate(y.getDate() - 1);
    const yesterIso = y.getFullYear() + '-' + String(y.getMonth() + 1).padStart(2, '0') + '-' + String(y.getDate()).padStart(2, '0');
    if (m.date !== _todayISO() && m.date !== yesterIso) return null;
    const moodKey = {
      happy: 'mood.happy',
      glad: 'mood.pleasant',
      calm: 'mood.calm',
      tired: 'mood.tired',
      down: 'mood.low',
      anxious: 'mood.anxious',
      angry: 'mood.angry',
      upset: 'mood.upset',
    }[m.key];
    // 2026-11-27：家庭帳本可能帶回「昨天」的心情；以前一律寫「今天心情」，看的人會誤會。
    return { key: m.key, label: muneaT(moodKey, MOODS[m.key].label()), yesterday: m.date !== _todayISO() };
  }
  // 真數據 → 顯示格式（門檻白話跟狀態頁同一套規則）
  function vitalsToDisplay(v) {
    if (!v) return null;
    const sys = +v.bpSys || 0, dia = +v.bpDia || 0, hr = +v.hr || 0, spo2 = +v.spo2 || 0, sleep = +v.sleepHours || 0, steps = +v.steps || 0;
    const d = { bp: null, hr: null, spo2: null, sleep: null, steps: null, med: null, day: v.day || '' };
    if (sys && dia) {
      const hi = sys >= 140 || dia >= 90, lo = sys < 90;
      d.bp = { n: String(Math.round(sys)), dia: String(Math.round(dia)), chip: hi ? muneaT('health.high', '偏高') : lo ? muneaT('health.low', '偏低') : muneaT('health.stable', '穩定'), warn: (hi || lo) ? 1 : 0, sub: hi ? muneaT('health.bpHighHint', '比平常高一點，多留意') : lo ? muneaT('health.bpLowHint', '偏低一些，起身動作放慢') : muneaT('health.bpNormalHint', '正常範圍內') };
    }
    if (hr) {
      const odd = hr < 50 || hr > 100;
      d.hr = { n: String(Math.round(hr)), chip: odd ? muneaT('health.attention', '注意') : muneaT('health.normal', '正常'), warn: odd ? 1 : 0, sub: '' };
    }
    if (spo2) d.spo2 = String(Math.round(spo2));
    if (sleep) d.sleep = String(Math.round(sleep * 10) / 10);
    if (steps) d.steps = Math.round(steps).toLocaleString();
    return (d.bp || d.hr || d.spo2 || d.sleep || d.steps) ? d : null;
  }
  window.__muneaVitalsToDisplay = vitalsToDisplay;  // 讓頂層的 maybeNotifySafetyContactsFromVitals 共用同一套 warn 門檻（2026-11-09）
  // 一位家人的數值方塊：跟狀態頁同一套（同一項同一色），帶到什麼畫什麼。數據是昨天的就寫昨天，不冒充今天。
  const PERSON_TILE_ICONS = {
    bp: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    hr: '<path d="M20.8 8.6c0-3.2-2.5-5.4-5.3-5.4-1.6 0-2.9.7-3.5 1.9-.6-1.2-1.9-1.9-3.5-1.9-2.8 0-5.3 2.2-5.3 5.4C3.2 14 12 20 12 20s8.8-6 8.8-11.4Z"/>',
    steps: '<path d="M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z"/><path d="M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z"/>',
    sleep: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>',
    spo2: '<path d="M12 2s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z"/>',
  };
  function renderPersonStats(p) {
    const grid = $('#personGrid');
    if (!grid) return;
    const rv = famVitalsFor(p);
    const d = vitalsToDisplay(rv);   // 只認真數據；沒有＝老實說還沒有
    if (!d) {
      // 已經連上（有心情或有帳本）只是還沒有健康數據，跟「還沒連上」是兩回事
      grid.innerHTML = '<p class="fam-blank">' + (rv ? muneaT('family.status.noVitals', '還沒有數據')
        : muneaT('health.famEmptyHint', '等{name}連上沐寧，健康數據就會出現在這裡', { name: muneaEscapeHtml(p || muneaT('familyCircle.memberFallback', '家人')) })) + '</p>';
      return;
    }
    const tile = (k, label, value, unit, chip, warn) =>
      '<article class="st-tile" data-k="' + k + '"><div class="st-h"><svg class="ic' + (k === 'hr' ? ' solid' : '') + '" viewBox="0 0 24 24">' + PERSON_TILE_ICONS[k] + '</svg><span>' + label + '</span></div>' +
      '<p class="st-n"><b' + (String(value).length > 6 ? ' class="long"' : '') + '>' + value + '</b>' + (unit ? '<span>' + unit + '</span>' : '') + '</p>' +
      (chip ? '<p class="st-judge' + (warn ? ' warn' : '') + '">' + chip + '</p>' : '') + '</article>';
    const tiles = [];
    if (d.steps) tiles.push(tile('steps', muneaT('health.steps', '步數'), d.steps, muneaT('health.unit.steps', '步')));
    if (d.sleep) tiles.push(tile('sleep', muneaT('health.sleep', '睡眠'), d.sleep, muneaT('health.unit.hoursShort', '小時')));
    if (d.hr) tiles.push(tile('hr', muneaT('health.heartRate', '心率'), d.hr.n, 'bpm', d.hr.chip, d.hr.warn));
    if (d.bp) tiles.push(tile('bp', muneaT('health.bloodPressure', '血壓'), d.bp.n + '/' + d.bp.dia, '', d.bp.chip, d.bp.warn));
    if (d.spo2) tiles.push(tile('spo2', muneaT('health.bloodOxygen', '血氧'), d.spo2, '%', +d.spo2 < 90 ? muneaT('family.status.needsAttention', '需留意') : '', 1));
    grid.innerHTML = '<p class="fam-when">' + muneaT('family.status.updatedAt', '數據更新於 {day}', { day: muneaEscapeHtml(famDayLabel(rv)) }) + '</p><div class="st-grid">' + tiles.join('') + '</div>';
  }
  function famDayLabel(rv) {
    const day = rv && rv.day ? String(rv.day) : '';
    if (day === '今天') return muneaT('common.today', '今天');
    if (day === '昨天') return muneaT('common.yesterday', '昨天');
    return day || muneaT('common.recently', '近日');
  }
  // 家人格子的「今天的藥」那一行：幾次裡記了幾次／都吃了／今天沒有藥。圖示＋字一起講，不只靠顏色。
  const FAM_MED_ICONS = {
    pill: '<path d="M10.5 20.5 20 11a4.95 4.95 0 1 0-7-7l-9.5 9.5a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/>',
    done: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    none: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
  };
  function famMedLine(rv) {
    const m = rv && rv.med;
    if (!m || m.date !== _todayISO()) return '';
    const taken = Math.max(0, Math.floor(+m.taken || 0)), expected = Math.max(0, Math.floor(+m.expected || 0));
    const kind = !expected ? 'none' : taken >= expected ? 'done' : 'pill';
    const label = kind === 'none' ? muneaT('family.status.noMedToday', '今天沒有藥')
      : kind === 'done' ? muneaT('family.status.medAllTaken', '藥都吃了')
        : muneaT('family.status.medToday', '今天的藥 {done}／{total}', { done: taken, total: expected });
    // 「2／3」綁成一塊：格子窄時中文會在全形斜線後面斷行，變成「今天的藥 2／」換行「3」（2026-12-21 截圖抓到）
    const text = muneaEscapeHtml(label).replace(/\d+\s*[／/]\s*\d+/, '<span class="hr-frac">$&</span>');
    return '<span class="hr-status med ' + kind + '"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + FAM_MED_ICONS[kind] + '</svg><span class="hr-slabel">' + text + '</span></span>';
  }
  // 一位家人那頁的「今天的藥 2／3」：跟上面格子同一份資料、同一個規矩（不是今天送來的就不算）。
  // 他連上了、但今天還沒有這份資料 → 照實寫還沒有紀錄，不寫 0；整個人還沒連上 → 下面那張說明已經講了，這列不出現。
  function renderPersonMed(p) {
    const row = $('#famMed'), rv = famVitalsFor(p);
    if (!row) return;
    row.hidden = !rv;
    if (!rv) return;
    const m = rv.med && rv.med.date === _todayISO() ? rv.med : null;
    const total = m ? Math.max(0, Math.floor(+m.expected || 0)) : 0;
    const taken = m ? Math.min(total, Math.max(0, Math.floor(+m.taken || 0))) : 0;
    $('#famMedLabel').textContent = total ? muneaT('family.med.today', '今天的藥') : muneaT('family.med.label', '用藥');
    $('#famMedValue').textContent = total ? muneaT('family.med.count', '{done}／{total}', { done: taken, total })
      : m ? muneaT('family.status.noMedToday', '今天沒有藥') : muneaT('family.med.none', '今天還沒有紀錄');
  }
  // 家人的心情臉跟首頁那六張同一組（同一張臉、同一個色）。「疲累」「煩躁」沒有自己的臉，
  // 借最接近的那張，字仍寫他真正的心情（Edward 2026-08-01：不要被歸納掉）。
  const FAM_FACE_INDEX = { happy: 0, glad: 1, calm: 2, down: 3, tired: 3, anxious: 4, angry: 5, upset: 5 };
  function famFaceHtml(key) {
    const face = document.querySelector('#moodFaces .moodface[data-i="' + FAM_FACE_INDEX[key] + '"] .fring');
    return face ? face.innerHTML : '';
  }
  function renderPersonMood(p) {
    // 7/16 心情真串接：家庭帳本帶回來的「當天粗心情標籤」可以顯示；聊天觀察細節仍留在本人手機、這裡誠實不編
    const card = $('#moodToday'), mood = famMoodFor(famVitalsFor(p));
    if (!card) return;
    card.hidden = !mood;
    if (!mood) return;
    card.dataset.mood = FAM_FACE_INDEX[mood.key];
    $('#mcFace').innerHTML = famFaceHtml(mood.key);
    $('#mcTitle').textContent = mood.yesterday
      ? muneaT('mood.yesterdayLooks', '昨天心情看起來「{label}」', { label: mood.label })
      : muneaT('mood.todayLooks', '今天心情看起來「{label}」', { label: mood.label });
  }

  // 家人頁名單跟「設定 → 全家健康圈」吃同一份資料（兩本帳合一）：圈裡移除了人，這裡自動跟著消失
  // （7/9 拆示範：稱謂/狀態不再寫死——狀態從真數據推、稱謂一律「家人」）
  let FAM_ORDER = [];   // 本人資料在「狀態」頁，家人頁不重複顯示；實際名單由 renderFamRoster 重算
  let currentPerson = '';
  const famInit = muneaMemberInitial;
  function renderFamRoster() {
    const mem = loadCircle().filter(m => !m.self);
    FAM_ORDER = mem.map(m => m.name);
    const fs = $('#famSwitch');
    if (fs) {
      const allBtn = fs.querySelector('[data-person="all"]');
      const invBtn = fs.querySelector('[data-person="invite"]');
      fs.innerHTML = (allBtn ? allBtn.outerHTML : '') + mem.map(m =>
        '<button type="button" class="fam-switch-item" data-person="' + muneaEscapeHtml(m.name) + '" data-rel="家人" data-init="' + muneaEscapeHtml(famInit(m)) + '" data-tint="' + personTint(m) + '"><span class="fs-av"><span class="init-ava ' + personTint(m) + '">' + muneaEscapeHtml(famInit(m)) + '</span></span><span class="fs-name">' + muneaEscapeHtml(m.name) + '</span></button>'
      ).join('') + (invBtn ? invBtn.outerHTML : '');
    }
    const cnt = $('#famCountSettings');
    if (cnt) cnt.textContent = !mem.length ? '' : mem.length === 1
      ? muneaT('settings.careCircleCountOne', '{count} 位家人', { count: mem.length })
      : muneaT('settings.careCircleCount', '{count} 位家人', { count: mem.length });
    const hl = $('#healthList');
    if (hl) hl.innerHTML = mem.length ? mem.map(m => {
      // 7/16 標籤分工重整（Edward「兩個標籤會混淆」）：
      // 上＝心情（臉＋詞、他自己手機同步來的、當天或昨天才顯示、沒有就放名字的第一個字）
      // 下＝平安燈（有健康數據且都在範圍→安好；有超標→需留意；還沒連→未連；連了但沒有數據→照實說，不寫安好）
      const rv = famVitalsFor(m.name);
      const d = rv ? vitalsToDisplay(rv) : null;
      const warn = !!(d && ((d.bp && d.bp.warn) || (d.hr && d.hr.warn) || (rv && +rv.spo2 && +rv.spo2 < 90)));
      const mood = famMoodFor(rv);
      const st = !rv ? { cls: 'off', label: muneaT('family.status.notConnected', '未連') }
        : !d ? { cls: 'off', label: muneaT('family.status.noVitals', '還沒有數據') }
          : warn ? { cls: 'watch', label: muneaT('family.status.needsAttention', '需留意') }
            : { cls: 'ok', label: muneaT('family.status.okay', '安好') };
      // 今天的不用寫「今天」；是昨天或更早的才寫，免得看的人以為是剛剛的
      const when = d && rv.day !== '今天' ? ' · ' + muneaEscapeHtml(famDayLabel(rv)) : '';
      // 2026-12-21 照畫布：名字下面那一行改講「今天的藥」。只認他手機今天送上來的那份（舊版 App 沒送、或今天還沒開過 App，就照舊顯示平安燈）。
      // 數據超出範圍的「需留意」比藥重要，那時照舊講需留意。回診先不放（還沒告訴使用者家人看得到回診）。
      const medLine = warn ? '' : famMedLine(rv);
      return '<button type="button" class="health-row" data-person="' + muneaEscapeHtml(m.name) + '" data-rel="家人" data-init="' + muneaEscapeHtml(famInit(m)) + '" data-tint="' + personTint(m) + '"' + (mood ? ' data-mood="' + FAM_FACE_INDEX[mood.key] + '"' : '') + '>' +
        '<span class="hr-top"><span class="hr-face">' + (mood ? famFaceHtml(mood.key) : '<span class="init-ava ' + personTint(m) + '">' + muneaEscapeHtml(famInit(m)) + '</span>') + '</span>' +
        (mood ? '<span class="hr-mood">' + (mood.yesterday ? '<small>' + muneaT('common.yesterday', '昨天') + '</small>' : '') + mood.label + '</span>' : '') + '</span>' +
        '<span class="hr-name">' + muneaEscapeHtml(m.name) + '</span>' +
        (medLine || '<span class="hr-status ' + st.cls + '"><span class="hr-slabel">' + st.label + when + '</span></span>') + '</button>';
    }).join('') : '';   // 沒有家人：整頁只留一張「邀請家人」（renderFamAlone）
    renderFamAlone();
    if (currentPerson && !FAM_ORDER.includes(currentPerson)) { currentPerson = FAM_ORDER[0] || ''; if ($('#viewPerson') && $('#viewPerson').classList.contains('active')) showFamAll(); }
    renderFamDots();
  }
  function famItemOf(name) {
    return [...document.querySelectorAll('.fam-switch-item')].find(x => x.dataset.person === name);
  }
  function renderFamDots() {
    const box = $('#famDots');
    if (!box) return;
    box.innerHTML = FAM_ORDER.map(n => '<i class="' + (n === currentPerson ? 'on' : '') + '"></i>').join('');
  }
  function switchPerson(delta) {
    const idx = FAM_ORDER.indexOf(currentPerson);
    const next = FAM_ORDER[idx + delta];
    if (!next) return; // 到邊了
    const b = famItemOf(next);
    if (!b) return;
    const v = $('#viewPerson');
    if (v) { v.classList.remove('slide-l', 'slide-r'); void v.offsetWidth; v.classList.add(delta > 0 ? 'slide-l' : 'slide-r'); }
    showFamPerson(next, b.dataset.rel, b.dataset.init, b.dataset.tint);
    b.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }

  function showFamPerson(p, rel, init, tint) {
    currentPerson = p;
    renderFamDots();
    const v = $('#viewPerson');
    const wasActive = v && v.classList.contains('active');
    $('#viewAll').classList.remove('active');
    if (v) v.classList.add('active');
    if ($('#ptName')) $('#ptName').textContent = p;   // 名字只在這裡出現一次（不再放稱謂副標、不放說明文字）
    renderPersonStats(p);
    renderPersonMood(p);   // 心情監測每個人都有（Edward 7/9）
    renderPersonMed(p);
    if (!wasActive) openFamTrends(false);   // 從全家頁點進來一律先收著；左右換人時維持他剛剛的樣子，好比較
    renderFamTrends();     // 活動量/睡眠的走勢跟著換人（跟狀態頁同款圖）
    $$('.fam-switch-item').forEach(b => b.classList.toggle('active', b.dataset.person === p));
    // 左右切換鍵：到邊就變淡（美華在最左、小寶在最右）
    const idx = FAM_ORDER.indexOf(p);
    if ($('#ptPrev')) $('#ptPrev').disabled = idx <= 0;
    if ($('#ptNext')) $('#ptNext').disabled = idx < 0 || idx >= FAM_ORDER.length - 1;
    ['#ptPrev', '#ptNext'].forEach(id => { if ($(id)) $(id).hidden = FAM_ORDER.length < 2; });   // 只有一位家人：沒有上一位下一位，不擺兩顆按不動的鍵
    // 從全家頁進來＝整頁置頂（第一眼就看到這是誰）；左右換人保持原捲動位置（治晃動 · Edward 7/9）
    if (!wasActive) { const sc = $('#family'); if (sc) sc.scrollTop = 0; }
  }
  function showFamAll() {
    $('#viewPerson').classList.remove('active');
    $('#viewAll').classList.add('active');
    $$('.fam-switch-item').forEach(b => b.classList.toggle('active', b.dataset.person === 'all'));
  }
  const vp = $('#viewPerson');
  if (vp) {
    // 手指在柱圖上左右滑＝看每一天的數字，不要同時換成下一位家人
    const onChart = e => !!(e.target.closest && e.target.closest('.st-bars'));
    let sx = 0, sy = 0, tracking = false;
    vp.addEventListener('touchstart', e => { if (onChart(e)) return; sx = e.touches[0].clientX; sy = e.touches[0].clientY; tracking = true; }, { passive: true });
    vp.addEventListener('touchend', e => {
      if (!tracking) return; tracking = false;
      const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 2) switchPerson(dx < 0 ? 1 : -1);
    }, { passive: true });
    let mx = null;
    vp.addEventListener('mousedown', e => { mx = onChart(e) ? null : e.clientX; });
    vp.addEventListener('mouseup', e => {
      if (mx === null) return;
      const dx = e.clientX - mx; mx = null;
      if (Math.abs(dx) > 56) switchPerson(dx < 0 ? 1 : -1);
    });
  }
  if ($('#personBack')) $('#personBack').addEventListener('click', showFamAll);
  // 左右切換鍵＝跟左右滑同一件事（看得到的入口 · Edward 7/9）
  if ($('#ptPrev')) $('#ptPrev').addEventListener('click', () => switchPerson(-1));
  if ($('#ptNext')) $('#ptNext').addEventListener('click', () => switchPerson(1));
  if ($('#moodTrendBtn')) $('#moodTrendBtn').addEventListener('click', () => {
    $('#viewPerson').classList.remove('active');
    $('#viewMood').classList.add('active');
    const n = $('#ptName') ? $('#ptName').textContent : muneaT('familyCircle.memberFallback', '家人');
    if ($('#moodTitle')) $('#moodTitle').textContent = muneaT('mood.personTitle', '{name}的心情', { name: n });
    renderMoodWeek();
    const lg = $('#moodLegend');
    if (lg && !lg.childElementCount) lg.innerHTML = Object.keys(MOODS).map(k =>
      '<span><i style="background:' + MOODS[k].bg + '">' + moodFaceSvg(k, 14) + '</i>' + MOODS[k].label() + '</span>').join('');
  });
  if ($('#moodBack')) $('#moodBack').addEventListener('click', () => {
    $('#viewMood').classList.remove('active');
    $('#viewPerson').classList.add('active');
  });
  if ($('#moodRange')) $('#moodRange').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    $('#moodRange').querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
    const month = b.dataset.r === 'month';
    $('#moodWeek').style.display = month ? 'none' : '';
    if (!month) $('#moodDayDetail').style.display = '';
    $('#moodMonth').style.display = month ? '' : 'none';
    if (month) renderMoodMonth();
  });
  const setReminders = $('#medEntrySettings');
  if (setReminders) setReminders.addEventListener('click', () => {
    const mask = $('#medMgrModal');
    if (mask) { _medEditing = false; _medFormOpen = false; renderMedList(); mask.classList.add('show'); }
  });
  if ($('#medMgrClose')) $('#medMgrClose').addEventListener('click', () => $('#medMgrModal').classList.remove('show'));
  if ($('#medQuiet')) $('#medQuiet').addEventListener('click', () => { $('#medMgrModal').classList.remove('show'); const row = $('#notificationCenterRow'); if (row) row.click(); });
  window.addEventListener('munea:notification-permission', recheckMedQuiet);
  if ($('#medTodayList')) $('#medTodayList').addEventListener('click', e => { const button = e.target.closest('[data-dose]'); if (button) pressMedToday(button); });
  if ($('#medTodayManage')) $('#medTodayManage').addEventListener('click', () => { $('#medTodayModal').classList.remove('show'); if (setReminders) setReminders.click(); });
  if ($('#medMgrModal')) $('#medMgrModal').addEventListener('click', e => { if (e.target === $('#medMgrModal')) $('#medMgrModal').classList.remove('show'); });
  const chipToggle = (boxId, single) => {
    const box = $(boxId);
    if (!box) return;
    box.addEventListener('click', e => {
      const b = e.target.closest('.mchip');
      if (!b || b.classList.contains('own')) return;   // 自己選時間的那顆，選了時間才算
      if (single) box.querySelectorAll('.mchip').forEach(x => x.classList.remove('on'));
      b.classList.toggle('on');
    });
  };
  chipToggle('#medTimeChips', false);
  chipToggle('#medDayChips', true);
  ['click', 'change'].forEach(type => { if ($('#medForm')) $('#medForm').addEventListener(type, () => setTimeout(paintMedStart, 0)); });
  if ($('#medSlots')) $('#medSlots').addEventListener('click', e => {
    const thumb = e.target.closest('.ms-thumb');
    if (thumb) { const _m = loadMeds().find(x => x.name === thumb.dataset.name); if (_m && _m.photo) showMedPhoto(_m.photo, _m.name); return; }
    if (e.target.closest('#medEditToggle')) { _medEditing = !_medEditing; renderMedSlots(); return; }
    const del = e.target.closest('.ms-del');
    if (del) {
      let meds = loadMeds();
      const changed = [], removed = [];
      meds = meds.map(m => {
        if (m.name !== del.dataset.name) return m;
        const rest = String(m.time).split('、').map(x => x.trim()).filter(x => x && x !== del.dataset.slot);
        if (rest.length) {
          changed.push(Object.assign({}, m, { time: rest.join('、') }));
          return changed[changed.length - 1];
        }
        removed.push(m);
        return null;
      }).filter(Boolean);
      try { localStorage.setItem('munea.meds', JSON.stringify(meds)); } catch (e2) {}
      // 同名的不只一筆時，每一筆都要跟雲端說；漏掉的那筆下次同步會復活
      changed.forEach(m => syncMedicationReminder(m));
      removed.forEach(m => { ensureMedReminderId(m); archiveReminderItem(m); });
      updateMedCount();
      renderMedSlots();
      toast(muneaT(
        'medicationManager.removedToast',
        '已移除，這個時段不再提醒這種藥。',
      ));
    }
  });
  if ($('#medSlots')) $('#medSlots').addEventListener('change', e => {
    const ti = e.target.closest('input.ms-time');
    if (ti && ti.dataset.own) {
      const commit = () => {
        changeOwnMedTime(ti.dataset.own, medClock(ti.value));
        renderMedSlots();
        updateMedCount();
      };
      // iPhone 的轉輪每停一下就送一次：等它關起來才換，不然轉到一半會跟別的時間併成一組
      const cap = window.Capacitor;
      if (cap && cap.getPlatform && cap.getPlatform() === 'ios' && document.activeElement === ti) ti.addEventListener('blur', commit, { once: true });
      else commit();
    } else if (ti && ti.value) {
      const rt = loadRoutine();
      rt[ti.dataset.k] = shiftTime(ti.value, -(+ti.dataset.off || 0));
      saveRoutine(rt);
      renderMedSlots();
      updateMedCount();
    }
  });
  // 自己選時間：按了開手機的選時間畫面。選好的那顆留著（再按可以改、按 ✕ 拿掉），後面永遠有一顆空的可以再加
  const ownTimeChips = () => [...document.querySelectorAll('#medTimeChips .mchip.own')];
  const paintOwnTimes = () => {
    ownTimeChips().forEach(chip => {
      const clock = medClock(chip.querySelector('input').value);
      const text = _clock12(clock);
      chip.dataset.t = clock;
      chip.classList.toggle('on', !!clock);
      chip.querySelector('b').textContent = text;
      chip.querySelector('button').setAttribute('aria-label', muneaT('common.remove', '移除') + ' ' + text);
    });
    const empty = ownTimeChips().filter(chip => !chip.dataset.t);
    empty.slice(0, -1).forEach(chip => chip.remove());
    if (empty.length || !ownTimeChips().length) return;
    const next = ownTimeChips().pop().cloneNode(true);
    next.querySelector('input').value = '';
    $('#medTimeChips').appendChild(next);
    paintOwnTimes();
  };
  const clearOwnTimes = () => { ownTimeChips().forEach(chip => { chip.querySelector('input').value = ''; }); paintOwnTimes(); };
  if ($('#medTimeChips')) {
    $('#medTimeChips').addEventListener('change', paintOwnTimes);
    $('#medTimeChips').addEventListener('click', e => {
      const remove = e.target.closest('.own button');
      if (!remove) return;
      remove.closest('.own').querySelector('input').value = '';
      paintOwnTimes();
    });
  }
  if ($('#medAddOpen')) $('#medAddOpen').addEventListener('click', () => {
    _medFormOpen = true; _medEditing = false;
    renderMedSlots();
    const form = $('#medForm');
    if (form) form.scrollIntoView({ block: 'start', behavior: homeCardCalm() ? 'auto' : 'smooth' });
  });
  let _medPendingPhoto = '';
  if ($('#medPhotoBtn')) $('#medPhotoBtn').addEventListener('click', () => { if ($('#medPhotoFile')) $('#medPhotoFile').click(); });
  if ($('#medPhotoFile')) $('#medPhotoFile').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (!f) return; const box = $('#medPhotoBox'); if (box) box.classList.add('processing'); resizeSquare(f, url => { if (box) box.classList.remove('processing'); _medPendingPhoto = url; if (box) { box.style.backgroundImage = 'url(' + url + ')'; box.classList.add('has'); } }, () => { if (box) box.classList.remove('processing'); toast(muneaT('medicationManager.photoReadError', '這張照片讀不到，請換一張相簿裡的照片。')); }); });
  if ($('#medAddBtn')) $('#medAddBtn').addEventListener('click', () => {
    const name = $('#medName').value.trim();
    const times = [...new Set([...document.querySelectorAll('#medTimeChips .mchip.on')].map(b => b.dataset.t))];   // 同一個時間選兩次只算一次
    const days = document.querySelector('#medDayChips .mchip.on')?.dataset.d || '長期';
    if (!name) {
      toast(muneaT(
        'medicationManager.nameRequired',
        '請先填寫藥名（照藥袋抄即可）。',
      ));
      return;
    }
    if (!times.length) {
      toast(muneaT(
        'medicationManager.scheduleRequired',
        '請選擇服藥時間，可以多選。',
      ));
      return;
    }
    const meds = loadMeds();
    const from = ($('#medStart') || {}).value || '';   // 他自己選的開始日；沒選就由 startMedCourse 算
    const added = medTimesToSave(times).map(time => Object.assign({ id: newReminderId('med_'), name, time, days, by: '本人', photo: _medPendingPhoto }, from > careDayKey(new Date()) ? { startDate: from } : {}));
    added.forEach(med => { if (!from) startMedCourse(med); meds.push(med); });
    try { localStorage.setItem('munea.meds', JSON.stringify(meds)); } catch (e) {}
    added.forEach(med => syncMedicationReminder(med));
    $('#medName').value = '';
    _medPendingPhoto = ''; { const _b = $('#medPhotoBox'); if (_b) { _b.style.backgroundImage = ''; _b.classList.remove('has'); } }
    document.querySelectorAll('#medTimeChips .mchip.on').forEach(x => x.classList.remove('on'));
    clearOwnTimes();
    if ($('#medStart')) $('#medStart').value = '';
    _medFormOpen = false;
    renderMedList();
    markJustAdded([...document.querySelectorAll('#medSlots .ms-med')].filter(r => r.dataset.name === name && times.includes(r.parentElement.dataset.slot)));
    updateMedCount();
    // 提醒其實不會響的時候，不能說「會提醒你」（2026-12-29）
    const say = quiet => toast(quiet ? muneaT('medicationManager.quietSaved', '記好了。提醒還沒打開，時間到不會響。') : muneaT(
      'medicationManager.addedToast',
      '記好了，{slots}會提醒你吃{name}。',
      {
        slots: localizedMedicationSlotList(times),
        name,
      },
    ));
    const notify = window.MuneaNotify;
    if (notify && notify.notRingingNote) notify.notRingingNote('medication').then(say, () => say(''));
    else say('');
    // 2026-11-09 Edward 拍板 A 案：通知權限改成「需要時才問」——第一次成功建立吃藥提醒之後，
    // 才用一句人話問要不要開通知，不在開 App 時就問。
    try { if (window.MuneaNotify) window.MuneaNotify.askInContext('medication'); } catch (e) {}
  });
  if ($('#firstMedRow')) $('#firstMedRow').addEventListener('click', () => { if (setReminders) setReminders.click(); });   // 跟設定頁那一格同一扇門
  if ($('#medEntryStatus')) $('#medEntryStatus').addEventListener('click', () => { _medEditing = false; _medFormOpen = false; renderMedList(); $('#medMgrModal').classList.add('show'); });
  if ($('#medTileBtn')) $('#medTileBtn').addEventListener('click', () => { _medEditing = false; _medFormOpen = false; renderMedList(); $('#medMgrModal').classList.add('show'); });
  initHealthDashboard();
  
  if ($('#topUpBtn')) $('#topUpBtn').addEventListener('click', () => {
    closeConfirmBar('topUp');   // 每次打開都從乾淨狀態開始，不留上次按到一半的確認欄
    $('#topUpModal').classList.add('show');
    try { if (window.__muneaRenderTopUpLeft) window.__muneaRenderTopUpLeft(); } catch (e) {}
    void refreshLocalizedStoreProducts();
  });
  if ($('#topUpClose')) $('#topUpClose').addEventListener('click', () => closeTopUpModal());
  if ($('#topUpModal')) $('#topUpModal').addEventListener('click', e => {
    if (e.target === $('#topUpModal')) { closeTopUpModal(); return; }
    const card = e.target.closest('.tu-card');
    if (card) {
      document.querySelectorAll('#topUpModal .tu-card').forEach(x => x.classList.remove('on'));
      card.classList.add('on');
      renderCreditPurchaseButtons();
    }
  });
  if ($('#tuBuyBtn')) $('#tuBuyBtn').addEventListener('click', async () => {
    const selCard = document.querySelector('#topUpModal .tu-card.on');
    const p = selCard ? +selCard.dataset.p : 0;
    if (!p) { toast(muneaT('purchase.selectPack', 'Choose a credit pack')); return; }
    // App 裡：這顆鍵只開確認欄（商品、金額、交易方式）；按欄上的確認才叫商店付款視窗（資安檢測 L3）。
    // 點數入帳由 __muneaApplyPurchase 統一做。
    if (window.MuneaStore && window.MuneaStore.available()) {
      requestCreditPurchase(p, 'topUp');
      return;
    }
    // 安裝版沒有付款層就老實說買不了，不在本機自己加點數（跟付費頁那顆同一條規則）
    if (!devShortcutsAllowed()) {
      toast(muneaT('purchase.storeUnavailable', 'The App Store is unavailable right now. Please try again later.'), 4200);
      return;
    }
    try { localStorage.setItem('munea.ptsBought', String((POINTS.bought || 0) + p)); } catch (e2) {}
    pushWallet();
    renderPoints();
    $('#topUpModal').classList.remove('show');
    toast(muneaT('purchase.success', '{credits} credits were added to your account.', {
      credits: new Intl.NumberFormat(muneaLocale()).format(p),
    }));
  });
  // ===== 訂閱頁：比較表 + 月/年繳切換 + 訂閱鈕（金額為暫定、待 Edward 拍板）=====
  // 年繳＝月費 ×12 打 8 折（省 20%）；金額暫定、待 Edward 拍板
  const SUB_PRICE = { plus: { month: 599, year: 5750 }, pro: { month: 1199, year: 11500 } };
  const PT_PRICE = { 100: 790, 300: 2190, 600: 4190, 1000: 6490 };            // 加購一律貴過訂閱 6 元/分（訂閱含功能價值、點數是純加分鐘）
  let _subPlan = 'plus', _subCyc = 'month', _planPick = null;   // 免費帳號預設選 Plus（2026-11-20 設計稿）
  // 確認欄的狀態（訂閱與分鐘包共用同一個元件；說明在下面「確認欄」那一段）
  let _packPick = null;      // 分鐘包確認欄開著時＝等一下要買的那一包 { credits, where }
  let _receiptAt = null;     // 「付款完成」通知開在哪一條欄上（'plan'／'topUp'）
  let _payInFlight = null;   // 商店付款視窗開著的那一筆 { productId, applied }
  let _storeProductsPromise = null;
  let _storeProductsState = 'idle';
  function hasNativeStore() {
    return !!(window.MuneaStore && window.MuneaStore.available());
  }
  // 拿不到蘋果價格時的退路。台幣金額只對台灣使用者成立——
  // 對西班牙／美國／日本的使用者顯示「1199 TWD」是錯的價格加錯的幣別
  // （Edward 2026-08-01 在西班牙文版看到）。真機幾乎都拿得到蘋果的當地價，
  // 但網路一慢就會走到這裡，蘋果審查若看到會當成誤導定價。
  // 所以：只有中文版才退回台幣，其他語言一律顯示破折號——不知道就不要編一個。
  function fallbackTwdPrice(amount) {
    if (muneaLocale() !== 'zh-TW') return '—';
    // 台灣人看慣的寫法是「NT$599」（Intl 的 TWD 只會給「$599」或「TWD 599」）
    return 'NT$' + new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 0 }).format(Number(amount) || 0);
  }
  function storeProduct(productId) {
    return window.MuneaStore && typeof window.MuneaStore.product === 'function'
      ? window.MuneaStore.product(productId)
      : null;
  }
  function subscriptionProduct(plan, cyc) {
    if (!(window.MuneaStore && typeof window.MuneaStore.subId === 'function')) return null;
    return storeProduct(window.MuneaStore.subId(plan, cyc));
  }
  function creditProduct(credits) {
    if (!(window.MuneaStore && typeof window.MuneaStore.ptsId === 'function')) return null;
    return storeProduct(window.MuneaStore.ptsId(credits));
  }
  function fmtPrice(plan, cyc) {
    const product = subscriptionProduct(plan, cyc);
    return product && product.displayPrice
      ? product.displayPrice
      : fallbackTwdPrice(SUB_PRICE[plan][cyc]);
  }
  function fmtCreditPrice(credits) {
    const product = creditProduct(credits);
    return product && product.displayPrice
      ? product.displayPrice
      : fallbackTwdPrice(PT_PRICE[credits]);
  }
  function localizedPurchaseButton(credits) {
    const rendererCopy = muneaRendererCopy();
    const values = {
      credits,
      price: fmtCreditPrice(credits),
    };
    return rendererCopy
      ? rendererCopy.purchaseButton(values)
      : muneaT('purchase.buyCredits', 'Buy {credits} credits · {price}', values);
  }
  function renderCreditPurchaseButtons() {
    $$('.tu-card').forEach((card) => {
      const credits = Number(card.dataset.p || 0);
      const price = card.querySelector('.tu-price');
      if (!price) return;
      price.textContent = hasNativeStore()
        && (_storeProductsState === 'idle'
          || _storeProductsState === 'loading'
          || _storeProductsState === 'unavailable'
          || !creditProduct(credits))
        ? '—'
        : fmtCreditPrice(credits);
    });
    [['#topUpModal .tu-card.on', '#tuBuyBtn']].forEach(([cardSelector, buttonSelector]) => {
      const card = document.querySelector(cardSelector);
      const button = $(buttonSelector);
      if (!button) return;
      const credits = card ? Number(card.dataset.p || 0) : 0;
      if (hasNativeStore() && (_storeProductsState === 'idle' || _storeProductsState === 'loading')) {
        button.textContent = muneaT('purchase.loadingProducts', 'Loading products…');
        button.disabled = true;
        return;
      }
      if (hasNativeStore() && (_storeProductsState === 'unavailable' || !creditProduct(credits))) {
        button.textContent = muneaT('purchase.storeUnavailable', 'The App Store is unavailable right now. Please try again later.');
        button.disabled = true;
        return;
      }
      button.textContent = credits
        ? localizedPurchaseButton(credits)
        : muneaT('purchase.selectPack', 'Choose a credit pack');
      button.disabled = !credits;
    });
    // 確認欄開著時改選另一包、或商店價格剛載回來 → 欄上的字跟著重畫
    syncCreditConfirm();
  }
  async function refreshLocalizedStoreProducts() {
    if (!hasNativeStore() || typeof window.MuneaStore.getProducts !== 'function') {
      _storeProductsState = 'preview';
      renderSubUI();
      renderCreditPurchaseButtons();
      return;
    }
    if (_storeProductsPromise) return _storeProductsPromise;
    _storeProductsState = 'loading';
    renderSubUI();
    renderCreditPurchaseButtons();
    _storeProductsPromise = window.MuneaStore.getProducts()
      .then((result) => {
        _storeProductsState = result && result.ok ? 'ready' : 'unavailable';
        return result;
      })
      .catch(() => {
        _storeProductsState = 'unavailable';
        return { ok: false, reason: 'store_products_unavailable' };
      })
      .finally(() => {
        _storeProductsPromise = null;
        renderSubUI();
        renderCreditPurchaseButtons();
      });
    return _storeProductsPromise;
  }
  function renderSubUI() {
    localizePurchasePlanContent();
    const cur = circlePlan();
    [['plus', 'Plus'], ['pro', 'Pro']].forEach(([pl, Cap]) => {
      const priceEl = $('#price' + Cap);
      if (priceEl) {
        const period = document.createElement('small');
        period.textContent = muneaT(
          _subCyc === 'year' ? 'subscription.perYearShort' : 'subscription.perMonthShort',
          _subCyc === 'year' ? '/year' : '/month',
        );
        priceEl.replaceChildren(document.createTextNode(fmtPrice(pl, _subCyc)), period);
      }
    });
    document.querySelectorAll('.ppk').forEach(c => {
      c.classList.toggle('sel', c.dataset.t === _subPlan);
      c.classList.toggle('is-cur', c.dataset.t === cur);
      c.setAttribute('aria-pressed', String(c.dataset.t === _subPlan));
    });
    // 標題照他現在的方案講：免費講「多一點時間」、Plus 講可以換 Pro、Pro 講他已經是最多的
    const headline = $('#subHeadline');
    if (headline) headline.textContent = cur === 'pro'
      ? muneaT('subscription.headlinePro', "You're on Pro, the plan with the most minutes.")
      : cur === 'plus'
        ? muneaT('subscription.headlinePlus', 'Want to talk longer? Switch to Pro.')
        : muneaT('subscription.headline', 'A little more time to talk, every month.');
    // 2026-11-25：已訂閱的人一眼看得出哪張是「目前方案」（原本只有按鈕寫「你目前就是 Plus」）
    document.querySelectorAll('.ppk').forEach(c => {
      let tag = c.querySelector('.ppk-cur');
      if (c.dataset.t === cur) {
        if (!tag) { tag = document.createElement('span'); tag.className = 'ppk-cur'; (c.querySelector('.ppk-top') || c).appendChild(tag); }
        tag.textContent = muneaT('subscription.currentPlanTag', 'Your plan');
      } else if (tag) tag.remove();
    });

    const cta = $('#subCta');
    if (cta) {
      const rendererCopy = muneaRendererCopy();
      if (hasNativeStore() && (_storeProductsState === 'idle' || _storeProductsState === 'loading')) {
        cta.textContent = muneaT('purchase.loadingProducts', 'Loading products…');
        cta.disabled = true;
      } else if (hasNativeStore() && (_storeProductsState === 'unavailable' || !subscriptionProduct(_subPlan, _subCyc))) {
        cta.textContent = muneaT('purchase.storeUnavailable', 'The App Store is unavailable right now. Please try again later.');
        cta.disabled = true;
      } else {
        const ctaPrice = fmtPrice(_subPlan, _subCyc);
        const ctaValues = {
          currentPlan: cur,
          // 價格後面帶「／月」「／年」：按鈕上寫什麼＝等一下扣什麼（拿不到價格時不硬接單位）
          price: ctaPrice === '—' ? ctaPrice : ctaPrice + muneaT(
            _subCyc === 'year' ? 'subscription.perYearShort' : 'subscription.perMonthShort',
            _subCyc === 'year' ? '/year' : '/month',
          ),
          selectedPlan: _subPlan,
        };
        cta.textContent = rendererCopy
          ? rendererCopy.subscriptionCta(ctaValues)
          : (_subPlan === cur
            ? muneaT('subscription.currentPlanCta', 'You are currently on {plan}', {
              plan: muneaT(`subscription.plan${_subPlan === 'pro' ? 'Pro' : 'Plus'}`, circlePlanLabel(_subPlan)),
            })
            : muneaT(
              cur === 'free' ? 'subscription.subscribeTo' : (PLAN_POINTS[_subPlan] > PLAN_POINTS[cur] ? 'subscription.upgradeTo' : 'subscription.changeTo'),
              PLAN_POINTS[_subPlan] > PLAN_POINTS[cur]
                ? 'Upgrade to {plan} · {price}'
                : 'Switch to {plan} · {price}',
              {
                plan: muneaT(`subscription.plan${_subPlan === 'pro' ? 'Pro' : 'Plus'}`, circlePlanLabel(_subPlan)),
                price: ctaValues.price,
              },
            ));
        cta.disabled = _subPlan === cur;
      }
    }
    renderCreditPurchaseButtons();
    // 免費不能買分鐘（Edward 7/17 拍板 Ⓐ）：加買是會員的東西 → 那一列入口只給已訂閱的人看，免費只看得到訂閱方案。
    const topUpRow = $('#planTopUpRow');
    if (topUpRow) topUpRow.style.display = cur === 'free' ? 'none' : '';
    const manageSub = $('#planCancelBtn');
    if (manageSub) manageSub.hidden = cur === 'free';   // 免費的人沒有訂閱可以管理；「恢復購買」一直都在
    const unlock = $('#pointsUnlockNotice');
    if (unlock) unlock.style.display = cur === 'free' ? '' : 'none';
    renderPlanTrialChip();
    renderTopUpLeft();
    // 確認欄開著就跟著重畫，畫面寫的跟等下要扣的永遠一致
    if (typeof syncPlanConfirm === 'function') syncPlanConfirm();
  }
  // 付費頁右上角的小標：免費的人手上還能聊幾分鐘。拿不到數字就不出現；有訂閱的人看下面那一列（#planTopUpRow），不寫兩次。
  function renderPlanTrialChip() {
    const chip = $('#planTrialChip');
    if (!chip) return;
    const a = circlePlan() === 'free' ? muneaAllowance() : null;
    const text = a && a.mode === 'free_once'
      ? muneaT('subscription.trialChip', '{minutes} min left', { minutes: new Intl.NumberFormat(muneaLocale()).format(muneaNonNegInt(a.remaining)) })
      : '';
    chip.hidden = !text;
    chip.textContent = text;
  }
  // 加買分鐘最上面那兩行：「這個月還有 N 分鐘／1 月 9 日再給 100 分鐘」。只有真的有月額度時才出現；缺哪個就不講哪個，不編。
  function topUpLeftFacts() {
    const f = planMonthFacts();
    if (!f) return null;
    const nf = new Intl.NumberFormat(muneaLocale());
    return { left: nf.format(f.remaining), next: muneaShortDate(f.grantsAt), grant: nf.format(f.grant) };
  }
  window.__muneaTopUpFacts = topUpLeftFacts;
  function renderTopUpLeft() {
    const facts = topUpLeftFacts();
    ['#topUpLeft'].forEach((selector) => {
      const row = $(selector);
      if (!row) return;
      row.hidden = !facts;
      if (!facts) return;
      const now = row.querySelector('.tu-left-now');
      const next = row.querySelector('.tu-left-next');
      if (now) now.textContent = muneaT('purchase.monthLeft', '{minutes} min left this month', { minutes: facts.left });
      if (next) {
        next.textContent = facts.next
          ? muneaT('settings.nextGrant', '{minutes} more on {date}', { date: facts.next, minutes: facts.grant })
          : '';
        next.hidden = !facts.next;
      }
    });
  }
  window.__muneaRenderTopUpLeft = renderTopUpLeft;
  // 有訂閱的人這個月的方案分鐘：方案、每月給幾分、還剩幾分、哪天續訂。只算自己的（沒有共用）。
  // 舊後端（#732）還會回 familyShare＝圈主自己的方案月額，先用它；#752 之後改讀自己錢包的 includedMonthly。
  // 下一次給分鐘是哪一天。分鐘每個月照訂閱那一天給（伺服器 credit_period_window 同一個算法）：
  // 月繳＝到期日那天；年繳的到期日在一年後，要從到期日一個月一個月往回數，找離現在最近的那天。
  // 已經取消續訂的人，到期那天不會再給 → 沒有下一次就回空字串，畫面不講。
  function nextMinutesAt(sub) {
    const end = sub && sub.status === 'active' && sub.expiresAt ? new Date(sub.expiresAt) : null;
    if (!end || Number.isNaN(end.getTime())) return '';
    let next = end;
    for (let back = 1; back <= 12; back += 1) {
      const day = new Date(end.getTime());
      day.setUTCDate(1);
      day.setUTCMonth(day.getUTCMonth() - back);
      const lastDay = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
      day.setUTCDate(Math.min(end.getUTCDate(), lastDay));
      if (day.getTime() <= Date.now()) break;
      next = day;
    }
    return next === end && sub.willRenew === false ? '' : next.toISOString();
  }
  function planMonthFacts() {
    const fam = muneaFamilyShare();
    if (fam) {
      const grant = muneaNonNegInt(fam.monthGrant);
      return { plan: fam.plan === 'pro' ? 'pro' : 'plus', grant, remaining: Math.min(grant, muneaNonNegInt(fam.monthRemaining)), renewsAt: fam.renewsAt, grantsAt: fam.renewsAt };
    }
    const plan = circlePlan();
    if (plan === 'free' || CREDIT_META.includedMonthly === null) return null;
    const grant = PLAN_POINTS[plan] || 0;
    const sub = CREDIT_META.subscription;
    return {
      plan: plan === 'pro' ? 'pro' : 'plus',
      grant,
      remaining: grant ? Math.min(grant, CREDIT_META.includedMonthly) : CREDIT_META.includedMonthly,
      renewsAt: sub && sub.status === 'active' ? sub.expiresAt : '',
      ends: !!sub && sub.willRenew === false,
      grantsAt: nextMinutesAt(sub),
    };
  }
  // 設定頁的方案只有一列（2026-12-29 減法；原本是大數字＋進度條＋「加買分鐘」大按鈕＋四個小連結，佔掉設定頁半個畫面）：
  // 「Plus 方案・還有 72 分鐘」。分鐘＝真的還能聊多久（這個月剩的＋加買的），跟聊聊畫面同一個數；還沒問到就只寫方案。
  // 續訂日、加買的還有幾分鐘，寫在點進去那一頁最上面的 #planTopUpRow。
  // 2026-11-25／26 Edward：沒有共用分鐘、沒有「免費幾天」。
  function renderPlanCard() {
    const card = $('#planCard');
    if (!card) return;
    // 開 App 時先用了快照、結果其實沒登入（登入過期／被登出）→ 快照的數字收回，不能留在訪客畫面上
    const authNow = authState();
    if (_creditFromSnap && authNow.status !== 'signed-in' && authNow.event !== 'INITIAL') {
      resetCreditMeta();
      if (CREDIT_SNAP_DROP_EVENTS.includes(authNow.event)) clearCreditSnap();
    }
    if (!CREDIT_META.allowance && CREDIT_META.includedMonthly === null) restoreCreditSnap();
    const plan = circlePlan();
    const a = muneaAllowance();
    const facts = plan === 'free' ? null : planMonthFacts();
    // 2026-11-26：拿掉「legacy 舊排法」這條退路——它就是 Edward 看到「先舊後新」的那個舊畫面。
    // 有訂閱（本機記的方案）→ plan；其他 → free。分鐘數還沒到就只空著數字那行。
    const mode = plan === 'free' ? 'free' : 'plan';
    card.dataset.mode = mode;
    const shownPlan = mode === 'free' ? '' : (facts ? facts.plan : plan) === 'pro' ? 'Pro' : 'Plus';
    const planName = mode === 'free' ? muneaT('settings.trialTitle', 'Free plan') : muneaT('settings.planName', '{plan} plan', {
      plan: muneaT('subscription.plan' + shownPlan, shownPlan),
    });
    const bought = mode === 'plan' && facts ? muneaNonNegInt(CREDIT_META.purchased) : 0;
    const st = authState();
    let left = null;
    if (mode === 'plan') left = facts ? facts.remaining + bought : null;
    else {
      // 免費會員能聊多久＝主機說的合計（登入送的＋手上還留著的加買分鐘）。以前只看登入送的那份，
      // 訂閱到期降回免費、手上還有加買分鐘的人會看到「還能聊 0 分鐘」，但其實撥得出去（聊聊畫面也寫還有幾分鐘）。
      const onceLeft = a && a.mode === 'free_once' ? muneaNonNegInt(a.remaining) : null;
      const totalLeft = st.status === 'signed-in' && Number.isFinite(POINTS.serverRemaining) ? Math.round(POINTS.serverRemaining) : null;
      left = onceLeft === null ? null : Math.max(onceLeft, totalLeft === null ? 0 : totalLeft);
    }
    // 整句由文字檔決定順序；方案名自己一塊，後半句（還有幾分鐘）放不下就整段換行
    const line = left !== null
      ? muneaT('subscription.planChip', '{plan} · {minutes} min left', { plan: '\u0001', minutes: new Intl.NumberFormat(muneaLocale()).format(left) })
      : mode === 'free' && st.status === 'guest' && st.event !== 'INITIAL'
        ? muneaT('settings.planRowGuest', '{plan} · 5 free minutes when you sign in', { plan: '\u0001' })
        : '\u0001';
    const headTitle = $('#pcHeadTitle'), big = $('#pcBig'), nowLeft = $('#planNowLeft');
    // 中間那個「・」跟著方案名：字大或英日文折成兩行時，第二行才不會用標點開頭
    const [, joint, rest] = (line.split('\u0001')[1] || '').match(/^([\s・·:：]*)([\s\S]*)$/);
    if (headTitle) headTitle.textContent = planName + joint;
    if (big) big.textContent = rest;
    if (nowLeft) nowLeft.textContent = line.replace('\u0001', planName);
    const renew = facts ? muneaShortDate(facts.renewsAt) : '';
    const headMeta = $('#pcHeadMeta'), extra = $('#pcExtra');
    // Plus 的人：下面不再擺一張一樣的「目前方案」卡，它講的「每月幾分鐘、家人圈幾人」併到這裡
    const brief = $('#planNowBrief'), mine = document.querySelector('.ppk[data-t="' + circlePlan() + '"] .ppk-bt');
    if (brief) brief.textContent = mine ? mine.textContent : '';
    if (headMeta) headMeta.textContent = !renew ? '' : facts.ends
      ? muneaT('settings.endsOn', 'Ends {date}', { date: renew })   // 已取消續訂：不能再寫「續訂」
      : muneaT('settings.renewsOn', 'Renews {date}', { date: renew });
    // 付費會員手上另外加買的分鐘：上面那個數字已經算進去了，這裡講其中有幾分鐘是加買的；沒有就不出現
    if (extra) {
      extra.hidden = !bought;
      extra.textContent = bought ? muneaT('settings.boughtLeft', 'Includes {minutes} extra minutes you bought', { minutes: new Intl.NumberFormat(muneaLocale()).format(bought) }) : '';
    }
  }
  window.__muneaRenderPlanCard = renderPlanCard;
  // 手上真的還剩多少點＝伺服器錢包（ptsLeft 優先用 /credits/balance 回來的餘額）。
  // 不可以用 localStorage 的「歷史累計買過」（POINTS.bought）：那個數字只增不減，
  // 而且後台發的點從來不會寫進本機。
  function creditsInHand() { return Math.max(0, Math.round(ptsLeft())); }
  // 點數列（餘額＋說明句）：餘額一變就要重畫。
  // 兩個入口都走這裡——換方案（renderPlanState）與伺服器餘額回來（renderPoints）。
  // 舊寫法只在 renderPlanState 算一次，而 /credits/balance 回來只呼叫 renderPoints：
  // 開機時那兩支並行，餘額後到就沒人重算顯示，畫面會停在「手上沒有點數」的樣子。
  function renderCreditRow() {
    const card = document.querySelector('.plan-card');
    if (!card) return;
    const plan = circlePlan();
    const isFree = plan === 'free';
    const monthly = Object.prototype.hasOwnProperty.call(PLAN_POINTS, plan) ? PLAN_POINTS[plan] : PLAN_POINTS.plus;
    // 免費方案不吃點數（走一次性 5 分鐘體驗）＝一律不能買點數。
    // 但「訂閱過→買過點→退訂掉回免費」的人、以及後台手動發過點的人，手上真的還有點：
    // 那些點看得到、留著、訂閱回來就能用（Edward 7/17 拍板「手上還有點數的話一定看得到餘額」）。
    const inHand = isFree ? creditsInHand() : 0;
    const lbl = card.querySelector('.pts-label');
    const used = card.querySelector('.pts-used');
    const bar = card.querySelector('.pts-bar');
    const note = card.querySelector('.pts-note');
    // 免費沒有月贈點 → 餘額只在「手上真的還有點」時露出來，且不顯示「每月送／已用」與進度條
    if (lbl) lbl.style.display = (!isFree || inHand > 0) ? '' : 'none';
    if (used) used.style.display = isFree ? 'none' : '';
    if (bar) bar.style.display = isFree ? 'none' : '';
    if (!note) return;
    const rendererCopy = muneaRendererCopy();
    const localized = rendererCopy
      ? rendererCopy.planSummary({
        minutes: monthly,
        monthlyCredits: monthly,
        plan,
        remainingCredits: inHand,
      })
      : null;
    note.textContent = localized
      ? localized.note
      : (!isFree
        ? muneaT(
          'subscription.monthlyCreditsNote',
          '{credits} credits provide about {minutes} minutes of conversation. Add more when they run out to keep talking.',
          { credits: monthly, minutes: monthly },
        )
        : (inHand > 0
          ? muneaT(
            'subscription.freeCreditsLeft',
            'Your unused {credits} credits will remain available. Subscribe to Plus or Pro to use them for conversations.',
            { credits: inHand },
          )
          : muneaT(
            'subscription.freePlanNote',
            "You're on the Free plan. Sign in to get 5 minutes to talk, and invite 1 family member to your family circle. With Plus or Pro you get minutes to talk every month, longer history, and room for more family.",
          )));
  }
  // renderPoints 在頂層 scope、方案額度表（PLAN_POINTS）在這層，所以掛出去給它呼叫
  window.__muneaRenderCreditRow = renderCreditRow;
  function renderPlanState() {
    const plan = circlePlan();
    const label = circlePlanLabel(plan);
    const pts = Object.prototype.hasOwnProperty.call(PLAN_POINTS, plan) ? PLAN_POINTS[plan] : PLAN_POINTS.plus;
    const rendererCopy = muneaRendererCopy();
    const localizedPlan = rendererCopy
      ? rendererCopy.planSummary({
        minutes: pts,
        monthlyCredits: pts,
        plan,
        remainingCredits: creditsInHand(),
      })
      : null;
    const sn = $('#setPlanName'); if (sn) sn.textContent = localizedPlan
      ? localizedPlan.name
      : muneaT('settings.planName', '{plan} plan', { plan: label });
    // 帳號卡右上角唯一的身份標籤（開發測試帳號會蓋成 TEST）
    renderMemBadge(plan);
    // 首頁頭像旁的「免費」標籤也看方案：以前只在登入狀態變動時重畫，方案變了它不動
    try { renderFreeMemberBadge(); } catch (e) {}
    const sg = $('#setPlanGrant'); if (sg) sg.textContent = pts;
    // 換方案後本機記著的「已用」可能比新方案的月額度還大 → 夾到額度上限。
    // 舊寫法在這裡填 Math.round(pts * 0.3)，那是憑空生出來的假數字（畫面會寫「每月送 100 · 已用 30」，
    // 誰都沒用過那 30 點）。真相在伺服器，本機只負責不要顯示超過額度的數。
    if (POINTS.total !== pts) { POINTS.total = pts; if (POINTS.used > pts) POINTS.used = pts; }
    if (typeof renderPoints === 'function') renderPoints();
    const _isFreeP = plan === 'free';
    renderCreditRow();   // 餘額與說明句統一在這支算（renderPoints 也會呼叫它）
    const _tBtn = $('#topUpBtn'); if (_tBtn) _tBtn.style.display = _isFreeP ? 'none' : '';
    renderPlanCard();
    renderSubUI();
  }
  window.__muneaRenderPlanState = renderPlanState;
  // 月/年繳
  document.querySelectorAll('.scyc-btn').forEach((b, i) => b.addEventListener('click', () => {
    document.querySelectorAll('.scyc-btn').forEach(x => x.classList.toggle('on', x === b));
    const th = $('#scycThumb'); if (th) th.style.transform = 'translateX(' + (i * 100) + '%)';
    _subCyc = b.dataset.cyc; renderSubUI();
  }));
  // 選方案欄
  document.querySelectorAll('.ppk').forEach(c => c.addEventListener('click', () => {
    const changed = _subPlan !== c.dataset.t;
    _subPlan = c.dataset.t;
    renderSubUI();
    if (!changed) return;
    // 2026-11-26 質感互動：選中的卡輕輕彈一下、訂閱鈕上的字換一下（重新觸發動畫）
    [c, $('#subCta')].forEach((el) => { if (!el) return; el.classList.toggle('mn-pop', false); void el.offsetWidth; el.classList.add('mn-pop'); });
  }));
  // ===== 確認欄：畫面寫什麼＝就扣什麼（唯一真相＝_subPlan／_subCyc）=====
  // 舊寫法在開欄當下把方案抄進 _planPick 就不再更新：欄開著時改選方案或月/年繳，
  // 欄位文字與實際扣款會對不上（選 Plus 卻扣 Pro、寫月費卻扣年費）。一律重畫、不留舊值。
  //
  // 資安檢測 L3（交易資源控管）——訂閱與分鐘包共用這一個確認欄元件（.plan-confirm-bar）：
  //   4.1.3.1.1 交易前主動通知：按「訂閱／買」只開欄，欄上寫商品名稱、金額（商店回傳的當地價格）、交易方式。
  //   4.1.3.1.2 可拒絕：欄上有「取消」，按了只收欄。唯一會叫出商店付款視窗的是 payFromConfirmBar（欄上的確認鍵）。
  //   4.1.3.2.3(3) 預授權宣告：訂閱另外寫扣款週期、每期金額、會自動續訂。
  //   4.1.3.1.3 付款完成通知：買成功後同一條欄改寫「付款完成」＋商品、金額、時間，旁邊的鍵通到購買紀錄。
  // 訂閱頁用 #planConfirm、加買分鐘那張單用 #topUpConfirm；host＝欄開著時要墊高的那塊內容
  // （訂閱頁的條款要捲得到；加買是張小單、後面整片壓暗，墊高只會讓它突然往上跳，所以沒有 host）。
  const CONFIRM_BARS = {
    plan: { bar: '#planConfirm', text: '#planConfirmText', yes: '#planYes', no: '#planNo', host: '#planModal .sub-body' },
    topUp: { bar: '#topUpConfirm', text: '#topUpConfirmText', yes: '#topUpYes', no: '#topUpNo' },
  };
  // 單子裡的字：標題（要做什麼）→ 一列一件事（每月幾分、幾個人、多少錢）→ 小字（扣款週期、交易方式）。文字全部來自 rendererCopy。
  function confirmBarHtml(view) {
    const last = (view.rows || []).length - 1;
    const rows = (view.rows || []).filter((row) => row && row[1]).map((row, index) =>
      `<span class="pc-row${index === last ? ' is-price' : ''}"><span>${muneaEscapeHtml(row[0])}</span><b>${muneaEscapeHtml(row[1])}</b></span>`).join('');
    const small = [view.renewal, view.body].filter(Boolean).map(muneaEscapeHtml);
    return `<b class="pc-t">${muneaEscapeHtml(view.heading || view.title)}</b>`
      + (rows ? `<span class="pc-rows">${rows}</span>` : '')
      + `<small>${small.join('<br>')}</small>`;
  }
  function planConfirmHtml(plan, cyc) {
    const rendererCopy = muneaRendererCopy();
    const values = {
      billingPeriod: cyc,
      credits: PLAN_POINTS[plan],
      members: CIRCLE_LIMITS[plan],
      plan,
      price: fmtPrice(plan, cyc),
    };
    const periodPrice = values.price === '—' ? values.price : values.price + muneaT(
      cyc === 'year' ? 'subscription.perYearShort' : 'subscription.perMonthShort',
      cyc === 'year' ? '/year' : '/month',
    );
    const localized = rendererCopy
      ? rendererCopy.planConfirmation(values)
      : {
        action: muneaT('subscription.confirmAction', 'Confirm with Apple'),
        body: muneaT(
          'subscription.confirmBody',
          'Apple will handle the payment. You can manage or cancel anytime in the App Store.',
        ),
        cancel: muneaT('subscription.cancel', 'Cancel'),
        heading: muneaT('subscription.confirmHeading', 'Subscribe to {plan}', {
          plan: muneaT(`subscription.plan${plan === 'pro' ? 'Pro' : 'Plus'}`, circlePlanLabel(plan)),
        }),
        rows: [
          [muneaT('subscription.rowMinutes', 'Each month'), muneaT('purchase.creditsAmount', '{credits} minutes', values)],
          [muneaT('subscription.rowCircle', 'Family circle'), muneaT('subscription.familyMembersShort', 'Up to {members} people', values)],
          [muneaT('subscription.rowPrice', 'Price'), periodPrice],
        ],
        renewal: muneaT(
          cyc === 'year' ? 'subscription.confirmRenewYearly' : 'subscription.confirmRenewMonthly',
          cyc === 'year' ? 'Renews automatically every year at {price}.' : 'Renews automatically every month at {price}.',
          { price: values.price },
        ),
        title: muneaT(
          'subscription.confirmTitle',
          'Confirm {plan} · {price}',
          {
            plan: muneaT(`subscription.plan${plan === 'pro' ? 'Pro' : 'Plus'}`, circlePlanLabel(plan)),
            price: periodPrice,
          },
        ),
      };
    const yes = $('#planYes'); if (yes) yes.textContent = localized.action;
    const no = $('#planNo'); if (no) no.textContent = localized.cancel;
    return confirmBarHtml(localized);
  }
  // 分鐘包的確認欄。金額只用商店回傳的當地價格：安裝版拿不到就回 null＝不開欄、不讓買（不退回寫死的台幣）。
  function creditConfirmView(credits) {
    if (hasNativeStore() && !creditProduct(credits)) return null;
    const rendererCopy = muneaRendererCopy();
    // 分鐘數的寫法跟購買紀錄同一套（1,000），確認欄、付款完成通知、購買紀錄三處的商品名稱才會一致
    const values = { credits, creditsLabel: creditsLabelText(credits), price: fmtCreditPrice(credits) };
    return rendererCopy && typeof rendererCopy.creditConfirmation === 'function'
      ? rendererCopy.creditConfirmation(values)
      : {
        action: muneaT('subscription.confirmAction', 'Confirm with Apple'),
        body: muneaT('purchase.confirmBody', 'Apple will handle the payment. This is a one-time charge and does not renew.'),
        cancel: muneaT('subscription.cancel', 'Cancel'),
        heading: muneaT('purchase.confirmHeading', 'Buy {credits} minutes', { credits: values.creditsLabel }),
        rows: [[muneaT('subscription.rowPrice', 'Price'), values.price]],
        title: muneaT('purchase.confirmTitle', 'Confirm {credits} extra minutes · {price}', {
          credits: values.creditsLabel,
          price: values.price,
        }),
      };
  }
  function creditsLabelText(credits) {
    return new Intl.NumberFormat(muneaLocale()).format(Math.round(Number(credits) || 0));
  }
  function openConfirmBar(where, html, yesText, noText) {
    const ui = CONFIRM_BARS[where];
    const bar = ui ? $(ui.bar) : null;
    const text = ui ? $(ui.text) : null;
    if (!bar || !text) return false;
    text.innerHTML = html;
    const yes = $(ui.yes); if (yes) yes.textContent = yesText;
    const no = $(ui.no); if (no) no.textContent = noText;
    bar.style.display = '';
    // 欄是釘在畫面下方的，內容要墊高，最底下的按鈕與說明才不會被蓋住
    const body = ui.host ? document.querySelector(ui.host) : null;
    if (body) body.style.paddingBottom = (bar.offsetHeight + 18) + 'px';
    return true;
  }
  function closeConfirmBar(where) {
    const ui = CONFIRM_BARS[where];
    if (!ui) return;
    if (where === 'plan') _planPick = null;
    if (_packPick && _packPick.where === where) _packPick = null;
    if (_receiptAt === where) _receiptAt = null;
    const bar = $(ui.bar); if (bar) bar.style.display = 'none';
    const body = ui.host ? document.querySelector(ui.host) : null;
    if (body) body.style.paddingBottom = '';
  }
  function closeTopUpModal() {
    closeConfirmBar('topUp');   // 關掉這張單＝放棄這次購買，別讓確認欄下次打開還掛在那
    const modal = $('#topUpModal'); if (modal) modal.classList.remove('show');
  }
  function showCreditConfirm(credits, where) {
    const view = creditConfirmView(credits);
    if (!view) return false;
    if (!openConfirmBar(where, confirmBarHtml(view), view.action, view.cancel)) return false;
    if (where === 'plan') _planPick = null;
    if (_receiptAt === where) _receiptAt = null;
    _packPick = { credits, where };
    return true;
  }
  // 分鐘包確認欄開著時改選另一包、或商店價格剛載回來 → 跟著重畫；那一包買不了就收起來
  function syncCreditConfirm() {
    if (!_packPick || _payInFlight) return;
    const where = _packPick.where;
    const card = document.querySelector('#topUpModal .tu-card.on');
    const credits = card ? Number(card.dataset.p || 0) : 0;
    if (!credits || !showCreditConfirm(credits, where)) closeConfirmBar(where);
  }
  // 「買分鐘」那顆鍵只走到這裡：先確定有登入，再開確認欄；不會直接叫商店付款視窗
  function requestCreditPurchase(credits, where) {
    const authNow = window.MuneaAuth && typeof window.MuneaAuth.state === 'function' ? window.MuneaAuth.state() : {};
    if (!authNow.authUserId) {
      toast(muneaT('purchase.signInRequiredBody', 'Sign in to buy, restore, and use credits across your devices.'), 4200);
      if (typeof openAuthSheet === 'function') openAuthSheet();
      return;
    }
    if (!showCreditConfirm(credits, where)) {
      toast(muneaT('purchase.storeUnavailable', 'The App Store is unavailable right now. Please try again later.'), 4200);
    }
  }
  function planConfirmOpen() { const b = $('#planConfirm'); return !!b && b.style.display !== 'none'; }
  // 付款失敗要講「為什麼」，不要全部混成一句（同邀請碼 105 號的教訓）
  function planPurchaseFailMessage(reason) {
    const purchaseFlow = muneaPurchaseFlow();
    return purchaseFlow
      ? purchaseFlow.failureMessage(reason)
      : muneaT('purchase.failed', 'The purchase could not be completed. Please try again later.');
  }
  function showPlanConfirm() {
    const bar = $('#planConfirm'); if (!bar) return;
    // 金額只用商店回傳的當地價格：安裝版拿不到這個方案的價格就不開欄（訂閱鈕這時本來就按不了）
    if (hasNativeStore() && !subscriptionProduct(_subPlan, _subCyc)) { hidePlanConfirm(); return; }
    _planPick = _subPlan;
    _packPick = _packPick && _packPick.where === 'plan' ? null : _packPick;
    if (_receiptAt === 'plan') _receiptAt = null;
    $('#planConfirmText').innerHTML = planConfirmHtml(_subPlan, _subCyc);
    bar.style.display = '';
    // 欄是釘在畫面下方的，內容要墊高，最底下的條款連結與按鈕才不會被蓋住（蘋果要求條款看得到）
    const body = document.querySelector('#planModal .sub-body');
    if (body) body.style.paddingBottom = (bar.offsetHeight + 18) + 'px';
  }
  function hidePlanConfirm() { closeConfirmBar('plan'); }
  // 欄開著時改選方案／月年繳 → 跟著重畫；選回目前方案就收起來（沒東西好確認）
  function syncPlanConfirm() {
    if (!planConfirmOpen()) return;
    // 商店付款視窗開著、或「付款完成」通知還在：欄上的字不跟著方案重畫
    // （方案一生效，下面那行「選回目前方案」會把欄收掉，使用者就看不到付款完成通知）
    if (_payInFlight || _receiptAt === 'plan') return;
    // 欄上是分鐘包：由 syncCreditConfirm 負責（renderCreditPurchaseButtons 會叫它）
    if (_packPick && _packPick.where === 'plan') return;
    if (_subPlan === circlePlan()) { hidePlanConfirm(); return; }
    showPlanConfirm();
  }
  // 現在跑在哪個商店上（付款完成通知要寫收款的商店）；問不到平台一律當 iPhone
  function currentStoreId() {
    try {
      const cap = window.Capacitor;
      return cap && typeof cap.getPlatform === 'function' && cap.getPlatform() === 'android' ? 'google' : 'apple';
    } catch (e) { return 'apple'; }
  }
  // 付款完成通知（4.1.3.1.3 保守做法）：沿用同一條確認欄，寫「付款完成」＋商品、金額、時間、收款的商店；
  // 主鍵「知道了」收起來，旁邊的鍵通到購買紀錄。order＝剛剛欄上確認的那一筆。
  function showPurchaseReceipt(where, order) {
    const rendererCopy = muneaRendererCopy();
    const view = rendererCopy && typeof rendererCopy.purchaseReceipt === 'function'
      ? rendererCopy.purchaseReceipt({
        ...order,
        store: purchaseStoreName(currentStoreId()),
        time: purchaseDateText(Date.now()),
      })
      : null;
    const html = view
      ? '<span class="mate-row"><span class="mate-ava"><img class="ava-img" src="avatars/ningning-face.webp" alt=""></span>'
        + `<span class="mate-who"><span>${muneaEscapeHtml(muneaT('companion.nening.name', 'Nina'))}</span><span class="mate-role">${muneaEscapeHtml(muneaT('home.companionRole', 'AI health companion'))}</span></span></span>`
        + `<b class="pc-t">${muneaEscapeHtml(view.title)}</b><span class="pc-rows">`
        + `<span class="pc-row"><span>${muneaEscapeHtml(view.item)}</span><b>${muneaEscapeHtml(view.price)}</b></span>`
        + `<span class="pc-row is-note"><span>${muneaEscapeHtml(view.time)}</span><span>${muneaEscapeHtml(view.store)}</span></span></span>`
      : '';
    if (!view || !openConfirmBar(where, html, view.done, view.history)) {
      // 欄開不起來就退回原本那一行提示，至少讓人知道買成功了
      closeConfirmBar(where);
      toast(order.kind === 'subscription'
        ? subscriptionSuccessMessage(order.plan)
        : muneaT('purchase.success', '{credits} credits were added to your account.', {
          credits: creditsLabelText(order.credits),
        }), 4200);
      return false;
    }
    if (where === 'plan') _planPick = null;
    if (_packPick && _packPick.where === where) _packPick = null;
    _receiptAt = where;
    return true;
  }
  // 使用者剛在確認欄按下去的那一筆入帳了 → 記下來，成功訊息改由「付款完成」通知講（不另跳提示條）。
  // 背景到帳的（自動續訂、延後付款完成）不是這一筆，照舊跳提示條。
  function markPaidFromConfirmBar(productId) {
    if (!_payInFlight || _payInFlight.productId !== productId) return false;
    _payInFlight.applied = true;
    return true;
  }
  // 唯一會叫出商店付款視窗的地方：只有確認欄上的確認鍵（#planYes／#topUpYes）走得到這裡，
  // 買的就是欄上寫的那一樣（訂閱看 _planPick／_subCyc，分鐘包看 _packPick）。按「取消」不會經過這裡。
  async function payFromConfirmBar(where) {
    const ui = CONFIRM_BARS[where];
    const pack = _packPick && _packPick.where === where ? _packPick : null;
    const plan = where === 'plan' && !pack ? _planPick : null;
    if (!ui || (!pack && !plan) || _payInFlight) return;
    if (!hasNativeStore()) return;
    // 未登入不先開商店付款——付完款才發現綁不了帳號，是 2026-07-22 Guideline 2.1(b) 退件級的體驗
    const authNow = window.MuneaAuth && typeof window.MuneaAuth.state === 'function' ? window.MuneaAuth.state() : {};
    if (!authNow.authUserId) {
      closeConfirmBar(where);
      toast(muneaT('purchase.signInRequiredBody', 'Sign in to buy, restore, and use credits across your devices.'), 4200);
      if (typeof openAuthSheet === 'function') openAuthSheet();
      return;
    }
    const order = pack
      ? { kind: 'credits', credits: pack.credits, creditsLabel: creditsLabelText(pack.credits), price: fmtCreditPrice(pack.credits), productId: window.MuneaStore.ptsId(pack.credits) }
      : { kind: 'subscription', plan, billingPeriod: _subCyc, price: fmtPrice(plan, _subCyc), productId: window.MuneaStore.subId(plan, _subCyc) };
    const b = $(ui.yes);
    const purchaseFlow = muneaPurchaseFlow();
    setBtnBusy(b, purchaseFlow
      ? purchaseFlow.connectingMessage()
      : muneaT('purchase.connectingStore', 'Connecting to the App Store…'));
    const flight = { productId: order.productId, applied: false };
    _payInFlight = flight;
    let r;
    try { r = await window.MuneaStore.purchase(order.productId); }
    catch (e) { r = { ok: false, reason: 'error' }; }
    finally { _payInFlight = null; }
    clearBtnBusy(b, muneaT('subscription.confirmAction', 'Confirm with Apple'));
    // 生效由 __muneaApplyPurchase 統一做；這裡只負責講結果
    if (flight.applied) { showPurchaseReceipt(where, order); return; }
    if (r.ok) {   // 商店交回來的是早就入帳過的那一筆：沒有新的扣款，不跳付款完成通知
      if (where === 'topUp') closeTopUpModal(); else closeConfirmBar(where);
      return;
    }
    if (r.reason === 'cancelled') { toast(muneaT('purchase.cancelled', 'Purchase cancelled. You were not charged.')); return; }
    if (r.reason === 'pending') {
      toast(muneaT('purchase.pending', 'Apple is processing this purchase. Your balance will update automatically.'));
      closeConfirmBar(where);
      return;
    }
    toast(planPurchaseFailMessage(r.reason), pack ? 5200 : 4200);
  }
  // 確認欄上右邊那顆：平常是「取消」（只收欄，不會叫商店）；付款完成通知上是「購買紀錄」
  function dismissConfirmBar(where) {
    const wasReceipt = _receiptAt === where;
    if (where === 'topUp' && wasReceipt) closeTopUpModal(); else closeConfirmBar(where);
    if (!wasReceipt) return;
    // 購買紀錄是另一張全螢幕頁；先把付費頁收掉，回來時直接看到設定頁上更新後的方案與分鐘
    // （加買那張單也可能是從付費頁打開的，所以不分哪一條都收）
    { const page = $('#planModal'); if (page) page.classList.remove('show'); }
    openPurchaseHistory();
  }
  // 確認欄上左邊那顆主鍵：付款完成通知上是「知道了」；平常是「向商店確認」
  function acknowledgeReceipt(where) {
    if (_receiptAt !== where) return false;
    if (where === 'topUp') closeTopUpModal(); else closeConfirmBar(where);
    return true;
  }
  // 訂閱鈕
  if ($('#subCta')) $('#subCta').addEventListener('click', () => {
    const cur = circlePlan();
    if (_subPlan === cur) {
      toast(muneaT('subscription.currentPlanCta', 'You are currently on {plan}', {
        plan: muneaT(`subscription.plan${_subPlan === 'pro' ? 'Pro' : 'Plus'}`, circlePlanLabel(_subPlan)),
      }));
      return;
    }
    showPlanConfirm();
  });
  if ($('#planYes')) $('#planYes').addEventListener('click', async () => {
    if (acknowledgeReceipt('plan')) return;   // 付款完成通知上的「知道了」
    if (!_planPick && !(_packPick && _packPick.where === 'plan')) return;
    // App 裡走真的商店付款（iPhone：StoreKit；Android：Google Play）；網頁預覽維持示範切換
    if (window.MuneaStore && window.MuneaStore.available()) {
      await payFromConfirmBar('plan');
      return;
    }
    // 安裝版沒有付款層＝不能買，絕不能當成買成功（示範切換只留給網頁預覽與開發包；資安檢測 L3 交易類）
    if (!devShortcutsAllowed()) {
      hidePlanConfirm();
      toast(muneaT('purchase.storeUnavailable', 'The App Store is unavailable right now. Please try again later.'), 4200);
      return;
    }
    const picked = _planPick;
    hidePlanConfirm();
    if (!picked) return;   // 網頁預覽的分鐘包不經過確認欄（示範加分鐘在「買」那顆鍵上），這裡只收欄
    try { localStorage.setItem('munea.plan', picked); localStorage.removeItem('munea.planNext'); } catch (e2) {}
    renderPlanState();
    if (typeof renderFcRoster === 'function') { try { renderFcRoster(); } catch (e3) {} }
    toast(subscriptionSuccessMessage(picked), 4200);
  });
  if ($('#planNo')) $('#planNo').addEventListener('click', () => dismissConfirmBar('plan'));
  // 按單子外面暗掉的地方＝取消（付款完成通知上＝知道了）；商店付款視窗開著時不理它
  document.querySelectorAll('.pc-scrim').forEach((scrim) => scrim.addEventListener('click', () => {
    if (_payInFlight) return;
    const where = scrim.dataset.where === 'topUp' ? 'topUp' : 'plan';
    if (!acknowledgeReceipt(where)) closeConfirmBar(where);
  }));
  // 加買分鐘那張單上的確認欄：同一套規則
  if ($('#topUpYes')) $('#topUpYes').addEventListener('click', async () => {
    if (acknowledgeReceipt('topUp')) return;
    if (!(_packPick && _packPick.where === 'topUp')) return;
    if (window.MuneaStore && window.MuneaStore.available()) {
      await payFromConfirmBar('topUp');
      return;
    }
    closeConfirmBar('topUp');
  });
  if ($('#topUpNo')) $('#topUpNo').addEventListener('click', () => dismissConfirmBar('topUp'));
  // 截圖與測試用：網頁預覽沒有商店，直接把分鐘包確認欄與付款完成通知叫出來看畫面（安裝版不開這個口）
  if (devShortcutsAllowed()) {
    window.__purchaseConfirmTest = {
      credits: (credits) => showCreditConfirm(credits, 'topUp'),
      receipt: (where, order) => showPurchaseReceipt(where === 'plan' ? 'plan' : 'topUp', order),
    };
  }
  if ($('#planCancelBtn')) $('#planCancelBtn').addEventListener('click', async () => {
    const b = $('#planCancelBtn');
    if (window.MuneaStore && window.MuneaStore.available() && typeof window.MuneaStore.manageSubscriptions === 'function') {
      setBtnBusy(b, muneaT('purchase.manageSubscription', 'Manage subscription'));
      const result = await window.MuneaStore.manageSubscriptions();
      clearBtnBusy(b, muneaT('purchase.manageSubscription', 'Manage subscription'));
      if (!result.ok) {
        toast(muneaT(
          'purchase.manageSubscriptionUnavailable',
          'Subscription management could not be opened. Use Settings → Apple Account → Subscriptions on your iPhone.',
        ));
      }
      return;
    }
    toast(muneaT(
      'purchase.manageSubscriptionInstructions',
      'Use Settings → Apple Account → Subscriptions on your iPhone to manage or cancel.',
    ));
  });
  if ($('#managePlanBtn')) $('#managePlanBtn').addEventListener('click', () => {
    hidePlanConfirm();       // 每次進來都從乾淨狀態開始，不留上次挑到一半的確認欄
    _subPlan = circlePlan() === 'free' ? 'plus' : 'pro';   // 免費帳號一打開預設選 Plus（推薦那張）；已訂閱的照舊停在 Pro
    renderSubUI();
    $('#planModal').classList.add('show');
    void refreshLocalizedStoreProducts();
    void refreshServerPlanEntitlement();
    void refreshServerCredits();   // 方案頁上也有分鐘數；只問方案的話，後台剛開通的人會看到舊分鐘
  });
  // 免費額度用完那張「看看方案」（index.html 的 MMPLAN.upsell）是直接把付費頁打開，沒有向商店要價格：
  // 這次開 App 還沒載過價格的人，訂閱鍵會卡在「正在載入商品…」按不下去。這裡先走一次設定頁那顆鍵的開頁動作。
  // （那段是 index.html 的行內程式，有內容安全雜湊鎖著，所以補在這裡、不去改它。）
  document.addEventListener('click', (e) => {
    if (!e.target || typeof e.target.closest !== 'function' || !e.target.closest('#mm-upsell-go')) return;
    const open = $('#managePlanBtn'); if (open) open.click();
  }, true);
  if ($('#planClose')) $('#planClose').addEventListener('click', () => {
    hidePlanConfirm();       // 關頁面＝放棄這次變更，別讓它下次開頁還掛在那
    $('#planModal').classList.remove('show');
  });
  // 恢復購買（蘋果硬規定）：原生付款層在（真機）→ 交給它；不在（網頁預覽）→ 誠實說明
  // 真機直接走 MuneaStore.restore；每筆交易仍須先經伺服器驗證才套用權益。
  if ($('#restoreBtn')) $('#restoreBtn').addEventListener('click', async () => {
    const b = $('#restoreBtn');
    if (!(window.MuneaStore && window.MuneaStore.available() && typeof window.MuneaStore.restore === 'function')) {
      toast(muneaT('purchase.restoreInAppOnly', 'Restore Purchases is available in the iPhone app.'));
      return;
    }
    const purchaseFlow = muneaPurchaseFlow();
    setBtnBusy(b, purchaseFlow
      ? purchaseFlow.restoringMessage()
      : muneaT('purchase.restoring', 'Restoring purchases…'));
    const result = await window.MuneaStore.restore();
    clearBtnBusy(b, muneaT('purchase.restore', 'Restore purchases'));
    toast(
      purchaseFlow
        ? purchaseFlow.restoreMessage(result)
        : result.ok
          ? muneaT('purchase.restoreSuccess', 'Your purchases were restored and access is being updated.')
          : result.reason === 'none'
            ? muneaT('purchase.restoreNone', 'No active subscription was found to restore.')
            : planPurchaseFailMessage(result.reason),
      result.reason === 'apple_account_token_mismatch' ? 5200 : 4200,
    );
  });
  if ($('#legalTermsLink')) $('#legalTermsLink').addEventListener('click', e => { e.preventDefault(); openInAppReader('terms'); });
  if ($('#legalPrivacyLink')) $('#legalPrivacyLink').addEventListener('click', e => { e.preventDefault(); openInAppReader('privacy'); });
  if ($('#purchaseHistoryBtn')) $('#purchaseHistoryBtn').addEventListener('click', () => openPurchaseHistory());
  // 付費頁最上面「還有幾分鐘／加買分鐘」那一列：走加買分鐘唯一那扇門（向商店要價格、確認單從乾淨狀態開始）
  if ($('#planTopUpRow')) $('#planTopUpRow').addEventListener('click', () => {
    if (circlePlan() === 'free') return;   // 雙保險：免費不能加買
    hidePlanConfirm();
    const open = $('#topUpBtn'); if (open) open.click();
  });
  renderPlanState();
  // 蘋果內購（StoreKit）購買成功 → 前端生效的唯一入口。
  // Mac 原生端付款成功（含沙盒測試）就呼叫這支，傳 App Store Connect 的產品 ID（見金流步驟單第 4 步表）。
  // 回傳 true=已生效、false=不認得的產品 ID。示範按鈕之後換真金流時，也一律改走這支。
  window.__muneaApplyPurchase = function (productId, purchase) {
    const pid = String(productId || '');
    const SUB_PID = {
      'net.munea.app.plus.monthly': 'plus', 'net.munea.app.plus.yearly': 'plus',
      'net.munea.app.pro.monthly': 'pro', 'net.munea.app.pro.yearly': 'pro'
    };
    const PT_PID = { 'net.munea.app.points.200': 100, 'net.munea.app.points.500': 300, 'net.munea.app.points.1000': 600, 'net.munea.app.points.1800': 1000 };
    // 主機驗證通過時順手帶回來的訂閱與錢包（store.js 放在 purchase 上）：買完當下就用它畫，
    // 不等下一次問主機——付完錢畫面還是舊分鐘，是最容易讓人以為「錢付了東西沒到」的時刻。
    const paidSubscription = purchase && purchase.billing && purchase.billing.subscription;
    const paidWallet = purchase && purchase.walletSummary;
    // 開發包的本機模擬購買（TEST 身分）主機上沒有這筆，不回頭問主機，免得模擬的結果馬上被蓋回去
    const simulated = !!(purchase && purchase.developmentSimulation);
    if (SUB_PID[pid]) {
      try { localStorage.setItem('munea.plan', SUB_PID[pid]); localStorage.removeItem('munea.planNext'); } catch (e) {}
      trackProductEvent('subscription_purchased', { productId: pid, plan: SUB_PID[pid] });
      if (paidSubscription && typeof paidSubscription === 'object') CREDIT_META.subscription = paidSubscription;
      // 月額：主機有帶就用主機的；沒帶就先當「不知道」（方案卡那行空著），不沿用免費時期的 0
      if (!applyServerWalletSummary(paidWallet)) { CREDIT_META.includedMonthly = null; try { saveCreditSnap(); } catch (e0) {} }
      renderSubscriptionEndDate(paidSubscription);
      renderPlanState();
      if (typeof renderFcRoster === 'function') { try { renderFcRoster(); } catch (e2) {} }
      if (!simulated) void refreshMembershipFromServer();
      // 使用者剛在確認欄按的那一筆：成功訊息改由「付款完成」通知講（商品、金額、時間）；背景到帳的照舊跳提示條
      if (!markPaidFromConfirmBar(pid)) {
        toast(subscriptionSuccessMessage(SUB_PID[pid], purchase && purchase.billing && purchase.billing.subscription), 4200);
      }
      return true;
    }
    if (PT_PID[pid]) {
      try { localStorage.setItem('munea.ptsBought', String((POINTS.bought || 0) + PT_PID[pid])); } catch (e3) {}
      trackProductEvent('points_purchased', { productId: pid, points: PT_PID[pid] });
      // 畫面上的分鐘讀的是主機的合計；只改手機上的累計數它不會動。主機有帶新合計就當場套上，
      // 沒帶（或是開發包的本機模擬）就把手上的合計先加上這次買的，接著向主機問一次真的。
      if (!applyServerWalletSummary(paidWallet) && Number.isFinite(POINTS.serverRemaining)) {
        POINTS.serverRemaining += PT_PID[pid];
      }
      pushWallet(); renderAfterCreditChange();
      if (!simulated) void refreshServerCredits();
      if (!markPaidFromConfirmBar(pid)) {
        toast(muneaT('purchase.success', '{credits} credits were added to your account.', {
          credits: new Intl.NumberFormat(muneaLocale()).format(PT_PID[pid]),
        }));
      }
      return true;
    }
    return false;
  };
  const famSwitch = $('#famSwitch');
  if (famSwitch) famSwitch.addEventListener('click', e => {
    const b = e.target.closest('.fam-switch-item'); if (!b) return;
    const p = b.dataset.person;
    if (p === 'all') showFamAll();
    else if (p === 'invite') {
      // 家人頁的邀請入口跟設定頁同一套規則：2026-07-31 起免費也能邀，只有圈滿了才擋
      if (loadCircle().length >= (CIRCLE_LIMITS[circlePlan()] || 4)) { toast(muneaT('familyCircle.fullUpgradeToast', '全家健康圈滿了，升級方案可以邀請更多家人。')); return; }
      if ($('#inviteFamModal')) { fillInvCode(true); $('#inviteFamModal').classList.add('show'); }
    }
    else showFamPerson(p, b.dataset.rel, b.dataset.init, b.dataset.tint);
  });
  const healthList = $('#healthList');
  if (healthList) healthList.addEventListener('click', e => {
    const r = e.target.closest('.health-row'); if (!r) return;
    showFamPerson(r.dataset.person, r.dataset.rel, r.dataset.init, r.dataset.tint);
  });
  renderFamRoster();   // 開頁就以家庭圈名單為準重建家人頁（兩本帳合一）
  // 五項都還沒有數字：連接卡移到最上面、五格收成一行小的，不要滿頁都是「—」（2026-12-20）
  const paintDeviceState = window.MMDEV;
  window.MMDEV = function () {
    const out = paintDeviceState.apply(this, arguments);
    const card = $('#stConnectCard'), go = $('#stConnectGo'), page = $('#status');
    const none = ['steps', 'sleep', 'hr', 'bp', 'spo2'].every(k => (($('#' + k + 'Num') || {}).textContent || '—') === '—');
    if (page) page.classList.toggle('st-none', !!(none && card && !card.hidden));
    const H = window.MuneaHealth, st = H && H.available && H.available() && H.metricStates ? H.metricStates() : null;
    const off = st ? st.bp === 'off' : !localStorage.getItem('munea.devicesOn');
    if (go) go.textContent = none && off ? muneaT('status.connectNow', '去連接') : muneaT('status.manageDevices', '管理裝置 ›');
    return out;
  };
  window.MMDEV();
  // 狀態頁底部「接上 Apple 健康」卡 → 點了直接進「連接裝置」頁（Edward 7/9：綠字連結要真的能走）
  if ($('#stConnectCard')) $('#stConnectCard').addEventListener('click', () => { window.__connectFrom = 'status'; showView('connect'); });
  // ===== 家人頁走勢：跟狀態頁同一套柱圖（index.html window.MMTREND），活動量與睡眠一起切 7 天／30 天 =====
  // 資料＝那位家人同步來的日記帳（v.log，最多 35 天）。30 天內連兩天都湊不到就整張不出現，不畫空柱子。
  let _famRange = 'week';
  function openFamTrends(open) {
    const btn = $('#famTrendBtn'), body = $('#famTrendBody');
    if (!btn || !body) return;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    body.hidden = !open;
  }
  if ($('#famTrendBtn')) $('#famTrendBtn').addEventListener('click', () => { openFamTrends($('#famTrendBody').hidden); renderFamTrends(); });   // 打開才量得到圖的寬度，所以打開後再畫一次
  function renderFamTrends() {
    const wrap = $('#famTrends'), kit = window.MMTREND;
    if (!wrap || !kit) return;
    const rv = famVitalsFor(currentPerson);
    const log = rv && rv.log && typeof rv.log === 'object' ? rv.log : {};
    const pick = (days, field) => days.map(x => { const n = +((log[x.iso] || {})[field]) || 0; return n > 0 ? n : null; });
    const got = vals => vals.filter(v => v !== null);
    const average = vals => got(vals).reduce((a, b) => a + b, 0) / got(vals).length;
    const month = kit.days(30), days = _famRange === 'month' ? month : kit.days(7);
    const loc = muneaLocale(), none = muneaT('status.noRecord', '沒有紀錄');
    const showSteps = got(pick(month, 'steps')).length >= 2, showSleep = got(pick(month, 'sleepHours')).length >= 2;
    wrap.hidden = !(showSteps || showSleep);
    $('#famActCard').hidden = !showSteps;
    $('#famSleepCard').hidden = !showSleep;
    if (showSteps) {
      const vals = pick(days, 'steps'), num = n => kit.big(Math.round(n).toLocaleString(loc));
      kit.draw('famActChart', 'famActChip', days, vals, 7000,
        got(vals).length ? muneaT('status.dailyAverageSteps', '日均 {steps} 步', { steps: num(average(vals)) }) : none,
        i => muneaT('status.stepsValue', '{steps} 步', { steps: num(vals[i]) }));
    }
    if (showSleep) {
      const vals = pick(days, 'sleepHours'), num = n => kit.big(Math.round(n * 10) / 10);
      kit.draw('famSleepChart', 'famSleepChip', days, vals, 7.5,
        got(vals).length ? muneaT('status.dailyAverageHours', '日均 {hours} 小時', { hours: num(average(vals)) }) : none,
        i => muneaT('status.hoursValue', '{hours} 小時', { hours: num(vals[i]) }));
    }
  }
  if ($('#famRange')) $('#famRange').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    _famRange = b.dataset.range;
    $('#famRange').dataset.on = _famRange;
    $$('#famRange button').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
    renderFamTrends();
  });

  // ── 就診摘要 ──────────────────────────────────────────
  // 入口有三個：今天的看診任務卡、設定頁、以及就診推播。
  // 2026-07-29 改成全螢幕子頁後，關閉走 nav-back，不再有遮罩可以點掉。
  if ($('#reportClose')) $('#reportClose').addEventListener('click', closeVisitSummary);

  // 期間切換：診間現場也能切（醫生問「這狀況多久了」→ 當場切到 60 天給他看）
  if ($('#rptPeriodTabs')) $('#rptPeriodTabs').addEventListener('click', async e => {
    const b = e.target.closest('.seg-btn');
    if (!b) return;
    const days = parseInt(b.dataset.days, 10);
    if (!days || days === _rptPeriod) return;
    _rptPeriod = days;
    setVisitSummaryPeriod(days);          // 也更新預設值，下次打開就是這個
    syncVisitSummaryTabs();
    try { trackProductEvent('visit_summary_period_changed', { periodDays: days }); } catch (e2) {}
    await loadVisitSummaryInto(days);
  });

  // 匯出：按一下就好（Edward 2026-07-29：「不需要顯示一堆提醒或流程，
  // 直接轉為 PDF 然後跳出 App 分享的系統預設窗」）。
  // 原本要先答一個 confirm、再選 1/2/3 的 prompt 選單，兩關才拿得到檔案，
  // 而且那兩個都是瀏覽器的原生醜視窗。現在：PDF → 系統分享面板，其餘交給 iOS。
  //
  // 為什麼還留退路：window.print() 在 iOS 的 WKWebView **完全無效**，所以
  // App 內一定要走原生外掛；瀏覽器開的時候沒有外掛，退回系統分享純文字。
  if ($('#rptExportBtn')) $('#rptExportBtn').addEventListener('click', async () => {
    const btn = $('#rptExportBtn');
    if (btn.dataset.busy === '1') return;      // 連按兩下不要跑兩份
    btn.dataset.busy = '1';
    const hasNativePdf = !!(muneaExportPlugin() && typeof muneaExportPlugin().sharePdf === 'function');
    try { trackProductEvent('visit_summary_exported', { periodDays: _rptPeriod, path: hasNativePdf ? 'pdf' : 'text' }); } catch (e) {}
    try {
      if (hasNativePdf) {
        const r = await exportVisitSummaryPdf(_rptLastSummary);
        if (!r.ok) toast(muneaT('visit.pdfFailed', 'PDF 這次沒做出來，請再試一次'));
        return;
      }
      // 沒有 PDF 外掛（安卓、瀏覽器）：退回系統分享純文字，仍然是「按一下就跳系統視窗」
      const text = visitSummaryAsText(_rptLastSummary);
      const saver = muneaSaveFilePlugin();
      if (saver) {
        // 安卓：健康內容不放剪貼簿（別的 App 可能讀得到），一律走系統分享面板
        await saver.shareText({ text }).catch(() => toast(muneaT('visit.exportUnsupported', '這台裝置沒辦法匯出，晚點在手機上試')));
        return;
      }
      if (navigator.share) { await navigator.share({ text }).catch(() => {}); return; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        toast(muneaT('visit.copied', '摘要複製好了'));
        return;
      }
      toast(muneaT('visit.exportUnsupported', '這台裝置沒辦法匯出，晚點在手機上試'));
    } finally {
      btn.dataset.busy = '';
    }
  });

  // 發起挑戰面板
  const chalModal = $('#chalModal');
  const closeChal = () => chalModal && chalModal.classList.remove('show');
  // 「找誰一起」吃全家健康圈真名單（排除本人）、開窗時重畫；圈空時給邀請引導——不再用寫死的示範四人（7/15 修）
  function chalEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function renderInviteList() {
    const box = $('#inviteList'); if (!box) return;
    const mem = loadCircle().filter(m => !m.self);
    if (!mem.length) {
      box.innerHTML = '<div class="iv-empty">' + muneaT('familyCircle.emptyInvitePick', '圈裡還沒有家人。先到家人頁「邀請家人加入」，之後就能在這裡找他們一起。') + '</div>';
      return;
    }
    // 格子照人數排，最後一個人不落單：5 位一排（名字長就 3＋2）、6 位 3＋3，其餘一排四格
    const n = mem.length, longName = mem.some(m => /[\w'.-]{7,}|[^\x00-\x7f]{4,}/.test(m.name));
    box.dataset.cols = String(n % 5 === 0 ? (longName ? (n === 5 ? 3 : 4) : 5) : n % 3 === 0 ? 3 : 4);
    box.innerHTML = mem.map(m =>
      '<button type="button" class="iv on" data-name="' + chalEsc(m.name) + '"><span class="iv-ava"><span class="init-ava ' + chalEsc(personTint(m)) + '">' + chalEsc(famInit(m)) + '</span></span>' + chalEsc(m.name) + '</button>'
    ).join('');
  }
  if ($('#newChalBtn')) $('#newChalBtn').addEventListener('click', () => {
    if (!chalModal) return;
    renderInviteList();
    applyChalKind('');    // 每次打開都從「先選一件事」開始，選了才長出那件事要填的
    showRewardRows(false);
    recalcWalk(true);   // 名單重畫後人數會變，目標步數建議跟著重算
    // 預填日期：運動=今天開始、問答=後天截止、揪一攤=這週六、抽獎=今天（時間欄各有預設）
    try {
      const t0 = new Date();
      const sat = new Date(t0); sat.setDate(sat.getDate() + (((6 - sat.getDay() + 7) % 7) || 7));
      const due = new Date(t0); due.setDate(due.getDate() + 2);
      const w7 = new Date(t0); w7.setDate(w7.getDate() + 7);
      if ($('#walkDue') && !$('#walkDue').value) { $('#walkDue').value = isoOf(w7); if (typeof syncWalkDays === 'function') syncWalkDays(); }
      if ($('#quizDue') && !$('#quizDue').value) $('#quizDue').value = isoOf(due);
      if ($('#voteDue') && !$('#voteDue').value) $('#voteDue').value = isoOf(due);
      if ($('#evDate') && !$('#evDate').value) $('#evDate').value = isoOf(sat);
      if ($('#drawDate') && !$('#drawDate').value) $('#drawDate').value = isoOf(t0);
    } catch (e) {}
    chalModal.classList.add('show');
  });
  const WD_KEYS = ['mood.weekdayShortSun', 'mood.weekdayShortMon', 'mood.weekdayShortTue', 'mood.weekdayShortWed', 'mood.weekdayShortThu', 'mood.weekdayShortFri', 'mood.weekdayShortSat'];
  const WD_ZH = ['日', '一', '二', '三', '四', '五', '六'];
  function fmtDay(d) {
    if (!(muneaLocale() || 'zh-TW').startsWith('zh')) {
      return new Intl.DateTimeFormat(muneaLocale(), { month: 'numeric', day: 'numeric', weekday: 'short' }).format(d);
    }
    return (d.getMonth() + 1) + '/' + d.getDate() + '（' + muneaT('mood.weekdayLabel', '週{day}', { day: muneaT(WD_KEYS[d.getDay()], WD_ZH[d.getDay()]) }) + '）';
  }
  function isoOf(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  // 就診日期（Edward 2026-08-01：原本只給未來 14 天，兩個月後的回診記不進來）。
  // 用手機自己的年月日行事曆——四個語系的月份、星期、排列順序都由系統給，
  // 不必為了日期硬刻四套文字。今天／明天留成快捷，長輩最常用的還是一點就好。
  function visitPickedISO() {
    const input = $('#visitDate');
    return (input && input.value) || '';
  }
  function visitDateLabel(d) {
    // 中文的排法會擠成「2026年8月2日週日」——星期直接黏在日期後面。
    // 日文自己會加括號、英文西文本來就有逗號，所以只在缺分隔的語系補一個空格。
    // 日期跟時間排在同一行，今年的就不寫年份
    const year = d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' };
    const parts = new Intl.DateTimeFormat(muneaLocale(), Object.assign(year, {
      month: muneaLocale() === 'en' || muneaLocale() === 'es' ? 'short' : 'numeric', day: 'numeric', weekday: 'short',
    })).formatToParts(d);
    // 判斷「要不要補空格」不能看前一段是不是分隔符號——中文的「日」本身就是分隔符號，
    // 看類型會誤判成不用補（第一版就錯在這裡）。改看前一段的最後一個字：
    // 已經是空白或左括號（日文的「(土)」）就不補，其餘才補。
    return parts.map((part, i) => {
      const prev = parts[i - 1];
      const tail = prev ? prev.value.slice(-1) : '';
      const alreadySeparated = !prev || /[\s([（]/.test(tail);
      return (part.type === 'weekday' && !alreadySeparated ? ' ' : '') + part.value;
    }).join('').trim();
  }
  // 選時間的欄位：手機自己印的是「上午 09:00」，跟全 App 的 14:30 不是同一種寫法。
  // 照日期欄的做法：字由我們寫，手機那顆欄位透明蓋在上面，點下去還是開手機的選時間畫面。
  function paintTimeFields() {
    document.querySelectorAll('.visit-time, .chal-input[type="time"]').forEach(input => {
      let face = input.previousElementSibling;
      if (!face || !face.classList.contains('time-face')) {
        const box = document.createElement('label');
        box.className = 'visit-datefield';
        face = document.createElement('span');
        face.className = 'visit-datetext time-face';
        face.setAttribute('aria-hidden', 'true');
        input.replaceWith(box);
        box.append(face, input);
        ['input', 'change'].forEach(type => input.addEventListener(type, paintTimeFields));
      }
      face.textContent = _clock12(input.value);
    });
  }
  paintTimeFields();
  ['munea:locale-ready', 'munea:locale-change'].forEach(type => window.addEventListener(type, paintTimeFields));
  function syncVisitDateField() {
    const input = $('#visitDate');
    const text = $('#visitDateText');
    if (!input || !text) return;
    const iso = input.value;
    const d = iso ? new Date(iso + 'T00:00') : null;
    text.textContent = (d && !Number.isNaN(d.getTime()))
      ? visitDateLabel(d)
      : muneaT('appointment.pickDate', '選日期');
  }
  function visitLeadMinutes() {
    const on = document.querySelector('#visitLeadChips .mchip.on');
    const raw = on ? Number(on.dataset.m) : NaN;
    return Number.isFinite(raw) ? raw : VISIT_LEAD_DEFAULT;
  }
  function wireVisitLeadChips() {
    const box = $('#visitLeadChips');
    if (!box || box.dataset.wired) return;
    box.dataset.wired = '1';
    box.addEventListener('click', (e) => {
      const chip = e.target.closest('.mchip');
      if (!chip) return;
      box.querySelectorAll('.mchip').forEach(x => x.classList.remove('on'));
      chip.classList.add('on');
    });
  }
  function resetVisitLead() {
    const box = $('#visitLeadChips');
    if (!box) return;
    box.querySelectorAll('.mchip').forEach(x =>
      x.classList.toggle('on', Number(x.dataset.m) === VISIT_LEAD_DEFAULT));
  }
  function resetVisitDate() {
    const input = $('#visitDate');
    if (!input) return;
    const now = new Date();
    input.min = isoOf(now);              // 提醒不能設在過去
    input.value = isoOf(now);
    syncVisitDateField();
  }
  function wireVisitDateField() {
    const input = $('#visitDate');
    if (!input || input.dataset.wired) return;
    input.dataset.wired = '1';
    input.addEventListener('change', syncVisitDateField);
    input.addEventListener('input', syncVisitDateField);
    input.min = isoOf(new Date());
  }
  function loadActs() { try { return JSON.parse(localStorage.getItem('munea.activities')) || []; } catch (e) { return []; } }
  function saveActs(a) { noteSharedItems('activities'); try { localStorage.setItem('munea.activities', JSON.stringify(a)); } catch (e) {} syncPush('activities', a); if (window.MuneaNotify) window.MuneaNotify.sync(); }
  // 聊聊 AI 記行程（7/16 Edward「約吃飯被設成看診」）：約會/聚餐/出遊走揪一攤這本帳，
  // 同步與「活動前 30 分提醒」都沿用現成水管（saveActs 內建）；看診/用藥帳本完全不碰
  window.__muneaAddPersonalEvent = async function (a) {
    const rawTitle = String((a && a.title) || '').trim();
    const title = (rawTitle && muneaIsCleanSpeechText(rawTitle)) ? rawTitle : muneaT('event.familyTitle', '和家人的約');
    const dateISO = String((a && a.dateISO) || '').trim();
    const time = String((a && a.time) || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, error: 'invalid_date_or_time' };
    const when = new Date(dateISO + 'T' + time + ':00');
    if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() - 60000) return { ok: false, error: 'event_time_in_past' };
    const rawPlace = String((a && a.place) || '').trim();
    const act = {
      id: Date.now(), kind: 'event', names: [], owner: myFeedName(),
      title, place: (rawPlace && muneaIsCleanSpeechText(rawPlace)) ? rawPlace : '',
      dateISO, time, dateLabel: fmtDay(when) + ' ' + _clock12(time),
    };
    const acts = loadActs(); acts.push(act); saveActs(acts);
    try { renderActCard(act); } catch (e) {}
    try { if (window.__muneaRenderDailyTasks) window.__muneaRenderDailyTasks(); } catch (e) {}
    try { trackProductEvent('activity_created', { kind: 'event', source: 'voice-ai' }); } catch (e) {}
    return { ok: true, title, label: act.dateLabel };
  };
  // 家庭圈另外四種活動也要能用講的開（Edward 2026-08-01：所有家庭圈活動）。
  // 揪一攤走上面的 __muneaAddPersonalEvent（已驗過的路、不動）；這裡負責
  // 一起運動／機智問答／投票／抽獎。缺什麼就回什麼錯誤代碼，讓寧寧照著問，
  // 不要默默用預設值把活動發出去——發出去全家人都看得到，改起來很尷尬。
  window.__muneaAddFamilyActivity = async function (a) {
    a = a || {};
    const kind = String(a.kind || '').trim().toLowerCase();
    if (!['walk', 'quiz', 'vote', 'draw'].includes(kind)) return { ok: false, error: 'unsupported_activity_kind' };
    const dateISO = String(a.dateISO || '').trim();
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(a.time || '')) ? String(a.time) : '20:00';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return { ok: false, error: 'invalid_date' };
    const day = new Date(dateISO + 'T00:00');
    if (Number.isNaN(day.getTime())) return { ok: false, error: 'invalid_date' };
    const when = new Date(dateISO + 'T' + time + ':00');
    if (when.getTime() < Date.now() - 60000) return { ok: false, error: 'activity_time_in_past' };
    // 字數上限：中日文一個字塞得下的資訊量，拉丁字母要用兩倍的字元寫。
    // 共用 24 會把英文的獎品名切掉（「A walk with your grandkid」→「grandki」，
    // 2026-08-01 截圖看見）。
    const nameCap = (muneaLocale() === 'en' || muneaLocale() === 'es') ? 48 : 24;
    const clean = (v) => {
      const raw = String(v || '').trim().slice(0, nameCap);
      return (raw && muneaIsCleanSpeechText(raw)) ? raw : '';
    };
    const act = { id: Date.now(), kind, names: [], owner: myFeedName() };
    const dueLabel = muneaT('activity.dueAt', '{when} 截止', { when: fmtDay(day) + ' ' + _clock12(time) });
    if (kind === 'walk') {
      const today = new Date();
      const day0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      act.startISO = isoOf(today);
      act.days = Math.max(1, Math.round((day - day0) / 86400000));
      act.dateISO = dateISO; act.dueTime = time; act.dueLabel = dueLabel;
      // 步數目標：跟畫面上自己開的一樣、預設三萬步。
      // 少了這個，卡片會印出「大家一起走 非數值 步」（2026-08-01 截圖才看見——
      // 文字測試只看回傳 ok，看不到卡片上寫什麼）。
      const goalRaw = Number(a.stepGoal);
      act.goal = (Number.isFinite(goalRaw) && goalRaw >= 1000 && goalRaw <= 200000)
        ? Math.round(goalRaw / 1000) * 1000
        : 30000;
      act.title = muneaT('activity.exercise', '一起運動');
    } else if (kind === 'quiz') {
      const n = Number(a.questionCount);
      act.q = (Number.isFinite(n) && n >= 5 && n <= 20) ? Math.round(n) : 10;
      act.title = muneaT('activity.quiz', '機智問答');
      act.dueISO = dateISO; act.dueTime = time; act.dueLabel = dueLabel;
    } else if (kind === 'vote') {
      const question = clean(a.title);
      if (!question) return { ok: false, error: 'vote_question_required' };
      const opts = (Array.isArray(a.options) ? a.options : []).map(clean).filter(Boolean).slice(0, 3);
      if (opts.length < 2) return { ok: false, error: 'vote_needs_two_options' };
      act.title = question; act.opts = opts; act.votes = {};
      act.dueISO = dateISO; act.dueTime = time; act.dateISO = dateISO; act.dueLabel = dueLabel;
    } else {
      const prizes = (Array.isArray(a.prizes) ? a.prizes : []).map(clean).filter(Boolean).slice(0, 3);
      if (!prizes.length) return { ok: false, error: 'draw_prize_required' };
      act.prizes = prizes.map(name => ({ name, n: 1 }));
      act.prize = prizes[0];        // 舊欄位留著：通知、記錄簿、家人動態都還在讀它
      act.dateISO = dateISO; act.dueTime = time;   // 小標籤要印時間，靠這格
      act.when = fmtDay(day) + ' ' + _clock12(time);
      act.title = muneaT('activity.luckyDrawTitle', '幸運抽獎');
    }
    const acts = loadActs(); acts.push(act); saveActs(acts);
    try { renderActCard(act); } catch (e) {}
    try { if (window.__muneaRenderDailyTasks) window.__muneaRenderDailyTasks(); } catch (e) {}
    try { trackProductEvent('activity_created', { kind: kind, source: 'voice-ai' }); } catch (e) {}
    return { ok: true, kind, title: act.title, label: act.dueLabel || act.when || '' };
  };
  // 五種活動各自的圖示（跟「發起活動」那五格同一套），活動牆、已結束的清單、記錄簿都用它
  const ACT_ICONS = {
    walk: '<path d="M4 16v-2.4c0-2.1-1-3.1-1-5.6 0-2.7 1.5-6 4.5-6C9.4 2 10 3.8 10 5.5c0 3.1-2 5.7-2 8.7V16a2 2 0 1 1-4 0Z"/><path d="M20 20v-2.4c0-2.1 1-3.1 1-5.6 0-2.7-1.5-6-4.5-6C14.6 6 14 7.8 14 9.5c0 3.1 2 5.7 2 8.7V20a2 2 0 1 0 4 0Z"/>',
    quiz: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 5 .3c0 1.7-2.5 2.2-2.5 3.7M12 17h.01"/>',
    event: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 11h18M9 16h6"/>',
    vote: '<path d="M5 12l4 4L19 6"/><rect x="3" y="14" width="18" height="7" rx="2"/>',
    draw: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M5 12v9h14v-9"/><path d="M7.5 8a2.5 2.5 0 1 1 0-5C10 3 12 5.5 12 8c0-2.5 2-5 4.5-5a2.5 2.5 0 1 1 0 5"/>',
  };
  // 種類是從雲端或本機資料讀回來的：只回我們自己清單裡的字，不把外面的值接進畫面
  function actIconKind(kind) { return Object.keys(ACT_ICONS).find(k => k === kind) || 'event'; }
  function actIconHtml(kind) {
    const k = actIconKind(kind);
    return '<span class="ak-ico" data-k="' + k + '"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + ACT_ICONS[k] + '</svg></span>';
  }
  // 排名次：一樣多就同名次、下一位跳號；前三名有人並列就都不給皇冠，全部都一樣時根本沒有名次可排
  function rankWithTies(rows) {
    const live = rows.filter(r => r.v != null).sort((a, b) => b.v - a.v);
    live.forEach((r, i) => {
      r.rank = i && live[i - 1].v === r.v ? live[i - 1].rank : i + 1;
    });
    const tied = live.some((r, i) => i && r.rank <= 3 && live[i - 1].v === r.v);
    live.forEach(r => { r.tie = tied; });
    const flat = live.length > 1 && live[0].v === live[live.length - 1].v;
    return { flat, rows: live.concat(rows.filter(r => r.v == null)) };
  }
  function rankBadge(r, flat) {
    if (flat) return '';
    if (r.v == null) return '<span class="walk-rank none" aria-hidden="true"></span>';
    return '<span class="walk-rank' + (r.tie ? '' : r.rank <= 3 ? ' r' + r.rank : '') + '">' + r.rank + '</span>';
  }
  function personFace(n, cls) {
    return '<span class="init-ava ' + personTint(n) + (cls ? ' ' + cls : '') + '">' + muneaEscapeHtml(avaInitialFor(n)) + '</span>';
  }
  // 做完那一刻的彩帶：往這張卡裡灑一次，灑完自己收掉；系統開了「減少動態」就不灑
  function celebrateIn(host, count) {
    if (!host || homeCardCalm()) return;
    const conf = document.createElement('div');
    conf.className = 'draw-confetti act-confetti'; conf.setAttribute('aria-hidden', 'true');
    const colors = ['var(--mood-0)', 'var(--mood-5)', 'var(--mood-1)', 'var(--mood-2)', 'var(--tint-ning)'];
    for (let k = 0; k < (count || 22); k += 1) {
      const p = document.createElement('i');
      p.style.left = (4 + Math.random() * 92) + '%';
      p.style.background = colors[k % colors.length];
      p.style.animationDelay = (Math.random() * 0.4).toFixed(2) + 's';
      conf.appendChild(p);
    }
    host.appendChild(conf);
    setTimeout(() => conf.remove(), 2400);
  }
  function buildRankList(act, final) {
    const waiting = actParts(act).filter(n => (act.answers || {})[n] === undefined);
    const ranked = final || !waiting.length;
    const { flat, rows } = rankWithTies(Object.entries(act.answers || {}).filter(r2 => ranked || r2[0] !== '你').map(r2 => ({ n: r2[0], v: Number(r2[1]) || 0,
      score: muneaT('activity.rankCorrectCount', '答對 {count} 題', { count: Number(r2[1]) || 0 }) })));
    return '<div class="rank-list">' + rows.map(r =>
      '<div class="rank-row">' + (ranked ? rankBadge(r, flat) : '') + personFace(r.n) +
        '<b>' + muneaEscapeHtml(actDisplayName(r.n)) + '</b><span class="rank-score">' + r.score + '</span></div>').join('') +
      waiting.map(n => '<div class="rank-row quiet">' + personFace(n) + '<b>' + muneaEscapeHtml(actDisplayName(n)) + '</b><span class="rank-score">' +
        (final ? muneaT('activity.notTaken', '這次沒參加') : muneaT('activity.quizStateTodo', '還沒作答')) + '</span></div>').join('') + '</div>';
  }
  // 揪一攤：我要去／我沒空 ＋ 名單（Edward 7/9：補完整互動）
  function renderEventBody(act, box, just) {
    const rsvp = act.rsvp || {};
    const my = rsvp['你'];
    // 活動時間過了就鎖住（時間點以前才能選、之後只看結果）— Edward 7/9
    let locked = false;
    try { if (act.dateISO) { const dt = new Date(act.dateISO + 'T' + (act.time || '23:59')); if (!isNaN(dt) && dt < new Date()) locked = true; } } catch (e) {}
    // 每個人只出現一次，站在自己回的那一邊；點了以後自己的頭像當場換邊
    const everyone = [...new Set(actParts(act).concat(Object.keys(rsvp)))];
    const side = n => (rsvp[n] === 'go' || rsvp[n] === 'no') ? rsvp[n] : '';
    const groups = [['go', muneaT('activity.rsvpGoLabel', '要去')], ['no', muneaT('activity.rsvpNoLabel', '沒空')], ['', muneaT('activity.rsvpWaitLabel', '還沒回')]]
      .map(([k, label]) => ({ k, label, names: everyone.filter(n => side(n) === k) })).filter(g => g.names.length);
    box.innerHTML =
      '<div class="ad-note">' + (act.dateLabel ? '<b>' + muneaEscapeHtml(act.dateLabel) + '</b>' : '') + (act.place ? '<span>' + muneaEscapeHtml(act.place) + '</span>' : '') + '</div>' +
      '<div class="rsvp-btns"><button type="button" class="rsvp-btn go' + (my === 'go' ? ' on' : '') + '" data-r="go" aria-pressed="' + (my === 'go') + '"' + (locked ? ' disabled' : '') + '>' + muneaT('activity.rsvpGo', '我要去') + '</button>' +
      '<button type="button" class="rsvp-btn no' + (my === 'no' ? ' on' : '') + '" data-r="no" aria-pressed="' + (my === 'no') + '"' + (locked ? ' disabled' : '') + '>' + muneaT('activity.rsvpNo', '我沒空') + '</button></div>' +
      '<div class="rv-list">' + groups.map(g => '<div class="rv-row"><span class="rv-lbl">' + g.label + '</span><span class="rv-who">' + g.names.map(n =>
        '<span class="rv-p' + (just && n === '你' ? ' just' : '') + '">' + personFace(n) + muneaEscapeHtml(actDisplayName(n)) + '</span>').join('') + '</span></div>').join('') + '</div>' +
      (locked ? '<div class="qc-num">' + muneaT('activity.rsvpLocked', '活動時間到了，不能再改。') + '</div>' : '');
    if (!locked) box.querySelector('.rsvp-btns').addEventListener('click', e => {
      const b = e.target.closest('.rsvp-btn'); if (!b || b.disabled || b.dataset.r === my) return;
      act.rsvp = act.rsvp || {}; act.rsvp['你'] = b.dataset.r;
      const acts = loadActs(); const t = acts.find(a => a.id === act.id); if (t) t.rsvp = act.rsvp; saveActs(acts);
      renderEventBody(act, box, true);
      repaintActsFromLocal();   // 外面那張卡的「還沒回」跟著換
      if (b.dataset.r === 'go') celebrateIn(box, 14);
    });
  }
  // 一起運動：進度條 ＋ 每人步數（你的自動吃 Apple 健康、其他人吃帶回的數據）
  // 一起運動的名次（Edward 2026-08-01「這裡可以做個排名」）。
  // 兩條規矩：① 平手就同名次、下一位跳號（走一樣多不該有人被排後面）
  //          ② 0 步的人不給名次——沒資料不等於走最少，排他第 8 名是替他認了沒發生的事。
  function walkRanked(names, steps) {
    return rankWithTies(names.map(n => { const v = Math.max(0, +steps[n] || 0); return { name: n, steps: v, v: v || null }; }));
  }
  // 某個人在這場活動裡真正走了多少（Edward 2026-08-01）
  //
  // 以前直接抓「今天的總步數」——早上十點發起，那八千步是活動開始前走的，
  // 卻整份灌進大家一起完成的目標裡，數字一開始就是假的。
  //
  // 現在：發起當天只算超出基準線的部分，之後每天算整天。跨天的資料從
  // 雲端的每日紀錄拿；拿不到就只認今天的增量，寧可少算也不要憑空多加。
  // 舊活動沒有 baseline，維持原本算法——進行中的活動數字不該一夜之間變小。
  function walkStepsFor(act, name) {
    let latest = 0, log = null;
    try {
      if (name === '你') {
        const h = JSON.parse(localStorage.getItem('munea.health.last') || 'null');
        if (h && h.s && typeof h.s.steps === 'number') latest = h.s.steps;
        const hist = JSON.parse(localStorage.getItem('munea.health.history') || 'null');
        if (hist && typeof hist === 'object') log = hist;
      } else {
        const v = famVitalsFor(name);
        if (v && v.steps) latest = +v.steps;
        if (v && v.log && typeof v.log === 'object') log = v.log;
      }
    } catch (e) {}
    latest = Math.max(0, +latest || 0);
    if (!act.baseline || !act.startISO) return latest || +((act._steps || {})[name]) || 0;   // 舊活動：照舊
    const base = Math.max(0, +act.baseline[name] || 0);
    const start = act.startISO;
    const today = isoOf(new Date());
    // 截止後走的不算進這一場：最後一天＝今天或截止日，看誰先到（2026-12-20 前會一直往上加）
    const due = String(actEndISO(act) || '');
    const last = /^\d{4}-\d{2}-\d{2}$/.test(due) && due < today ? due : today;
    if (!log) {
      if (last !== today) return 0;   // 已經過了截止日、又沒有每日紀錄：今天的步數跟這一場無關
      // 只拿得到最新的數字：唯一能誠實計算的就是「今天比基準多走的」
      return today === start ? Math.max(0, latest - base) : Math.max(0, latest - base);
    }
    let sum = 0;
    const d = new Date(start + 'T00:00');
    const end = new Date(last + 'T00:00');
    for (let guard = 0; d <= end && guard < 400; guard += 1, d.setDate(d.getDate() + 1)) {
      const key = isoOf(d);
      const day = log[key];
      const s = Math.max(0, +((day && (day.steps !== undefined ? day.steps : day.s)) || (key === today ? latest : 0)) || 0);
      sum += (key === start) ? Math.max(0, s - base) : s;
    }
    return sum;
  }
  const walkCheered = new Set();
  function renderWalkBody(act, box) {
    const goal = +act.goal || 30000;
    const parts = actParts(act);
    const steps = {};
    parts.forEach(n => { steps[n] = walkStepsFor(act, n); });
    const sum = parts.reduce((s, n) => s + (+steps[n] || 0), 0);
    const pct = Math.min(100, goal ? Math.round(sum / goal * 100) : 0);
    const gap = Math.max(0, goal - sum);
    const { flat, rows } = walkRanked(parts, steps);
    const sumBold = '<b>' + sum.toLocaleString() + '</b>';
    box.innerHTML =
      '<div class="walk-sum' + (gap > 0 ? '' : ' met') + '">' + (gap > 0
        ? muneaT('activity.walkSumGap', '{sumBold} 步，還差 {gap} 步', { sumBold, gap: gap.toLocaleString() })
        : muneaT('activity.walkSumMet', '{sumBold} 步，達標了！', { sumBold })) + '</div>' +
      '<div class="walk-bar"><i style="width:' + pct + '%"></i></div>' +
      '<div class="walk-people">' + rows.map(r => {
        // 名次徽章只給真的有步數的人。0 步不是「最後一名」——可能只是手機還沒同步，
        // 標成第 8 名等於替使用者認了一件他沒做的事（Edward 2026-08-01「不要假設用戶做了什麼」）。
        const val = r.steps > 0
          ? r.steps.toLocaleString() + ' ' + muneaT('health.unit.steps', '步')
          : muneaT('activity.walkNoSteps', '還沒有資料');
        // 底色長度＝這個人佔全家已經走的幾成（不是佔目標：看的是「我也出了一份力」）。長度看得出來，就不再寫一次百分比。
        const share = sum > 0 ? Math.round(r.steps / sum * 100) : 0;
        return '<div class="walk-p' + (r.steps > 0 ? '' : ' quiet') + '">' +
          '<i class="wp-bar" style="width:' + share + '%"></i>' + rankBadge(r, flat) +
          personFace(r.name) + '<b>' + muneaEscapeHtml(actDisplayName(r.name)) + '</b>' +
          '<span>' + val + '</span></div>';
      }).join('') + '</div>' +
      '<div class="qc-num">' + muneaT('activity.walkAutoNote', '步數會自動帶進來，不用自己填。') + '</div>';
    // 走到目標：第一次看到那一刻灑一次，之後再打開就安靜
    if (gap <= 0 && goal > 0 && !walkCheered.has(String(act.id))) { walkCheered.add(String(act.id)); setTimeout(() => celebrateIn(box), 380); }
  }
  // 家庭記錄簿（Edward 2026-08-01）
  //
  // 以前這頁是三張寫死在畫面上的範例卡，沒有任何程式在讀真的活動——而活動到期時
  // announceActEnd() 說「收進家庭記錄簿」、saveActs() 卻把它從清單刪掉，資料就沒了。
  // App 對使用者說了一件沒發生的事。現在到期的活動真的存進這本簿子。
  const FAMILY_BOOK_KEY = 'munea.familyBook';
  const FAMILY_BOOK_MAX = 30;          // 留最近 30 筆就夠翻，不必無限長
  function loadFamilyBook() {
    try { const a = JSON.parse(localStorage.getItem(FAMILY_BOOK_KEY) || '[]'); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function recordInFamilyBook(a, resultText, people) {
    try {
      const book = loadFamilyBook();
      if (book.some(x => x && String(x.id) === String(a.id))) return;   // 同一場只記一次
      book.unshift({
        id: a.id,
        kind: a.kind || 'custom',
        title: String(a.title || '').slice(0, 40),
        endedAt: Date.now(),
        result: String(resultText || '').slice(0, 60),
        people: (people || []).filter(Boolean).slice(0, 6).map(n => String(n).slice(0, 40)),
      });
      localStorage.setItem(FAMILY_BOOK_KEY, JSON.stringify(book.slice(0, FAMILY_BOOK_MAX)));
      syncPush('familyBook', book.slice(0, FAMILY_BOOK_MAX));
    } catch (e) {}
  }
  // 活動結束那句首頁動態的共用零件（2026-11-15）。
  //
  // 以前這幾句是寫死的中文，英日西的首頁會冒出「「Family walking challenge」結束了，
  // 收進家庭記錄簿」。現在句子走四語文案表；粗體在這裡包（文案表不准放 HTML），
  // 活動名、人名、選項是使用者自己打的字，進 innerHTML 前先消毒。
  // 注意：存進 munea.familyFeed2 的是「當下語言排好的整句」，之後換語言、舊的那幾則不會跟著變。
  function actEndFeedValues(a, extra) {
    return Object.assign({
      title: muneaEscapeHtml((a && a.title) || muneaT('activity.defaultTitle', '活動')),
      book: '<b>' + muneaT('feed.familyBook', '家庭記錄簿') + '</b>',
    }, extra || {});
  }
  function actFeedBold(text) { return '<b>' + muneaEscapeHtml(text) + '</b>'; }
  // 活動結束時，依種類公布結果進記錄簿（不再只是「結束了」）
  function announceActEnd(a) {
    try {
      if (a.kind === 'quiz' && a.answers && Object.keys(a.answers).length) {
        const top = Object.entries(a.answers).sort((x, y) => y[1] - x[1])[0];
        // 「你」是存庫代號：自己答對最多時換成當下語言的「你」，句子也走第二人稱那條
        // （日文不能寫「あなたさん」、西文動詞要跟著變）。
        const values = actEndFeedValues(a, { name: actFeedBold(actDisplayName(top[0])), n: top[1] });
        pushFamilyFeed(top[0] === '你'
          ? muneaT('feed.quizEndedSelf', '「{title}」結算了——{name} 答對最多（{n} 題），收進{book}', values)
          : muneaT('feed.quizEnded', '「{title}」結算了——{name} 答對最多（{n} 題），收進{book}', values));
        recordInFamilyBook(a, muneaT('book.quizWinner', '{name} 答對最多（{n} 題）', { name: top[0], n: top[1] }), Object.keys(a.answers));
      } else if (a.kind === 'vote' && a.votes && Object.keys(a.votes).length) {
        const tally = {}; Object.values(a.votes).forEach(o => tally[o] = (tally[o] || 0) + 1);
        const win = Object.entries(tally).sort((x, y) => y[1] - x[1])[0];
        pushFamilyFeed(muneaT('feed.voteEnded', '「{title}」投票結束——{option} 最多票，收進{book}', actEndFeedValues(a, { option: actFeedBold(win[0]) })));
        recordInFamilyBook(a, muneaT('book.voteWinner', '{name} 最多票', { name: win[0] }), Object.keys(a.votes));
      } else if (a.kind === 'draw' && a.picks && Object.keys(a.picks).length) {
        // 新玩法：大家早就各自抽完了，到期只是把結果收攏進記錄簿，不再重抽一次
        const got = Object.keys(a.picks).filter(n => a.picks[n]);
        if (got.length) {
          a.winners = got.map(n => ({ prize: a.picks[n], name: n }));
          a.winner = got[0];
          pushFamilyFeed(muneaT('feed.drawWinnersMulti', '開獎了——{list}！', {
            list: got.map(n => '<b>' + muneaEscapeHtml(n) + '</b> ' + muneaEscapeHtml(a.picks[n])).join(muneaListSeparator()),
          }));
          recordInFamilyBook(a, got.map(n => muneaT('book.drawWinnerItem', '{prize} {name}', { prize: a.picks[n], name: n })).join(muneaListSeparator()), Object.keys(a.picks));
        } else {
          pushFamilyFeed(muneaT('feed.drawNobody', '「{prize}」結束了，這次沒有人抽', { prize: a.prize || a.title }));
          recordInFamilyBook(a, muneaT('book.drawNobody', '沒有人抽'), []);
        }
      } else if (a.kind === 'draw' && !a.winner && a.tickets && Object.keys(a.tickets).length) {
        // 卡片上寫著「8/3 20:00 開獎」，時間到就真的要開（Edward 2026-08-01）。
        // 以前到期只會說一句「結束了」，抽獎等於沒有結果——那是對使用者說了一件沒發生的事。
        // 只從抽過的人裡開：沒抽的人本來就沒參加。
        const pool = Object.keys(a.tickets);
        const results = drawWinnersFrom(a.tickets, actPrizes(a));
        if (!results.length) return;
        a.winners = results;
        a.winner = results[0].name;
        if (results.length > 1) {
          pushFamilyFeed(muneaT('feed.drawWinnersMulti', '開獎了——{list}！', {
            list: results.map(w => muneaEscapeHtml(w.prize) + ' <b>' + muneaEscapeHtml(w.name) + '</b>').join(muneaListSeparator()),
          }));
          recordInFamilyBook(a, results.map(w => muneaT('book.drawWinnerItem', '{prize} {name}', { prize: w.prize, name: w.name })).join(muneaListSeparator()), pool);
        } else {
          const no = String(a.tickets[results[0].name]).padStart(2, '0');
          pushFamilyFeed(muneaT('feed.drawWinner', '「{prize}」開獎了——{name} 抽中（{no} 號）！', { prize: results[0].prize || a.title, name: '<b>' + muneaEscapeHtml(results[0].name) + '</b>', no }));
          recordInFamilyBook(a, muneaT('book.drawWinner', '{name} 抽中（{no} 號）', { name: results[0].name, no }), pool);
        }
      } else if (a.kind === 'draw' && !a.winner) {
        // 一個人都沒抽：誠實說沒開成，不要硬抽一個沒參加的人出來
        pushFamilyFeed(muneaT('feed.drawNobody', '「{prize}」結束了，這次沒有人抽', { prize: a.prize || a.title }));
        recordInFamilyBook(a, muneaT('book.drawNobody', '沒有人抽'), []);
      } else if (a.kind === 'event' && a.rsvp) {
        const going = Object.entries(a.rsvp).filter(([, v]) => v === 'go').map(([n]) => n);
        pushFamilyFeed(going.length
          ? muneaT('feed.eventEndedWent', '「{title}」結束了（{names} 有去），收進{book}', actEndFeedValues(a, {
            names: going.map(n => muneaEscapeHtml(actDisplayName(n))).join(muneaListSeparator()),
          }))
          : muneaT('feed.actEnded', '「{title}」結束了，收進{book}', actEndFeedValues(a)));
        recordInFamilyBook(a, going.length ? muneaT('book.eventWent', '{names} 有去', { names: going.join(muneaListSeparator()) }) : muneaT('book.eventEnded', '結束了'), going);
      } else {
        // 走路：記下一起走了幾步；拿不到任何人的步數就只寫「結束了」，不寫 0 步
        const walked = a.kind === 'walk' ? actParts(a).reduce((n, who) => n + walkStepsFor(a, who), 0) : 0;
        const reached = walked > 0 && walked >= (+a.goal || 30000);
        pushFamilyFeed(muneaT('feed.actEnded', '「{title}」結束了，收進{book}', actEndFeedValues(a)));
        recordInFamilyBook(a, !walked ? muneaT('book.eventEnded', '結束了')
          : reached ? muneaT('book.walkReached', '一起走了 {sum} 步，達標', { sum: walked.toLocaleString() })
            : muneaT('book.walkTotal', '一起走了 {sum} 步', { sum: walked.toLocaleString() }), a.names || []);
      }
    } catch (e) { pushFamilyFeed(muneaT('feed.actEnded', '「{title}」結束了，收進{book}', actEndFeedValues(a))); }
  }
  // 圈裡只有自己：整頁一張「圈裡還沒有家人／邀請家人」，下面不再擺空的活動區和空的全家狀態（2026-12-29）。
  // 手上還有活動或記錄簿的人（以前有家人、後來退出）照樣看得到那一區。「本週摘要」看的是自己，一直都在。
  function renderFamAlone() {
    const view = $('#viewAll'), card = $('#famAlone');
    if (!view || !card) return;
    const alone = !loadCircle().some(m => !m.self);
    const acts = !!view.querySelector('.quest-card') || !!($('#actEndedList') && $('#actEndedList').children.length) || loadFamilyBook().length > 0;
    card.hidden = !alone;
    $('#famSwitch').hidden = alone;
    view.classList.toggle('alone', alone);
    view.classList.toggle('no-acts', alone && !acts);
  }
  renderFamAlone();
  if ($('#famAloneInvite')) $('#famAloneInvite').addEventListener('click', () => { const b = $('#famSwitch [data-person="invite"]'); if (b) b.click(); });
  // 空狀態 #actEmpty＝唯一插入錨點（示範卡 7/15 拆掉後，頁上可能一張卡都沒有）
  function updateActEmpty() {
    const empty = document.getElementById('actEmpty');
    if (!empty) return;
    const pad = empty.closest('.pad');
    empty.style.display = pad && pad.querySelector('.quest-card') ? 'none' : '';
    const ended = $('#actEnded'), count = $('#actEndedList') ? $('#actEndedList').children.length : 0;
    if (ended) ended.hidden = !count;
    if ($('#actEndedLabel')) $('#actEndedLabel').textContent = muneaT('activity.endedGroup', '已結束的活動 {count} 個', { count });
    renderFamAlone();
  }
  // 過了截止時間、或大家都做完了＝已結束。聚會看那一天過完沒有：飯局正在吃，不能寫「已結束」。
  function actEnded(act) {
    if (!act) return false;
    if (act.status === 'done') return true;
    const iso = String(actEndISO(act) || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    const time = act.kind === 'event' ? '23:59' : (act.dueTime || '23:59');
    const end = new Date(iso + 'T' + time + ':00');
    return !Number.isNaN(end.getTime()) && end.getTime() < Date.now();
  }
  // 把一串人名接成一句（純文字，接進畫面前一律過 muneaEscapeHtml）
  function actNameList(names) { return names.map(n => actDisplayName(n)).join(muneaListSeparator()); }
  // 已結束那一列的第二行：只寫結果，一句
  function actResultLine(act) {
    const top = o => Object.entries(o || {}).sort((x, y) => y[1] - x[1]);
    if (act.kind === 'quiz') {
      const t = top(act.answers);
      if (!t.length) return muneaT('activity.quizNobody', '這次沒有人作答');
      const best = t.filter(x => x[1] === t[0][1]);
      return best.length > 1
        ? muneaT('activity.quizTied', '{names}並列第一（{n} 題）', { names: actNameList(best.map(x => x[0])), n: t[0][1] })
        : muneaT('book.quizWinner', '{name} 答對最多（{n} 題）', { name: actDisplayName(t[0][0]), n: t[0][1] });
    }
    if (act.kind === 'vote') {
      const tally = {}; Object.values(act.votes || {}).forEach(o => { tally[o] = (tally[o] || 0) + 1; });
      const t = top(tally);
      if (!t.length) return muneaT('activity.voteNobody', '這次沒有人投票');
      const best = t.filter(x => x[1] === t[0][1]);
      return best.length > 1
        ? muneaT('activity.voteTied', '平手：{options}', { options: best.map(x => x[0]).join(muneaListSeparator()) })
        : muneaT('book.voteWinner', '{name} 最多票', { name: t[0][0] });
    }
    if (act.kind === 'draw') {
      const mine = (act.picks || {})['你'];
      if (mine) return muneaT('activity.drawStateGot', '你抽到 {prize}', { prize: mine });
      const picks = act.picks || {}, lucky = Object.keys(picks).find(n => picks[n]);
      const won = actWinners(act)[0] || (lucky ? { prize: picks[lucky], name: lucky } : null);
      return won ? muneaT('book.drawWinnerItem', '{prize} {name}', { prize: won.prize, name: actDisplayName(won.name) }) : actPrizes(act).map(x => x.name).join(muneaListSeparator());
    }
    if (act.kind === 'walk') return muneaT('activity.walkCardProgress', '已經走了 {sum} 步', { sum: actParts(act).reduce((n, who) => n + walkStepsFor(act, who), 0).toLocaleString() });
    const going = Object.keys(act.rsvp || {}).filter(n => act.rsvp[n] === 'go');
    return going.length ? muneaT('book.eventWent', '{names} 有去', { names: actNameList(going) }) : muneaT('book.eventEnded', '結束了');
  }
  function renderEndedRow(act) {
    const list = $('#actEndedList'); if (!list) return;
    const row = document.createElement('button');
    row.type = 'button'; row.className = 'ae-row'; row.dataset.actId = act.id;
    row.innerHTML = actIconHtml(act.kind) + '<span class="ae-txt"><b>' + muneaEscapeHtml(actTitle(act)) + '</b><span>' + muneaEscapeHtml(actResultLine(act)) + '</span></span>';
    row.addEventListener('click', () => openActDetail(act, row));
    list.insertBefore(row, list.firstChild);
  }
  if ($('#actEndedBtn')) $('#actEndedBtn').addEventListener('click', () => {
    const open = $('#actEndedList').hidden;
    $('#actEndedList').hidden = !open;
    $('#actEndedBtn').setAttribute('aria-expanded', String(open));
  });
  // 這場活動叫什麼：種類已經寫在小標籤上，這裡寫內容（走多少、幾題、問什麼、抽什麼）
  function actTitle(act) {
    if (act.kind === 'walk') return muneaT('activity.walkGoal', '大家一起走 {steps} 步', { steps: (+act.goal || 30000).toLocaleString() });
    if (act.kind === 'quiz') return act.myDone && act.answers && act.answers['你'] !== undefined
      ? muneaT('activity.quizScoreGoal', '你答對 {score} / {total} 題', { score: Number(act.answers['你']) || 0, total: Number(act.q) || 5 })
      : muneaT('activity.questionsChip', '{count} 題', { count: Number(act.q) || 5 });
    // 抽獎的標題＝獎品名（「一頓火鍋」比「幸運抽獎」好認）；分了等級就用通用標題，不然會變成「大獎」
    if (act.kind === 'draw') return actPrizes(act).length > 1 ? (act.title || muneaT('activity.defaultDrawTitle', '家庭抽獎')) : (act.prize || act.title || muneaT('activity.defaultDrawTitle', '家庭抽獎'));
    return act.title || actKindName(act);
  }
  function renderActCard(act) {
    const empty = document.getElementById('actEmpty');
    if (!empty) return;
    if (actHidden(act)) return;   // 我自己收起來的，不畫；活動本身還在，別人照樣看得到
    if (actEnded(act)) { renderEndedRow(act); updateActEmpty(); return; }   // 已結束的不佔一張大卡
    const card = document.createElement('div');
    card.className = 'quest-card pending';
    let chip, goal, note;
    // 畫面自己算的東西放在這裡，不掛回 act：act 會跟家人同步，掛在上面的話，別人那份資料裡先放好同名欄位就會直接畫進來。
    let stateTag = null, pct = null;
    if (act.kind === 'walk') {
      // 鍵不可以寫成三元運算式——搬遷掃描器只認得寫死的鍵，看不到就把中文當成沒綁
      chip = act.days === 1
        ? muneaT('activity.daysChipOne', '{days} 天內', { days: act.days })
        : muneaT('activity.daysChip', '{days} 天內', { days: act.days });
      goal = muneaT('activity.walkGoal', '大家一起走 {steps} 步', { steps: (+act.goal).toLocaleString() });
      // 外層也要看得到進度跟自己走了多少——不然要點進去才知道（跟抽獎同一個道理）
      try {
        const wParts = actParts(act);
        const wSum = wParts.reduce((s, n) => s + walkStepsFor(act, n), 0);
        const wMine = walkStepsFor(act, '你');
        const wPct = act.goal ? Math.min(100, Math.round(wSum / +act.goal * 100)) : 0;
        pct = wPct;
        note = muneaT('activity.walkCardProgress', '已經走了 {sum} 步', { sum: wSum.toLocaleString() });
        stateTag = wMine > 0
          ? { cls: 'got', text: muneaT('activity.walkStateMine', '你走了 {mine} 步', { mine: wMine.toLocaleString() }) }
          : { cls: 'todo', text: muneaT('activity.walkStateZero', '你還沒開始走') };
      } catch (e) {}
    } else if (act.kind === 'quiz') {
      chip = act.q === 1
        ? muneaT('activity.questionsChipOne', '{count} 題', { count: act.q })
        : muneaT('activity.questionsChip', '{count} 題', { count: act.q });
      if (act.myDone && act.answers && act.answers['你'] !== undefined) {
        goal = muneaT('activity.quizScoreGoal', '你答對 {score} / {total} 題', { score: act.answers['你'], total: act.q });
        const left = (act.names || []).filter(n => act.answers[n] === undefined);
        note = left.length ? muneaT('activity.quizWaitNote', '等{names}答完，就看排名', { names: left.join(muneaListSeparator()) }) : '';
      } else {
        goal = muneaT('activity.quizReadyGoal', '你的 {count} 題準備好了', { count: act.q });
        stateTag = { cls: 'todo', text: muneaT('activity.quizStateTodo', '還沒作答') };
      }
    } else if (act.kind === 'vote') {
      // 這張卡也一樣是空的（跟抽獎同一個毛病）：選項、誰領先、我投了沒，
      // 全都要點進去才知道。外層就該答完這三件事。
      const voters = act.names.length + 1;
      chip = voters === 1
        ? muneaT('activity.peopleChipOne', '{count} 人', { count: voters })
        : muneaT('activity.peopleChip', '{count} 人', { count: voters });
      goal = (act.opts || []).join(muneaListSeparator());
      const vVotes = act.votes || {};
      const vCount = Object.keys(vVotes).length;
      const vMine = vVotes['你'];
      const vTally = {};
      Object.values(vVotes).forEach(o => { vTally[o] = (vTally[o] || 0) + 1; });
      const vTop = Object.entries(vTally).sort((a, b) => b[1] - a[1])[0];
      // 平手就不說誰領先——宣布一個其實沒領先的選項是錯的
      const vTied = vTop && Object.values(vTally).filter(n => n === vTop[1]).length > 1;
      note = vCount
        ? (vTop && !vTied
          ? muneaT('activity.voteCardLeading', '{n} 個人投了 · 「{opt}」{count} 票領先', { n: vCount, opt: vTop[0], count: vTop[1] })
          : muneaT('activity.voteCardTied', '{n} 個人投了 · 目前平手', { n: vCount }))
        : muneaT('activity.voteCardEmpty', '還沒有人投');
      stateTag = vMine
        ? { cls: 'got', text: muneaT('activity.voteStateMine', '你投了 {opt}', { opt: vMine }) }
        : { cls: 'todo', text: muneaT('activity.voteStateTodo', '還沒投') };
    } else if (act.kind === 'draw') {
      // 以前這張卡只有一行標題跟時間，中間整片空白（Edward 2026-08-01 一眼看出來）。
      // 抽獎最該讓人看到的是「有什麼獎」跟「我抽了沒」——前者決定他想不想點進去，
      // 後者是他每次打開 App 最想確認的一件事。
      chip = (actLegacyDraw(act) ? muneaT('activity.drawChip', '{when}開獎', { when: chipWhen(act) }) : muneaT('activity.drawChipDue', '{when}截止', { when: chipWhen(act) }));
      const dPrizes = actPrizes(act);
      goal = dPrizes.map(p => p.name).join(muneaListSeparator());
      const dPicks = act.picks || {};
      const dPicked = Object.keys(dPicks).length;
      const total = (act.names || []).length + 1;
      note = actLegacyDraw(act)
        ? muneaT('activity.drawCardPeople', '{total} 個人有機會', { total })
        : (dPicked
          ? muneaT('activity.drawCardProgress', '{total} 個人有機會，已經抽了 {n} 個', { total, n: dPicked })
          : muneaT('activity.drawCardPeople', '{total} 個人有機會', { total }));
      // 「我抽了沒」是他每次打開 App 最想確認的一件事，要能一眼看到、不必點進去
      if (!actLegacyDraw(act)) {
        const mine = dPicks['你'];
        const soldOut = !prizeSeatsLeft(act);
        stateTag = mine
          ? { cls: 'got', text: muneaT('activity.drawStateGot', '你抽到 {prize}', { prize: mine }) }
          : (mine === '' ? { cls: 'miss', text: muneaT('activity.drawStateMiss', '這次沒抽到') }
            : (soldOut ? { cls: 'over', text: muneaT('activity.drawStateSoldOut', '獎都被抽完了') }
              : { cls: 'todo', text: muneaT('activity.drawStateTodo', '還沒抽') }));
      }
    } else {
      chip = act.dateLabel || act.dueLabel || muneaT('activity.inProgress', '進行中');
      goal = muneaT('activity.eventGoal', '{title}，誰能到？', { title: (act.title || muneaT('activity.defaultEventTitle', '家庭活動')) + (act.place ? ' · ' + act.place : '') });
      const reply = (act.rsvp || {})['你'];
      stateTag = reply === 'go' ? { cls: 'got', text: muneaT('activity.rsvpStateGo', '你會去') }
        : reply === 'no' ? { cls: 'miss', text: muneaT('activity.rsvpStateNo', '你這次沒空') }
          : { cls: 'todo', text: muneaT('activity.rsvpWaitLabel', '還沒回') };
      const going = (act.names || []).filter(n => (act.rsvp || {})[n] === 'go');
      note = going.length ? muneaT('activity.rsvpGoing', '要去的：{names}', { names: going.join(muneaListSeparator()) }) : '';
    }
    const rwLine = act.rewards && act.rewards.some(Boolean)
      ? '<div class="qc-prize"><span class="qp-ico"><svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="8" r="6"/><path d="M15.5 12.9 17 22l-5-3-5 3 1.5-9.1"/></svg></span><div class="qp-txt">' + act.rewards.map((r, i2) => r ? muneaT('activity.prizeRankItem', '第 {rank} 名 {prize}', { rank: i2 + 1, prize: muneaEscapeHtml(r) }) : '').filter(Boolean).join(muneaListSeparator()) + '<small>' + muneaT('activity.prizeGiver', '獎品提供：{owner}', { owner: muneaEscapeHtml(act.owner || muneaT('common.you', '你')) }) + '</small></div></div>'
      : '';
    card.innerHTML = '<div class="qc-kicker">' + actIconHtml(act.kind) +
      actKindName(act) +
      '<span class="qc-days">' + muneaEscapeHtml(chip) + '</span></div>' +
      (goal ? '<div class="qc-goal">' + muneaEscapeHtml(goal) + '</div>' : '') +
      (stateTag ? '<div class="qc-state ' + stateTag.cls + '">' + muneaEscapeHtml(stateTag.text) + '</div>' : '') +
      (pct != null ? '<div class="qc-bar" aria-hidden="true"><i style="width:' + pct + '%"></i></div>' : '') +
      (note ? '<div class="qc-num">' + muneaEscapeHtml(note) + '</div>' : '') + rwLine;
    // 點整張卡片＝打開完整活動詳情頁（投票／作答／開獎／管理／刪除都在裡面）
    card.style.cursor = 'pointer';
    card.dataset.actId = act.id;
    card.addEventListener('click', () => openActDetail(act, card));
    empty.parentNode.insertBefore(card, empty.nextSibling);   // 貼著錨點插＝新卡永遠在最上面（跟舊行為一致）
    updateActEmpty();
  }
  function actParts(act) { return ['你'].concat(act.names || []); }
  function actDisplayName(n) { return n === '你' ? muneaT('activity.selfName', '你') : n; }
  // 「不看這個活動」＝只從我的畫面收起來（Edward 2026-08-01）。
  //
  // 為什麼要分兩種：刪除是把活動從雲端拿掉，全家的都會不見、救不回來——那是發起人的權利。
  // 但參加的人也需要能整理自己的畫面（一場跟他無關的聚會一直卡在那裡）。
  // 所以發起人看到「刪除這個活動」、其他人看到「不看這個活動」，各做各的事。
  //
  // 這份清單刻意只存在這台手機、不同步：它是「我的畫面偏好」，不是活動資料。
  // 而且活動最多存在幾天就自動收進記錄簿，換手機重新出現的機會很小，
  // 不值得為它多開一條同步的水管（多一條就多一個會壞的地方）。
  const HIDDEN_ACTS_KEY = 'munea.hiddenActs';
  function loadHiddenActs() {
    try { const a = JSON.parse(localStorage.getItem(HIDDEN_ACTS_KEY) || '[]'); return Array.isArray(a) ? a.map(String) : []; }
    catch (e) { return []; }
  }
  function actHidden(act) {
    if (!act || act.id == null) return false;
    return loadHiddenActs().indexOf(String(act.id)) >= 0;
  }
  function hideAct(id) {
    try {
      const list = loadHiddenActs();
      if (list.indexOf(String(id)) < 0) list.push(String(id));
      localStorage.setItem(HIDDEN_ACTS_KEY, JSON.stringify(list.slice(-60)));
    } catch (e) {}
  }
  // 活動收掉之後，隱藏清單裡那筆就沒意義了——順手清掉，免得這份清單一直長
  function pruneHiddenActs(currentActs) {
    try {
      const alive = new Set((currentActs || []).map(a => String(a && a.id)));
      const kept = loadHiddenActs().filter(id => alive.has(id));
      localStorage.setItem(HIDDEN_ACTS_KEY, JSON.stringify(kept));
    } catch (e) {}
  }
  // 這場活動是不是我發起的（Edward 2026-08-01：開獎是主人的事，不能誰打開誰就按）。
  // 舊活動沒記發起人，這種一律當「是我的」——不然使用者昨天開的抽獎今天突然按不動，
  // 那是把一個沒壞的東西弄壞。新建的活動從現在起都有記。
  function actIsMine(act) {
    if (!act || !act.ownerId) return true;
    try { return String(act.ownerId) === String(muneaCloudPersonId()); } catch (e) { return true; }
  }
  // 頭像上那一個字：自己寫「我」，家人跟健康圈用同一個字（顏色一律問 personTint）
  function avaInitialFor(name) {
    return name === '你' ? muneaT('common.meInitial', '我') : (muneaInitial(name) || '·');
  }
  // 抽獎的開獎時間：舊資料或跨版本同步回來的可能沒有這欄，缺了就退回截止標籤／「稍後」，
  // 不要讓畫面印出 undefined（2026-08-01 逐一掃五種活動詳情頁時抓到）
  // 卡片最上面那一行只寫「這是什麼活動」（Edward 2026-08-01：標題只寫是什麼活動）。
  //
  // 原本寫的是「種類 · 標題」，另外還有一種寫「邀請已送出 · 標題」。兩個毛病：
  //   ① 標題在下面那行大字已經寫了一次（抽獎最明顯：上面「抽獎 · 孫子陪散步一次」、
  //      下面又一個「孫子陪散步一次」），同一句話印兩次
  //   ② 種類＋標題太長，中文折成兩行、英文更慘（「A walk with your grandki」被切掉）
  // 「邀請已送出」也拿掉——它沒告訴人這是什麼活動，而且下面本來就有狀態標籤
  //  （還沒抽／還沒投／你還沒開始走）。
  function actKindName(act) {
    switch (act && act.kind) {
      case 'walk': return muneaT('activity.exercise', '一起運動');
      case 'quiz': return muneaT('activity.quiz', '機智問答');
      case 'vote': return muneaT('activity.vote', '投票');
      case 'draw': return muneaT('activity.draw', '抽獎');
      default: return muneaT('activity.event', '揪一攤');
    }
  }
  function drawWhen(act) {
    return (act && (act.when || act.dueLabel || act.dateLabel)) || muneaT('activity.drawWhenUnknown', '稍後');
  }
  // 卡片右上角那顆小標籤塞不下「日期＋星期＋時間＋截止」——中文英文西班牙文
  // 都會折成兩行（2026-08-01 Edward 指出）。小標籤只留日期和時間，
  // 星期在點進去的詳情頁看得到。
  // 舊卡片可能沒有 dateISO（只存了組好的字串），那就照舊用長的、至少不會空白。
  function chipWhen(act) {
    const iso = String((act && (act.dueISO || act.dateISO)) || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return drawWhen(act);
    const day = new Date(iso + 'T00:00');
    if (Number.isNaN(day.getTime())) return drawWhen(act);
    const short = new Intl.DateTimeFormat(muneaLocale(), { month: 'numeric', day: 'numeric' }).format(day);
    const time = String((act && (act.dueTime || act.time)) || '');
    return time ? short + ' ' + _clock12(time) : short;
  }
  // 獎項與得主（Edward 2026-08-01 加了多獎項）。
  // 這兩個函式同時讀得懂新舊兩種資料：舊的抽獎只有一個 prize 字串、一個 winner 名字，
  // 換版之後那些卡片還在使用者手機裡，不能因為讀不到新欄位就變成空白。
  // 換版前開著的抽獎才有「集中開獎」這件事；新的是各自抽、時間到只是截止
  function actLegacyDraw(act) { return !!(act && act.tickets) && !(act && act.picks); }
  function actPrizes(act) {
    const list = (act && Array.isArray(act.prizes) ? act.prizes : [])
      .map(p => ({
        tier: String((p && p.tier) || '').trim(),
        name: String((p && p.name) || '').trim(),
        count: Math.max(1, +((p && p.count) || 1)),
      }))
      .filter(p => p.name);
    if (list.length) return list;
    const single = String((act && act.prize) || '').trim();
    return single ? [{ tier: '', name: single, count: 1 }] : [];
  }
  function actWinners(act) {
    if (act && Array.isArray(act.winners) && act.winners.length) {
      return act.winners.filter(w => w && w.name).map(w => ({ prize: String(w.prize || ''), name: String(w.name) }));
    }
    if (act && act.winner) return [{ prize: String(act.prize || ''), name: String(act.winner) }];
    return [];
  }
  function prizeSeats(act) {
    return actPrizes(act).reduce((s, p) => s + p.count, 0);
  }
  // 還剩幾個名額沒被抽走（0 ＝ 獎都發完了）
  function prizeSeatsLeft(act) {
    const taken = Object.values((act && act.picks) || {}).filter(Boolean).length;
    return Math.max(0, prizeSeats(act) - taken);
  }
  // 開獎：把抽過票的人洗牌，再照獎項順序一個一個發下去。
  // 兩條規矩：① 一個人只中一個獎（洗完就照順序取，不會重複）
  //          ② 人比獎少就發到沒人為止——不硬湊，也不把沒抽的人拉進來充數。
  function drawWinnersFrom(tickets, prizes) {
    const pool = Object.keys(tickets || {});
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = secureRandomInt(i + 1);
      const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
    }
    const out = [];
    let i = 0;
    (prizes || []).forEach(p => {
      for (let k = 0; k < p.count && i < pool.length; k += 1) out.push({ prize: p.name, name: pool[i++] });
    });
    return out;
  }
  // 完整活動詳情頁：看完整資訊＋參與者，並在裡面投票／作答／開獎／刪除（Edward 7/7 拍板「做完整詳情頁」）
  function openActDetail(act, card) {
    const sheet = $('#actDetailModal'), body = $('#actDetailBody');
    if (!sheet || !body) return;
    const done = actEnded(act);
    const chip = done ? muneaT('activity.endedChip', '已結束')
      : act.kind === 'walk' ? (act.dueLabel || muneaT('activity.daysChip', '{days} 天內', { days: act.days }))
      : act.kind === 'draw' ? (actLegacyDraw(act) ? muneaT('activity.drawChip', '{when}開獎', { when: chipWhen(act) }) : muneaT('activity.drawChipDue', '{when}截止', { when: chipWhen(act) }))
      : act.kind === 'event' ? '' : (act.dueLabel || muneaT('activity.inProgress', '進行中'));   // 聚會的時間寫在卡片裡，這裡不再寫一次
    const answered = act.kind === 'quiz' && act.answers && act.answers['你'] !== undefined;
    const title = act.kind === 'quiz' && !answered && !done ? muneaT('activity.quizReadyGoal', '你的 {count} 題準備好了', { count: Number(act.q) || 5 }) : actTitle(act);
    // 每個人只在這一頁出現一次：下面已經一個一個列出來的（走路、聚會、抽獎、答完的問答、投過的票），上面就不再擺一排頭像
    const showFaces = (act.kind === 'vote' && !(act.votes && act.votes['你'])) || (act.kind === 'quiz' && !answered && !done);
    body.innerHTML =
      '<div class="ad-tags"><span data-k="' + muneaEscapeHtml(act.kind || '') + '">' + actKindName(act) + '</span>' + (chip ? '<span class="ad-chip">' + muneaEscapeHtml(chip) + '</span>' : '') + '</div>' +
      '<div class="ad-title">' + muneaEscapeHtml(title) + '</div>' +
      (showFaces ? '<div class="ad-avs" role="img" aria-label="' + muneaEscapeHtml(muneaT('activity.participantsLabel', '一起的人（{count} 人）', { count: actParts(act).length }) + ' ' + actNameList(actParts(act))) + '">' + actParts(act).map(n => personFace(n)).join('') + '</div>' : '') +
      '<div class="ad-interact"></div>';
    const box = body.querySelector('.ad-interact');
    if (act.kind === 'vote') { renderVoteBody(act, box); }
    else if (act.kind === 'draw') { renderDrawBody(act, box); }
    else if (act.kind === 'quiz') {
      if (answered || done) {
        if (act.answers && Object.keys(act.answers).length) {
          box.innerHTML = buildRankList(act, done) + (done ? '' : '<div class="qc-num">' + muneaT('activity.quizWaitDetail', '都答完就看排名。', { total: Number(act.q) || 0 }) + '</div>');
        } else box.innerHTML = '<div class="ad-note">' + muneaT('activity.quizNobody', '這次沒有人作答') + '</div>';
      } else {
        box.innerHTML = '<div class="ad-note">' + muneaT('activity.quizReadyDetail', '各答各的，都答完就看排名。', { count: Number(act.q) || 0 }) + '</div>';
        const qb = document.createElement('button'); qb.className = 'modal-btn'; qb.textContent = muneaT('activity.quizStart', '開始作答');
        qb.addEventListener('click', () => { sheet.classList.remove('show'); startQuiz(act, card || document.querySelector('[data-act-id="' + act.id + '"]')); });
        box.appendChild(qb);
      }
    }
    else if (act.kind === 'walk') { renderWalkBody(act, box); }
    else if (act.kind === 'event') { renderEventBody(act, box); }
    if (act.rewards && act.rewards.some(Boolean)) {
      box.insertAdjacentHTML('beforeend', '<div class="ad-sec"><div class="ad-lbl">' + muneaT('activity.rewardsLabel', '小獎勵') + '</div><div class="ad-rewards">' + act.rewards.map((r, i) => r ? '<div>' + muneaT('activity.rewardRankItem', '第 {rank} 名 · {prize}', { rank: i + 1, prize: muneaEscapeHtml(r) }) + '</div>' : '').filter(Boolean).join('') + '</div></div>');
    }
    // 刪除是把活動從雲端拿掉、全家的都會不見——那是發起人的事。
    // 參加的人給「不看這個活動」：只收起自己的畫面，別人照樣看得到（Edward 2026-08-01）。
    const mine = actIsMine(act);
    const del = document.createElement('button');
    del.className = mine ? 'ad-del' : 'ad-del ad-hide'; del.type = 'button';
    const idleLabel = () => mine ? muneaT('activity.deleteButton', '刪除這個活動') : muneaT('activity.hideButton', '不看這個活動');
    const armLabel = () => mine ? muneaT('activity.deleteConfirm', '確定刪除？再點一下') : muneaT('activity.hideConfirm', '從我的畫面收起來？再點一下');
    const ICON = mine
      ? '<svg class="ic" viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/></svg>'
      : '<svg class="ic" viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.4 5.2A9.5 9.5 0 0 1 12 5c5 0 9 4.5 9 7a11 11 0 0 1-2.4 3.5M6.5 6.9C4 8.4 3 10.7 3 12c0 2.5 4 7 9 7a9.6 9.6 0 0 0 3.4-.6"/></svg>';
    del.innerHTML = ICON + '<span>' + idleLabel() + '</span>';
    del.addEventListener('click', () => {
      if (del.dataset.arm !== '1') { del.dataset.arm = '1'; del.classList.add('arm'); del.querySelector('span').textContent = armLabel(); setTimeout(() => { del.dataset.arm = ''; del.classList.remove('arm'); const s = del.querySelector('span'); if (s) s.textContent = idleLabel(); }, 3200); return; }
      if (mine) {
        const acts = loadActs().filter(a => a.id !== act.id); saveActs(acts);
      } else {
        hideAct(act.id);   // 資料一動都不動，只記「我不看」
      }
      repaintActsFromLocal();
      sheet.classList.remove('show');
      toast(mine ? muneaT('activity.deletedToast', '活動刪除了') : muneaT('activity.hiddenToast', '收起來了，家人那邊還在'));
    });
    body.appendChild(del);
    if (typeof window.__muneaApplyUserAvatar === 'function') window.__muneaApplyUserAvatar();   // 有上傳帳號照片的（本人）→ 圓形頭像帶照片
    if (!sheet.dataset.wired) { sheet.dataset.wired = '1'; sheet.addEventListener('click', e => { if (e.target === sheet) sheet.classList.remove('show'); }); }
    sheet.classList.add('show');
  }
  function renderVoteBody(act, card, just) {
    const my = act.votes && act.votes['你'];
    const total = Object.keys(act.votes || {}).length;
    const wrap = document.createElement('div');
    wrap.className = 'vote-body';
    // 每個選項一個色標（Edward 2026-08-01「有點單調，設計有趣或活潑一點」）。
    // 投完票後右邊放投票人的頭像而不是只有「3 票」——看得到是媽媽跟姊姊選了這個，
    // 才像一家人在決定事情；票數本身留著給人數多時看。
    const VOTE_TINTS = ['v-teal', 'v-coral', 'v-gold', 'v-sage', 'v-plum'];
    const LETTERS = 'ABCDEFGH';
    const counts = act.opts.map(o => Object.values(act.votes || {}).filter(v => v === o).length);
    const topN = Math.max.apply(null, counts.concat([0]));
    const voteOpen = !actEnded(act);      // 截止時間過了就只能看，不能再改
    const show = !!my || !voteOpen;       // 投過了、或投票結束了，才看得到票數（還沒投的人不先被帶風向）
    const waiting = actParts(act).filter(n => !(act.votes || {})[n]);
    wrap.innerHTML = act.opts.map((o, i) => {
      const n = counts[i];
      const pct = total ? Math.round(n / total * 100) : 0;
      const voters = Object.keys(act.votes || {}).filter(k => act.votes[k] === o);
      const faces = voters.slice(0, 4).map(v => personFace(v, just && v === '你' ? 'just' : '')).join('') +
        (voters.length > 4 ? '<span class="vo-more">+' + (voters.length - 4) + '</span>' : '');
      return '<button type="button" class="vote-opt ' + VOTE_TINTS[i % VOTE_TINTS.length] +
        (my === o ? ' mine' : '') + (show ? ' voted' : '') + (show && n > 0 && n === topN ? ' lead' : '') + '" aria-pressed="' + (my === o) + '"' + (voteOpen ? '' : ' disabled') + ' data-o="' + muneaEscapeHtml(o) + '">' +
        '<i data-w="' + (show ? pct : 0) + '" style="width:' + (show && !just ? pct : 0) + '%"></i>' +
        '<span class="vo-no">' + LETTERS[i % LETTERS.length] + '</span>' +
        '<span class="vo-txt">' + muneaEscapeHtml(o) + '</span>' +
        (show && voters.length ? '<span class="vo-faces">' + faces + '</span>' : '') +
        (show ? '<span class="vo-n">' + muneaT('activity.voteCount', '{count} 票', { count: n }) + '</span>' : '') +
        '</button>';
    }).join('') + '<div class="qc-num">' + (my && voteOpen && waiting.length ? '<span class="vo-wait">' + muneaT('activity.voteWaiting', '還沒投：{names}', { names: waiting.map(n => muneaEscapeHtml(actDisplayName(n))).join(muneaListSeparator()) }) + '</span>' : '') + (my
      ? (voteOpen
        ? muneaT('activity.voteChangeNote', '想改，再點另一個就好。')
        : muneaT('activity.voteClosedNote', '投票結束了，這是最後的結果'))
      : (voteOpen
        ? muneaT('activity.votePickNote', '點一個選項投下你的票')
        : muneaT('activity.voteClosedMissed', '投票結束了，這次你沒趕上'))) + '</div>';
    // 截止前可以改主意（Edward 2026-08-01「在截止日前用戶都能夠反悔選別的選項」）。
    // 以前投完就鎖死——家裡討論到一半改變想法是常有的事，鎖住只會逼他找人幫忙改資料。
    if (voteOpen) wrap.addEventListener('click', e => {
      const b = e.target.closest('.vote-opt');
      if (!b) return;
      const picked = b.dataset.o;
      if (my === picked) return;   // 點自己已經投的那個＝沒事發生，不要洗成「又投了一次」
      act.votes = act.votes || {}; act.votes['你'] = picked;
      const acts = loadActs(); const t = acts.find(a => a.id === act.id); if (t) t.votes = act.votes; saveActs(acts);
      wrap.remove(); renderVoteBody(act, card, !homeCardCalm());
      const faces = $('#actDetailBody .ad-avs'); if (faces) faces.remove();   // 投了以後每個人都站在自己選的那格上
      repaintActsFromLocal();
    });
    card.appendChild(wrap);
    if (just) requestAnimationFrame(() => requestAnimationFrame(() => wrap.querySelectorAll('.vote-opt > i').forEach(b => { b.style.width = b.dataset.w + '%'; })));
    if (typeof window.__muneaApplyUserAvatar === 'function') window.__muneaApplyUserAvatar();
  }
  function renderDrawBody(act, card) {
    // 開獎儀式（Edward 7/9）：按「現在開獎」→ 名字輪盤轉快轉慢 → 定格 → 彩帶＋中獎卡（獎品＋找誰領）
    const wrap = document.createElement('div');
    wrap.className = 'draw-body';
    const all = ['你'].concat(act.names || []);
    const AWARD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="24" height="24"><circle cx="12" cy="8" r="6"/><path d="M15.5 13 17 22l-5-3-5 3 1.5-9"/></svg>';
    const GIFT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:100%;height:100%"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M5 12v9h14v-9"/><path d="M7.5 8a2.5 2.5 0 1 1 0-5C10 3 12 5.5 12 8c0-2.5 2-5 4.5-5a2.5 2.5 0 1 1 0 5"/></svg>';
    // 抽獎鍵的圖示＝一張票（兩側內凹＋中間撕線）。刻意不用禮物盒——禮物盒留給開獎那一刻，
    // 兩個地方用同一個圖，「抽」跟「開」就分不出來了。
    const TICKET = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="width:100%;height:100%"><path d="M4 8.5V7a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v1.5a2.2 2.2 0 0 0 0 4.4V17a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4.1a2.2 2.2 0 0 0 0-4.4z"/><path d="M13.5 6.6v1.6M13.5 11.2v1.6M13.5 15.8v1.6"/></svg>';
    function winCardHtml(pop) {
      // 「找誰領」要看我是不是出獎的那個人——以前拿 owner 的名字去跟「你」比對，
      // 結果發起人自己看到的是「獎品請找我領」（那就是他本人）。改用身分判斷。
      const iAmGiver = actIsMine(act);
      const giver = muneaSafeDisplayText(act.owner, '');
      const list = actWinners(act);
      const iWon = list.some(w => w.name === '你');
      const claim = iWon
        ? muneaT('activity.claimSelf', '獎品就是你的了，跟家人說一聲')
        : (iAmGiver
          ? muneaT('activity.claimYouGiveAll', '獎品由你提供，記得拿給中獎的家人')
          : (giver
            ? muneaT('activity.claimFromGiver', '獎品請找{giver}領', { giver: muneaEscapeHtml(giver) })
            : muneaT('activity.claimFromHost', '獎品請找發起的人領')));
      // 兩種樣子：只有一個獎照舊放大顯示；有分等級就列成一張榜，自己中的那行標出來
      if (list.length > 1) {
        return '<div class="draw-stage"><div class="draw-confetti"></div><div class="draw-win-card multi' + (pop ? '' : ' nopop') + '">' +
          '<span class="dw-ico">' + AWARD + '</span>' +
          '<div class="dw-title">' + muneaT('activity.winnersTitle', '開獎結果') + '</div>' +
          '<div class="dw-list">' + list.map(w =>
            '<div class="dw-item' + (w.name === '你' ? ' me' : '') + '">' +
            '<span class="dw-prize-name">' + muneaEscapeHtml(w.prize) + '</span>' +
            '<b>' + muneaEscapeHtml(actDisplayName(w.name)) + '</b></div>').join('') + '</div>' +
          '<div class="dw-claim">' + claim + (iWon ? muneaT('activity.winnerFollowupSelf', '；記錄收進家庭記錄簿。') : muneaT('activity.winnerFollowupOther', '；記錄收進家庭記錄簿。')) + '</div>' +
          '</div></div>';
      }
      const only = list[0] || { name: act.winner, prize: act.prize };
      return '<div class="draw-stage"><div class="draw-confetti"></div><div class="draw-win-card' + (pop ? '' : ' nopop') + '">' +
        '<span class="dw-ico">' + AWARD + '</span>' +
        '<div class="dw-name">' + muneaT('activity.winnerLine', '{winner} 抽中了', { winner: muneaEscapeHtml(actDisplayName(only.name)) }) + '</div>' +
        '<div class="dw-prize">「' + muneaEscapeHtml(only.prize || act.prize || '') + '」</div>' +
        '<div class="dw-claim">' + claim + (iWon ? muneaT('activity.winnerFollowupSelf', '；記錄收進家庭記錄簿。') : muneaT('activity.winnerFollowupOther', '；記錄收進家庭記錄簿。')) + '</div>' +
        '</div></div>';
    }
    function throwConfetti() {
      const conf = wrap.querySelector('.draw-confetti');
      if (!conf) return;
      const colors = ['var(--mood-0)', 'var(--mood-5)', 'var(--mood-1)', 'var(--mood-2)', 'var(--tint-ning)'];   // 彩帶用心情那一組粉彩
      for (let k = 0; k < 26; k++) {
        const p = document.createElement('i');
        p.style.left = (4 + Math.random() * 92) + '%';
        p.style.background = colors[k % colors.length];
        p.style.animationDelay = (Math.random() * 0.5).toFixed(2) + 's';
        conf.appendChild(p);
      }
    }
    // 抽獎流程（Edward 2026-08-01 兩次修正後定案）
    //
    // 一開始是發起人按一下、系統直接公布得主，其他人全程沒有動作——那不叫抽獎。
    // 中間我改成每人抽一個號碼、時間到再開獎，Edward 指出號碼是多餘的：
    // 「抽獎不用抽號碼吧？而是直接顯示用戶設定的獎項」——他說得對，
    // 使用者設定的是獎項（大獎／二獎／安慰獎），抽到的就該是獎項本身。
    //
    // 現在：點下去當場翻出你抽到什麼，先搶先有；獎發完了就誠實說沒抽到。
    // 「等待」留給最後——等大家都抽完，才知道全家誰中了什麼。
    const picks = act.picks || {};
    const legacyTicketRound = !!act.tickets && !act.picks;   // 換版前就開著的舊抽獎，維持原本的玩法
    const myPick = picks['你'];
    const pickedNames = Object.keys(picks);
    // 每個獎項還剩幾個名額
    function prizeLeft() {
      const taken = {};
      Object.values(picks).forEach(p => { if (p) taken[p] = (taken[p] || 0) + 1; });
      return actPrizes(act).map(p => ({ tier: p.tier, name: p.name, count: p.count, left: Math.max(0, p.count - (taken[p.name] || 0)) }));
    }
    // 抽一個：把還有名額的獎項攤成一個池子隨機挑。全發完就回空字串＝這次沒抽到，
    // 不硬塞一個已經沒名額的獎給他（那等於騙人）。
    function pickPrizeNow() {
      const pool = [];
      prizeLeft().forEach(p => { for (let i = 0; i < p.left; i += 1) pool.push(p.name); });
      if (!pool.length) return '';
      return pool[secureRandomInt(pool.length)];
    }
    function savePicks() {
      const acts = loadActs(); const t = acts.find(a => a.id === act.id);
      if (t) { t.picks = act.picks; saveActs(acts); }
    }
    const pad = (n) => String(Math.max(0, Math.trunc(Number(n)) || 0)).padStart(2, '0');   // 號碼從家人那邊同步來：只留數字
    function saveTickets() {
      const acts = loadActs(); const t = acts.find(a => a.id === act.id);
      if (t) { t.tickets = act.tickets; saveActs(acts); }
    }
    const tickets = act.tickets || {};
    const myTicket = tickets['你'];
    // 開獎：只從抽過的人裡面開。動畫沿用原本的輪盤，轉的是號碼＋名字。
    function revealWinner() {
      const pool = Object.keys(act.tickets || {});
      if (!pool.length) return;
      const results = drawWinnersFrom(act.tickets, actPrizes(act));
      if (!results.length) return;
      const winner = results[0].name;   // 輪盤定格在第一個獎的得主，接著才攤開整張榜
      act.winners = results;
      act.winner = winner;              // 舊欄位留著：通知與記錄簿還在讀
      const acts = loadActs(); const t = acts.find(a => a.id === act.id); if (t) { t.winner = winner; t.winners = results; t.tickets = act.tickets; } saveActs(acts);
      wrap.innerHTML = '<div class="draw-stage"><div class="ds-gift">' + GIFT + '</div><div class="draw-roll"><span class="dr-name">…</span><small>' + muneaT('activity.drawRolling', '看看是誰…') + '</small></div></div>';
      const nameEl = wrap.querySelector('.dr-name');
      let i = 0, delay = 70;
      const spin = () => {
        const n = pool[i % pool.length];
        nameEl.textContent = pad(act.tickets[n]) + ' ' + actDisplayName(n); i++;
        if (delay < 330) { delay *= 1.14; setTimeout(spin, delay); }
        else {
          nameEl.textContent = pad(act.tickets[winner]) + ' ' + actDisplayName(winner);
          setTimeout(() => {
            wrap.innerHTML = winCardHtml(true);
            throwConfetti();
            pushFamilyFeed(results.length > 1
              ? muneaT('feed.drawWinnersMulti', '開獎了——{list}！', {
                list: results.map(w => muneaEscapeHtml(w.prize) + ' <b>' + muneaEscapeHtml(w.name) + '</b>').join(muneaListSeparator()),
              })
              : muneaT('feed.drawWinner', '「{prize}」開獎了——{name} 抽中（{no} 號）！', { prize: results[0].prize || act.prize, name: '<b>' + muneaEscapeHtml(winner) + '</b>', no: pad(act.tickets[winner]) }));
          }, 620);
        }
      };
      spin();
    }
    // 獎項板一律顯示（Edward 2026-08-01「抽獎畫面應該要顯示獎項」）。
    // 就算只有一個獎也畫——使用者要先看得到自己在抽什麼，才知道值不值得按下去。
    // 抽到一半的時候順便標「還剩幾個」，先搶先有這件事要看得見。
    const prizeRows = prizeLeft();
    const anyPicked = pickedNames.length > 0;
    const prizeBoard = prizeRows.length
      ? '<div class="prize-board">' + prizeRows.map(p =>
        '<div class="pb-row' + (p.left ? '' : ' gone') + '">' +
        (p.tier ? '<span class="pb-tier">' + muneaEscapeHtml(p.tier) + '</span>' : '') +
        '<span class="pb-name">' + muneaEscapeHtml(p.name) + '</span>' +
        '<span class="pb-count">' + (anyPicked && !legacyTicketRound
          ? (p.left
            ? muneaT('activity.prizeLeftCount', '還剩 {n} 個', { n: p.left })
            : muneaT('activity.prizeGone', '已經抽走'))
          : muneaT('activity.prizeCountOption', '{n} 位', { n: p.count })) + '</span></div>').join('') +
      '</div>'
      : '';
    // 抽到的獎項對應的等級（顯示「大獎 · 一頓火鍋」用）
    function tierOf(prizeName) {
      const hit = actPrizes(act).find(p => p.name === prizeName);
      return (hit && hit.tier) || '';
    }
    // 誰抽到什麼（Edward 2026-08-01「owner 或家人點開能看到誰抽到什麼嗎？」）
    // 本來只有自己抽完才看得到——但這是一家人一起玩的東西，還沒抽的人、
    // 發起人想看進度，都該看得到。所以只要有人抽過就列出來。
    function pickListHtml() {
      return '<div class="rank-list pick-list">' + all.filter(n => n !== '你').map(n => {
        const got = picks[n], drawn = n in picks;
        return '<div class="rank-row' + (got ? '' : ' quiet') + '">' + personFace(n) + '<b>' + muneaEscapeHtml(actDisplayName(n)) + '</b><span class="rank-score">' +
          (got ? muneaEscapeHtml(got) : drawn ? muneaT('activity.drawMissShort', '沒抽到') : actEnded(act) ? muneaT('activity.notTaken', '這次沒參加') : muneaT('activity.drawStateTodo', '還沒抽')) + '</span></div>';
      }).join('') + '</div>';
    }
    // 中了什麼獎的下面接一句「找誰領」（Edward 2026-08-01）
    function claimLine() {
      if (actIsMine(act)) return muneaT('activity.claimYouGiveSelf', '獎品是你自己出的，記得留著');
      const giver = muneaSafeDisplayText(act.owner, '');
      return giver
        ? muneaT('activity.claimFromGiver', '獎品請找{giver}領', { giver: muneaEscapeHtml(giver) })
        : muneaT('activity.claimFromHost', '獎品請找發起的人領');
    }
    if (act.winner) {
      wrap.innerHTML = winCardHtml(false);
    } else if (legacyTicketRound) {
      // 換版前就開著的抽獎：那些人已經拿了號碼，維持原本「等發起人開獎」的玩法，
      // 不要讓他們的卡片一夜之間變成另一個遊戲。
      wrap.innerHTML = prizeBoard + (myTicket === undefined
        ? '<div class="qc-num">' + muneaT('activity.drawLegacyWait', '這場抽獎用的是舊的玩法，{when}由發起的人開獎', { when: muneaEscapeHtml(drawWhen(act)) }) + '</div>'
        : '<div class="draw-mine"><span class="dm-no">' + pad(myTicket) + '</span><div class="dm-txt"><b>' +
          muneaT('activity.drawMyTicket', '你抽到 {no} 號', { no: pad(myTicket) }) + '</b><small>' +
          muneaT('activity.drawMyTicketSub', '{when}開獎，中了會告訴你', { when: muneaEscapeHtml(drawWhen(act)) }) + '</small></div></div>') +
        (actIsMine(act)
          ? '<button type="button" class="draw-now">' + muneaT('activity.drawNowButton', '現在開獎') + '</button>'
          : '<div class="draw-wait">' + (muneaSafeDisplayText(act.owner, '')
            ? muneaT('activity.drawWaitOwner', '等{owner}開獎', { owner: muneaEscapeHtml(muneaSafeDisplayText(act.owner, '')) })
            : muneaT('activity.drawWaitHost', '等發起的人開獎')) + '</div>');
      const now = wrap.querySelector('.draw-now');
      if (now) now.addEventListener('click', () => revealWinner());
    } else if (myPick === undefined && !prizeSeatsLeft(act)) {
      // 獎已經被抽光了：先講清楚，不要讓他滿懷期待按下去才落空
      wrap.innerHTML = prizeBoard +
        '<div class="draw-got miss"><div class="dg-txt"><b>' + muneaT('activity.drawSoldOutTitle', '獎都被抽完了') + '</b>' +
        '<small>' + muneaT('activity.drawSoldOutSub', '這場來晚了一步，下次早點來') + '</small></div></div>' +
        pickListHtml();
    } else if (myPick === undefined && actEnded(act)) {
      wrap.innerHTML = prizeBoard + '<div class="qc-num">' + muneaT('activity.drawClosedMissed', '抽獎結束了，這次你沒趕上') + '</div>' + pickListHtml();
    } else if (myPick === undefined) {
      // 還沒抽：這是每個人自己的動作，不分發起人或參加者
      wrap.innerHTML = prizeBoard +
        '<button type="button" class="draw-pick"><span class="dp-card">' + TICKET + '</span><span>' + muneaT('activity.drawPickButton', '抽獎') + '</span></button>' +
        pickListHtml();
      wrap.querySelector('.draw-pick').addEventListener('click', () => {
        const got = pickPrizeNow();
        act.picks = Object.assign({}, act.picks || {}, { 你: got });
        savePicks();
        repaintActsFromLocal();
        if (homeCardCalm()) { renderDrawBody(act, card); wrap.remove(); return; }
        // 翻牌：獎項名快速跳動後定格在自己抽到的那個
        const names = actPrizes(act).map(p => p.name);
        // 這一層要自己帶彩帶的容器——throwConfetti() 是往 .draw-confetti 裡塞紙片的，
        // 少了它抽中就完全沒有彩帶（改成當場開獎之後漏掉的，2026-08-01 抓到）
        wrap.innerHTML = '<div class="draw-stage"><div class="draw-confetti"></div><div class="ds-gift">' + GIFT + '</div><div class="draw-roll"><span class="dr-name dr-prize">…</span><small>' + muneaT('activity.drawPicking2', '看看抽到什麼…') + '</small></div></div>';
        const el = wrap.querySelector('.dr-prize');
        let i = 0, delay = 65;
        const flip = () => {
          el.textContent = names[i % names.length] || ''; i += 1;
          if (delay < 310) { delay *= 1.15; setTimeout(flip, delay); }
          else {
            el.textContent = got || muneaT('activity.drawMissShort', '沒抽到');
            el.classList.add('locked');   // 定格「咚」一下，讓結果落地有重量
            // 下面那句還停在「看看抽到什麼…」——都抽到了還在問，要一起換掉
            const capEl = wrap.querySelector('.draw-roll small');
            if (capEl) capEl.textContent = got
              ? muneaT('activity.drawLockedGot', '恭喜！是你的了')
              : muneaT('activity.drawLockedMiss', '這次沒中，下次再來');
            if (got) {
              throwConfetti();
              // 抽中的那一刻要停得住（Edward 2026-08-01「太快切換了，至少停 4.6 秒」）：
              // 中了獎的人想看清楚自己抽到什麼，畫面一秒就跳走等於沒讓他享受到。
              // 中段再灑一次彩帶，這 4.6 秒才不是靜止的。
              setTimeout(() => { try { throwConfetti(); } catch (e) {} }, 1700);
              setTimeout(() => { renderDrawBody(act, card); wrap.remove(); }, 4600);
            } else {
              // 沒抽到就不要讓他盯著看——短一點過去比較體貼
              setTimeout(() => { renderDrawBody(act, card); wrap.remove(); }, 1900);
            }
          }
        };
        flip();
      });
    } else {
      // 抽完了：直接看到自己抽到什麼；中了就接一句找誰領
      wrap.innerHTML = prizeBoard +
        (myPick
          ? '<div class="draw-got"><span class="dg-ico">' + AWARD + '</span><div class="dg-txt">' +
            (tierOf(myPick) ? '<span class="dg-tier">' + muneaEscapeHtml(tierOf(myPick)) + '</span>' : '') + '<b>' +
            muneaT('activity.drawIGot', '你抽到「{prize}」', { prize: muneaEscapeHtml(myPick) }) + '</b><small>' + claimLine() + '</small></div></div>'
          : '<div class="draw-got miss"><div class="dg-txt"><b>' + muneaT('activity.drawIMissed', '這次沒抽到') + '</b><small>' +
            muneaT('activity.drawIMissedSub', '獎項被抽完了，下次再一起玩') + '</small></div></div>') +
        pickListHtml();
    }
    card.appendChild(wrap);
    if (typeof window.__muneaApplyUserAvatar === 'function') window.__muneaApplyUserAvatar();
  }
  if ($('#startChalBtn')) $('#startChalBtn').addEventListener('click', () => {
    const type = document.querySelector('.chal-type.active');
    const kind = type ? (type.dataset.kind || 'walk') : 'walk';
    const ons = $$('#inviteList .iv.on');
    const names = ons.map(x => x.dataset.name).filter(Boolean);
    if (!names.length) { toast(loadCircle().some(m => !m.self) ? muneaT('activity.pickFamilyFirst', '先選至少一位家人一起') : muneaT('activity.noFamilyYet', '圈裡還沒有家人，先到家人頁邀請家人加入')); return; }
    // 記下發起人（Edward 2026-08-01「開獎應該是發起人的事」）。
    //   ownerId 才是判斷依據——名字會改、也可能兩個家人同名；顯示才用 owner。
    const act = { id: Date.now(), kind, names, owner: myFeedName(), ownerId: muneaCloudPersonId() };
    if (kind === 'walk') {
      act.goal = +(($('#walkGoal') && $('#walkGoal').value) || 30000);
      act.title = muneaT('activity.exercise', '一起運動');
      // 挑戰截止（跟其他活動同款日期＋時間）：今天開始、到期自動結算 — Edward 7/9
      const wd0 = ($('#walkDue') && $('#walkDue').value) ? new Date($('#walkDue').value + 'T00:00') : null;
      if (!wd0 || isNaN(wd0)) { toast(muneaT('activity.pickChallengeDeadline', "先選挑戰截止的日期")); return; }
      const wt = ($('#walkDueTime') && $('#walkDueTime').value) || '20:00';
      const start = new Date();
      act.startISO = isoOf(start);
      // 發起當下，每個人「今天已經走了多少」——之後只算超出這條線的部分
      // （Edward 2026-08-01：「發起時才正式開始記錄，而不是已經累積今天的步數直接灌進來」）。
      // 早上十點發起，那八千步是活動開始前走的，不該算進大家一起完成的目標裡。
      act.baseline = {};
      names.concat(['你']).forEach(n => {
        let s = 0;
        try {
          if (n === '你') { const h = JSON.parse(localStorage.getItem('munea.health.last') || 'null'); if (h && h.s && typeof h.s.steps === 'number') s = h.s.steps; }
          else { const v = famVitalsFor(n); if (v && v.steps) s = +v.steps; }
        } catch (e) {}
        act.baseline[n] = Math.max(0, s || 0);
      });
      const day0 = new Date(start.getFullYear(), start.getMonth(), start.getDate());
      act.days = Math.max(1, Math.round((wd0 - day0) / 86400000));
      act.dateISO = isoOf(wd0);
      act.dueTime = wt;
      act.dueLabel = muneaT('activity.dueAt', '{when} 截止', { when: fmtDay(wd0) + ' ' + _clock12(wt) });
    } else if (kind === 'quiz') {
      act.q = +(($('#quizN') && $('#quizN').value) || 10);
      act.title = muneaT('activity.quiz', '機智問答');
      const qd = ($('#quizDue') && $('#quizDue').value) ? new Date($('#quizDue').value + 'T00:00') : null;
      const qt = ($('#quizDueTime') && $('#quizDueTime').value) || '20:00';
      if (qd && !isNaN(qd)) { act.dueISO = isoOf(qd); act.dueTime = qt; act.dueLabel = muneaT('activity.dueAt', '{when} 截止', { when: fmtDay(qd) + ' ' + _clock12(qt) }); }
    } else if (kind === 'vote') {
      act.title = (($('#voteQ') && $('#voteQ').value.trim()) || muneaT('activity.defaultVoteTitle', '家庭投票'));
      act.opts = ['#vo1', '#vo2', '#vo3'].map(x => ($(x) && $(x).value.trim()) || '').filter(Boolean);
      if (act.opts.length < 2) { toast(muneaT('activity.voteNeedsTwoOptions', "投票至少要兩個選項")); return; }
      // 投票要有截止（到期自動公布結果、收進記錄簿）— Edward 7/9
      const vd0 = ($('#voteDue') && $('#voteDue').value) ? new Date($('#voteDue').value + 'T00:00') : null;
      if (!vd0 || isNaN(vd0)) { toast(muneaT('activity.pickVoteDeadline', "先選投票截止的日期")); return; }
      const vt = ($('#voteDueTime') && $('#voteDueTime').value) || '20:00';
      act.dueISO = isoOf(vd0); act.dueTime = vt; act.dateISO = act.dueISO;
      act.dueLabel = muneaT('activity.dueAt', '{when} 截止', { when: fmtDay(vd0) + ' ' + _clock12(vt) });
      act.votes = {};
      ['#voteQ', '#vo1', '#vo2', '#vo3'].forEach(x => { if ($(x)) $(x).value = ''; });
    } else if (kind === 'draw') {
      const prizeRows = readPrizeRows();
      if (!prizeRows.length) { toast(muneaT('activity.fillPrizeFirst', "先填獎品，抽起來才有趣")); return; }
      // 名額比人多＝一定發不完。先擋一次講清楚，不然他等到截止才發現獎沒送出去。
      const seats = prizeRows.reduce((s, p) => s + p.count, 0);
      const joiners = names.length + 1;
      if (seats > joiners && $('#startChalBtn').dataset.seatWarn !== '1') {
        $('#startChalBtn').dataset.seatWarn = '1';
        setTimeout(() => { if ($('#startChalBtn')) $('#startChalBtn').dataset.seatWarn = ''; }, 6000);
        toast(muneaT('activity.prizeMoreThanPeople', '獎有 {seats} 個、人只有 {people} 位，會發不完。要這樣就再按一次送出', { seats, people: joiners }));
        return;
      }
      act.prizes = prizeRows;
      act.prize = prizeRows[0].name;   // 舊欄位留著：通知、記錄簿、家人動態都還在讀它
      const dd0 = ($('#drawDate') && $('#drawDate').value) ? new Date($('#drawDate').value + 'T00:00') : new Date();
      const dd = isNaN(dd0) ? new Date() : dd0;
      const dtv = ($('#drawTime') && $('#drawTime').value) || '20:00';
      // 截止時間不能設到過去——設了就是建好立刻過期，卡片隔天早上直接消失
      const dueAt = new Date(isoOf(dd) + 'T' + dtv + ':00');
      if (!Number.isNaN(dueAt.getTime()) && dueAt.getTime() < Date.now()) {
        toast(muneaT('activity.drawDueInPast', '截止時間已經過了，改一個晚一點的'));
        return;
      }
      act.dateISO = isoOf(dd);
      act.dueTime = dtv;   // 小標籤要印時間，靠這格
      act.when = fmtDay(dd) + ' ' + _clock12(dtv);
      act.title = muneaT('activity.luckyDrawTitle', '幸運抽獎');
      resetPrizeRows();
    } else {
      const ed0 = ($('#evDate') && $('#evDate').value) ? new Date($('#evDate').value + 'T00:00') : null;
      if (!ed0 || isNaN(ed0)) { toast(muneaT('activity.pickEventDate', "先選聚會的日期")); return; }
      const etv = ($('#evTime') && $('#evTime').value) || '18:00';
      act.dateISO = isoOf(ed0);
      act.time = etv;   // 原始時間：給「活動前 30 分提醒」＋「時間過了鎖 RSVP」用
      act.dateLabel = fmtDay(ed0) + ' ' + _clock12(etv);
      act.title = (($('#eventName') && $('#eventName').value.trim()) || muneaT('notification.familyDefaultTitle', '家庭聚會'));
      act.place = (($('#eventPlace') && $('#eventPlace').value.trim()) || '');
    }
    const rw = ['#rw1', '#rw2', '#rw3'].map(x => ($(x) && $(x).value.trim()) || '');
    if (rw.some(Boolean)) act.rewards = rw;
    ['#rw1', '#rw2', '#rw3'].forEach(x => { if ($(x)) $(x).value = ''; });
    const acts = loadActs(); acts.push(act); saveActs(acts);
    trackProductEvent('activity_created', { kind: kind });
    closeChal();
    renderActCard(act);
    hint(kind === 'event' ? muneaT('activity.launchedEventHint', '好，發出去了，誰能到、誰沒空，回覆齊了告訴你。', { companion: cname() }) : kind === 'vote' ? muneaT('activity.launchedVoteHint', '好，問題送出去了，誰投了什麼馬上看得到。', { companion: cname() }) : kind === 'draw' ? muneaT('activity.launchedDrawHint', '好，抽獎發出去了，{when}開獎！', { companion: cname(), when: act.when || '' }) : muneaT('activity.launchedInviteHint', '好，邀請發出去了，等大家答應就開始。', { companion: cname() }));
  });
  // 一張活動卡是不是「到期該收」（含自己發起的、含問答/投票、含沒設日期的殭屍卡）— Edward 7/9 修卡死
  // 這個活動「哪天算結束」（揪一攤=活動日、問答/投票=截止、運動=截止、抽獎=開獎日）
  function actEndISO(a) {
    if (a.kind === 'quiz' || a.kind === 'vote') return a.dueISO || a.dateISO;
    return a.dateISO || a.dueISO;
  }
  // 到期規則（Edward 7/9）：揪一攤=活動當天過後、隔天 0:00 收；問答/運動=結束後多留一天看成績；殭屍卡放 3 天一律清
  function actExpired(a) {
    if (!a) return false;
    const today = isoOf(new Date());
    const created = a.id ? isoOf(new Date(a.id)) : today;
    const endBase = (a.status === 'done' ? a.doneISO : actEndISO(a)) || created;
    const grace = (a.kind === 'quiz' || a.kind === 'walk') ? 1 : 0;   // 問答/運動：結束後多留一天
    const g = new Date(endBase + 'T00:00'); g.setDate(g.getDate() + grace);
    const removeAfter = isoOf(g);   // 這天(含)之前留著、隔天 0:00 收
    const d3 = new Date(); d3.setDate(d3.getDate() - 3);
    if (removeAfter < today) return true;
    if (created < isoOf(d3)) return true;   // 保險：殭屍卡放超過 3 天一律清
    return false;
  }
  // 開 App 時整理牆面：到期的收進記錄簿、其餘重畫
  function restoreActsBoot() {
    const acts = loadActs();
    const keep = [];
    acts.forEach(a => {
      if (actExpired(a)) {
        announceActEnd(a);
      } else { keep.push(a); renderActCard(a); }
    });
    if (keep.length !== acts.length) saveActs(keep);
    pruneHiddenActs(keep);   // 收掉的活動不必再記「我不看」
    updateActEmpty();
  }
  // 進家人頁時再掃一次：不用重開 App，到期卡當場收掉＋公布結果
  function sweepActsOnView() {
    const acts = loadActs();
    const expired = acts.filter(a => actExpired(a));
    if (!expired.length) return;
    expired.forEach(a => { announceActEnd(a); const c = document.querySelector('[data-act-id="' + a.id + '"]'); if (c) c.remove(); });
    saveActs(acts.filter(a => !actExpired(a)));
    updateActEmpty();
  }
  window.__muneaSweepActs = sweepActsOnView;
  // 家人頁活動牆：開 App 先照手機裡上次的活動畫（2026-11-26 Edward：「一點進去先是舊的樣子，過幾秒才換成新的」）。
  // 以前要等開機那次跟伺服器拉完（登入確認＋來回，慢的時候好幾秒）才畫，這段時間家人頁先寫
  // 「還沒有進行中的活動」，之後才冒出卡片。現在先畫本機那份（已過期的不畫、只畫、不收不公布不上傳），
  // 拉完再照最新的整面重畫一次：同一批活動重畫出來一模一樣，有變才看得出差別。
  // 換帳號／登出時本機 munea.activities 會被帳號清理清掉，牆面由 __muneaRepaintActs 跟著重畫。
  function clearActCards() { document.querySelectorAll('#family .quest-card[data-act-id], #actEndedList > .ae-row').forEach(c => c.remove()); }
  function repaintActsFromLocal() {
    clearActCards();
    loadActs().filter(a => !actExpired(a)).forEach(a => renderActCard(a));
    updateActEmpty();
  }
  window.__muneaRepaintActs = repaintActsFromLocal;
  let _actsBootDone = false;
  function paintActsBeforePull() {
    if (_actsBootDone) return;
    if (!(window.MuneaI18n && window.MuneaI18n.initialized)) return;   // 翻譯還沒好就先不畫，免得日文／英文先出中文
    _actsBootDone = true;
    try { repaintActsFromLocal(); } catch (e) {}
  }
  paintActsBeforePull();
  if (!_actsBootDone) window.addEventListener('munea:locale-ready', paintActsBeforePull, { once: true });
  Promise.resolve(__pullPromise).finally(() => { _actsBootDone = true; clearActCards(); restoreActsBoot(); });   // syncPullAll 可能不回 Promise（頁面隱藏啟動等）；不包住整個 init 會從這裡斷頭（7/15 修）
  if (chalModal) chalModal.addEventListener('click', e => { if (e.target === chalModal) closeChal(); });
  // 邀請勾選 → 依人數+能力動態算目標
  const inviteList = $('#inviteList');
  function paintRange(el) {
    if (!el) return;
    const p = (el.value - el.min) / (el.max - el.min) * 100;
    el.style.setProperty('--fill', p.toFixed(1) + '%');
  }
  function updateWalkLabels() {
    paintRange($('#walkGoal')); paintRange($('#walkDays')); paintRange($('#quizN'));
    const g = +($('#walkGoal') ? $('#walkGoal').value : 30000);
    if ($('#walkGoalVal')) $('#walkGoalVal').textContent = muneaT(
      'legacyUi.activityGoalValue',
      '{steps} steps',
      { steps: new Intl.NumberFormat(muneaLocale()).format(g) },
    );
    const n = $$('#inviteList .iv.on').length || 1;
    const d = +($('#walkDays') ? $('#walkDays').value : 7);
    if ($('#walkDaysVal')) $('#walkDaysVal').textContent = muneaT(
      'legacyUi.activityDaysValue',
      '{days} days',
      { days: new Intl.NumberFormat(muneaLocale()).format(d) },
    );
    const per = Math.max(100, Math.round(g / (n * d) / 100) * 100);
    if ($('#goalHint')) $('#goalHint').textContent = muneaT(
      'legacyUi.activityGoalHint',
      '平均每人每天約 {steps} 步',
      {
        people: new Intl.NumberFormat(muneaLocale()).format(n),
        days: new Intl.NumberFormat(muneaLocale()).format(d),
        steps: new Intl.NumberFormat(muneaLocale()).format(per),
      },
    );
  }
  window.__muneaUpdateWalkLabels = updateWalkLabels;
  function recalcWalk(reset) {
    const slider = $('#walkGoal');
    if (!slider) return;
    const n = $$('#inviteList .iv.on').length || 1;
    const d = +($('#walkDays') ? $('#walkDays').value : 7);
    const suggest = Math.round(n * d * 4000 / 1000) * 1000;
    slider.min = Math.max(2000, Math.round(n * d * 1500 / 1000) * 1000);
    slider.max = Math.max(suggest * 2, n * d * 8000);
    slider.step = 1000;
    if (reset || +slider.value < +slider.min || +slider.value > +slider.max) slider.value = suggest;
    updateWalkLabels();
  }
  if (inviteList) inviteList.addEventListener('click', e => { const it = e.target.closest('.iv'); if (it) { it.classList.toggle('on'); recalcWalk(true); } });
  // 挑戰類型選擇
  function applyChalKind(kind) {
    $$('.chal-type').forEach(x => { const on = x.dataset.kind === kind; x.classList.toggle('active', on); x.setAttribute('aria-pressed', String(on)); });
    if ($('#chalBody')) $('#chalBody').hidden = !kind;
    if ($('#walkFields')) $('#walkFields').style.display = kind === 'walk' ? '' : 'none';
    if ($('#quizFields')) $('#quizFields').style.display = kind === 'quiz' ? '' : 'none';
    if ($('#eventFields')) $('#eventFields').style.display = kind === 'event' ? '' : 'none';
    if ($('#voteFields')) $('#voteFields').style.display = kind === 'vote' ? '' : 'none';
    if ($('#drawFields')) $('#drawFields').style.display = kind === 'draw' ? '' : 'none';
    if ($('#rewardFields')) $('#rewardFields').style.display = (kind === 'walk' || kind === 'quiz') ? '' : 'none';
  }
  // 抽獎的獎項清單（Edward 2026-08-01「大獎、二獎、安慰獎，可以設數量」）
  // 預設只有一行、跟以前一樣簡單；點「再加一個獎項」才長出第二行，最多四個
  //（大獎／二獎／三獎／安慰獎剛好），再多對長輩就難填了。
  const PRIZE_MAX_ROWS = 4;
  const PRIZE_MAX_COUNT = 5;
  function fillPrizeCount(sel, value) {
    if (!sel || sel.dataset.filled === '1') return;
    sel.innerHTML = '';
    for (let n = 1; n <= PRIZE_MAX_COUNT; n += 1) {
      const o = document.createElement('option');
      o.value = String(n);
      o.textContent = muneaT('activity.prizeCountOption', '{n} 位', { n });
      sel.appendChild(o);
    }
    sel.value = String(value || 1);
    sel.dataset.filled = '1';
  }
  // 等級是系統給的、跟著行數走（Edward 2026-08-01：「大獎那些是預設，用戶應該填的是獎項內容」）。
  // 只有一行時不標等級——只有一個獎，沒有「大」可以對比。
  function prizeTierFor(i, total) {
    if (total <= 1) return '';
    return [
      muneaT('activity.tier1', '大獎'),
      muneaT('activity.tier2', '二獎'),
      muneaT('activity.tier3', '三獎'),
      muneaT('activity.tier4', '安慰獎'),
    ][i] || muneaT('activity.tierN', '第 {n} 獎', { n: i + 1 });
  }
  function refreshPrizeRows() {
    const list = $('#drawPrizeList');
    const add = $('#drawPrizeAdd');
    if (!list) return;
    const rows = [].slice.call(list.querySelectorAll('.prize-row'));
    rows.forEach((row, i) => {
      fillPrizeCount(row.querySelector('.pz-count'), 1);
      const tier = row.querySelector('.pz-tier');
      if (tier) { tier.textContent = prizeTierFor(i, rows.length); tier.style.display = rows.length > 1 ? '' : 'none'; }
      const name = row.querySelector('.pz-name');
      if (name && i > 0) name.placeholder = muneaT('activity.prizeMorePlaceholder', '例：一杯手搖、洗碗一次');
      let del = row.querySelector('.pz-del');
      if (i === 0) { if (del) del.remove(); return; }   // 第一行是必填的主獎，不給移除
      if (!del) {
        del = document.createElement('button');
        del.type = 'button'; del.className = 'pz-del';
        del.setAttribute('aria-label', muneaT('activity.prizeRemoveAria', '移除這個獎項'));
        del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        del.addEventListener('click', () => { row.remove(); refreshPrizeRows(); });
        row.appendChild(del);
      }
    });
    if (add) add.style.display = rows.length >= PRIZE_MAX_ROWS ? 'none' : '';
  }
  function addPrizeRow() {
    const list = $('#drawPrizeList');
    if (!list || list.querySelectorAll('.prize-row').length >= PRIZE_MAX_ROWS) return;
    const row = document.createElement('div');
    row.className = 'prize-row';
    row.innerHTML = '<span class="pz-tier"></span><input class="chal-input pz-name" maxlength="14" /><select class="pz-count" aria-label="' +
      muneaEscapeHtml(muneaT('activity.prizeCountAria', '幾位')) + '"></select>';
    list.appendChild(row);
    refreshPrizeRows();
    const el = row.querySelector('.pz-name'); if (el) el.focus();
  }
  function readPrizeRows() {
    const list = $('#drawPrizeList');
    if (!list) return [];
    const rows = [].slice.call(list.querySelectorAll('.prize-row'));
    const filled = rows.map(row => ({
      name: ((row.querySelector('.pz-name') || {}).value || '').trim(),
      count: Math.max(1, Math.min(PRIZE_MAX_COUNT, +((row.querySelector('.pz-count') || {}).value || 1))),
    })).filter(p => p.name);
    // 等級照最後真的填了幾個重算：中間留空的那行不算，等級才不會跳號
    return filled.map((p, i) => Object.assign({ tier: prizeTierFor(i, filled.length) }, p));
  }
  function resetPrizeRows() {
    const list = $('#drawPrizeList');
    if (!list) return;
    [].slice.call(list.querySelectorAll('.prize-row')).forEach((row, i) => {
      if (i > 0) { row.remove(); return; }
      const name = row.querySelector('.pz-name'); if (name) name.value = '';
      const cnt = row.querySelector('.pz-count'); if (cnt) cnt.value = '1';
    });
    refreshPrizeRows();
  }
  if ($('#drawPrizeAdd')) $('#drawPrizeAdd').addEventListener('click', addPrizeRow);
  refreshPrizeRows();
  document.addEventListener('munea:locale-ready', () => {
    // 換語言時「1 位／2 位」要跟著換，下拉是程式生的、翻譯層掃不到
    const list = $('#drawPrizeList');
    if (!list) return;
    [].slice.call(list.querySelectorAll('.pz-count')).forEach(sel => {
      const keep = sel.value; sel.dataset.filled = ''; fillPrizeCount(sel, keep);
    });
    refreshPrizeRows();
  });
  $$('.chal-type').forEach(b => b.addEventListener('click', () => applyChalKind(b.dataset.kind || 'walk')));
  // 小獎勵平常只有一行「加個小獎勵」，點了才攤開三格
  function showRewardRows(on) {
    if ($('#rwRows')) $('#rwRows').hidden = !on;
    if ($('#rwAddBtn')) $('#rwAddBtn').hidden = !!on;
  }
  if ($('#rwAddBtn')) $('#rwAddBtn').addEventListener('click', () => showRewardRows(true));
  applyChalKind('');
  recalcWalk(true);
  // 拉桿連動
  if ($('#walkGoal')) $('#walkGoal').addEventListener('input', () => updateWalkLabels());
  if ($('#walkDays')) $('#walkDays').addEventListener('input', () => recalcWalk(true));
  // 挑戰截止一改 → 換算天數（給目標步數建議用）
  function syncWalkDays() {
    const el = $('#walkDue');
    if (!el || !el.value) return;
    const due = new Date(el.value + 'T00:00');
    if (isNaN(due)) return;
    const t = new Date();
    const day0 = new Date(t.getFullYear(), t.getMonth(), t.getDate());
    const d = Math.min(30, Math.max(1, Math.round((due - day0) / 86400000)));
    if ($('#walkDays')) $('#walkDays').value = d;
    recalcWalk(true);
  }
  if ($('#walkDue')) $('#walkDue').addEventListener('change', syncWalkDays);
  if ($('#quizN')) $('#quizN').addEventListener('input', () => {
    paintRange($('#quizN'));
    if ($('#quizNVal')) $('#quizNVal').textContent = muneaT('activity.questionsChip', '{count} 題', { count: $('#quizN').value });
  });
  // 狀態頁三檔切換（今天/本週/本月）
  const statusSeg = $('#statusSeg');
  if (statusSeg) {
    const sviews = { today: $('#statusToday'), week: $('#statusWeek'), month: $('#statusMonth') };
    const stitles = { today: muneaT('status.todayTitle', '今天的狀態'), week: muneaT('status.weekTitle', '這週的狀態'), month: muneaT('status.monthTitle', '這個月的狀態') };
    statusSeg.addEventListener('click', e => {
      const b = e.target.closest('.seg-btn');
      if (!b) return;
      statusSeg.querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('on', x === b));
      Object.entries(sviews).forEach(([k, el]) => { if (el) el.style.display = k === b.dataset.v ? '' : 'none'; });
      if ($('#statusTitle')) $('#statusTitle').textContent = stitles[b.dataset.v];
    });
  }
  // 看診可記多筆、每筆有標題（看什麼診）＋日期＋時間
  function loadVisits() {
    let arr = null; try { arr = JSON.parse(localStorage.getItem('munea.visits') || 'null'); } catch (e) {}
    if (!Array.isArray(arr)) {
      let old = null; try { old = JSON.parse(localStorage.getItem('munea.visit') || 'null'); } catch (e2) {}
      arr = (old && (old.dateISO || old.label)) ? [{ id: 1, title: old.title || '回診', dateISO: old.dateISO || '', time: old.time || '', label: old.label || '' }] : [];
    }
    return arr.filter(v => v && v.dateISO).sort((a, b) => (a.dateISO + (a.time || '')).localeCompare(b.dateISO + (b.time || '')));
  }
  function saveVisits(arr) { try { localStorage.setItem('munea.visits', JSON.stringify(arr)); } catch (e) {} if (window.MuneaNotify) window.MuneaNotify.sync(); }
  function nextVisit() { const today = isoOf(new Date()); const arr = loadVisits(); return arr.filter(v => v.dateISO >= today)[0] || arr[0] || null; }
  // 設定頁那一格的「什麼時候」：今天／明天／一週內寫星期幾，再遠才寫日期
  function visitWhenBrief(v) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const d = new Date(v.dateISO + 'T00:00');
    const diff = Math.round((d - today) / 86400000);
    const day = diff === 0 ? muneaT('common.today', '今天')
      : diff === 1 ? muneaT('common.tomorrow', '明天')
        : new Intl.DateTimeFormat(muneaLocale(), diff < 7 ? { weekday: 'short' } : { month: 'numeric', day: 'numeric' }).format(d);
    return [day, _clock12(v.time)].filter(Boolean).join(' ');
  }
  function renderVisitRow() {
    const v = nextVisit();
    const lb = $('#visitLabel');
    // 只寫「下一次」：全都過去了就空著（nextVisit 沒有下一次時會回最早那筆舊的）
    if (lb) lb.textContent = v && v.dateISO >= isoOf(new Date()) ? visitWhenBrief(v) : '';
    // 看診有增減時，同步首頁「今天一起完成」的回診任務（只在當天顯示）
    if (window.__muneaRenderDailyTasks) window.__muneaRenderDailyTasks();
  }
  window.__muneaRefreshVisitRow = renderVisitRow;
  let _visitEditing = false, _visitFormOpen = false;
  function visitRowHtml(v, next) {
    const asks = next ? openCareQuestions().length : 0;
    return '<div class="visit-item' + (next ? ' next' : '') + '" data-id="' + muneaEscapeHtml(v.id) + '">' + visitInfoHtml(v)
      + (_visitEditing || v.dateISO < isoOf(new Date())
        ? '<button type="button" class="vi-del" data-id="' + muneaEscapeHtml(v.id) + '">' + muneaEscapeHtml(muneaT('common.delete', '刪除')) + '</button>' : '')
      + (next ? (asks ? '<p class="vi-ask">' + muneaEscapeHtml(muneaT('appointment.questionCount', '想問醫生的，記了 {count} 題', { count: asks })) + '</p>' : '')
        + '<button type="button" class="vi-sum">' + muneaEscapeHtml(muneaT('visit.openSummary', '看就診摘要')) + '</button>' : '')
      + '</div>';
  }
  // 打開先看到下一次要去哪一科、哪一天；其餘的排在下面，看過的收起來（2026-12-20）
  function renderVisitList() {
    const box = $('#visitList'); if (!box) return;
    const arr = loadVisits(), today = isoOf(new Date());
    const coming = arr.filter(v => v.dateISO >= today), past = arr.filter(v => v.dateISO < today).reverse();
    if (!coming.length) { _visitEditing = false; _visitFormOpen = false; }
    const head = (text, act) => '<h2 class="set-section' + (act ? ' vs-sec-act' : '') + '">' + muneaEscapeHtml(text) + (act || '') + '</h2>';
    const edit = '<button type="button" id="visitEditToggle">' + muneaEscapeHtml(_visitEditing ? muneaT('common.done', '完成') : muneaT('common.edit', '編輯')) + '</button>';
    box.innerHTML = (coming.length ? head(muneaT('appointment.next', '下一次'), edit) + visitRowHtml(coming[0], true) : '')
      + (coming.length > 1 ? head(muneaT('appointment.later', '再之後')) + '<div class="visit-rows">' + coming.slice(1).map(v => visitRowHtml(v)).join('') + '</div>' : '')
      + (past.length ? '<details class="visit-past"><summary>' + muneaEscapeHtml(muneaT('appointment.past', '看過的 {count} 筆', { count: past.length })) + '</summary><div class="visit-rows">' + past.map(v => visitRowHtml(v)).join('') + '</div></details>' : '');
    const open = !coming.length || _visitFormOpen;
    const form = $('#visitForm'), opener = $('#visitAddOpen'), sub = $('#visitSub');
    if (form) form.hidden = !open;
    if (opener) opener.hidden = open;
    if (sub) sub.hidden = coming.length > 0;   // 有看診時，頁面自己就說明了
  }
  if ($('#visitList')) $('#visitList').addEventListener('click', e => {
    if (e.target.closest('#visitEditToggle')) { _visitEditing = !_visitEditing; renderVisitList(); return; }
    const sum = e.target.closest('.vi-sum');
    if (sum) {
      $('#visitModal').classList.remove('show');
      if (typeof openVisitSummary === 'function') openVisitSummary('visit-list');
      return;
    }
    const b = e.target.closest('.vi-del'); if (!b) return;
    // 刪錯一次看診就不會提醒了，所以要按兩下
    if (b.dataset.arm !== '1') {
      b.dataset.arm = '1';
      b.textContent = muneaT('appointment.deleteConfirm', '確定刪除');
      setTimeout(() => { if (b.isConnected) { b.dataset.arm = ''; b.textContent = muneaT('common.delete', '刪除'); } }, 5000);
      return;
    }
    const currentVisits = loadVisits();
    const removed = currentVisits.find(v => String(v.id) === String(b.dataset.id));
    saveVisits(currentVisits.filter(v => String(v.id) !== String(b.dataset.id)));
    if (removed) archiveReminderItem(removed);
    renderVisitList(); renderVisitRow();
  });
  if ($('#visitAddOpen')) $('#visitAddOpen').addEventListener('click', () => {
    _visitFormOpen = true; _visitEditing = false;
    renderVisitList();
    $('#visitForm').scrollIntoView({ block: 'nearest', behavior: homeCardCalm() ? 'auto' : 'smooth' });
  });
  if ($('#visitEntry')) $('#visitEntry').addEventListener('click', () => {
    wireVisitDateField();
    wireVisitLeadChips();
    resetVisitDate();
    resetVisitLead();
    if ($('#visitTitle')) $('#visitTitle').value = '';
    if ($('#visitTime')) { $('#visitTime').value = '09:00'; paintTimeFields(); }
    _visitEditing = false; _visitFormOpen = false;
    renderVisitList();
    $('#visitModal').classList.add('show');
  });
  if ($('#visitClose')) $('#visitClose').addEventListener('click', () => $('#visitModal').classList.remove('show'));
  if ($('#visitModal')) $('#visitModal').addEventListener('click', e => { if (e.target === $('#visitModal')) $('#visitModal').classList.remove('show'); });
  if ($('#visitSaveBtn')) $('#visitSaveBtn').addEventListener('click', () => {
    const pickedISO = visitPickedISO();
    if (!pickedISO) { toast(muneaT('visit.pickDayFirst', '先選一天')); return; }
    const title = ((($('#visitTitle') && $('#visitTitle').value) || '').trim()) || muneaT('visit.defaultTitle', '回診');
    const tv = ($('#visitTime') && $('#visitTime').value) || '09:00';
    const d = new Date(pickedISO + 'T00:00');
    const label = fmtDay(d) + ' ' + _clock12(tv);
    const visit = { id: Date.now(), title, dateISO: pickedISO, time: tv, label, remindBefore: visitLeadMinutes() };
    const arr = loadVisits(); arr.push(visit);
    saveVisits(arr);
    syncVisitReminder(visit);
    _visitFormOpen = false;
    renderVisitList(); renderVisitRow();
    markJustAdded([...document.querySelectorAll('#visitList .visit-item')].filter(row => row.dataset.id === String(visit.id)));
    if ($('#visitTitle')) $('#visitTitle').value = '';
    resetVisitDate();
    resetVisitLead();
    toast(muneaT('visit.savedToast', '好，「{title}」{label}記下了，{companion}會{lead}提醒你',
      { title, label, companion: cname(), lead: visitLeadSpoken(visit.remindBefore) }));
    // 看診提醒建立成功，一樣接「需要時才問」通知（2026-11-09）
    try { if (window.MuneaNotify) window.MuneaNotify.askInContext('clinic'); } catch (e) {}
  });
  renderVisitRow();
  refreshRoutineRemindersFromBackend();
  const FONT_STEPS = [
    ['std', () => muneaT('font.standard', '標準'), ''],
    ['lg', () => muneaT('font.large', '大'), '1.15'],
    ['xl', () => muneaT('font.extraLarge', '特大'), '1.3'],
  ];
  function applyFontScale() {
    const cur = localStorage.getItem('munea.fontScale') || 'std';
    const step = FONT_STEPS.find(x => x[0] === cur) || FONT_STEPS[0];
    // .reader-page 也要跟著放大。2026-07-29 就診摘要從 .modal 改成子頁後，
    // 它就掉出這個選擇器＝使用者選了「特大」卻完全沒變大——而這一頁正是最需要
    // 放大的一頁（長輩在診間拿著唸給醫生聽）。順帶把通知中心、條款那幾個子頁
    // 一起納入，它們本來也一直沒被縮放到。
    document.querySelectorAll('.screen .pad, .modal, .reader-page').forEach(el => { el.style.zoom = step[2]; });
    // 聊聊畫面與底部導覽不在上面那組容器裡（整頁放大會把人物畫面與導覽列撐壞），
    // 改成把選到的級距掛在最外層，樣式檔只放大它們的字（2026-12-09：選了「特大」這兩處原本完全沒變）。
    try { if (cur === 'std') delete document.documentElement.dataset.fontScale; else document.documentElement.dataset.fontScale = cur; } catch (e) {}
    const row = $('#fontNow');
    if (row) row.textContent = step[1]() + ' ›';
  }
  window.__muneaApplyFontScale = applyFontScale;
  function markFontOpt() {
    const cur = localStorage.getItem('munea.fontScale') || 'std';
    document.querySelectorAll('.font-opt').forEach(o => o.classList.toggle('on', o.dataset.f === cur));
  }
  if ($('#fontRow')) $('#fontRow').addEventListener('click', () => { markFontOpt(); $('#fontModal').classList.add('show'); });
  if ($('#fontClose')) $('#fontClose').addEventListener('click', () => $('#fontModal').classList.remove('show'));
  if ($('#fontModal')) $('#fontModal').addEventListener('click', e => {
    if (e.target === $('#fontModal')) { $('#fontModal').classList.remove('show'); return; }
    const o = e.target.closest('.font-opt');
    if (!o) return;
    try { localStorage.setItem('munea.fontScale', o.dataset.f); } catch (e2) {}
    applyFontScale();
    markFontOpt();
    const nm = ((FONT_STEPS.find(x => x[0] === o.dataset.f) || FONT_STEPS[0])[1])();
    toast(muneaT('font.changedToast', '好，改成「{name}」了', { name: nm }));
  });
  applyFontScale();
  // 條款／隱私閱讀器由最早期控制綁定，避免其他初始化失敗時連返回都不能操作。
  // 安全通知：選 1~3 位家庭圈家人當緊急聯絡人，健康數據危險異常或通話中有讓人擔心的狀況時通知他們
  // 2026-11-09：名單改存 personId（不是名字）＋同步到伺服器（/safety-contacts），伺服器驗證
  // 對方確實在同一個家庭圈。只能選「已經真的加入健康圈」的家人（有 personId）——還沒接受邀請的人
  // 沒有身分，沒法真的通知到，也就不給選。
  function safetyMembers() { return loadCircle().filter(m => !m.self && m.personId); }
  let _safetyReadiness = {};
  // 主機上的名單才算數（2026-12-23）：手機這份只拿來顯示，每次開 App、打開這張單都跟主機對一次。
  // 點選先放草稿，按「好了」而且主機存好才算——以前點了沒按就關掉，設定頁也照樣寫著那個人，其實沒設。
  let _safetyDraft = null, _safetyTouched = false;
  function loadSafety() {
    try {
      const raw = JSON.parse(localStorage.getItem('munea.safetyContacts')) || [];
      const mem = safetyMembers();
      const validIds = new Set(mem.map(m => m.personId));
      return [...new Set(raw.filter(id => validIds.has(id)))].slice(0, 3);
    } catch (e) { return []; }
  }
  function storeSafety(ids) { try { localStorage.setItem('munea.safetyContacts', JSON.stringify(ids)); } catch (e) {} updateSafetyCount(); }
  function adoptServerSafety(data) {
    if (data && data.ok && Array.isArray(data.contactPersonIds)) storeSafety(data.contactPersonIds);
  }
  // 開 App 對完名單後，設定的人該知道的兩件事：以前選的其實沒設好、選的人手機收不到。後者七天提醒一次。
  function remindSafetyOwner(data, hadLocal) {
    if (!data || !data.ok || !Array.isArray(data.contactPersonIds)) return false;
    if (hadLocal && !data.contactPersonIds.length) {
      toast(muneaT('safety.contactsNotSetToast', '緊急聯絡人還沒設好，請到通知設定再選一次'));
      return true;
    }
    const names = data.contactPersonIds.filter(pid => (data.readiness || {})[pid] === false).map(safetyContactName).filter(Boolean);
    const key = 'munea.safetyNotReadyRemindedAt';
    try {
      if (!names.length || Date.now() - Number(localStorage.getItem(key) || 0) < 7 * 86400000) return false;
      localStorage.setItem(key, String(Date.now()));
    } catch (e) { return false; }
    toast(muneaT('safety.contactsStillNotReadyToast', '{names}的手機還收不到通知，請他打開沐寧、允許通知。', { names: names.join(muneaListSeparator()) }));
    return true;
  }
  function safetyContactName(pid) { const m = safetyMembers().find(x => x.personId === pid); return m ? m.name : ''; }
  function updateSafetyCount() {
    const el = $('#safetyCount');
    if (el) { const sel = loadSafety(); el.textContent = sel.length ? sel.map(safetyContactName).filter(Boolean).join('、') : ''; }
  }
  function renderSafetyHints() {
    const sel = _safetyDraft || loadSafety();
    document.querySelectorAll("#safetyPicks .safety-pick").forEach(btn => {
      const pid = btn.dataset.id;
      const nameEl = btn.querySelector(".sp-name");
      if (!nameEl) return;
      const existing = nameEl.querySelector(".sp-hint");
      if (existing) { existing.parentNode.removeChild(existing); }
      if (sel.includes(pid) && _safetyReadiness[pid] === false) {
        const span = document.createElement("span");
        span.className = "sp-hint";
        span.textContent = muneaT("safety.contactNotReady", "他的手機還沒開通知，可能只會在App裡看到");
        nameEl.appendChild(span);
      }
    });
  }
  function refreshSafetyReadiness() {
    if (!isLoggedIn()) return;
    brainPost("/safety-contacts", { action: "load", familyGroupId: famGroupId(), personId: muneaCloudPersonId() }).then(data => {
      adoptServerSafety(data);
      if (data && data.readiness) _safetyReadiness = data.readiness;
      if (_safetyDraft && !_safetyTouched) { _safetyDraft = loadSafety(); paintSafetyPicks(); }
      renderSafetyHints();
    }).catch(() => {});
  }
  function paintSafetyPicks() {
    document.querySelectorAll('#safetyPicks .safety-pick').forEach(b => b.classList.toggle('on', _safetyDraft.includes(b.dataset.id)));
  }
  // 子女端：被設為緊急聯絡人時，App 開啟要看得到「你是 X 的緊急聯絡人」，順勢在那個時機問要不要
  // 開通知（沿用 #686 準備好的 askInContext('safetyContact') 文案，不在這裡另寫一套同義說明）。
  // 「你被設為…」只在第一次看到這個長輩的指派時講一次（記在 localStorage）；要不要開通知則是還沒開就繼續問
  // （2026-12-23：以前只問一次，那次沒按，之後永遠收不到也沒人再提）。已經開了不會問，按過「先不要」七天內不再問。
  function checkSafetyContactAssignment() {
    if (!isLoggedIn()) return;
    brainPost('/safety-contacts', { action: 'load', familyGroupId: famGroupId(), personId: muneaCloudPersonId() }).then(data => {
      const hadLocal = loadSafety().length > 0;
      adoptServerSafety(data);
      if (data && data.readiness) _safetyReadiness = data.readiness;
      remindSafetyOwner(data, hadLocal);
      if (!data || !Array.isArray(data.contactFor) || !data.contactFor.length) return;
      let seen = [];
      try { seen = JSON.parse(localStorage.getItem('munea.safetyContactAssignmentsSeen') || '[]'); } catch (e) {}
      if (!Array.isArray(seen)) seen = [];
      const fresh = data.contactFor.filter(a => a && a.personId && seen.indexOf(a.personId) === -1);
      if (fresh.length) {
        try { localStorage.setItem('munea.safetyContactAssignmentsSeen', JSON.stringify(seen.concat(fresh.map(a => a.personId)))); } catch (e) {}
        const names = fresh.map(a => a.label).filter(Boolean).join(muneaListSeparator()) || muneaT('familyCircle.memberFallback', '家人');
        toast(muneaT('safety.youAreContactToast', '你被設為{names}的緊急聯絡人', { names }));
      }
      if (window.MuneaNotify && typeof window.MuneaNotify.askInContext === 'function') window.MuneaNotify.askInContext('safetyContact');
      else if (fresh.length && window.MuneaNotify && typeof window.MuneaNotify.openInbox === 'function') window.MuneaNotify.openInbox();
    }).catch(() => {});
  }
  function renderSafety() {
    const picks = $('#safetyPicks'); if (!picks) return;
    const sel = _safetyDraft = loadSafety(); _safetyTouched = false;
    const mem = safetyMembers();
    picks.innerHTML = mem.length ? mem.map(m =>
      '<button type="button" class="safety-pick' + (sel.includes(m.personId) ? ' on' : '') + '" data-id="' + muneaEscapeHtml(m.personId) + '">' +
      '<span class="init-ava ' + personTint(m) + '">' + muneaEscapeHtml(muneaMemberInitial(m)) + '</span><span class="sp-name">' + muneaEscapeHtml(m.name) + '</span>' +
      '<span class="sp-check"><svg class="ic" viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg></span></button>').join('')
      : '<p class="iv-empty">' + muneaT('familyCircle.emptyContactPick', '圈裡還沒有家人。家人加入後，就能在這裡選緊急聯絡人。') + '</p>';
    // 圈裡沒有人可選時，存檔鍵沒有意義——換成「邀請家人」，一張單永遠只有一顆主按鈕
    if ($('#safetySave')) $('#safetySave').hidden = !mem.length;
    if ($('#safetyInvite')) $('#safetyInvite').hidden = !!mem.length;
    updateSafetyCount();
    refreshSafetyReadiness();
  }
  if ($('#safetyPicks')) $('#safetyPicks').addEventListener('click', e => {
    const b = e.target.closest('.safety-pick'); if (!b) return;
    let sel = _safetyDraft || loadSafety(); const pid = b.dataset.id;
    if (sel.includes(pid)) sel = sel.filter(n => n !== pid);
    else { if (sel.length >= 3) { toast(muneaT('safety.maxContactsToast', '最多選 3 位緊急聯絡人')); return; } sel = sel.concat(pid); }
    _safetyDraft = sel; _safetyTouched = true;
    b.classList.toggle('on', sel.includes(pid));
    renderSafetyHints();
  });
  if ($('#safetyRow')) $('#safetyRow').addEventListener('click', () => { renderSafety(); $('#safetyModal').classList.add('show'); });
  if ($('#safetyInvite')) $('#safetyInvite').addEventListener('click', () => {
    $('#safetyModal').classList.remove('show');
    const invite = $('#fcInviteBtn'); if (invite) invite.click();   // 走健康圈同一顆：沒登入、圈滿了都由它處理
  });
  // 2026-12-23：主機真的存好了才說「記好了」。以前先說好再送，沒存到也不會知道——名單只在這支手機上，有事時誰都不會收到通知。
  if ($('#safetySave')) $('#safetySave').addEventListener('click', async () => {
    const btn = $('#safetySave');
    if (btn.disabled) return;
    const sel = _safetyDraft || loadSafety();
    const nameList = ids => ids.map(safetyContactName).filter(Boolean).join(muneaListSeparator());
    let notReady = [];
    if (isLoggedIn()) {
      btn.disabled = true;
      let data = null;
      try { data = await brainPost('/safety-contacts', { action: 'save', familyGroupId: famGroupId(), personId: muneaCloudPersonId(), contactPersonIds: sel }); } catch (e) {}
      btn.disabled = false;
      if (!data || !data.ok) { toast(muneaT('safety.contactsSaveFailed', '名單還沒存好，請確認網路後再按一次')); return; }
      adoptServerSafety(data);
      if (data.readiness) _safetyReadiness = data.readiness;
      notReady = loadSafety().filter(pid => _safetyReadiness[pid] === false);
    } else storeSafety(sel);
    _safetyTouched = false;
    $('#safetyModal').classList.remove('show');
    const saved = loadSafety();
    if (!saved.length) toast(muneaT('safety.contactsNoneToast', '還沒選聯絡人，等你想好再設定就好'));
    else if (notReady.length) toast(muneaT('safety.contactsSavedNotReadyToast', '名單記好了。{names}的手機還沒開通知，請他打開沐寧、允許通知才收得到。', { names: nameList(notReady) }));
    else toast(muneaT('safety.contactsSavedToast', '名單記好了：{names}。', { names: nameList(saved) }));
  });
  if ($('#safetyModal')) $('#safetyModal').addEventListener('click', e => { if (e.target === $('#safetyModal')) $('#safetyModal').classList.remove('show'); });
  updateSafetyCount();
  // 想聊的話題：設定入口＋第一次開聊前輕問一次（可跳過、只問一次）
  let _intSel = loadInterests();
  let _intFromCall = false;
  function renderInterestPicks() {
    const box = $('#interestPicks');
    if (box) box.innerHTML = INTEREST_TOPICS.map(t => '<button type="button" class="topic-chip' + (_intSel.includes(t) ? ' on' : '') + '" data-t="' + t + '">' + interestTopicLabel(t) + '</button>').join('');
    const now = $('#interestsNow');
    if (now) now.innerHTML = _intSel.length ? ('<b>' + muneaT('interests.pickedCount', '已挑 {count} 個', { count: _intSel.length }) + '</b> ›') : '›';
  }
  window.__muneaOpenInterests = function (fromCall) {
    _intSel = loadInterests(); _intFromCall = !!fromCall;
    renderInterestPicks();
    // 2026-11-17：樣式表把這顆連結預設成不顯示，這裡以前寫空字串＝交還樣式表＝永遠看不到。
    // 要它出現就得明講 block。（iPhone 模擬器實跑抓到：按通話跳出這頁，卻沒有「先跳過」可按。）
    const skip = $('#interestsSkip'); if (skip) skip.style.display = fromCall ? 'block' : 'none';
    // 「只問這一次」要在問的當下就記：按叉叉、往下拉、點旁邊關掉都不會經過 closeInterests，
    // 以前沒記到，下一次按通話又跳出來、怎麼關都打不出去。
    if (fromCall) { try { localStorage.setItem('munea.interestsAsked', '1'); } catch (e2) {} }
    $('#interestsModal').classList.add('show');
  };
  function closeInterests(startAfter) {
    $('#interestsModal').classList.remove('show');
    try { localStorage.setItem('munea.interestsAsked', '1'); } catch (e2) {}
    const goCall = startAfter && _intFromCall;
    _intFromCall = false;
    if (goCall) connectCall();
  }
  if ($('#interestPicks')) $('#interestPicks').addEventListener('click', e => {
    const b = e.target.closest('.topic-chip'); if (!b) return;
    const t = b.dataset.t;
    if (_intSel.includes(t)) _intSel = _intSel.filter(x => x !== t);
    else { if (_intSel.length >= 5) { toast(muneaT('interests.maxFiveHint', "挑 5 個以內就好，聊得才深")); return; } _intSel.push(t); }
    b.classList.toggle('on', _intSel.includes(t));
  });
  if ($('#interestsRow')) $('#interestsRow').addEventListener('click', () => window.__muneaOpenInterests(false));
  // ===== 意見與建議（回報問題/功能建議/稱讚/NPS）→ 引擎收件箱＋Slack 叮一聲 =====
  let _fbType = 'bug', _fbNps = null;
  function renderNps() {
    // 拉桿 Bar 條打分（Edward 7/9：不要 11 顆按鈕）：拉或點都行、上方大字即時顯示
    const s = $('#npsSlider'); if (!s || s.dataset.built) return; s.dataset.built = '1';
    const WORDS = [
      muneaT('feedback.npsVeryUnlikely', 'Very unlikely'),
      muneaT('feedback.npsUnlikely', 'Unlikely'),
      muneaT('feedback.npsUnlikely', 'Unlikely'),
      muneaT('feedback.npsNeutral', 'Neutral'),
      muneaT('feedback.npsNeutral', 'Neutral'),
      muneaT('feedback.npsNeutral', 'Neutral'),
      muneaT('feedback.npsSomewhatLikely', 'Somewhat likely'),
      muneaT('feedback.npsLikely', 'Likely'),
      muneaT('feedback.npsLikely', 'Likely'),
      muneaT('feedback.npsVeryLikely', 'Very likely'),
      muneaT('feedback.npsVeryLikely', 'Very likely'),
    ];
    const paint = () => {
      const v = +s.value;
      s.style.setProperty('--fill', (v * 10) + '%');
      if ($('#npsVal')) $('#npsVal').textContent = String(v);
      if ($('#npsWord')) $('#npsWord').textContent = WORDS[v] || '';
    };
    const pick = () => { _fbNps = +s.value; paint(); };
    s.addEventListener('input', pick);
    s.addEventListener('change', pick);
  }
  function fbApplyType() {
    if ($('#fbNpsWrap')) $('#fbNpsWrap').style.display = _fbType === 'nps' ? '' : 'none';
    const lbl = $('#fbTextLabel'), txt = $('#fbText');
    const feedbackCopy = {
      bug: ['feedback.promptBug', 'What happened? Details help us fix it faster.', 'feedback.placeholderBug', 'For example: The conversation went silent halfway through.'],
      idea: ['feedback.promptIdea', 'What would you like Munea to add?', 'feedback.placeholderIdea', 'For example: Help me record blood sugar or support another language.'],
      praise: ['feedback.promptPraise', 'What did you appreciate?', 'feedback.placeholderPraise', 'For example: My companion remembered an important family event.'],
      nps: ['feedback.promptNps', 'Why did you choose this score? (Optional)', 'feedback.placeholderNps', 'Tell us what shaped your score.'],
    }[_fbType];
    if (lbl) lbl.textContent = muneaT(feedbackCopy[0], feedbackCopy[1]);
    if (txt) txt.placeholder = muneaT(feedbackCopy[2], feedbackCopy[3]);
    renderNps();
  }
  // 意見回饋附圖（7/9 Edward：文字說不清時附截圖）：選圖→縮到最長邊 1200px、壓成 JPEG→data URL 預覽
  let _fbImage = null;
  function fbClearPhoto() {
    _fbImage = null;
    const inp = $('#fbPhotoInput'); if (inp) inp.value = '';
    const pv = $('#fbPhotoPreview'); if (pv) pv.style.display = 'none';
    const add = $('#fbPhotoAdd'); if (add) add.style.display = '';
  }
  if ($('#fbPhotoAdd')) $('#fbPhotoAdd').addEventListener('click', () => $('#fbPhotoInput') && $('#fbPhotoInput').click());
  if ($('#fbPhotoRemove')) $('#fbPhotoRemove').addEventListener('click', fbClearPhoto);
  if ($('#fbPhotoInput')) $('#fbPhotoInput').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0]; if (!file) return;
    const rd = new FileReader();
    rd.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 1200, scale = Math.min(1, max / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        cv.getContext('2d').drawImage(img, 0, 0, w, h);
        _fbImage = cv.toDataURL('image/jpeg', 0.7);   // 壓過通常 <150KB
        const el = $('#fbPhotoImg'); if (el) el.src = _fbImage;
        const pv = $('#fbPhotoPreview'); if (pv) pv.style.display = '';
        const add = $('#fbPhotoAdd'); if (add) add.style.display = 'none';
      };
      img.onerror = () => toast(muneaT('feedback.photoUnreadable', '這張圖讀不了，換一張試試'));
      img.src = rd.result;
    };
    rd.readAsDataURL(file);
  });
  if ($('#feedbackModal')) $('#feedbackModal').addEventListener('click', e => { if (e.target === $('#feedbackModal')) $('#feedbackModal').classList.remove('show'); });   // 點外面＝關閉，跟其他設定單一樣；打到一半的字留著
  if ($('#feedbackRow')) $('#feedbackRow').addEventListener('click', () => { fbApplyType(); fbClearPhoto(); $('#feedbackModal').classList.add('show'); });
  if ($('#fbTypes')) $('#fbTypes').addEventListener('click', e => {
    const b = e.target.closest('.topic-chip'); if (!b) return;
    _fbType = b.dataset.t;
    $('#fbTypes').querySelectorAll('.topic-chip').forEach(x => x.classList.toggle('on', x === b));
    fbApplyType();
  });
  if ($('#fbSend')) $('#fbSend').addEventListener('click', async () => {
    const sendBtn = $('#fbSend');
    if (sendBtn.disabled) return;
    const text = ($('#fbText') && $('#fbText').value.trim()) || '';
    if (_fbType === 'nps' && _fbNps === null) { toast(muneaT('feedback.pickScoreFirst', "先拉一下分數條，選個 0～10 的分數")); return; }
    if (_fbType !== 'nps' && !text) { toast(muneaT('feedback.needText', '說一句就好，我們想聽')); return; }
    const cat = _fbType === 'bug' ? '其他' : '';   // 不再問「是哪一區的問題」（2026-12-29 減法；主機這一欄本來就不是必填），後台看內文就分得出來
    const body = { type: _fbType, category: cat, text: text, score: _fbNps, appVersion: (window.MuneaVersion && window.MuneaVersion.current) || '', plan: (window.MMPLAN && window.MMPLAN.get()) || '' };
    if (_fbImage) body.image = _fbImage;   // 選填附圖（已壓縮）
    // 主機真的收下才說收到；沒送出去就把字和圖留著，讓他等一下再按一次（2026-12-24）
    setBtnBusy(sendBtn, muneaT('common.sending', '傳送中…'));
    const sent = await brainPost('/feedback', body);
    clearBtnBusy(sendBtn);
    if (!(sent && sent.ok)) {
      toast(feedbackNotSentText());
      return;
    }
    trackProductEvent('feedback_submitted', { type: body.type, category: cat, score: body.score, hasImage: !!body.image });
    $('#feedbackModal').classList.remove('show');
    if ($('#fbText')) $('#fbText').value = ''; _fbNps = null; fbClearPhoto(); const r = $('#npsRow'); if (r) r.querySelectorAll('.nps-btn').forEach(x => x.classList.remove('on'));
    toast(body.type === 'praise' ? muneaT('feedback.thanksPraise', '收到了，{companion}會很開心！', { companion: cname() }) : muneaT('feedback.thanksGeneric', '收到了，謝謝你——我們會認真看'));
  });

  // ===== App Store 評分彈窗：只在開心時刻、每版最多一次、負面情境絕不跳 =====
  // 原生視窗＝ StorePlugin.requestReview（ios/App/App/StorePlugin.swift），下面這行把它接成 __muneaRequestReview。
  // 網頁預覽沒有原生外掛 → 接不上，時機閘會自己跳過（見下方 native_unavailable 那道）。
  if (window.MuneaStore && typeof window.MuneaStore.requestReview === 'function' && window.MuneaStore.available()) {
    window.__muneaRequestReview = function () { return window.MuneaStore.requestReview(); };
  }
  // 問過就不再問——這是一輩子一次的章，不是「每版一次」。
  // 2026-08-10 Edward：「評分那個彈窗不要一直跳！用戶不想填跳過了就不要再出現。」
  // 舊版蓋的章是 munea.reviewAsked.<版號>，所以每出一版就重新問一次；他測版本測得勤，
  // 感覺就是一直跳。而且蘋果那個視窗**不會回報使用者按了什麼**——我們無從分辨
  // 「給了五顆星」還是「滑掉不想理」，那就一律當成不想再被打擾。
  const REVIEW_ASKED_KEY = 'munea.reviewAsked.forever';
  function reviewAlreadyAsked() {
    try {
      if (localStorage.getItem(REVIEW_ASKED_KEY)) return true;
      // 已經被舊規矩問過的人，不要因為換了新規矩又被問一次。
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.indexOf('munea.reviewAsked.') === 0) {
          localStorage.setItem(REVIEW_ASKED_KEY, '1');
          return true;
        }
      }
    } catch (e) {}
    return false;
  }
  window.__muneaMaybeAskReview = function (moment) {
    try {
      if (reviewAlreadyAsked()) return;                                          // 一輩子最多一次
      if (localStorage.getItem('munea.reviewCoolOff') === '1') return;            // 負面情境冷卻（斷線/錯誤後設）
      const chats = +(localStorage.getItem('munea.stat.chatsCompleted') || 0);
      const okMoment = (moment === 'chat_completed' && chats >= 3) || moment === 'activity_done';
      if (!okMoment) return;
      // 原生沒接上就直接退場、不蓋「問過了」的章——否則補好原生也叫不動已裝機的人（2026-07-29 修）
      if (typeof window.__muneaRequestReview !== 'function') {
        trackProductEvent('review_prompt_skipped', { moment: moment, reason: 'native_unavailable' });
        return;
      }
      localStorage.setItem(REVIEW_ASKED_KEY, '1');
      trackProductEvent('review_prompt_shown', { moment: moment });
      window.__muneaRequestReview();
    } catch (e) {}
  };
  if ($('#interestsSave')) $('#interestsSave').addEventListener('click', () => {
    saveInterests(_intSel);
    trackProductEvent('interests_saved', { count: _intSel.length });
    renderInterestPicks();
    toast(_intSel.length ? muneaT('interests.savedToast', '記下了，這些話題我會多幫你留意新鮮事') : muneaT('interests.skippedToast', '好，不挑也行，想聊什麼直接說'));
    closeInterests(true);
  });
  if ($('#interestsSkip')) $('#interestsSkip').addEventListener('click', () => closeInterests(true));
  if ($('#interestsModal')) $('#interestsModal').addEventListener('click', e => { if (e.target === $('#interestsModal')) closeInterests(false); });
  renderInterestPicks();
  // 彈窗通用 X（右上角）：掛 .mx-close 的按鈕一律關掉自己所在的視窗（7/8 Edward 巡檢後補齊）
  document.querySelectorAll('.mx-close').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    const mk = b.closest('.modal-mask');
    if (mk) mk.classList.remove('show');
  }));
  if ($('#termsRow')) $('#termsRow').addEventListener('click', () => openInAppReader('terms'));
  if ($('#privacyPolicyRow')) $('#privacyPolicyRow').addEventListener('click', () => openInAppReader('privacy'));
  if ($('#versionRow')) $('#versionRow').addEventListener('click', openVersionSheet);
  if ($('#verClose')) $('#verClose').addEventListener('click', () => $('#versionSheet').classList.remove('show'));
  if ($('#versionSheet')) $('#versionSheet').addEventListener('click', e => { if (e.target === $('#versionSheet')) $('#versionSheet').classList.remove('show'); });
  applyAppVersion();
  // 設定頁「就診摘要」：點了就打開，外層不顯示天數（Edward 2026-07-28）。
  // 天數在摘要裡面用 7／14／30／60 四顆膠囊選——外層再標一次是重複資訊。
  if ($('#visitSummaryRow')) $('#visitSummaryRow').addEventListener('click', () => {
    if (typeof openVisitSummary === 'function') openVisitSummary('settings');
  });
  if ($('#privacyRow')) $('#privacyRow').addEventListener('click', () => $('#dataModal').classList.add('show'));
  if ($('#dataClose')) $('#dataClose').addEventListener('click', () => $('#dataModal').classList.remove('show'));
  if ($('#dataModal')) $('#dataModal').addEventListener('click', e => { if (e.target === $('#dataModal')) $('#dataModal').classList.remove('show'); });
  // iPhone 只准在「剛按下」的幾秒內開分享視窗；整理資料要等主機，網路慢就會開不起來。
  // 開不起來時先留著這份（只在記憶體、只給同一個帳號、兩分鐘），再按一次就直接開，不用重頭等。
  let readyExport = null;
  if ($('#dataExportBtn')) $('#dataExportBtn').addEventListener('click', async () => {
    const b = $('#dataExportBtn');
    if (authState().status !== 'signed-in') { toast(muneaT('profile.exportLoginFirst', "請先登入，才能安全匯出只屬於你的資料")); return; }
    const owner = authState().userId;
    let result = readyExport && readyExport.owner === owner && Date.now() - readyExport.at < 120000 ? readyExport.result : null;
    readyExport = null;
    if (!result) {
      setBtnBusy(b, muneaT('profile.exportPreparing', '正在整理資料'));
      result = await brainPost('/privacy-export', { action: 'request' });
      clearBtnBusy(b, muneaT('report.exportButton', '下載一份'));
    }
    if (!(result && result.ok && result.status === 'completed' && result.exportPackage)) {
      toast(muneaT('profile.exportFailedToast', "資料副本沒有建立，請確認登入與網路後再試一次"));
      return;
    }
    const filename = result.filename || 'munea-personal-data.json';
    const json = JSON.stringify(result.exportPackage, null, 2);
    const file = new File([json], filename, { type: 'application/json' });
    const saver = muneaSaveFilePlugin();
    try {
      if (saver) {
        // 安卓的網頁元件沒有下載：以前這裡會說「整理好了」但檔案沒出來。使用者按返回不選位置＝沒存，就不說好了。
        const r = await saver.save({ filename, mimeType: 'application/json', text: json });
        if (!(r && r.saved)) return;
      } else if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: muneaT('profile.exportShareTitle', '沐寧個人資料副本'), files: [file] });
      } else {
        const url = URL.createObjectURL(file);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
      toast(muneaT('profile.exportReadyToast', '你的資料已經整理好了；健康紀錄和吃藥清單目前不含在內'));
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      readyExport = { owner, at: Date.now(), result };
      toast(muneaT('profile.exportShareIncomplete', "資料已建立，但分享視窗沒有完成；可以再按一次"));
    }
  });
  if ($('#dataDeleteBtn')) $('#dataDeleteBtn').addEventListener('click', () => {
    const b = $('#dataDeleteBtn');
    const signedIn = authState().status === 'signed-in';
    if (b.dataset.arm !== '1') {
      b.dataset.arm = '1';
      b.textContent = signedIn ? muneaT('data.confirmDeleteAccount', '再按一次就刪除帳號，救不回來') : muneaT('data.confirmDeleteLocal', '再按一次：清除這台裝置的資料');
      setTimeout(() => { b.dataset.arm = ''; b.textContent = muneaT('data.delete', '刪除帳號和資料'); }, 6000);
      return;
    }
    b.dataset.arm = ''; b.textContent = muneaT('data.delete', '刪除帳號和資料');
    (async () => {
      b.disabled = true;
      b.textContent = signedIn ? muneaT('data.deletingAccount', '正在永久刪除') : muneaT('data.clearingLocal', '正在清除');
      let deletion = null;
      if (signedIn) {
        deletion = await brainPost('/account-deletion', { action: 'request', reason: 'user_requested_in_app' });
        if (!(deletion && deletion.ok && deletion.accountDeleted)) {
          b.disabled = false;
          b.textContent = muneaT('data.delete', '刪除帳號和資料');
          toast(muneaT('profile.deleteFailedToast', "帳號與雲端資料尚未刪除，請確認網路後再試一次"));
          return;
        }
        if (typeof signOutAuth === 'function') { try { await signOutAuth(); } catch (e) {} }
      }
      try {
        const ks = [];
        for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf('munea.') === 0) ks.push(k); }
        ks.forEach(k => localStorage.removeItem(k));
      } catch (e) {}
      $('#dataModal').classList.remove('show');
      if (!signedIn) toast(muneaT('profile.localDataCleared', "這台裝置上的沐寧資料已清除"));
      else if (deletion.authUserDeleted) toast(muneaT('profile.accountDeletedToast', "帳號和你帳號裡的資料已刪除；Apple 訂閱要另外取消"));
      else toast(muneaT('profile.cloudDeletedToast', "雲端資料已刪除，登入帳號移除正在完成；Apple 訂閱需另行取消"));
      setTimeout(() => { location.reload(); }, 1200);
    })();
  });
  const authTermsLink = document.querySelector('.auth-terms a');
  if (authTermsLink) authTermsLink.addEventListener('click', e => { e.preventDefault(); closeAuthSheet(); openLegal('terms'); });
  if ($('#historyEntry')) $('#historyEntry').addEventListener('click', () => { rcInit(); $('#historyModal').classList.add('show'); });
  if ($('#histSeg')) $('#histSeg').addEventListener('click', e => {
    const b = e.target.closest('.seg-btn');
    if (!b) return;
    $('#histSeg').querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('on', x === b));
    $('#histMonths').style.display = b.dataset.v === 'months' ? '' : 'none';
    $('#histRange').style.display = b.dataset.v === 'range' ? '' : 'none';
  });
  // 自選日期範圍（一年內）
  let rcYear = 0, rcMonth = 0, rcStart = null, rcEnd = null;
  function rcInit() {
    const now = new Date();
    rcYear = now.getFullYear(); rcMonth = now.getMonth();
    rcStart = null; rcEnd = null;
    if ($('#rcResult')) { $('#rcResult').style.display = 'none'; }
    if ($('#rcHint')) $('#rcHint').textContent = muneaT('visit.rangePickHint', '點開始那天，再點結束那天');
    renderRangeCal();
  }
  function renderRangeCal() {
    const grid = $('#rcGrid');
    if (!grid) return;
    if ($('#rcTitle')) $('#rcTitle').textContent = (muneaLocale() || 'zh-TW').startsWith('zh')
      ? muneaT('history.monthTitle', '{year} 年 {month} 月', { year: rcYear, month: rcMonth + 1 })
      : new Intl.DateTimeFormat(muneaLocale(), { year: 'numeric', month: 'long' }).format(new Date(rcYear, rcMonth, 1));
    const startPad = (new Date(rcYear, rcMonth, 1).getDay() + 6) % 7;
    const daysInM = new Date(rcYear, rcMonth + 1, 0).getDate();
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const minDate = new Date(today); minDate.setFullYear(minDate.getFullYear() - 1);
    let html = '';
    for (let i = 0; i < startPad; i++) html += '<span class="rc-cell pad"></span>';
    for (let d = 1; d <= daysInM; d++) {
      const dt = new Date(rcYear, rcMonth, d);
      const iso = isoOf(dt);
      let cls = 'rc-cell';
      if (dt > today || dt < minDate) cls += ' off';
      if (rcStart && iso === rcStart) cls += ' sel';
      if (rcEnd && iso === rcEnd) cls += ' sel';
      if (rcStart && rcEnd && iso > rcStart && iso < rcEnd) cls += ' in';
      html += '<span class="' + cls + '" data-iso="' + iso + '">' + d + '</span>';
    }
    grid.innerHTML = html;
  }
  function rcShowResult() {
    const a = new Date(rcStart + 'T00:00'), b2 = new Date(rcEnd + 'T00:00');
    const days = Math.round((b2 - a) / 86400000) + 1;
    const med = Math.max(1, Math.round(days * 0.86));
    const act = Math.max(1, Math.round(days * 0.55));
    const box = $('#rcResult');
    box.innerHTML = '<div class="rpt-row"><span class="rpt-k">' + muneaT('report.periodLabel', '期間') + '</span><div><b>' + muneaT('report.periodRange', '{from} 到 {to}', { from: fmtDay(a), to: fmtDay(b2) }) + '</b><span>' + muneaT('report.periodDaysDemo', '共 {days} 天（示範數據）', { days }) + '</span></div></div>' +
      '<div class="rpt-row"><span class="rpt-k">' + muneaT('report.kMed', '用藥') + '</span><div><b>' + muneaT('report.medOnTime', '準時 {met} / {days} 天', { met: med, days }) + '</b></div></div>' +
      '<div class="rpt-row"><span class="rpt-k">' + muneaT('report.kActivity', '活動') + '</span><div><b>' + muneaT('report.actMet', '達標 {days} 天', { days: act }) + '</b></div></div>' +
      '<div class="rpt-row"><span class="rpt-k">' + muneaT('report.kSleep', '睡眠') + '</span><div><b>' + muneaT('report.sleepAvgDemo', '平均 7.2 小時') + '</b></div></div>';
    box.style.display = '';
    if ($('#rcHint')) $('#rcHint').textContent = muneaT('report.pickAnotherStart', '要看別段，再點一次新的開始日');
  }
  if ($('#rcGrid')) $('#rcGrid').addEventListener('click', e => {
    const cell = e.target.closest('.rc-cell');
    if (!cell || cell.classList.contains('off') || cell.classList.contains('pad')) return;
    const iso = cell.dataset.iso;
    if (!rcStart || (rcStart && rcEnd)) { rcStart = iso; rcEnd = null; if ($('#rcResult')) $('#rcResult').style.display = 'none'; if ($('#rcHint')) $('#rcHint').textContent = muneaT('report.pickEndDay', '再點結束那天'); }
    else if (iso < rcStart) { rcStart = iso; if ($('#rcHint')) $('#rcHint').textContent = muneaT('report.pickEndDay', '再點結束那天'); }
    else { rcEnd = iso; rcShowResult(); }
    renderRangeCal();
  });
  if ($('#rcPrev')) $('#rcPrev').addEventListener('click', () => {
    const min = new Date(); min.setFullYear(min.getFullYear() - 1);
    if (new Date(rcYear, rcMonth - 1, 28) < min) { toast(muneaT('report.retentionLimitToast', '只能往回看一年內的紀錄')); return; }
    rcMonth--; if (rcMonth < 0) { rcMonth = 11; rcYear--; }
    renderRangeCal();
  });
  if ($('#rcNext')) $('#rcNext').addEventListener('click', () => {
    const now = new Date();
    if (rcYear === now.getFullYear() && rcMonth === now.getMonth()) { toast(muneaT('report.alreadyThisMonth', "已經是這個月了")); return; }
    rcMonth++; if (rcMonth > 11) { rcMonth = 0; rcYear++; }
    renderRangeCal();
  });
  if ($('#historyClose')) $('#historyClose').addEventListener('click', () => $('#historyModal').classList.remove('show'));
  if ($('#historyModal')) $('#historyModal').addEventListener('click', e => {
    if (e.target === $('#historyModal')) { $('#historyModal').classList.remove('show'); return; }
    const row = e.target.closest('.hist-row');
    if (row) toast(row.classList.contains('dim') ? muneaT('demo.history.demoRowToast', '正式版點開就是當月整理，示範先看 6 月這行') : muneaT('demo.history.juneReadyToast', '6 月整理好了，完整月報之後接引擎'));
  });

  // B1 提醒排程：app 開著就到點響（打包後升級推播）
  const SLOT_MIN = { '早餐後': ['b', 30], '午餐後': ['l', 30], '晚餐後': ['d', 30], '睡前': ['s', -30] };
  function slotDueMinutes(slot) {
    if (/^\d\d:\d\d$/.test(slot)) return Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3));   // 自己選的時間
    const m = SLOT_MIN[slot];
    if (!m) return null;
    const rt = loadRoutine();
    const [h2, mi] = (rt[m[0]] || '08:00').split(':').map(Number);
    return h2 * 60 + mi + m[1];
  }
  function todayKey() { const n = new Date(); return 'munea.medDone.' + isoOf(n); }
  let medSnoozeUntil = 0, medShowing = null;   // medShowing.keys＝這一次要一起打勾的藥
  let medHeldFrom = null, medCatchUp = null;   // 通話中先不跳：壓著的是幾分以後該吃的；掛斷後補跳到幾分（都是當天第幾分鐘）
  function fireMedReminder(med) {
    medShowing = med;
    renderCompanionGreeting();   // 後面那張卡也一起換成「吃了嗎」：按叉叉或「等一下」關掉之後，卡片上就按得到
    renderMedicationReminderCopy(med);
    $('#medRemindModal').classList.remove('done');
    $('#medRemindModal').classList.add('show');
    // 她要說的話就寫在對話框裡。以前還會再跳一條一樣的提示，正好蓋住「我吃過了」那顆鍵（2026-12-20 拿掉）
  }
  function checkDueMeds() {
    // 按叉叉關掉＝先不管：10 分鐘後再提醒一次。以前關掉之後，這次開 App 期間就再也不會響（2026-12-20 查到）
    if (medShowing && !$('#medRemindModal').classList.contains('show')) { medShowing = null; medSnoozeUntil = Math.max(medSnoozeUntil, Date.now() + 10 * 60 * 1000); }
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    // 正在通話就先不跳：這張卡會蓋住整個通話畫面、連掛斷都按不到（2026-12-21 查到）。
    // 通話中該響過的，掛斷後補跳，跟平常一樣給 20 分鐘；她在電話裡已經替他打勾的就不跳。
    const day = now.toDateString();
    if (medCatchUp && (medCatchUp.day !== day || nowMin > medCatchUp.until)) medCatchUp = null;
    if (['dialing', 'call'].includes(chatPhase())) { if (medHeldFrom === null) medHeldFrom = medCatchUp ? medCatchUp.from : nowMin - 20; return; }
    if (Date.now() < medSnoozeUntil || medShowing) return;
    if (medHeldFrom !== null) { medCatchUp = nowMin >= medHeldFrom ? { day, from: medHeldFrom, until: nowMin + 20 } : null; medHeldFrom = null; }
    let done = {};
    try { done = JSON.parse(localStorage.getItem(todayKey())) || {}; } catch (e) {}
    // 同一餐有好幾種藥就一起提醒，不要吃一種跳一次
    const own = [...new Set(loadMeds().map(med => String(med.time)))].filter(slot => /^\d\d:\d\d$/.test(slot)).sort();
    for (const slot of PILL_SLOT_ORDER.concat(own)) {
      const due = slotDueMinutes(slot);
      if (due === null || nowMin < due || (nowMin > due + 20 && !(medCatchUp && due >= medCatchUp.from))) continue;
      const today = window.MuneaMedication ? window.MuneaMedication.slotsFor(loadMeds(), careDayKey(now)).filter(dose => dose.slot === slot).map(dose => dose.medicationName) : null;   // 療程結束的不再跳
      const meds = loadMeds().filter(med => String(med.time).split('、').map(x => x.trim()).includes(slot) && !done[slot + '|' + med.name] && (!today || today.includes(med.name)));
      if (!meds.length) continue;
      fireMedReminder({
        name: meds.map(med => muneaSafeDisplayText(med.name, '')).filter(Boolean).join(muneaListSeparator()),
        photo: meds.length === 1 ? meds[0].photo : '', time: slot, keys: meds.map(med => slot + '|' + med.name),
      });
      return;
    }
  }
  // 「10 分鐘後再提醒」是答應他的事：不管多晚按，時間到都要再響（以前過了原本的 20 分鐘就不響了，2026-12-21）
  function snoozeMedReminder() {
    const now = new Date(), nowMin = now.getHours() * 60 + now.getMinutes();
    const due = medShowing ? slotDueMinutes(medShowing.time) : null;
    if (due !== null && due <= nowMin) medCatchUp = { day: now.toDateString(), from: medCatchUp ? Math.min(medCatchUp.from, due) : due, until: nowMin + 20 };
    medSnoozeUntil = Date.now() + 10 * 60 * 1000;
    medShowing = null;
    $('#medRemindModal').classList.remove('show');
  }
  window.__fireMedNow = () => { const m = loadMeds()[0]; if (m) fireMedReminder({ ...m, time: String(m.time).split('、')[0], keys: ['test|' + m.name] }); };
  if ($('#medTaken')) $('#medTaken').addEventListener('click', () => {
    if (!medShowing || $('#medRemindModal').classList.contains('done')) { if (!medShowing) $('#medRemindModal').classList.remove('show'); return; }
    if (window.MuneaMedication) {
      markDosesTaken(medShowing.keys);
    } else {
      let done = {};
      try { done = JSON.parse(localStorage.getItem(todayKey())) || {}; } catch (e) {}
      (medShowing.keys || []).forEach(key => { done[key] = true; });
      try { localStorage.setItem(todayKey(), JSON.stringify(done)); } catch (e) {}
      pushFamilyFeed(muneaT(
        'medicationReminder.familyFeedTaken',
        '{person}的{slot}藥已服用，{companion}已記錄。',
        {
          person: '<b>' + muneaEscapeHtml(myFeedName()) + '</b>',
          slot: localizedMedicationSlot(medShowing.time),
          companion: cname(),
        },
      ));
      trackProductEvent('routine_reminder_completed', { reminderType: 'medication' });
    }
    // 在原地回一句「記下了」、藥丸圖換成打勾，停一下再收起來
    const mask = $('#medRemindModal');
    if ($('#medDueSay')) $('#medDueSay').textContent = muneaT('medicationReminder.takenToast', '好，記下了。');
    mask.classList.add('done');
    setTimeout(() => { medShowing = null; mask.classList.remove('show', 'done'); showDoseOnHome(_homeTaken ? 'taken' : ''); }, 1400);
  });
  if ($('#medSnooze')) $('#medSnooze').addEventListener('click', () => {
    snoozeMedReminder();
    toast(muneaT(
      'medicationReminder.snoozedToast',
      '好，{minutes} 分鐘後再提醒你。',
      { minutes: new Intl.NumberFormat(muneaLocale()).format(10) },
    ));
  });
  setInterval(checkDueMeds, 30000);
  setTimeout(checkDueMeds, 1500);

  // 機智問答（示範題庫；正式版由寧寧出題、語音作答）
  const QUIZ_BANK = [
    { q: muneaT('quiz.q1', '一般建議大人每天走多少步，比較有活力？'), opts: [muneaT('quiz.q1o1', '500 步'), muneaT('quiz.q1o2', '2,000 步'), muneaT('quiz.q1o3', '7,000 步左右'), muneaT('quiz.q1o4', '50,000 步')], a: 2 },
    { q: muneaT('quiz.q2', '下面哪一個是台灣的傳統節日？'), opts: [muneaT('quiz.q2o1', '感恩節'), muneaT('quiz.q2o2', '端午節'), muneaT('quiz.q2o3', '萬聖節'), muneaT('quiz.q2o4', '復活節')], a: 1 },
    { q: muneaT('quiz.q3', '睡前做哪件事，通常比較好睡？'), opts: [muneaT('quiz.q3o1', '喝濃茶'), muneaT('quiz.q3o2', '滑手機'), muneaT('quiz.q3o3', '聽輕音樂'), muneaT('quiz.q3o4', '吃宵夜')], a: 2 },
    { q: muneaT('quiz.q4', '「一暝大一寸」說的是誰？'), opts: [muneaT('quiz.q4o1', '小嬰兒'), muneaT('quiz.q4o2', '大樹'), muneaT('quiz.q4o3', '月亮'), muneaT('quiz.q4o4', '麵團')], a: 0 },
    { q: muneaT('quiz.q5', '夏天出門，哪件事最重要？'), opts: [muneaT('quiz.q5o1', '多喝水'), muneaT('quiz.q5o2', '穿厚外套'), muneaT('quiz.q5o3', '戴毛帽'), muneaT('quiz.q5o4', '正中午曬太陽')], a: 0 },
    { q: muneaT('quiz.q6', '台灣哪個節日要吃湯圓？'), opts: [muneaT('quiz.q6o1', '冬至'), muneaT('quiz.q6o2', '端午節'), muneaT('quiz.q6o3', '中秋節'), muneaT('quiz.q6o4', '清明節')], a: 0 },
    { q: muneaT('quiz.q7', '晚上走路，穿什麼顏色比較安全？'), opts: [muneaT('quiz.q7o1', '亮色或反光'), muneaT('quiz.q7o2', '全黑'), muneaT('quiz.q7o3', '深藍'), muneaT('quiz.q7o4', '深咖啡')], a: 0 },
    { q: muneaT('quiz.q8', '「呷緊弄破碗」是什麼意思？'), opts: [muneaT('quiz.q8o1', '欲速則不達'), muneaT('quiz.q8o2', '吃飯要快'), muneaT('quiz.q8o3', '碗要買厚的'), muneaT('quiz.q8o4', '肚子餓了')], a: 0 },
    { q: muneaT('quiz.q9', '綠燈行，紅燈要怎樣？'), opts: [muneaT('quiz.q9o1', '停'), muneaT('quiz.q9o2', '衝'), muneaT('quiz.q9o3', '倒退'), muneaT('quiz.q9o4', '按喇叭')], a: 0 },
    { q: muneaT('quiz.q10', '台灣夏天最有名的水果是？'), opts: [muneaT('quiz.q10o1', '芒果'), muneaT('quiz.q10o2', '蘋果'), muneaT('quiz.q10o3', '水梨'), muneaT('quiz.q10o4', '柿子')], a: 0 },
    { q: muneaT('quiz.q11', '喝茶說的「回甘」是指？'), opts: [muneaT('quiz.q11o1', '喝完嘴裡回甜'), muneaT('quiz.q11o2', '茶很苦'), muneaT('quiz.q11o3', '茶涼了'), muneaT('quiz.q11o4', '要再泡一次')], a: 0 },
    { q: muneaT('quiz.q12', '中秋節大家常一起做什麼？'), opts: [muneaT('quiz.q12o1', '烤肉賞月'), muneaT('quiz.q12o2', '包粽子'), muneaT('quiz.q12o3', '掃墓'), muneaT('quiz.q12o4', '提燈籠')], a: 0 },
    { q: muneaT('quiz.q13', '台語「呷飽未」是什麼意思？'), opts: [muneaT('quiz.q13o1', '吃飽了嗎'), muneaT('quiz.q13o2', '睡飽了嗎'), muneaT('quiz.q13o3', '要出門嗎'), muneaT('quiz.q13o4', '天氣好嗎')], a: 0 },
    { q: muneaT('quiz.q14', '散步選什麼時段比較舒服？'), opts: [muneaT('quiz.q14o1', '清晨或傍晚'), muneaT('quiz.q14o2', '正中午'), muneaT('quiz.q14o3', '半夜'), muneaT('quiz.q14o4', '颱風天')], a: 0 },
    { q: muneaT('quiz.q15', '睡前喝哪一種，比較不好睡？'), opts: [muneaT('quiz.q15o1', '濃咖啡'), muneaT('quiz.q15o2', '溫開水'), muneaT('quiz.q15o3', '溫牛奶'), muneaT('quiz.q15o4', '無咖啡因花茶')], a: 0 },
    { q: muneaT('quiz.q16', '元宵節會做什麼？'), opts: [muneaT('quiz.q16o1', '提燈籠吃元宵'), muneaT('quiz.q16o2', '烤肉'), muneaT('quiz.q16o3', '立蛋'), muneaT('quiz.q16o4', '吃月餅')], a: 0 },
    { q: muneaT('quiz.q17', '「家和萬事」下一個字是？'), opts: [muneaT('quiz.q17o1', '興'), muneaT('quiz.q17o2', '好'), muneaT('quiz.q17o3', '成'), muneaT('quiz.q17o4', '樂')], a: 0 },
    { q: muneaT('quiz.q18', '適度曬太陽，身體會自己做出什麼？'), opts: [muneaT('quiz.q18o1', '維生素 D'), muneaT('quiz.q18o2', '維生素 C'), muneaT('quiz.q18o3', '鐵'), muneaT('quiz.q18o4', '鈣片')], a: 0 },
    { q: muneaT('quiz.q19', '過馬路前，先做哪件事？'), opts: [muneaT('quiz.q19o1', '左右看清楚'), muneaT('quiz.q19o2', '看手機'), muneaT('quiz.q19o3', '快跑'), muneaT('quiz.q19o4', '閉眼睛')], a: 0 },
  ];
  let quizState = null;

  // 寧寧當場出題（Edward 2026-08-01 拍板 B 案）
  //
  // 上面那份 QUIZ_BANK 是 19 題示範題庫，四國各自改寫過，但玩幾次就重複了。
  // 改成建立活動時跟雲端要一份新的：會配合他的語言、興趣與所在地，每次都不一樣。
  //
  // 拿不到就用內建題庫，玩得起來最重要——所以這裡任何一步失敗都只是「安靜退回」，
  // 不擋住他開始玩、也不跳錯誤訊息嚇他。雲端那邊出的題只要有一題不合格就整份不給，
  // 所以這裡收到的不是「好題目」就是「沒題目」，不必再挑一次。
  async function fetchQuizQuestions(count) {
    try {
      let interests = [], place = '';
      try { interests = (typeof loadInterests === 'function' ? loadInterests() : []) || []; } catch (e) {}
      try {
        const pp = JSON.parse(localStorage.getItem('munea.personProfile') || '{}');
        place = String(pp.city || '').trim();
      } catch (e) {}
      const r = await brainPost('/quiz-questions', { count: count, interests: interests, place: place });
      if (!r || !r.ok || !Array.isArray(r.questions) || !r.questions.length) return null;
      // 雲端已經逐題驗過，這裡只做最後一道形狀檢查——萬一舊版雲端回了別的東西，
      // 寧可用內建題庫，也不要讓畫面印出怪東西。
      const ok = r.questions.every(x => x
        && typeof x.q === 'string' && x.q.trim()
        && Array.isArray(x.opts) && x.opts.length === 4 && x.opts.every(o => typeof o === 'string' && o.trim())
        && Number.isInteger(x.a) && x.a >= 0 && x.a < 4);
      return ok ? r.questions.map(x => ({ q: x.q.trim(), opts: x.opts.map(o => o.trim()), a: x.a })) : null;
    } catch (e) { return null; }
  }

  async function startQuiz(act, card) {
    const want = Math.min(act.q || 5, 12);
    // 同一場活動只跟雲端要一次題：他關掉再點開，題目要跟剛剛一樣，不然一場活動兩套題。
    // 只掛在記憶體裡的活動物件上、不寫進手機儲存——題目沒必要佔空間、也不必同步給家人，
    // 而且每次作答本來就從第一題重新開始，不存也不會弄丟進度。
    if (!Array.isArray(act._questions) || !act._questions.length) {
      const fresh = await fetchQuizQuestions(want);
      if (fresh && fresh.length >= want) act._questions = fresh.slice(0, want);
    }
    const bank = (Array.isArray(act._questions) && act._questions.length) ? act._questions : QUIZ_BANK;
    quizState = { act, card, i: 0, score: 0, n: Math.min(want, bank.length), bank: bank, marks: [] };
    $('#quizModal').classList.remove('done');
    renderQuizStep();
    $('#quizModal').classList.add('show');
  }
  // 上面那排小格：一格一題，答對亮綠、答錯灰、現在這題黑
  function renderQuizBar(st) {
    const bar = $('#quizBar'); if (!bar) return;
    bar.innerHTML = Array.from({ length: st.n }, (_, k) => '<i class="' + (st.marks[k] === true ? 'good' : st.marks[k] === false ? 'bad' : k === st.i ? 'now' : '') + '"></i>').join('');
  }
  function renderQuizStep() {
    const st = quizState;
    if (!st) return;
    renderQuizBar(st);
    const item = (st.bank || QUIZ_BANK)[st.i];
    $('#quizProgress').textContent = muneaT('activity.quizProgress', '第 {current} 題／共 {total} 題', { current: st.i + 1, total: st.n });
    $('#quizQ').textContent = item.q;
    const order = item.opts.map((_, k) => k).sort((a2, b2) => ((a2 * 7 + st.i * 3) % 4) - ((b2 * 7 + st.i * 3) % 4));
    st.map = order;
    $('#quizOpts').innerHTML = order.map(k => '<button type="button" class="quiz-opt" data-k="' + k + '">' + muneaEscapeHtml(item.opts[k]) + '</button>').join('');
  }
  function finishQuiz() {
    const st = quizState;
    $('#quizProgress').textContent = muneaT('activity.quizDone', '完成！');
    $('#quizModal').classList.add('done');
    renderQuizBar(st);
    $('#quizQ').textContent = muneaT('activity.quizScoreLine', '答對 {score} / {total} 題', { score: st.score, total: st.n });
    const left = st.act.names.filter(n => (st.act.answers || {})[n] === undefined);
    $('#quizOpts').innerHTML = (left.length ? '<p class="quiz-after">' + muneaT('activity.quizAskOthers', '等{names}答完，就看排名。', { names: left.map(n => muneaEscapeHtml(n)).join(muneaListSeparator()) }) + '</p>' : '') +
      '<button class="modal-btn quiz-close-btn" type="button">' + muneaT('common.ok', '好') + '</button>';
    if (st.score === st.n) celebrateIn($('#quizCard'), 26);
    const closeBtn = $('#quizOpts .quiz-close-btn');
    if (closeBtn) closeBtn.addEventListener('click', () => $('#quizModal').classList.remove('show'));
    const acts2 = loadActs();
    const rec = acts2.find(a => a.id === st.act.id);
    if (rec) {
      rec.answers = rec.answers || {};
      rec.answers['你'] = st.score;
      rec.myDone = true;
      const everyone = [...(rec.names || [])];
      if (everyone.every(n => rec.answers[n] !== undefined)) { rec.status = 'done'; rec.doneISO = isoOf(new Date()); }
      rec.score = st.score;
      st.act.answers = rec.answers; st.act.myDone = true;
      saveActs(acts2);
      repaintActsFromLocal();   // 外面那張卡從「還沒作答」換成答對幾題
    }
    pushFamilyFeed(muneaT('feed.quizDoneSelf', '{name}答完機智問答了，答對 {score} / {total} 題', { name: actFeedBold(actDisplayName('你')), score: st.score, total: st.n }));
  }
  if ($('#quizOpts')) $('#quizOpts').addEventListener('click', e => {
    const btn = e.target.closest('.quiz-opt');
    if (!btn || !quizState || btn.disabled) return;
    const item = (quizState.bank || QUIZ_BANK)[quizState.i];
    const k = +btn.dataset.k;
    [...$('#quizOpts').children].forEach(b2 => {
      if (+b2.dataset.k === item.a) b2.classList.add('good');
      else if (b2 === btn) b2.classList.add('bad');
      b2.disabled = true;
    });
    const right = k === item.a, st = quizState;
    if (right) st.score++;
    st.marks[st.i] = right;
    renderQuizBar(st);
    $('#quizProgress').textContent = right ? muneaT('activity.quizRight', '答對了！') : muneaT('activity.quizWrong', '差一點，答案是這一個。');
    // 答錯多停一下，才看得清楚答案是哪一個；中途關掉或換一場就不再往下走
    setTimeout(() => { if (quizState !== st || !$('#quizModal').classList.contains('show')) return; st.i++; if (st.i >= st.n) finishQuiz(); else renderQuizStep(); }, right ? 900 : 1700);
  });
  if ($('#quizModal')) $('#quizModal').addEventListener('click', e => { if (e.target === $('#quizModal')) $('#quizModal').classList.remove('show'); });

  // 家庭記錄簿
  // 一場活動一格方塊，顏色跟「發起活動」那五格同一套；一場都還沒辦過就一句話加一個出口
  function renderFamilyBook() {
    const real = $('#bookRealEntries');
    if (!real) return;
    const book = loadFamilyBook();
    if ($('#bookEmpty')) $('#bookEmpty').hidden = !!book.length;
    real.innerHTML = book.map(item => {
      const when = new Date(item.endedAt || Date.now());
      const day = new Intl.DateTimeFormat(muneaLocale(), { month: 'numeric', day: 'numeric' }).format(when);
      const people = item.people || [];
      const seen = people.length > 4 ? 3 : 4;   // 放不下的寫「+3」，頭像不擠扁
      const faces = people.slice(0, seen).map(n => '<span class="be-mem">' + personFace(n) + '</span>').join('') + (people.length > seen ? '<span class="be-more">+' + (people.length - seen) + '</span>' : '');
      return '<div class="book-entry" data-k="' + actIconKind(item.kind) + '">'
        + '<div class="be-head">' + actIconHtml(item.kind) + '<span class="be-date">' + day + '</span></div>'
        + '<b class="be-title">' + muneaEscapeHtml(item.title || muneaT('activity.defaultTitle', '活動')) + '</b>'
        + '<span class="be-result">' + muneaEscapeHtml(item.result || '') + '</span>'
        + (faces ? '<div class="be-members">' + faces + '</div>' : '')
        + '</div>';
    }).join('');
    if (typeof window.__muneaApplyUserAvatar === 'function') window.__muneaApplyUserAvatar();
  }
  if ($('#bookStartBtn')) $('#bookStartBtn').addEventListener('click', () => { $('#bookBack').click(); $('#newChalBtn').click(); });
  // 記錄簿跟家人頁共用同一個捲軸：進去從最上面開始（標題與返回鍵看得到），返回時回到原來看的位置
  let famTopBeforeBook = 0;
  function openBook() {
    const sc = $('#family');
    if (sc && !$('#viewBook').classList.contains('active')) famTopBeforeBook = sc.scrollTop;
    showView('family');
    $$('#family .fam-view').forEach(v => v.classList.remove('active'));
    $('#viewBook').classList.add('active');
    try { renderFamilyBook(); } catch (e) {}
    if (sc) sc.scrollTop = 0;
  }
  if ($('#bookBtn')) $('#bookBtn').addEventListener('click', openBook);
  const peekCard = document.querySelector('.fam-peek');
  if (peekCard) { peekCard.style.cursor = 'pointer'; peekCard.addEventListener('click', openBook); }
  if ($('#bookBack')) $('#bookBack').addEventListener('click', () => { $('#viewBook').classList.remove('active'); $('#viewAll').classList.add('active'); $('#family').scrollTop = famTopBeforeBook; });

  // 聊聊：日常語音陪聊 · [ENGINE] 正式版換中文（台灣）/英文即時語音 + 反射腦
  // 裝在手機上的 App 不用系統的語音辨識（聲音只送我們自己的語音主機），也沒有宣告那項權限——
  // iPhone 沒宣告就呼叫會直接閃退，所以在這裡就關掉，只留給瀏覽器開發時用。
  const SR2 = isPackagedApp() ? null : (window.SpeechRecognition || window.webkitSpeechRecognition);
  let chatRec = null, chatOn = false;
  const CHAT_RULES = [
    [/(藥.*(怎麼吃|幾顆|[0-9一二兩三四五]顆|停|加量|減量|可以吃|能不能吃))|劑量|(可以吃.*藥)/, '藥怎麼吃、吃幾顆，我不能幫你決定，這要聽醫生或藥師的喔。要不要我幫你記下來，回診時問醫生？'],
    [/痛|痠|不舒服|頭暈/, '聽到你不太舒服，我有點擔心。先坐下歇會兒，需要的話我幫你通知家人。'],
    [/累|睡不|失眠/, '辛苦了，累了就休息、不要硬撐，我在這裡陪你。'],
    [/孫|想.*他|想.*她|寂寞|一個人/, '想家人了是吧？要不要我提醒他們今晚打給你？'],
    [/吃|飯|餓|藥/, '好，吃飯吃藥都別忘了，到時間我會叫你。'],
    [/天氣|冷|熱|下雨/, '記得隨天氣加減衣服，別著涼了。'],
    [/謝|你真好|感謝/, '不用謝，陪著你是我最想做的事。'],
  ];
  function chatReply(t) { for (const [re, r] of CHAT_RULES) if (re.test(t.toLowerCase())) return r; return muneaT('chat.defaultListening', '我聽見了，你慢慢說，我都在。'); }
  // 中文時間／日期解析（聊聊自動建提醒用 · Edward 7/7）
  function zhDigit(s) {
    if (s == null) return NaN;
    s = String(s).replace('兩', '二');
    if (/^\d+$/.test(s)) return +s;
    const M = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    if (s in M) return M[s];
    let m = s.match(/^十([一二三四五六七八九])?$/); if (m) return 10 + (m[1] ? M[m[1]] : 0);
    m = s.match(/^([二三四五六七八九])十([一二三四五六七八九])?$/); if (m) return M[m[1]] * 10 + (m[2] ? M[m[2]] : 0);
    return NaN;
  }
  function parseZhClock(t) { // → 'HH:MM' 或 null
    const m = t.match(/(凌晨|清晨|早晨|早上|上午|中午|下午|傍晚|晚上|晚間|夜裡|半夜)?\s*([0-9一二兩三四五六七八九十]{1,3})\s*[點点時](半|[0-9一二兩三四五六七八九十]{1,3})?\s*分?/);
    if (!m) return null;
    let h = zhDigit(m[2]); if (isNaN(h)) return null;
    let mi = 0;
    if (m[3]) { if (m[3] === '半') mi = 30; else { const mm = zhDigit(m[3]); if (!isNaN(mm)) mi = mm; } }
    const p = m[1] || '';
    if (/(下午|傍晚|晚上|晚間|夜裡)/.test(p) && h < 12) h += 12;
    if (/中午/.test(p)) { if (h < 12) h = 12; }
    if (/(凌晨|半夜)/.test(p) && h === 12) h = 0;
    if (/(清晨|早晨|早上|上午)/.test(p) && h === 12) h = 0;
    if (h > 23) h = h % 24;
    return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
  }
  function clockToSegment(hhmm) { const h = +String(hhmm).split(':')[0]; return h < 10 ? '早餐後' : h < 14 ? '午餐後' : h < 19 ? '晚餐後' : '睡前'; }
  function parseZhDate(t) { // → Date 或 null
    const now = new Date(); const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (/大後天/.test(t)) { base.setDate(base.getDate() + 3); return base; }
    if (/後天/.test(t)) { base.setDate(base.getDate() + 2); return base; }
    if (/明天|明日/.test(t)) { base.setDate(base.getDate() + 1); return base; }
    if (/今天|今日|等一下|待會/.test(t)) return base;
    const wm = t.match(/(這|本|下|下個|下一)?\s*(週|周|星期|禮拜|拜)\s*([一二三四五六日天末])/);
    if (wm) {
      const map = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0, 末: 6 };
      const target = map[wm[3]]; const d = new Date(base); let add = (target - d.getDay() + 7) % 7;
      if (add === 0) add = 7; if (/(下|下個|下一)/.test(wm[1] || '')) add += 7;
      d.setDate(d.getDate() + add); return d;
    }
    const dm = t.match(/(\d{1,2})\s*[\/月]\s*(\d{1,2})/);
    if (dm) { let d = new Date(now.getFullYear(), +dm[1] - 1, +dm[2]); if (d < base) d = new Date(now.getFullYear() + 1, +dm[1] - 1, +dm[2]); return d; }
    return null;
  }
  let _pendingFamilyRelayDraft = null;
  function parseChatIntent(t) {
    // 聊聊代辦：講一句、寧寧直接把 app 設定做好（原型版；真腦版走同一批動作）
    // 問點數：用真錢包數字回答、順帶安心話（不推銷）
    if (/(還剩幾點|剩幾點|剩多少點|點數還有|點數剩|我有幾點)/.test(t)) {
      const left = POINTS.total - POINTS.used + POINTS.bought;
      return left > 0
        ? '我看了一下，你還有 ' + left + ' 點，語音陪聊大概還能聊 ' + left + ' 分鐘。放心，就算用完，基本陪伴也不會斷。'
        : '點數用完了喔——補一些點數就能繼續跟我聊，設定裡就能加值。';
    }
    // 傳話：①「提醒／告訴 某人 …」直接算 ②「跟 某人」必須真的接「說」才算（防「有跟誰約好」這種閒聊誤觸發）
    // 7/9 正式化：名單改吃真的全家健康圈成員（不再寫死示範名）；圈外仍有通用中文名比對兜底
    let KNOWN_FAM = [];
    try { KNOWN_FAM = (typeof loadCircle === 'function' ? loadCircle() : []).map(m => m.name).filter(Boolean); } catch (e) {}
    let relay0 = null;
    for (const nm of KNOWN_FAM) {
      relay0 = t.match(new RegExp('(提醒|告訴)\\s*(' + nm + ')(說|，|要|來)?\\s*(.{2,30})')) || t.match(new RegExp('(跟)\\s*(' + nm + ')(說)\\s*(.{2,30})'));
      if (relay0) break;
    }
    if (!relay0) relay0 = t.match(/(提醒|告訴)\s*([一-龥]{2,3})(說|，|要|來)?\s*(.{2,30})/) || t.match(/(跟)\s*([一-龥]{2,3})(說)\s*(.{2,30})/);
    const relayBadWho = /[我你妳他她誰哪]/;
    if (relay0 && !relayBadWho.test(relay0[2])) {
      let who = relay0[2].replace(/[要說來]$/, '');
      if (who.length < 2) who = relay0[2];
      const _msg = relay0[4].replace(/^[要說來，]/, '').replace(/[。！]$/, '');
      // 傳話會印在對方首頁最顯眼的位置，聽錯就是別人替你出糗、而他無從核對 → push 前先擋（Edward 2026-07-14）
      if (!muneaIsCleanSpeechText(_msg)) return '我剛剛沒聽清楚要帶的話，你再跟我說一次要跟' + who + '說什麼？';
      _pendingFamilyRelayDraft = { recipientName: who, message: _msg };
      return '我確認一下：你要我跟' + who + '說「' + _msg + '」，對嗎？';
    }
    // ===== 用藥提醒：聽到「幫我記得／提醒我…吃藥」→ 直接建好 =====
    const medTrig = /(提醒|記得|記錄|紀錄|幫我記|幫我排|安排|叫我)/.test(t);
    const medSig = /(吃藥|用藥|服藥)/.test(t) || (/(吃|服)\s*(「)?[一-龥A-Za-z0-9]{2,6}(」)?/.test(t) && /(藥|錠|膠囊|膜衣錠|優|血壓|糖|膽固醇|降|鈣|鐵|甲狀腺|抗凝)/.test(t));
    if (medTrig && medSig) {
      let name = (t.match(/(吃|服)\s*(「)?([一-龥A-Za-z0-9]{2,6}藥)/) || [])[3]
              || (t.match(/(吃|服)\s*(「)?([一-龥A-Za-z0-9]{2,4})/) || [])[3] || '';
      if (/^(的|一下|一顆|東西|飯|完)$/.test(name) || /(提醒|記得|時候|每天|天天|早上|中午|下午|晚上|睡前|點|要|了)/.test(name)) name = '';
      const clock = parseZhClock(t);
      const seg = (t.match(/(早餐後|午餐後|晚餐後|睡前)/) || [])[1] || (clock ? clockToSegment(clock) : '早餐後');
      const daysM = t.match(/(\d{1,3})\s*[天日]/);
      const days = daysM ? (daysM[1] + ' 天') : '長期';
      const meds = loadMeds();
      const med = { id: newReminderId('med_'), name: name || '藥', time: seg, days, by: '本人' };
      meds.push(med);
      try { localStorage.setItem('munea.meds', JSON.stringify(meds)); } catch (e) {}
      syncMedicationReminder(med);
      updateMedCount();
      if (window.__medRefresh) { try { window.__medRefresh(); } catch (e3) {} }
      const whenSay = clock ? (clock + '（' + seg + '）') : seg;
      return '好，我幫你記下來了：' + (name ? '「' + name + '」' : '你的藥') + '，' + whenSay + '提醒你吃'
        + (days !== '長期' ? ('，連續 ' + days) : '') + '。到時間我會叫你，也會記下你有沒有吃。想改隨時跟我說。';
    }
    // ===== 回診提醒：聽到「記得我…回診」→ 抓日期＋時間建好 =====
    if (/(回診|看診|門診|複診|回院|要看醫生|去看醫生)/.test(t) && /(提醒|記得|記錄|紀錄|幫我記|排|安排|預約|要去|約|去)/.test(t)) {
      const d = parseZhDate(t);
      const clock = parseZhClock(t);
      if (d) {
        const wd = '日一二三四五六'[d.getDay()];
        const iso2 = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        const timeStr = clock ? (' ' + clock) : (/(下午)/.test(t) ? ' 下午' : /(晚上|傍晚)/.test(t) ? ' 晚上' : /(上午|早上|早)/.test(t) ? ' 上午' : '');
        const label = (d.getMonth() + 1) + '/' + d.getDate() + '（週' + wd + '）' + timeStr;
        const visit = { id: Date.now(), title: '回診', dateISO: iso2, time: clock || '', label };
        try { localStorage.setItem('munea.visit', JSON.stringify({ dateISO: iso2, label })); } catch (e) {}
        try {
          const visits = JSON.parse(localStorage.getItem('munea.visits') || '[]') || [];
          visits.push(visit);
          localStorage.setItem('munea.visits', JSON.stringify(visits));
        } catch (e3) {}
        syncVisitReminder(visit);
        if (typeof renderVisitRow === 'function') try { renderVisitRow(); } catch (e2) {}
        return '記好了，' + label + '回診。我前一天會提醒你，回診要問醫生的、要帶的東西，也會先幫你準備好。';
      }
      return '好，跟我說是哪一天回診就好（像是「明天下午三點」「下週三」或「7 月 10 日」），我馬上幫你設。';
    }
    return null;
  }
  window.__chatTest = t => { const r = parseChatIntent(t); return r || chatReply(t); };
  window.__chatSay = t => chatHandle(t);
  async function chatHandle(t) {
    if (_pendingFamilyRelayDraft && /^(對|是|好|可以|沒錯|正確|嗯)/.test(String(t || '').trim())) {
      const draft = _pendingFamilyRelayDraft;
      _pendingFamilyRelayDraft = null;
      const sent = await createFamilyRelay(draft.recipientName, draft.message);
      speakChat(sent.ok
        ? ('好，' + draft.recipientName + '下次打開聊聊時，我會先說「' + draft.message + '」。')
        : '這句話目前還沒送出去，請先確認家庭圈成員名稱，再跟我說一次。');
      return;
    }
    if (_pendingFamilyRelayDraft && /^(不|不是|取消|不要)/.test(String(t || '').trim())) {
      _pendingFamilyRelayDraft = null;
      speakChat('好，我先不傳。');
      return;
    }
    const acted = parseChatIntent(t);
    if (acted) { speakChat(acted); return; }
    setLocalizedRuntimeHint('heard');
    chatHistory.push({ role: 'user', text: t });
    activeChatTurnCount += 1;
    // [S2S] 思考態：不顯示文字稿，只讓臉與狀態提示表達「她在想」
    setTimeout(() => { setFaceState('thinking'); setLocalizedRuntimeHint('thinking'); }, 380);
    const r = await voiceProvider.sendText({ history: chatHistory, char: currentChar });
    if (r && r.reply) {                              // 真腦回話＋真聲音
      if (_brainDegraded) {
        _brainDegraded = false;
        setLocalizedRuntimeCaption('recovered');
        trackProductEvent('voice_brain_recovered', { turnCount: activeChatTurnCount });
      }
      setLocalizedCallHint('speaking');
      chatHistory.push({ role: 'model', text: r.reply });
      if (r.audio) playB64(r.audio); else speakChat(r.reply);
      faceSpeak(r.reply);
      trackProductEvent('voice_turn_completed', {
        turnCount: activeChatTurnCount,
        replyAudio: !!r.audio,
        fallbackUsed: false,
      });
      postTurnReview();
    } else {                                          // 沒真腦 → 退回規則版（純靜態 demo 也能動）
      if (!_brainDegraded) {
        _brainDegraded = true;
        setLocalizedRuntimeCaption('degraded');
      }
      const rr = chatReply(t);
      setLocalizedCallHint('speaking');
      chatHistory.push({ role: 'model', text: rr });
      speakChat(rr);
      faceSpeak(rr);
      trackProductEvent('voice_session_fallback_used', {
        turnCount: activeChatTurnCount,
        fallback: 'local-rule-reply',
      });
      postTurnReview();
    }
  }
  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
  async function sendVoiceNote(blob, durationMs) {
    if (!blob || !blob.size) {
      setLocalizedRuntimeHint('didNotHear');
      setFaceState('idle');
      return;
    }
    setLocalizedRuntimeHint('thinking');
    const audio = await blobToDataUrl(blob);
    const r = await voiceProvider.sendVoiceNote({ char: currentChar, audio, mime: blob.type || 'audio/webm', durationMs });
    if (r && r.ok) {
      trackProductEvent('voice_note_uploaded', {
        durationMs,
        bytes: r.bytes || 0,
        mime: blob.type || 'audio/webm',
      });
      setLocalizedCallHint('speaking');
    } else {
      trackProductEvent('voice_session_fallback_used', {
        fallback: 'voice-note-upload-failed',
        durationMs,
      });
      setLocalizedCallHint('unavailable');
      // 2026-11-09 Edward 拍板：Munea 只有語音，拿掉系統文字輸入框後備。
      // 這裡是錄到了聲音、但送不出去（網路／服務問題），不是麥克風被擋——
      // 用「連線中斷了」卡，別叫長輩去檢查麥克風。
      showCallStatusCard('disconnected');
    }
    setFaceState('idle');
  }
  const chatMic = $('#chatMic');
  let mediaRec = null, mediaChunks = [], mediaStartedAt = 0;
  async function startVoiceCapture() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      // 這個裝置完全沒有錄音能力：一樣用提示卡講清楚，不再跳系統文字輸入框（2026-11-09）
      showCallStatusCard('microphoneBlocked');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaChunks = [];
      mediaStartedAt = Date.now();
      mediaRec = new MediaRecorder(stream);
      mediaRec.ondataavailable = e => { if (e.data && e.data.size) mediaChunks.push(e.data); };
      mediaRec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        chatOn = false;
        chatMic.classList.remove('recording');
        const blob = new Blob(mediaChunks, { type: mediaRec.mimeType || 'audio/webm' });
        await sendVoiceNote(blob, Date.now() - mediaStartedAt);
      };
      mediaRec.start();
      chatOn = true;
      chatMic.classList.add('recording');
      setFaceState('listening');
      setLocalizedRuntimeHint('recordingTapWhenDone');
    } catch (e) {
      setLocalizedRuntimeHint('microphonePermission');
      // 拿不到麥克風（被擋或使用者取消授權）：提示卡＋再試一次，不再跳系統文字輸入框（2026-11-09）
      showCallStatusCard('microphoneBlocked');
    }
  }
  function startListening() {
    if (!SR2 || chatOn || micMuted || !callConnected) return;
    chatRec = new SR2(); chatRec.lang = muneaLocale(); chatRec.interimResults = false;
    chatRec.onstart = () => { chatOn = true; chatMic && chatMic.classList.add('recording'); setFaceState('listening'); setLocalizedCallHint('ready'); };
    chatRec.onresult = e => chatHandle(e.results[0][0].transcript);
    chatRec.onend = () => {
      chatOn = false;
      chatMic && chatMic.classList.remove('recording');
      if (callConnected && !micMuted) { setTimeout(() => startListening(), 300); }
      else if ($('#chat') && $('#chat').dataset.state === 'listening') setFaceState('idle');
    };
    chatRec.onerror = chatRec.onend;
    try { chatRec.start(); } catch (e) {}
  }
  window.__muneaStartListen = startListening;
  window.__muneaStopListen = () => { setMicMuted(false); try { chatRec && chatRec.stop(); } catch (e) {} };
  if (chatMic) chatMic.addEventListener('click', async () => {
    // 真即時語音模式（LiveVoice/Gemini）：麥克風鈕＝純靜音開關，絕不碰舊的打字/錄音備援（Edward 2026-07-10：不該有藍色狀態變打字）
    if (getLiveVoiceUrl() && typeof LiveVoice !== 'undefined' && LiveVoice.on) {
      setMicMuted(!micMuted);
      try { LiveVoice.micOpen = !micMuted; } catch (e) {}   // 靜音＝停收音；開啟＝恢復（半雙工仍套用：她說話時本就靜音）
      setLocalizedRuntimeHint(micMuted ? 'microphoneMutedHint' : 'listening');
      return;
    }
    if (!SR2) {
      if (chatOn && mediaRec) { mediaRec.stop(); return; }
      await startVoiceCapture();
      return;
    }
    if (!callConnected) { // 還沒接通：按一下講一句（舊行為保底）
      if (chatOn) { chatRec && chatRec.stop(); return; }
      startListening();
      return;
    }
    // 通話中：麥克風＝靜音開關
    setMicMuted(!micMuted);
    if (micMuted) { try { chatRec && chatRec.stop(); } catch (e) {} setLocalizedRuntimeHint('microphoneMuted'); }
    else { setLocalizedCallHint('ready'); startListening(); }
  });

  // 陪伴角色：使用者命名與模板分離
  const companionNameInput = $('#companionNameInput');
  if (companionNameInput) {
    companionNameInput.addEventListener('input', e => setCompanionName(e.target.value, { skipBackend: true }));
    companionNameInput.addEventListener('blur', () => {
      if (!companionDisplayName.trim()) companionDisplayName = templateFor().defaultName;
      companionNameTouched = companionDisplayName.trim().length > 0;
      saveCompanionProfileToBackend();
      persistCompanionProfile();
      syncCompanionUI();
      saveCompanionProfileToBackend();
      syncAccountBootstrap('create', { reason: 'companion_name_updated' });
      toast(muneaT('companion.renamedToast', '名字改好了：以後叫「{name}」', { name: companionDisplayName.trim() }));
    });
  }
  const avatarPick = $('#avatarPick');
  if (avatarPick) avatarPick.addEventListener('click', e => {
    const o = e.target.closest('.avo:not(.soon)'); if (!o) return;
    const wasOn = o.classList.contains('on');
    setCompanionTemplate(o.dataset.ava);
    if (!wasOn) {
      const label = o.querySelector('.avl b');
      toast(muneaT('companion.switchedToast', '已換成 {name}', { name: label ? label.textContent : muneaT('companion.newDefault', '新的陪伴') }));
    }
  });

  if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => {};
}
document.addEventListener('DOMContentLoaded', init);
document.addEventListener('DOMContentLoaded', () => { try { startLineBreakMarks(); } catch (e) {} });   // iPhone 才會動
function refreshLocalizedDynamicUi() {
  paintOnboardingHello();
  if (document.readyState === 'loading') return;
  try { if (window.MuneaI18n) window.MuneaI18n.apply(); } catch (e) {}
  try { withoutLineBreakMarks(localizeLegacyStaticCopy); } catch (e) {}
  try {
    const consentNote = $('#consentNote');
    if (consentNote) {
      // 急難號碼跟安全區走、不跟語言走：安全區接線前，中文＝台灣現行（119/1925 粗體），
      // 其他語言用區域安全政策的「聯絡當地緊急服務」通用句、不輸出台灣號碼。
      const zhSafety = (muneaLocale() || 'zh-TW').startsWith('zh');
      consentNote.textContent = muneaT('consent.custody', '資料會留到你自己刪除，隨時可以看、改、刪。沐寧是陪伴，不是緊急服務。');
      // 急難電話自己一段、排在最上面：小手機、英文版不用往下捲就看得到（2026-12-20 信任關卡）
      const consentSos = $('#consentSos');
      if (consentSos) consentSos.innerHTML = muneaT('consent.emergency', '遇到急難請撥 {emergency}，想找人說說話可撥 {talkline}。', {
          emergency: zhSafety ? '<b>119</b>' : '',
          talkline: zhSafety ? '<b>1925</b>' : '',
        });
    }
  } catch (e) {}
  try {
    const cnameSpan = '<span class="cname">' + muneaT('companion.nening.name', '寧寧') + '</span>';
    // 家人的心情只能由 renderPersonMood() 照真的標籤寫；這裡不准補示範句子（2026-11-17 拿掉過一次：
    // 會在真的家人名下寫出「今天聊了 2 次 · 有一小段有點火氣」這種編出來的話）。
    const cnNoData = $('#cnNoDataText');
    if (cnNoData) cnNoData.innerHTML = '<b>' + muneaT('legacyUi.connectNoDataTitle', '沒有這些也沒關係。') + '</b>' + muneaT('legacyUi.connectNoDataBody', '聊天和提醒都照常能用。');
    const rptFootEl = $('#rptFoot');
    if (rptFootEl) rptFootEl.innerHTML = muneaT('report.footerLine', '{companion}整理 · 家屬提供的紀錄，非醫療診斷', { companion: cnameSpan });
    const cnIntro = $('#cnHealthIntro');
    if (cnIntro) cnIntro.innerHTML = muneaT('settings.connectIntro', '連上 {appleHealth}，每次打開沐寧會讀你的步數、心跳、血壓（收縮壓、舒張壓）、血氧和睡眠。這不是醫療儀器，不舒服請看醫生。', { appleHealth: '<b>' + muneaT('settings.appleHealth', 'Apple 健康') + '</b>' });
    const interestsHint = $('#interestsPickHint');
    if (interestsHint) interestsHint.innerHTML = muneaT('interests.pickHint', '最多挑 5 個，{companion}會幫你留意這些新鮮事。', { companion: cnameSpan });
  } catch (e) {}
  try { renderFamilyFeed(); } catch (e) {}
  try { syncCompanionUI(); } catch (e) {}
  try { renderHomeGreeting(); } catch (e) {}
  renderChatSay();
  try { updateMedCount(); } catch (e) {}
  try { renderDailyTasks(); } catch (e) {}
  try {
    const walk = document.querySelector('.task-item[data-task="walk"]');
    if (walk && walk.dataset.steps !== undefined) {
      renderWalkProgress(Number(walk.dataset.steps));
    }
  } catch (e) {}
  try { renderStatusCharts(true); } catch (e) {}
  try { if (window.__muneaAfterCircleSync) window.__muneaAfterCircleSync(); } catch (e) {}
  try { if (window.__muneaUpdateWalkLabels) window.__muneaUpdateWalkLabels(); } catch (e) {}
  try { applyAppVersion(); } catch (e) {}
  try { if (window.__muneaApplyFontScale) window.__muneaApplyFontScale(); } catch (e) {}
  try { if (window.__muneaRenderPlanState) window.__muneaRenderPlanState(); } catch (e) {}
  try { renderPointsPopupCopy(); } catch (e) {}
  try { renderCallEndCard(); } catch (e) {}
  try { updateAuthUI(); } catch (e) {}
  try { localizeAuthTerms(); } catch (e) {}
  try { applyTaskAccessibilityLabels(); } catch (e) {}
  try { localizeChatControls(); } catch (e) {}
  try { localizeMedicationSurfaces(); } catch (e) {}
  try { localizeCanonicalLegacyPanels(); } catch (e) {}
}
window.addEventListener('munea:locale-ready', refreshLocalizedDynamicUi);
// 翻譯檔可能比 app.js 先載好：那時 locale-ready 已經發過，上面那行聽不到，
// 首頁「出門走走／今天走 500 步／隨時」這類寫死在頁面裡的中文就不會換成英日西語（2026-12-05 截圖抓到；草稿 #800 的修正）。
if (window.MuneaI18n && window.MuneaI18n.initialized) refreshLocalizedDynamicUi();
window.addEventListener('munea:locale-change', () => {
  refreshLocalizedDynamicUi();
  voiceProvider.close();
  if (storageGet(ACCOUNT_BOOTSTRAP_KEY) === 'true') syncAccountBootstrap('update', { force: true, reason: 'locale_updated' });
});
// 撥號前暖機第一階段的兩個時機：開機（讓開機要緊的請求先跑、延後 2.5 秒）＋回前景
try { setTimeout(() => preDialConnWarm('boot'), 2500); } catch (e) {}
try {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') preDialConnWarm('resume');
  });
} catch (e) {}

/* ═══════════════════════════════════════════════════════════════════════════
   啟動頁與開場三頁（Edward 2026-08-10 拍板）
   需求單：docs/開場與啟動頁-需求單-2026-08-10.md

   啟動頁在 index.html 裡「預設就是顯示的」——不能等這支檔案跑完才蓋上去，
   不然使用者會先看到首頁閃一下。這裡只負責決定什麼時候收掉。
   保險絲寫在 index.html 的 inline script：萬一這段出錯，幾秒後也會自己收掉，App 不會被鎖死。

   ⚠ 刻意不重用 ONBOARDING_COMPLETED_KEY：那個記號是舊迎賓精靈留下的，
   現在還被拿來決定要不要跑帳號初始化（app_init 那段）。把它的意思改掉會動到通話路徑，
   所以開場三頁自己用一個新記號。
   ═══════════════════════════════════════════════════════════════════════════ */
const ONBOARDING_INTRO_SEEN_KEY = 'munea.onboardingIntroSeen.v1';
const ONBOARDING_INTRO_PAGES = 3;

function onboardingIntroSeen() {
  return storageGet(ONBOARDING_INTRO_SEEN_KEY) === 'true';
}

// 開場第一句的名字用現在的陪伴名字，不寫死在文案表（名字使用者可以改）
function paintOnboardingHello() {
  const hello = $('#onbHello');
  if (hello) hello.textContent = muneaT('onboarding.p1.titleLine1', '我是{companion}，', { companion: cname() });
}
function openOnboardingIntro() {
  paintOnboardingHello();
  const root = $('#onboarding');
  const track = $('#onbTrack');
  const nextBtn = $('#onbNext');
  const startBtn = $('#onbStart');
  const dots = $('#onbDots');
  if (!root || !track || !nextBtn || !startBtn || !dots) return;
  root.hidden = false;
  track.classList.add('is-live');   // 有這個記號才會先藏再淡入；程式沒跑到的話畫面本來就看得到
  let index = 0;

  // 兩顆按鈕輪流出現、不是一顆按鈕換字——句子留在畫面檔各自綁鍵，這裡只決定誰顯示
  function syncControls() {
    Array.prototype.forEach.call(dots.children, (dot, i) => dot.classList.toggle('on', i === index));
    if (track.children[index]) track.children[index].classList.add('seen');   // 滑到哪頁，那頁的內容才原地淡入一次
    const last = index === ONBOARDING_INTRO_PAGES - 1;
    nextBtn.hidden = last;
    startBtn.hidden = !last;
  }

  track.addEventListener('scroll', () => {
    const width = track.clientWidth || 1;
    const moved = Math.round(track.scrollLeft / width);
    if (moved !== index && moved >= 0 && moved < ONBOARDING_INTRO_PAGES) {
      index = moved;
      syncControls();
    }
  }, { passive: true });

  nextBtn.addEventListener('click', () => {
    if (index >= ONBOARDING_INTRO_PAGES - 1) return;
    track.scrollTo({ left: (index + 1) * track.clientWidth, behavior: 'smooth' });
  });

  startBtn.addEventListener('click', () => {
    // 三頁全部看完才算看過；中途關掉的話下次重看，不然有人會漏掉整段介紹
    storageSet(ONBOARDING_INTRO_SEEN_KEY, 'true');
    root.hidden = true;
    showDataConsentIfNeeded();   // 看完介紹、真正開始用之前先問同意
  });

  syncControls();
}

function runBootSplash() {
  // 原生啟動畫面交棒（Android）：這一頁已經可以畫了，叫原生那層收掉——
  // 函式定義在 index.html（跟保險絲放一起），沒外掛的環境是空操作。要放在最前面：
  // 就算下面因為啟動頁已經被收掉而提早 return，原生那層也不能留著。
  if (typeof window.muneaHideNativeSplash === 'function') window.muneaHideNativeSplash();
  const splash = $('#bootSplash');
  if (!splash) return;
  const needIntro = !onboardingIntroSeen();
  if (splash.hidden) {
    // 手機很慢、超過 6 秒才跑到這裡：啟動頁已經被 index.html 的保險絲收掉。以前直接結束，
    // 開場三頁和資料使用同意畫面就整段沒出現（2026-12-20 安卓模擬器開了 14 秒抓到）。
    // 沒有記號＝本來就藏著（畫面驗收工具），照舊不動。
    if (splash.dataset.fused !== '1') return;
    if (needIntro) openOnboardingIntro();
    else showDataConsentIfNeeded();
    return;
  }
  // 第一次要接開場三頁，播久一點；平常只要蓋住載入那一兩秒就好。
  // 已經載入很久的話就少播一點：要趕在保險絲（6 秒）之前開始淡出，不然中間會露出首頁。
  const hold = Math.max(0, Math.min(needIntro ? 2400 : 1600, 5500 - performance.now()));
  window.setTimeout(() => {
    // 開場頁要在啟動頁「開始淡出之前」就鋪好。
    // 原本是等淡出跑完 500ms 才顯示——那半秒底下露出來的是 App 首頁，
    // 使用者看到的就是「啟動頁 → 閃一下首頁 → 開場頁」（Edward 2026-08-10 真機回報）。
    // 配套：.boot-splash 的層級要比 .onb 高一階，否則排在後面的開場頁會直接蓋掉
    // 還在淡出的啟動頁，動畫等於沒播。
    if (needIntro) openOnboardingIntro();
    else showDataConsentIfNeeded();   // 舊使用者（看過介紹、還沒同意過這一版）：啟動頁收掉就問
    splash.classList.add('is-leaving');
    window.setTimeout(() => {
      splash.hidden = true;
    }, 500);
  }, hold);
}

document.addEventListener('DOMContentLoaded', runBootSplash);
