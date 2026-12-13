-- 全局库（`{app_dir}/mediaforge.db`）：跨库共享的状态，不随任何库搬走。
--
-- 分工（与 `library/0001_init.sql` 对应）：
--   - 这里放「不属于任何单个库」的东西：库注册表、应用设置、任务队列；
--   - 素材本体与整理结构在各自的库库；
--   - 库的身份仍以 `{库根}/library.json` 为准——搬库后目录能自证身份，不依赖这本账。
--
-- 为什么注册表进这里而不是继续用 libraries.json：JSON 文件没有并发保护，
-- 多库常驻后「注册表 + 任务队列 + 设置」都会频繁读写，放一个 SQLite 里才有统一的事务与写锁。

-- 规则：本文件是全局库的初始基线，一旦被应用就不再修改；后续变更新增 000N_*.sql。

-- ============ 库注册表 ============
-- 一条记录 = 一个已知的库。root 存规范化后的绝对路径。
CREATE TABLE libraries (
    id          TEXT PRIMARY KEY,                  -- 库 id，与 {库根}/library.json 的 id 一致
    name        TEXT NOT NULL,                     -- 展示名（可改，权威值仍在 library.json）
    root        TEXT NOT NULL UNIQUE,              -- 库根绝对路径；同一目录不能登记两次
    last_opened TEXT NOT NULL,                     -- 最近打开时间 RFC3339
    created_at  TEXT NOT NULL                      -- 首次登记时间 RFC3339
);

-- 最近打开的排前面（前端下拉顺序）
CREATE INDEX idx_libraries_last_opened ON libraries(last_opened DESC);

-- ============ 应用设置 ============
-- 扁平 KV：默认采集库、界面偏好等跨库生效的配置。
-- 值统一存字符串（JSON 片段），由读取方解释，避免为每个开关加一列。
CREATE TABLE app_settings (
    key        TEXT PRIMARY KEY,                   -- 设置键，如 collect.default_library_id
    value      TEXT NOT NULL,                      -- 值（字符串或 JSON 片段）
    updated_at TEXT NOT NULL                       -- 最后更新时间 RFC3339
);

-- ============ 分析任务队列 ============
-- 入库后的后台分析：缩略图 / 全量哈希 / 抽色 / 转写 / 向量等。
-- asset_id 指向各库的 assets；跨库无 FK。library_id 标明目标库。
CREATE TABLE analysis_jobs (
    id             TEXT PRIMARY KEY,               -- UUID v7
    library_id     TEXT NOT NULL,                  -- 目标库 id（无 FK：库可先卸载）
    asset_id       TEXT NOT NULL,                  -- 目标素材 id（跨库无 FK）
    job_type       TEXT NOT NULL,                  -- thumbnail / hash_full / color / transcribe / embed …
    state          TEXT NOT NULL DEFAULT 'pending', -- pending / running / completed / failed / cancelled
    priority       INTEGER DEFAULT 0,              -- 越大越优先
    attempts       INTEGER DEFAULT 0,              -- 已尝试次数
    max_attempts   INTEGER DEFAULT 3,              -- 最大尝试次数
    error_message  TEXT,                           -- 失败原因
    result_json    TEXT,                           -- 任务结果 JSON（如转写摘要）
    created_at     TEXT NOT NULL,                  -- 入队时间 RFC3339
    started_at     TEXT,                           -- 开始执行时间
    finished_at    TEXT                            -- 结束时间
);

-- worker 取任务：按状态 + 优先级 + 创建时间
CREATE INDEX idx_jobs_pickup ON analysis_jobs(state, priority DESC, created_at ASC);
-- 按库过滤
CREATE INDEX idx_jobs_library ON analysis_jobs(library_id);
-- 按素材查任务
CREATE INDEX idx_jobs_asset ON analysis_jobs(library_id, asset_id);

-- 同一库同一素材同一类型只允许一个活跃任务
CREATE UNIQUE INDEX idx_jobs_active_unique
    ON analysis_jobs(library_id, asset_id, job_type) WHERE state IN ('pending', 'running');

-- ============ 下载任务 ============
-- 采集下载队列：素材入库之前就存在，故不复用 analysis_jobs。
-- engine 区分执行器：ytdlp（默认）/ aria2（通用直链，迭代 30）。
-- asset_id 指向各库的 assets；跨库无 FK。
CREATE TABLE download_tasks (
    id               TEXT PRIMARY KEY,             -- UUID v7
    library_id       TEXT NOT NULL,                -- 目标库 id（无 FK）
    source           TEXT NOT NULL,                -- search=搜索结果下载；url=粘贴直链
    provider         TEXT,                         -- bilibili / youtube；直链未识别则为 NULL
    video_id         TEXT,                         -- 平台侧视频 id
    url              TEXT NOT NULL,                -- 下载目标 URL
    title            TEXT,                         -- 标题（probe/搜索回填）
    uploader         TEXT,                         -- 上传者 / UP 主
    duration_ms      INTEGER,                      -- 时长毫秒
    thumbnail_url    TEXT,                         -- 封面 URL
    quality          TEXT NOT NULL DEFAULT 'best', -- 质量偏好文案（best / 720p …）
    format_id        TEXT,                         -- probe 选定的格式选择器（如 137+ba）；可空
    engine           TEXT NOT NULL DEFAULT 'ytdlp', -- ytdlp / aria2
    state            TEXT NOT NULL DEFAULT 'queued', -- queued / preparing / downloading / paused / completed / failed / cancelled
    progress         REAL NOT NULL DEFAULT 0,      -- 0.0–1.0 进度
    bytes_downloaded INTEGER NOT NULL DEFAULT 0,   -- 已下载字节
    bytes_total      INTEGER NOT NULL DEFAULT 0,   -- 总字节（未知时可为 0）
    error_message    TEXT,                         -- 失败原因
    file_path        TEXT,                         -- 落地文件绝对路径
    asset_id         TEXT,                         -- 入库后的素材 id（跨库无 FK）
    attempts         INTEGER NOT NULL DEFAULT 0,   -- 已尝试次数
    created_at       TEXT NOT NULL,                -- 创建时间 RFC3339
    updated_at       TEXT NOT NULL,                -- 最后更新时间 RFC3339
    started_at       TEXT,                         -- 开始下载时间
    finished_at      TEXT                          -- 结束时间
);

-- 调度与列表：按状态 + 创建时间
CREATE INDEX idx_download_tasks_state ON download_tasks(state, created_at);
-- 按库过滤
CREATE INDEX idx_download_tasks_library ON download_tasks(library_id);
-- 按 URL 回查，避免同一库内重复采集
CREATE INDEX idx_download_tasks_url ON download_tasks(library_id, url);
