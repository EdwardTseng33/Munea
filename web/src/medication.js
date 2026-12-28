/* Munea medication adherence service.
   Reminder definitions stay in munea.meds / routine_reminders; this service owns
   each scheduled dose occurrence so Home, Status and notification actions share
   one durable record. */
(function (global) {
  'use strict';

  const STORE_PREFIX = 'munea.medicationDoses.v1.';
  const LEGACY_PREFIX = 'munea.medDone.';
  const MIGRATION_PREFIX = 'munea.medicationDoses.migrated.v1.';
  const LEGACY_GENERIC_MEDICATION_NAME = '藥';
  const VALID_STATUS = new Set(['scheduled', 'taken', 'snoozed', 'skipped', 'missed']);
  // 上次登入的人用的是哪一份用藥紀錄（只記分區名，不記藥名或紀錄）。2026-11-26 Edward：
  // 「狀態頁一點進去先是舊的樣子，過幾秒才換成新的」——開 App 時登入要幾秒才確認，這幾秒原本讀的是
  // 「訪客」那一份，用藥卡先寫「尚未服用」再跳成「都完成了」。現在這幾秒先讀上次那個人的。
  // 只讀不送：post 要等 configure() 接上才有。確認其實沒登入時 app.js 會換回訪客；
  // 登出／換帳號時 app.js 的帳號清理（munea. 開頭全清）會連這把鑰匙一起清掉，下一個人看不到。
  const LAST_SCOPE_KEY = 'munea.medicationScope.last.v1';
  function rememberedScope() {
    try { return localStorage.getItem(LAST_SCOPE_KEY) || 'guest'; } catch (e) { return 'guest'; }
  }
  let scope = rememberedScope();
  let post = null;
  let medsProvider = () => [];
  let configured = false;
  let syncPromise = Promise.resolve();

  function t(key, fallback) {
    return global.MuneaI18n
      ? global.MuneaI18n.t(key, null, fallback)
      : fallback;
  }

  function localizedFallback(key, fallback) {
    return Object.freeze({
      localized: t(key, fallback),
      fallback,
    });
  }

  function genericMedicationName() {
    return t('medication.genericName', 'Medication');
  }

  function safeScope(value) {
    return encodeURIComponent(String(value || 'guest').trim() || 'guest');
  }

  function dateKey(value) {
    const d = value instanceof Date ? value : (value ? new Date(value + 'T12:00:00') : new Date());
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function storeKey() { return STORE_PREFIX + safeScope(scope); }

  function loadStore() {
    try {
      const value = JSON.parse(localStorage.getItem(storeKey()) || '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch (e) { return {}; }
  }

  function saveStore(value) {
    try { localStorage.setItem(storeKey(), JSON.stringify(value || {})); } catch (e) {}
  }

  function medIdentity(med) {
    return String((med && (med.id || med.reminderId)) || (med && med.name) || 'medication');
  }

  function medicationStartStore() {
    try {
      const value = JSON.parse(localStorage.getItem('munea.medStartDates.v1') || '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch (e) { return {}; }
  }

  function scheduledOn(med, day, starts) {
    med = med || {};
    const identity = medIdentity(med) + '|' + String(med.time || '');
    const shared = global.MuneaMedicationScheduleI18n;   // 跟鬧鐘同一套換算
    const duration = shared && shared.durationDays ? shared.durationDays(med.days)
      : Number((String(med.days || '').match(/(\d+)/) || [])[1]) || null;
    const finite = !!(duration || med.endDate || med.end_date);
    let start = med.startDate || med.start_date || starts[identity];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(start || '')) || (finite && start === '2000-01-01')) {
      // Legacy long-term medicines predate this field and must keep their history.
      // Finite treatments start when first created unless an explicit date exists.
      start = finite ? dateKey() : '2000-01-01';
      starts[identity] = start;
    }
    if (day < start) return false;
    let end = med.endDate || med.end_date || null;
    if (!end) {
      if (duration) {
        const value = new Date(start + 'T12:00:00');
        value.setDate(value.getDate() + duration - 1);
        end = dateKey(value);
      }
    }
    if (end && day > end) return false;
    const weekdays = Array.isArray(med.weekdays) ? med.weekdays : [];
    if (weekdays.length) {
      const value = new Date(day + 'T12:00:00');
      const jsDay = value.getDay();
      const isoDay = ((jsDay + 6) % 7) + 1;
      const numeric = weekdays.map(Number).filter(Number.isFinite);
      const usesJsDays = numeric.includes(0);
      if (!numeric.includes(usesJsDays ? jsDay : isoDay)) return false;
    }
    return true;
  }

  function doseKey(day, med, slot) {
    return [day, medIdentity(med), String(slot || '').trim()].join('|');
  }

  // 四個餐別今天幾點該吃（跟 notify.js slotTime 同一套：作息時間前後半小時）
  function mealMinutes(index) {
    let routine = {};
    try { routine = JSON.parse(localStorage.getItem('munea.routine') || '{}') || {}; } catch (e) {}
    const parts = String(routine['blds'[index]] || ['07:30', '12:00', '18:00', '22:00'][index]).split(':').map(Number);
    return (((parts[0] || 0) * 60 + (parts[1] || 0) + (index === 3 ? -30 : 30)) + 1440) % 1440;
  }

  function slotsFor(meds, day) {
    const out = [];
    const starts = medicationStartStore();
    (Array.isArray(meds) ? meds : []).forEach(med => {
      if (!scheduledOn(med, day, starts)) return;
      String((med && med.time) || '').split('、').forEach(raw => {
        const slot = raw.trim();
        if (!slot) return;
        out.push({
          doseKey: doseKey(day, med, slot),
          legacyKey: slot + '|' + (med.name || LEGACY_GENERIC_MEDICATION_NAME),
          reminderId: med.id || med.reminderId || null,
          medicationName: med.name || genericMedicationName(),
          slot,
          scheduledDate: day,
          photo: med.photo || '',
        });
      });
    });
    try { localStorage.setItem('munea.medStartDates.v1', JSON.stringify(starts)); } catch (e) {}
    const order = [
      localizedFallback('medication.slot.afterBreakfast', '早餐後'),
      localizedFallback('medication.slot.afterLunch', '午餐後'),
      localizedFallback('medication.slot.afterDinner', '晚餐後'),
      localizedFallback('medication.slot.bedtime', '睡前'),
    ];
    const mealOrder = (slot) => order.findIndex(({ fallback, localized }) => (
      slot === fallback || slot === localized
    ));
    // 有自己選的時間（「07:00」）時，全部照幾點排；睡前過了半夜的仍算那天最後一次
    const shared = global.MuneaMedicationScheduleI18n;
    const own = !!(shared && shared.minutesOf) && out.some(dose => shared.minutesOf(dose.slot) !== null);
    const slotOrder = (slot) => {
      const meal = mealOrder(slot);
      if (!own) return meal;
      if (meal < 0) return shared.minutesOf(slot) === null ? -1 : shared.minutesOf(slot);
      const due = mealMinutes(meal);
      return meal === 3 && due < 720 ? due + 1440 : due;
    };
    out.sort((a, b) => {
      const ai = slotOrder(a.slot), bi = slotOrder(b.slot);
      if (ai === bi) return a.medicationName.localeCompare(b.medicationName, 'zh-Hant');
      return (ai < 0 ? 9999 : ai) - (bi < 0 ? 9999 : bi);
    });
    return out;
  }

  function normalizeEvent(event) {
    event = event || {};
    const status = VALID_STATUS.has(event.status) ? event.status : 'scheduled';
    return {
      id: event.id || null,
      personId: event.personId || scope,
      reminderId: event.reminderId || null,
      doseKey: String(event.doseKey || ''),
      medicationName: event.medicationName || genericMedicationName(),
      slot: event.slot || '',
      scheduledDate: event.scheduledDate || dateKey(),
      scheduledAt: event.scheduledAt || null,
      expectedCount: Math.max(0, Number(event.expectedCount) || 0),
      status,
      takenAt: status === 'taken' ? (event.takenAt || new Date().toISOString()) : null,
      source: event.source || 'app',
      timezone: event.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Taipei',
      updatedAt: event.updatedAt || new Date().toISOString(),
    };
  }

  function legacyMap(day) {
    try {
      const value = JSON.parse(localStorage.getItem(LEGACY_PREFIX + day) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (e) { return {}; }
  }

  function updateLegacy(event) {
    if (!event || !event.scheduledDate) return;
    const map = legacyMap(event.scheduledDate);
    const legacyKey = event.slot + '|' + event.medicationName;
    if (event.status === 'taken') map[legacyKey] = true;
    else delete map[legacyKey];
    try { localStorage.setItem(LEGACY_PREFIX + event.scheduledDate, JSON.stringify(map)); } catch (e) {}
  }

  function emit(event) {
    try { global.dispatchEvent(new CustomEvent('munea:medication-change', { detail: event || {} })); } catch (e) {}
  }

  function ensureDay(meds, dayValue) {
    const day = dateKey(dayValue);
    const doses = slotsFor(meds, day);
    const store = loadStore();
    const legacy = legacyMap(day);
    let changed = false;
    doses.forEach(dose => {
      const current = store[dose.doseKey];
      if (!current) {
        store[dose.doseKey] = normalizeEvent({
          ...dose,
          personId: scope,
          expectedCount: doses.length,
          status: legacy[dose.legacyKey] ? 'taken' : 'scheduled',
          takenAt: legacy[dose.legacyKey] ? new Date(day + 'T12:00:00').toISOString() : null,
          source: legacy[dose.legacyKey] ? 'legacy-import' : 'schedule',
        });
        changed = true;
      } else if (!current.expectedCount) {
        store[dose.doseKey] = normalizeEvent({ ...current, expectedCount: doses.length });
        changed = true;
      }
    });
    if (changed) saveStore(store);
    return doses.map(dose => ({ ...dose, ...(store[dose.doseKey] || {}) }));
  }

  function dayEvents(meds, dayValue) {
    const day = dateKey(dayValue);
    const scheduled = slotsFor(meds, day);
    const store = loadStore();
    const existing = Object.values(store).filter(event => event && event.scheduledDate === day);
    if (day === dateKey() && scheduled.length) return ensureDay(meds, day);
    if (existing.length) return existing;
    if (Object.keys(legacyMap(day)).length && scheduled.length) return ensureDay(meds, day);
    return [];
  }

  function daySummary(dayValue, meds) {
    const day = dateKey(dayValue);
    const events = dayEvents(meds || medsProvider(), day);
    if (!events.length) return null;
    const taken = events.filter(event => event.status === 'taken').length;
    const skipped = events.filter(event => event.status === 'skipped').length;
    const missed = events.filter(event => event.status === 'missed').length;
    const expected = Math.max(events.length, ...events.map(event => Number(event.expectedCount) || 0));
    return {
      day,
      expected,
      taken,
      skipped,
      missed,
      pending: Math.max(0, expected - taken - skipped - missed),
      status: taken >= expected && expected > 0 ? 'full' : (taken > 0 ? 'partial' : (missed > 0 ? 'miss' : 'pending')),
      events,
    };
  }

  // ── 待送清單（2026-12-09）──
  // 以前存雲端那一下失敗（主機出錯、逾時、沒網路）就靜靜丟掉：手機上記了「吃了」，雲端沒收到，家人那邊看不到。
  // 現在失敗的那筆收進待送清單（照登入的人分開存、訪客不存），在這些時機補送：
  // 回到前景、網路恢復、下一次 configure()、下一次有任何一筆存成功之後。
  // 主機端是覆寫式——同一個人同一筆 doseKey 只有一列（engine/supabase_adapter.py save_medication_dose 的
  // on_conflict=account_id,person_id,dose_key），所以重送不會多一筆；但主機不比新舊、後到的就蓋掉先到的，
  // 所以這裡同一筆只留最新狀態，雲端已經有更新的狀態時（mergeRemote）也把清單裡那筆舊的拿掉。
  // 上限 200 筆（超過丟最舊的）；放超過 7 天不再送。
  // 登出／換帳號時 app.js 的帳號清理（munea. 開頭全清）會連這份一起清掉。
  const OUTBOX_PREFIX = 'munea.medicationOutbox.v1.';
  const OUTBOX_MAX = 200;
  const OUTBOX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const OUTBOX_AUTO_QUIET_MS = 30 * 1000;
  let outboxFailedAt = 0;
  let outboxFlush = null;

  function outboxKey(owner) { return OUTBOX_PREFIX + safeScope(owner); }

  // 待送的那筆被放棄（過期、超過上限、主機明確不收、手機存不進去）時留一行診斷：
  // 手機畫面還寫著「吃了」、雲端卻沒有，至少之後查得到是哪一種原因。
  function noteOutboxDrop(reason, count) {
    try { if (global.console && typeof global.console.warn === 'function') global.console.warn('[medication] outbox dropped', reason, count || 1); } catch (e) {}
  }

  function saveOutbox(owner, box) {
    if (!owner || owner === 'guest') return;
    try {
      const keys = Object.keys(box || {});
      if (!keys.length) { localStorage.removeItem(outboxKey(owner)); return; }
      if (keys.length > OUTBOX_MAX) {
        keys.sort((a, b) => (Number(box[a].queuedAt) || 0) - (Number(box[b].queuedAt) || 0));
        keys.slice(0, keys.length - OUTBOX_MAX).forEach(key => { delete box[key]; });
        noteOutboxDrop('over-limit', keys.length - OUTBOX_MAX);
      }
      localStorage.setItem(outboxKey(owner), JSON.stringify(box));
    } catch (e) { noteOutboxDrop('storage-failed', Object.keys(box || {}).length); }
  }

  function loadOutbox(owner) {
    if (!owner || owner === 'guest') return {};
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(outboxKey(owner)) || '{}'); } catch (e) { raw = null; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const now = Date.now();
    const box = {};
    let dropped = 0;
    Object.keys(raw).forEach(key => {
      const entry = raw[key];
      const usable = entry && entry.dose && entry.dose.doseKey === key
        && now - (Number(entry.queuedAt) || 0) <= OUTBOX_TTL_MS;
      if (usable) box[key] = entry;
      else dropped += 1;
    });
    if (dropped) { noteOutboxDrop('expired-or-invalid', dropped); saveOutbox(owner, box); }
    return box;
  }

  function queueOutbox(owner, event) {
    if (!owner || owner === 'guest' || owner !== scope || !event || !event.doseKey) return;
    // 純排程的空白紀錄（還沒有人按過）不排隊：它不帶任何動作，下次 configure() 本來就會把今天的重送一次；
    // 排了反而可能晚點把另一支手機按的「吃了」蓋回「還沒吃」。
    if (event.status === 'scheduled' && event.source === 'schedule') return;
    const box = loadOutbox(owner);
    const current = box[event.doseKey];
    if (current && String(current.dose.updatedAt || '') > String(event.updatedAt || '')) return;
    box[event.doseKey] = { dose: event, queuedAt: Date.now(), triedAt: 0 };
    saveOutbox(owner, box);
  }

  // 這筆（或同一筆更新的狀態）已經有結果了 → 清單裡同一筆、不比它新的那筆不用再送。
  function settleOutbox(owner, event) {
    if (!owner || owner === 'guest' || !event || !event.doseKey) return;
    const box = loadOutbox(owner);
    const current = box[event.doseKey];
    if (!current || String(current.dose.updatedAt || '') > String(event.updatedAt || '')) return;
    delete box[event.doseKey];
    saveOutbox(owner, box);
  }

  function outboxSize() { return Object.keys(loadOutbox(scope)).length; }

  // 一筆一筆補送：沒試過的先、試過的排後面（一筆送不出去的不會永遠擋住後面的）。
  // 有一筆沒送到就先停——多半是還沒網路，剩下的等下一次時機。
  async function drainOutbox(owner) {
    let delivered = 0;
    const tried = {};
    for (;;) {
      if (!post || owner === 'guest' || owner !== scope) break;
      const box = loadOutbox(owner);
      const key = Object.keys(box).filter(k => !tried[k]).sort((a, b) => (
        ((Number(box[a].triedAt) || 0) - (Number(box[b].triedAt) || 0))
        || ((Number(box[a].queuedAt) || 0) - (Number(box[b].queuedAt) || 0))
      ))[0];
      if (!key) break;
      tried[key] = true;
      const dose = box[key].dose;
      let result = null;
      try { result = await post({ action: 'save', dose }); } catch (e) { result = null; }
      if (owner !== scope) break;
      if (!result) {
        const latest = loadOutbox(owner);
        if (latest[key]) { latest[key].triedAt = Date.now(); saveOutbox(owner, latest); }
        outboxFailedAt = Date.now();
        break;
      }
      // 主機明確回「不收」（ok:false）也拿掉：再送幾次都一樣。
      settleOutbox(owner, dose);
      if (result.ok !== false) delivered += 1;
      else noteOutboxDrop('rejected', 1);
    }
    return delivered;
  }

  // 補送之前先看一眼雲端：App 一直開著、只是回到前景或網路恢復時，另一支手機可能已經把同一筆改掉了。
  // 主機不比新舊（後到的蓋掉先到的），所以要先拉回來、讓 mergeRemote 把清單裡比較舊的那筆拿掉，才送剩下的。
  // 拉不到（多半還沒網路）就這一輪先不送，等下一次時機——寧可晚送，不可以蓋掉別人比較新的紀錄。
  async function pullBeforeResend(owner) {
    if (!post || owner === 'guest' || owner !== scope) return false;
    let result = null;
    try { result = await post(listRequest(35)); } catch (e) { result = null; }
    if (owner !== scope || !result || !Array.isArray(result.doses)) return false;
    mergeRemote(result.doses);
    return true;
  }

  // auto＝「剛有一筆存成功」順便補送：30 秒內才失敗過就不跟著每一筆重試。
  function flushOutbox(auto) {
    if (!post || scope === 'guest') return Promise.resolve(0);
    if (outboxFlush) return outboxFlush;
    if (auto === true && Date.now() - outboxFailedAt < OUTBOX_AUTO_QUIET_MS) return Promise.resolve(0);
    const owner = scope;
    if (!Object.keys(loadOutbox(owner)).length) return Promise.resolve(0);
    // 接在同一條佇列後面：補送和新的存檔不會交錯，後按的一定後到。
    const run = syncPromise.then(() => pullBeforeResend(owner)).then(fresh => {
      if (!fresh) { outboxFailedAt = Date.now(); return 0; }
      return drainOutbox(owner);
    }).catch(() => 0);
    const done = () => { if (outboxFlush === run) outboxFlush = null; };
    outboxFlush = run;
    syncPromise = run;
    run.then(done, done);
    return run;
  }

  function send(event) {
    if (!post || !event || scope === 'guest') return Promise.resolve(null);
    const owner = scope;
    syncPromise = syncPromise.then(() => post({ action: 'save', dose: event })).then(result => {
      if (!result) { queueOutbox(owner, event); return null; }
      settleOutbox(owner, event);
      if (result.ok !== false && owner === scope) flushOutbox(true);
      return result;
    }, () => { queueOutbox(owner, event); return null; }).catch(() => null);
    return syncPromise;
  }

  // 登入還沒確認（configure() 還沒跑）、手上讀的是「上次那個人」那份時，改紀錄的動作（吃了、稍後、略過、取消）
  // 一律先收著，等 configure() 確認現在是誰、拉完雲端之後才寫進「現在這個人」那份。
  // 不可以直接寫：萬一登入其實過期了，這一下就寫進上一個人的紀錄（2026-11-26）。
  // 也不可以直接丟：從通知按「吃了」把 App 叫起來時，動作常常就落在這幾秒裡。
  let pendingWrites = [];
  function holdingForIdentity() { return !configured && scope !== 'guest'; }
  function replayPendingWrites() {
    const queued = pendingWrites;
    pendingWrites = [];
    queued.forEach(item => { try { setStatus(item.dose, item.status, item.source); } catch (e) {} });
  }

  function setStatus(dose, status, source) {
    if (!dose || !dose.doseKey || !VALID_STATUS.has(status)) return null;
    if (holdingForIdentity()) {
      pendingWrites.push({ dose: { ...dose }, status, source });
      return null;
    }
    const store = loadStore();
    // 舊通知、舊畫面手上可能還是收成一份之前的樣子：編號換成留下來的那個，當天總次數以存著的為準
    dose = { ...rekey(dose, medAliases(medsProvider())) };
    dose.expectedCount = (store[dose.doseKey] || {}).expectedCount || dose.expectedCount;
    if (store[dose.doseKey] && store[dose.doseKey].status === status) return store[dose.doseKey];
    const event = normalizeEvent({
      ...(store[dose.doseKey] || {}),
      ...dose,
      personId: scope,
      status,
      takenAt: status === 'taken' ? new Date().toISOString() : null,
      source: source || 'app',
      updatedAt: new Date().toISOString(),
    });
    store[event.doseKey] = event;
    saveStore(store);
    updateLegacy(event);
    emit(event);
    send(event);
    return event;
  }

  function markNext(meds, source) {
    const events = ensureDay(meds, dateKey());
    const next = events.find(event => event.status !== 'taken' && event.status !== 'skipped');
    return next ? setStatus(next, 'taken', source || 'home') : null;
  }

  function undoLast(meds, source) {
    const events = ensureDay(meds, dateKey()).filter(event => event.status === 'taken');
    const last = events[events.length - 1];
    return last ? setStatus(last, 'scheduled', source || 'undo') : null;
  }

  function toggleNext(meds, source) {
    const summary = daySummary(dateKey(), meds);
    if (summary && summary.expected > 0 && summary.taken >= summary.expected) return undoLast(meds, source || 'status');
    return markNext(meds, source || 'status');
  }

  function findDose(meds, legacyKey, dayValue) {
    return ensureDay(meds, dayValue || dateKey()).find(event => event.legacyKey === legacyKey || (event.slot + '|' + event.medicationName) === legacyKey) || null;
  }

  // ── 同一種藥收成一份（2026-12-24）──
  // 舊版會把同一種藥存成兩份（手機編號＋資料庫編號），打的勾分別記在兩個編號底下。
  // app.js 合併時只留一個編號、其他的記在 med.cloudId／med.aliases，這裡照它把打卡紀錄歸到同一筆。
  function medAliases(meds) {
    const map = {};
    (Array.isArray(meds) ? meds : []).forEach(med => {
      if (!med || !med.id) return;
      [med.cloudId].concat(med.aliases || []).forEach(old => {
        if (old && String(old) !== String(med.id)) map[String(old)] = String(med.id);
      });
      // 很舊、沒有編號的藥記在「藥名|時段」底下；同名的可能不只一種，所以連時段一起對
      if (med.nameKey) [med.time].concat(String(med.time || '').split('、')).forEach(slot => {
        map[med.nameKey + '|' + String(slot || '').trim()] = String(med.id);
      });
    });
    return map;
  }

  function rekey(value, aliases) {
    const parts = String((value && value.doseKey) || '').split('|');
    const id = parts.length > 2 ? aliases[parts[1] + '|' + parts[2]] || aliases[parts[1]] : '';
    if (!id) return value;
    parts[1] = id;
    return { ...value, doseKey: parts.join('|'), reminderId: id };
  }

  // 有人按過的才算數；排程先放的空白、過了時間自動記的「沒吃」都不是人按的
  function pressed(event) {
    return !(event.status === 'scheduled' && event.source === 'schedule') && event.source !== 'missed-reconciliation';
  }

  // 同一次吃藥有兩筆紀錄時留哪一筆：按過的贏、吃了的贏；兩筆都按過就看晚的。之後才按「取消」的照他的意思。
  function pickDose(a, b) {
    if (pressed(a) !== pressed(b)) return pressed(a) ? a : b;
    const late = String(b.updatedAt || '') >= String(a.updatedAt || '') ? b : a;
    const early = late === b ? a : b;
    return early.status === 'taken' && late.status !== 'taken' && late.status !== 'scheduled' ? early : late;
  }

  function foldDoses(events, aliases) {
    const doses = {};
    const folded = {};
    events.forEach(raw => {
      const event = rekey(raw, aliases);
      if (!event || !event.doseKey) return;
      const other = doses[event.doseKey];
      if (other) folded[event.scheduledDate] = (folded[event.scheduledDate] || 0) + 1;
      doses[event.doseKey] = other ? pickDose(other, event) : event;
    });
    // 那天的「總共幾次」以前把兩份都算進去，合掉幾筆就少幾次，不然會永遠停在 1／2
    Object.keys(folded).forEach(day => {
      const same = Object.values(doses).filter(event => event.scheduledDate === day);
      same.forEach(event => {
        doses[event.doseKey] = { ...event, expectedCount: Math.max(same.length, (Number(event.expectedCount) || 0) - folded[day]) };
      });
    });
    return doses;
  }

  function adoptStartDates(aliases) {
    const starts = medicationStartStore();
    let changed = false;
    Object.keys(starts).forEach(key => {
      const at = key.indexOf('|');
      const id = at > 0 ? aliases[key] || aliases[key.slice(0, at)] : '';
      if (!id) return;
      const next = id + key.slice(at);
      if (!starts[next] || String(starts[key]) < String(starts[next])) starts[next] = starts[key];
      delete starts[key];
      changed = true;
    });
    if (changed) { try { localStorage.setItem('munea.medStartDates.v1', JSON.stringify(starts)); } catch (e) {} }
  }

  // quiet：configure() 自己會先拉雲端、再送今天的，這裡就不搶先送
  function adoptMedicationIds(quiet) {
    if (holdingForIdentity()) return;   // 還不確定現在是誰：configure() 確認後會再做一次
    const aliases = medAliases(medsProvider());
    if (!Object.keys(aliases).length) return;
    adoptStartDates(aliases);
    const before = loadStore();
    const moved = Object.keys(before).filter(key => rekey({ doseKey: key }, aliases).doseKey !== key);
    if (moved.length) saveStore(foldDoses(Object.values(before), aliases));
    const box = loadOutbox(scope);
    const queued = Object.keys(box).filter(key => rekey({ doseKey: key }, aliases).doseKey !== key);
    queued.forEach(key => {
      const dose = rekey(box[key].dose, aliases);
      const other = box[dose.doseKey];
      box[dose.doseKey] = { ...box[key], dose: other ? pickDose(other.dose, dose) : dose };
      delete box[key];
    });
    if (queued.length) saveOutbox(scope, box);
    if (!moved.length || !post || quiet === true) return;
    // 今天的勾搬到留下來的編號之後，雲端那筆也要跟著對
    const after = loadStore();
    const today = dateKey();
    new Set(moved.map(key => rekey({ doseKey: key }, aliases).doseKey)).forEach(key => {
      if (after[key] && after[key].scheduledDate === today && pressed(after[key])) send(after[key]);
    });
    emit({ source: 'cloud-refresh' });
  }

  // 一筆變成兩筆時（app.js separateRepeatedReminders、renewWantedReminder）：今天按過的、療程開始日，新的那筆也要有
  function copyMedicationRecords(fromId, med) {
    if (!med || !med.id) return;
    const starts = medicationStartStore();
    const from = fromId + '|' + String(med.time || ''), to = medIdentity(med) + '|' + String(med.time || '');
    if (starts[from] && !starts[to]) {
      starts[to] = starts[from];
      try { localStorage.setItem('munea.medStartDates.v1', JSON.stringify(starts)); } catch (e) {}
    }
    const today = dateKey();
    const store = loadStore();
    const copied = [];
    String(med.time || '').split('、').map(slot => slot.trim()).filter(Boolean).forEach(slot => {
      const old = store[[today, fromId, slot].join('|')];
      const key = doseKey(today, med, slot);
      if (!old || !pressed(old) || (store[key] && pressed(store[key]))) return;
      store[key] = normalizeEvent({ ...old, id: null, doseKey: key, reminderId: med.id });
      copied.push(store[key]);
    });
    if (!copied.length) return;
    saveStore(store);
    if (post && !holdingForIdentity()) copied.forEach(send);
    emit({ source: 'cloud-refresh' });
  }

  // 自己選的時間改了（07:00 → 08:00）：今天已經按過「吃了」的跟著搬，不然到了新時間會再叫他吃一次
  function moveSlot(med, fromSlot) {
    const slot = String((med && med.time) || '').trim();
    if (!med || !med.id || !slot || slot === fromSlot) return;
    const starts = medicationStartStore();
    const oldStart = med.id + '|' + fromSlot;
    if (starts[oldStart]) {
      starts[med.id + '|' + slot] = starts[oldStart];
      delete starts[oldStart];
      try { localStorage.setItem('munea.medStartDates.v1', JSON.stringify(starts)); } catch (e) {}
    }
    const store = loadStore();
    const old = store[doseKey(dateKey(), med, fromSlot)];
    if (!old) return;
    delete store[old.doseKey];
    const legacy = legacyMap(old.scheduledDate);
    delete legacy[old.slot + '|' + old.medicationName];
    try { localStorage.setItem(LEGACY_PREFIX + old.scheduledDate, JSON.stringify(legacy)); } catch (e) {}
    if (!pressed(old)) { saveStore(store); return; }
    const event = normalizeEvent({ ...old, id: null, doseKey: doseKey(dateKey(), med, slot), slot, updatedAt: new Date().toISOString() });
    store[event.doseKey] = event;
    saveStore(store);
    updateLegacy(event);
    if (!holdingForIdentity()) send(event);
  }

  function mergeRemote(events) {
    if (!Array.isArray(events) || !events.length) return;
    const store = loadStore();
    const box = loadOutbox(scope);
    let boxChanged = false;
    const aliases = medAliases(medsProvider());
    const folding = Object.keys(aliases).length > 0;
    (folding ? Object.values(foldDoses(events.map(normalizeEvent), aliases)) : events).forEach(raw => {
      const event = normalizeEvent(raw);
      if (!event.doseKey) return;
      const local = store[event.doseKey];
      const queued = box[event.doseKey];
      // 收成一份的藥，雲端還留著另一個編號的空白紀錄：不能把手機上打的勾蓋掉
      if (folding && local && pressed(local) && !pressed(event)) return;
      // 手機上這筆還有動作沒送到雲端時，雲端那筆純排程的空白紀錄（還沒人按過）不能把它蓋掉。
      if (queued && local && event.status === 'scheduled' && event.source === 'schedule') return;
      if (!local || local.source === 'schedule' || String(event.updatedAt || '') >= String(local.updatedAt || '')) {
        store[event.doseKey] = event;
        updateLegacy(event);
        // 雲端已經有比手機新的狀態（另一支手機改過、或那筆其實送到了）→ 清單裡舊的那筆不再送，免得蓋回去。
        if (queued) { delete box[event.doseKey]; boxChanged = true; }
      }
    });
    saveStore(store);
    if (boxChanged) saveOutbox(scope, box);
    emit({ source: 'cloud-refresh' });
  }

  function reconcileMissed() {
    const today = dateKey();
    const store = loadStore();
    const changed = [];
    Object.keys(store).forEach(key => {
      const current = store[key];
      if (!current || current.scheduledDate >= today || !['scheduled', 'snoozed'].includes(current.status)) return;
      const event = normalizeEvent({
        ...current,
        status: 'missed',
        takenAt: null,
        source: 'missed-reconciliation',
        updatedAt: new Date().toISOString(),
      });
      store[key] = event;
      updateLegacy(event);
      changed.push(event);
    });
    if (changed.length) {
      saveStore(store);
      changed.forEach(event => { emit(event); send(event); });
    }
    return changed;
  }

  function listRequest(days) {
    const end = dateKey();
    const startDate = new Date(end + 'T12:00:00');
    startDate.setDate(startDate.getDate() - Math.max(1, Number(days) || 35) + 1);
    return { action: 'list', personId: scope, startDate: dateKey(startDate), endDate: end, limit: 1000 };
  }

  async function refresh(days) {
    if (!post || scope === 'guest') return [];
    const result = await post(listRequest(days));
    const events = result && Array.isArray(result.doses) ? result.doses : [];
    mergeRemote(events);
    return events;
  }

  function migrateLegacy(meds) {
    const marker = MIGRATION_PREFIX + safeScope(scope);
    try { if (localStorage.getItem(marker) === '1') return; } catch (e) {}
    const today = new Date();
    for (let offset = 34; offset >= 0; offset -= 1) {
      const d = new Date(today);
      d.setDate(d.getDate() - offset);
      const day = dateKey(d);
      if (Object.keys(legacyMap(day)).length) ensureDay(meds, day);
    }
    try { localStorage.setItem(marker, '1'); } catch (e) {}
  }

  function configure(options) {
    options = options || {};
    scope = String(options.scope || 'guest');
    try {
      if (scope !== 'guest') localStorage.setItem(LAST_SCOPE_KEY, scope);
      else localStorage.removeItem(LAST_SCOPE_KEY);
    } catch (e) {}
    post = typeof options.post === 'function' ? options.post : null;
    medsProvider = typeof options.meds === 'function' ? options.meds : medsProvider;
    configured = true;
    adoptMedicationIds(true);
    const meds = medsProvider();
    migrateLegacy(meds);
    ensureDay(meds, dateKey());
    emit({ source: 'configured', scope });
    // Pull first so a stale local "scheduled" record cannot overwrite a dose
    // already marked taken on another device. The final upserts are idempotent.
    return refresh(35).catch(() => []).then(() => {
      reconcileMissed();
      replayPendingWrites();
      const today = ensureDay(medsProvider(), dateKey());
      return Promise.all(today.map(send)).then(() => {
        // 之前沒送到雲端的補送一次；不等它送完，畫面先拿到今天的紀錄。
        flushOutbox();
        return dayEvents(medsProvider(), dateKey());
      });
    });
  }

  // 回到前景、網路恢復時，把還沒送到雲端的補送出去。
  try {
    const doc = global.document;
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible') flushOutbox(); });
    }
    if (typeof global.addEventListener === 'function') global.addEventListener('online', () => { flushOutbox(); });
  } catch (e) {}

  global.MuneaMedication = {
    configure,
    dateKey,
    slotsFor,
    ensureDay,
    dayEvents,
    daySummary,
    markNext,
    undoLast,
    toggleNext,
    findDose,
    setStatus,
    refresh,
    reconcileMissed,
    adoptMedicationIds,
    copyMedicationRecords,
    moveSlot,
    configured: () => configured,
    scope: () => scope,
    pendingWrites: () => pendingWrites.length,
    flushOutbox: () => flushOutbox(),
    outboxSize,
  };
})(window);
