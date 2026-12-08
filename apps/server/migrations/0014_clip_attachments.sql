-- 迭代 26：剪藏正文里的图片不再单独占一格素材。
--
-- 剪藏时正文图片会下载到本地（迭代 24），但它们只是那篇文章的一部分：
-- 一篇文章带 8 张配图，素材库就多出 8 条跟正文割裂的卡片，把真正的收藏淹没。
--
-- attachment_of 记录「这张图属于哪条素材」，非空 = 内联附件：
--   - 素材列表 / 搜索 / 重复检测一律不返回它；
--   - `/content`、缩略图、FTS 仍然可用（正文里靠它取图）；
--   - 主素材彻底删除时连同孤儿附件一起清掉。
--
-- 不新建表、也不新增 asset_kind：附件仍是普通 file 素材，只是不参与浏览。
ALTER TABLE assets ADD COLUMN attachment_of TEXT;

-- 只对非空的建索引：查询都是「某条主素材的附件」或「哪些是附件」，全表扫描没必要。
CREATE INDEX IF NOT EXISTS idx_assets_attachment_of
    ON assets (attachment_of)
    WHERE attachment_of IS NOT NULL;
