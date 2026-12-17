/* Munea browser localization bootstrap.
 * UI language follows iOS App Language / navigator preferences. Draft locales
 * remain unavailable unless the checked-in release manifest enables them or an
 * explicit developer profile requests a preview. There is no user-facing
 * language switch and no locale value is persisted in browser storage. */
(function () {
  'use strict';

  const DEFAULT_LOCALE = 'zh-TW';
  const FALLBACK_METADATA = Object.freeze({
    locale: DEFAULT_LOCALE,
    label: '繁體中文',
    htmlLang: 'zh-Hant-TW',
    weatherLanguage: 'zh',
  });
  const FALLBACK_MESSAGES = Object.freeze({
    'app.title': 'Munea 沐寧',
    'settings.title': '設定',
    'tab.home': '首頁',
    'tab.status': '狀態',
    'tab.chat': '聊聊',
    'tab.family': '家人',
    'tab.settings': '設定',
    'voice.connecting': '正在連線...',
    'voice.ready': '直接說，我在這裡',
    'voice.fallback': '我在這裡，今天過得好嗎？想聊什麼都可以。',
  });
  const scriptBase = (document.currentScript && document.currentScript.src)
    ? new URL('.', document.currentScript.src)
    : new URL('src/', document.baseURI);
  // 子檔（dom-localizer.js 等）沿用 i18n.js 自己的 ?v= 版號：換版時跟著換，iPhone 才不會拿快取的舊檔（2026-11-26 1.0.73）
  const assetVersion = (document.currentScript && document.currentScript.src)
    ? new URL(document.currentScript.src).search
    : '';
  const assetUrl = (relativePath) => {
    const url = new URL(relativePath, scriptBase);
    if (assetVersion && !url.search) url.search = assetVersion;
    return url.toString();
  };
  const INITIAL_PREVIEW_LOCALE = (() => {
    const config = window.MUNEA_DEV_CONFIG || {};
    return config.enabled === true && typeof config.i18nPreviewLocale === 'string'
      ? config.i18nPreviewLocale
      : null;
  })();

  let runtime = null;
  let domLocalizer = null;
  let appBindingRuntime = null;
  let currentLocale = DEFAULT_LOCALE;
  let legacySourceTextIndex = new Map();
  let metadataByLocale = { [DEFAULT_LOCALE]: FALLBACK_METADATA };
  let initialized = false;
  let mutationObserver = null;
  let appBindingObserver = null;

  function nativePlatform() {
    try {
      const capacitor = window.Capacitor;
      const name = capacitor && typeof capacitor.getPlatform === 'function' ? capacitor.getPlatform() : '';
      return name === 'android' || name === 'ios' ? name : null;
    } catch (error) {
      return null;
    }
  }

  function loadScript(globalName, relativePath) {
    if (window[globalName]) return Promise.resolve(window[globalName]);
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = assetUrl(relativePath);
      script.async = false;
      script.onload = () => {
        if (window[globalName]) resolve(window[globalName]);
        else reject(new Error(`i18n script did not expose ${globalName}`));
      };
      script.onerror = () => reject(new Error(`failed to load i18n script: ${relativePath}`));
      document.head.appendChild(script);
    });
  }

  async function fetchJson(relativePath) {
    const response = await fetch(assetUrl(relativePath), { cache: 'no-cache' });
    if (!response.ok) {
      throw new Error(`failed to load i18n asset ${relativePath}: HTTP ${response.status}`);
    }
    return response.json();
  }

  function developerPreviewLocale() {
    // auth-config.js loads after this bootstrap and may replace the developer
    // config object. Capture the local-only preview profile synchronously so
    // asynchronous catalog fetches cannot lose the requested QA locale.
    return INITIAL_PREVIEW_LOCALE;
  }

  function resolvedPreferredLanguages() {
    if (!runtime) return [DEFAULT_LOCALE];
    const preferred = runtime.devicePreferredLanguages(navigator)
      .map((value) => runtime.normalizeLocale(value))
      .filter(Boolean);
    const result = [];
    for (const locale of [currentLocale, ...preferred]) {
      if (!result.includes(locale)) result.push(locale);
    }
    return result;
  }

  function resolveConfiguredLocale() {
    if (!runtime) return DEFAULT_LOCALE;
    const previewLocale = developerPreviewLocale();
    return previewLocale
      ? runtime.resolveLocale([previewLocale])
      : runtime.currentFromDevice(navigator);
  }

  function current() {
    return currentLocale;
  }

  function normalize(value) {
    return runtime ? (runtime.normalizeLocale(value) || DEFAULT_LOCALE) : DEFAULT_LOCALE;
  }

  function t(key, values, fallback) {
    if (runtime) return runtime.t(currentLocale, key, values, fallback);
    let text = FALLBACK_MESSAGES[key] || fallback || key;
    for (const [name, value] of Object.entries(values || {})) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
    return text;
  }

  function buildLegacySourceTextIndex(catalogs) {
    const fallbackCatalog = catalogs && catalogs[DEFAULT_LOCALE];
    if (!fallbackCatalog || typeof fallbackCatalog !== 'object') return new Map();
    const candidates = new Map();
    for (const [key, value] of Object.entries(fallbackCatalog)) {
      if (typeof value !== 'string' || !value.trim() || value.includes('{')) continue;
      const source = value.trim();
      if (!candidates.has(source)) candidates.set(source, []);
      candidates.get(source).push(key);
    }
    return new Map(
      [...candidates.entries()].map(([source, keys]) => [source, Object.freeze(keys)]),
    );
  }

  function translateLegacySourceText(value) {
    const raw = String(value == null ? '' : value);
    if (!runtime || currentLocale === DEFAULT_LOCALE || !raw.trim()) return raw;
    const source = raw.trim();
    const keys = legacySourceTextIndex.get(source);
    if (!keys || !keys.length) return raw;
    const translations = [...new Set(keys.map((key) => runtime.t(currentLocale, key)))];
    const translatedValue = translations
      .filter((translation) => translation && translation !== source)
      .sort((left, right) => left.length - right.length)[0];
    if (!translatedValue) return raw;
    const start = raw.indexOf(source);
    return `${raw.slice(0, start)}${translatedValue}${raw.slice(start + source.length)}`;
  }

  function apply(root) {
    const scope = root || document;
    if (runtime && domLocalizer) {
      domLocalizer.apply(scope, runtime, currentLocale);
      domLocalizer.applyDocumentLocale(document, runtime, currentLocale);
    } else {
      document.documentElement.setAttribute('lang', FALLBACK_METADATA.htmlLang);
      scope.querySelectorAll('[data-i18n]').forEach((element) => {
        element.textContent = t(
          element.getAttribute('data-i18n'),
          null,
          element.textContent,
        );
      });
    }
    if (appBindingRuntime) appBindingRuntime.apply(scope);
    document.title = t('app.title', null, 'Munea 沐寧');
    return currentLocale;
  }

  function setLocale() {
    // Deliberately ignore caller-provided locale. UI language follows the App
    // language, except for an explicit developer preview profile.
    currentLocale = resolveConfiguredLocale();
    apply();
    return currentLocale;
  }

  function observeDynamicContent() {
    if (!runtime || !domLocalizer || typeof domLocalizer.observe !== 'function') return null;
    if (mutationObserver && typeof mutationObserver.disconnect === 'function') {
      mutationObserver.disconnect();
    }
    mutationObserver = domLocalizer.observe(
      document,
      runtime,
      () => currentLocale,
    );
    if (appBindingObserver && typeof appBindingObserver.disconnect === 'function') {
      appBindingObserver.disconnect();
    }
    appBindingObserver = appBindingRuntime && typeof appBindingRuntime.observe === 'function'
      ? appBindingRuntime.observe(
        typeof MutationObserver === 'function' ? MutationObserver : null,
      )
      : null;
    return mutationObserver;
  }

  function supportedSnapshot() {
    return Object.freeze(Object.fromEntries(
      Object.entries(metadataByLocale).map(([locale, metadata]) => [
        locale,
        Object.freeze({ ...metadata }),
      ]),
    ));
  }

  function weatherLanguage() {
    return (metadataByLocale[currentLocale] || FALLBACK_METADATA).weatherLanguage || 'zh';
  }

  async function initialize() {
    try {
      const [
        manifest,
        bindingManifest,
        catalogRuntimeApi,
        domLocalizerApi,
        appBindingRuntimeApi,
      ] = await Promise.all([
        fetchJson('i18n/catalog-manifest.json'),
        fetchJson('i18n/app-binding-manifest.json'),
        loadScript('MuneaCatalogRuntime', 'i18n/catalog-runtime.js'),
        loadScript('MuneaDomLocalizer', 'i18n/dom-localizer.js'),
        loadScript('MuneaAppBindingRuntime', 'i18n/app-binding-runtime.js'),
      ]);
      const loadedCatalogs = Object.fromEntries(await Promise.all(
        manifest.locales.map(async (entry) => [
          entry.locale,
          await fetchJson(`i18n/${entry.catalog}`),
        ]),
      ));
      // Android 上「App Store／Apple 帳號／iPhone 設定」這些話要換成 Google Play／手機設定（2026-12-17）。
      // sourceCatalogs＝原本的句子（畫面上寫死的中文是照這份寫的，用來對回鍵）；catalogs＝這個平台實際要顯示的。
      const withVariants = typeof catalogRuntimeApi.applyPlatformVariants === 'function';
      const sourceCatalogs = withVariants
        ? catalogRuntimeApi.applyPlatformVariants(loadedCatalogs, null)
        : loadedCatalogs;
      const catalogs = withVariants
        ? catalogRuntimeApi.applyPlatformVariants(loadedCatalogs, nativePlatform())
        : loadedCatalogs;
      const previewLocale = developerPreviewLocale();
      runtime = catalogRuntimeApi.createCatalogRuntime({
        allowDevelopmentLocales: Boolean(previewLocale),
        catalogs,
        manifest,
        reportMissingKey: (event) => {
          try {
            window.dispatchEvent(new CustomEvent('munea:i18n-missing-key', { detail: event }));
          } catch (error) {}
        },
      });
      legacySourceTextIndex = buildLegacySourceTextIndex(sourceCatalogs);
      domLocalizer = domLocalizerApi;
      appBindingRuntime = appBindingRuntimeApi.createAppBindingRuntime({
        catalogRuntime: runtime,
        documentLike: document,
        localeFor: () => currentLocale,
        manifest: bindingManifest,
        reportIssue: (event) => {
          try {
            window.dispatchEvent(new CustomEvent('munea:i18n-binding-issue', { detail: event }));
          } catch (error) {}
        },
      });
      metadataByLocale = Object.fromEntries(
        manifest.locales.map((entry) => [entry.locale, Object.freeze({ ...entry })]),
      );
      currentLocale = resolveConfiguredLocale();
      initialized = true;
      apply();
      observeDynamicContent();
      try {
        window.dispatchEvent(new CustomEvent('munea:locale-ready', {
          detail: {
            locale: currentLocale,
            preferredLanguages: resolvedPreferredLanguages(),
            preview: Boolean(previewLocale),
          },
        }));
      } catch (error) {}
      return Object.freeze({ locale: currentLocale, fallback: false });
    } catch (error) {
      currentLocale = DEFAULT_LOCALE;
      initialized = true;
      apply();
      try { console.warn('Munea i18n bootstrap fell back to zh-TW:', error); } catch (ignored) {}
      return Object.freeze({ locale: currentLocale, fallback: true, error: error.message });
    }
  }

  const ready = initialize();
  window.MuneaI18n = Object.freeze({
    get supported() { return supportedSnapshot(); },
    get initialized() { return initialized; },
    apply,
    current,
    normalize,
    preferredLanguages: resolvedPreferredLanguages,
    ready,
    setLocale,
    t,
    translateLegacySourceText,
    weatherLanguage,
  });
}());
