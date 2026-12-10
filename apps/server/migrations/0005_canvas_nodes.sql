-- 画布节点（对齐 JSON Canvas 的节点模型）。
--
-- 与 0003 的 `board_items` 的本质区别：节点身份**独立于素材**——
-- `board_items` 的主键是 (board_id, asset_id)，一个节点必须对应一份真实素材；
-- `board_nodes` 的主键是自己生成的 id，`type` 取 text/file/link/group 四值，
-- 只有 file 节点才通过 `asset_id` 指向素材。这样「双击空白就写一张卡片」
-- 才成立，随手写的便签也不会污染素材库。
--
-- 尺寸（width/height）显式存储：Obsidian Canvas 没有自动布局，用户摆的位置
-- 和拉的尺寸就是唯一真相，任何读取路径都不重排。

CREATE TABLE board_nodes (
    id         TEXT PRIMARY KEY,              -- UUID v7
    board_id   TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    type       TEXT NOT NULL CHECK (type IN ('text', 'file', 'link', 'group')),
    text       TEXT,                          -- type=text：markdown 正文
    asset_id   TEXT REFERENCES assets(id) ON DELETE CASCADE,  -- type=file：指向素材
    x          REAL NOT NULL DEFAULT 0,
    y          REAL NOT NULL DEFAULT 0,
    width      REAL NOT NULL DEFAULT 240,
    height     REAL NOT NULL DEFAULT 120,
    z          INTEGER NOT NULL DEFAULT 0,    -- 层叠顺序，越大越靠上
    color      TEXT,                          -- "1"~"6" 预设色或 hex
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_board_nodes_board ON board_nodes(board_id);

-- 同一素材在一个画板里只出现一次（沿用 board_items 的主键语义）；
-- group 节点的 asset_id 为 NULL，部分索引让多个 group 共存。
CREATE UNIQUE INDEX idx_board_nodes_asset
    ON board_nodes(board_id, asset_id)
    WHERE asset_id IS NOT NULL;

-- 搬运旧成员：node id 直接复用 asset_id，让下面重建连线时引用不断；
-- 尺寸取旧卡片固定尺寸（NODE_WIDTH 172 + 缩略图与标题 ≈ 148）。
INSERT INTO board_nodes
    (id, board_id, type, asset_id, x, y, width, height, z, created_at, updated_at)
SELECT asset_id, board_id, 'file', asset_id, x, y, 172, 148, z, added_at, added_at
FROM board_items;

-- 连线重建：端点从 asset_id 改为 node_id，并补上 JSON Canvas 的
-- 四边锚点（from_side/to_side）与箭头（from_end/to_end）字段。
CREATE TABLE board_edges_v2 (
    id             TEXT PRIMARY KEY,
    board_id       TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    source_node_id TEXT NOT NULL,
    target_node_id TEXT NOT NULL,
    from_side      TEXT,                       -- top / right / bottom / left
    to_side        TEXT,
    from_end       TEXT,                       -- none / arrow
    to_end         TEXT,
    label          TEXT,
    color          TEXT,
    created_at     TEXT NOT NULL,
    UNIQUE (board_id, source_node_id, target_node_id)
);

-- 旧连线一律按「右出左入 + 终点箭头」补齐，与 0003 的视觉表现一致。
INSERT INTO board_edges_v2
    (id, board_id, source_node_id, target_node_id,
     from_side, to_side, from_end, to_end, label, created_at)
SELECT id, board_id, source_asset_id, target_asset_id,
       'right', 'left', 'none', 'arrow', label, created_at
FROM board_edges;

CREATE INDEX idx_board_edges_v2_board ON board_edges_v2(board_id);

DROP TABLE board_edges;
ALTER TABLE board_edges_v2 RENAME TO board_edges;

DROP TABLE board_items;
