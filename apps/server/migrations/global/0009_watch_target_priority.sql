-- 直播间 / 订阅优先级：数值越大越优先从下载队列领取并发空位（默认 0 = 普通）。
--
-- 只影响「排队中任务的领取顺序」，不会抢占已经在跑的任务。
-- 直播建任务时通过 download_tasks.watch_target_id 关联回本表读取，不在任务表冗余字段。
ALTER TABLE watch_targets ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
