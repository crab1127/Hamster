-- 直播间监听状态：检查结果与用户停录分开存，列表上的「是否在录制」由绑定任务现算。
--
-- last_live_status：最近一次直播检查结果（live / not_live / upcoming / ended / unknown）。
-- 检查失败写成 unknown，避免旧场次继续显示「直播中」。
-- user_stopped：用户对本场主动停止或取消后置 1；同一场仍开播时调度器不再自动续录。

ALTER TABLE watch_targets ADD COLUMN last_live_status TEXT;

ALTER TABLE live_sessions ADD COLUMN user_stopped INTEGER NOT NULL DEFAULT 0;

-- 升级前已经确认开播、且最近一次检查没有报错的房间，先按直播中回填。
UPDATE watch_targets
   SET last_live_status = 'live'
 WHERE kind = 'live'
   AND last_error IS NULL
   AND id IN (
        SELECT watch_target_id FROM live_sessions WHERE status = 'recording'
   );
