-- 迭代 24：网页剪藏。链接素材再进一步，把正文（markdown）也存下来。
--
--   link 仍是一条 link 素材（asset_kind = 'link'），只是多了一列正文：
--   content = 正文 markdown，图片在正文里以 `mf-asset://<asset_id>` 占位，
--   由前端渲染时换成 `/api/assets/<id>/content`，这样本地化后的图能直接显示。
--
-- 为什么不复用 description：那个字段是「摘要 / 用户备注」语义，有 2000 字编辑上限，
-- 而一篇正文动辄上万字。两者分开，互不影响。
--
-- 为什么不新建表：剪藏与链接是同一条记录（同一个 source_url 幂等），
-- 拆表会让「一条链接先收藏、后剪藏」变成两条，破坏 D-074 定下的一条素材原则。

ALTER TABLE assets ADD COLUMN content TEXT;

-- FTS5 不能 ALTER ADD COLUMN，重建虚表。
-- 重建后表为空，启动时 `ensure_fts_backfill` 会按存量素材灌回。
DROP TABLE IF EXISTS assets_fts;
CREATE VIRTUAL TABLE assets_fts USING fts5(
    asset_id UNINDEXED,
    file_name,
    file_path,
    tags_text,
    transcript,
    description,
    content,
    tokenize='unicode61'
);
