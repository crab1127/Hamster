//! 物理多库：库元数据（`{库根}/library.json`）与全局注册表（全局库 `libraries` 表）。
//!
//! 设计边界（D-091 / D-092）：
//! - **库 = 一个独立目录**，数据库、缩略图、托管素材全部在库内；
//! - 全局库（`{app_dir}/mediaforge.db`）只放「不属于任何单个库」的东西：注册表、设置、任务队列；
//! - 库的身份以 `{库根}/library.json` 为准——搬库后目录能自证身份，不依赖 app_dir 那本账；
//! - 常驻多库后不再有「切库」动作，这里只负责“库是什么、有哪些库”。

use std::{
    io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use crate::db::Db;

/// 库元数据格式版本。破坏性变更时递增，打开时低于当前版本直接拒绝。
pub const FORMAT_VERSION: u32 = 1;

/// 库根目录下的 `library.json`。存在即表示“这是一个库”。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryMeta {
    pub id: String,
    pub name: String,
    pub format_version: u32,
    pub created_at: String,
    /// 上次打开时的库根绝对路径（规范化）。用于启动时判断“库是否被搬过”。
    ///
    /// 空串表示老数据/首次写入：不触发重定位。
    #[serde(default)]
    pub root: String,
}

/// 全局注册表里的一条记录。`root` 存绝对路径，打开时直接复用。
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct LibraryEntry {
    pub id: String,
    pub name: String,
    pub root: String,
    /// 最近打开时间（RFC3339）；排序与“上次打开的库”都靠它。
    pub last_opened: String,
}

/// `library.json` 的绝对路径。
pub fn meta_path(root: &Path) -> PathBuf {
    root.join("library.json")
}

/// 读取库元数据；文件不存在返回 `None`（不是错误，代表“还没初始化成库”）。
pub fn read_meta(root: &Path) -> io::Result<Option<LibraryMeta>> {
    let path = meta_path(root);
    let raw = match std::fs::read(&path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let meta: LibraryMeta = serde_json::from_slice(&raw).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("library.json 解析失败 {}: {error}", path.display()),
        )
    })?;
    Ok(Some(meta))
}

/// 确保目录里有 `library.json`：有则读，没有则新建并落盘。
///
/// 库名缺省取目录名，避免“打开一个库却叫空名字”。
pub fn ensure_meta(root: &Path, fallback_name: Option<&str>) -> io::Result<LibraryMeta> {
    let current_root = crate::utils::path::normalize_for_db(root);
    if let Some(mut meta) = read_meta(root)? {
        // 库可能被搬到新盘：把 meta.root 同步成当前位置，调用方据此判断是否要重定位。
        if meta.root != current_root {
            meta.root = current_root;
            write_meta(root, &meta)?;
        }
        return Ok(meta);
    }
    std::fs::create_dir_all(root)?;
    let name = fallback_name
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(ToString::to_string)
        .or_else(|| {
            root.file_name()
                .map(|name| name.to_string_lossy().to_string())
                .filter(|name| !name.is_empty())
        })
        .unwrap_or_else(|| "未命名库".to_string());
    let meta = LibraryMeta {
        id: uuid::Uuid::now_v7().to_string(),
        name,
        format_version: FORMAT_VERSION,
        created_at: crate::utils::now_rfc3339(),
        root: current_root,
    };
    write_meta(root, &meta)?;
    Ok(meta)
}

/// 写 `library.json`：先写临时文件再 rename，避免半截 JSON 被下次启动读到。
fn write_meta(root: &Path, meta: &LibraryMeta) -> io::Result<()> {
    std::fs::create_dir_all(root)?;
    let path = meta_path(root);
    let tmp = path.with_extension("json.tmp");
    let raw = serde_json::to_vec_pretty(meta)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    std::fs::write(&tmp, raw)?;
    std::fs::rename(&tmp, &path)
}

/// 列出全部已登记的库，最近打开的排前面。
pub async fn list(db: &Db) -> anyhow::Result<Vec<LibraryEntry>> {
    let rows = sqlx::query_as::<_, LibraryEntry>(
        "SELECT id, name, root, last_opened FROM libraries ORDER BY last_opened DESC",
    )
    .fetch_all(db.pool())
    .await?;
    Ok(rows)
}

/// 把库登记进注册表（同 id 覆盖），并刷新 `last_opened`。
///
/// 同一目录可能换了新 id（用户删过 `library.json` 导致重建）：先按 root 清掉旧行，
/// 让新 id 接管这个路径，避免 `root` 唯一约束把新库挡在门外。
pub async fn register(db: &Db, meta: &LibraryMeta, root: &str) -> anyhow::Result<LibraryEntry> {
    let entry = LibraryEntry {
        id: meta.id.clone(),
        name: meta.name.clone(),
        root: root.to_string(),
        last_opened: crate::utils::now_rfc3339(),
    };
    let created_at = meta.created_at.clone();
    let write = entry.clone();
    db.write(move |pool| async move {
        let mut tx = pool.begin().await?;
        sqlx::query("DELETE FROM libraries WHERE root = ? AND id <> ?")
            .bind(&write.root)
            .bind(&write.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO libraries (id, name, root, last_opened, created_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
                 name        = excluded.name,
                 root        = excluded.root,
                 last_opened = excluded.last_opened",
        )
        .bind(&write.id)
        .bind(&write.name)
        .bind(&write.root)
        .bind(&write.last_opened)
        .bind(&created_at)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    })
    .await?;
    Ok(entry)
}

/// 改库名：只写回 `library.json` 的 `name`，返回更新后的元数据。
///
/// 库名**不参与身份**：id、目录、数据都不动，所以改名不等于“搬库”。
pub fn set_name(root: &Path, name: &str) -> io::Result<LibraryMeta> {
    let mut meta = read_meta(root)?.ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::NotFound,
            format!("{} 不是库目录（缺 library.json）", root.display()),
        )
    })?;
    meta.name = name.to_string();
    write_meta(root, &meta)?;
    Ok(meta)
}

/// 同步注册表里的库名（`libraries` 表）。列表页读的是这张表，不同步会显示旧名。
pub async fn rename_entry(db: &Db, id: &str, name: &str) -> anyhow::Result<()> {
    let id = id.to_string();
    let name = name.to_string();
    db.write(move |pool| async move {
        sqlx::query("UPDATE libraries SET name = ? WHERE id = ?")
            .bind(&name)
            .bind(&id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await?;
    Ok(())
}

/// 从注册表移除（只移除登记，**不删磁盘文件**）。
pub async fn unregister(db: &Db, id: &str) -> anyhow::Result<()> {
    let id = id.to_string();
    db.write(move |pool| async move {
        sqlx::query("DELETE FROM libraries WHERE id = ?")
            .bind(&id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await?;
    Ok(())
}

/// 把用户输入的库路径规范成绝对路径；不存在也允许（创建场景）。
///
/// 一律过 `normalize_for_db`：目录还不存在时 `canonicalize` 会失败并退回原字符串，
/// 正则斜杠不会统一，注册表里就会出现 `D:/a` 与 `D:\a` 两条同目录记录。
pub fn absolute_root(raw: &str) -> PathBuf {
    let path = PathBuf::from(raw.trim());
    let path = crate::utils::path::canonicalize_lossy(&path);
    PathBuf::from(crate::utils::path::normalize_for_db(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(id: &str, name: &str, root: &str) -> LibraryMeta {
        LibraryMeta {
            id: id.into(),
            name: name.into(),
            format_version: FORMAT_VERSION,
            created_at: "2026-01-01T00:00:00Z".into(),
            root: root.into(),
        }
    }

    async fn global_db() -> (tempfile::TempDir, Db) {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = Db::connect_global(&dir.path().join("global.db"))
            .await
            .expect("connect");
        (dir, db)
    }

    #[test]
    fn ensure_meta_is_idempotent_and_uses_dir_name() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join("我的素材");
        std::fs::create_dir_all(&root).unwrap();

        let first = ensure_meta(&root, None).expect("create");
        assert_eq!(first.name, "我的素材");
        assert_eq!(first.format_version, FORMAT_VERSION);

        let second = ensure_meta(&root, Some("另一个名字")).expect("read");
        assert_eq!(second.id, first.id, "第二次必须读回同一个库，不能重建");
        assert_eq!(second.name, first.name, "已有名字不被 fallback 覆盖");
    }

    #[tokio::test]
    async fn register_dedupes_and_sorts_by_last_opened() {
        let (_dir, db) = global_db().await;

        register(&db, &meta("a", "A", "/libs/a"), "/libs/a")
            .await
            .unwrap();
        register(&db, &meta("b", "B", "/libs/b"), "/libs/b")
            .await
            .unwrap();
        register(&db, &meta("a", "A", "/libs/a"), "/libs/a")
            .await
            .unwrap();

        let entries = list(&db).await.unwrap();
        assert_eq!(entries.len(), 2, "同 id 必须去重");
        assert_eq!(entries[0].root, "/libs/a", "最后登记的在最前");
    }

    #[tokio::test]
    async fn new_id_takes_over_an_already_registered_root() {
        // 用户删了 library.json 后重开，会生成新 id 但同一目录：新 id 必须顶掉旧行，
        // 否则 root 唯一约束会让登记失败、下拉里出现两条同路径的库。
        let (_dir, db) = global_db().await;
        register(&db, &meta("old", "旧", "/libs/a"), "/libs/a")
            .await
            .unwrap();
        register(&db, &meta("new", "新", "/libs/a"), "/libs/a")
            .await
            .unwrap();

        let entries = list(&db).await.unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id, "new");
    }

    #[test]
    fn absolute_root_normalizes_separators() {
        // 目录还不存在时 canonicalize 会失败、退回原字符串：必须再过一遍规范化，
        // 否则注册表里会出现 `D:/a` 与 `D:\a` 两条同目录记录（root 唯一约束拦不住）。
        let root = absolute_root("D:/tmp/尚未创建的库");
        let rendered = root.to_string_lossy().to_string();
        assert_eq!(
            rendered,
            crate::utils::path::normalize_for_db(&root),
            "absolute_root 的结果必须已经是规范化形态"
        );
        if cfg!(windows) {
            assert!(
                !rendered.contains('/'),
                "Windows 路径不应留正斜杠: {rendered}"
            );
        }
    }

    #[tokio::test]
    async fn unregister_only_drops_registry_entry() {
        let (_dir, db) = global_db().await;
        register(&db, &meta("x", "X", "/libs/x"), "/libs/x")
            .await
            .unwrap();
        unregister(&db, "x").await.unwrap();
        assert!(list(&db).await.unwrap().is_empty());
    }
}
