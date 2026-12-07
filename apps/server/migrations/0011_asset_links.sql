-- 迭代 23 修订：链接与摘录也是素材，直接在 assets 上按 asset_kind 区分。
--
-- 不做「收集箱」这第二个库：素材列表、搜索、标签、合集、回收站全部复用同一套，
-- 链接只是在素材卡片上换一种呈现，不另开页面、不另存一张表。
--
--   file  本地文件（原有语义）：file_path 是磁盘绝对路径，有扩展名/哈希/缩略图
--   link  网页链接：file_path 存 URL（同时也是 source_url），没有扩展名与哈希
--   text  选中文本：正文放 description（已被 assets_fts 收录），file_path 为空串
--
-- 「稍后阅读」就是一条 link 素材，不记待读/已读状态。

ALTER TABLE assets ADD COLUMN asset_kind TEXT NOT NULL DEFAULT 'file';

-- 路径唯一约束只对本地文件生效：链接的 file_path 是 URL、摘录是空串，
-- 它们各自有别的去重规则，不能被「同一路径只能一条」挡住。
DROP INDEX IF EXISTS idx_assets_path_unique;
CREATE UNIQUE INDEX idx_assets_path_unique
    ON assets(file_path) WHERE deleted_at IS NULL AND asset_kind = 'file';

-- 同一个网址只收藏一次；软删之后可以重新收藏。
CREATE UNIQUE INDEX idx_assets_link_unique
    ON assets(source_url) WHERE deleted_at IS NULL AND asset_kind = 'link';

CREATE INDEX idx_assets_kind ON assets(asset_kind);

-- 收集箱概念取消：链接与摘录都进素材库。
DROP TABLE IF EXISTS saved_items;
