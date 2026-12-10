-- 画板（MVP）：手动装入素材的容器，不是「按规则实时求值」的智能合集。
-- 素材以 board_items 关联，带画布坐标；board_edges 记录成员之间的连线。

CREATE TABLE boards (
    id         TEXT PRIMARY KEY,                 -- UUID v7
    name       TEXT NOT NULL,                    -- 画板名称
    created_at TEXT NOT NULL,                    -- 创建时间 RFC3339
    updated_at TEXT NOT NULL                     -- 最近一次内容变化时间 RFC3339
);

-- 画板成员：一条素材在画板里出现一次，坐标是画布视图的位置。
CREATE TABLE board_items (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    x        REAL NOT NULL DEFAULT 0,
    y        REAL NOT NULL DEFAULT 0,
    z        INTEGER NOT NULL DEFAULT 0,         -- 层叠顺序，越大越靠上
    added_at TEXT NOT NULL,
    PRIMARY KEY (board_id, asset_id)
);

CREATE INDEX idx_board_items_board ON board_items(board_id);

-- 连线：只表达「两个成员相关」，MVP 不强制语义类型。
CREATE TABLE board_edges (
    id              TEXT PRIMARY KEY,
    board_id        TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    source_asset_id TEXT NOT NULL,
    target_asset_id TEXT NOT NULL,
    label           TEXT,
    created_at      TEXT NOT NULL,
    UNIQUE (board_id, source_asset_id, target_asset_id)
);

CREATE INDEX idx_board_edges_board ON board_edges(board_id);
