-- 迭代 12：虚拟文件夹 + 素材映射（不搬磁盘文件）。
-- 物理浏览仍走 watch_roots + path_prefix；本表只做整理归类。

CREATE TABLE virtual_folders (
    id          TEXT PRIMARY KEY,
    parent_id   TEXT REFERENCES virtual_folders(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE INDEX idx_virtual_folders_parent ON virtual_folders(parent_id);

CREATE TABLE asset_folder_members (
    asset_id    TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    folder_id   TEXT NOT NULL REFERENCES virtual_folders(id) ON DELETE CASCADE,
    PRIMARY KEY (asset_id, folder_id)
);

CREATE INDEX idx_asset_folder_members_folder ON asset_folder_members(folder_id);
