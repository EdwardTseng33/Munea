#!/usr/bin/env node
/* 測試共用：從 web/src/app.js 挑出指定的頂層函式與變數，放進沙盒真的執行（app.js 是一整支、不能直接載入）。
   找不到的名字會略過，所以同一支測試也能拿改版前的 app.js 來跑，看它是不是真的會失敗。 */
'use strict';
const fs = require('fs');
const vm = require('vm');

function pickTopLevel(source, names) {
  return names.map(name => {
    const fn = new RegExp('(?:^|\\n)((?:async )?function ' + name + '\\()').exec(source);
    if (fn) {
      const start = source.indexOf(fn[1], fn.index);
      const line = source.slice(start, source.indexOf('\n', start));
      return /\}$/.test(line) ? line : source.slice(start, source.indexOf('\n}\n', start) + 2);
    }
    const decl = new RegExp('(?:^|\\n)((?:const|let) ' + name + '\\b)').exec(source);
    if (!decl) return '';
    const start = source.indexOf(decl[1], decl.index);
    const rest = source.slice(start);
    const line = rest.slice(0, rest.indexOf('\n'));
    if (/;\s*(\/\/.*)?$/.test(line)) return line;
    const end = /\n[}\])]+[^\n]*;[^\n]*\n/.exec(rest);
    return rest.slice(0, end.index + end[0].length);
  }).join('\n');
}

function makeStorage(seed) {
  const map = new Map(Object.entries(seed || {}));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    key: index => (Array.from(map.keys())[index] === undefined ? null : Array.from(map.keys())[index]),
    get length() { return map.size; },
    json: key => (map.has(key) ? JSON.parse(map.get(key)) : null),
    keys: () => Array.from(map.keys()),
  };
}

// 短的等待（存檔前先等 0.35 秒之類）縮短五十倍；逾時護欄照原本的長度
const quickTimeout = (fn, ms) => setTimeout(fn, ms < 5000 ? Math.ceil(ms / 50) : ms);
const settle = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));

function loadApp(names, world, appPath = 'web/src/app.js') {
  const source = fs.readFileSync(appPath, 'utf8');
  world.window = world.window || world;
  vm.createContext(world);
  vm.runInContext(pickTopLevel(source, names) + '\n' + names.map(name => `if (typeof ${name} === 'function') globalThis.${name} = ${name};`).join('\n'), world, { filename: appPath });
  return world;
}

module.exports = { pickTopLevel, makeStorage, quickTimeout, settle, loadApp };
