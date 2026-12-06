-- 迭代 19 / D-062：素材来源链接与评分。
--
-- source_url：采集下载的原始链接，入库后从 download_tasks.url 回填；
--   手动扫描进来的素材没有来源，保持 NULL。
-- rating：1–5 星，NULL = 未评分（与「0 星」区分，UI 显示空星 vs 灰字）。

ALTER TABLE assets ADD COLUMN source_url TEXT;
ALTER TABLE assets ADD COLUMN rating INTEGER;

-- 评分后续要支持「按评分筛选」，先建条件索引（NULL 不占索引）。
CREATE INDEX idx_assets_rating ON assets(rating) WHERE rating IS NOT NULL;
