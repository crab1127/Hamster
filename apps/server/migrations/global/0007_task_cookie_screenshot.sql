-- 采集任务：持久化原站 Cookie（防盗链 / 登录态，重试时沿用）；截图任务记录截的是整页还是区域。

ALTER TABLE download_tasks ADD COLUMN cookie TEXT;
ALTER TABLE download_tasks ADD COLUMN shot_kind TEXT;
