-- 迭代 00 基线：素材管理初始表结构
-- 规则：本文件一旦被应用就不再修改；后续变更新增 000N_*.sql。

-- ============ 素材主表 ============
CREATE TABLE assets (
    id               TEXT PRIMARY KEY,          -- UUID v7
    file_path        TEXT NOT NULL,             -- 规范化后的绝对路径
    file_name        TEXT NOT NULL,
    extension        TEXT,                      -- 小写，不含点
    mime_type        TEXT,
    file_size        INTEGER,
    fast_hash        TEXT,
    full_hash        TEXT,
    width            INTEGER,
    height           INTEGER,
    duration_ms      INTEGER,
    fps              REAL,
    sample_rate      INTEGER,
    channels         INTEGER,
    color_dominant   TEXT,
    color_palette    TEXT,
    platform_source  TEXT,
    usage_status     INTEGER DEFAULT 0,         -- 0 未用 / 1 已用 / 2 已导出
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    deleted_at       TEXT
);

CREATE INDEX idx_assets_hash       ON assets(fast_hash);
CREATE INDEX idx_assets_full_hash  ON assets(full_hash) WHERE full_hash IS NOT NULL;
CREATE INDEX idx_assets_ext        ON assets(extension);
CREATE INDEX idx_assets_deleted    ON assets(deleted_at);
CREATE INDEX idx_assets_usage      ON assets(usage_status);
CREATE INDEX idx_assets_duration   ON assets(duration_ms);

-- 去重兜底：同一 fast_hash 只允许一条未删除记录
CREATE UNIQUE INDEX idx_assets_fast_hash_unique
    ON assets(fast_hash) WHERE fast_hash IS NOT NULL AND deleted_at IS NULL;

-- 同一路径只允许一条未删除记录
CREATE UNIQUE INDEX idx_assets_path_unique
    ON assets(file_path) WHERE deleted_at IS NULL;

-- ============ 标签 ============
CREATE TABLE tags (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    color       TEXT DEFAULT '#666666',
    created_at  TEXT NOT NULL
);

CREATE TABLE asset_tags (
    asset_id    TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    tag_id      TEXT NOT NULL REFERENCES tags(id)   ON DELETE CASCADE,
    PRIMARY KEY (asset_id, tag_id)
);

CREATE INDEX idx_asset_tags_tag ON asset_tags(tag_id);

-- ============ 项目 ============
CREATE TABLE projects (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    created_at  TEXT NOT NULL
);

CREATE TABLE asset_projects (
    asset_id    TEXT NOT NULL REFERENCES assets(id)    ON DELETE CASCADE,
    project_id  TEXT NOT NULL REFERENCES projects(id)  ON DELETE CASCADE,
    PRIMARY KEY (asset_id, project_id)
);

-- ============ 智能集合 ============
CREATE TABLE smart_collections (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    filter_json  TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);

-- ============ 分析任务队列 ============
CREATE TABLE analysis_jobs (
    id             TEXT PRIMARY KEY,
    asset_id       TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    job_type       TEXT NOT NULL,      -- thumbnail / hash_full / color / transcribe ...
    state          TEXT NOT NULL DEFAULT 'pending',
    priority       INTEGER DEFAULT 0,
    attempts       INTEGER DEFAULT 0,
    max_attempts   INTEGER DEFAULT 3,
    error_message  TEXT,
    result_json    TEXT,
    created_at     TEXT NOT NULL,
    started_at     TEXT,
    finished_at    TEXT
);

CREATE INDEX idx_jobs_pickup ON analysis_jobs(state, priority DESC, created_at ASC);
CREATE INDEX idx_jobs_asset  ON analysis_jobs(asset_id);

-- 同一素材同一类型只允许一个活跃任务
CREATE UNIQUE INDEX idx_jobs_active_unique
    ON analysis_jobs(asset_id, job_type) WHERE state IN ('pending', 'running');

-- ============ 缩略图 ============
CREATE TABLE thumbnails (
    id          TEXT PRIMARY KEY,
    asset_id    TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    size_type   TEXT NOT NULL,         -- small / medium / large
    width       INTEGER NOT NULL,
    height      INTEGER NOT NULL,
    format      TEXT DEFAULT 'webp',
    file_path   TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    UNIQUE(asset_id, size_type)
);

-- ============ FTS5 ============
-- 普通虚表（非 contentless）：必须支持按 asset_id DELETE 后重插。
CREATE VIRTUAL TABLE assets_fts USING fts5(
    asset_id UNINDEXED,
    file_name,
    file_path,
    tags_text,
    transcript,
    tokenize='unicode61'
);
