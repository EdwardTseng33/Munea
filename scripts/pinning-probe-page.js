// 憑證綁定實測用（資安檢測 4.1.4.2.2）：在 App 的網頁層裡實際連一次，回報每條連線「連上／被擋」。
// 不會打包進 App：Android 由 scripts/android-webview-net-probe.mjs 從外面丟進模擬器裡的網頁層執行；
// iOS 由雲端流程接在「產生出來的」ios/App/App/public/src/auth-config.js 後面（不動 web/）。
//
// 連三種路：網頁層 fetch、網頁層 WebSocket、原生連線（Capacitor 內建的 CapacitorHttp，當對照組——
// 原生連線一定吃系統的綁定設定，所以它被擋＝設定檔有寫對）。
// 連兩類主機：有綁定的（自家 *.run.app、Supabase）與沒綁定的對照組（首頁天氣 open-meteo）。
// 對照組在「故意放錯釘」的版本裡也要連得上，才能證明被擋的原因是綁定、不是模擬器沒網路。
(function () {
  if (window.__muneaPinningProbe) return;
  var TIMEOUT_MS = 20000;
  var supabase = window.MUNEA_SUPABASE_CONFIG || {};
  var supabaseUrl = String(supabase.url || 'https://fespbkdwafueyonppzwq.supabase.co');
  var supabaseKey = String(supabase.publishableKey || '');
  var targets = [
    { id: 'brain', layer: 'webview-fetch', pinned: true, url: 'https://munea-brain-491603544409.asia-east1.run.app/version' },
    { id: 'call-control', layer: 'webview-fetch', pinned: true, url: 'https://munea-call-control-fiu65jd4da-de.a.run.app/health' },
    { id: 'voice', layer: 'webview-fetch', pinned: true, url: 'https://munea-voice-491603544409.asia-east1.run.app/version' },
    { id: 'supabase', layer: 'webview-fetch', pinned: true, url: supabaseUrl + '/auth/v1/health' },
    // 語音主機沒帶通行證會「先接通、再立刻掛掉」，不會開始通話、不佔席位；這裡只看接不接得通。
    { id: 'voice', layer: 'webview-websocket', pinned: true, url: 'wss://munea-voice-491603544409.asia-east1.run.app/' },
    { id: 'supabase-realtime', layer: 'webview-websocket', pinned: true, url: supabaseUrl.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(supabaseKey) + '&vsn=1.0.0' },
    { id: 'brain', layer: 'native-http', pinned: true, url: 'https://munea-brain-491603544409.asia-east1.run.app/version' },
    { id: 'supabase', layer: 'native-http', pinned: true, url: supabaseUrl + '/auth/v1/health' },
    { id: 'weather-control', layer: 'webview-fetch', pinned: false, url: 'https://api.open-meteo.com/v1/forecast?latitude=25.03&longitude=121.56&current=temperature_2m' },
    { id: 'weather-control', layer: 'native-http', pinned: false, url: 'https://api.open-meteo.com/v1/forecast?latitude=25.03&longitude=121.56&current=temperature_2m' },
  ];

  function timeout(promise) {
    return Promise.race([
      promise,
      new Promise(function (resolve) { setTimeout(function () { resolve({ connected: false, detail: 'timeout ' + TIMEOUT_MS + 'ms' }); }, TIMEOUT_MS); }),
    ]);
  }

  // 任何 HTTP 回應（200、401、404 都算）＝加密連線已經建立；丟例外＝連線層就失敗。
  function viaFetch(url) {
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      return { connected: true, detail: 'http ' + r.status };
    }).catch(function (first) {
      // 對方沒開放跨來源讀取時，改用「只送不讀」再試一次：連得上就會成功。
      return fetch(url, { mode: 'no-cors', cache: 'no-store' }).then(function (r) {
        return { connected: true, detail: 'opaque response (' + r.type + ')' };
      }).catch(function (second) {
        return { connected: false, detail: String(first) + ' / no-cors: ' + String(second) };
      });
    });
  }

  function viaWebSocket(url) {
    return new Promise(function (resolve) {
      var socket;
      var done = false;
      function finish(result) {
        if (done) return;
        done = true;
        try { socket.close(); } catch (e) {}
        resolve(result);
      }
      try { socket = new WebSocket(url); } catch (e) { resolve({ connected: false, detail: 'construct: ' + e }); return; }
      socket.onopen = function () { finish({ connected: true, detail: 'open' }); };
      socket.onerror = function () { finish({ connected: false, detail: 'error before open' }); };
      socket.onclose = function (event) { finish({ connected: false, detail: 'closed before open, code ' + event.code }); };
    });
  }

  function viaNative(url) {
    var cap = window.Capacitor;
    if (!cap || typeof cap.nativePromise !== 'function') return Promise.resolve({ connected: false, skipped: true, detail: 'no native bridge' });
    return cap.nativePromise('CapacitorHttp', 'request', { url: url, method: 'GET', headers: {} }).then(function (r) {
      return { connected: true, detail: 'http ' + (r && r.status) };
    }).catch(function (e) {
      return { connected: false, detail: String((e && (e.message || e.errorMessage)) || e).slice(0, 300) };
    });
  }

  window.__muneaPinningProbe = function () {
    var rows = [];
    var chain = Promise.resolve();
    targets.forEach(function (target) {
      chain = chain.then(function () {
        var run = target.layer === 'webview-fetch' ? viaFetch : target.layer === 'webview-websocket' ? viaWebSocket : viaNative;
        var started = Date.now();
        return timeout(run(target.url)).then(function (result) {
          rows.push({
            id: target.id,
            layer: target.layer,
            pinned: target.pinned,
            host: target.url.replace(/^[a-z]+:\/\//, '').replace(/[/?].*$/, ''),
            connected: result.connected === true,
            skipped: result.skipped === true,
            detail: result.detail,
            ms: Date.now() - started,
          });
        });
      });
    });
    return chain.then(function () {
      return { origin: String(location.origin), userAgent: String(navigator.userAgent), rows: rows };
    });
  };
})();
