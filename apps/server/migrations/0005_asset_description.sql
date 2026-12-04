-- 用户可编辑描述：进 FTS，供关键词搜索；自动看图说话另立迭代。

ALTER TABLE assets ADD COLUMN description TEXT;

-- FTS5 不能 ALTER ADD COLUMN，重建虚表；启动时 ensure_fts_backfill 会灌回存量。
DROP TABLE IF EXISTS assets_fts;
CREATE VIRTUAL TABLE assets_fts USING fts5(
    asset_id UNINDEXED,
    file_name,
    file_path,
    tags_text,
    transcript,
    description,
    tokenize='unicode61'
);
