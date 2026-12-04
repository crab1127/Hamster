-- 迭代 14 / D-057：素材向量表（BLOB + 进程内 Top-K，暂不绑 sqlite-vec）

CREATE TABLE asset_embeddings (
    asset_id    TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    model_id    TEXT NOT NULL,
    dim         INTEGER NOT NULL,
    embedding   BLOB NOT NULL,
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (asset_id, model_id)
);

CREATE INDEX idx_asset_embeddings_model ON asset_embeddings(model_id);
