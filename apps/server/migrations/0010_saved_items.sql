-- 迭代 23：稍后阅读 / 网页剪藏 / 选中文本的统一收集表。
--
-- 一张表存四种「由轻到重」的形态，用 kind 区分，而不是各建一张表：
--   page       只存网址（稍后阅读 / 收藏），默认形态
--   clip       网址 + 正文 markdown
--   note       选中文本片段（url 是来源页，content 是选中内容）
--   screenshot 截图入库后关联的 asset_id（截图本身走 assets 表）
--
-- 去重键是 url：同一个网址先「存网址」、之后再补正文或截图，都是更新同一条记录，
-- 而不是新建。page/clip/screenshot 共享这个唯一约束；note 允许多条（同一页可存多段选中文本），
-- 所以用带条件的唯一索引把 note 排除在外。
CREATE TABLE saved_items (
    id          TEXT PRIMARY KEY,
    url         TEXT NOT NULL,
    title       TEXT NOT NULL DEFAULT '',
    kind        TEXT NOT NULL,           -- page / clip / note / screenshot
    read_later  INTEGER NOT NULL DEFAULT 1,  -- 1 待读 / 0 已读
    content     TEXT,                    -- 正文 markdown / 选中文本；只存网址时为 NULL
    asset_id    TEXT,                    -- screenshot 关联的素材 id；其余为 NULL
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

-- 网址去重：page / clip / screenshot 只允许一条；note 不受限。
CREATE UNIQUE INDEX idx_saved_items_url_unique
    ON saved_items(url) WHERE kind <> 'note';
CREATE INDEX idx_saved_items_kind      ON saved_items(kind);
CREATE INDEX idx_saved_items_read_later ON saved_items(read_later);
CREATE INDEX idx_saved_items_created   ON saved_items(created_at DESC);
