//! 多条件搜索与 FTS5 索引维护。
//!
//! `/api/search` 是全库筛选的唯一入口：列表页、智能集合、前端筛选面板最终都落到
//! [`execute_search`]。因此这里负责三件事：
//!
//! 1. 把 [`SearchRequest`] 校验成内部结构 [`SearchFilter`]（非法输入一律 400）；
//! 2. 用 `QueryBuilder` 拼动态 SQL，`items` 与 `COUNT(*)` **共用同一套 WHERE**；
//! 3. 维护 `assets_fts`：素材入库、内容变化、打标、软删都要同步。
//!
//! 写路径的约定：标签 / 扫描器在各自的 `Db::write` 闭包里调用 `*_in` 版本（接收
//! `&SqlitePool`）。`Db::write` 不可重入，绝不能在这些闭包里再调用 [`reindex_asset`]。

use std::collections::HashSet;

use hdm_api_contract::{AssetListResponse, SearchIdsResponse, SearchRequest, SortField, SortOrder};
use sqlx::{QueryBuilder, Sqlite, SqlitePool};

use crate::{db::Db, error::ApiError, utils::sanitize::sanitize_fts_query};

use super::db::{order_clause, ASSET_COLUMNS};

/// 每页默认条数与上限。
pub const DEFAULT_PAGE_SIZE: i64 = 50;
pub const MAX_PAGE_SIZE: i64 = 200;

/// 校验完毕、可以直接拼 SQL 的筛选条件。
#[derive(Debug, Clone)]
pub struct SearchFilter {
    /// 已经净化的 FTS 查询串；`None` 表示不加 MATCH 条件。
    pub fts: Option<String>,
    /// 标签名，AND 语义。
    pub tags: Vec<String>,
    pub extensions: Vec<String>,
    pub min_width: Option<i32>,
    pub max_width: Option<i32>,
    pub min_duration_ms: Option<i64>,
    pub max_duration_ms: Option<i64>,
    pub min_file_size: Option<i64>,
    pub max_file_size: Option<i64>,
    pub usage_status: Option<i32>,
    pub platform_source: Option<String>,
    /// 归一化的小写 `#rrggbb` 前缀。
    pub color_prefix: Option<String>,
    pub sort: SortField,
    pub order: SortOrder,
    pub page: i64,
    pub page_size: i64,
}

impl SearchFilter {
    /// 全部字段可省；`{}` 等价于“按创建时间倒序看全部未删除素材”。
    pub fn from_request(request: SearchRequest) -> Result<Self, ApiError> {
        let page = request.page.unwrap_or(1);
        let page_size = request.page_size.unwrap_or(DEFAULT_PAGE_SIZE);

        if page < 1 {
            tracing::warn!(page, "page 必须 >= 1");
            return Err(ApiError::InvalidFilter);
        }
        if page_size < 1 {
            tracing::warn!(page_size, "page_size 必须 >= 1");
            return Err(ApiError::InvalidFilter);
        }

        check_range("width", request.min_width, request.max_width)?;
        check_range(
            "duration_ms",
            request.min_duration_ms,
            request.max_duration_ms,
        )?;
        check_range("file_size", request.min_file_size, request.max_file_size)?;

        if let Some(status) = request.usage_status {
            if !(0..=2).contains(&status) {
                tracing::warn!(status, "usage_status 只允许 0/1/2");
                return Err(ApiError::InvalidFilter);
            }
        }

        let fts = request
            .query
            .as_deref()
            .map(sanitize_fts_query)
            .filter(|sanitized| !sanitized.is_empty());

        Ok(Self {
            fts,
            tags: normalize_strings(request.tags, false),
            extensions: normalize_strings(request.extensions, true),
            min_width: request.min_width,
            max_width: request.max_width,
            min_duration_ms: request.min_duration_ms,
            max_duration_ms: request.max_duration_ms,
            min_file_size: request.min_file_size,
            max_file_size: request.max_file_size,
            usage_status: request.usage_status,
            platform_source: request
                .platform_source
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            color_prefix: match request.color_dominant.as_deref() {
                Some(raw) => Some(normalize_hex_prefix(raw)?),
                None => None,
            },
            // 非法排序值静默回落默认值：前端切排序不应整页报错。
            sort: request.sort.unwrap_or(SortField::CreatedAt),
            order: request.order.unwrap_or(SortOrder::Desc),
            page,
            page_size: page_size.min(MAX_PAGE_SIZE),
        })
    }

    fn offset(&self) -> i64 {
        (self.page - 1) * self.page_size
    }
}

fn check_range<T: PartialOrd>(name: &str, min: Option<T>, max: Option<T>) -> Result<(), ApiError> {
    if let (Some(min), Some(max)) = (min, max) {
        if min > max {
            tracing::warn!(name, "min 大于 max");
            return Err(ApiError::InvalidFilter);
        }
    }
    Ok(())
}

/// 去空白、去空串、去重；`lowercase` 只对扩展名开启（标签是用户原文，不动大小写）。
fn normalize_strings(values: Option<Vec<String>>, lowercase: bool) -> Vec<String> {
    let Some(values) = values else {
        return Vec::new();
    };

    let mut seen = HashSet::new();
    values
        .into_iter()
        .map(|value| {
            let value = value.trim().trim_start_matches('.');
            if lowercase {
                value.to_ascii_lowercase()
            } else {
                value.to_string()
            }
        })
        .filter(|value| !value.is_empty() && seen.insert(value.clone()))
        .collect()
}

/// `#ff` / `#FF5722` → 小写前缀；格式不对报 400，避免把 `%` 拼进 LIKE。
fn normalize_hex_prefix(raw: &str) -> Result<String, ApiError> {
    let value = raw.trim().to_ascii_lowercase();
    let digits = value.strip_prefix('#').unwrap_or("");
    let valid =
        !digits.is_empty() && digits.len() <= 6 && digits.chars().all(|ch| ch.is_ascii_hexdigit());

    if !valid {
        tracing::warn!(raw, "color_dominant 必须是 # 开头的 HEX 前缀");
        return Err(ApiError::InvalidFilter);
    }
    Ok(format!("#{digits}"))
}

/// 把筛选条件写进 `WHERE`。`items` 与 `COUNT(*)` 都调用它，保证两边的条件永远一致。
fn push_where(query: &mut QueryBuilder<'_, Sqlite>, filter: &SearchFilter) {
    query.push(" WHERE a.deleted_at IS NULL");

    if let Some(fts) = &filter.fts {
        // MATCH 的右值是绑定参数，查询串已在 sanitize 阶段净化。
        query.push(" AND a.id IN (SELECT asset_id FROM assets_fts WHERE assets_fts MATCH ");
        query.push_bind(fts.clone());
        query.push(")");
    }

    // 标签是 AND 语义：每个标签一段子查询，不能合并成 IN (?, ?)。
    for tag in &filter.tags {
        query.push(
            " AND a.id IN (SELECT at.asset_id FROM asset_tags at \
             JOIN tags t ON t.id = at.tag_id WHERE t.name = ",
        );
        query.push_bind(tag.clone());
        query.push(")");
    }

    if !filter.extensions.is_empty() {
        query.push(" AND a.extension IN (");
        let mut separated = query.separated(", ");
        for extension in &filter.extensions {
            separated.push_bind(extension.clone());
        }
        separated.push_unseparated(")");
    }

    if let Some(value) = filter.min_width {
        query.push(" AND a.width >= ");
        query.push_bind(value);
    }
    if let Some(value) = filter.max_width {
        query.push(" AND a.width <= ");
        query.push_bind(value);
    }
    if let Some(value) = filter.min_duration_ms {
        query.push(" AND a.duration_ms >= ");
        query.push_bind(value);
    }
    if let Some(value) = filter.max_duration_ms {
        query.push(" AND a.duration_ms <= ");
        query.push_bind(value);
    }
    if let Some(value) = filter.min_file_size {
        query.push(" AND a.file_size >= ");
        query.push_bind(value);
    }
    if let Some(value) = filter.max_file_size {
        query.push(" AND a.file_size <= ");
        query.push_bind(value);
    }
    if let Some(value) = filter.usage_status {
        query.push(" AND a.usage_status = ");
        query.push_bind(value);
    }
    if let Some(value) = &filter.platform_source {
        query.push(" AND a.platform_source = ");
        query.push_bind(value.clone());
    }
    if let Some(value) = &filter.color_prefix {
        // 存的是 `#rrggbb`，前缀匹配即可；LIKE 的通配符在 normalize 阶段已被拒绝。
        query.push(" AND a.color_dominant LIKE ");
        query.push_bind(format!("{value}%"));
    }
}

/// 执行一次搜索：先 count 再取当页，两条 SQL 共用 [`push_where`]。
pub async fn run_search(
    db: &Db,
    filter: &SearchFilter,
) -> anyhow::Result<(Vec<super::models::AssetRow>, i64)> {
    let mut count_query = QueryBuilder::new("SELECT COUNT(*) FROM assets a");
    push_where(&mut count_query, filter);
    let total: i64 = count_query
        .build_query_scalar()
        .fetch_one(db.pool())
        .await?;

    let mut items_query = QueryBuilder::new(format!("SELECT {ASSET_COLUMNS} FROM assets a"));
    push_where(&mut items_query, filter);
    // 只有列名与方向来自枚举，其余全部 bind。
    items_query.push(format!(
        " ORDER BY {}",
        order_clause(filter.sort, filter.order)
    ));
    items_query.push(" LIMIT ");
    items_query.push_bind(filter.page_size);
    items_query.push(" OFFSET ");
    items_query.push_bind(filter.offset());

    let items = items_query
        .build_query_as::<super::models::AssetRow>()
        .fetch_all(db.pool())
        .await?;

    Ok((items, total))
}

pub async fn execute_search(
    db: &Db,
    request: SearchRequest,
) -> Result<AssetListResponse, ApiError> {
    let filter = SearchFilter::from_request(request)?;
    let (rows, total) = run_search(db, &filter).await?;
    let items = super::dto::load_asset_dtos(db, &rows).await?;

    Ok(AssetListResponse {
        items,
        total,
        page: filter.page,
        page_size: filter.page_size,
    })
}

/// “按筛选全选”：只取命中素材的 id，不拉 DTO、不分页。
///
/// 与 [`run_search`] 共用 [`push_where`]，所以“看到的筛选结果”和“选中的结果”
/// 永远来自同一套 WHERE；`page/page_size` 由 [`SearchFilter::from_request`] 校验后不用。
/// 顺序固定 `created_at ASC, id ASC`，保证重复调用拿到的列表稳定。
pub async fn run_search_ids(db: &Db, filter: &SearchFilter) -> anyhow::Result<SearchIdsResponse> {
    let mut query = QueryBuilder::new("SELECT a.id FROM assets a");
    push_where(&mut query, filter);
    query.push(" ORDER BY a.created_at ASC, a.id ASC");

    let rows: Vec<(String,)> = query.build_query_as().fetch_all(db.pool()).await?;
    let ids = rows.into_iter().map(|(id,)| id).collect::<Vec<_>>();
    let total = ids.len() as i64;

    Ok(SearchIdsResponse { ids, total })
}

/// `POST /api/search/ids`：空 body 等价于“全部未删除素材”。
pub async fn execute_search_ids(
    db: &Db,
    request: SearchRequest,
) -> Result<SearchIdsResponse, ApiError> {
    let filter = SearchFilter::from_request(request)?;
    Ok(run_search_ids(db, &filter).await?)
}

// ============ FTS5 索引维护 ============

/// 重建单条素材的 FTS 行（先删后插，普通虚表支持 DELETE）。
///
/// 素材不存在或已软删时只删不插，因此软删后调用它也安全。
pub async fn reindex_asset_in(pool: &SqlitePool, asset_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM assets_fts WHERE asset_id = ?")
        .bind(asset_id)
        .execute(pool)
        .await?;

    sqlx::query(
        "INSERT INTO assets_fts (asset_id, file_name, file_path, tags_text, transcript)
         SELECT a.id, a.file_name, a.file_path,
                COALESCE((SELECT GROUP_CONCAT(t.name, ' ')
                          FROM asset_tags at JOIN tags t ON t.id = at.tag_id
                          WHERE at.asset_id = a.id), ''),
                COALESCE((SELECT result_json FROM analysis_jobs
                          WHERE asset_id = a.id AND job_type = 'transcribe' AND state = 'done'
                          LIMIT 1), '')
         FROM assets a
         WHERE a.id = ? AND a.deleted_at IS NULL",
    )
    .bind(asset_id)
    .execute(pool)
    .await?;

    Ok(())
}

/// 批量重建（标签改名 / 删除时用）。调用方已持有写锁。
pub async fn reindex_assets_in(pool: &SqlitePool, asset_ids: &[String]) -> Result<(), sqlx::Error> {
    for asset_id in asset_ids {
        reindex_asset_in(pool, asset_id).await?;
    }
    Ok(())
}

/// 某个标签下所有素材的 id。必须在改标签**之前**取，否则关系已经被级联删掉。
pub async fn asset_ids_with_tag_in(
    pool: &SqlitePool,
    tag_id: &str,
) -> Result<Vec<String>, sqlx::Error> {
    let rows: Vec<(String,)> = sqlx::query_as("SELECT asset_id FROM asset_tags WHERE tag_id = ?")
        .bind(tag_id)
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(|(asset_id,)| asset_id).collect())
}

/// 软删素材时把 FTS 行摘掉：只靠 `deleted_at` 过滤会让 MATCH 先命中再 JOIN 落空。
pub async fn remove_from_fts_in(pool: &SqlitePool, asset_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM assets_fts WHERE asset_id = ?")
        .bind(asset_id)
        .execute(pool)
        .await?;
    Ok(())
}

/// 单独重建一条（独立写事务用；不要在别的 `Db::write` 闭包里调）。
pub async fn reindex_asset(db: &Db, asset_id: &str) -> anyhow::Result<()> {
    let asset_id = asset_id.to_string();
    db.write(move |pool| async move {
        reindex_asset_in(&pool, &asset_id).await?;
        Ok(())
    })
    .await
}

/// 清空重建全库索引。素材量 < 10 万时几秒内完成；调用方应只在启动或运维时用。
pub async fn reindex_all(db: &Db) -> anyhow::Result<()> {
    db.write(|pool| async move {
        sqlx::query("DELETE FROM assets_fts").execute(&pool).await?;
        sqlx::query(
            "INSERT INTO assets_fts (asset_id, file_name, file_path, tags_text, transcript)
             SELECT a.id, a.file_name, a.file_path,
                    COALESCE((SELECT GROUP_CONCAT(t.name, ' ')
                              FROM asset_tags at JOIN tags t ON t.id = at.tag_id
                              WHERE at.asset_id = a.id), ''),
                    COALESCE((SELECT result_json FROM analysis_jobs
                              WHERE asset_id = a.id AND job_type = 'transcribe' AND state = 'done'
                              LIMIT 1), '')
             FROM assets a
             WHERE a.deleted_at IS NULL",
        )
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

/// 存量回填：库里已有素材但 FTS 是空的（迭代 02 的旧库、或上次启动中断）。
///
/// 返回是否真的跑了重建。
pub async fn ensure_fts_backfill(db: &Db) -> anyhow::Result<bool> {
    let fts_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM assets_fts")
        .fetch_one(db.pool())
        .await?;
    if fts_count > 0 {
        return Ok(false);
    }

    let asset_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM assets WHERE deleted_at IS NULL")
            .fetch_one(db.pool())
            .await?;
    if asset_count == 0 {
        return Ok(false);
    }

    reindex_all(db).await?;
    tracing::info!(asset_count, "assets_fts 为空，已按存量素材回填索引");
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::now_rfc3339;
    use uuid::Uuid;

    struct Fixture {
        db: Db,
        _dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect(&dir.path().join("search.db")).await.unwrap();
        Fixture { db, _dir: dir }
    }

    /// 插入一条素材并同步 FTS，模拟扫描器入库后的状态。
    async fn insert_asset(
        db: &Db,
        name: &str,
        extension: &str,
        width: i32,
        file_size: i64,
        duration_ms: Option<i64>,
    ) -> String {
        let id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, width,
                                 duration_ms, usage_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
        )
        .bind(&id)
        .bind(format!("C:/media/{name}"))
        .bind(name)
        .bind(extension)
        .bind(file_size)
        .bind(width)
        .bind(duration_ms)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        reindex_asset(db, &id).await.unwrap();
        id
    }

    async fn insert_tag(db: &Db, name: &str) -> String {
        let id = Uuid::now_v7().to_string();
        sqlx::query("INSERT INTO tags (id, name, color, created_at) VALUES (?, ?, '#666666', ?)")
            .bind(&id)
            .bind(name)
            .bind(now_rfc3339())
            .execute(db.pool())
            .await
            .unwrap();
        id
    }

    async fn attach(db: &Db, asset_id: &str, tag_id: &str) {
        sqlx::query("INSERT INTO asset_tags (asset_id, tag_id) VALUES (?, ?)")
            .bind(asset_id)
            .bind(tag_id)
            .execute(db.pool())
            .await
            .unwrap();
        reindex_asset(db, asset_id).await.unwrap();
    }

    async fn search(db: &Db, json: &str) -> AssetListResponse {
        let request: SearchRequest = serde_json::from_str(json).unwrap();
        execute_search(db, request).await.unwrap()
    }

    fn names(response: &AssetListResponse) -> Vec<&str> {
        response
            .items
            .iter()
            .map(|item| item.file_name.as_str())
            .collect()
    }

    #[tokio::test]
    async fn empty_request_returns_all_undeleted() {
        let fx = fixture().await;
        insert_asset(&fx.db, "a.png", "png", 100, 10, None).await;
        insert_asset(&fx.db, "b.mp4", "mp4", 200, 20, Some(1000)).await;

        let response = search(&fx.db, "{}").await;
        assert_eq!(response.total, 2);
        assert_eq!(response.page, 1);
        assert_eq!(response.page_size, DEFAULT_PAGE_SIZE);
    }

    #[tokio::test]
    async fn chinese_prefix_query_hits() {
        let fx = fixture().await;
        insert_asset(&fx.db, "美食视频.png", "png", 100, 10, None).await;
        insert_asset(&fx.db, "我的美食.png", "png", 100, 10, None).await;
        insert_asset(&fx.db, "风景.png", "png", 100, 10, None).await;

        // unicode61 把整串汉字当一个 token：只有前缀能命中，这是已知限制。
        let response = search(&fx.db, r#"{"query":"美食"}"#).await;
        assert_eq!(names(&response), vec!["美食视频.png"]);
        assert_eq!(response.total, 1);
    }

    #[tokio::test]
    async fn symbol_only_query_is_ignored_instead_of_erroring() {
        let fx = fixture().await;
        insert_asset(&fx.db, "a.png", "png", 100, 10, None).await;

        let response = search(&fx.db, r#"{"query":"!!! AND OR"}"#).await;
        assert_eq!(response.total, 1, "净化后为空应退化成无条件查询");
    }

    #[tokio::test]
    async fn multiple_tags_are_anded() {
        let fx = fixture().await;
        let both = insert_asset(&fx.db, "both.png", "png", 100, 10, None).await;
        let only_food = insert_asset(&fx.db, "food.png", "png", 100, 10, None).await;

        let food = insert_tag(&fx.db, "美食").await;
        let scenery = insert_tag(&fx.db, "风景").await;
        attach(&fx.db, &both, &food).await;
        attach(&fx.db, &both, &scenery).await;
        attach(&fx.db, &only_food, &food).await;

        let response = search(&fx.db, r#"{"tags":["美食","风景"]}"#).await;
        assert_eq!(names(&response), vec!["both.png"]);

        let response = search(&fx.db, r#"{"tags":["美食"]}"#).await;
        assert_eq!(response.total, 2);
    }

    #[tokio::test]
    async fn extension_and_range_filters_combine() {
        let fx = fixture().await;
        insert_asset(&fx.db, "small.png", "png", 50, 10, None).await;
        insert_asset(&fx.db, "large.png", "png", 300, 30, None).await;
        insert_asset(&fx.db, "large.mp4", "mp4", 300, 40, Some(5000)).await;

        let response = search(
            &fx.db,
            r#"{"extensions":[".PNG","png",""],"min_width":100}"#,
        )
        .await;
        assert_eq!(names(&response), vec!["large.png"]);

        // 排序字段走白名单，file_size 升序
        let response = search(&fx.db, r#"{"sort":"file_size","order":"asc"}"#).await;
        assert_eq!(
            names(&response),
            vec!["small.png", "large.png", "large.mp4"]
        );
    }

    #[test]
    fn invalid_filter_is_rejected() {
        for json in [
            r#"{"min_width":100,"max_width":10}"#,
            r#"{"page":0}"#,
            r#"{"page_size":0}"#,
            r#"{"usage_status":9}"#,
            r#"{"color_dominant":"red"}"#,
        ] {
            let request: SearchRequest = serde_json::from_str(json).unwrap();
            assert!(
                matches!(
                    SearchFilter::from_request(request),
                    Err(ApiError::InvalidFilter)
                ),
                "应拒绝: {json}"
            );
        }
    }

    #[tokio::test]
    async fn page_size_is_capped_and_paging_works() {
        let fx = fixture().await;
        for index in 0..3 {
            insert_asset(&fx.db, &format!("f{index}.png"), "png", 100, 10, None).await;
        }

        let response = search(&fx.db, r#"{"page":2,"page_size":2,"order":"asc"}"#).await;
        assert_eq!(response.total, 3);
        assert_eq!(response.items.len(), 1);

        let request: SearchRequest = serde_json::from_str(r#"{"page_size":9999}"#).unwrap();
        assert_eq!(
            SearchFilter::from_request(request).unwrap().page_size,
            MAX_PAGE_SIZE
        );
    }

    #[tokio::test]
    async fn soft_deleted_assets_disappear() {
        let fx = fixture().await;
        let id = insert_asset(&fx.db, "gone.png", "png", 100, 10, None).await;

        sqlx::query("UPDATE assets SET deleted_at = ? WHERE id = ?")
            .bind(now_rfc3339())
            .bind(&id)
            .execute(fx.db.pool())
            .await
            .unwrap();
        remove_from_fts_in(fx.db.pool(), &id).await.unwrap();

        let response = search(&fx.db, "{}").await;
        assert_eq!(response.total, 0);
        assert!(response.items.is_empty());
    }

    #[tokio::test]
    async fn reindex_follows_tag_changes() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, "a.png", "png", 100, 10, None).await;
        let tag_id = insert_tag(&fx.db, "旧名").await;
        attach(&fx.db, &asset_id, &tag_id).await;

        assert_eq!(search(&fx.db, r#"{"query":"旧名"}"#).await.total, 1);

        sqlx::query("UPDATE tags SET name = '新名' WHERE id = ?")
            .bind(&tag_id)
            .execute(fx.db.pool())
            .await
            .unwrap();
        reindex_asset(&fx.db, &asset_id).await.unwrap();

        assert_eq!(search(&fx.db, r#"{"query":"旧名"}"#).await.total, 0);
        assert_eq!(search(&fx.db, r#"{"query":"新名"}"#).await.total, 1);
    }

    #[tokio::test]
    async fn reindex_all_and_backfill() {
        let fx = fixture().await;
        // 绕过 insert_asset 直接写库，模拟“迭代 02 遗留、没有 FTS 行”的旧数据。
        let now = now_rfc3339();
        let id = Uuid::now_v7().to_string();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, usage_status,
                                 created_at, updated_at)
             VALUES (?, 'C:/media/legacy.png', 'legacy.png', 'png', 1, 0, ?, ?)",
        )
        .bind(&id)
        .bind(&now)
        .bind(&now)
        .execute(fx.db.pool())
        .await
        .unwrap();

        assert!(ensure_fts_backfill(&fx.db).await.unwrap(), "应触发回填");
        assert!(!ensure_fts_backfill(&fx.db).await.unwrap(), "已回填则跳过");
        assert_eq!(search(&fx.db, r#"{"query":"legacy"}"#).await.total, 1);

        // 全量重建后仍然可搜，且不会产生重复行。
        reindex_all(&fx.db).await.unwrap();
        assert_eq!(search(&fx.db, r#"{"query":"legacy"}"#).await.total, 1);
    }

    #[tokio::test]
    async fn search_ids_matches_search_and_excludes_soft_deleted() {
        let fx = fixture().await;
        let alive = insert_asset(&fx.db, "alive.png", "png", 100, 10, None).await;
        let gone = insert_asset(&fx.db, "gone.png", "png", 100, 10, None).await;
        sqlx::query("UPDATE assets SET deleted_at = ? WHERE id = ?")
            .bind(now_rfc3339())
            .bind(&gone)
            .execute(fx.db.pool())
            .await
            .unwrap();
        remove_from_fts_in(fx.db.pool(), &gone).await.unwrap();

        let ids = execute_search_ids(&fx.db, SearchRequest::default())
            .await
            .unwrap();
        assert_eq!(ids.total, 1, "软删素材不能出现在 ids 里");
        assert_eq!(ids.ids, vec![alive]);

        // 同一筛选下 ids.total 与 search.total 必须相等。
        let request = SearchRequest {
            extensions: Some(vec!["png".into()]),
            ..Default::default()
        };
        let ids = execute_search_ids(&fx.db, request.clone()).await.unwrap();
        let response = execute_search(&fx.db, request).await.unwrap();
        assert_eq!(ids.total, response.total as i64);
        assert_eq!(ids.ids.len(), response.items.len());
    }

    #[tokio::test]
    async fn search_ids_rejects_invalid_filter() {
        let fx = fixture().await;
        let request: SearchRequest =
            serde_json::from_str(r#"{"min_width":100,"max_width":10}"#).unwrap();
        assert!(matches!(
            execute_search_ids(&fx.db, request).await,
            Err(ApiError::InvalidFilter)
        ));
    }

    #[test]
    fn sort_fallback_keeps_unknown_values_safe() {
        // 枚举反序列化失败会落到 serde 错误（400），这里只验证“合法的非法组合”不会拼坏 SQL。
        let filter = SearchFilter::from_request(SearchRequest {
            sort: Some(SortField::DurationMs),
            order: Some(SortOrder::Asc),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(
            order_clause(filter.sort, filter.order),
            "a.duration_ms ASC, a.id ASC"
        );
    }
}
