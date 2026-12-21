//! 素材导出到本地目录：把选中的 `file` 素材复制到目标目录，按虚拟夹分层还原结构。
//!
//! 浏览器端没有原生目录选择框，调用方只在桌面端启用；`target_dir` 由桌面对话框选出后
//! 随请求传进来，所以必须先校验它是**已存在的目录**，避免把文件写到奇怪的位置。
//!
//! 分层规则：素材属于哪个虚拟夹就落到对应子目录（多归属则各处都放一份）；不属于任何
//! 虚拟夹的落到目标根目录。复制遇到同名文件自动加 ` (n)` 后缀，**绝不覆盖**已有文件。

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

use hdm_api_contract::{AssetKind, ExportAssetsRequest, ExportAssetsResponse, ExportFailure};
use sqlx::QueryBuilder;

use crate::{assets::virtual_folder, db::Db, error::ApiError};

/// 单次最多处理的素材数，与批量接口上限一致（前端按批切分再调用）。
const MAX_EXPORT_BATCH: usize = 500;
/// 失败明细最多保留多少条，避免脏库把响应撑爆。
const MAX_FAILURES: usize = 200;

/// 执行一次导出。部分成功不回滚：失败项进 `failed`，其余照常写入。
pub async fn execute_export(
    db: &Db,
    request: ExportAssetsRequest,
) -> Result<ExportAssetsResponse, ApiError> {
    let target = request.target_dir.trim();
    if target.is_empty() {
        return Err(ApiError::InvalidRequest("导出目录不能为空".to_string()));
    }
    let target = PathBuf::from(target);
    if !target.is_dir() {
        return Err(ApiError::InvalidRequest(
            "导出目录不存在或不是文件夹".to_string(),
        ));
    }

    // 去空白 / 去重 / 截断到单批上限。
    let mut seen = HashSet::new();
    let asset_ids: Vec<String> = request
        .asset_ids
        .into_iter()
        .filter(|id| !id.trim().is_empty())
        .filter(|id| seen.insert(id.clone()))
        .take(MAX_EXPORT_BATCH)
        .collect();
    if asset_ids.is_empty() {
        return Ok(ExportAssetsResponse {
            exported: 0,
            files_written: 0,
            skipped: 0,
            failed: Vec::new(),
        });
    }

    // 素材元数据（未软删）：id → (kind, file_path, file_name)。
    let meta: HashMap<String, (String, String, String)> = {
        let mut query = QueryBuilder::new(
            "SELECT id, asset_kind, file_path, file_name FROM assets \
             WHERE deleted_at IS NULL AND id IN (",
        );
        {
            let mut separated = query.separated(", ");
            for id in &asset_ids {
                separated.push_bind(id.clone());
            }
        }
        query.push(")");
        let rows: Vec<(String, String, String, String)> = query
            .build_query_as()
            .fetch_all(db.pool())
            .await
            .map_err(anyhow::Error::from)?;
        rows.into_iter()
            .map(|(id, kind, file_path, file_name)| (id, (kind, file_path, file_name)))
            .collect()
    };

    // 每个素材所属的虚拟夹（可能多个）。
    let members: HashMap<String, Vec<String>> = {
        let mut query = QueryBuilder::new(
            "SELECT asset_id, folder_id FROM asset_folder_members WHERE asset_id IN (",
        );
        {
            let mut separated = query.separated(", ");
            for id in &asset_ids {
                separated.push_bind(id.clone());
            }
        }
        query.push(") ORDER BY folder_id");
        let rows: Vec<(String, String)> = query
            .build_query_as()
            .fetch_all(db.pool())
            .await
            .map_err(anyhow::Error::from)?;
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        for (asset_id, folder_id) in rows {
            map.entry(asset_id).or_default().push(folder_id);
        }
        map
    };

    let folder_paths = virtual_folder::folder_paths(db).await?;

    let mut exported = 0i64;
    let mut files_written = 0i64;
    let mut skipped = 0i64;
    let mut failed: Vec<ExportFailure> = Vec::new();
    let mut succeeded_ids: Vec<String> = Vec::new();

    for asset_id in &asset_ids {
        let Some((kind, file_path, file_name)) = meta.get(asset_id) else {
            // 不存在 / 已软删：与批量接口一致，计为跳过而非失败。
            skipped += 1;
            continue;
        };
        if AssetKind::from_db(kind) != AssetKind::File {
            // link / text 没有实体文件。
            skipped += 1;
            continue;
        }

        let source = Path::new(file_path);
        if !source.is_file() {
            push_failure(
                &mut failed,
                asset_id,
                file_name,
                "源文件不存在（可能已移动、离线或断链）",
            );
            continue;
        }

        // 目标目录集合：所属虚拟夹（多归属多处导出）；零归属落根目录。
        let dirs = resolve_target_dirs(asset_id, &members, &folder_paths, &target);

        let mut wrote_any = false;
        let mut last_error: Option<String> = None;
        for dir in &dirs {
            if let Err(error) = std::fs::create_dir_all(dir) {
                last_error = Some(format!("创建目录失败: {error}"));
                continue;
            }
            let dest = unique_dest(dir, file_name);
            match std::fs::copy(source, &dest) {
                Ok(_) => {
                    wrote_any = true;
                    files_written += 1;
                }
                Err(error) => last_error = Some(format!("复制失败: {error}")),
            }
        }

        if wrote_any {
            exported += 1;
            succeeded_ids.push(asset_id.clone());
        } else {
            push_failure(
                &mut failed,
                asset_id,
                file_name,
                &last_error.unwrap_or_else(|| "复制失败".to_string()),
            );
        }
    }

    if request.mark_exported && !succeeded_ids.is_empty() {
        mark_exported(db, &succeeded_ids).await?;
    }

    Ok(ExportAssetsResponse {
        exported,
        files_written,
        skipped,
        failed,
    })
}

/// 算出某个素材要落到的所有目标目录。
///
/// 归属的虚拟夹在树里查不到（脏数据）时退回根目录，避免静默丢文件。
fn resolve_target_dirs(
    asset_id: &str,
    members: &HashMap<String, Vec<String>>,
    folder_paths: &HashMap<String, Vec<String>>,
    target: &Path,
) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(folder_ids) = members.get(asset_id) {
        for folder_id in folder_ids {
            if let Some(segments) = folder_paths.get(folder_id) {
                let mut dir = target.to_path_buf();
                for segment in segments {
                    dir.push(sanitize_segment(segment));
                }
                if !dirs.contains(&dir) {
                    dirs.push(dir);
                }
            }
        }
    }
    if dirs.is_empty() {
        dirs.push(target.to_path_buf());
    }
    dirs
}

/// 目录名清洗：Windows 禁用字符换成 `_`，去掉首尾空格与点，空则退回「未命名」。
/// 把任意名称变成可做目录名的一段：替换 Windows 非法字符，去首尾空白与点。
///
/// 库备份也要用同样的清洗规则（库名可能带 `:` / `/`），所以对 crate 内公开。
pub(crate) fn sanitize_segment(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|ch| match ch {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            ch if (ch as u32) < 0x20 => '_',
            ch => ch,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        "未命名".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 目标目录内同名的下一个可用路径：`name.ext` → `name (1).ext`，绝不覆盖已有文件。
fn unique_dest(dir: &Path, file_name: &str) -> PathBuf {
    let base = Path::new(file_name)
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "asset".to_string());

    let direct = dir.join(&base);
    if !direct.exists() {
        return direct;
    }

    let path = Path::new(&base);
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_string())
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| "asset".to_string());
    let ext = path
        .extension()
        .map(|ext| ext.to_string_lossy().to_string());

    let mut index = 1u32;
    loop {
        let name = match &ext {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        let candidate = dir.join(name);
        if !candidate.exists() {
            return candidate;
        }
        index += 1;
        if index > 100_000 {
            // 病态目录（同名文件过多）：退回原文件名 + 时间戳，保证还能写出去。
            return dir.join(format!(
                "{stem}-{}.{}",
                std::process::id(),
                ext.as_deref().unwrap_or("bin")
            ));
        }
    }
}

fn push_failure(failed: &mut Vec<ExportFailure>, asset_id: &str, file_name: &str, reason: &str) {
    if failed.len() >= MAX_FAILURES {
        return;
    }
    failed.push(ExportFailure {
        asset_id: asset_id.to_string(),
        file_name: file_name.to_string(),
        reason: reason.to_string(),
    });
}

/// 把导出成功的素材标为「已导出」（`usage_status = 2`），单事务分批更新。
async fn mark_exported(db: &Db, ids: &[String]) -> anyhow::Result<()> {
    let ids = ids.to_vec();
    db.write(move |pool| async move {
        for chunk in ids.chunks(MAX_EXPORT_BATCH) {
            let mut query = QueryBuilder::new("UPDATE assets SET usage_status = 2 WHERE id IN (");
            {
                let mut separated = query.separated(", ");
                for id in chunk {
                    separated.push_bind(id.clone());
                }
            }
            query.push(")");
            query.build().execute(&pool).await?;
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::now_rfc3339;
    use uuid::Uuid;

    struct Fixture {
        db: Db,
        dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect(&dir.path().join("export.db")).await.unwrap();
        Fixture { db, dir }
    }

    async fn insert_asset(db: &Db, asset_kind: &str, file_path: &str, file_name: &str) -> String {
        let id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, asset_kind, file_path, file_name, extension, file_size, width,
                                 usage_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'png', 1, 1, 0, ?, ?)",
        )
        .bind(&id)
        .bind(asset_kind)
        .bind(file_path)
        .bind(file_name)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        id
    }

    async fn usage_status(db: &Db, id: &str) -> i64 {
        sqlx::query_scalar("SELECT usage_status FROM assets WHERE id = ?")
            .bind(id)
            .fetch_one(db.pool())
            .await
            .unwrap()
    }

    fn make_file(dir: &Path, name: &str, body: &[u8]) -> String {
        let path = dir.join(name);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(&path, body).unwrap();
        path.to_string_lossy().to_string()
    }

    fn request(ids: Vec<String>, target: &Path, mark: bool) -> ExportAssetsRequest {
        ExportAssetsRequest {
            asset_ids: ids,
            target_dir: target.to_string_lossy().to_string(),
            mark_exported: mark,
        }
    }

    #[tokio::test]
    async fn copies_files_marks_exported_and_layers_by_folder() {
        let fx = fixture().await;
        let src = fx.dir.path().join("src");
        let dst = fx.dir.path().join("dst");
        std::fs::create_dir_all(&dst).unwrap();

        let root_file = make_file(&src, "root.png", b"root");
        let nested_file = make_file(&src.join("sub"), "nested.png", b"nested");
        let root_id = insert_asset(&fx.db, "file", &root_file, "root.png").await;
        let nested_id = insert_asset(&fx.db, "file", &nested_file, "nested.png").await;

        // 虚拟夹 A > B，nested 属于 B；root 无归属 → 落根目录。
        let folder_a = virtual_folder::create_folder(
            &fx.db,
            hdm_api_contract::CreateVirtualFolderRequest {
                name: "A".into(),
                parent_id: None,
            },
        )
        .await
        .unwrap();
        let folder_b = virtual_folder::create_folder(
            &fx.db,
            hdm_api_contract::CreateVirtualFolderRequest {
                name: "B".into(),
                parent_id: Some(folder_a.id.clone()),
            },
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO asset_folder_members (asset_id, folder_id) VALUES (?, ?)")
            .bind(&nested_id)
            .bind(&folder_b.id)
            .execute(fx.db.pool())
            .await
            .unwrap();

        let response = execute_export(
            &fx.db,
            request(vec![root_id.clone(), nested_id.clone()], &dst, true),
        )
        .await
        .unwrap();

        assert_eq!(response.exported, 2);
        assert_eq!(response.files_written, 2);
        assert!(response.failed.is_empty());

        assert!(dst.join("root.png").is_file(), "无归属素材落根目录");
        assert!(
            dst.join("A").join("B").join("nested.png").is_file(),
            "按虚拟夹分层还原"
        );

        assert_eq!(usage_status(&fx.db, &root_id).await, 2);
        assert_eq!(usage_status(&fx.db, &nested_id).await, 2);
    }

    #[tokio::test]
    async fn duplicate_names_suffix_and_missing_or_non_file_are_reported() {
        let fx = fixture().await;
        let src = fx.dir.path().join("src");
        let dst = fx.dir.path().join("dst");
        std::fs::create_dir_all(&dst).unwrap();

        // 两个不同素材、同名文件。
        let p1 = make_file(&src.join("one"), "same.png", b"1");
        let p2 = make_file(&src.join("two"), "same.png", b"2");
        let id1 = insert_asset(&fx.db, "file", &p1, "same.png").await;
        let id2 = insert_asset(&fx.db, "file", &p2, "same.png").await;
        // 缺失源文件。
        let missing_id = insert_asset(&fx.db, "file", "D:/nope/missing.png", "missing.png").await;
        // link / text 无实体文件。
        let link_id = insert_asset(&fx.db, "link", "https://example.com", "example").await;
        let text_id = insert_asset(&fx.db, "text", "", "摘录").await;

        let response = execute_export(
            &fx.db,
            request(
                vec![id1, id2, missing_id.clone(), link_id, text_id],
                &dst,
                false,
            ),
        )
        .await
        .unwrap();

        assert_eq!(response.exported, 2);
        assert_eq!(response.files_written, 2);
        assert_eq!(response.skipped, 2, "link/text 无实体文件计跳过");
        assert_eq!(response.failed.len(), 1, "缺失源文件计失败");
        assert_eq!(response.failed[0].asset_id, missing_id);

        // 同名第二份加后缀，不覆盖。
        assert!(dst.join("same.png").is_file());
        assert!(dst.join("same (1).png").is_file());
        let first = std::fs::read(dst.join("same.png")).unwrap();
        let second = std::fs::read(dst.join("same (1).png")).unwrap();
        assert_ne!(first, second, "两份应是不同源文件的内容");
    }

    #[tokio::test]
    async fn missing_target_directory_is_rejected() {
        let fx = fixture().await;
        let err = execute_export(
            &fx.db,
            request(vec!["x".into()], &fx.dir.path().join("nope"), false),
        )
        .await
        .unwrap_err();
        assert!(matches!(err, ApiError::InvalidRequest(_)));
    }
}
