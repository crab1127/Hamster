//! 库备份与元数据导出。
//!
//! 三种范围（[`LibraryExportKind`]）：
//! - `metadata`：只写一个 `{库名}-metadata-{时间}.json` 清单（标签 / 虚拟夹 / 画板 / 监控根 + 计数）；
//! - `database`（默认）：一个备份目录，含 `VACUUM INTO` 出来的数据库快照 + `library.json`
//!   + `metadata.json` + `scan-filter.txt`；
//! - `all`：上面这些 + 库内文件（`assets` / `thumbnails` / `subtitles`）。
//!
//! **备份目录本身就是一个可打开的库**，但 `library.json` 会换成**新 id**、库名加「（备份）」：
//! 沿用原 id 会把原库顶掉——`LibraryRegistry::open` 见到已打开的 id 直接返回原上下文，
//! `library::register` 又按 id 覆盖 `root`，结果原库的登记会指到备份目录上。
//! 新 id 让「在新建资源库里选这个目录」变成安全的「恢复成副本」。
//!
//! 不备份 `imports` / `downloads` / `tmp`：分别是扩展导入、采集下载与转写临时目录，
//! 内容早已入库或被清理，体积大且没有恢复价值。

use std::path::{Path, PathBuf};

use hdm_api_contract::{
    ExportLibraryRequest, ExportLibraryResponse, LibraryBoardSummary, LibraryCounts,
    LibraryExportKind, LibraryFolderSummary, LibraryMetadata, LibraryTagSummary,
    LibraryWatchRootSummary,
};
use serde_json::Value;

use crate::{
    assets::{export::sanitize_segment, virtual_folder},
    config::ServerConfig,
    db::Db,
    error::ApiError,
    library::LibraryMeta,
    utils::path::normalize_for_db,
};

/// 备份出的库名后缀：让人一眼看出这是副本，而不是原库。
const BACKUP_SUFFIX: &str = "（备份）";
/// 随库走的文件目录（`all` 才复制）。
const FILE_DIRS: [&str; 3] = ["assets", "thumbnails", "subtitles"];
/// 重名时最多尝试多少个后缀，防御性上限。
const MAX_UNIQUE_ATTEMPTS: u32 = 1000;

/// 汇总一个库的元数据清单（只读，不落盘）。
pub async fn metadata(db: &Db, meta: &LibraryMeta) -> Result<LibraryMetadata, ApiError> {
    // 计数一次查完：素材按形态/存储语义/回收站拆开，避免前端再算。
    let (assets, trashed, files, links, texts, managed): (i64, i64, i64, i64, i64, i64) =
        sqlx::query_as(
            "SELECT
                (SELECT COUNT(*) FROM assets WHERE deleted_at IS NULL),
                (SELECT COUNT(*) FROM assets WHERE deleted_at IS NOT NULL),
                (SELECT COUNT(*) FROM assets WHERE deleted_at IS NULL AND asset_kind = 'file'),
                (SELECT COUNT(*) FROM assets WHERE deleted_at IS NULL AND asset_kind = 'link'),
                (SELECT COUNT(*) FROM assets WHERE deleted_at IS NULL AND asset_kind = 'text'),
                (SELECT COUNT(*) FROM assets
                  WHERE deleted_at IS NULL AND storage_mode = 'managed')",
        )
        .fetch_one(db.pool())
        .await
        .map_err(anyhow::Error::from)?;

    let tag_rows: Vec<(String, Option<String>, i64)> = sqlx::query_as(
        "SELECT t.name, t.color, COUNT(a.id)
         FROM tags t
         LEFT JOIN asset_tags atg ON atg.tag_id = t.id
         LEFT JOIN assets a ON a.id = atg.asset_id AND a.deleted_at IS NULL
         GROUP BY t.id
         ORDER BY t.name COLLATE NOCASE",
    )
    .fetch_all(db.pool())
    .await
    .map_err(anyhow::Error::from)?;

    let folders = virtual_folder::folder_catalog(db).await?;

    let board_rows: Vec<(String, String, String, String)> =
        sqlx::query_as("SELECT id, name, content, updated_at FROM boards ORDER BY updated_at DESC")
            .fetch_all(db.pool())
            .await
            .map_err(anyhow::Error::from)?;

    let watch_rows: Vec<(String, i64)> =
        sqlx::query_as("SELECT path, recursive FROM watch_roots ORDER BY path")
            .fetch_all(db.pool())
            .await
            .map_err(anyhow::Error::from)?;

    let subtitles: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM asset_subtitles s
         JOIN assets a ON a.id = s.asset_id AND a.deleted_at IS NULL",
    )
    .fetch_one(db.pool())
    .await
    .map_err(anyhow::Error::from)?;

    Ok(LibraryMetadata {
        id: meta.id.clone(),
        name: meta.name.clone(),
        format_version: meta.format_version,
        created_at: meta.created_at.clone(),
        root: meta.root.clone(),
        exported_at: crate::utils::now_rfc3339(),
        counts: LibraryCounts {
            assets: assets.max(0) as u64,
            trashed: trashed.max(0) as u64,
            files: files.max(0) as u64,
            links: links.max(0) as u64,
            texts: texts.max(0) as u64,
            managed: managed.max(0) as u64,
            tags: tag_rows.len() as u64,
            folders: folders.len() as u64,
            boards: board_rows.len() as u64,
            subtitles: subtitles.max(0) as u64,
            watch_roots: watch_rows.len() as u64,
        },
        tags: tag_rows
            .into_iter()
            .map(|(name, color, assets)| LibraryTagSummary {
                name,
                color: color.unwrap_or_else(|| "#666666".to_string()),
                assets: assets.max(0) as u64,
            })
            .collect(),
        folders: folders
            .into_iter()
            .map(|(id, parent_id, name, assets)| LibraryFolderSummary {
                id,
                parent_id,
                name,
                assets: assets.max(0) as u64,
            })
            .collect(),
        boards: board_rows
            .into_iter()
            .map(|(id, name, content, updated_at)| LibraryBoardSummary {
                id,
                name,
                nodes: count_board_nodes(&content),
                updated_at,
            })
            .collect(),
        watch_roots: watch_rows
            .into_iter()
            .map(|(path, recursive)| LibraryWatchRootSummary {
                path,
                recursive: recursive != 0,
            })
            .collect(),
    })
}

/// 执行一次导出。部分成功即报错返回（备份不该留下半个目录让人误以为完整）。
pub async fn export(
    db: &Db,
    config: &ServerConfig,
    meta: &LibraryMeta,
    request: ExportLibraryRequest,
) -> Result<ExportLibraryResponse, ApiError> {
    let target = request.target_dir.trim();
    if target.is_empty() {
        return Err(ApiError::InvalidRequest("导出目录不能为空".to_string()));
    }
    // 规范化分隔符：前端传 `D:/x` 时，拼出来的路径否则会出现 `D:/x\名字-backup-…` 混合形态。
    let target = PathBuf::from(normalize_for_db(Path::new(target)));
    if !target.is_dir() {
        return Err(ApiError::InvalidRequest(
            "导出目录不存在或不是文件夹".to_string(),
        ));
    }

    let bundle = metadata(db, meta).await?;
    let bundle_json = serde_json::to_vec_pretty(&bundle)
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("序列化库元数据失败: {error}")))?;
    let stamp = timestamp_slug();
    let base = sanitize_segment(&meta.name);

    if request.kind == LibraryExportKind::Metadata {
        let path = unique_file(&target, &format!("{base}-metadata-{stamp}"), "json");
        write_file(&path, &bundle_json)?;
        return Ok(ExportLibraryResponse {
            path: display(&path),
            files_written: 1,
            bytes_written: bundle_json.len() as u64,
        });
    }

    let dir = unique_dir(&target, &format!("{base}-backup-{stamp}"));
    std::fs::create_dir_all(&dir).map_err(|error| io_error(&dir, error))?;
    let mut stats = Stats::default();

    // 1. 数据库快照：含 WAL 已提交内容，不留 -wal/-shm。
    let db_file = dir.join("mediaforge.db");
    snapshot_db(db, &db_file).await?;
    stats.add_file(&db_file)?;

    // 2. library.json：新 id + 「（备份）」后缀，让备份目录能被安全地当独立库打开。
    let backup_meta = LibraryMeta {
        id: uuid::Uuid::now_v7().to_string(),
        name: format!("{}{BACKUP_SUFFIX}", meta.name),
        format_version: meta.format_version,
        created_at: meta.created_at.clone(),
        root: normalize_for_db(&dir),
    };
    let meta_json = serde_json::to_vec_pretty(&backup_meta)
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("序列化库信息失败: {error}")))?;
    write_file(&dir.join("library.json"), &meta_json)?;
    stats.add_bytes(meta_json.len() as u64);

    // 3. 元数据清单：与「只导出元数据」是同一份内容。
    write_file(&dir.join("metadata.json"), &bundle_json)?;
    stats.add_bytes(bundle_json.len() as u64);

    // 4. 导入过滤规则：属于库的一部分，恢复时不该丢。
    let filter = config.data_dir.join("scan-filter.txt");
    if filter.is_file() {
        let dest = dir.join("scan-filter.txt");
        std::fs::copy(&filter, &dest).map_err(|error| io_error(&dest, error))?;
        stats.add_file(&dest)?;
    }

    // 5. 库内文件（大块头，按需复制）。
    if request.kind == LibraryExportKind::All {
        for name in FILE_DIRS {
            copy_tree(&config.data_dir.join(name), &dir.join(name), &mut stats)?;
        }
    }

    Ok(ExportLibraryResponse {
        path: display(&dir),
        files_written: stats.files,
        bytes_written: stats.bytes,
    })
}

/// `VACUUM INTO` 生成一致快照。
///
/// 走 `Db::write` 与其它写串行：`VACUUM INTO` 需要读完整个库，跟扫描/分析的写入撞上
/// 会白等 busy_timeout 再失败；串行化只让写入排在这次备份后面。
async fn snapshot_db(db: &Db, dest: &Path) -> Result<(), ApiError> {
    let dest = normalize_for_db(dest);
    db.write(move |pool| async move {
        sqlx::query("VACUUM INTO ?")
            .bind(&dest)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await
    .map_err(|error| ApiError::Internal(error.context("生成数据库快照失败")))
}

/// 递归复制目录；`src` 不存在时直接跳过（新库可能还没有缩略图/字幕）。
fn copy_tree(src: &Path, dest: &Path, stats: &mut Stats) -> Result<(), ApiError> {
    if !src.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(dest).map_err(|error| io_error(dest, error))?;
    for entry in walkdir::WalkDir::new(src)
        .into_iter()
        .filter_map(Result::ok)
    {
        let path = entry.path();
        let Ok(relative) = path.strip_prefix(src) else {
            continue;
        };
        let to = dest.join(relative);
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(&to).map_err(|error| io_error(&to, error))?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = to.parent() {
                std::fs::create_dir_all(parent).map_err(|error| io_error(parent, error))?;
            }
            std::fs::copy(path, &to).map_err(|error| io_error(&to, error))?;
            stats.add_file(&to)?;
        }
    }
    Ok(())
}

fn count_board_nodes(content: &str) -> u64 {
    serde_json::from_str::<Value>(content)
        .ok()
        .and_then(|value| {
            value
                .get("nodes")
                .and_then(Value::as_array)
                .map(|nodes| nodes.len() as u64)
        })
        .unwrap_or(0)
}

#[derive(Default)]
struct Stats {
    files: u64,
    bytes: u64,
}

impl Stats {
    fn add_bytes(&mut self, bytes: u64) {
        self.files += 1;
        self.bytes += bytes;
    }

    fn add_file(&mut self, path: &Path) -> Result<(), ApiError> {
        let bytes = std::fs::metadata(path)
            .map_err(|error| io_error(path, error))?
            .len();
        self.files += 1;
        self.bytes += bytes;
        Ok(())
    }
}

fn write_file(path: &Path, raw: &[u8]) -> Result<(), ApiError> {
    std::fs::write(path, raw).map_err(|error| io_error(path, error))
}

fn io_error(path: &Path, error: std::io::Error) -> ApiError {
    ApiError::Internal(anyhow::anyhow!("{}: {error}", path.display()))
}

fn display(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

/// 目标目录内不冲突的目录名：`name` → `name-2` → `name-3`…
fn unique_dir(parent: &Path, name: &str) -> PathBuf {
    let mut candidate = parent.join(name);
    let mut index = 2;
    while candidate.exists() && index < MAX_UNIQUE_ATTEMPTS {
        candidate = parent.join(format!("{name}-{index}"));
        index += 1;
    }
    candidate
}

/// 目标目录内不冲突的文件名：`stem.ext` → `stem-2.ext`…
fn unique_file(parent: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut candidate = parent.join(format!("{stem}.{ext}"));
    let mut index = 2;
    while candidate.exists() && index < MAX_UNIQUE_ATTEMPTS {
        candidate = parent.join(format!("{stem}-{index}.{ext}"));
        index += 1;
    }
    candidate
}

/// 备份目录/文件名的后缀：`20261213-134912`（UTC）。
///
/// 用 `now_rfc3339` 的前 14 位数字拼，不解析时区——同一秒内连点两次由
/// [`unique_dir`] 兜底，宁可多一个 `-2` 也不要覆盖上一次备份。
fn timestamp_slug() -> String {
    let raw = crate::utils::now_rfc3339();
    let digits: String = raw.chars().filter(char::is_ascii_digit).take(14).collect();
    if digits.len() == 14 {
        format!("{}-{}", &digits[..8], &digits[8..])
    } else {
        "backup".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::dual_db;

    async fn insert_asset(db: &Db, id: &str, name: &str, kind: &str, storage: &str) {
        sqlx::query(
            "INSERT INTO assets (id, asset_kind, file_path, file_name, storage_mode, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .bind(id)
        .bind(kind)
        .bind(format!("/lib/{name}"))
        .bind(name)
        .bind(storage)
        .execute(db.pool())
        .await
        .expect("insert asset");
    }

    async fn insert_tag(db: &Db, id: &str, name: &str) {
        sqlx::query("INSERT INTO tags (id, name, color, created_at) VALUES (?, ?, '#ff0000', '2026-01-01T00:00:00Z')")
            .bind(id)
            .bind(name)
            .execute(db.pool())
            .await
            .expect("insert tag");
    }

    fn meta_of(root: &Path) -> LibraryMeta {
        crate::library::read_meta(root)
            .expect("read meta")
            .expect("meta exists")
    }

    #[tokio::test]
    async fn metadata_summarizes_tags_folders_and_counts() {
        let fx = dual_db().await;
        insert_asset(&fx.library, "a1", "猫.png", "file", "managed").await;
        insert_asset(&fx.library, "a2", "狗.mp4", "file", "reference").await;
        insert_asset(
            &fx.library,
            "a3",
            "https://example.com",
            "link",
            "reference",
        )
        .await;
        insert_asset(&fx.library, "a4", "已删.png", "file", "reference").await;
        sqlx::query("UPDATE assets SET deleted_at = '2026-01-02T00:00:00Z' WHERE id = 'a4'")
            .execute(fx.library.pool())
            .await
            .unwrap();
        insert_tag(&fx.library, "t1", "动物").await;
        sqlx::query("INSERT INTO asset_tags (asset_id, tag_id) VALUES ('a1', 't1'), ('a4', 't1')")
            .execute(fx.library.pool())
            .await
            .unwrap();
        // 一个虚拟夹 + 一个成员（a1）。
        sqlx::query(
            "UPDATE virtual_folder_tree SET content = ? WHERE id = 1",
        )
        .bind(r#"{"nodes":[{"id":"f1","name":"灵感","sort_order":0,"created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]}"#)
        .execute(fx.library.pool())
        .await
        .unwrap();
        sqlx::query("INSERT INTO asset_folder_members (asset_id, folder_id) VALUES ('a1', 'f1')")
            .execute(fx.library.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO boards (id, name, content, created_at, updated_at) VALUES ('b1', '板子', ?, '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')")
            .bind(r#"{"nodes":[{"id":"n1"},{"id":"n2"}],"edges":[]}"#)
            .execute(fx.library.pool())
            .await
            .unwrap();

        let meta = meta_of(&fx.library_root);
        let bundle = metadata(&fx.library, &meta).await.unwrap();

        assert_eq!(bundle.counts.assets, 3, "回收站里的不算存活");
        assert_eq!(bundle.counts.trashed, 1);
        assert_eq!(bundle.counts.files, 2);
        assert_eq!(bundle.counts.links, 1);
        assert_eq!(bundle.counts.managed, 1);
        assert_eq!(bundle.counts.tags, 1);
        assert_eq!(bundle.counts.folders, 1);
        assert_eq!(bundle.counts.boards, 1);

        assert_eq!(bundle.tags.len(), 1);
        assert_eq!(bundle.tags[0].name, "动物");
        assert_eq!(bundle.tags[0].assets, 1, "只数未删除的素材");

        assert_eq!(bundle.folders.len(), 1);
        assert_eq!(bundle.folders[0].name, "灵感");
        assert_eq!(bundle.folders[0].parent_id, None);
        assert_eq!(bundle.folders[0].assets, 1);

        assert_eq!(bundle.boards[0].nodes, 2, "只数节点，不带画布内容");
        assert_eq!(bundle.id, meta.id);
    }

    #[tokio::test]
    async fn metadata_kind_writes_a_single_json_file() {
        let fx = dual_db().await;
        insert_asset(&fx.library, "a1", "猫.png", "file", "reference").await;
        let target = fx.dir.path().join("out");
        std::fs::create_dir_all(&target).unwrap();

        let response = export(
            &fx.library,
            &fx.config,
            &meta_of(&fx.library_root),
            ExportLibraryRequest {
                target_dir: target.to_string_lossy().to_string(),
                kind: LibraryExportKind::Metadata,
            },
        )
        .await
        .unwrap();

        let path = PathBuf::from(&response.path);
        assert!(path.is_file(), "metadata 只产出一个文件");
        assert_eq!(response.files_written, 1);
        assert_eq!(
            std::fs::read_dir(&target).unwrap().count(),
            1,
            "不该顺带建备份目录"
        );
        let parsed: LibraryMetadata =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(parsed.counts.assets, 1);
        assert!(parsed.name.contains("test"));
    }

    #[tokio::test]
    async fn database_kind_produces_an_openable_library_with_new_identity() {
        let fx = dual_db().await;
        insert_asset(&fx.library, "a1", "猫.png", "file", "reference").await;
        insert_tag(&fx.library, "t1", "动物").await;
        let target = fx.dir.path().join("out");
        std::fs::create_dir_all(&target).unwrap();

        let source = meta_of(&fx.library_root);
        let response = export(
            &fx.library,
            &fx.config,
            &source,
            ExportLibraryRequest {
                target_dir: target.to_string_lossy().to_string(),
                kind: LibraryExportKind::Database,
            },
        )
        .await
        .unwrap();

        let dir = PathBuf::from(&response.path);
        assert!(dir.is_dir());
        assert!(dir.join("mediaforge.db").is_file(), "必须有数据库快照");
        assert!(dir.join("metadata.json").is_file());
        assert!(!dir.join("assets").exists(), "database 不含素材文件目录");
        assert_eq!(
            response.files_written, 3,
            "db + library.json + metadata.json"
        );

        let backup_meta = meta_of(&dir);
        assert_ne!(
            backup_meta.id, source.id,
            "备份必须换新 id，否则会顶掉原库登记"
        );
        assert_eq!(backup_meta.name, format!("{}{BACKUP_SUFFIX}", source.name));

        // 快照能被当库打开，且数据完整（migration 已在导出库里跑过）。
        let opened = Db::connect(&dir.join("mediaforge.db")).await.unwrap();
        let assets: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM assets")
            .fetch_one(opened.pool())
            .await
            .unwrap();
        let tags: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tags")
            .fetch_one(opened.pool())
            .await
            .unwrap();
        assert_eq!((assets, tags), (1, 1));
    }

    #[tokio::test]
    async fn all_kind_copies_library_files() {
        let fx = dual_db().await;
        let assets_dir = fx.config.assets_dir();
        std::fs::create_dir_all(assets_dir.join("202612")).unwrap();
        std::fs::write(assets_dir.join("202612").join("猫.png"), b"pixels").unwrap();
        std::fs::write(fx.config.data_dir.join("scan-filter.txt"), b"*.tmp\n").unwrap();
        let target = fx.dir.path().join("out");
        std::fs::create_dir_all(&target).unwrap();

        let response = export(
            &fx.library,
            &fx.config,
            &meta_of(&fx.library_root),
            ExportLibraryRequest {
                target_dir: target.to_string_lossy().to_string(),
                kind: LibraryExportKind::All,
            },
        )
        .await
        .unwrap();

        let dir = PathBuf::from(&response.path);
        let copied = dir.join("assets").join("202612").join("猫.png");
        assert!(copied.is_file(), "资产文件必须随库复制");
        assert_eq!(std::fs::read(&copied).unwrap(), b"pixels");
        assert!(dir.join("scan-filter.txt").is_file());
        // db + library.json + metadata.json + scan-filter + 1 个素材
        assert_eq!(response.files_written, 5);
        assert!(response.bytes_written >= 6);
    }

    #[tokio::test]
    async fn same_second_backups_do_not_overwrite_each_other() {
        let fx = dual_db().await;
        let target = fx.dir.path().join("out");
        std::fs::create_dir_all(&target).unwrap();
        let meta = meta_of(&fx.library_root);

        let first = export(
            &fx.library,
            &fx.config,
            &meta,
            ExportLibraryRequest {
                target_dir: target.to_string_lossy().to_string(),
                kind: LibraryExportKind::Database,
            },
        )
        .await
        .unwrap();
        let second = export(
            &fx.library,
            &fx.config,
            &meta,
            ExportLibraryRequest {
                target_dir: target.to_string_lossy().to_string(),
                kind: LibraryExportKind::Database,
            },
        )
        .await
        .unwrap();

        assert_ne!(first.path, second.path, "同一秒内的两次备份必须分开");
        assert!(PathBuf::from(&first.path).is_dir());
        assert!(PathBuf::from(&second.path).is_dir());
    }

    #[tokio::test]
    async fn missing_target_dir_is_rejected() {
        let fx = dual_db().await;
        let error = export(
            &fx.library,
            &fx.config,
            &meta_of(&fx.library_root),
            ExportLibraryRequest {
                target_dir: fx
                    .dir
                    .path()
                    .join("不存在的目录")
                    .to_string_lossy()
                    .to_string(),
                kind: LibraryExportKind::Database,
            },
        )
        .await
        .unwrap_err();

        assert!(matches!(error, ApiError::InvalidRequest(_)));
    }
}
