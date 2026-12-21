-- 直播录制任务：解析带回的拉流地址与协议，开录时直接交给 ffmpeg。

ALTER TABLE download_tasks ADD COLUMN stream_url TEXT;
ALTER TABLE download_tasks ADD COLUMN stream_protocol TEXT;
