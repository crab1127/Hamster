-- 迭代 05：监控目录。
--
-- 只存“要一直看的目录”，不存监控运行状态（那是进程内的事）。
-- `path` 存 `normalize_for_db` 之后的绝对路径，唯一索引保证同一目录不会挂两次。

CREATE TABLE watch_roots (
    id          TEXT PRIMARY KEY,
    path        TEXT NOT NULL UNIQUE,
    recursive   INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL
);
