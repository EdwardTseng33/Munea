/* 手機端本機資料加密儲存（資安檢測 4.1.2.3.6／4.1.2.3.5／4.1.2.3.14 · 2026-12-16）

   為什麼：App 以前把登入憑證、個人資料、用藥、回診、健康紀錄明碼放在 WebView 的本機儲存區。
   檢測基準寫明「受作業系統保護之區域亦不可檢出」——放在 App 沙盒裡也不行，要先加密再存。

   怎麼做：安裝版裡，原生殼在這一頁任何程式跑之前，把解密好的資料交給這支檔案；
   這支檔案把 window.localStorage 換成一個「只活在記憶體」的替身，
   每一次寫入、刪除都同步交回原生殼，由原生殼用 AES-256-GCM 加密後才落地
   （金鑰在 iOS Keychain／Android Keystore，網頁這一層拿不到金鑰）。
   App 其他程式照舊用 localStorage.getItem／setItem，不用改。

   沒有原生殼的環境（瀏覽器預覽、後台、機構網頁）這支檔案什麼都不做，localStorage 維持原樣。

   這支檔案必須是整頁第一個執行的程式（index.html <head> 第一個 <script>）。 */
(function () {
  'use strict';

  var W = window;
  var state = { active: false, platform: '', degraded: false, reason: '', migrated: 0, mode: '' };
  W.MuneaSecureStore = state;

  function nativeBridge() {
    // Android：同步橋（原生外掛在載入網頁前掛上 window.MuneaVaultNative）
    try {
      var android = W.MuneaVaultNative;
      if (android && typeof android.load === 'function') {
        return {
          platform: 'android',
          load: function () { return JSON.parse(android.load() || 'null'); },
          set: function (key, value) { android.set(key, value); },
          remove: function (key) { android.remove(key); },
          clear: function () { android.clear(); },
          purgeLegacy: function () { if (typeof android.purgeLegacy === 'function') android.purgeLegacy(); },
        };
      }
    } catch (e) {}
    // iOS：原生殼在文件開始時注入 window.__muneaVaultBoot，寫入走訊息通道
    try {
      var boot = W.__muneaVaultBoot;
      var handler = W.webkit && W.webkit.messageHandlers && W.webkit.messageHandlers.muneaVault;
      if (boot && handler && typeof handler.postMessage === 'function') {
        return {
          platform: 'ios',
          load: function () { return boot; },
          set: function (key, value) { handler.postMessage({ op: 'set', key: key, value: value }); },
          remove: function (key) { handler.postMessage({ op: 'remove', key: key }); },
          clear: function () { handler.postMessage({ op: 'clear' }); },
          purgeLegacy: function () { handler.postMessage({ op: 'purgeLegacy' }); },
        };
      }
    } catch (e2) {}
    return null;
  }

  var native = nativeBridge();
  if (!native) return;

  var mem = Object.create(null);
  var boot = null;
  try { boot = native.load(); } catch (e) { boot = null; }
  // 原生殼解不開（金鑰不見、檔案壞掉）或沒回應：這一輪只放記憶體、不落地，絕不退回明碼儲存。
  if (!boot || boot.ok !== true || !boot.items || typeof boot.items !== 'object') {
    state.degraded = true;
    // 原生殼給的原因代號（例如 keychain-read:-34018），只供查問題用
    state.reason = boot && typeof boot.why === 'string' ? boot.why.slice(0, 60) : 'no-boot-data';
  } else {
    Object.keys(boot.items).forEach(function (key) {
      if (typeof boot.items[key] === 'string') mem[key] = boot.items[key];
    });
  }
  try { delete W.__muneaVaultBoot; } catch (e3) { W.__muneaVaultBoot = null; }

  function persistSet(key, value) {
    if (state.degraded) return;
    try { native.set(key, value); } catch (e) {}
  }
  function persistRemove(key) {
    if (state.degraded) return;
    try { native.remove(key); } catch (e) {}
  }

  var shim = {
    getItem: function (key) {
      key = String(key);
      return key in mem ? mem[key] : null;
    },
    setItem: function (key, value) {
      key = String(key);
      value = String(value);
      if (mem[key] === value) return;
      mem[key] = value;
      persistSet(key, value);
    },
    removeItem: function (key) {
      key = String(key);
      if (!(key in mem)) return;
      delete mem[key];
      persistRemove(key);
    },
    clear: function () {
      mem = Object.create(null);
      if (state.degraded) return;
      try { native.clear(); } catch (e) {}
    },
    key: function (index) {
      var keys = Object.keys(mem);
      index = Number(index);
      return index >= 0 && index < keys.length ? keys[index] : null;
    },
  };
  Object.defineProperty(shim, 'length', { get: function () { return Object.keys(mem).length; } });

  var real = null;
  try { real = W.localStorage; } catch (e4) { real = null; }
  // 先把原本的方法留一份：等一下搬舊資料要用「真的」那一個，不能被自己的替身攔到
  var proto = (typeof Storage !== 'undefined' && Storage.prototype) ? Storage.prototype : null;
  var original = proto ? {
    getItem: proto.getItem, setItem: proto.setItem, removeItem: proto.removeItem, clear: proto.clear, key: proto.key,
    length: Object.getOwnPropertyDescriptor(proto, 'length'),
  } : null;

  var installed = false;
  try {
    Object.defineProperty(W, 'localStorage', { configurable: true, enumerable: true, get: function () { return shim; } });
    installed = W.localStorage === shim;
    if (installed) state.mode = 'replace';
  } catch (e6) { installed = false; }

  if (!installed && real && proto && original) {
    // 有些 WebView 不讓換掉 window.localStorage：改攔 Storage 的方法，只接管 localStorage 這一個（sessionStorage 不動）
    try {
      proto.getItem = function (key) { return this === real ? shim.getItem(key) : original.getItem.call(this, key); };
      proto.setItem = function (key, value) { return this === real ? shim.setItem(key, value) : original.setItem.call(this, key, value); };
      proto.removeItem = function (key) { return this === real ? shim.removeItem(key) : original.removeItem.call(this, key); };
      proto.clear = function () { return this === real ? shim.clear() : original.clear.call(this); };
      proto.key = function (index) { return this === real ? shim.key(index) : original.key.call(this, index); };
      if (original.length && typeof original.length.get === 'function') {
        Object.defineProperty(proto, 'length', {
          configurable: true,
          enumerable: original.length.enumerable,
          get: function () { return this === real ? shim.length : original.length.get.call(this); },
        });
      }
      installed = true;
      state.mode = 'intercept';
    } catch (e7) { installed = false; }
  }

  // 舊版留在 WebView 本機儲存區的明碼資料：替身裝好之後才搬進加密儲存，再把原地清掉
  // （只會搬到一次，之後那裡永遠是空的；替身沒裝成就不搬，資料留在原地照舊能用）
  if (installed && real && original && !state.degraded) {
    try {
      var count = original.length && original.length.get ? original.length.get.call(real) : 0;
      var oldKeys = [];
      for (var i = 0; i < count; i++) { var k = original.key.call(real, i); if (k !== null) oldKeys.push(k); }
      oldKeys.forEach(function (key) {
        var value = original.getItem.call(real, key);
        if (typeof value === 'string' && !(key in mem)) {
          mem[key] = value;
          persistSet(key, value);
          state.migrated += 1;
        }
      });
      original.clear.call(real);
      // 清掉只是把資料標成刪除，WebView 的舊資料庫檔裡還讀得到殘留；
      // 請原生殼把那個舊資料庫檔整個移除（iOS 當下就做、Android 在下一次開 App、WebView 還沒起來時做）。
      if (oldKeys.length) { try { native.purgeLegacy(); } catch (e8) {} }
    } catch (e5) {}
  }

  state.active = installed;
  state.platform = native.platform;
})();
