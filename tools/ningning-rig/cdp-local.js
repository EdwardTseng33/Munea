// 本機無頭 Chrome（DevTools 協定）小工具共用的安全檢查（2026-12-02，回應程式碼掃描 #132–#136）。
// 這些影片工具只該連「本機自己開的那顆 Chrome」，寫檔只寫截圖 JPEG；外來資料一律先過這裡。
'use strict';
const path = require('node:path');

function localPort(value) {
  const s = String(value == null ? '' : value);
  if (!/^\d{2,5}$/.test(s)) throw new Error('debug port must be a number: ' + s);
  const n = Number(s);
  if (n < 1024 || n > 65535) throw new Error('debug port out of range: ' + s);
  return n;
}

// 只接受 ws://127.0.0.1:<port>/devtools/... 或 ws://localhost:<port>/devtools/...
function localDebuggerUrl(target, port) {
  const raw = target && target.webSocketDebuggerUrl;
  let u;
  try { u = new URL(String(raw)); } catch (e) { throw new Error('bad DevTools URL'); }
  const okHost = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'ws:' || !okHost || Number(u.port) !== localPort(port) || !u.pathname.startsWith('/devtools/')) {
    throw new Error('refusing non-local DevTools URL');
  }
  return u.toString();
}

const MAX_FRAME_BYTES = 8 * 1024 * 1024;
// Chrome 回來的截圖：必須是 base64、解開是 JPEG（FF D8 FF 開頭）、大小合理，才准寫檔
function jpegFromBase64(data) {
  if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('screenshot is not base64');
  const buf = Buffer.from(data, 'base64');
  if (buf.length < 4 || buf.length > MAX_FRAME_BYTES || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    throw new Error('screenshot is not a JPEG');
  }
  return buf;
}

// 檔名只由序號組成，不吃任何外來字串
function framePath(dir, n) {
  if (!Number.isInteger(n) || n < 0 || n > 999999) throw new Error('bad frame index');
  return path.join(dir, String(n).padStart(5, '0') + '.jpg');
}

function finiteNumber(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

// 嘴型軌：只留數字，嘴型名只准小寫英文字母（lipsync-driver.js 的母音代號）
function sanitizeTrack(t) {
  const fps = finiteNumber(t && t.fps, 1, 120);
  const frames = (Array.isArray(t && t.frames) ? t.frames : []).map(f => ({
    open: finiteNumber(f && f.open, 0, 1),
    shape: /^[a-z]{1,12}$/.test(String(f && f.shape)) ? String(f.shape) : 'sil',
  }));
  const levels = (Array.isArray(t && t.levels) ? t.levels : []).map(v => finiteNumber(v, 0, 1));
  if (!levels.length) levels.push(0);
  return { fps, frames, levels };
}

module.exports = { localPort, localDebuggerUrl, jpegFromBase64, framePath, finiteNumber, sanitizeTrack };
