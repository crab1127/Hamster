//! 素材域数据库访问。
//!
//! 约定：查询一律带 `deleted_at IS NULL`；排序字段只允许走 [`SortField`] 枚举转出的
//! 固定列名（白名单），用户输入全部 `bind()`，禁止字符串拼接进 SQL。

use std::collections::{HashMap, HashSet};

use hdm_api_contract::{SortField, SortOrder, TagDTO, UpdateAssetRequest};

use crate::{db::Db, error::ApiError, utils::now_rfc3339};

use super::models::{AssetRow, ThumbnailRow};
use super::search;

/// `platform_source` 长度上限（按字符计）。
pub const MAX_PLATFORM_SOURCE_CHARS: usize = 64;
/// 用户描述长度上限（按字符计）。
pub const MAX_DESCRIPTION_CHARS: usize = 2000;
/// 来源链接长度上限（按字符计）。B 站分享链接实测 < 100，2048 给足空间。
pub const MAX_SOURCE_URL_CHARS: usize = 2048;

/// 列顺序必须与 [`AssetRow`] 的字段顺序一致，`FromRow` 才能按名匹配（这里显式列名，顺序无所谓，但保持整齐）。
///
/// `has_content` 是现算的：列表只需要「有没有正文」这一个布尔，正文全文只有详情接口才读，
/// 否则一页 50 条能把响应撑到几 MB（D-077）。
pub(crate) const ASSET_COLUMNS: &str =
    "a.id, a.asset_kind, a.file_path, a.file_name, a.extension, a.mime_type, a.file_size, \
     a.fast_hash, a.full_hash, a.width, a.height, a.duration_ms, a.fps, a.sample_rate, \
     a.channels, a.color_dominant, a.color_palette, a.platform_source, a.source_url, \
     a.rating, a.description, a.capture_kind, \
     CASE WHEN a.content IS NOT NULL AND a.content <> '' THEN 1 ELSE 0 END AS has_content, \
     a.storage_mode, a.rel_path, a.source_path, \
     a.usage_status, a.created_at, a.updated_at, a.deleted_at";

/// 浏览用的可见性条件：软删的不算，剪藏正文里的内联附件也不算（迭代 26）。
///
/// 附件（`attachment_of` 非空）是文章的一部分，不是独立素材：列表、搜索、重复检测
/// 全部复用这一句，避免出现「列表里看不到、搜索却能搜到」这种自相矛盾。
pub(crate) const VISIBLE_FILTER: &str = "a.deleted_at IS NULL AND a.attachment_of IS NULL";

#[derive(Debug, Clone, Copy)]
pub struct AssetListParams {
    pub page_size: i64,
    pub offset: i64,
    pub sort: SortField,
    pub order: SortOrder,
}

/// 排序子句。列名来自枚举，不接受外部字符串，因此可以安全 `format!`。
pub(crate) fn order_clause(sort: SortField, order: SortOrder) -> String {
    let column = match sort {
        SortField::CreatedAt => "a.created_at",
        SortField::FileName => "a.file_name",
        SortField::FileSize => "a.file_size",
        SortField::DurationMs => "a.duration_ms",
    };
    let direction = match order {
        SortOrder::Asc => "ASC",
        SortOrder::Desc => "DESC",
    };
    // 追加 id 作为决胜键，避免同值记录在翻页时反复出现/漏掉。
    format!("{column} {direction}, a.id ASC")
}

/// `?,?,?` —— 只用于我们自己的 `IN` 列表，值仍然逐个 `bind`。
fn placeholders(count: usize) -> String {
    std::iter::repeat_n("?", count)
        .collect::<Vec<_>>()
        .join(",")
}

pub async fn list_assets(
    db: &Db,
    params: AssetListParams,
) -> anyhow::Result<(Vec<AssetRow>, i64)> {
    let filter = format!(" WHERE {VISIBLE_FILTER}");

    let count_sql = format!("SELECT COUNT(*) FROM assets a{filter}");
    let total = sqlx::query_scalar::<_, i64>(&count_sql)
        .fetch_one(db.pool())
        .await?;

    let items_sql = format!(
        "SELECT {ASSET_COLUMNS} FROM assets a{filter} ORDER BY {} LIMIT ? OFFSET ?",
        order_clause(params.sort, params.order)
    );
    let items = sqlx::query_as::<_, AssetRow>(&items_sql)
        .bind(params.page_size)
        .bind(params.offset)
        .fetch_all(db.pool())
        .await?;

    Ok((items, total))
}

pub async fn get_asset(db: &Db, id: &str) -> anyhow::Result<Option<AssetRow>> {
    let sql =
        format!("SELECT {ASSET_COLUMNS} FROM assets a WHERE a.id = ? AND a.deleted_at IS NULL");
    Ok(sqlx::query_as::<_, AssetRow>(&sql)
        .bind(id)
        .fetch_optional(db.pool())
        .await?)
}

/// 一次 `IN` 查询把多素材的标签取回来，禁止在循环里逐条查。
pub async fn load_tags_for_assets(
    db: &Db,
    ids: &[String],
) -> anyhow::Result<HashMap<String, Vec<TagDTO>>> {
    let mut result: HashMap<String, Vec<TagDTO>> = HashMap::new();
    if ids.is_empty() {
        return Ok(result);
    }

    let sql = format!(
        "SELECT at.asset_id, t.id, t.name, t.color
         FROM asset_tags at
         JOIN tags t ON t.id = at.tag_id
         WHERE at.asset_id IN ({})
         ORDER BY t.name COLLATE NOCASE",
        placeholders(ids.len())
    );

    let mut query = sqlx::query_as::<_, (String, String, String, String)>(&sql);
    for id in ids {
        query = query.bind(id);
    }

    for (asset_id, id, name, color) in query.fetch_all(db.pool()).await? {
        result
            .entry(asset_id)
            .or_default()
            .push(TagDTO {
                id,
                name,
                color,
                asset_count: 0,
            });
    }
    Ok(result)
}

/// 哪些素材已经有缩略图（迭代 46：缩略图内联进 assets 单张）。
///
/// 判断依据是 `assets.thumbnail_path` 非空，而不是磁盘：列表刷新后状态才和缩略图接口一致。
pub async fn assets_with_thumbnail(db: &Db, ids: &[String]) -> anyhow::Result<HashSet<String>> {
    if ids.is_empty() {
        return Ok(HashSet::new());
    }

    let sql = format!(
        "SELECT id FROM assets WHERE thumbnail_path IS NOT NULL AND thumbnail_path <> '' AND id IN ({})",
        placeholders(ids.len())
    );
    let mut query = sqlx::query_scalar::<_, String>(&sql);
    for id in ids {
        query = query.bind(id);
    }

    Ok(query.fetch_all(db.pool()).await?.into_iter().collect())
}

/// 读素材的唯一缩略图（迭代 46）。`size_type` 参数仅为兼容旧调用保留，已忽略。
pub async fn thumbnail_row(
    db: &Db,
    asset_id: &str,
    _size_type: &str,
) -> anyhow::Result<Option<ThumbnailRow>> {
    let row: Option<(String, Option<i64>, Option<i64>, String)> = sqlx::query_as(
        "SELECT id, thumbnail_width, thumbnail_height, thumbnail_path
         FROM assets WHERE id = ? AND thumbnail_path IS NOT NULL AND thumbnail_path <> ''",
    )
    .bind(asset_id)
    .fetch_optional(db.pool())
    .await?;

    Ok(row.map(
        |(asset_id, width, height, file_path)| ThumbnailRow {
            asset_id,
            size_type: "large".to_string(),
            width: width.unwrap_or(0) as i32,
            height: height.unwrap_or(0) as i32,
            format: "webp".to_string(),
            file_path,
        },
    ))
}

/// `platform_source` 归一化：trim 后为空 = 清空（`Some(None)`），超长报 400。
///
/// 单条 PATCH 与批量 update 共用，避免两处规则走偏。
pub(crate) fn normalize_platform_source(raw: &str) -> Result<Option<String>, ApiError> {
    let trimmed = raw.trim();
    if trimmed.chars().count() > MAX_PLATFORM_SOURCE_CHARS {
        tracing::warn!(max = MAX_PLATFORM_SOURCE_CHARS, "platform_source 过长");
        return Err(ApiError::InvalidFilter);
    }
    Ok((!trimmed.is_empty()).then(|| trimmed.to_string()))
}

/// 描述归一化：与 platform_source 相同语义，上限更宽。
pub(crate) fn normalize_description(raw: &str) -> Result<Option<String>, ApiError> {
    let trimmed = raw.trim();
    if trimmed.chars().count() > MAX_DESCRIPTION_CHARS {
        tracing::warn!(max = MAX_DESCRIPTION_CHARS, "description 过长");
        return Err(ApiError::InvalidFilter);
    }
    Ok((!trimmed.is_empty()).then(|| trimmed.to_string()))
}

/// 校验 `usage_status` 只能是 0/1/2。
pub(crate) fn normalize_usage_status(status: i32) -> Result<i32, ApiError> {
    if !(0..=2).contains(&status) {
        tracing::warn!(status, "usage_status 只允许 0/1/2");
        return Err(ApiError::InvalidFilter);
    }
    Ok(status)
}

/// 来源链接归一化：trim 后为空 = 清空（`Some(None)`）。
///
/// 只接受 `http://` / `https://`：这条值会渲染成可点击外链，放 `javascript:` 之类进来就是 XSS。
pub(crate) fn normalize_source_url(raw: &str) -> Result<Option<String>, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_SOURCE_URL_CHARS {
        tracing::warn!(max = MAX_SOURCE_URL_CHARS, "source_url 过长");
        return Err(ApiError::InvalidFilter);
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        tracing::warn!(url = trimmed, "source_url 必须是 http(s) 地址");
        return Err(ApiError::InvalidFilter);
    }
    Ok(Some(trimmed.to_string()))
}

/// 评分归一化：1–5 有效；`0` 表示清除（`Some(None)`）。
pub(crate) fn normalize_rating(rating: i32) -> Result<Option<i32>, ApiError> {
    if rating == 0 {
        return Ok(None);
    }
    if !(1..=5).contains(&rating) {
        tracing::warn!(rating, "rating 只允许 0–5");
        return Err(ApiError::InvalidFilter);
    }
    Ok(Some(rating))
}

/// `PATCH /api/assets/{id}`：可改 `usage_status` / `platform_source` / `description` /
/// `source_url` / `rating`。
///
/// 语义：字段没传 = 不改；字符串字段传空串 = 清空成 NULL；`rating` 传 0 = 清除。
pub async fn update_asset(db: &Db, id: &str, request: UpdateAssetRequest) -> Result<(), ApiError> {
    if request.usage_status.is_none()
        && request.platform_source.is_none()
        && request.description.is_none()
        && request.source_url.is_none()
        && request.rating.is_none()
    {
        return Err(ApiError::InvalidFilter);
    }

    let usage_status = match request.usage_status {
        Some(status) => Some(normalize_usage_status(status)?),
        None => None,
    };

    // 外层 None = 不改；Some(None) = 清空；Some(Some(v)) = 写入。
    let platform = match request.platform_source.as_deref() {
        None => None,
        Some(raw) => Some(normalize_platform_source(raw)?),
    };
    let description = match request.description.as_deref() {
        None => None,
        Some(raw) => Some(normalize_description(raw)?),
    };
    let source_url = match request.source_url.as_deref() {
        None => None,
        Some(raw) => Some(normalize_source_url(raw)?),
    };
    let rating = match request.rating {
        None => None,
        Some(value) => Some(normalize_rating(value)?),
    };
    let need_reindex = description.is_some();

    let asset_id = id.to_string();
    let now = now_rfc3339();
    let found = db
        .write(move |pool| async move {
            let exists: Option<(String,)> =
                sqlx::query_as("SELECT id FROM assets WHERE id = ? AND deleted_at IS NULL")
                    .bind(&asset_id)
                    .fetch_optional(&pool)
                    .await?;
            if exists.is_none() {
                return Ok(false);
            }

            if let Some(status) = usage_status {
                sqlx::query("UPDATE assets SET usage_status = ?, updated_at = ? WHERE id = ?")
                    .bind(status)
                    .bind(&now)
                    .bind(&asset_id)
                    .execute(&pool)
                    .await?;
            }

            match platform {
                Some(Some(value)) => {
                    sqlx::query(
                        "UPDATE assets SET platform_source = ?, updated_at = ? WHERE id = ?",
                    )
                    .bind(value)
                    .bind(&now)
                    .bind(&asset_id)
                    .execute(&pool)
                    .await?;
                }
                Some(None) => {
                    sqlx::query(
                        "UPDATE assets SET platform_source = NULL, updated_at = ? WHERE id = ?",
                    )
                    .bind(&now)
                    .bind(&asset_id)
                    .execute(&pool)
                    .await?;
                }
                None => {}
            }

            match description {
                Some(Some(value)) => {
                    sqlx::query(
                        "UPDATE assets SET description = ?, updated_at = ? WHERE id = ?",
                    )
                    .bind(value)
                    .bind(&now)
                    .bind(&asset_id)
                    .execute(&pool)
                    .await?;
                }
                Some(None) => {
                    sqlx::query(
                        "UPDATE assets SET description = NULL, updated_at = ? WHERE id = ?",
                    )
                    .bind(&now)
                    .bind(&asset_id)
                    .execute(&pool)
                    .await?;
                }
                None => {}
            }

            match source_url {
                Some(Some(value)) => {
                    sqlx::query("UPDATE assets SET source_url = ?, updated_at = ? WHERE id = ?")
                        .bind(value)
                        .bind(&now)
                        .bind(&asset_id)
                        .execute(&pool)
                        .await?;
                }
                Some(None) => {
                    sqlx::query("UPDATE assets SET source_url = NULL, updated_at = ? WHERE id = ?")
                        .bind(&now)
                        .bind(&asset_id)
                        .execute(&pool)
                        .await?;
                }
                None => {}
            }

            match rating {
                Some(Some(value)) => {
                    sqlx::query("UPDATE assets SET rating = ?, updated_at = ? WHERE id = ?")
                        .bind(value)
                        .bind(&now)
                        .bind(&asset_id)
                        .execute(&pool)
                        .await?;
                }
                Some(None) => {
                    sqlx::query("UPDATE assets SET rating = NULL, updated_at = ? WHERE id = ?")
                        .bind(&now)
                        .bind(&asset_id)
                        .execute(&pool)
                        .await?;
                }
                None => {}
            }

            if need_reindex {
                search::reindex_asset_in(&pool, &asset_id).await?;
            }

            Ok(true)
        })
        .await?;

    if !found {
        return Err(ApiError::AssetNotFound);
    }
    Ok(())
}

/// 软删：`deleted_at` + 摘 FTS 行 + 删缩略图（行与文件）+ 撤回排队任务。
///
/// `delete_file = true` 时才删源文件；删除失败只记日志，接口仍按成功返回。
pub async fn delete_asset(
    db: &Db,
    global: &Db,
    library_id: &str,
    id: &str,
    delete_file: bool,
) -> Result<(), ApiError> {
    let existing: Option<(String, String, Option<String>)> =
        sqlx::query_as("SELECT file_path, asset_kind, deleted_at FROM assets WHERE id = ?")
            .bind(id)
            .fetch_optional(db.pool())
            .await
            .map_err(anyhow::Error::from)?;

    let Some((file_path, asset_kind, deleted_at)) = existing else {
        return Err(ApiError::AssetNotFound);
    };
    // 已软删的直接成功：幂等，且不重复删源文件。
    if deleted_at.is_some() {
        return Ok(());
    }

    let thumbnail_paths = soft_delete_row(db, id).await?;
    let _ = crate::assets::analysis::delete_active_jobs_for_asset(global, library_id, id).await;
    remove_files(&thumbnail_paths).await;

    // 链接的 file_path 是 URL、摘录是空串：都不是磁盘文件，别去删。
    if delete_file && asset_kind == "file" {
        let source = std::path::PathBuf::from(&file_path);
        // spawn_blocking：同步删文件可能卡在慢盘/网络盘上，不能占住 async worker。
        if let Err(error) = tokio::task::spawn_blocking(move || delete_source_file(&source)).await {
            tracing::warn!(%error, "删除源文件任务失败");
        }
    }

    Ok(())
}

/// 按路径软删，供文件夹监控使用（磁盘上的文件已经没了，不删源文件）。
///
/// 返回被软删的 `asset_id`；路径没有对应记录（或已软删）时返回 `None`，不算错误。
pub async fn soft_delete_by_path(
    db: &Db,
    global: &Db,
    library_id: &str,
    file_path: &str,
) -> anyhow::Result<Option<String>> {
    let existing: Option<(String,)> =
        sqlx::query_as("SELECT id FROM assets WHERE file_path = ? AND deleted_at IS NULL")
            .bind(file_path)
            .fetch_optional(db.pool())
            .await?;

    let Some((asset_id,)) = existing else {
        return Ok(None);
    };

    let thumbnail_paths = soft_delete_row(db, &asset_id).await?;
    let _ = crate::assets::analysis::delete_active_jobs_for_asset(global, library_id, &asset_id).await;
    remove_files(&thumbnail_paths).await;
    Ok(Some(asset_id))
}

/// 搬库后重定位：把位于旧库根下的绝对路径前缀换成新库根（迭代 40 / D-091）。
///
/// 处理 assets.file_path / assets.thumbnail_path / asset_subtitles.file_path 三类绝对路径。
/// `reference` 素材在库外，前缀不匹配 → 天然不动，正好符合“真实文件夹忽略”的约定。
///
/// 前缀比较带结尾分隔符，避免 `D:\\lib` 误伤 `D:\\lib2`。
pub async fn rebase_library_paths(
    db: &Db,
    old_root: &str,
    new_root: &str,
) -> anyhow::Result<u64> {
    let sep = std::path::MAIN_SEPARATOR;
    let old_prefix = format!("{}{sep}", old_root.trim_end_matches(['/', '\\']));
    let new_prefix = format!("{}{sep}", new_root.trim_end_matches(['/', '\\']));
    if old_prefix == new_prefix {
        return Ok(0);
    }

    // (表, 列)：缩略图内联后从 thumbnails 表改为 assets.thumbnail_path。
    let targets = [
        ("assets", "file_path"),
        ("assets", "thumbnail_path"),
        ("asset_subtitles", "file_path"),
    ];
    let mut affected = 0u64;

    for (table, column) in targets {
        let statement = format!(
            "UPDATE {table}
             SET {column} = ?1 || substr({column}, length(?2) + 1)
             WHERE substr({column}, 1, length(?2)) = ?2"
        );
        let old = old_prefix.clone();
        let new = new_prefix.clone();
        let count = db
            .write(move |pool| async move {
                let result = sqlx::query(&statement)
                    .bind(&new)
                    .bind(&old)
                    .execute(&pool)
                    .await?;
                Ok(result.rows_affected() as u64)
            })
            .await?;
        affected += count;
    }
    Ok(affected)
}

/// 软删的写事务部分，单条删除与监控删除共用。返回需要物理删除的缩略图文件。
async fn soft_delete_row(db: &Db, asset_id: &str) -> anyhow::Result<Vec<String>> {
    let asset_id = asset_id.to_string();
    let now = now_rfc3339();
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE assets SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(&now)
        .bind(&now)
        .bind(&asset_id)
        .execute(&pool)
        .await?;

        // 软删必须摘掉 FTS 行，否则 MATCH 命中后 JOIN 落空。
        search::remove_from_fts_in(&pool, &asset_id).await?;

        // analysis_jobs 在全局库，由调用方按 library_id 清理。

        // 迭代 46：缩略图内联进 assets，软删时取出路径后清空该列。
        let rows: Vec<(String,)> =
            sqlx::query_as("SELECT thumbnail_path FROM assets WHERE id = ? AND thumbnail_path IS NOT NULL")
                .bind(&asset_id)
                .fetch_all(&pool)
                .await?;
        sqlx::query(
            "UPDATE assets SET thumbnail_path = NULL, thumbnail_width = NULL, thumbnail_height = NULL WHERE id = ?",
        )
        .bind(&asset_id)
        .execute(&pool)
        .await?;

        // 字幕侧车一并摘掉（迭代 21 / D-066）：回收站还原时不恢复字幕，
        // 但检索命中不能落到已删素材上。
        let subtitle_rows: Vec<(String,)> =
            sqlx::query_as("SELECT file_path FROM asset_subtitles WHERE asset_id = ?")
                .bind(&asset_id)
                .fetch_all(&pool)
                .await?;
        sqlx::query("DELETE FROM subtitle_segments_fts WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        sqlx::query("DELETE FROM subtitle_segments WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        sqlx::query("DELETE FROM asset_subtitles WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        // 窗口向量有外键但软删只置 deleted_at，必须显式删（迭代 22 / D-069）。
        sqlx::query("DELETE FROM subtitle_windows WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;

        let mut stale: Vec<String> = rows.into_iter().map(|(path,)| path).collect();
        stale.extend(subtitle_rows.into_iter().map(|(path,)| path));
        Ok(stale)
    })
    .await
}

/// 删源文件。只删通过 [`is_deletable_file`] 校验的普通文件，失败只记日志。
///
/// 单条删除与批量删除共用；批量删除里同一个函数会被放进一次 `spawn_blocking`。
pub(crate) fn delete_source_file(path: &std::path::Path) {
    if !crate::utils::path::is_deletable_file(path) {
        tracing::warn!(path = %path.display(), "不是可删除的普通文件，跳过");
        return;
    }
    if let Err(error) = std::fs::remove_file(path) {
        if error.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(path = %path.display(), %error, "删除源文件失败");
        }
    }
}

/// 删缩略图文件。文件已不存在不算错误（重扫时可能已被清掉）。
pub(crate) async fn remove_files(paths: &[String]) {
    for path in paths {
        if let Err(error) = tokio::fs::remove_file(path).await {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(path, %error, "删除缩略图失败");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn order_clause_uses_whitelisted_columns() {
        assert_eq!(
            order_clause(SortField::CreatedAt, SortOrder::Desc),
            "a.created_at DESC, a.id ASC"
        );
        assert_eq!(
            order_clause(SortField::FileSize, SortOrder::Asc),
            "a.file_size ASC, a.id ASC"
        );
    }

    #[test]
    fn placeholders_match_count() {
        assert_eq!(placeholders(1), "?");
        assert_eq!(placeholders(3), "?,?,?");
    }

    #[test]
    fn source_url_only_accepts_http_schemes() {
        assert_eq!(
            normalize_source_url("  https://www.bilibili.com/video/BV1xx  ").unwrap(),
            Some("https://www.bilibili.com/video/BV1xx".to_string())
        );
        // 大小写不影响判定，但要按用户输入原样保存
        assert_eq!(
            normalize_source_url("HTTP://example.com/a").unwrap(),
            Some("HTTP://example.com/a".to_string())
        );
        // 空串 = 清空
        assert_eq!(normalize_source_url("   ").unwrap(), None);
        // 这条值会渲染成可点击外链，非 http(s) 一律拒
        assert!(normalize_source_url("javascript:alert(1)").is_err());
        assert!(normalize_source_url("file:///C:/a.mp4").is_err());
        assert!(normalize_source_url("www.bilibili.com/video/BV1").is_err());
    }

    #[test]
    fn rating_accepts_one_to_five_and_zero_clears() {
        assert_eq!(normalize_rating(3).unwrap(), Some(3));
        assert_eq!(normalize_rating(1).unwrap(), Some(1));
        assert_eq!(normalize_rating(5).unwrap(), Some(5));
        assert_eq!(normalize_rating(0).unwrap(), None);
        assert!(normalize_rating(-1).is_err());
        assert!(normalize_rating(6).is_err());
    }
}
