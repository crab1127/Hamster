-- 迭代 18 / D-061：素材采集的下载任务。
--
-- 不复用 analysis_jobs：那张表的 asset_id 是 NOT NULL，而下载发生在素材存在之前。
-- 下载是长任务（几十秒到几分钟），与 CPU 密集的分析任务限流维度也不同。

CREATE TABLE download_tasks (
    id              TEXT PRIMARY KEY,
    -- search（从搜索结果点下载）/ url（粘贴直链）
    source          TEXT NOT NULL,
    provider        TEXT,                       -- bilibili / youtube / NULL（直链未识别）
    video_id        TEXT,
    url             TEXT NOT NULL,
    title           TEXT,
    uploader        TEXT,
    duration_ms     INTEGER,
    thumbnail_url   TEXT,
    quality         TEXT NOT NULL DEFAULT 'best',
    -- queued / preparing / downloading / paused / completed / failed / cancelled
    state           TEXT NOT NULL DEFAULT 'queued',
    progress        REAL NOT NULL DEFAULT 0,
    bytes_downloaded INTEGER NOT NULL DEFAULT 0,
    bytes_total     INTEGER NOT NULL DEFAULT 0,
    error_message   TEXT,
    file_path       TEXT,
    asset_id        TEXT REFERENCES assets(id) ON DELETE SET NULL,
    attempts        INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    started_at      TEXT,
    finished_at     TEXT
);

-- 调度器按 state + 创建时间挑任务；列表接口也走这个顺序。
CREATE INDEX idx_download_tasks_state ON download_tasks(state, created_at);

-- 下载目录落地后要按路径回查是否已入库，避免重复采集同一文件。
CREATE INDEX idx_download_tasks_url ON download_tasks(url);
