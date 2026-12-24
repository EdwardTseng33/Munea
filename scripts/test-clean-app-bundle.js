#!/usr/bin/env node
/* 守門：安裝檔的清理工具（scripts/clean-app-bundle.js）。
   兩件事都要成立：該清的清乾淨、程式一個字都沒變。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const tool = require('./clean-app-bundle');

const ROOT = path.join(__dirname, '..');
let passed = 0;
function test(name, run) {
  run();
  passed += 1;
  console.log('PASS ' + name);
}

test('字串、網址、正規表示式裡的雙斜線不是註解', () => {
  const code = [
    "const a = 'https://munea.net'; // 說明",
    'const b = `/* 不是註解 */ ${a /* 是註解 */} //x`;',
    'const c = /\\/\\/[/*]/g; /* 尾巴 */',
  ].join('\n');
  assert.strictEqual(tool.stripJs(code), [
    "const a = 'https://munea.net';",
    'const b = `/* 不是註解 */ ${a } //x`;',
    'const c = /\\/\\/[/*]/g;',
  ].join('\n'));
});

test('行號不變：註解佔的行數留著', () => {
  const code = '/* 一\n二\n三 */\nfoo();\n// 四\nbar();\n';
  const out = tool.stripJs(code);
  assert.strictEqual(out.split('\n').length, code.split('\n').length);
  assert.strictEqual(out.split('\n')[3], 'foo();');
  assert.strictEqual(out.split('\n')[5], 'bar();');
});

test('註解夾在兩個字中間，拿掉後不會黏在一起', () => {
  assert.strictEqual(tool.stripJs('typeof/* x */value;'), 'typeof value;');
});

test('return 後面換行的註解，換行留著（意思才不會變）', () => {
  const code = 'function f() { return /* 一\n二 */ 1; }';
  const run = source => vm.runInNewContext(source + '; f()');
  assert.strictEqual(run(tool.stripJs(code)), run(code));
});

test('樣式檔：字串與 url() 裡的 /* 留著', () => {
  const css = '/* 說明 */\n.a::before { content: "/* 留 */"; /* 走 */ color: red; }\n.b { background: url(data:image/svg+xml,/*x*/); }';
  const out = tool.stripCss(css);
  assert.ok(out.includes('"/* 留 */"') && out.includes('url(data:image/svg+xml,/*x*/)'));
  assert.ok(!out.includes('說明') && !out.includes('走'));
});

test('結尾標籤帶空白、註解用 --!> 收尾，跟瀏覽器認的一樣', () => {
  const html = '<script>/* 走 */a();</script >\n<style>/* 走 */.a{}</style\n><!-- 走 --!><p>// 留著的字</p>';
  assert.strictEqual(tool.stripHtml(html), '<script>a();</script >\n<style>.a{}</style\n><p>// 留著的字</p>');
});

test('法務清單：拿掉姓名與備註，App 判斷要用的欄位都在', () => {
  const source = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/legal/manifest.json'), 'utf8'));
  const text = tool.redactLegalManifest(JSON.stringify(source));
  assert.ok(!tool.INTERNAL_WORDS.test(text) && !/"note"/.test(text));
  const out = JSON.parse(text);
  const routing = require('../web/src/i18n/legal-routing.js');
  const catalogManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/src/i18n/catalog-manifest.json'), 'utf8'));
  for (const locale of ['zh-TW', 'en', 'ja', 'es']) {
    for (const kind of ['privacy', 'terms', 'support']) {
      const ask = legalManifest => JSON.stringify(routing.resolveLegalPage({ kind, locale, catalogManifest, legalManifest }));
      assert.strictEqual(ask(out), ask(source), `${locale} ${kind}`);
    }
  }
});

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'munea-bundle-'));
try {
  const bundle = path.join(work, 'public');
  fs.cpSync(path.join(ROOT, 'web'), bundle, { recursive: true });

  test('還沒清的那一份，檢查要抓得到', () => {
    assert.ok(tool.checkBundle(bundle).length > 0);
  });

  test('整包 App 清完：沒有註解、沒有內部用字、頁內程式的指紋都對得上', () => {
    tool.cleanBundle(bundle);
    assert.deepStrictEqual(tool.checkBundle(bundle), []);
  });

  test('清完再清一次，結果一樣', () => {
    const files = ['index.html', 'src/app.js', 'src/styles.css', 'src/version.js', 'legal/manifest.json'];
    const read = () => files.map(file => fs.readFileSync(path.join(bundle, file), 'utf8'));
    const before = read();
    tool.cleanBundle(bundle);
    assert.deepStrictEqual(read(), before);
  });

  test('App 會去讀的檔一個都沒少', () => {
    const index = fs.readFileSync(path.join(bundle, 'index.html'), 'utf8');
    const wanted = [...index.matchAll(/<(?:script|link|img|source)\b[^>]*?\s(?:src|href)="([^"#?:]+)(?:\?[^"]*)?"/g)].map(m => m[1]);
    assert.ok(wanted.length > 20, '抓到的檔太少，這條檢查失效了');
    for (const file of wanted) assert.ok(fs.existsSync(path.join(bundle, file)), `少了 ${file}`);
    const code = ['src/app.js', 'src/i18n.js'].map(file => fs.readFileSync(path.join(bundle, file), 'utf8')).join('\n');
    for (const file of [...tool.INTERNAL_FILES, ...tool.NON_APP_FILES]) {
      const name = path.basename(file);
      assert.ok(!code.includes(`/${name}'`) && !code.includes(`/${name}"`), `App 會讀 ${name}，不能拿掉`);
    }
  });

  test('混進一段註解或一個內部用字，成品檢查會擋下來', () => {
    const target = path.join(bundle, 'src/health.js');
    const clean = fs.readFileSync(target, 'utf8');
    fs.writeFileSync(target, clean + '\n// 小抄\n');
    assert.ok(tool.checkBundle(bundle).some(p => p.includes('src/health.js') && p.includes('註解')));
    fs.writeFileSync(target, clean + "\nvoid '老闆';\n");
    assert.ok(tool.checkBundle(bundle).some(p => p.includes('src/health.js') && p.includes('內部用字')));
  });
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

test('兩個平台的打包都有清、也都拆開成品再查一次', () => {
  const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
  const android = read('.github/workflows/android-release.yml');
  assert.ok(/clean-app-bundle\.js android\/app\/src\/main\/assets\/public/.test(android));
  assert.ok(/clean-app-bundle\.js --check "\$RUNNER_TEMP\/apk-web/.test(android));
  assert.ok(android.indexOf('cap sync android') < android.indexOf('clean-app-bundle.js android')
    && android.indexOf('clean-app-bundle.js android') < android.indexOf('assembleRelease'), '安卓：順序要是 複製 → 清 → 組');
  const archive = read('scripts/ios-archive.sh');
  assert.ok(archive.indexOf('cap" sync ios') < archive.indexOf('clean-app-bundle.js')
    && archive.indexOf('clean-app-bundle.js') < archive.indexOf('xcodebuild \\'), 'iPhone：順序要是 複製 → 清 → 組');
  assert.ok(/clean-app-bundle\.js" --check "\$APP_PATH\/public"/.test(read('scripts/ios-export-app-store.sh')));
});

console.log(`\n${passed} 項全過`);
