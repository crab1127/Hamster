-- 采集订阅（Step 4 / 播放列表监听）。
--
-- 设计要点：
--   * watch_targets = 被监听的来源（当前只落 playlist，live 留待 Step 5）。
--   * watch_entries = 每个来源「已发现过」的条目，UNIQUE 去重是自动入队不重复的核心。
--   * 来源记录与下载任务解耦：发现只写 watch_entries，入队才写 download_tasks，
--     任务表只加两个关联字段，老任务留空。
--   * 失败退避靠 consecutive_failures + last_checked_at 在应用层算，库里只存值。

CREATE TABLE IF NOT EXISTS watch_targets (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,                       -- playlist | live
    resolver_id TEXT NOT NULL DEFAULT 'ytdlp',
    source_url TEXT NOT NULL,
    -- 去掉签名/追踪参数后的稳定键：同一列表换个 query 不该建两条订阅。
    url_key TEXT NOT NULL,
    canonical_id TEXT NOT NULL DEFAULT '',    -- 平台侧的列表 ID / 房间 ID
    title TEXT,
    library_id TEXT NOT NULL,
    quality_id TEXT,                          -- 默认统一清晰度
    format_id TEXT,                           -- yt-dlp 选择器（quality_id 的实现细节）
    headers_json TEXT,                        -- 订阅自带的 Cookie / Referer（JSON 数组）
    enabled INTEGER NOT NULL DEFAULT 1,
    interval_seconds INTEGER NOT NULL DEFAULT 1800,
    last_checked_at TEXT,
    last_error TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_watch_targets_url_key
    ON watch_targets(kind, url_key);

CREATE TABLE IF NOT EXISTS watch_entries (
    id TEXT PRIMARY KEY,
    watch_target_id TEXT NOT NULL,
    -- 列表内稳定键（yt-dlp 的 id）；UNIQUE 保证同一条目只入队一次。
    entry_key TEXT NOT NULL,
    entry_url TEXT NOT NULL,
    title TEXT,
    task_id TEXT,
    state TEXT NOT NULL DEFAULT 'discovered',  -- discovered | queued | completed | failed
    first_seen_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(watch_target_id, entry_key)
);

CREATE INDEX IF NOT EXISTS idx_watch_entries_target ON watch_entries(watch_target_id);

ALTER TABLE download_tasks ADD COLUMN watch_target_id TEXT;
ALTER TABLE download_tasks ADD COLUMN dedupe_key TEXT;

CREATE INDEX IF NOT EXISTS idx_download_tasks_watch_target ON download_tasks(watch_target_id);
