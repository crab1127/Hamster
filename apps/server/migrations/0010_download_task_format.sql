-- 迭代 23 / D-079：链接解析选定的格式选择器。
--
-- 存 `format_id`（可能形如 `137+ba`，服务端 probe 时已经拼好音轨），
-- 续传 / 重试 / 重启恢复都沿用它，避免用户选完 720P 之后被降回 best。
-- 可空：老任务与「只给 quality」的调用方不受影响。
ALTER TABLE download_tasks ADD COLUMN format_id TEXT;
