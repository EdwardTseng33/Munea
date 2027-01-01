#!/usr/bin/env node
/* 打包前的最後一道清理：把安裝檔裡的「開發註解與內部紀錄」拿掉。

   為什麼：App 的畫面是網頁檔，安裝檔拆開就讀得到原始檔。註解是寫給開發的人看的
   （決策經過、檢測編號、內部討論），不該跟著安裝檔交到別人手上。

   原則：**程式一個字都不改**，只刪註解。
   - 刪完的程式重新拆成一個一個字詞，跟刪之前逐一比對；差一個就整個停下來。
   - 換行全部留著，所以手機回報的錯誤行號，跟程式庫裡的行號是同一行。
   - 只動 cap sync 複製出來的那一份，不動 web/ 底下的正本。

   用法（cap sync 之後、組安裝檔之前）：
       node scripts/clean-app-bundle.js android/app/src/main/assets/public
       node scripts/clean-app-bundle.js ios/App/App/public
   檢查成品（拆開安裝檔之後）：
       node scripts/clean-app-bundle.js --check <拆開後的 public 資料夾>
   開發包要連本機主機時加 --keep-local-hosts。

   守門：scripts/test-clean-app-bundle.js */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const acorn = require('acorn');
const csp = require('./app-csp');

/* 不屬於 App 的頁面：營運後台、機構端、測試頁、舊的真人臉素材。 */
const NON_APP_FILES = [
  'admin.html', 'src/admin.js', 'src/admin.css', 'src/admin-i18n.js',
  'src/i18n/admin-en.json', 'src/i18n/admin-ja.json', 'src/i18n/admin-es.json',
  'org.html', 'src/org.js', 'src/org.css', 'org-portal.html',
  'selftest.html', 'live-voice-test.html', 'flashhead-live-test.html', 'demo-face-local.html',
  'flashhead', 'demo-assets',
];

/* App 執行時不會讀的內部資料檔：翻譯審查紀錄、畫面盤點表、設定範例。 */
const INTERNAL_FILES = [
  'src/i18n/review-manifest.json',
  'src/i18n/app-surface-manifest.json',
  'src/i18n/app-surface-copy-manifest.json',
  'src/i18n/app-screen-manifest.json',
  'src/auth-config.example.js',
];

/* 第三方套件原樣保留：裡面的授權聲明依規定要跟著走。 */
const VENDOR_RE = /^(src\/vendor\/|cordova(_plugins)?\.js$)/;

/* 出貨檢查會拿這個檔跟正本逐位元組比對，不能動；內容有沒有內部字仍然會查。 */
const UNTOUCHED = new Set(['src/auth-config.js']);

const LOCAL_HOSTS = ['http://127.0.0.1:*', 'ws://127.0.0.1:*', 'http://localhost:*', 'ws://localhost:*'];

const INTERNAL_WORDS = /Edward|老闆|蘇菲|Sophie|Codex|霍爾|女巫|沙利曼|卡西法|馬魯克|蕪菁頭|拍板|資安檢測/;

const JS_OPTIONS = { ecmaVersion: 'latest', allowHashBang: true };

function parseJs(code) {
  let firstError = null;
  for (const sourceType of ['script', 'module']) {
    const comments = [];
    const tokens = [];
    try {
      const ast = acorn.parse(code, {
        ...JS_OPTIONS,
        sourceType,
        onComment: (block, text, start, end) => comments.push({ start, end }),
        onToken: token => tokens.push(token),
      });
      return { ast, comments, tokens };
    } catch (error) {
      firstError = firstError || error;
    }
  }
  throw firstError;
}

function newlinesOf(text) {
  return (text.match(/\r\n|\n|\r/g) || []).join('');
}

/* 把 [start, end) 這幾段拿掉、換行留著。註解後面就是行尾時，前面的空白一起拿掉。 */
function removeRanges(text, ranges) {
  let out = '';
  let at = 0;
  for (const { start, end } of ranges) {
    let before = text.slice(at, start);
    const kept = newlinesOf(text.slice(start, end));
    const next = text[end];
    const endsLine = next === undefined || next === '\n' || next === '\r';
    if (endsLine || kept) before = before.replace(/[ \t]+$/, '');
    const joins = !kept && !endsLine && /\S$/.test(before) && /\S/.test(next);
    out += before + kept + (joins ? ' ' : '');
    at = end;
  }
  return out + text.slice(at);
}

function tokenKey(code, token) {
  return token.type.label + '\u0000' + code.slice(token.start, token.end);
}

function lineOf(code) {
  const starts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') starts.push(i + 1);
  return position => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= position) low = mid; else high = mid - 1;
    }
    return low + 1;
  };
}

function assertSameProgram(before, beforeTokens, after, label) {
  const parsed = parseJs(after);
  if (parsed.comments.length) throw new Error(`${label}：還有 ${parsed.comments.length} 段註解沒清掉`);
  if (parsed.tokens.length !== beforeTokens.length) {
    throw new Error(`${label}：清理前後的程式不一樣長（${beforeTokens.length} → ${parsed.tokens.length}）`);
  }
  const lineBefore = lineOf(before);
  const lineAfter = lineOf(after);
  for (let i = 0; i < beforeTokens.length; i++) {
    const a = beforeTokens[i];
    const b = parsed.tokens[i];
    if (tokenKey(before, a) !== tokenKey(after, b) || lineBefore(a.start) !== lineAfter(b.start)) {
      throw new Error(`${label}：第 ${lineBefore(a.start)} 行清理前後不一樣`);
    }
  }
}

function stripJs(code, label = 'js') {
  const { comments, tokens } = parseJs(code);
  if (!comments.length) return code;
  const out = removeRanges(code, comments);
  assertSameProgram(code, tokens, out, label);
  return out;
}

/* 樣式檔：字串與 url(...) 裡的 /* 不是註解，要跳過。 */
const CSS_PART_RE = /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|url\(\s*[^"')\s][^)]*\)/g;

function cssComments(css) {
  const found = [];
  for (const match of css.matchAll(CSS_PART_RE)) {
    if (match[0].startsWith('/*')) found.push({ start: match.index, end: match.index + match[0].length });
  }
  return found;
}

function stripCss(css, label = 'css') {
  const comments = cssComments(css);
  if (!comments.length) return css;
  const out = removeRanges(css, comments);
  const squeeze = (text, ranges) => {
    let at = 0;
    let kept = '';
    for (const { start, end } of ranges) { kept += text.slice(at, start); at = end; }
    return (kept + text.slice(at)).replace(/\s+/g, '');
  };
  if (cssComments(out).length || squeeze(css, comments) !== squeeze(out, [])) {
    throw new Error(`${label}：清理前後的樣式不一樣`);
  }
  return out;
}

// 結尾照瀏覽器的認法：</script >、</style\n> 與 --!> 都算結束，漏認會把後面的畫面當成程式或註解
const HTML_PART_RE = /<!--[\s\S]*?--!?>|(<script\b[^>]*>)([\s\S]*?)(<\/script\b[^>]*>)|(<style\b[^>]*>)([\s\S]*?)(<\/style\b[^>]*>)/gi;

function isPlainScript(tag) {
  const type = /\stype\s*=\s*["']?([^"'\s>]+)/i.exec(tag);
  return !type || /^(module|text\/javascript|application\/javascript)$/i.test(type[1]);
}

function stripHtml(html, label = 'html') {
  return html.replace(HTML_PART_RE, (part, scriptOpen, script, scriptClose, styleOpen, style, styleClose, offset) => {
    if (scriptOpen) {
      const body = script.trim() && isPlainScript(scriptOpen) ? stripJs(script, `${label} 頁內程式`) : script;
      return scriptOpen + body + scriptClose;
    }
    if (styleOpen) return styleOpen + stripCss(style, `${label} 頁內樣式`) + styleClose;
    // 換行留著（行號不變）；兩邊都貼著字時也不補空白，畫面上的字距才不會變
    return newlinesOf(part);
  });
}

function htmlComments(html) {
  let count = 0;
  html.replace(HTML_PART_RE, (part, scriptOpen, script, scriptClose, styleOpen, style) => {
    if (scriptOpen) count += script.trim() && isPlainScript(scriptOpen) ? parseJs(script).comments.length : 0;
    else if (styleOpen) count += cssComments(style).length;
    else count += 1;
    return part;
  });
  return count;
}

/* 只取 window.MuneaVersion = {…} 那一段資料來比，不跑檔案後面碰畫面的程式。 */
function versionData(code) {
  const { ast } = parseJs(code);
  for (const { type, expression } of ast.body) {
    if (type !== 'ExpressionStatement' || expression.type !== 'AssignmentExpression') continue;
    if (!expression.left.property || expression.left.property.name !== 'MuneaVersion') continue;
    return vm.runInNewContext('(' + code.slice(expression.right.start, expression.right.end) + ')');
  }
  throw new Error('version.js：找不到 window.MuneaVersion');
}

/* 更新紀錄：畫面只給使用者看這一版（app.js openVersionSheet），以前每一版的內部紀錄不必出門。 */
function trimChangelog(code) {
  const { ast } = parseJs(code);
  let list = null;
  const walk = node => {
    if (!node || typeof node.type !== 'string' || list) return;
    if (node.type === 'Property' && node.key.name === 'changelog' && node.value.type === 'ArrayExpression') {
      list = node.value;
      return;
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') walk(value);
    }
  };
  walk(ast);
  if (!list || !list.elements.length) throw new Error('version.js：找不到更新紀錄 changelog');
  const first = list.elements[0];
  const out = code.slice(0, first.end) + ',\n  ]' + code.slice(list.end);
  const before = versionData(code);
  const after = versionData(out);
  const latestOnly = JSON.stringify({ ...before, changelog: before.changelog.slice(0, 1) });
  if (JSON.stringify(after) !== latestOnly) throw new Error('version.js：這一版的更新紀錄清理前後不一樣');
  return out;
}

/* 法務文件清單：App 只看「能不能給人看、放在哪」。誰核准、內部備註不必出門。 */
function redactLegalManifest(text) {
  const clean = value => {
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (/^(note|notes)$/i.test(key)) continue;
      out[key] = /^approvedBy$/i.test(key) && item ? 'owner' : clean(item);
    }
    return out;
  };
  return JSON.stringify(clean(JSON.parse(text)), null, 2) + '\n';
}

function refreshPolicy(html, keepLocalHosts) {
  if (!csp.META_RE.test(html)) return html;
  let policy = csp.buildPolicy(html);
  if (!keepLocalHosts) for (const host of LOCAL_HOSTS) policy = policy.replace(' ' + host, '');
  return html.replace(csp.META_RE, () => `<meta http-equiv="Content-Security-Policy" content="${policy}" />`);
}

function listFiles(root, sub = '') {
  return fs.readdirSync(path.join(root, sub), { withFileTypes: true }).flatMap(entry => {
    const relative = sub ? `${sub}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(root, relative) : [relative];
  });
}

function assertBundle(root) {
  if (!fs.existsSync(path.join(root, 'index.html'))) throw new Error(`${root} 不是 App 的網頁資料夾（沒有 index.html）`);
}

function cleanBundle(root, { keepLocalHosts = false } = {}) {
  assertBundle(root);
  if (path.resolve(root) === path.resolve(__dirname, '..', 'web')) throw new Error('web/ 是正本，不能在這裡清');
  for (const file of [...NON_APP_FILES, ...INTERNAL_FILES]) fs.rmSync(path.join(root, file), { force: true, recursive: true });
  const report = { files: 0, before: 0, after: 0 };
  for (const file of listFiles(root)) {
    if (VENDOR_RE.test(file) || UNTOUCHED.has(file)) continue;
    const kind = path.extname(file).toLowerCase();
    if (!['.js', '.css', '.html', '.svg'].includes(kind) && file !== 'legal/manifest.json') continue;
    const target = path.join(root, file);
    const text = fs.readFileSync(target, 'utf8');
    let out = text;
    if (file === 'legal/manifest.json') out = redactLegalManifest(text);
    else if (kind === '.js') out = stripJs(file === 'src/version.js' ? trimChangelog(text) : text, file);
    else if (kind === '.css') out = stripCss(text, file);
    else out = stripHtml(text, file);
    if (file === 'index.html') out = refreshPolicy(out, keepLocalHosts);
    report.files += 1;
    report.before += Buffer.byteLength(text);
    report.after += Buffer.byteLength(out);
    if (out !== text) fs.writeFileSync(target, out, 'utf8');
  }
  return report;
}

/* 成品檢查：回傳問題清單，空的才算過。 */
function checkBundle(root, { keepLocalHosts = false } = {}) {
  assertBundle(root);
  const problems = [];
  const files = listFiles(root);
  for (const file of INTERNAL_FILES) if (files.includes(file)) problems.push(`${file}：內部資料檔還在`);
  for (const file of NON_APP_FILES) {
    if (files.some(name => name === file || name.startsWith(file + '/'))) problems.push(`${file}：不屬於 App 的東西還在`);
  }
  for (const file of files) {
    if (VENDOR_RE.test(file)) continue;
    const kind = path.extname(file).toLowerCase();
    if (!['.js', '.css', '.html', '.svg', '.json', '.md', '.txt', '.map'].includes(kind)) continue;
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    text.split('\n').forEach((line, index) => {
      const hit = INTERNAL_WORDS.exec(line);
      if (hit) problems.push(`${file}:${index + 1}：內部用字「${hit[0]}」`);
    });
    if (UNTOUCHED.has(file)) continue;
    let left = 0;
    if (kind === '.js') left = parseJs(text).comments.length;
    else if (kind === '.css') left = cssComments(text).length;
    else if (kind === '.html' || kind === '.svg') left = htmlComments(text);
    else if (kind === '.map') problems.push(`${file}：不該有原始碼對照檔`);
    if (left) problems.push(`${file}：還有 ${left} 段註解`);
  }
  const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const policy = csp.currentPolicy(index);
  if (!policy) problems.push('index.html：少了內容安全規則');
  else {
    const allowed = csp.parsePolicy(policy)['script-src'] || [];
    csp.inlineScripts(index).forEach((code, i) => {
      if (!allowed.includes(csp.hashOf(code))) problems.push(`index.html：第 ${i + 1} 段頁內程式的指紋對不上，手機會擋掉它`);
    });
    if (!keepLocalHosts && LOCAL_HOSTS.some(host => policy.includes(host))) problems.push('index.html：連線名單還留著本機主機');
  }
  return problems;
}

module.exports = {
  NON_APP_FILES, INTERNAL_FILES, INTERNAL_WORDS, LOCAL_HOSTS,
  stripJs, stripCss, stripHtml, trimChangelog, redactLegalManifest, cleanBundle, checkBundle,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const options = { keepLocalHosts: args.includes('--keep-local-hosts') };
  const root = args.find(arg => !arg.startsWith('--'));
  if (!root) {
    console.error('用法：node scripts/clean-app-bundle.js [--check] [--keep-local-hosts] <public 資料夾>');
    process.exit(2);
  }
  try {
    if (!args.includes('--check')) {
      const report = cleanBundle(root, options);
      console.log(`清好 ${report.files} 個檔：${Math.round(report.before / 1024)} KB → ${Math.round(report.after / 1024)} KB`);
    }
    const problems = checkBundle(root, options);
    if (problems.length) {
      console.error(`FAIL 安裝檔的網頁資料夾還有 ${problems.length} 個問題：`);
      problems.slice(0, 30).forEach(problem => console.error('  - ' + problem));
      process.exit(1);
    }
    console.log('PASS 沒有開發註解、沒有內部用字，頁內程式的指紋都對得上');
  } catch (error) {
    console.error('FAIL ' + error.message);
    process.exit(1);
  }
}
