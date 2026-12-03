//! 启动时执行 SQLx migration。
//!
//! 路径相对 crate 根（`CARGO_MANIFEST_DIR`），即 `apps/server/migrations`。
//! SQL 会在编译期嵌入二进制，生产环境不需要额外携带 migrations 目录。

use anyhow::Context;
use sqlx::{migrate::Migrator, SqlitePool};

static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

pub async fn run(pool: &SqlitePool) -> anyhow::Result<()> {
    MIGRATOR
        .run(pool)
        .await
        .context("执行数据库 migration 失败")?;
    Ok(())
}
