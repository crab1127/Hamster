-- 采集任务：记录「来源如何解析」与「选中的统一清晰度」。
--
-- 与 engine 分离：
--   resolver_id = 来源解析方式（direct / ytdlp / gallerydl / torrent，后续可加 custom:*）
--   engine      = 实际下载进程（ytdlp / aria2 / gallerydl / http）
-- 自定义爬虫解析出的地址仍可交给 aria2 下载，因此两者不能合并成一列。

ALTER TABLE download_tasks ADD COLUMN resolver_id TEXT NOT NULL DEFAULT 'ytdlp';
ALTER TABLE download_tasks ADD COLUMN quality_id TEXT;
-- 未来自定义 Resolver 的私有参数；阶段 1/2 不写入，留空即可。
ALTER TABLE download_tasks ADD COLUMN resolver_options_json TEXT;

-- 回填旧数据：按任务类型还原解析来源。
-- 直链 / 图集 / 种子没有档位，quality_id 统一为 original。
UPDATE download_tasks SET resolver_id = 'direct',   quality_id = 'original' WHERE kind = 'direct';
UPDATE download_tasks SET resolver_id = 'gallerydl', quality_id = 'original' WHERE kind = 'gallery_dl';
UPDATE download_tasks SET resolver_id = 'torrent',  quality_id = 'original' WHERE kind = 'torrent';
-- yt-dlp 任务的统一清晰度先与旧选择器对齐（137+ba / 140 …），runner 仍读 format_id。
UPDATE download_tasks SET resolver_id = 'ytdlp', quality_id = format_id WHERE kind = 'ytdlp';

CREATE INDEX IF NOT EXISTS idx_download_tasks_resolver ON download_tasks(resolver_id);
