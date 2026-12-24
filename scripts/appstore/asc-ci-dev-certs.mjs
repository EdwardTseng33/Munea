#!/usr/bin/env node
// 雲端打包會讓 Xcode 自動向蘋果申請一張「開發用」證書（名稱 Created via API），
// 雲端機器用完就丟、證書卻留在帳號裡；累積到上限（2026-12-02 撞到 12 張）就再也打不了包。
//
// 用法：
//   node asc-ci-dev-certs.mjs snapshot <file>     打包前：記下現在帳號裡有哪些開發證書
//   node asc-ci-dev-certs.mjs revoke-new <file>   打包後：只撤掉「這一次打包新申請」的那幾張
//   node asc-ci-dev-certs.mjs list                只列出來，不動任何東西
// 只撤「打包前沒有、打包後才出現、而且是 API 申請」的開發證書——不碰個人電腦的、不碰發行（送審）證書，
// 也不碰同時間別的打包正在用的那張（因為它在 snapshot 時已經存在，或不是這次新增的）。
import crypto from 'crypto';
import fs from 'fs';

const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_PATH } = process.env;
const [mode, file] = process.argv.slice(2);
const b64url = (b) => Buffer.from(b).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(JSON.stringify({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' }));
  const p = b64url(JSON.stringify({ iss: ASC_ISSUER_ID, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' }));
  const s = crypto.createSign('SHA256');
  s.update(`${h}.${p}`);
  return `${h}.${p}.${b64url(s.sign({ key: fs.readFileSync(ASC_PRIVATE_KEY_PATH, 'utf8'), dsaEncoding: 'ieee-p1363' }))}`;
}

async function api(path, init = {}) {
  const r = await fetch('https://api.appstoreconnect.apple.com' + path, {
    ...init,
    headers: { Authorization: 'Bearer ' + jwt(), 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (r.status === 204) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`HTTP ${r.status} ${path}: ${j.errors?.[0]?.detail || ''}`);
  return j;
}

async function devCerts() {
  const j = await api('/v1/certificates?limit=200&filter[certificateType]=DEVELOPMENT&fields[certificates]=certificateType,displayName,name,expirationDate');
  return j.data.map((c) => ({ id: c.id, name: c.attributes.displayName || c.attributes.name || '', exp: (c.attributes.expirationDate || '').slice(0, 10) }));
}

const isApiCreated = (c) => /created via api/i.test(c.name);

if (!ASC_KEY_ID || !ASC_ISSUER_ID || !ASC_PRIVATE_KEY_PATH) {
  console.log('沒有 App Store Connect 鑰匙，跳過開發證書檢查');
  process.exit(0);
}

const certs = await devCerts();
if (mode === 'list') {
  console.log(`開發證書 ${certs.length} 張（其中雲端打包申請的 ${certs.filter(isApiCreated).length} 張）`);
  certs.forEach((c) => console.log(`  ${c.exp} ${c.name}`));
} else if (mode === 'snapshot') {
  fs.writeFileSync(file, JSON.stringify(certs.map((c) => c.id)));
  console.log(`打包前：開發證書 ${certs.length} 張`);
  if (certs.length >= 10) console.log(`::warning::開發證書已有 ${certs.length} 張，接近蘋果上限；請清掉舊的雲端打包證書`);
} else if (mode === 'revoke-new') {
  let before = [];
  try { before = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    console.log('沒有打包前的紀錄，為了不誤撤別的打包正在用的證書，這次不撤');
    process.exit(0);
  }
  const fresh = certs.filter((c) => !before.includes(c.id) && isApiCreated(c));
  for (const c of fresh) {
    await api(`/v1/certificates/${c.id}`, { method: 'DELETE' });
    console.log(`已撤掉這次打包新申請的開發證書（到期 ${c.exp}）`);
  }
  if (!fresh.length) console.log('這次打包沒有新申請開發證書');
} else {
  console.error('用法：snapshot <file> | revoke-new <file> | list');
  process.exit(2);
}
