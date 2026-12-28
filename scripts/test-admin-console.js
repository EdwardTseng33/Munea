"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "web", "admin.html"), "utf8");
const js = fs.readFileSync(path.join(root, "web", "src", "admin.js"), "utf8");
const css = fs.readFileSync(path.join(root, "web", "src", "admin.css"), "utf8");
const smoke = fs.readFileSync(path.join(root, "scripts", "admin-smoke.ps1"), "utf8");

function matches(text, pattern) {
  return Array.from(text.matchAll(pattern), (match) => match.groups.path);
}

const consolePaths = matches(js, /^\s+\w+:\s*\["(?<path>\/admin\/[^"?]+)"/gm);
const smokeBlock = smoke.match(/\$adminReadBodies\s*=\s*\[ordered\]@\{([\s\S]*?)\n\}/);
assert(smokeBlock, "admin smoke must declare adminReadBodies");
const smokePaths = matches(smokeBlock[1], /^\s+"(?<path>\/admin\/[^"?]+)"\s*=/gm);
assert.deepStrictEqual(smokePaths.sort(), consolePaths.sort(), "admin smoke must cover every EP_LIST endpoint exactly");

// 2026-07-20：「連線設定」概念移除後，狀態列不再有 statusPill／connectBanner，
// 改由 lastUpdated 常駐顯示「資料更新到 X」，未登入一律走帳密登入門。
for (const token of [
  'id="lastUpdated"',
  'aria-live="polite"',
  'id="refreshBtn"',
  'id="logoutBtn"',
  'class="skip-link"',
  'aria-label="主要功能"',
]) {
  assert(html.includes(token), `admin.html missing operational/accessibility contract: ${token}`);
}
for (const token of ['id="connectBanner"', 'id="statusPill"', 'id="currentPeriod"']) {
  assert(!html.includes(token), `admin.html must not reintroduce removed connection UI: ${token}`);
}

for (const token of [
  "REQUEST_TIMEOUT_MS",
  "normalizeAdminBaseUrl",
  "untrusted_admin_host",
  "MUNEA_ADMIN_APP_KEY",
  "window.MUNEA_ADMIN_ALLOWED_HOSTS",
  "sessionStorage,ADMIN_TOKEN_KEY",
  "aria-current",
  "aria-modal",
  "data-retry",
  "munea.admin-data-meta.v1",
  "dataAsOf",
  "metadata_missing",
  "dataQualityNoticeHTML",
  "accountLocaleContext",
  "accountMarketSearchText",
  "MARKET_TEXT",
  "tableHeader",
  "appLanguage",
  "conversationLanguage",
  "policyRegions",
  "dataRegion",
]) {
  assert(js.includes(token), `admin.js missing health/security contract: ${token}`);
}

assert(!js.includes("localStorage,ADMIN_TOKEN_KEY"), "admin token must never be persisted in localStorage");
assert.strictEqual((js.match(/\bfetch\s*\(/g) || []).length, 1, "all admin network calls must go through timedFetch");
assert(smoke.includes("foreach ($entry in $adminReadBodies.GetEnumerator())"), "smoke must iterate the endpoint contract");
assert(smoke.includes("Expect-AdminHttpError $entry.Key"), "smoke must verify every console endpoint rejects missing admin auth");

// 2026-10-28：企業席次頁「進場才查」、不在 EP_LIST；機構專區專屬連結免管理鑰匙。
// 這兩道門的冒煙契約不能默默消失：企業接口要 403 守門，專屬連結沒憑證不能漏數字。
const enterpriseBlock = smoke.match(/\$enterpriseGateBodies\s*=\s*\[ordered\]@\{([\s\S]*?)\n\}/);
assert(enterpriseBlock, "admin smoke must declare enterpriseGateBodies");
const enterpriseSmokePaths = matches(enterpriseBlock[1], /^\s+"(?<path>\/admin\/enterprise\/[^"?]+)"\s*=/gm);
assert(enterpriseSmokePaths.length >= 4, "enterprise gate smoke must cover the enterprise console endpoints");
// 專屬連結的「發連結」接口後台畫面還沒有按鈕（目前用指令發），所以也認 server.py 的路由表。
const serverPy = fs.readFileSync(path.join(root, "engine", "server.py"), "utf8");
for (const smokePath of enterpriseSmokePaths) {
  assert(
    js.includes(`"${smokePath}"`) || serverPy.includes(`"${smokePath}"`),
    `enterprise gate smoke covers a path neither the console nor the server knows: ${smokePath}`,
  );
}
assert(smoke.includes("foreach ($entry in $enterpriseGateBodies.GetEnumerator())"), "smoke must iterate the enterprise gate contract");
assert(smoke.includes('Invoke-AdminJson "/enterprise/portal/summary"'), "smoke must probe the org portal link gate");
assert(smoke.includes("accepted a missing or forged link token"), "smoke must fail when the org portal accepts a missing/forged link");
assert(smoke.includes("leaked '$field' without a valid link token"), "smoke must fail when the org portal leaks summary fields without a valid link");
// 2026-10-29：機構端專區 /org/*（第 2 段）——沒登入證一律 401；兩支新的後台接口要在企業門的 403 清單裡。
assert(smoke.includes('Expect-AdminHttpError $orgPath @{} 401 $identityHeaders'), "smoke must verify /org/* endpoints refuse requests without a sign-in token");
for (const orgPath of ["/org/me", "/org/summary", "/org/elders", "/org/elder/care-week", "/org/reports"]) {
  assert(smoke.includes(`"${orgPath}"`), `smoke must probe the org staff endpoint ${orgPath}`);
}
assert(enterpriseSmokePaths.includes("/admin/enterprise/staff/invite"), "enterprise gate smoke must cover /admin/enterprise/staff/invite");
assert(enterpriseSmokePaths.includes("/admin/enterprise/consent/status"), "enterprise gate smoke must cover /admin/enterprise/consent/status");

for (const token of [":focus-visible", '.page[aria-busy="true"]', ".ops-notice.error", ".topbar-action"]) {
  assert(css.includes(token), `admin.css missing state/accessibility contract: ${token}`);
}

console.log(`Admin console contract OK (${consolePaths.length} endpoint(s))`);
require("./test-admin-localizations.js");
require("./test-admin-safety-steps.js");   // 安全只留紀錄；受暴的寫「不要轉告家人」
require("./test-admin-user-steps.js");     // 走到哪一步、花費：讀不到不能寫成沒有
