'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'web', 'src', 'app.js'), 'utf8');
const bootstrap = fs.readFileSync(path.join(ROOT, 'web', 'src', 'i18n.js'), 'utf8');
const domLocalizer = fs.readFileSync(
  path.join(ROOT, 'web', 'src', 'i18n', 'dom-localizer.js'),
  'utf8',
);
const appBindingRuntime = fs.readFileSync(
  path.join(ROOT, 'web', 'src', 'i18n', 'app-binding-runtime.js'),
  'utf8',
);
const rendererCopy = fs.readFileSync(
  path.join(ROOT, 'web', 'src', 'i18n', 'app-renderer-copy.js'),
  'utf8',
);
const manifest = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'web', 'src', 'i18n', 'app-binding-manifest.json'), 'utf8'),
);
const catalogs = Object.fromEntries(
  ['zh-TW', 'en', 'ja', 'es'].map((locale) => [
    locale,
    JSON.parse(
      fs.readFileSync(path.join(ROOT, 'web', 'src', 'i18n', `${locale}.json`), 'utf8'),
    ),
  ]),
);

assert.equal(manifest.schema, 'munea.i18n-app-binding-manifest.v1');
assert.equal(manifest.integrationStatus, 'integrated');
assert.equal(manifest.staticBindingRuntimeStatus, 'integrated');
assert.equal(manifest.stateOwnedRendererStatus, 'integrated');
assert.equal(manifest.dynamicContentObserver, 'integrated');
assert.equal(manifest.rendererCopyProvider, 'MuneaAppRendererCopy');
assert.match(
  rendererCopy,
  /root\.MuneaAppRendererCopy/,
  'Dynamic renderer copy provider must expose its browser integration API',
);
assert.match(domLocalizer, /function observe\(/, 'Dynamic DOM localizer observer is missing');
assert.match(
  bootstrap,
  /domLocalizer\.observe\(\s*document,/,
  'App locale bootstrap must observe dynamically inserted shipping UI',
);
assert.match(
  bootstrap,
  /MuneaAppBindingRuntime/,
  'App locale bootstrap must load the declarative static binding runtime',
);
assert.match(
  bootstrap,
  /createAppBindingRuntime\(\{/,
  'App locale bootstrap must initialize declarative static bindings',
);
assert.match(
  appBindingRuntime,
  /binding\.applyMode === STATIC_MODE/,
  'Static binding runtime must exclude state-owned renderer output',
);
assert.ok(manifest.staticBindings.length >= 25);
assert.ok(manifest.dynamicBindings.length >= 8);
assert.ok(manifest.markupRefactors.length >= 5);

const profilePromptBinding = manifest.dynamicBindings.find(
  ({ anchorId, renderer }) => anchorId === 'bcSlides' && renderer === 'buildHomeSlides',
);
assert.deepEqual(
  profilePromptBinding?.keys.slice(0, 3),
  ['home.profilePromptTitle', 'home.profilePromptBody', 'home.profilePromptAction'],
  'Profile prompt on the home companion card must keep its localized renderer keys wired',
);
assert.ok(
  profilePromptBinding?.keys.includes('home.care.familyRelayFrom')
    && profilePromptBinding?.keys.includes('home.hero.visitNote')
    && profilePromptBinding?.keys.includes('home.hero.pillTitle')
    && manifest.dynamicBindings.find(({ anchorId }) => anchorId === 'famFeedBody')?.keys.includes('home.care.report'),
  'Home companion card templates and family-feed moderation labels must stay in the renderer contract',
);

const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
const bindingSignatures = new Set();

function assertKeys(keys, label) {
  for (const key of keys) {
    for (const [locale, catalog] of Object.entries(catalogs)) {
      assert.equal(typeof catalog[key], 'string', `${locale}:${label}:${key} is missing`);
      assert.ok(catalog[key].trim(), `${locale}:${label}:${key} is empty`);
    }
  }
}

for (const binding of manifest.staticBindings) {
  assert.ok(ids.has(binding.anchorId), `static anchor is missing: ${binding.anchorId}`);
  assert.ok(
    ['textContent', 'descendantText', 'aria-label', 'placeholder', 'title'].includes(binding.target),
    `unsupported binding target: ${binding.target}`,
  );
  assert.ok(
    ['static', 'state-owned'].includes(binding.applyMode),
    `unsupported binding apply mode: ${binding.applyMode}`,
  );
  const signature = `${binding.anchorId}:${binding.target}`;
  assert.ok(!bindingSignatures.has(signature), `duplicate binding: ${signature}`);
  bindingSignatures.add(signature);
  assertKeys([binding.key], `static:${signature}`);
}

assert.equal(
  manifest.staticBindings.filter(({ applyMode }) => applyMode === 'static').length,
  16,
  'Safe static binding inventory drifted',
);
assert.equal(
  manifest.staticBindings.filter(({ applyMode }) => applyMode === 'state-owned').length,
  13,   // 2026-12-20：狀態頁「○○的觀察」卡退場（真話改由連線卡與每一格自己講），標題／內文／心情卡標籤三個舊節點跟著拿掉
        // 2026-12-21：用藥改成方塊，右邊那顆「尚未服用／都完成了」標籤（medChip）照畫布拿掉
  'State-owned binding inventory drifted',
);

for (const binding of manifest.dynamicBindings) {
  assert.ok(ids.has(binding.anchorId), `dynamic anchor is missing: ${binding.anchorId}`);
  assert.match(
    app,
    new RegExp(`function\\s+${binding.renderer}\\s*\\(`),
    `dynamic renderer is missing: ${binding.renderer}`,
  );
  assert.ok(binding.keys.length >= 2, `${binding.anchorId} needs at least two dynamic states`);
  assertKeys(binding.keys, `dynamic:${binding.anchorId}`);
}

for (const refactor of manifest.markupRefactors) {
  assert.ok(ids.has(refactor.containerId), `refactor container is missing: ${refactor.containerId}`);
  assert.ok(refactor.keys.length >= 3, `${refactor.containerId} refactor is underspecified`);
  assertKeys(refactor.keys, `refactor:${refactor.containerId}`);
}

console.log(
  `App i18n binding manifest PASS: ${manifest.staticBindings.length} static, `
  + `${manifest.dynamicBindings.length} dynamic, ${manifest.markupRefactors.length} refactors`,
);

require('./test-app-i18n-renderer-copy.js');
