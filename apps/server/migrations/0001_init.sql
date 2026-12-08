-- 基线：素材管理完整表结构（空库一次性建齐）。
-- 规则：本文件一旦被应用就不再修改；后续变更新增 000N_*.sql。

-- ============ 素材主表 ============
-- 本地文件 / 网页链接 / 文本摘录 / 剪藏共用一张表，靠 asset_kind 区分形态。
-- 列表、搜索、标签、合集、回收站全部复用；内联配图用 attachment_of 从浏览面隐藏。
CREATE TABLE assets (
    id               TEXT PRIMARY KEY,             -- UUID v7
    asset_kind       TEXT NOT NULL DEFAULT 'file', -- file=本地文件；link=网页链接；text=选中文本
    file_path        TEXT NOT NULL,                -- file: 绝对路径；link: URL；text: 空串
    file_name        TEXT NOT NULL,                -- 展示名（文件名 / 页面标题 / 摘录首行）
    extension        TEXT,                         -- 小写扩展名，不含点；link/text 通常为 NULL
    mime_type        TEXT,                         -- MIME，如 image/png、video/mp4
    file_size        INTEGER,                      -- 字节数；link/text 可为 NULL
    fast_hash        TEXT,                         -- 快速内容指纹，用于初筛去重
    full_hash        TEXT,                         -- 完整内容哈希，用于精确去重
    width            INTEGER,                      -- 像素宽（图/视频）
    height           INTEGER,                      -- 像素高（图/视频）
    duration_ms      INTEGER,                      -- 时长毫秒（音/视频）
    fps              REAL,                         -- 帧率（视频）
    sample_rate      INTEGER,                      -- 采样率 Hz（音频）
    channels         INTEGER,                      -- 声道数（音频）
    color_dominant   TEXT,                         -- 主色，如 #rrggbb
    color_palette    TEXT,                         -- 调色板 JSON 文本
    platform_source  TEXT,                         -- 来源平台标记，如 bilibili / youtube
    source_url       TEXT,                         -- 采集原始 URL；link 素材通常与 file_path 同值
    rating           INTEGER,                      -- 1–5 星；NULL=未评分（与 0 区分）
    description      TEXT,                         -- 摘要/用户备注；text 素材的正文也放这里
    content          TEXT,                         -- 剪藏正文 markdown（与 description 分开，可很长）
    capture_kind     TEXT,                         -- 截图来源：page=整页 / region=区域；普通素材 NULL
    attachment_of    TEXT,                         -- 非空=剪藏内联附件，值为所属主素材 id（无 FK，孤儿由应用清理）
    usage_status     INTEGER DEFAULT 0,            -- 0=未用 / 1=已用 / 2=已导出
    created_at       TEXT NOT NULL,                -- 创建时间 RFC3339
    updated_at       TEXT NOT NULL,                -- 最后更新时间 RFC3339
    deleted_at       TEXT                          -- 软删除时间；NULL=未删除
);

-- 按指纹查重
CREATE INDEX idx_assets_hash       ON assets(fast_hash);
-- 精确哈希去重（仅有值时）
CREATE INDEX idx_assets_full_hash  ON assets(full_hash) WHERE full_hash IS NOT NULL;
-- 按扩展名筛选
CREATE INDEX idx_assets_ext        ON assets(extension);
-- 回收站 / 存活过滤
CREATE INDEX idx_assets_deleted    ON assets(deleted_at);
-- 按使用状态筛选
CREATE INDEX idx_assets_usage      ON assets(usage_status);
-- 按时长筛选（音视频）
CREATE INDEX idx_assets_duration   ON assets(duration_ms);
-- 按评分筛选（未评分不占索引）
CREATE INDEX idx_assets_rating     ON assets(rating) WHERE rating IS NOT NULL;
-- 按素材形态筛选
CREATE INDEX idx_assets_kind       ON assets(asset_kind);
-- 查某主素材的内联附件
CREATE INDEX idx_assets_attachment_of
    ON assets(attachment_of) WHERE attachment_of IS NOT NULL;

-- 同一 fast_hash 只允许一条未删除记录
CREATE UNIQUE INDEX idx_assets_fast_hash_unique
    ON assets(fast_hash) WHERE fast_hash IS NOT NULL AND deleted_at IS NULL;

-- 同一路径只允许一条未删除的本地文件（link/text 另有去重规则）
CREATE UNIQUE INDEX idx_assets_path_unique
    ON assets(file_path) WHERE deleted_at IS NULL AND asset_kind = 'file';

-- 同一个网址只收藏一次；软删后可重新收藏
CREATE UNIQUE INDEX idx_assets_link_unique
    ON assets(source_url) WHERE deleted_at IS NULL AND asset_kind = 'link';

-- ============ 标签 ============
-- 用户自定义标签字典。
CREATE TABLE tags (
    id          TEXT PRIMARY KEY,                  -- UUID v7
    name        TEXT NOT NULL UNIQUE,              -- 标签名，全局唯一
    color       TEXT DEFAULT '#666666',            -- 展示色
    created_at  TEXT NOT NULL                      -- 创建时间 RFC3339
);

-- 素材 ↔ 标签 多对多。
CREATE TABLE asset_tags (
    asset_id    TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, -- 素材 id
    tag_id      TEXT NOT NULL REFERENCES tags(id)   ON DELETE CASCADE, -- 标签 id
    PRIMARY KEY (asset_id, tag_id)
);

-- 按标签反查素材
CREATE INDEX idx_asset_tags_tag ON asset_tags(tag_id);

-- ============ 项目 ============
-- 扫描侧按路径派生的分组（当前偏副作用，非完整项目管理）。
CREATE TABLE projects (
    id          TEXT PRIMARY KEY,                  -- 项目 id（扫描时常等于路径派生键）
    name        TEXT NOT NULL,                     -- 展示名
    created_at  TEXT NOT NULL                      -- 创建时间 RFC3339
);

-- 素材 ↔ 项目 多对多。
CREATE TABLE asset_projects (
    asset_id    TEXT NOT NULL REFERENCES assets(id)    ON DELETE CASCADE, -- 素材 id
    project_id  TEXT NOT NULL REFERENCES projects(id)  ON DELETE CASCADE, -- 项目 id
    PRIMARY KEY (asset_id, project_id)
);

-- ============ 智能集合 ============
-- 保存的搜索条件（动态集合，不存成员列表）。
CREATE TABLE smart_collections (
    id           TEXT PRIMARY KEY,                 -- UUID v7
    name         TEXT NOT NULL,                    -- 集合名称
    filter_json  TEXT NOT NULL,                    -- 过滤条件 JSON（与搜索 API 同构）
    created_at   TEXT NOT NULL,                    -- 创建时间 RFC3339
    updated_at   TEXT NOT NULL                     -- 最后更新时间 RFC3339
);

-- ============ 分析任务队列 ============
-- 入库后的后台分析：缩略图 / 全量哈希 / 抽色 / 转写 / 向量等。
-- 要求 asset_id 已存在；与 download_tasks 分离（限流与生命周期不同）。
CREATE TABLE analysis_jobs (
    id             TEXT PRIMARY KEY,               -- UUID v7
    asset_id       TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, -- 目标素材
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
-- 按素材查任务
CREATE INDEX idx_jobs_asset  ON analysis_jobs(asset_id);

-- 同一素材同一类型只允许一个活跃任务
CREATE UNIQUE INDEX idx_jobs_active_unique
    ON analysis_jobs(asset_id, job_type) WHERE state IN ('pending', 'running');

-- ============ 缩略图 ============
-- 每个素材可有多档缩略图文件（磁盘路径存在 file_path）。
CREATE TABLE thumbnails (
    id          TEXT PRIMARY KEY,                  -- UUID v7
    asset_id    TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, -- 所属素材
    size_type   TEXT NOT NULL,                     -- small / medium / large
    width       INTEGER NOT NULL,                  -- 缩略图像素宽
    height      INTEGER NOT NULL,                  -- 缩略图像素高
    format      TEXT DEFAULT 'webp',               -- 文件格式
    file_path   TEXT NOT NULL,                     -- 缩略图磁盘绝对路径
    created_at  TEXT NOT NULL,                     -- 创建时间 RFC3339
    UNIQUE(asset_id, size_type)                    -- 每素材每档只留一份
);

-- ============ 素材全文索引 ============
-- 普通 FTS5 虚表（非 contentless）：支持按 asset_id DELETE 后重插。
-- 与 assets 外挂同步，由应用层 reindex；tokenize 来自分析任务，不是字幕表。
CREATE VIRTUAL TABLE assets_fts USING fts5(
    asset_id UNINDEXED,                            -- 素材 id（不参与分词）
    file_name,                                     -- 文件名
    file_path,                                     -- 路径 / URL
    tags_text,                                     -- 拼好的标签文本
    transcript,                                    -- 转写文本（分析任务产物）
    description,                                   -- 摘要 / 备注
    content,                                       -- 剪藏正文
    tokenize='unicode61'
);

-- ============ 监控目录 ============
-- 需要持续监视的本地根目录；运行状态在进程内，不入库。
CREATE TABLE watch_roots (
    id          TEXT PRIMARY KEY,                  -- UUID v7
    path        TEXT NOT NULL UNIQUE,              -- 规范化后的绝对路径
    recursive   INTEGER NOT NULL DEFAULT 1,        -- 1=递归监视子目录；0=仅本层
    created_at  TEXT NOT NULL                      -- 创建时间 RFC3339
);

-- ============ 虚拟文件夹 ============
-- 逻辑整理树，不搬动磁盘文件；物理浏览仍走 watch_roots + 路径前缀。
CREATE TABLE virtual_folders (
    id          TEXT PRIMARY KEY,                  -- UUID v7
    parent_id   TEXT REFERENCES virtual_folders(id) ON DELETE CASCADE, -- 父文件夹；NULL=根
    name        TEXT NOT NULL,                     -- 文件夹名（同级唯一由应用层保证）
    created_at  TEXT NOT NULL,                     -- 创建时间 RFC3339
    updated_at  TEXT NOT NULL                      -- 最后更新时间 RFC3339
);

-- 拉子树
CREATE INDEX idx_virtual_folders_parent ON virtual_folders(parent_id);

-- 素材 ↔ 虚拟文件夹 多对多（同一素材可进多个文件夹）。
CREATE TABLE asset_folder_members (
    asset_id    TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,            -- 素材 id
    folder_id   TEXT NOT NULL REFERENCES virtual_folders(id) ON DELETE CASCADE,   -- 文件夹 id
    PRIMARY KEY (asset_id, folder_id)
);

-- 按文件夹列成员
CREATE INDEX idx_asset_folder_members_folder ON asset_folder_members(folder_id);

-- ============ 素材向量 ============
-- 素材级嵌入（如 CLIP）；按 model_id 共存，换模型不覆盖旧行。
CREATE TABLE asset_embeddings (
    asset_id    TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, -- 素材 id
    model_id    TEXT NOT NULL,                     -- 模型标识
    dim         INTEGER NOT NULL,                  -- 向量维度
    embedding   BLOB NOT NULL,                     -- 向量字节（进程内 Top-K，暂无 ANN）
    updated_at  TEXT NOT NULL,                     -- 更新时间 RFC3339
    PRIMARY KEY (asset_id, model_id)
);

-- 按模型批量加载做相似度
CREATE INDEX idx_asset_embeddings_model ON asset_embeddings(model_id);

-- ============ 下载任务 ============
-- 采集下载队列：素材入库之前就存在，故不复用 analysis_jobs。
CREATE TABLE download_tasks (
    id               TEXT PRIMARY KEY,             -- UUID v7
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
    state            TEXT NOT NULL DEFAULT 'queued', -- queued / preparing / downloading / paused / completed / failed / cancelled
    progress         REAL NOT NULL DEFAULT 0,      -- 0.0–1.0 进度
    bytes_downloaded INTEGER NOT NULL DEFAULT 0,   -- 已下载字节
    bytes_total      INTEGER NOT NULL DEFAULT 0,   -- 总字节（未知时可为 0）
    error_message    TEXT,                         -- 失败原因
    file_path        TEXT,                         -- 落地文件绝对路径
    asset_id         TEXT REFERENCES assets(id) ON DELETE SET NULL, -- 入库后的素材 id；素材删了任务仍可留痕
    attempts         INTEGER NOT NULL DEFAULT 0,   -- 已尝试次数
    created_at       TEXT NOT NULL,                -- 创建时间 RFC3339
    updated_at       TEXT NOT NULL,                -- 最后更新时间 RFC3339
    started_at       TEXT,                         -- 开始下载时间
    finished_at      TEXT                          -- 结束时间
);

-- 调度与列表：按状态 + 创建时间
CREATE INDEX idx_download_tasks_state ON download_tasks(state, created_at);
-- 按 URL 回查，避免重复采集
CREATE INDEX idx_download_tasks_url ON download_tasks(url);

-- ============ 字幕轨 ============
-- 字幕不是素材：.vtt/.srt 不进 assets。这里只记「某素材有哪门语言的字幕」。
CREATE TABLE asset_subtitles (
    id            TEXT PRIMARY KEY,                -- UUID v7
    asset_id      TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, -- 所属素材
    lang          TEXT NOT NULL,                   -- 语言码，如 zh-Hans / en
    source        TEXT NOT NULL,                   -- downloaded=下载；asr=语音识别
    file_path     TEXT NOT NULL,                   -- sidecar 文件绝对路径
    segment_count INTEGER NOT NULL DEFAULT 0,      -- 片段条数
    created_at    TEXT NOT NULL,                   -- 创建时间 RFC3339
    updated_at    TEXT NOT NULL                    -- 更新时间 RFC3339
);

-- 一素材一语言只留一份
CREATE UNIQUE INDEX idx_asset_subtitles_unique ON asset_subtitles(asset_id, lang);
-- 按素材列字幕轨
CREATE INDEX idx_asset_subtitles_asset ON asset_subtitles(asset_id);

-- ============ 字幕片段 ============
-- cue 级时间轴文本；跳转精度等于 cue 起点，不做不可逆句级合并。
CREATE TABLE subtitle_segments (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,    -- 自增主键（兼 FTS segment_id）
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, -- 所属素材
    lang     TEXT NOT NULL,                        -- 语言码（与 asset_subtitles.lang 对应，无 FK）
    start_ms INTEGER NOT NULL,                     -- 开始毫秒
    end_ms   INTEGER NOT NULL,                     -- 结束毫秒
    text     TEXT NOT NULL                         -- cue 文本
);

-- 按素材时间轴读取
CREATE INDEX idx_subtitle_segments_asset ON subtitle_segments(asset_id, start_ms);
-- 按语言过滤
CREATE INDEX idx_subtitle_segments_lang  ON subtitle_segments(lang);

-- ============ 字幕片段全文索引 ============
-- trigram：中文子串可直接命中；查询词 < 3 字符时检索端回退 LIKE。
-- 普通虚表 + id 作 UNINDEXED，支持按行 DELETE 后重插。
CREATE VIRTUAL TABLE subtitle_segments_fts USING fts5(
    text,                                          -- 可检索正文
    segment_id UNINDEXED,                          -- 对应 subtitle_segments.id
    asset_id   UNINDEXED,                          -- 素材 id
    lang       UNINDEXED,                          -- 语言码
    tokenize = 'trigram'
);

-- ============ 字幕窗口向量 ============
-- 语义检索单位是「窗口」而非单条 cue：相邻 cue 合并到约 <=12s / <=120 字。
-- model_id 参与唯一键：换文本模型后旧向量保留，新模型另起一套行。
CREATE TABLE subtitle_windows (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,  -- 自增主键
    asset_id   TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, -- 所属素材
    lang       TEXT NOT NULL,                      -- 语言码
    start_ms   INTEGER NOT NULL,                   -- 窗口起点毫秒
    end_ms     INTEGER NOT NULL,                   -- 窗口终点毫秒
    text       TEXT NOT NULL,                      -- 窗口合并文本
    model_id   TEXT NOT NULL,                      -- 文本嵌入模型 id
    dim        INTEGER NOT NULL,                   -- 向量维度
    embedding  BLOB NOT NULL,                      -- 窗口向量
    updated_at TEXT NOT NULL                       -- 更新时间 RFC3339
);

-- 同素材同语言同起点同模型只留一行（重建时先删后插）
CREATE UNIQUE INDEX idx_subtitle_windows_unique
    ON subtitle_windows(asset_id, lang, start_ms, model_id);
-- 按模型批量加载做相似度
CREATE INDEX idx_subtitle_windows_model ON subtitle_windows(model_id);
