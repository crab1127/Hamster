//! SQLite 连接与写入口。
//!
//! 约定（与 `docs/iterations/00-基线-数据模型与工程规范.md` 一致）：
//! - WAL + `synchronous=NORMAL` + `busy_timeout=5s` + 外键开启；
//! - 读走 [`Db::pool`]；所有写走 [`Db::write`]，内部 `Semaphore(1)` 串行化；
//! - `Db::write` 不可重入，事务在同一个闭包里 `pool.begin()` 完成。

use std::{future::Future, path::Path, sync::Arc, time::Duration};

use anyhow::Context;
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    SqlitePool,
};
use tokio::sync::Semaphore;

mod migration;

#[derive(Clone)]
pub struct Db {
    pool: SqlitePool,
    /// 单写入口：扫描与分析 worker 并发写库时靠它串行化，避免 `database is locked` 抖动。
    write_lock: Arc<Semaphore>,
}

impl Db {
    /// 建目录、建库、跑 migration。失败直接冒泡，不静默回退内存库。
    pub async fn connect(path: &Path) -> anyhow::Result<Self> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("创建数据目录失败: {}", parent.display()))?;
        }

        // 全部走 ConnectOptions，不用 sqlite:// URL：Windows 盘符与反斜杠拼 URL 很容易出错。
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .busy_timeout(Duration::from_secs(5))
            .foreign_keys(true);

        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .acquire_timeout(Duration::from_secs(10))
            .connect_with(options)
            .await
            .with_context(|| format!("连接 SQLite 失败: {}", path.display()))?;

        // 必须在开始接流量之前完成；失败时连接池由 Drop 关闭。
        migration::run(&pool).await?;

        Ok(Self {
            pool,
            write_lock: Arc::new(Semaphore::new(1)),
        })
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    /// 所有写 SQL 的唯一入口。
    ///
    /// 闭包拿到的是 `SqlitePool` 的克隆（`Arc` 包装，开销极小），因此返回的 future
    /// 可以拥有连接池、无需 `Box::pin` 或 HRTB 标注。
    ///
    /// **不可重入**：持有写许可期间再调用 `Db::write` 会永久阻塞；需要事务时在闭包内
    /// 使用 `pool.begin()`，不要嵌套调用。
    pub async fn write<F, Fut, T>(&self, f: F) -> anyhow::Result<T>
    where
        F: FnOnce(SqlitePool) -> Fut,
        Fut: Future<Output = anyhow::Result<T>> + Send,
        T: Send,
    {
        let _permit = self
            .write_lock
            .acquire()
            .await
            .context("数据库写锁已关闭")?;
        f(self.pool.clone()).await
    }

    /// health 探活：不能等默认 acquire_timeout，单独给 2 秒上限。
    pub async fn ping(&self) -> anyhow::Result<()> {
        tokio::time::timeout(
            Duration::from_secs(2),
            sqlx::query_scalar::<_, i64>("SELECT 1").fetch_one(&self.pool),
        )
        .await
        .map_err(|_| anyhow::anyhow!("数据库 ping 超时"))??;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn object_names(db: &Db) -> anyhow::Result<Vec<String>> {
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT name FROM sqlite_master
             WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%'
             ORDER BY name",
        )
        .fetch_all(db.pool())
        .await?;
        Ok(rows.into_iter().map(|(name,)| name).collect())
    }

    #[tokio::test]
    async fn migration_is_idempotent_and_schema_is_complete() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("mediaforge.db");

        let db = Db::connect(&path).await?;
        db.ping().await?;
        let first = object_names(&db).await?;

        for table in [
            "assets",
            "asset_tags",
            "asset_projects",
            "projects",
            "tags",
            "boards",
            "board_nodes",
            "board_edges",
            "analysis_jobs",
            "thumbnails",
            "assets_fts",
            "_sqlx_migrations",
        ] {
            assert!(first.iter().any(|name| name == table), "缺少表 {table}");
        }
        assert!(
            first.iter().any(|name| name == "idx_assets_path_unique"),
            "缺少路径唯一索引"
        );

        db.pool().close().await;
        drop(db);

        let db = Db::connect(&path).await?;
        let second = object_names(&db).await?;
        assert_eq!(first, second, "重复启动不应改变表结构");
        Ok(())
    }

    #[tokio::test]
    async fn wal_mode_is_enabled() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let db = Db::connect(&dir.path().join("wal.db")).await?;
        let mode: String = sqlx::query_scalar("PRAGMA journal_mode")
            .fetch_one(db.pool())
            .await?;
        assert_eq!(mode.to_lowercase(), "wal");
        Ok(())
    }

    #[tokio::test]
    async fn write_runs_inside_single_writer_gate() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let db = Db::connect(&dir.path().join("write.db")).await?;

        let value: i64 = db
            .write(|pool| async move {
                let value = sqlx::query_scalar::<_, i64>("SELECT 42")
                    .fetch_one(&pool)
                    .await?;
                Ok(value)
            })
            .await?;

        assert_eq!(value, 42);
        Ok(())
    }
}
