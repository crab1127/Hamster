-- 迭代 30：通用直链下载（aria2-next CLI）。
-- 复用 download_tasks，用 engine 区分 yt-dlp 与 aria2；默认 ytdlp 保持旧任务行为不变。
ALTER TABLE download_tasks ADD COLUMN engine TEXT NOT NULL DEFAULT 'ytdlp';
