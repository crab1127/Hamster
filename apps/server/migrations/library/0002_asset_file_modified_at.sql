-- 文件系统的修改时间（RFC3339 UTC），供「修改日期」筛选使用。
-- 旧数据与无磁盘文件的形态（链接 / 摘录 / 剪藏）以 created_at 兜底：
-- 查询端统一用 COALESCE(file_modified_at, created_at)，所以这里只需回填存量行。
ALTER TABLE assets ADD COLUMN file_modified_at TEXT;

UPDATE assets
SET file_modified_at = created_at
WHERE file_modified_at IS NULL;
