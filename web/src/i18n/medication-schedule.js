(function (root, factory) {
  'use strict';

  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MuneaMedicationScheduleI18n = Object.freeze({ ...api });
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SLOT_IDS = Object.freeze([
    'after-breakfast',
    'after-lunch',
    'after-dinner',
    'bedtime',
  ]);
  const SLOT_KEYS = Object.freeze({
    'after-breakfast': 'medication.slot.afterBreakfast',
    'after-lunch': 'medication.slot.afterLunch',
    'after-dinner': 'medication.slot.afterDinner',
    bedtime: 'medication.slot.bedtime',
  });
  const LEGACY_ZH_LABELS = Object.freeze({
    'after-breakfast': '早餐後',
    'after-lunch': '午餐後',
    'after-dinner': '晚餐後',
    bedtime: '睡前',
  });
  const ALIASES = Object.freeze({
    'after-breakfast': [
      'after-breakfast', '早餐後', '早餐', 'after breakfast', '朝食後',
      'después del desayuno', 'despues del desayuno',
    ],
    'after-lunch': [
      'after-lunch', '午餐後', '午餐', 'after lunch', '昼食後',
      'después del almuerzo', 'despues del almuerzo',
    ],
    'after-dinner': [
      'after-dinner', '晚餐後', '晚餐', 'after dinner', '夕食後',
      'después de la cena', 'despues de la cena',
    ],
    bedtime: [
      'bedtime', '睡前', 'before bed', '就寝前', 'antes de dormir',
    ],
  });
  const DURATION_ALIASES = Object.freeze({
    '長期': [
      '長期', 'long-term', 'long term', '长期', '長期間', 'largo plazo',
    ],
    '每天': [
      '每天', 'daily', 'every day', '每日', 'todos los días', 'cada día',
    ],
    '1 天': [
      '一次', '1次', '1 次', 'once', 'one time', '1回', '一回', 'una vez',
    ],
  });

  function comparable(value) {
    return String(value || '')
      .trim()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ');
  }

  const ALIAS_TO_ID = new Map();
  for (const [slotId, aliases] of Object.entries(ALIASES)) {
    for (const alias of aliases) ALIAS_TO_ID.set(comparable(alias), slotId);
  }

  function normalizeSlot(value) {
    return ALIAS_TO_ID.get(comparable(value)) || null;
  }

  // 自己選的時間（2026-12-28）：時段直接寫「07:00」。不是時間就回空字串。
  function clockSlot(value) {
    const m = /^([01]?\d|2[0-3])[:：]([0-5]\d)$/.exec(String(value || '').trim());
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
  }
  function minutesOf(clock) {
    const text = clockSlot(clock);
    return text ? Number(text.slice(0, 2)) * 60 + Number(text.slice(3)) : null;
  }
  // 舊版 App 只認四個餐別，看到「07:00」會讓整顆藥從清單消失：存上雲端時寫最接近的那一餐，實際時間另外存。
  // meals＝[{ label: '早餐後', time: '08:00' }, …]
  function nearestMeal(clock, meals) {
    const at = minutesOf(clock);
    let best = '', gap = Infinity;
    (meals || []).forEach((meal) => {
      const due = minutesOf(meal.time);
      if (at === null || due === null) return;
      const raw = Math.abs(due - at);
      const distance = Math.min(raw, 1440 - raw);
      if (distance < gap) { best = meal.label; gap = distance; }
    });
    return best;
  }

  // 1.0.80 以前的鬧鐘只認 7、14、30、90 天：「1 天」「60 天」會每天響不停，「17 天」只響 7 天。
  // 雲端的 days 寫它認得、又不會比實際早停的那一格；真正的天數另外放 courseDays。
  // lead＝幾天後才開始（舊版看不到開始日，從今天就算起）。超過 90 天只能寫長期。
  function daysForOldApp(days, lead) {
    const count = durationDays(days);
    if (!count) return days || '長期';
    const fits = [7, 14, 30, 90].find((n) => n >= count + Math.max(0, lead || 0));
    return fits ? `${fits} 天` : '長期';
  }

  const DURATION_ALIAS_TO_STORAGE = new Map();
  for (const [storageValue, aliases] of Object.entries(DURATION_ALIASES)) {
    for (const alias of aliases) {
      DURATION_ALIAS_TO_STORAGE.set(comparable(alias), storageValue);
    }
  }

  function normalizeDuration(value) {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const known = DURATION_ALIAS_TO_STORAGE.get(comparable(raw));
    if (known) return known;
    const days = spokenDays(comparable(raw));
    return days ? `${days} 天` : raw;
  }

  // 她在電話裡會寫成「五天」「兩週」「1個月」：都換成天數
  const DIGITS = '零一二三四五六七八九';
  function spokenNumber(text) {
    if (/^\d+$/.test(text)) return Number(text);
    const zh = text.replace(/[兩两]/g, '二');
    const at = zh.indexOf('十');
    if (at < 0) return zh.length === 1 ? DIGITS.indexOf(zh) : 0;
    return (at ? DIGITS.indexOf(zh.slice(0, at)) : 1) * 10 + (at < zh.length - 1 ? DIGITS.indexOf(zh.slice(at + 1)) : 0);
  }
  function spokenDays(text) {
    if (/^半個?月$/.test(text)) return 15;
    const m = text.match(/^(\d{1,3}|[一二兩两三四五六七八九]?十?[一二兩两三四五六七八九]?)\s*(?:(天|日(?:間)?|days?|dias?)|(個?星期|個?禮拜|週間?|周|weeks?|semanas?)|(個月|[かカヶヵ]月間?|months?|mes(?:es)?))$/);
    if (!m || !m[1]) return 0;
    const count = spokenNumber(m[1]);
    return count > 0 ? count * (m[2] ? 1 : m[3] ? 7 : 30) : 0;
  }

  // 語音設藥的「吃多久」。看不懂回空字串，不存：以前「3」「只有一次」會默默當成長期，每天響不停。
  function spokenDuration(value) {
    const raw = String(value || '').trim();
    if (!raw) return '長期';
    const known = normalizeDuration(raw);
    if (known === '長期' || known === '每天' || durationDays(known)) return known;
    if (/^\d{1,3}$/.test(raw) && Number(raw) > 0) return `${Number(raw)} 天`;
    if (/隔[天日]|每[隔週周\d二兩三四五六七八九十]|每個?(?:星期|禮拜|月)/.test(raw)) return '';   // 隔天吃、每週吃：App 還排不出來
    const text = raw.replace(/[每一1]\s*[天日]\s*[一二兩三四\d]\s*次/g, '每天');   // 「一天三次」講的是次數，不是吃一天
    const inside = text.match(/[\d一二兩三四五六七八九十]{1,3}\s*(?:天|日|週|周|個?星期|個?禮拜|個月)/);
    const count = inside ? spokenDays(inside[0]) : 0;
    if (count) return `${count} 天`;
    if (/每[天日]|天天|長期|持續|一直|every ?day|daily|long|毎日|diari|todos los/i.test(text)) return '長期';
    return /^(?:只|就|僅|有|吃|要|提醒|這|一|單)*[這一單]+(?:次|天)(?:性|而已|就好)?$/.test(text) ? '1 天' : '';
  }

  // 療程有幾天：鬧鐘、清單、App 內的提醒都問這一個，才不會清單沒了、鬧鐘還在響。
  // 回 null＝沒有結束日。看不懂的寫法也當成長期：寧可多提醒，不要漏。
  function durationDays(value) {
    const match = /^(\d+) 天$/.exec(normalizeDuration(value) || '');
    return match && Number(match[1]) > 0 ? Number(match[1]) : null;
  }

  function rawSlotValues(medication) {
    const med = medication || {};
    const structured = med.slotIds || med.slot_ids || med.slots;
    if (Array.isArray(structured) && structured.length) return structured;
    return String(med.time || med.scheduleTime || med.schedule_time || '')
      .split(/[、,，;；/／]+/)
      .map((value) => value.trim())
      .filter(Boolean);
  }

  function scheduleSlots(medication) {
    const result = [];
    const seen = new Set();
    for (const raw of rawSlotValues(medication)) {
      const slotId = normalizeSlot(raw);
      const identity = slotId || `custom:${comparable(raw)}`;
      if (!identity || seen.has(identity)) continue;
      seen.add(identity);
      result.push(Object.freeze({
        id: slotId,
        storageValue: slotId || String(raw).trim(),
        custom: slotId === null,
        raw: String(raw).trim(),
      }));
    }
    return result.sort((left, right) => {
      const leftIndex = left.id ? SLOT_IDS.indexOf(left.id) : SLOT_IDS.length;
      const rightIndex = right.id ? SLOT_IDS.indexOf(right.id) : SLOT_IDS.length;
      if (leftIndex !== rightIndex) return leftIndex - rightIndex;
      return left.raw.localeCompare(right.raw);
    });
  }

  function displaySlot(value, translate) {
    const slotId = normalizeSlot(value);
    if (!slotId) return String(value || '').trim();
    const fallback = LEGACY_ZH_LABELS[slotId];
    return typeof translate === 'function'
      ? translate(SLOT_KEYS[slotId], fallback)
      : fallback;
  }

  function storagePatch(values) {
    const slots = scheduleSlots({ slots: values });
    const known = slots.filter((slot) => slot.id).map((slot) => slot.id);
    const legacy = slots.map((slot) => (
      slot.id ? LEGACY_ZH_LABELS[slot.id] : slot.raw
    ));
    return Object.freeze({
      slotIds: Object.freeze(known),
      time: legacy.join('、'),
    });
  }

  return Object.freeze({
    ALIASES,
    DURATION_ALIASES,
    LEGACY_ZH_LABELS,
    SLOT_IDS,
    SLOT_KEYS,
    clockSlot,
    displaySlot,
    daysForOldApp,
    durationDays,
    minutesOf,
    nearestMeal,
    normalizeDuration,
    spokenDuration,
    normalizeSlot,
    scheduleSlots,
    storagePatch,
  });
}));
