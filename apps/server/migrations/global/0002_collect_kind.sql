-- 采集任务类型 + 用户指定的输出文件信息 + 种子任务字段。

-- 任务类型：direct / ytdlp / gallery_dl / torrent
ALTER TABLE download_tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'ytdlp';
-- 用户指定的输出文件名（不含目录）
ALTER TABLE download_tasks ADD COLUMN file_name TEXT;
-- 用户指定的文件类型分类（自由文本）
ALTER TABLE download_tasks ADD COLUMN file_type TEXT;
-- 用户指定的后缀名（不带点）
ALTER TABLE download_tasks ADD COLUMN extension TEXT;
-- 种子任务：相对任务目录的种子文件名（如 source.torrent）
ALTER TABLE download_tasks ADD COLUMN source_path TEXT;
-- 种子任务：选中的文件序号（逗号分隔，1 起；空 = 全部）
ALTER TABLE download_tasks ADD COLUMN select_files TEXT;

-- 回填旧数据：直链直下归 direct，图集归 gallery_dl，其余保持 ytdlp。
UPDATE download_tasks SET kind = 'direct' WHERE engine IN ('aria2', 'http');
UPDATE download_tasks SET kind = 'gallery_dl' WHERE engine = 'gallerydl';
