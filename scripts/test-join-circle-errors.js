'use strict';
// 加入家庭圈失敗時，畫面講的原因要對：只有主機真的說「查無此碼」，才請他去核對數字。
// 以前除了過期與人數已滿，其他全講成「找不到這組邀請碼」，連斷線也是。
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'web/src/app.js'), 'utf8').replace(/\r\n/g, '\n');
const text = Object.fromEntries(['zh-TW', 'en', 'ja', 'es'].map((lang) => [lang,
  JSON.parse(fs.readFileSync(path.join(root, `web/src/i18n/${lang}.json`), 'utf8'))]));

const start = app.indexOf("  if ($('#joinCircleBtn')) $('#joinCircleBtn').addEventListener");
const end = app.indexOf("  if ($('#fcLeaveBtn'))", start);
const helper = app.indexOf('  function joinFailText(j) {');
assert.ok(helper > 0 && start > helper && end > start, 'The join button must use joinFailText');

async function press(reply, lang = 'zh-TW') {
  const shown = [];
  let click;
  const el = { value: 'MUNEA-284753', addEventListener: (_, fn) => { click = fn; }, classList: { remove() {} } };
  vm.runInNewContext(app.slice(helper, end), {
    $: () => el, toast: (line) => shown.push(line), requireLoginForFamily: () => true, setBtnBusy() {}, clearBtnBusy() {},
    loadPersonProfile: () => ({ nick: 'A' }), localStorage: { setItem() {} }, forgetSharedFamilyChanges() {}, syncPullAll: async () => {},
    loadCircle: () => [{ self: true }], saveCircle() {}, renderFamRoster() {}, renderFcRoster() {},
    brainPost: async () => reply,
    muneaT: (key, fallback) => {
      assert.equal(text['zh-TW'][key], fallback, `${key} must match the Chinese copy in the code`);
      return text[lang][key];
    },
  });
  await click();
  assert.equal(shown.length, 1, 'Exactly one message must be shown');
  return shown[0];
}

(async () => {
  const say = {
    invitation_not_found: 'familyCircle.inviteCodeNotFound',
    short_code_required: 'familyCircle.inviteCodeNotFound',
    invitation_expired: 'familyCircle.inviteExpiredToast',
    circle_full: 'familyCircle.circleFullToast',
    too_many_attempts: 'familyCircle.joinTooManyToast',
    family_plan_required: 'familyCircle.joinNotOpenToast',
    family_membership_provision_failed: 'familyCircle.joinOurSideToast',
    family_entitlement_unavailable: 'familyCircle.joinOurSideToast',
    something_new_later: 'familyCircle.joinOurSideToast',
  };
  for (const lang of ['zh-TW', 'en', 'ja', 'es']) {
    for (const [error, key] of Object.entries(say)) {
      assert.equal(await press({ ok: false, error }, lang), text[lang][key], `${lang}: wrong message for ${error}`);
    }
    assert.equal(await press(null, lang), text[lang]['common.cloudRetryToast'], `${lang}: no reply must read as a connection problem`);
    assert.equal(new Set([...Object.values(say), 'common.cloudRetryToast'].map((key) => text[lang][key])).size, 7,
      `${lang}: each reason needs its own sentence`);
  }
  assert.equal(await press({ ok: true, invitation: { familyGroupId: 'circle-1' } }), text['zh-TW']['familyCircle.joinedToast']);
  console.log('Join circle errors: ALL PASS');
})().catch((error) => { console.error(error); process.exitCode = 1; });
