-- 播放列表订阅默认检查间隔由 30 分钟放宽到 60 分钟。
-- 只调整仍为旧默认值的播放列表订阅；用户手动改过的间隔保持不动。
UPDATE watch_targets
   SET interval_seconds = 3600,
       updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
 WHERE kind = 'playlist'
   AND interval_seconds = 1800;
