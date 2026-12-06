-- 迭代 21 / D-066：字幕 sidecar
--
-- 字幕不是素材：`.vtt` / `.srt` 不在扫描白名单内，永远不进 `assets`。
-- 这里只存「哪条素材有哪个语言的字幕」与「带时间轴的 cue 片段」。

-- ============ 字幕轨 ============
CREATE TABLE asset_subtitles (
    id            TEXT PRIMARY KEY,               -- UUID v7
    asset_id      TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    lang          TEXT NOT NULL,                  -- zh-Hans / zh-CN / zh / en …
    source        TEXT NOT NULL,                  -- downloaded | asr
    file_path     TEXT NOT NULL,                  -- 绝对路径 {data_dir}/subtitles/{asset_id}.{lang}.vtt
    segment_count INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

-- 一个素材一个语言只留一份，重跑 ingest 走 UPSERT
CREATE UNIQUE INDEX idx_asset_subtitles_unique ON asset_subtitles(asset_id, lang);
CREATE INDEX idx_asset_subtitles_asset ON asset_subtitles(asset_id);

-- ============ 片段（cue 级） ============
-- 不合并成「句」：跳转精度等于 cue 起点，句级合并不可逆。
CREATE TABLE subtitle_segments (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    lang     TEXT NOT NULL,
    start_ms INTEGER NOT NULL,
    end_ms   INTEGER NOT NULL,
    text     TEXT NOT NULL
);

CREATE INDEX idx_subtitle_segments_asset ON subtitle_segments(asset_id, start_ms);
CREATE INDEX idx_subtitle_segments_lang  ON subtitle_segments(lang);

-- ============ 全文索引 ============
-- 用 trigram：中文子串可直接命中，绕开老 assets_fts 的 unicode61 前缀限制（T-01）。
-- 已知限制：查询词 < 3 字符时 trigram 不产生 token，检索端回退 LIKE。
-- 保持「普通虚表 + id 作 UNINDEXED」，这样能按行 DELETE 后重插（与 assets_fts 同风格）。
CREATE VIRTUAL TABLE subtitle_segments_fts USING fts5(
    text,
    segment_id UNINDEXED,
    asset_id   UNINDEXED,
    lang       UNINDEXED,
    tokenize = 'trigram'
);
