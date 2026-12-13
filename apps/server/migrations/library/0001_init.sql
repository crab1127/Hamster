-- 库库（每个库一份 `{库根}/mediaforge.db`）：素材、标签、整理结构、字幕、画板。
--
-- 与 `global/0001_init.sql` 的分工：
--   - 这里全部是「跟着库走」的业务数据，搬库 = 整个目录搬走；
--   - 跨库共享的东西（库注册表、设置、任务队列）在全局库，不在这里。
--
-- 规则：本文件是库库的初始基线，一旦被应用就不再修改；后续变更新增 000N_*.sql。

-- ============ 素材主表 ============
-- 本地文件 / 网页链接 / 文本摘录 / 剪藏共用一张表，靠 asset_kind 区分形态。
-- 列表、搜索、标签、画板、回收站全部复用；内联配图用 attachment_of 从浏览面隐藏。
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
    -- 存储语义（迭代 40 / D-091）：
    --   reference = 原地索引，file_path 指向库外的用户文件，搬库不动；
    --   managed   = 库内托管，文件在 {库根}/assets 下，搬库时随目录走。
    storage_mode     TEXT NOT NULL DEFAULT 'reference',
    rel_path         TEXT,                         -- 仅 managed：相对库根的路径，搬库后按新根重算
    source_path      TEXT,                         -- 托管前的原始位置（仅溯源展示，不参与路径解析）
    thumbnail_path   TEXT,                         -- 唯一预览图绝对路径（随搬库 rebase）
    thumbnail_width  INTEGER,                      -- 预览图像素宽
    thumbnail_height INTEGER,                      -- 预览图像素高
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
-- 统计托管 / 引用各有多少
CREATE INDEX idx_assets_storage_mode ON assets(storage_mode);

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
-- 整棵树存一份扁平 nodes[] JSON（与 boards.content 同套路）；成员关系仍拆表便于搜索。
CREATE TABLE virtual_folder_tree (
    id         INTEGER PRIMARY KEY CHECK (id = 1), -- 单例行
    content    TEXT NOT NULL DEFAULT '{"nodes":[]}', -- {"nodes":[{id,parent_id,name,created_at,updated_at},...]}
    updated_at TEXT NOT NULL                       -- 树整体最后更新时间 RFC3339
);

-- 空树占位，读路径始终能拿到一行。
INSERT INTO virtual_folder_tree (id, content, updated_at)
VALUES (1, '{"nodes":[]}', '1970-01-01T00:00:00Z');

-- 素材 ↔ 虚拟文件夹 多对多（同一素材可进多个文件夹）。
-- folder_id 对应 content.nodes[].id；无 FK，删节点时由应用层清成员。
CREATE TABLE asset_folder_members (
    asset_id    TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, -- 素材 id
    folder_id   TEXT NOT NULL,                     -- 虚拟夹节点 id（见上）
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

-- ============ 画板 ============
-- 手动装入素材的容器，不是「按规则实时求值」的智能合集。
-- 节点与连线不分表：整张画布（nodes + edges）序列化进 content JSON，
-- 形态对齐 JSON Canvas（type: text/file/link/group；file/link 用 asset_id 指素材）。
CREATE TABLE boards (
    id          TEXT PRIMARY KEY,                  -- UUID v7
    name        TEXT NOT NULL,                     -- 画板名称
    description TEXT NOT NULL DEFAULT '',          -- 画板描述
    content     TEXT NOT NULL DEFAULT '{"nodes":[],"edges":[]}',  -- 画布 JSON
    created_at  TEXT NOT NULL,                     -- 创建时间 RFC3339
    updated_at  TEXT NOT NULL                      -- 最近一次内容变化时间 RFC3339
);
