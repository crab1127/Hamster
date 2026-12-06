-- 迭代 22 / D-069：字幕窗口向量
--
-- 语义检索的召回单位是「窗口」而不是 cue：cue 只有 2~5 秒，向量区分度低、召回碎。
-- 窗口 = 相邻 cue 合并到 <=12s 且 <=120 字，按 (asset_id, lang) 重建。
--
-- `model_id` 参与唯一键：换文本模型后旧向量作废，新模型自己一套行，
-- 不覆盖也不复用（同 asset_embeddings 的处理方式）。

CREATE TABLE subtitle_windows (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id   TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    lang       TEXT NOT NULL,
    start_ms   INTEGER NOT NULL,
    end_ms     INTEGER NOT NULL,
    text       TEXT NOT NULL,
    model_id   TEXT NOT NULL,
    dim        INTEGER NOT NULL,
    embedding  BLOB NOT NULL,
    updated_at TEXT NOT NULL
);

-- 同一个素材同一语言同一起点只留一行（重跑编码走先删后插）
CREATE UNIQUE INDEX idx_subtitle_windows_unique
    ON subtitle_windows(asset_id, lang, start_ms, model_id);
CREATE INDEX idx_subtitle_windows_model ON subtitle_windows(model_id);
