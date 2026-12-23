// 037（2026-12-23）：安卓手機也收得到緊急聯絡人的通知。在拋棄式 PostgreSQL（PGlite）上照正式線的順序走一遍：
// 先跑到 035（現在的正式庫）、放一支 iPhone 和一則還沒送的通知，再套 037，看 iPhone 有沒有受影響、安卓通不通。
// 假資料、不連任何資料庫、不送任何推播。
// 跑法：npm install --no-save @electric-sql/pglite@0.2.17
//       node scripts/sql_sandbox/check_037_android_push.mjs
import fs from "node:fs";
import path from "node:path";
import { freshDb, repo } from "./migrate.mjs";

let failures = 0;
const check = (label, cond, detail) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${cond ? "" : "  → " + JSON.stringify(detail)}`);
  if (!cond) failures++;
};
const { db, results } = await freshDb(false, { upTo: "035" });
const missing = results.filter(([f, r]) => r !== "ok" && !/^00[459]_/.test(f));
check("001→035 跑得完（004／005／009 需要 pgvector，PGlite 本來就跑不了）", missing.length === 0, missing);

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const refused = async (fn) => { try { await fn(); return ""; } catch (e) { return e.message; } };
const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [elderAcct, elder, circle, kidAcct, kid, kidUser] = [1, 2, 3, 11, 12, 13].map(U);

await q("insert into auth.users(id, email) values ($1, 'kid@example.invalid')", [kidUser]);
for (const [acct, person, label] of [[elderAcct, elder, "elder"], [kidAcct, kid, "kid"]]) {
  await q("insert into public.accounts(id, name) values ($1, $2)", [acct, label]);
  await q("insert into public.persons(id, account_id, display_name) values ($1, $2, $3)", [person, acct, label]);
}
await q("insert into public.family_groups(id, account_id) values ($1, $2)", [circle, elderAcct]);
for (const [person, role] of [[elder, "primary_user"], [kid, "family_contact"]]) {
  await q("insert into public.family_memberships(account_id, family_group_id, person_id, role) values ($1, $2, $3, $4)", [elderAcct, circle, person, role]);
}
const phone = async (platform, token) => (await q(`insert into public.push_devices(account_id, person_id, auth_user_id, platform, environment, bundle_id, token, token_hash,
  permission_status, notifications_enabled) values ($1, $2, $3, $4, 'production', 'net.munea.app', $5, $6, 'authorized', true) returning id`,
[kidAcct, kid, kidUser, platform, token, "hash-" + token]))[0].id;
const enqueue = async (key, type = "health_alert", expires = null) => (await q(`select (public.enqueue_notification_event(p_recipient_person_id => $1, p_event_type => $2,
  p_title => 't', p_body => 'b', p_public_title => 'pt', p_public_body => 'pb', p_sensitivity => 'health_sensitive', p_deep_link => 'munea://notifications',
  p_actor_person_id => $3, p_family_group_id => $4, p_dedupe_key => $5, p_expires_at => $6)).id`, [kid, type, elder, circle, key, expires]))[0].id;
const channels = async (event) => (await q("select channel from public.notification_deliveries where event_id = $1 order by channel", [event])).map((r) => r.channel).join(",");
const oldClaim = () => q("select * from public.claim_notification_deliveries(p_limit => 50)");          // 現在正式主機的叫法
const claim = (list) => q("select * from public.claim_notification_deliveries(p_limit => 50, p_channels => $1)", [list]);
const done = (id, status, code = null, retry = null) => q("select public.complete_notification_delivery($1, $2, $3, $4, null, $5)", [id, status, status === "accepted" ? "projects/p/messages/1" : null, code, retry]);

// 套之前：安卓登記不進去，iPhone 已經有一則在等
check("套之前，安卓手機登記不進去", /push_devices_platform_check/.test(await refused(() => phone("android", "early"))));
const iphone = await phone("ios", "iphone");
const waiting = await enqueue("waiting");

const sql = fs.readFileSync(path.join(repo, "supabase/sql/037_android_push.sql"), "utf8");
check("037 套得上去", (await refused(() => db.exec(sql))) === "");
check("037 重複套也沒事", (await refused(() => db.exec(sql))) === "");
check("原本登記的 iPhone 還在、還收得到", (await q("select 1 from public.push_devices where id = $1 and platform = 'ios' and notifications_enabled", [iphone])).length === 1);
check("只剩一支領通知的函式（兩支並存時接口會分不清）", (await q("select 1 from pg_proc where proname = 'claim_notification_deliveries'")).length === 1);

// 舊版主機還在跑的那段時間
const droid = await phone("android", "android");
const both = await enqueue("both");
check("緊急聯絡人的通知：iPhone 和安卓各排一筆", (await channels(both)) === "apns,fcm", await channels(both));
let batch = await oldClaim();
check("舊版主機只領得到 iPhone 的（安卓的不會被拿去送給 Apple）", batch.length === 2 && batch.every((b) => b.channel === "apns"), batch.map((b) => b.channel));
check("套之前就在等的那則，照樣領得到", batch.some((b) => b.event_id === waiting));
for (const row of batch) await done(row.delivery_id, "accepted");

// 新版主機
batch = await claim(["apns", "fcm"]);
check("新版主機領得到安卓的那筆，帶著代碼、走哪條路與文案", batch.length === 1 && batch[0].channel === "fcm" && batch[0].token === "android" && batch[0].public_body === "pb" && batch[0].attempt_count === 1, batch);
await done(batch[0].delivery_id, "failed", "UNAVAILABLE", 60);
check("失敗的先等一下，不會馬上狂送", (await claim(["apns", "fcm"])).length === 0);
await q("update public.notification_deliveries set next_attempt_at = now() - interval '1 second' where event_id = $1", [both]);
check("Apple 已收下的不會因此重送、安卓的是第二次", (batch = await claim(["apns", "fcm"])).length === 1 && batch[0].channel === "fcm" && batch[0].attempt_count === 2, batch);
await done(batch[0].delivery_id, "accepted");
check("Google 收下後記得住它回的編號", (await q("select apns_id from public.notification_deliveries where event_id = $1 and channel = 'fcm' and status = 'accepted'", [both]))[0]?.apns_id === "projects/p/messages/1");

check("家人帶話先只送 iPhone", (await channels(await enqueue("relay", "family_relay"))) === "apns");
for (const row of await claim(["apns"])) await done(row.delivery_id, "accepted");

const soon = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
await enqueue("expiring", "health_alert", soon);
await enqueue("expired", "health_alert", new Date(Date.now() - 60000).toISOString());
batch = await claim(["fcm"]);
check("過期的不領；沒過期的帶著到期時間（要告訴 Google 留到什麼時候）", batch.length === 1 && new Date(batch[0].expires_at).toISOString() === soon, batch.map((b) => b.expires_at));

await done(batch[0].delivery_id, "invalid_token", "UNREGISTERED");
check("他移除了 App：那支安卓標成失效，iPhone 不受影響", (await q("select platform from public.push_devices where invalidated_at is null")).map((r) => r.platform).join() === "ios");
check("之後的通知不再排給失效的安卓", (await channels(await enqueue("after"))) === "apns");
check("不認得的平台一樣擋掉", /push_devices_platform_check/.test(await refused(() => phone("web", "browser"))));

const grants = (await q(`select r.rolname from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role')
  and has_function_privilege(r.rolname, 'public.claim_notification_deliveries(integer, text[])', 'execute')`)).map((r) => r.rolname);
check("領通知（看得到手機代碼）只有主機可以，App 端不行", grants.join() === "service_role", grants);
void droid;

console.log(failures ? `\n${failures} 項沒過` : "\n全部通過");
process.exit(failures ? 1 : 0);
