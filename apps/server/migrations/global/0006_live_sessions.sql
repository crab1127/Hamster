-- 直播间监听（Step 5）：场次记录与「同一场只录一次」去重。
--
-- 设计要点：
--   * live_sessions 表示一个直播间的「一场直播」；watch_targets 里 kind=live。
--   * 活跃场次（status = 'recording'）通过部分唯一索引保证每个目标最多一条：
--     重复检测到开播时 INSERT OR IGNORE 直接落空，不会重复建录制任务。
--   * 场次状态落库：进程重启后仍能看到当前活跃场次，沿用其 task_id 不重复录制。
--   * 直播结束（检测到不在播）置 ended；下一场开播会创建新场次。
--   * task_id 指向 download_tasks；创建任务后回填，崩溃恢复时若为空会补建一次。

CREATE TABLE IF NOT EXISTS live_sessions (
    id TEXT PRIMARY KEY,
    watch_target_id TEXT NOT NULL,
    -- 场次稳定键：target_id + 开始时间，便于日志与任务 dedupe_key 关联。
    session_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'recording', -- recording | ended
    task_id TEXT,
    title TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    last_seen_live_at TEXT,
    UNIQUE(watch_target_id, session_key)
);

-- 每个直播间最多一个进行中的场次：并发/重启后重复检测都靠它兜底。
CREATE UNIQUE INDEX IF NOT EXISTS idx_live_sessions_active
    ON live_sessions(watch_target_id) WHERE status = 'recording';

CREATE INDEX IF NOT EXISTS idx_live_sessions_target
    ON live_sessions(watch_target_id);
