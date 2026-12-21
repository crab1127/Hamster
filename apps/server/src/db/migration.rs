//! 启动时执行 SQLx migration。
//!
//! 两套互不相干的 schema（迭代 41 / D-092）：
//! - `global/`  → 全局库 `{app_dir}/mediaforge.db`：库注册表、应用设置、（后续）任务队列；
//! - `library/` → 库库 `{库根}/mediaforge.db`：素材、标签、整理结构、字幕、画板。
//!
//! 路径相对 crate 根（`CARGO_MANIFEST_DIR`），即 `apps/server/migrations`。
//! SQL 会在编译期嵌入二进制，生产环境不需要额外携带 migrations 目录。

use anyhow::Context;
use sqlx::{migrate::Migrator, SqlitePool};

/// 全局库 schema：跨库共享的东西。
pub static GLOBAL: Migrator = sqlx::migrate!("./migrations/global");
/// 库库 schema：跟着库目录走的东西。
pub static LIBRARY: Migrator = sqlx::migrate!("./migrations/library");

pub async fn run(
    pool: &SqlitePool,
    migrator: &'static Migrator,
    label: &str,
) -> anyhow::Result<()> {
    migrator
        .run(pool)
        .await
        .with_context(|| format!("执行{label}数据库 migration 失败"))?;
    Ok(())
}
