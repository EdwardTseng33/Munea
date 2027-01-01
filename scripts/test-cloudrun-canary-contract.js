const assert = require('assert');
const fs = require('fs');

const deploy = fs.readFileSync('deploy/cloudrun/canary-deploy.sh', 'utf8');
const prodDeploy = fs.readFileSync('deploy/cloudrun/prod-deploy.sh', 'utf8');
const verify = fs.readFileSync('deploy/cloudrun/canary-verify.sh', 'utf8');
const promote = fs.readFileSync('deploy/cloudrun/promote.sh', 'utf8');

assert.match(deploy, /--no-traffic/);
assert.match(
  deploy,
  /canary-verify\.sh[\s\S]*"\$WHAT" "\$TAG" staging "\$RELEASE_VERSION" "\$RELEASE_COMMIT"[\s\S]*"\$VERIFY_LOCALE_MODE"/
);
assert.doesNotMatch(deploy, /update-traffic|--to-latest/);

assert.match(prodDeploy, /RELEASE_COMMIT="\$\(git rev-parse HEAD\)"/);
assert.match(prodDeploy, /git archive --format=tar "\$RELEASE_COMMIT"/);
assert.strictEqual((prodDeploy.match(/MUNEA_RELEASE_VERSION=\$RELEASE_VERSION/g) || []).length, 2);
assert.strictEqual((prodDeploy.match(/MUNEA_RELEASE_COMMIT=\$RELEASE_COMMIT/g) || []).length, 2);
assert.match(
  prodDeploy,
  /canary-verify\.sh[\s\S]*"\$WHAT" "\$TAG" production "\$RELEASE_VERSION" "\$RELEASE_COMMIT"[\s\S]*"\$VERIFY_LOCALE_MODE"/
);
assert.match(prodDeploy, /--no-traffic/);
// 這條守的是「部署語音時，會害人的殘留設定要先清掉，再寫新的」。
// 2026-08-13：原本寫死整串等於 "MUNEA_VOICE_SILENCE_MS"，但清單後來多了三個
// （f7c4d51e 補上 TURN_TAIL／VERTEX_LOCATION／MODEL_OVERRIDE），守門沒跟上，
// main 的上線前檢查就一直紅。改成只確認「那一項在清單裡，而且清在寫之前」，
// 清單再長也不會誤擋。
assert.match(
  prodDeploy,
  /--remove-env-vars "[^"]*\bMUNEA_VOICE_SILENCE_MS\b[^"]*"[\s\S]*--update-env-vars "MUNEA_SERVICE=voice,/
);

// 2026-12-18：寧寧試聽聲音只在測試機；每次部署明講、名字打錯擋下；正式機一律清成空白（照預設 Despina）。
assert.match(deploy, /NINGNING_VOICE="\$\{MUNEA_NINGNING_VOICE:-\}"/);
assert.match(deploy, /""\|Achernar\|[^)]*Sulafat\|Vindemiatrix\|Zephyr\) ;;\n  \*\) echo "⛔ MUNEA_NINGNING_VOICE[^\n]*exit 1/);
assert.match(deploy, /--update-env-vars "MUNEA_SERVICE=voice,[^"]*,MUNEA_NINGNING_VOICE=\$NINGNING_VOICE"/);
assert.match(prodDeploy, /--update-env-vars "MUNEA_SERVICE=voice,[^"]*,MUNEA_NINGNING_VOICE="/);

assert.match(verify, /\[ "\$PERCENT" = "0" \]/);
assert.match(verify, /item\.get\("type"\) == "Ready"/);
assert.match(verify, /ROOT_CODE/);
assert.match(verify, /VERSION_JSON/);
assert.match(verify, /munea\.service-release\.v1/);
assert.match(verify, /release_metadata_mismatch/);
assert.match(verify, /revision=\$REVISION/);
assert.match(verify, /MUNEA_VOICE_ALLOW_LEGACY_LOCALE_CONTEXT/);
assert.match(verify, /MUNEA_CALL_CONTROL_REQUIRED/);
assert.match(verify, /MUNEA_CALL_PROTOCOL_REQUIRED/);
assert.match(verify, /MUNEA_VOICE_FACE_DIRECT/);
assert.match(verify, /locale_mode=\$LOCALE_MODE/);
assert.match(verify, /production:brain.*munea-brain/s);
assert.match(verify, /production:voice.*munea-voice/s);
assert.match(verify, /apple\/notifications/);
assert.match(verify, /NOTIFICATION_CODE.*400/s);
assert.match(verify, /尚未涵蓋.*Call Token/);
// 2026-11-16：語音版一定要「真的接一次 Google」才放行（11/8 工具包升版、連線被拒四天沒人知道）。
assert.match(verify, /\$CANARY_URL\/selftest\/live/);
assert.match(verify, /X-Munea-Selftest-Key/);
assert.match(verify, /"\$SELFTEST_CODE" != "200"[\s\S]{0,400}exit 1/);
assert.match(verify, /live_selftest_unexpected_payload/);
assert.match(verify, /MUNEA_SKIP_LIVE_SELFTEST/);
assert.doesNotMatch(verify, /update-traffic|--to-latest|promote\.sh/);

assert.match(promote, /canary-verify\.sh "\$WHAT" "\$TAG" "\$PROFILE" "\$EXPECTED_VERSION" "\$EXPECTED_COMMIT"/);
assert.match(promote, /VERIFIED_LOCALE_MODE=/);
assert.match(
  promote,
  /if \[ "\$VERIFIED_LOCALE_MODE" = "strict" \]; then[\s\S]*exit 1[\s\S]*--to-revisions "\$TARGET_REVISION=100"/
);
assert.match(promote, /--to-revisions "\$TARGET_REVISION=100"/);
assert.match(promote, /--to-revisions "\$PREVIOUS_REVISION=100"/);
assert.match(promote, /expected_one_100_percent_serving_revision/);
assert.match(promote, /VERIFIED_REVISION/);
assert.match(promote, /流量或 tag 已被其他 session 修改/);
assert.match(promote, /serving_release_mismatch/);
assert.match(promote, /for ATTEMPT in \{1\.\.10\}/);
assert.match(promote, /--connect-timeout 2 --max-time 4/);
assert.match(promote, /rollback_identity_mismatch/);
assert.match(promote, /rollback_traffic_not_restored/);
assert.match(promote, /promotion_traffic_not_exact_revision_100/);
assert.match(promote, /自動回滾後仍無法證明/);
assert.doesNotMatch(promote, /--to-latest/);

console.log('Cloud Run canary contract PASS: 0% identity checks and exact-revision promotion with rollback');
