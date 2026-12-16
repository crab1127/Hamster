-- 采集任务：持久化防盗链请求头 + 稳定 URL 去重键。

ALTER TABLE download_tasks ADD COLUMN url_key TEXT NOT NULL DEFAULT '';
ALTER TABLE download_tasks ADD COLUMN referer TEXT;
ALTER TABLE download_tasks ADD COLUMN user_agent TEXT;

CREATE INDEX IF NOT EXISTS idx_download_tasks_url_key ON download_tasks(library_id, url_key);

-- 旧行的 url_key 保持空串，进程启动时由应用侧用稳定 URL 纯函数回填。
