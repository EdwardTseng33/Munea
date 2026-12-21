(function (root, factory) {
  'use strict';

  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MuneaAppRendererCopy = Object.freeze({ ...api });
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PLAN_RANK = Object.freeze({ free: 0, plus: 1, pro: 2 });
  const PLAN_KEYS = Object.freeze({
    free: 'subscription.planFree',
    plus: 'subscription.planPlus',
    pro: 'subscription.planPro',
  });
  const CALL_HINT_KEYS = Object.freeze({
    connected: 'voice.call.connected',
    connecting: 'voice.connecting',
    developerConnecting: 'voice.call.developerConnecting',
    developerReady: 'voice.call.developerReady',
    fallback: 'voice.fallback',
    firstWarmup: 'voice.call.firstWarmup',
    idleEnded: 'voice.call.idleEnded',
    openingWarmup: 'voice.call.openingWarmup',
    ready: 'voice.ready',
    speaking: 'voice.call.speaking',
    unavailable: 'voice.call.unavailable',
  });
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
  const VOICE_RUNTIME_CAPTION_KEYS = Object.freeze({
    degraded: Object.freeze({
      body: VOICE_RUNTIME_KEYS.degradedBody,
      title: VOICE_RUNTIME_KEYS.degradedTitle,
    }),
    recovered: Object.freeze({
      body: VOICE_RUNTIME_KEYS.recoveredBody,
      title: VOICE_RUNTIME_KEYS.recoveredTitle,
    }),
  });
  const CALL_STATUS_KEYS = Object.freeze({
    accountPreparing: Object.freeze({
      title: 'voice.call.accountPreparingTitle',
      note: 'voice.call.accountPreparingNote',
    }),
    activationPending: Object.freeze({
      title: 'voice.call.activationPendingTitle',
      note: 'voice.call.retryLater',
    }),
    audioRestart: Object.freeze({
      title: 'voice.call.audioRestartTitle',
      note: 'voice.call.audioRestartNote',
    }),
    backgroundEnded: Object.freeze({
      title: 'voice.call.backgroundEndedTitle',
      note: 'voice.call.backgroundEndedNote',
    }),
    authExpired: Object.freeze({
      title: 'voice.call.authExpiredTitle',
      note: 'voice.call.authExpiredNote',
      button: 'auth.signInAgain',
      action: 'reopen-auth',
    }),
    disconnected: Object.freeze({
      title: 'voice.call.disconnectedTitle',
      note: 'voice.call.disconnectedNote',
    }),
    microphoneHttps: Object.freeze({
      title: 'voice.call.microphoneHttpsTitle',
      note: 'voice.call.microphoneHttpsNote',
    }),
    microphoneBlocked: Object.freeze({
      title: 'voice.call.microphoneBlockedTitle',
      note: 'voice.call.microphoneBlockedNote',
      button: 'common.retry',
      action: 'retry-microphone',
    }),
    microphonePermission: Object.freeze({
      title: 'voice.call.microphonePermissionTitle',
      note: 'voice.call.microphonePermissionNote',
    }),
    readinessPending: Object.freeze({
      title: 'voice.call.readinessPendingTitle',
      note: 'voice.call.readinessPendingNote',
    }),
    serviceBusy: Object.freeze({
      title: 'voice.call.unavailable',
      note: 'voice.call.serviceBusyNote',
    }),
    serviceUpdating: Object.freeze({
      title: 'voice.call.serviceUpdatingTitle',
      note: 'voice.call.serviceUpdatingNote',
    }),
    unavailable: Object.freeze({
      title: 'voice.call.unavailable',
      note: 'voice.call.retryLater',
    }),
  });
  const AUTH_MESSAGE_KEYS = Object.freeze({
    cancelled: 'auth.cancelled',
    inProgress: 'auth.inProgress',
    unavailable: 'auth.unavailable',
  });

  function positiveInteger(value, fallback = 1) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.ceil(number) : fallback;
  }

  function planId(value) {
    const normalized = String(value || '').toLowerCase();
    return Object.prototype.hasOwnProperty.call(PLAN_KEYS, normalized) ? normalized : 'plus';
  }

  function createAppRendererCopy(options) {
    const config = options || {};
    if (typeof config.t !== 'function') {
      throw new TypeError('App renderer copy requires an i18n translator');
    }
    const t = config.t;

    function planLabel(value) {
      return t(PLAN_KEYS[planId(value)]);
    }

    function queueEta({ etaSeconds, preparing }) {
      const seconds = Number(etaSeconds);
      if (Number.isFinite(seconds) && seconds > 0 && seconds < 90) {
        return t(
          preparing
            ? 'voice.queue.etaPreparingSoon'
            : 'voice.queue.etaWaitingSoon',
        );
      }
      if (Number.isFinite(seconds) && seconds >= 90 && seconds <= 600) {
        return t(
          preparing
            ? 'voice.queue.etaPreparingMinutes'
            : 'voice.queue.etaWaitingMinutes',
          { minutes: Math.ceil(seconds / 60) },
        );
      }
      return t(
        preparing
          ? 'voice.queue.etaPreparingUnknown'
          : 'voice.queue.etaWaitingUnknown',
      );
    }

    function queueCard(input) {
      const value = input || {};
      const companion = String(value.companion || '').trim();
      if (value.mode === 'full') {
        return Object.freeze({
          action: 'dismiss',
          button: t('common.okay'),
          note: t('voice.queue.fullBody', { companion }),
          position: '',
          title: t('voice.queue.fullTitle'),
        });
      }
      const position = positiveInteger(value.position);
      const preparing = position <= 1;
      const eta = queueEta({ etaSeconds: value.etaSeconds, preparing });
      return Object.freeze({
        action: 'cancel',
        button: t('voice.queue.cancel'),
        note: t('voice.queue.note', { eta }),
        position: preparing ? '' : t('voice.queue.position', { count: position }),
        title: t(
          preparing
            ? 'voice.queue.preparingWithCompanion'
            : 'voice.queue.busyWithCompanion',
          { companion },
        ),
      });
    }

    function callHint(state) {
      return t(CALL_HINT_KEYS[state] || CALL_HINT_KEYS.unavailable);
    }

    function voiceRuntimeText(state) {
      return t(VOICE_RUNTIME_KEYS[state] || VOICE_RUNTIME_KEYS.reconnecting);
    }

    function voiceRuntimeCaption(state) {
      const keys = VOICE_RUNTIME_CAPTION_KEYS[state] || VOICE_RUNTIME_CAPTION_KEYS.degraded;
      return Object.freeze({
        body: t(keys.body),
        title: t(keys.title),
      });
    }

    function callStatus(state) {
      const keys = CALL_STATUS_KEYS[state] || CALL_STATUS_KEYS.unavailable;
      return Object.freeze({
        action: keys.action || 'dismiss',
        button: t(keys.button || 'common.okay'),
        note: t(keys.note),
        title: t(keys.title),
      });
    }

    function authMessage(state) {
      if (!state || state === 'idle') return '';
      return t(AUTH_MESSAGE_KEYS[state] || AUTH_MESSAGE_KEYS.unavailable);
    }

    function purchaseButton(input) {
      const value = input || {};
      if (value.state === 'loading') return t('purchase.loadingProducts');
      if (value.state === 'unavailable') return t('purchase.storeUnavailable');
      return t('purchase.buyCredits', {
        credits: positiveInteger(value.credits),
        price: String(value.price || '').trim(),
      });
    }

    function planName(value) {
      return t('settings.planName', { plan: planLabel(value) });
    }

    function subscriptionCta(input) {
      const value = input || {};
      const currentPlan = planId(value.currentPlan);
      const selectedPlan = planId(value.selectedPlan);
      const selectedLabel = planLabel(selectedPlan);
      if (currentPlan === selectedPlan) {
        return t('subscription.currentPlanCta', { plan: selectedLabel });
      }
      // 還沒訂閱的人：「訂閱 Plus・（價格）／月」（2026-11-20 設計稿），不是「升級」
      if (currentPlan === 'free') {
        return t('subscription.subscribeTo', {
          plan: selectedLabel,
          price: String(value.price || '').trim(),
        });
      }
      return t(
        PLAN_RANK[selectedPlan] > PLAN_RANK[currentPlan]
          ? 'subscription.upgradeTo'
          : 'subscription.changeTo',
        {
          plan: selectedLabel,
          price: String(value.price || '').trim(),
        },
      );
    }

    // 確認欄（資安檢測 L3・4.1.3.1.1）：叫出商店付款視窗之前，App 自己要先寫出
    // 商品名稱（product）、金額（price）、交易方式（method）。這三欄給畫面與守門測試對；
    // title／facts／renewal／body 是實際顯示的句子。金額一律是呼叫端給的商店當地價格字串。
    function planConfirmation(input) {
      const value = input || {};
      const label = planLabel(value.plan);
      const price = String(value.price || '').trim();
      const yearly = value.billingPeriod === 'year';
      // 價格後面帶「／月」「／年」：欄上寫什麼＝等一下每期扣什麼（拿不到價格時不硬接單位）
      const periodPrice = !price || price === '—'
        ? price
        : price + t(yearly ? 'subscription.perYearShort' : 'subscription.perMonthShort');
      const body = t('subscription.confirmBody');
      return Object.freeze({
        action: t('subscription.confirmAction'),
        billingPeriod: yearly ? 'year' : 'month',
        body,
        cancel: t('subscription.cancel'),
        facts: t('subscription.confirmFacts', {
          credits: positiveInteger(value.credits),
          members: positiveInteger(value.members),
        }),
        heading: t('subscription.confirmHeading', { plan: label }),
        kind: 'subscription',
        method: body,
        price: periodPrice,
        product: label,
        // 4.1.3.2.3(3) 取得預授權時宣告：扣款週期、每期金額、會自動續訂
        renewal: t(
          yearly ? 'subscription.confirmRenewYearly' : 'subscription.confirmRenewMonthly',
          { price },
        ),
        // 單子上一列一件事；金額一定放最後一列（畫面把最後一列放最大——要扣的錢是最醒目的價錢）
        rows: [
          [t('subscription.rowMinutes'), t('purchase.creditsAmount', { credits: positiveInteger(value.credits) })],
          [t('subscription.rowCircle'), t('subscription.familyMembersShort', { members: positiveInteger(value.members) })],
          [t('subscription.rowPrice'), periodPrice],
        ],
        title: t('subscription.confirmTitle', { plan: label, price: periodPrice }),
      });
    }

    // 分鐘包跟訂閱共用同一個確認欄；分鐘包是單筆交易，所以寫明「只扣這一次」。
    function creditConfirmation(input) {
      const value = input || {};
      const credits = positiveInteger(value.credits);
      // 呼叫端可以給照手機地區寫好的數字（1,000）；沒給就用原數字
      const creditsText = String(value.creditsLabel || credits);
      const price = String(value.price || '').trim();
      const body = t('purchase.confirmBody');
      return Object.freeze({
        action: t('subscription.confirmAction'),
        body,
        cancel: t('subscription.cancel'),
        credits,
        facts: '',
        heading: t('purchase.confirmHeading', { credits: creditsText }),
        kind: 'credits',
        method: body,
        price,
        product: t('purchaseHistory.itemCredits', { credits: creditsText }),
        renewal: '',
        rows: [[t('subscription.rowPrice'), price]],
        title: t('purchase.confirmTitle', { credits: creditsText, price }),
      });
    }

    // 付款完成通知（資安檢測 L3・4.1.3.1.3 保守做法）：商品、金額、時間、收款的商店。
    // 時間與商店名稱由呼叫端給（時間要照手機的地區格式、商店看現在跑在哪個平台）。
    function purchaseReceipt(input) {
      const value = input || {};
      const item = value.kind === 'subscription'
        ? t(
          value.billingPeriod === 'year'
            ? 'purchaseHistory.itemSubscriptionYearly'
            : 'purchaseHistory.itemSubscriptionMonthly',
          { plan: planLabel(value.plan) },
        )
        : t('purchaseHistory.itemCredits', {
          credits: String(value.creditsLabel || positiveInteger(value.credits)),
        });
      return Object.freeze({
        done: t('common.okay'),
        history: t('purchaseHistory.entry'),
        item,
        price: String(value.price || '').trim(),
        store: String(value.store || '').trim(),
        time: String(value.time || '').trim(),
        title: t('purchase.receiptTitle'),
      });
    }

    function planSummary(input) {
      const value = input || {};
      const plan = planId(value.plan);
      // 免費方案的說明句要講「手上還剩多少點」（伺服器錢包），不是「歷史買過多少點」。
      // 舊參數 purchasedCredits 讀的是本機累計購買數，只增不減：餘額 193 卻寫「還有 500 點沒用完」。
      // 舊名留著相容，但新呼叫端一律傳 remainingCredits。
      const remainingCredits = Math.max(0, Number(
        value.remainingCredits === undefined ? value.purchasedCredits : value.remainingCredits,
      ) || 0);
      let noteKey = 'subscription.monthlyCreditsNote';
      let noteValues = {
        credits: positiveInteger(value.monthlyCredits),
        minutes: positiveInteger(value.minutes || value.monthlyCredits),
      };
      if (plan === 'free' && remainingCredits > 0) {
        noteKey = 'subscription.freeCreditsLeft';
        noteValues = { credits: remainingCredits };
      } else if (plan === 'free') {
        noteKey = 'subscription.freePlanNote';
        noteValues = {};
      }
      return Object.freeze({
        manageLabel: t(plan === 'free' ? 'settings.upgradePlan' : 'settings.managePlan'),
        name: planName(plan),
        note: t(noteKey, noteValues),
      });
    }

    function profilePrompt() {
      return Object.freeze({
        action: t('home.profilePromptAction'),
        body: t('home.profilePromptBody'),
        title: t('home.profilePromptTitle'),
      });
    }

    function careLabels() {
      return Object.freeze({
        acknowledge: t('home.care.acknowledge'),
        open: t('home.care.open'),
        remove: t('home.care.remove'),
        report: t('home.care.report'),
      });
    }

    function familyRelay(input) {
      const value = input || {};
      const from = String(value.from || '').trim();
      return Object.freeze({
        body: String(value.body || '').trim() || t('home.care.demoRelay', {
          companion: String(value.companion || '').trim(),
        }),
        title: from
          ? t('home.care.familyRelayFrom', { name: from })
          : t('home.care.familyRelayTitle'),
      });
    }

    function walkActivity(input) {
      const value = input || {};
      const owner = String(value.owner || '').trim() || t('home.care.familyFallback');
      const gap = Math.max(0, Number(value.gap) || 0);
      return Object.freeze({
        body: gap > 0
          ? t('home.care.walkGap', { count: Math.ceil(gap) })
          : t('home.care.walkComplete'),
        title: t('home.care.walkTitle', { name: owner }),
      });
    }

    function familyActivity(input) {
      const value = input || {};
      const owner = String(value.owner || '').trim() || t('home.care.familyFallback');
      const title = String(value.title || '').trim() || t('home.care.activityFallback');
      return Object.freeze({
        body: t('home.care.activityProgress', { title }),
        title: t('home.care.activityTitle', { name: owner }),
      });
    }

    function upcomingVisit(input) {
      const value = input || {};
      const title = String(value.title || '').trim() || t('home.care.visitFallback');
      return Object.freeze({
        body: t('home.care.visitNote', {
          companion: String(value.companion || '').trim(),
          date: String(value.date || '').trim(),
        }),
        title: t('home.care.visitSoon', { title }),
      });
    }

    return Object.freeze({
      authMessage,
      callHint,
      callStatus,
      careLabels,
      creditConfirmation,
      familyActivity,
      familyRelay,
      planConfirmation,
      planLabel,
      planName,
      planSummary,
      profilePrompt,
      purchaseButton,
      purchaseReceipt,
      queueCard,
      subscriptionCta,
      upcomingVisit,
      voiceRuntimeCaption,
      voiceRuntimeText,
      walkActivity,
    });
  }

  return Object.freeze({
    createAppRendererCopy,
  });
}));
