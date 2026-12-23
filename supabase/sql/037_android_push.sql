-- 安卓手機也收得到沐寧主機推過去的通知（2026-12-23）
-- Run after 035_per_account_minutes.sql（036 是另一張、互不相干，先後都可以）。
--
-- 為什麼：用戶設了緊急聯絡人，通知就要真的送到對方手機；以前只有 iPhone 收得到。
-- 改了什麼：
--   1. push_devices.platform 多收 'android'；notification_deliveries.channel 多收 'fcm'（Google 的推播服務）。
--   2. 排通知時，安卓手機排成 fcm。先只排 health_alert（緊急聯絡人警訊、你被設為緊急聯絡人）。
--   3. 領通知時要說自己會送哪幾條路；沒說就只給 iPhone 的。
--      → 舊版主機照舊只領得到 iPhone 的，不會把安卓的拿去送給 Apple、害那支手機被標成失效。
-- 順序：這份先套、主機後上、安卓 App 最後。每一步都不影響現在的 iPhone 推播。
-- 不動任何既有資料；整份可以重複執行。
-- 退回：主機退版就好，這份留著不礙事。真的要還原：先 drop 這裡的 claim_notification_deliveries(integer, text[])、
--       刪掉 platform='android' 的裝置，再重跑 016 的兩個函式與兩條限制。

begin;

alter table public.push_devices drop constraint if exists push_devices_platform_check;
alter table public.push_devices add constraint push_devices_platform_check
  check (platform in ('ios', 'android'));

alter table public.notification_deliveries drop constraint if exists notification_deliveries_channel_check;
alter table public.notification_deliveries add constraint notification_deliveries_channel_check
  check (channel in ('apns', 'fcm'));

comment on table public.push_devices is
  'Backend-only push tokens (APNs for iOS, FCM for Android). App clients receive sanitized device status and never read tokens directly.';
comment on table public.notification_deliveries is
  'Retryable push outbox. accepted means Apple or Google accepted the request, not that the device displayed it.';
comment on column public.notification_deliveries.apns_id is
  'Provider message id: apns-id from Apple, or the message name from Google (channel = fcm).';


create or replace function public.enqueue_notification_event(
  p_recipient_person_id uuid,
  p_event_type text,
  p_title text,
  p_body text,
  p_public_title text,
  p_public_body text,
  p_sensitivity text,
  p_deep_link text,
  p_actor_person_id uuid default null,
  p_family_group_id uuid default null,
  p_resource_type text default null,
  p_resource_id text default null,
  p_dedupe_key text default null,
  p_metadata jsonb default '{}'::jsonb,
  p_expires_at timestamptz default null
)
returns public.notification_events
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account_id uuid;
  v_event public.notification_events;
begin
  select p.account_id into v_account_id
  from public.persons p
  where p.id = p_recipient_person_id;

  if v_account_id is null then
    raise exception 'notification_recipient_not_found';
  end if;

  if p_family_group_id is not null
     and p_event_type not in ('invitation_applied', 'invitation_decided') then
    if not exists (
      select 1 from public.family_memberships fm
      where fm.family_group_id = p_family_group_id
        and fm.person_id = p_recipient_person_id
    ) then
      raise exception 'notification_recipient_not_in_family';
    end if;
    if p_actor_person_id is not null and not exists (
      select 1 from public.family_memberships fm
      where fm.family_group_id = p_family_group_id
        and fm.person_id = p_actor_person_id
    ) then
      raise exception 'notification_actor_not_in_family';
    end if;
  end if;

  insert into public.notification_events (
    account_id, recipient_person_id, actor_person_id, family_group_id,
    event_type, resource_type, resource_id, title, body,
    public_title, public_body, sensitivity, deep_link, dedupe_key,
    metadata, expires_at
  ) values (
    v_account_id, p_recipient_person_id, p_actor_person_id, p_family_group_id,
    p_event_type, p_resource_type, p_resource_id, p_title, p_body,
    p_public_title, p_public_body, p_sensitivity, p_deep_link, p_dedupe_key,
    coalesce(p_metadata, '{}'::jsonb), p_expires_at
  )
  on conflict (recipient_person_id, dedupe_key) where dedupe_key is not null
  do update set updated_at = public.notification_events.updated_at
  returning * into v_event;

  -- 037：安卓走 Google（fcm）、iPhone 走 Apple（apns）。安卓先只收 health_alert（緊急聯絡人的兩種通知）；
  -- 其他種類之後要開，改這一個條件就好。
  insert into public.notification_deliveries (event_id, device_id, channel)
  select v_event.id, d.id, case when d.platform = 'android' then 'fcm' else 'apns' end
  from public.push_devices d
  where d.person_id = p_recipient_person_id
    and (d.platform = 'ios' or p_event_type = 'health_alert')
    and d.notifications_enabled
    and d.permission_status in ('authorized', 'provisional')
    and d.invalidated_at is null
  on conflict (event_id, device_id, channel) do nothing;

  return v_event;
end;
$$;


-- 回傳欄位變了，不能直接覆蓋，要先拿掉舊的；在同一筆交易裡做，中間不會有「沒有這支函式」的空窗。
drop function if exists public.claim_notification_deliveries(integer);
drop function if exists public.claim_notification_deliveries(integer, text[]);

create function public.claim_notification_deliveries(
  p_limit integer default 50,
  p_channels text[] default array['apns']
)
returns table (
  delivery_id uuid,
  event_id uuid,
  device_id uuid,
  token text,
  environment text,
  bundle_id text,
  show_sensitive_content boolean,
  event_type text,
  title text,
  body text,
  public_title text,
  public_body text,
  sensitivity text,
  deep_link text,
  resource_id text,
  metadata jsonb,
  attempt_count integer,
  channel text,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with candidates as (
    select d.id
    from public.notification_deliveries d
    where (
      (d.status in ('queued', 'failed') and d.next_attempt_at <= now())
      or (d.status = 'sending' and d.last_attempt_at < now() - interval '5 minutes')
    )
      and d.attempt_count < 10
      and d.channel = any(p_channels)
    order by d.next_attempt_at, d.created_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 200))
  ), claimed as (
    update public.notification_deliveries d
    set status = 'sending',
        attempt_count = d.attempt_count + 1,
        last_attempt_at = now(),
        error_code = null,
        error_detail = null
    from candidates c
    where d.id = c.id
    returning d.*
  )
  select
    c.id, c.event_id, c.device_id, pd.token, pd.environment, pd.bundle_id,
    pd.show_sensitive_content, ne.event_type, ne.title, ne.body,
    ne.public_title, ne.public_body, ne.sensitivity, ne.deep_link,
    ne.resource_id, ne.metadata, c.attempt_count,
    c.channel, ne.expires_at
  from claimed c
  join public.push_devices pd on pd.id = c.device_id
  join public.notification_events ne on ne.id = c.event_id
  where pd.invalidated_at is null
    and pd.notifications_enabled
    and (ne.expires_at is null or ne.expires_at > now());
end;
$$;

revoke all on function public.claim_notification_deliveries(integer, text[]) from public, anon, authenticated;
grant execute on function public.claim_notification_deliveries(integer, text[]) to service_role;

commit;

-- 讓資料庫的對外接口馬上認得新的函式簽名（不用等它自己更新）。
notify pgrst, 'reload schema';
