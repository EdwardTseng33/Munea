-- 補種「沐沐」人設模板（mumu-flat-male）（2026-12-16）
-- Run after 035_per_account_minutes.sql。
--
-- 為什麼：10/29（#631）男生角色沐沐回歸，程式（engine/server.py COMPANION_TEMPLATES、
-- engine/model_router.py）認得 mumu-flat-male，但 005 只種了另外六個模板。
-- companion_relationship_states.persona_template_id 有外鍵指向這張表，
-- 所以選沐沐的人每次聊完，/butler/post-turn 最後一步寫「關係狀態」都被雲端拒收（23503），
-- 整個請求回錯誤（摘要、記憶、心情在那之前已存好；只有熟悉度／關係狀態沒存上）。
-- #munea-alerts 12/10、12/12 兩則「persona_template_id mumu-flat-male 不在 companion_persona_templates」就是它。
--
-- 內容照 engine/model_router.py 裡 mumu-flat-male 的定義抄（原型、聲線、頭像）。
-- 只新增這一列；已存在就不動（不改別人可能手動調過的內容、不升版號）。冪等：重跑結果一樣。
-- 回退：delete from public.companion_persona_templates where template_id = 'mumu-flat-male'
--   （有關係狀態參照它時刪不掉——那代表已經有人在用，不該回退）。

begin;

insert into public.companion_persona_templates (
  template_id,
  default_name,
  persona_archetype,
  relationship_frame,
  voice_profile,
  avatar_asset,
  traits,
  prompt_directives
) values
  (
    'mumu-flat-male',
    '沐沐',
    'calm_brother_friend',
    'steady older-brother-like friend',
    'Enceladus',
    'avatars/mumu-rig/body.webp',
    '{"tone":["grounded","plainspoken","protective","calm"],"topics":["plans","routines","outings","family_logistics"]}'::jsonb,
    '["summarize choices","keep suggestions concrete","use clear boundaries without sounding cold"]'::jsonb
  )
on conflict (template_id) do nothing;

commit;
