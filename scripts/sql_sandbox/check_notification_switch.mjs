// 通知開關，在真的資料庫規則上走一次（2026-12-23）：補上 017 那張表 → 存 → 讀 → 關總開關 → 重開。
// 拋棄式 PostgreSQL（PGlite），假資料、不連任何資料庫、不送任何推播。
// 跑法：npm install --no-save @electric-sql/pglite@0.2.17
//       node scripts/sql_sandbox/check_notification_switch.mjs
import { readFileSync } from "node:fs";
import { freshDb } from "./migrate.mjs";

let failures = 0;
const check = (label, cond, detail) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${cond ? "" : "  → " + JSON.stringify(detail)}`);
  if (!cond) failures++;
};
const { db } = await freshDb(false);
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [acct, kid, user] = [11, 12, 13].map(U);
const sql017 = readFileSync(new URL("../../supabase/sql/017_notification_settings.sql", import.meta.url), "utf8");
const publicTables = async () => (await q("select tablename from pg_tables where schemaname = 'public' order by 1")).map((r) => r.tablename);

await q("insert into auth.users(id, email) values ($1, 'kid@example.invalid')", [user]);
await q("insert into public.accounts(id, name) values ($1, 'kid')", [acct]);
await q("insert into public.persons(id, account_id, display_name) values ($1, $2, 'kid')", [kid, acct]);

// 正式庫的現況：其他都有、只少這一張。補上時只能多一張表，其他不動。
await db.exec("drop table public.notification_settings");
const before = await publicTables();
await db.exec(sql017);
const after = await publicTables();
check("只多了一張 notification_settings，其他表不動", after.length === before.length + 1 && after.filter((t) => !before.includes(t)).join() === "notification_settings", after.filter((t) => !before.includes(t)));
await db.exec(sql017);
check("重跑一次不會出錯、也不會多東西", (await publicTables()).length === after.length);
check("有開資料列保護", (await q("select relrowsecurity from pg_class where oid = 'public.notification_settings'::regclass"))[0].relrowsecurity === true);
check("沒有對外開放的規則", (await q("select 1 from pg_policies where tablename = 'notification_settings'")).length === 0);

// 主機存設定的寫法（supabase_adapter.save_notification_settings）：同一個人只有一列，後存的蓋掉前面的
const save = (on, cats) => q(`insert into public.notification_settings(person_id, push_enabled, categories, updated_at) values ($1, $2, $3, now())
  on conflict (person_id) do update set push_enabled = excluded.push_enabled, categories = excluded.categories, updated_at = excluded.updated_at returning *`, [kid, on, JSON.stringify(cats)]);
await save(true, { family: true });
await save(false, { family: false });
const rows = await q("select * from public.notification_settings");
check("同一個人只有一列，記得最後一次", rows.length === 1 && rows[0].push_enabled === false && rows[0].categories.family === false, rows);

// 關總開關：名下兩支手機都停（supabase_adapter.disable_push_devices_for_person），排不進、也領不到；重新登記就恢復
const phone = async (n) => (await q(`insert into public.push_devices(account_id, person_id, auth_user_id, environment, bundle_id, token, token_hash,
  permission_status, notifications_enabled) values ($1, $2, $3, 'production', 'net.munea.app', $4, $5, 'authorized', true) returning id`,
[acct, kid, user, String(n).repeat(64), `hash-${n}`]))[0].id;
const [a, b] = [await phone(1), await phone(2)];
const enqueue = async (key) => (await q(`select (public.enqueue_notification_event(p_recipient_person_id => $1, p_event_type => 'health_alert', p_title => 't', p_body => 'b',
  p_public_title => 'pt', p_public_body => 'pb', p_sensitivity => 'health_sensitive', p_deep_link => 'munea://notifications', p_actor_person_id => $1, p_dedupe_key => $2)).id`, [kid, key]))[0].id;
const claim = () => q("select * from public.claim_notification_deliveries(50)");
const queued = async (id) => (await q("select 1 from public.notification_deliveries where event_id = $1", [id])).length;
await enqueue("before-off");
await q("update public.push_devices set notifications_enabled = false, invalidated_at = now() where account_id = $1 and person_id = $2 and invalidated_at is null", [acct, kid]);
check("關掉之前排好的，也不會再跳出來", (await claim()).length === 0);
const off = await enqueue("while-off");
check("關著的時候，兩支手機都不排", (await queued(off)) === 0);
await q("update public.push_devices set notifications_enabled = true, invalidated_at = null where id = $1", [a]);
const on = await enqueue("after-on");
const got = (await claim()).filter((r) => r.event_id === on);
check("重新打開的那支收得到，沒打開的那支不會", got.length === 1 && got[0].device_id === a && b !== a, got);

// 領件後補查收件人（supabase_adapter.claim_notification_deliveries）
check("用事件編號查得到收件人", (await q("select recipient_person_id from public.notification_events where id = any($1)", [[on]]))[0].recipient_person_id === kid);
// 刪掉這個人，設定一起消失
await q("delete from public.persons where id = $1", [kid]);
check("刪帳號時設定一起刪掉", (await q("select 1 from public.notification_settings")).length === 0);

console.log(failures ? `\n${failures} 項沒過` : "\n全部通過");
process.exit(failures ? 1 : 0);
