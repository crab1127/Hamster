-- 主色 HSV，供「相近色」筛选（色相容差）使用。
-- 存量行由服务端按 color_dominant 懒回填；新分析任务写入时一并赋值。
ALTER TABLE assets ADD COLUMN color_h REAL;
ALTER TABLE assets ADD COLUMN color_s REAL;
ALTER TABLE assets ADD COLUMN color_v REAL;

CREATE INDEX idx_assets_color_h ON assets(color_h) WHERE color_h IS NOT NULL;
