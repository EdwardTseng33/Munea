// 緊急聯絡人的通知，在真的資料庫規則上從頭走到尾（2026-12-23）：排入 → 每分鐘那一批領走 → 回報結果 → 換手機。
// 拋棄式 PostgreSQL（PGlite），假資料、不連任何資料庫、不送任何推播。
// 跑法：npm install --no-save @electric-sql/pglite@0.2.17
//       node scripts/sql_sandbox/check_safety_contact_push.mjs
import { freshDb } from "./migrate.mjs";

let failures = 0;
const check = (label, cond, detail) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${cond ? "" : "  → " + JSON.stringify(detail)}`);
  if (!cond) failures++;
};
const { db } = await freshDb(false);
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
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
// 名單存得進去（032 加的那把鑰匙）
await q("insert into public.family_state_entries(account_id, family_group_id, state_key, value) values ($1, $2, 'safetyContacts', $3)",
  [elderAcct, circle, JSON.stringify({ [elder]: [kid] })]);
check("緊急聯絡人名單存得進資料庫", (await q("select 1 from public.family_state_entries where state_key = 'safetyContacts'")).length === 1);

const phone = async (n) => (await q(`insert into public.push_devices(account_id, person_id, auth_user_id, environment, bundle_id, token, token_hash,
  permission_status, notifications_enabled) values ($1, $2, $3, 'production', 'net.munea.app', $4, $5, 'authorized', true) returning id`,
[kidAcct, kid, kidUser, String(n).repeat(64), `hash-${n}`]))[0].id;
const enqueue = async (key, actor = elder, expires = null) => (await q(`select (public.enqueue_notification_event(p_recipient_person_id => $1, p_event_type => 'health_alert',
  p_title => 't', p_body => 'b', p_public_title => 'pt', p_public_body => 'pb', p_sensitivity => 'health_sensitive', p_deep_link => 'munea://notifications',
  p_actor_person_id => $2, p_family_group_id => $3, p_resource_type => 'safety_alert', p_resource_id => 'r', p_dedupe_key => $4,
  p_metadata => '{"category":"guardian"}'::jsonb, p_expires_at => $5)).id`, [kid, actor, circle, key, expires]))[0].id;
const claim = () => q("select * from public.claim_notification_deliveries(50)");
const done = (id, status, code = null, retry = null) => q("select public.complete_notification_delivery($1, $2, null, $3, null, $4)", [id, status, code, retry]);
const deliveries = (event) => q("select * from public.notification_deliveries where event_id = $1 order by created_at", [event]);

// 一、手機還沒登記：事件留著、沒有投遞（後台會顯示「手機收不到」）
const early = await enqueue("early");
check("手機沒登記時不會假裝有送", (await deliveries(early)).length === 0);

// 二、手機開了通知：同一則再排一次就補送；每次開 App 都再登記，也只會送一次
const first = await phone(1);
check("同一則不會變成兩則", (await enqueue("early")) === early);
await enqueue("early");
check("手機登記後補送、而且只排一次", (await deliveries(early)).length === 1, await deliveries(early));

// 三、領走時帶得齊要送的東西；收下之後不會再領到
let batch = await claim();
check("領到的那筆帶著收件人、類型與第幾次", batch.length === 1 && batch[0].event_type === "health_alert" && batch[0].attempt_count === 1 && batch[0].public_body === "pb", batch);
await done(batch[0].delivery_id, "accepted");
check("Apple 收下之後不會重送", (await claim()).length === 0);

// 四、我們這邊失敗：留著，時間到再送
const second = await enqueue("second");
batch = await claim();
await done(batch[0].delivery_id, "failed", "InvalidProviderToken", 60);
check("失敗的先等一下，不會馬上狂送", (await claim()).length === 0);
await q("update public.notification_deliveries set next_attempt_at = now() - interval '1 second' where event_id = $1", [second]);
batch = await claim();
check("時間到會再送，而且記得是第二次", batch.length === 1 && batch[0].attempt_count === 2, batch);

// 五、他移除了 App：那支手機標成失效；換新手機後再登記，新手機收得到
await done(batch[0].delivery_id, "invalid_token", "Unregistered");
check("失效的手機不再算收得到", (await q("select 1 from public.push_devices where id = $1 and invalidated_at is not null and not notifications_enabled", [first])).length === 1);
const second_phone = await phone(2);
await enqueue("early");
check("換新手機後，新手機補得到", (await deliveries(early)).filter((d) => d.status === "queued").length === 1);

// 六、過期的不再送；這支手機換人登入前，前一位還沒送的先作廢（supabase_adapter.upsert_push_device 做的事）
await enqueue("expired", elder, new Date(Date.now() - 60000).toISOString());
const picked = await claim();
check("過期的不會跳到手機上", picked.length === 1 && picked[0].event_id === early, picked.map((b) => b.event_id));
await enqueue("third");
await q("update public.notification_deliveries set status = 'suppressed', error_code = 'device_changed_owner' where device_id = $1 and status in ('queued', 'sending', 'failed')", [second_phone]);
await q("update public.push_devices set person_id = $1, account_id = $2 where id = $3", [elder, elderAcct, second_phone]);
check("換人登入後，前一位的通知不會跳到新的人手機上", (await claim()).length === 0);

// 七、不在同一個家庭圈的人，排不進去
let refused = "";
try { await enqueue("stranger", kidAcct); } catch (e) { refused = e.message; }
check("不是同一個家庭圈的人排不進去", /not_in_family/.test(refused), refused);

console.log(failures ? `\n${failures} 項沒過` : "\n全部通過");
process.exit(failures ? 1 : 0);
