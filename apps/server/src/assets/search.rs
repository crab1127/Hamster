//! 多条件搜索与 FTS5 索引维护。
//!
//! `/api/search` 是素材列表的唯一实现入口：筛选、排序、语义检索、以及空条件的
//! 「全库浏览」都落到 [`execute_search`]。`GET /api/assets` 只是兼容薄封装。
//! 因此这里负责三件事：
//!
//! 1. 把 [`SearchRequest`] 校验成内部结构 [`SearchFilter`]（非法输入一律 400）；
//! 2. 用 `QueryBuilder` 拼动态 SQL，`items` 与 `COUNT(*)` **共用同一套 WHERE**；
//! 3. 维护 `assets_fts`：素材入库、内容变化、打标、软删都要同步。
//!
//! 写路径的约定：标签 / 扫描器在各自的 `Db::write` 闭包里调用 `*_in` 版本（接收
//! `&SqlitePool`）。`Db::write` 不可重入，绝不能在这些闭包里再调用 [`reindex_asset`]。

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use hdm_api_contract::{
    AssetListResponse, SearchField, SearchIdsResponse, SearchRequest, SemanticEngine, SortField,
    SortOrder,
};
use sqlx::{QueryBuilder, Sqlite, SqlitePool};
use time::{format_description::well_known::Rfc3339, OffsetDateTime, UtcOffset};

use crate::{
    db::Db,
    error::ApiError,
    utils::{path as path_utils, sanitize::sanitize_fts_query},
};

use super::db::{ASSET_COLUMNS, order_clause};
use super::embed::ClipService;
use super::text_embed::TextEmbedService;

/// 每页默认条数与上限。
pub const DEFAULT_PAGE_SIZE: i64 = 50;
pub const MAX_PAGE_SIZE: i64 = 200;

/// 校验完毕、可以直接拼 SQL 的筛选条件。
#[derive(Debug, Clone)]
pub struct SearchFilter {
    /// 已经净化的 FTS 查询串；`None` 表示不加 MATCH 条件。
    pub fts: Option<String>,
    /// 自然语言语义检索；与 FTS 互斥，优先语义。
    pub semantic_query: Option<String>,
    /// 标题/描述 FTS 优先、语义兜底：为真时 `fts` 与 `semantic_query` 同时保留，
    /// 执行层先跑 FTS，零命中再走语义。
    pub semantic_fallback: bool,
    /// 以素材 embedding 找相似。
    pub similar_to_asset_id: Option<String>,
    /// 语义向量空间（D-059）：`clip` 看图，`text` 看描述。
    pub engine: SemanticEngine,
    /// 标签名，AND 语义。
    pub tags: Vec<String>,
    pub extensions: Vec<String>,
    pub min_width: Option<i32>,
    pub max_width: Option<i32>,
    pub min_height: Option<i32>,
    pub max_height: Option<i32>,
    pub min_long_edge: Option<i32>,
    pub max_long_edge: Option<i32>,
    /// 星级多选（1–5，0=未评分）。
    pub ratings: Vec<i32>,
    /// 形状多选：`landscape` / `portrait` / `square`。
    pub orientations: Vec<String>,
    pub min_duration_ms: Option<i64>,
    pub max_duration_ms: Option<i64>,
    pub min_file_size: Option<i64>,
    pub max_file_size: Option<i64>,
    /// 归一化后的 UTC `YYYY-MM-DDTHH:MM:SS`；与 SQL 里 substr(...,1,19) 同形，可直接比较。
    pub modified_after: Option<String>,
    pub modified_before: Option<String>,
    pub usage_status: Option<i32>,
    pub platform_source: Option<String>,
    /// 相近色查询中心（已归一的 HSV）；`None` 表示不限颜色。
    pub color_hsv: Option<super::color::Hsv>,
    /// 需要取反的字段名集合（见 `EXCLUDABLE_FIELDS`）。
    pub exclude: HashSet<String>,
    /// 已带尾部分隔符、可供 LIKE 的路径前缀；`None` 表示不限路径。
    pub path_prefix: Option<String>,
    /// 为 false 时只匹配前缀下的直接文件（不含子目录）。
    pub include_subfolders: bool,
    /// 虚拟文件夹直接成员。
    pub virtual_folder_id: Option<String>,
    /// 只看未分类素材：无标签 + 无虚拟文件夹 + 不在真实文件夹下。
    pub unclassified: bool,
    /// `unclassified` 为真时，从 watch_roots 归一化出的 LIKE 前缀（已转义）。
    pub physical_root_prefixes: Vec<String>,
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
        check_range("height", request.min_height, request.max_height)?;
        check_range("long_edge", request.min_long_edge, request.max_long_edge)?;
        check_range(
            "duration_ms",
            request.min_duration_ms,
            request.max_duration_ms,
        )?;
        check_range("file_size", request.min_file_size, request.max_file_size)?;

        let ratings = normalize_ratings(request.ratings)?;
        let orientations = normalize_orientations(request.orientations);
        let exclude = normalize_exclude(request.exclude);

        let modified_after = normalize_rfc3339("modified_after", request.modified_after)?;
        let modified_before = normalize_rfc3339("modified_before", request.modified_before)?;
        // 格式归一后同为 UTC RFC3339，字符串顺序即时间顺序。
        if let (Some(after), Some(before)) = (&modified_after, &modified_before) {
            if after > before {
                tracing::warn!(after, before, "modified_after 晚于 modified_before");
                return Err(ApiError::InvalidFilter);
            }
        }

        if let Some(status) = request.usage_status {
            if !(0..=2).contains(&status) {
                tracing::warn!(status, "usage_status 只允许 0/1/2");
                return Err(ApiError::InvalidFilter);
            }
        }

        let semantic_query = request
            .semantic_query
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let similar_to_asset_id = request
            .similar_to_asset_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);

        // 以图搜图恒走 CLIP：文本模型没有图像塔，强行指定 text 也只能忽略。
        let engine = if similar_to_asset_id.is_some() {
            SemanticEngine::Clip
        } else {
            request.semantic_engine.unwrap_or_default()
        };

        // 语义优先：有 semantic / similar 时不再走 FTS；但「文件名优先、语义兜底」
        // 需要两条都保留，由执行层先跑 FTS、零命中再兜底语义。
        let semantic_fallback_requested = request.semantic_fallback.unwrap_or(false);
        let semantic_present = semantic_query.is_some() || similar_to_asset_id.is_some();
        let fts = if semantic_present && !semantic_fallback_requested {
            None
        } else {
            request
                .query
                .as_deref()
                .map(sanitize_fts_query)
                .filter(|sanitized| !sanitized.is_empty())
                .map(|sanitized| {
                    fts_match_expression(request.search_field.unwrap_or_default(), &sanitized)
                })
        };
        // 兜底只在「FTS 与语义都在」时成立，其余组合按普通语义 / 普通 FTS 处理。
        let semantic_fallback = semantic_fallback_requested && fts.is_some() && semantic_query.is_some();

        Ok(Self {
            fts,
            semantic_query,
            semantic_fallback,
            similar_to_asset_id,
            engine,
            tags: normalize_strings(request.tags, false),
            extensions: normalize_strings(request.extensions, true),
            min_width: request.min_width,
            max_width: request.max_width,
            min_height: request.min_height,
            max_height: request.max_height,
            min_long_edge: request.min_long_edge,
            max_long_edge: request.max_long_edge,
            ratings,
            orientations,
            min_duration_ms: request.min_duration_ms,
            max_duration_ms: request.max_duration_ms,
            min_file_size: request.min_file_size,
            max_file_size: request.max_file_size,
            modified_after,
            modified_before,
            usage_status: request.usage_status,
            platform_source: request
                .platform_source
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            color_hsv: match request.color_dominant.as_deref() {
                Some(raw) => {
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        None
                    } else {
                        Some(
                            super::color::normalize_hex_to_hsv(trimmed)
                                .map(|(_, hsv)| hsv)
                                .ok_or_else(|| {
                                    tracing::warn!(raw = trimmed, "color_dominant 必须是 # 开头的 HEX");
                                    ApiError::InvalidFilter
                                })?,
                        )
                    }
                }
                None => None,
            },
            exclude,
            path_prefix: match request.path_prefix.as_deref() {
                Some(raw) => prepare_path_prefix(raw)?,
                None => None,
            },
            include_subfolders: request.include_subfolders.unwrap_or(true),
            virtual_folder_id: request
                .virtual_folder_id
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            unclassified: request.unclassified.unwrap_or(false),
            physical_root_prefixes: Vec::new(),
            // 非法排序值静默回落默认值：前端切排序不应整页报错。
            sort: request.sort.unwrap_or(SortField::CreatedAt),
            order: request.order.unwrap_or(SortOrder::Desc),
            page,
            page_size: page_size.min(MAX_PAGE_SIZE),
        })
    }

    pub fn is_semantic(&self) -> bool {
        self.semantic_query.is_some() || self.similar_to_asset_id.is_some()
    }

    /// 是否走「标题/描述 FTS 优先、语义兜底」：先在执行层跑 FTS，零命中才调语义。
    pub fn prefers_fts_fallback(&self) -> bool {
        self.semantic_fallback && self.fts.is_some() && self.semantic_query.is_some()
    }

    fn offset(&self) -> i64 {
        (self.page - 1) * self.page_size
    }
}

/// 关键词字段 → FTS MATCH 表达式（已净化的 `sanitized` 再包列过滤）。
///
/// 列名与 `assets_fts` 建表一致。`All` 不加列前缀；`NameDescription` 用
/// `{file_name description}` 只打标题与描述（智能搜索）。
fn fts_match_expression(field: SearchField, sanitized: &str) -> String {
    match field {
        SearchField::All => sanitized.to_string(),
        SearchField::Name => format!("file_name : ({sanitized})"),
        SearchField::Description => format!("description : ({sanitized})"),
        SearchField::NameDescription => {
            format!("{{file_name description}} : ({sanitized})")
        }
        SearchField::Tags => format!("tags_text : ({sanitized})"),
    }
}

/// 是否带有「素材侧」约束（不含 FTS / 语义）。字幕句命中用它决定要不要叠筛选。
pub(crate) fn has_asset_metadata_constraints(filter: &SearchFilter) -> bool {
    !filter.tags.is_empty()
        || !filter.extensions.is_empty()
        || filter.min_width.is_some()
        || filter.max_width.is_some()
        || filter.min_height.is_some()
        || filter.max_height.is_some()
        || filter.min_long_edge.is_some()
        || filter.max_long_edge.is_some()
        || !filter.ratings.is_empty()
        || !filter.orientations.is_empty()
        || filter.min_duration_ms.is_some()
        || filter.max_duration_ms.is_some()
        || filter.min_file_size.is_some()
        || filter.max_file_size.is_some()
        || filter.modified_after.is_some()
        || filter.modified_before.is_some()
        || filter.usage_status.is_some()
        || filter.platform_source.is_some()
        || filter.color_hsv.is_some()
        || filter.path_prefix.is_some()
        || filter.virtual_folder_id.is_some()
        || filter.unclassified
}

/// 从请求构造筛选条件；`unclassified` 为真时顺带读取真实文件夹（watch_roots）前缀。
///
/// watch_roots 是唯一数据源：素材只要位于任意监控根及其子目录下，就不算未分类。
/// 这里只查根目录，不逐条比对素材，避免大库 N+1。
///
/// 带颜色筛选时先懒回填存量 `color_h/s/v`，避免升级后旧主色搜不到相近色。
pub(crate) async fn prepare_filter(db: &Db, request: SearchRequest) -> Result<SearchFilter, ApiError> {
    let mut filter = SearchFilter::from_request(request)?;
    if filter.color_hsv.is_some() {
        backfill_color_hsv(db)
            .await
            .map_err(|error| ApiError::Internal(error.into()))?;
    }
    if !filter.unclassified {
        return Ok(filter);
    }

    let roots: Vec<String> = sqlx::query_scalar("SELECT path FROM watch_roots ORDER BY path")
        .fetch_all(db.pool())
        .await
        .map_err(anyhow::Error::from)?;
    filter.physical_root_prefixes = roots
        .into_iter()
        .map(|path| {
            let normalized = path_utils::normalize_for_db(Path::new(&path));
            format!(
                "{}%",
                escape_like_literal(&with_trailing_separator(&normalized))
            )
        })
        .collect();

    Ok(filter)
}

/// 把已有 `color_dominant` 且尚未写 HSV 的行补齐；幂等。
async fn backfill_color_hsv(db: &Db) -> anyhow::Result<u64> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, color_dominant FROM assets
         WHERE color_dominant IS NOT NULL AND color_dominant <> ''
           AND color_h IS NULL",
    )
    .fetch_all(db.pool())
    .await?;
    if rows.is_empty() {
        return Ok(0);
    }

    let mut updated = 0u64;
    for (id, hex) in rows {
        let Some(hsv) = super::color::hex_to_hsv(&hex) else {
            continue;
        };
        let result = sqlx::query(
            "UPDATE assets SET color_h = ?, color_s = ?, color_v = ? WHERE id = ?",
        )
        .bind(hsv.h)
        .bind(hsv.s)
        .bind(hsv.v)
        .bind(&id)
        .execute(db.pool())
        .await?;
        updated += result.rows_affected();
    }
    Ok(updated)
}

/// 相近色：有彩色按色相环形距离；灰黑白按明度接近 + 低饱和。
fn push_color_similarity(
    query: &mut QueryBuilder<'_, Sqlite>,
    hsv: &super::color::Hsv,
    negate: bool,
) {
    use super::color::{CHROMA_MIN_S, CHROMA_MIN_V, HUE_TOLERANCE_DEG, VALUE_TOLERANCE};

    push_clause(query, negate, |q| {
        if hsv.s < CHROMA_MIN_S || hsv.v < CHROMA_MIN_V {
            q.push("a.color_s IS NOT NULL AND a.color_s < ");
            q.push_bind(CHROMA_MIN_S);
            q.push(" AND a.color_v IS NOT NULL AND ABS(a.color_v - ");
            q.push_bind(hsv.v);
            q.push(") <= ");
            q.push_bind(VALUE_TOLERANCE);
        } else {
            q.push("a.color_h IS NOT NULL AND a.color_s >= ");
            q.push_bind(CHROMA_MIN_S);
            q.push(" AND a.color_v >= ");
            q.push_bind(CHROMA_MIN_V);
            q.push(" AND MIN(ABS(a.color_h - ");
            q.push_bind(hsv.h);
            q.push("), 360.0 - ABS(a.color_h - ");
            q.push_bind(hsv.h);
            q.push(")) <= ");
            q.push_bind(HUE_TOLERANCE_DEG);
        }
    });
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

/// RFC3339 时间戳 → UTC `YYYY-MM-DDTHH:MM:SS`（19 位定长秒精度）。
/// 与 `substr(created_at, 1, 19)` 同形，可安全按字符串比较；非法格式直接 400。
fn normalize_rfc3339(name: &str, raw: Option<String>) -> Result<Option<String>, ApiError> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let parsed = OffsetDateTime::parse(trimmed, &Rfc3339).map_err(|_| {
        tracing::warn!(name, raw = trimmed, "修改时间必须是 RFC3339");
        ApiError::InvalidFilter
    })?;
    let utc = parsed.to_offset(UtcOffset::UTC);
    let formatted = utc.format(&Rfc3339).map_err(|_| ApiError::InvalidFilter)?;
    Ok(Some(formatted.chars().take(19).collect()))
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


/// 星级只允许 0（未评分）或 1–5；非法值直接 400，去重保序。
fn normalize_ratings(values: Option<Vec<i32>>) -> Result<Vec<i32>, ApiError> {
    let Some(values) = values else {
        return Ok(Vec::new());
    };
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for value in values {
        if !(0..=5).contains(&value) {
            tracing::warn!(rating = value, "ratings 只允许 0–5");
            return Err(ApiError::InvalidFilter);
        }
        if seen.insert(value) {
            result.push(value);
        }
    }
    Ok(result)
}

/// 形状只认 `landscape` / `portrait` / `square`；非法值静默忽略（与字段限定一致）。
fn normalize_orientations(values: Option<Vec<String>>) -> Vec<String> {
    let Some(values) = values else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for value in values {
        let normalized = value.trim().to_ascii_lowercase();
        if matches!(normalized.as_str(), "landscape" | "portrait" | "square")
            && seen.insert(normalized.clone())
        {
            result.push(normalized);
        }
    }
    result
}

/// 可被「排除」开关取反的筛选字段；未知字段名忽略。
const EXCLUDABLE_FIELDS: &[&str] = &[
    "extensions",
    "tags",
    "ratings",
    "orientations",
    "width",
    "height",
    "long_edge",
    "duration",
    "size",
    "modified",
    "status",
    "source",
    "color",
];

fn normalize_exclude(values: Option<Vec<String>>) -> HashSet<String> {
    values
        .unwrap_or_default()
        .into_iter()
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| EXCLUDABLE_FIELDS.contains(&value.as_str()))
        .collect()
}

/// 把一段条件包进括号；`negate` 为真时整体取反（`AND NOT (...)`）。
/// 只用于可排除字段：闭包里写的是不带前导 `AND` 的 SQL 片段。
fn push_clause(
    query: &mut QueryBuilder<'_, Sqlite>,
    negate: bool,
    build: impl FnOnce(&mut QueryBuilder<'_, Sqlite>),
) {
    query.push(if negate { " AND NOT (" } else { " AND (" });
    build(query);
    query.push(")");
}

/// 给区间条件加正/反括号：`min` / `max` 都为空时不输出任何条件。
macro_rules! push_range {
    ($query:expr, $negate:expr, $column:expr, $min:expr, $max:expr) => {{
        let min = $min;
        let max = $max;
        if min.is_some() || max.is_some() {
            push_clause($query, $negate, |q| {
                let mut first = true;
                if let Some(value) = min {
                    q.push(concat!($column, " >= "));
                    q.push_bind(value);
                    first = false;
                }
                if let Some(value) = max {
                    if !first {
                        q.push(" AND ");
                    }
                    q.push(concat!($column, " <= "));
                    q.push_bind(value);
                }
            });
        }
    }};
}

/// 把筛选条件写进 `WHERE`。`items` 与 `COUNT(*)` 都调用它，保证两边的条件永远一致。
fn push_where(query: &mut QueryBuilder<'_, Sqlite>, filter: &SearchFilter) {
    // 与列表共用一个可见性口径：剪藏正文里的内联附件不出现在搜索结果里（迭代 26）。
    query.push(format!(" WHERE {}", super::db::VISIBLE_FILTER));

    if let Some(fts) = &filter.fts {
        // MATCH 的右值是绑定参数，查询串已在 sanitize 阶段净化。
        query.push(" AND a.id IN (SELECT asset_id FROM assets_fts WHERE assets_fts MATCH ");
        query.push_bind(fts.clone());
        query.push(")");
    }

    push_asset_metadata_filters(query, filter);
}

/// 素材元数据筛选（标签 / 扩展名 / 虚拟夹 / 路径…），不含 FTS。
///
/// 调用方需已 `JOIN assets a`；字幕句命中与素材列表共用这段，保证口径一致。
pub(crate) fn push_asset_metadata_filters(
    query: &mut QueryBuilder<'_, Sqlite>,
    filter: &SearchFilter,
) {
    // 字幕 JOIN 只写了 `deleted_at IS NULL`；这里补上附件隐藏口径。
    query.push(" AND a.attachment_of IS NULL");

    // 标签是 AND 语义：每个标签一段子查询，不能合并成 IN (?, ?)。
    // 排除时每个标签单独 NOT IN：排除含任一选中标签的素材。
    if !filter.tags.is_empty() {
        let membership = if filter.exclude.contains("tags") {
            " NOT IN "
        } else {
            " IN "
        };
        for tag in &filter.tags {
            query.push(" AND a.id");
            query.push(membership);
            query.push(
                "(SELECT at.asset_id FROM asset_tags at \
                 JOIN tags t ON t.id = at.tag_id WHERE t.name = ",
            );
            query.push_bind(tag.clone());
            query.push(")");
        }
    }

    // 未分类 = 无标签 + 无虚拟文件夹 + 不在任何真实文件夹（watch_roots）下。
    // 用 NOT EXISTS 而不是 LEFT JOIN + IS NULL：后者在多条件叠加时容易写错关联条件。
    // 与 tags / virtual_folder_id 同时传时结果为空；path_prefix 只是额外的路径限制。
    if filter.unclassified {
        query.push(" AND NOT EXISTS (SELECT 1 FROM asset_tags at WHERE at.asset_id = a.id)");
        query.push(
            " AND NOT EXISTS (SELECT 1 FROM asset_folder_members afm WHERE afm.asset_id = a.id)",
        );
        for prefix in &filter.physical_root_prefixes {
            query.push(" AND a.file_path NOT LIKE ");
            query.push_bind(prefix.clone());
            query.push(" ESCAPE '\\'");
        }
    }

    if !filter.extensions.is_empty() {
        let negate = filter.exclude.contains("extensions");
        push_clause(query, negate, |q| {
            // COALESCE 让无扩展名的素材参与取反：排除 png 时不会被 NULL 吞掉。
            q.push("COALESCE(a.extension, '') IN (");
            let mut separated = q.separated(", ");
            for extension in &filter.extensions {
                separated.push_bind(extension.clone());
            }
            separated.push_unseparated(")");
        });
    }

    if !filter.ratings.is_empty() {
        let negate = filter.exclude.contains("ratings");
        push_clause(query, negate, |q| {
            // 0 统一代表未评分（rating IS NULL）。
            q.push("COALESCE(a.rating, 0) IN (");
            let mut separated = q.separated(", ");
            for rating in &filter.ratings {
                separated.push_bind(*rating);
            }
            separated.push_unseparated(")");
        });
    }

    if !filter.orientations.is_empty() {
        let negate = filter.exclude.contains("orientations");
        push_clause(query, negate, |q| {
            let mut first = true;
            for orientation in &filter.orientations {
                let condition = match orientation.as_str() {
                    "landscape" => "a.width > a.height",
                    "portrait" => "a.height > a.width",
                    "square" => "a.width = a.height",
                    _ => continue,
                };
                if !first {
                    q.push(" OR ");
                }
                first = false;
                q.push(condition);
            }
        });
    }

    push_range!(
        query,
        filter.exclude.contains("width"),
        "a.width",
        filter.min_width,
        filter.max_width
    );
    push_range!(
        query,
        filter.exclude.contains("height"),
        "a.height",
        filter.min_height,
        filter.max_height
    );
    push_range!(
        query,
        filter.exclude.contains("long_edge"),
        "MAX(a.width, a.height)",
        filter.min_long_edge,
        filter.max_long_edge
    );
    push_range!(
        query,
        filter.exclude.contains("duration"),
        "a.duration_ms",
        filter.min_duration_ms,
        filter.max_duration_ms
    );
    push_range!(
        query,
        filter.exclude.contains("size"),
        "a.file_size",
        filter.min_file_size,
        filter.max_file_size
    );
    // 老素材 / 链接 / 摘录没有文件系统 mtime，回落 created_at，保证筛选仍有意义。
    // 统一截到秒精度再比：两条时间写库时可能带不同位数的小数秒，直接字符串比较会错位。
    push_range!(
        query,
        filter.exclude.contains("modified"),
        "substr(COALESCE(a.file_modified_at, a.created_at), 1, 19)",
        filter.modified_after.clone(),
        filter.modified_before.clone()
    );
    if let Some(value) = filter.usage_status {
        push_clause(query, filter.exclude.contains("status"), |q| {
            q.push("a.usage_status = ");
            q.push_bind(value);
        });
    }
    if let Some(value) = &filter.platform_source {
        push_clause(query, filter.exclude.contains("source"), |q| {
            q.push("COALESCE(a.platform_source, '') = ");
            q.push_bind(value.clone());
        });
    }
    if let Some(hsv) = &filter.color_hsv {
        push_color_similarity(query, hsv, filter.exclude.contains("color"));
    }

    if let Some(prefix) = &filter.path_prefix {
        let escaped = escape_like_literal(prefix);
        query.push(" AND a.file_path LIKE ");
        query.push_bind(format!("{escaped}%"));
        query.push(" ESCAPE '\\'");
        if !filter.include_subfolders {
            // 前缀已带尾部分隔符；再出现一层分隔符即视为子目录内文件。
            let sep_escaped = escape_like_literal(&path_separator(prefix).to_string());
            query.push(" AND a.file_path NOT LIKE ");
            query.push_bind(format!("{escaped}%{sep_escaped}%"));
            query.push(" ESCAPE '\\'");
        }
    }

    if let Some(folder_id) = &filter.virtual_folder_id {
        query.push(" AND a.id IN (SELECT asset_id FROM asset_folder_members WHERE folder_id = ");
        query.push_bind(folder_id.clone());
        query.push(")");
    }
}

/// 空串 → 不加条件；否则 `normalize_for_db` + 尾部分隔符，避免 `/foo` 命中 `/foobar`。
fn prepare_path_prefix(raw: &str) -> Result<Option<String>, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let normalized = path_utils::normalize_for_db(Path::new(trimmed));
    if normalized.is_empty() {
        tracing::warn!(raw, "path_prefix 规范化后为空");
        return Err(ApiError::InvalidFilter);
    }
    Ok(Some(with_trailing_separator(&normalized)))
}

fn with_trailing_separator(path: &str) -> String {
    if path.ends_with('\\') || path.ends_with('/') {
        return path.to_string();
    }
    format!("{path}{}", path_separator(path))
}

fn path_separator(path: &str) -> char {
    if path.contains('\\') { '\\' } else { '/' }
}

/// LIKE 字面量转义：路径里偶发的 `%` `_` `\` 不能当通配符。
fn escape_like_literal(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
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
    execute_search_with_engines(db, request, None, None).await
}

/// 带推理服务的搜索入口：`clip` 供图像/跨模态语义，`text` 供描述向量语义（D-059）。
///
/// 两个引擎按 `filter.engine` 二选一，互不融合；未选中的那个可以是 `None`。
pub async fn execute_search_with_engines(
    db: &Db,
    request: SearchRequest,
    clip: Option<Arc<ClipService>>,
    text: Option<Arc<TextEmbedService>>,
) -> Result<AssetListResponse, ApiError> {
    let filter = prepare_filter(db, request).await?;
    if filter.is_semantic() {
        if filter.prefers_fts_fallback() {
            // 文件名优先：FTS 有命中就直接返回，不调语义模型。
            let (rows, total) = run_search(db, &filter).await?;
            if total > 0 {
                let items = super::dto::load_asset_dtos(db, &rows).await?;
                return Ok(AssetListResponse {
                    items,
                    total,
                    page: filter.page,
                    page_size: filter.page_size,
                });
            }
            // 零命中才兜底语义；模型没就绪时保持空结果，而不是整页报错。
            return match execute_semantic_search(db, &filter, clip, text).await {
                Ok(response) => Ok(response),
                Err(ApiError::ModelNotReady) => Ok(AssetListResponse {
                    items: Vec::new(),
                    total: 0,
                    page: filter.page,
                    page_size: filter.page_size,
                }),
                Err(error) => Err(error),
            };
        }
        return execute_semantic_search(db, &filter, clip, text).await;
    }

    let (rows, total) = run_search(db, &filter).await?;
    let items = super::dto::load_asset_dtos(db, &rows).await?;

    Ok(AssetListResponse {
        items,
        total,
        page: filter.page,
        page_size: filter.page_size,
    })
}

async fn execute_semantic_search(
    db: &Db,
    filter: &SearchFilter,
    clip: Option<Arc<ClipService>>,
    text: Option<Arc<TextEmbedService>>,
) -> Result<AssetListResponse, ApiError> {
    // 语义兜底的前置条件是「FTS 零命中」；若排序候选集仍带 filter.fts 的 MATCH，
    // 就会用同一个零命中条件再筛一遍，结果恒为空。这里复制一份并清掉 fts，
    // 其它结构化筛选（标签/扩展名/时间/路径等）原样保留。
    let mut semantic_filter = filter.clone();
    semantic_filter.fts = None;
    let ranked = semantic_rank(db, &semantic_filter, clip, text).await?;
    let total = ranked.len() as i64;
    let start = filter.offset().max(0) as usize;
    let end = (start + filter.page_size as usize).min(ranked.len());
    let page: &[(String, f32)] = if start >= ranked.len() {
        &[]
    } else {
        &ranked[start..end]
    };
    let page_ids: Vec<String> = page.iter().map(|(id, _)| id.clone()).collect();

    let rows = if page_ids.is_empty() {
        Vec::new()
    } else {
        load_assets_by_ids_ordered(db, &page_ids).await?
    };
    let mut items = super::dto::load_asset_dtos(db, &rows).await?;
    // 分数只在语义分支存在；按 id 回填，顺序以 `ranked` 为准（DTO 顺序来自 IN 查询）。
    attach_scores(&mut items, page);

    Ok(AssetListResponse {
        items,
        total,
        page: filter.page,
        page_size: filter.page_size,
    })
}

/// 把「id → 相似度」贴到本页 DTO 上；找不到对应行的 id 保持 `None`（理论上不会发生）。
fn attach_scores(items: &mut [hdm_api_contract::AssetDTO], page: &[(String, f32)]) {
    let scores: HashMap<&str, f32> = page
        .iter()
        .map(|(id, score)| (id.as_str(), *score))
        .collect();
    for item in items {
        item.score = scores.get(item.id.as_str()).copied();
    }
}

/// 按 `filter.engine` 选向量空间，算出 query 向量后与候选集整体排序。
///
/// 两个引擎的候选集相同（都来自同一套 WHERE），区别只在 `model_id` 与 query 来源：
/// `text` 只对**有描述**的素材建了向量，所以未描述素材天然不在结果里。
async fn semantic_rank(
    db: &Db,
    filter: &SearchFilter,
    clip: Option<Arc<ClipService>>,
    text: Option<Arc<TextEmbedService>>,
) -> Result<Vec<(String, f32)>, ApiError> {
    let (model_id, query_vec) = match filter.engine {
        // 字幕窗口向量（迭代 22 / D-069）：query 仍用文本模型编码，
        // 但候选集来自 `subtitle_windows`，在 `rank_by_subtitle_windows` 里单独排序。
        SemanticEngine::Subtitle => {
            let service = text.ok_or(ApiError::ModelNotReady)?;
            if !service.is_enabled() {
                return Err(ApiError::ModelNotReady);
            }
            let model_id = service
                .enabled_model_id()
                .map_err(ApiError::Internal)?
                .ok_or(ApiError::ModelNotReady)?;
            let query = filter
                .semantic_query
                .clone()
                .ok_or(ApiError::InvalidFilter)?;
            let query_vec = tokio::task::spawn_blocking(move || service.encode_query(&query))
                .await
                .map_err(|error| ApiError::Internal(anyhow::anyhow!("文本编码 panic: {error}")))?
                .map_err(|_| ApiError::ModelNotReady)?;
            (model_id, query_vec)
        }
        SemanticEngine::Text => {
            let service = text.ok_or(ApiError::ModelNotReady)?;
            if !service.is_enabled() {
                return Err(ApiError::ModelNotReady);
            }
            let model_id = service
                .enabled_model_id()
                .map_err(ApiError::Internal)?
                .ok_or(ApiError::ModelNotReady)?;
            let query = filter
                .semantic_query
                .clone()
                .ok_or(ApiError::InvalidFilter)?;
            let query_vec = tokio::task::spawn_blocking(move || service.encode_query(&query))
                .await
                .map_err(|error| ApiError::Internal(anyhow::anyhow!("文本编码 panic: {error}")))?
                .map_err(|_| ApiError::ModelNotReady)?;
            (model_id, query_vec)
        }
        SemanticEngine::Clip => {
            // CLIP 只做「以图搜图」：直接取该素材已存好的图像向量当 query。
            // 文字语义检索请改用 text / subtitle 引擎；CLIP 不再有文字塔。
            // 先校验入参（与模型是否就绪无关），文字查询直接拒绝。
            let asset_id = filter
                .similar_to_asset_id
                .as_ref()
                .ok_or(ApiError::InvalidFilter)?;
            let clip = clip.ok_or(ApiError::ModelNotReady)?;
            if !clip.is_clip_enabled() {
                return Err(ApiError::ModelNotReady);
            }
            let model_id = clip
                .enabled_model_id()
                .map_err(ApiError::Internal)?
                .ok_or(ApiError::ModelNotReady)?;
            let query_vec = super::embed::load_embedding(db, asset_id, &model_id)
                .await?
                .ok_or_else(|| {
                    ApiError::InvalidRequest("该素材尚无向量，请等待 embed 完成".into())
                })?;
            (model_id, query_vec)
        }
    };

    if filter.engine == SemanticEngine::Subtitle {
        return rank_pairs_by_window(db, filter, &model_id, &query_vec).await;
    }
    rank_in_model_space(db, filter, &model_id, query_vec).await
}

/// 字幕窗口空间的素材级排序：窗口分数按素材取 **max**（D-069 第 11 条）。
///
/// 与 `rank_in_model_space` 的区别只在候选来源：素材向量是「素材一份」，
/// 窗口向量是「一段话一份」，所以要先按素材聚合（取 max），候选集仍受同一套 `WHERE` 约束。
async fn rank_pairs_by_window(
    db: &Db,
    filter: &SearchFilter,
    model_id: &str,
    query_vec: &[f32],
) -> Result<Vec<(String, f32)>, ApiError> {
    let candidate_ids = run_search_ids(db, filter).await?.ids;
    let candidate_set: HashSet<String> = candidate_ids.into_iter().collect();

    let windows = super::subtitle::load_window_vectors(db.pool(), model_id)
        .await
        .map_err(|error| ApiError::Internal(error.into()))?;

    let mut best: std::collections::HashMap<String, f32> = std::collections::HashMap::new();
    for window in windows {
        if !candidate_set.contains(&window.asset_id) {
            continue;
        }
        let score = model_runtime::cosine_similarity(query_vec, &window.embedding);
        // 阈值同字幕级：低于噪声线的窗口不参与聚合，否则「最不像的那段」也能把素材顶上来。
        if score < super::subtitle::SEMANTIC_MIN_SCORE {
            continue;
        }
        best.entry(window.asset_id)
            .and_modify(|current| *current = current.max(score))
            .or_insert(score);
    }

    let mut ranked: Vec<(String, f32)> = best.into_iter().collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    Ok(ranked)
}

/// 在指定 `model_id` 的向量空间里对候选集排序。
async fn rank_in_model_space(
    db: &Db,
    filter: &SearchFilter,
    model_id: &str,
    query_vec: Vec<f32>,
) -> Result<Vec<(String, f32)>, ApiError> {
    let candidate_ids = run_search_ids(db, filter).await?.ids;
    let candidate_set: HashSet<&str> = candidate_ids.iter().map(String::as_str).collect();

    let all = super::embed::load_embeddings_for_model(db, model_id).await?;
    let items: Vec<(String, Vec<f32>)> = all
        .into_iter()
        .filter(|(id, _)| candidate_set.contains(id.as_str()))
        .collect();

    let exclude = filter.similar_to_asset_id.as_deref();
    Ok(super::embed::rank_by_query(
        &query_vec,
        &items,
        items.len().max(1),
        exclude,
    ))
}

/// 按给定 id 顺序取行（语义排序不能交给 SQL ORDER BY）。
async fn load_assets_by_ids_ordered(
    db: &Db,
    ids: &[String],
) -> anyhow::Result<Vec<super::models::AssetRow>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut query = QueryBuilder::new(format!(
        "SELECT {ASSET_COLUMNS} FROM assets a WHERE a.id IN ("
    ));
    {
        let mut separated = query.separated(", ");
        for id in ids {
            separated.push_bind(id.clone());
        }
    }
    query.push(")");
    let rows = query
        .build_query_as::<super::models::AssetRow>()
        .fetch_all(db.pool())
        .await?;
    let mut by_id: std::collections::HashMap<String, super::models::AssetRow> =
        rows.into_iter().map(|row| (row.id.clone(), row)).collect();
    Ok(ids.iter().filter_map(|id| by_id.remove(id)).collect())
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
    execute_search_ids_with_engines(db, request, None, None).await
}

/// 「按筛选全选」的双引擎版本，语义模式下与 `/api/search` 完全同序同集。
pub async fn execute_search_ids_with_engines(
    db: &Db,
    request: SearchRequest,
    clip: Option<Arc<ClipService>>,
    text: Option<Arc<TextEmbedService>>,
) -> Result<SearchIdsResponse, ApiError> {
    let filter = prepare_filter(db, request).await?;
    if filter.is_semantic() {
        if filter.prefers_fts_fallback() {
            // 与 `/api/search` 同序同集：文件名命中优先，零命中才兜底语义。
            let response = run_search_ids(db, &filter).await?;
            if response.total > 0 {
                return Ok(response);
            }
            let ranked = match semantic_rank(db, &filter, clip, text).await {
                Ok(ranked) => ranked,
                Err(ApiError::ModelNotReady) => {
                    return Ok(SearchIdsResponse {
                        ids: Vec::new(),
                        total: 0,
                    })
                }
                Err(error) => return Err(error),
            };
            let ids: Vec<String> = ranked.into_iter().map(|(id, _)| id).collect();
            let total = ids.len() as i64;
            return Ok(SearchIdsResponse { ids, total });
        }
        let ranked = semantic_rank(db, &filter, clip, text).await?;
        let ids: Vec<String> = ranked.into_iter().map(|(id, _)| id).collect();
        let total = ids.len() as i64;
        return Ok(SearchIdsResponse { ids, total });
    }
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
        "INSERT INTO assets_fts
             (asset_id, file_name, file_path, tags_text, transcript, description, content)
         SELECT a.id, a.file_name, a.file_path,
                COALESCE((SELECT GROUP_CONCAT(t.name, ' ')
                          FROM asset_tags at JOIN tags t ON t.id = at.tag_id
                          WHERE at.asset_id = a.id), ''),
                '',
                COALESCE(a.description, ''),
                COALESCE(a.content, '')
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
            "INSERT INTO assets_fts
                 (asset_id, file_name, file_path, tags_text, transcript, description, content)
             SELECT a.id, a.file_name, a.file_path,
                    COALESCE((SELECT GROUP_CONCAT(t.name, ' ')
                              FROM asset_tags at JOIN tags t ON t.id = at.tag_id
                              WHERE at.asset_id = a.id), ''),
                    '',
                    COALESCE(a.description, ''),
                    COALESCE(a.content, '')
             FROM assets a
             WHERE a.deleted_at IS NULL",
        )
        .execute(&pool)
        .await?;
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
        insert_asset_with_path(
            db,
            name,
            &format!("C:/media/{name}"),
            extension,
            width,
            file_size,
            duration_ms,
        )
        .await
    }

    async fn insert_asset_with_path(
        db: &Db,
        name: &str,
        file_path: &str,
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
        .bind(path_utils::normalize_for_db(Path::new(file_path)))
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

    async fn insert_watch_root(db: &Db, path: &str) {
        sqlx::query(
            "INSERT INTO watch_roots (id, path, recursive, created_at) VALUES (?, ?, 1, ?)",
        )
        .bind(Uuid::now_v7().to_string())
        .bind(path)
        .bind(now_rfc3339())
        .execute(db.pool())
        .await
        .unwrap();
    }

    async fn insert_virtual_folder(db: &Db, name: &str) -> String {
        // 走正式 API，写入 virtual_folder_tree 的扁平 nodes[]。
        let folder = crate::assets::virtual_folder::create_folder(
            db,
            hdm_api_contract::CreateVirtualFolderRequest {
                name: name.into(),
                parent_id: None,
            },
        )
        .await
        .unwrap();
        folder.id
    }

    async fn join_virtual_folder(db: &Db, asset_id: &str, folder_id: &str) {
        sqlx::query("INSERT INTO asset_folder_members (asset_id, folder_id) VALUES (?, ?)")
            .bind(asset_id)
            .bind(folder_id)
            .execute(db.pool())
            .await
            .unwrap();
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
    async fn modified_date_filter_uses_mtime_with_created_at_fallback() {
        let fx = fixture().await;
        let old = insert_asset(&fx.db, "old.png", "png", 100, 10, None).await;
        let recent = insert_asset(&fx.db, "recent.png", "png", 100, 10, None).await;
        // fallback 不写 file_modified_at：查询端应回落 created_at（fixture 里是当前时间）。
        insert_asset(&fx.db, "fallback.png", "png", 100, 10, None).await;

        for (id, mtime, created) in [
            (&old, "2024-01-01T00:00:00Z", "2024-01-01T00:00:00Z"),
            (&recent, "2025-06-01T00:00:00.500Z", "2024-01-01T00:00:00Z"),
        ] {
            sqlx::query(
                "UPDATE assets SET file_modified_at = ?, created_at = ?, updated_at = ? WHERE id = ?",
            )
            .bind(mtime)
            .bind(created)
            .bind(created)
            .bind(id)
            .execute(fx.db.pool())
            .await
            .unwrap();
        }

        let after = search(
            &fx.db,
            r#"{"modified_after":"2025-01-01T00:00:00Z","sort":"file_name","order":"asc"}"#,
        )
        .await;
        assert_eq!(names(&after), vec!["fallback.png", "recent.png"]);

        // 同一秒内带小数秒的 mtime 不能被边界截断漏掉；fallback 的 created_at 是当前时间也在范围内。
        let same_second = search(
            &fx.db,
            r#"{"modified_after":"2025-06-01T00:00:00Z","sort":"file_name","order":"asc"}"#,
        )
        .await;
        assert_eq!(names(&same_second), vec!["fallback.png", "recent.png"]);

        let before = search(
            &fx.db,
            r#"{"modified_before":"2025-05-31T23:59:59Z"}"#,
        )
        .await;
        assert_eq!(names(&before), vec!["old.png"]);

        let bad: SearchRequest =
            serde_json::from_str(r#"{"modified_after":"not-a-date"}"#).unwrap();
        assert!(matches!(
            execute_search(&fx.db, bad).await,
            Err(ApiError::InvalidFilter)
        ));

        let inverted: SearchRequest = serde_json::from_str(
            r#"{"modified_after":"2025-02-01T00:00:00Z","modified_before":"2025-01-01T00:00:00Z"}"#,
        )
        .unwrap();
        assert!(matches!(
            execute_search(&fx.db, inverted).await,
            Err(ApiError::InvalidFilter)
        ));
    }

    /// 丰富筛选：评分（含未评分）、形状、高度、长边，以及各字段的「排除」语义。
    #[tokio::test]
    async fn advanced_filters_cover_rating_shape_size_and_exclude() {
        let fx = fixture().await;
        let wide = insert_asset(&fx.db, "wide.png", "png", 1000, 10, None).await;
        let tall = insert_asset(&fx.db, "tall.png", "png", 500, 10, None).await;
        let square = insert_asset(&fx.db, "square.jpg", "jpg", 500, 10, None).await;
        for (id, height, rating) in [(&wide, 500, Some(3)), (&tall, 1000, Some(5))] {
            sqlx::query("UPDATE assets SET height = ?, rating = ? WHERE id = ?")
                .bind(height)
                .bind(rating)
                .bind(id)
                .execute(fx.db.pool())
                .await
                .unwrap();
        }
        sqlx::query("UPDATE assets SET height = 500, rating = NULL WHERE id = ?")
            .bind(&square)
            .execute(fx.db.pool())
            .await
            .unwrap();

        // 评分：精确多选 + 未评分（0）。
        assert_eq!(
            names(&search(&fx.db, r#"{"ratings":[3]}"#).await),
            vec!["wide.png"]
        );
        assert_eq!(
            names(&search(&fx.db, r#"{"ratings":[0]}"#).await),
            vec!["square.jpg"]
        );
        assert_eq!(
            names(
                &search(
                    &fx.db,
                    r#"{"ratings":[3,5],"sort":"file_name","order":"asc"}"#
                )
                .await
            ),
            vec!["tall.png", "wide.png"]
        );

        // 排除评分 3：未评分的方图保留（COALESCE 0 不在排除集合里）。
        let excluded_rating = search(
            &fx.db,
            r#"{"ratings":[3],"exclude":["ratings"],"sort":"file_name","order":"asc"}"#,
        )
        .await;
        assert_eq!(names(&excluded_rating), vec!["square.jpg", "tall.png"]);

        // 形状：横 / 竖 / 方。
        assert_eq!(
            names(&search(&fx.db, r#"{"orientations":["landscape"]}"#).await),
            vec!["wide.png"]
        );
        assert_eq!(
            names(&search(&fx.db, r#"{"orientations":["portrait"]}"#).await),
            vec!["tall.png"]
        );
        assert_eq!(
            names(&search(&fx.db, r#"{"orientations":["square"]}"#).await),
            vec!["square.jpg"]
        );

        // 高度区间。
        assert_eq!(
            names(&search(&fx.db, r#"{"min_height":800}"#).await),
            vec!["tall.png"]
        );

        // 长边：wide/tall 都是 1000，square 是 500。
        assert_eq!(
            names(
                &search(
                    &fx.db,
                    r#"{"min_long_edge":800,"sort":"file_name","order":"asc"}"#
                )
                .await
            ),
            vec!["tall.png", "wide.png"]
        );
        assert_eq!(
            names(&search(&fx.db, r#"{"max_long_edge":600}"#).await),
            vec!["square.jpg"]
        );

        // 排除扩展名 png：只剩 jpg。
        assert_eq!(
            names(
                &search(
                    &fx.db,
                    r#"{"extensions":["png"],"exclude":["extensions"]}"#
                )
                .await
            ),
            vec!["square.jpg"]
        );

        // 标签排除：排除含选中标签的素材。
        let tag = insert_tag(&fx.db, "精选").await;
        attach(&fx.db, &wide, &tag).await;
        attach(&fx.db, &square, &tag).await;
        assert_eq!(
            names(&search(&fx.db, r#"{"tags":["精选"],"exclude":["tags"]}"#).await),
            vec!["tall.png"]
        );

        // 非法评分直接 400。
        let bad: SearchRequest = serde_json::from_str(r#"{"ratings":[9]}"#).unwrap();
        assert!(matches!(
            execute_search(&fx.db, bad).await,
            Err(ApiError::InvalidFilter)
        ));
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

    /// 字段限定只匹配对应 FTS 列：同一关键词分别只出现在文件名 / 描述 / 标签时，
    /// name/description/tags 各只命中一条；`all`（含缺省与非法值）三条全命中。
    #[tokio::test]
    async fn search_field_limits_to_selected_column() {
        let fx = fixture().await;
        // 同一关键词「美食」分别只落在一个列里。
        insert_asset(&fx.db, "美食之路.png", "png", 100, 10, None).await;
        let by_desc = insert_asset(&fx.db, "note.png", "png", 100, 10, None).await;
        let by_tag = insert_asset(&fx.db, "misc.png", "png", 100, 10, None).await;

        sqlx::query("UPDATE assets SET description = '美食 配方' WHERE id = ?")
            .bind(&by_desc)
            .execute(fx.db.pool())
            .await
            .unwrap();
        reindex_asset(&fx.db, &by_desc).await.unwrap();

        let food = insert_tag(&fx.db, "美食").await;
        attach(&fx.db, &by_tag, &food).await;

        let by_name = search(&fx.db, r#"{"query":"美食","search_field":"name"}"#).await;
        assert_eq!(names(&by_name), vec!["美食之路.png"]);

        let by_description = search(
            &fx.db,
            r#"{"query":"美食","search_field":"description"}"#,
        )
        .await;
        assert_eq!(names(&by_description), vec!["note.png"]);

        let by_name_or_desc = search(
            &fx.db,
            r#"{"query":"美食","search_field":"name_description","sort":"file_name","order":"asc"}"#,
        )
        .await;
        assert_eq!(
            names(&by_name_or_desc),
            vec!["note.png", "美食之路.png"],
            "智能搜索字段应命中文件名或描述，不含仅标签命中"
        );

        let by_tags = search(&fx.db, r#"{"query":"美食","search_field":"tags"}"#).await;
        assert_eq!(names(&by_tags), vec!["misc.png"]);

        // 缺省 / 显式 all / 非法值都等价全列匹配。
        for json in [
            r#"{"query":"美食"}"#,
            r#"{"query":"美食","search_field":"all"}"#,
            r#"{"query":"美食","search_field":"bogus"}"#,
        ] {
            assert_eq!(search(&fx.db, json).await.total, 3, "应全列命中: {json}");
        }
    }

    #[tokio::test]
    async fn color_similarity_matches_nearby_hues() {
        let fx = fixture().await;
        let red = insert_asset(&fx.db, "red.png", "png", 100, 10, None).await;
        let near = insert_asset(&fx.db, "near-red.png", "png", 100, 10, None).await;
        let blue = insert_asset(&fx.db, "blue.png", "png", 100, 10, None).await;

        for (id, hex) in [
            (&red, "#ff0000"),
            (&near, "#e53935"),
            (&blue, "#1e88e5"),
        ] {
            let hsv = super::super::color::hex_to_hsv(hex).unwrap();
            sqlx::query(
                "UPDATE assets SET color_dominant = ?, color_h = ?, color_s = ?, color_v = ? WHERE id = ?",
            )
            .bind(hex)
            .bind(hsv.h)
            .bind(hsv.s)
            .bind(hsv.v)
            .bind(id)
            .execute(fx.db.pool())
            .await
            .unwrap();
        }

        let hit = search(
            &fx.db,
            r##"{"color_dominant":"#FF0000","sort":"file_name","order":"asc"}"##,
        )
        .await;
        assert_eq!(names(&hit), vec!["near-red.png", "red.png"]);

        let only_blue = search(&fx.db, r##"{"color_dominant":"#1e88e5"}"##).await;
        assert_eq!(names(&only_blue), vec!["blue.png"]);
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
    async fn unclassified_excludes_tagged_virtual_and_physical_folder_assets() {
        let fx = fixture().await;
        // 真实文件夹：watch_roots 根及其子目录都不算未分类。
        insert_watch_root(&fx.db, "C:/media").await;
        insert_asset_with_path(
            &fx.db,
            "in-root.png",
            "C:/media/in-root.png",
            "png",
            100,
            10,
            None,
        )
        .await;
        insert_asset_with_path(
            &fx.db,
            "nested.png",
            "C:/media/sub/nested.png",
            "png",
            100,
            10,
            None,
        )
        .await;
        // 边界：前缀相似但不是同一目录，仍应算未分类。
        insert_asset_with_path(
            &fx.db,
            "similar-prefix.png",
            "C:/media-other/similar-prefix.png",
            "png",
            100,
            10,
            None,
        )
        .await;

        // 虚拟文件夹归属。
        let folder = insert_virtual_folder(&fx.db, "参考资料").await;
        let in_virtual = insert_asset_with_path(
            &fx.db,
            "in-virtual.png",
            "D:/loose/in-virtual.png",
            "png",
            100,
            10,
            None,
        )
        .await;
        join_virtual_folder(&fx.db, &in_virtual, &folder).await;

        // 标签归属。
        let tagged = insert_asset_with_path(
            &fx.db,
            "tagged.png",
            "D:/loose/tagged.png",
            "png",
            100,
            10,
            None,
        )
        .await;
        let food = insert_tag(&fx.db, "美食").await;
        attach(&fx.db, &tagged, &food).await;

        // 三者都没有，才是未分类。
        insert_asset_with_path(
            &fx.db,
            "clean.png",
            "D:/loose/clean.png",
            "png",
            100,
            10,
            None,
        )
        .await;

        let response = search(
            &fx.db,
            r#"{"unclassified":true,"sort":"file_name","order":"asc"}"#,
        )
        .await;
        assert_eq!(names(&response), vec!["clean.png", "similar-prefix.png"]);
        assert_eq!(response.total, 2);

        // 旧字段名别名也按新语义工作。
        let response = search(&fx.db, r#"{"unclassified":true}"#).await;
        assert_eq!(response.total, 2);

        // 缺省 / false 不生效；与 tags / virtual_folder_id 互斥，path_prefix 可叠加。
        assert_eq!(search(&fx.db, "{}").await.total, 6);
        assert_eq!(search(&fx.db, r#"{"unclassified":false}"#).await.total, 6);
        assert_eq!(
            search(&fx.db, r#"{"unclassified":true,"tags":["美食"]}"#)
                .await
                .total,
            0
        );
        assert_eq!(
            search(
                &fx.db,
                &format!(r#"{{"unclassified":true,"virtual_folder_id":"{folder}"}}"#),
            )
            .await
            .total,
            0
        );
        assert_eq!(
            search(&fx.db, r#"{"unclassified":true,"path_prefix":"D:/loose"}"#)
                .await
                .total,
            1
        );

        // ids 与 search 共用 WHERE，全选数量必须一致。
        let request: SearchRequest = serde_json::from_str(r#"{"unclassified":true}"#).unwrap();
        let ids = execute_search_ids(&fx.db, request).await.unwrap();
        assert_eq!(ids.total, 2);
        let mut actual = ids.ids.clone();
        actual.sort();
        let mut expected = vec![
            response_file_id(&fx.db, "similar-prefix.png").await,
            response_file_id(&fx.db, "clean.png").await,
        ];
        expected.sort();
        assert_eq!(actual, expected);
    }

    async fn response_file_id(db: &Db, name: &str) -> String {
        sqlx::query_scalar::<_, String>("SELECT id FROM assets WHERE file_name = ?")
            .bind(name)
            .fetch_one(db.pool())
            .await
            .unwrap()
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

    async fn insert_asset_at(db: &Db, file_path: &str, name: &str) -> String {
        let id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        let normalized = path_utils::normalize_for_db(Path::new(file_path));
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, width,
                                 usage_status, created_at, updated_at)
             VALUES (?, ?, ?, 'png', 10, 100, 0, ?, ?)",
        )
        .bind(&id)
        .bind(&normalized)
        .bind(name)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        reindex_asset(db, &id).await.unwrap();
        id
    }

    #[tokio::test]
    async fn path_prefix_matches_and_excludes_sibling() {
        let fx = fixture().await;
        insert_asset_at(&fx.db, "C:/media/travel/a.png", "a.png").await;
        insert_asset_at(&fx.db, "C:/media/travel/japan/b.png", "b.png").await;
        insert_asset_at(&fx.db, "C:/media/travel_backup/c.png", "c.png").await;

        let response = search(&fx.db, r#"{"path_prefix":"C:/media/travel"}"#).await;
        let mut got = names(&response);
        got.sort();
        assert_eq!(got, vec!["a.png", "b.png"]);
        assert_eq!(response.total, 2);

        let shallow = search(
            &fx.db,
            r#"{"path_prefix":"C:/media/travel","include_subfolders":false}"#,
        )
        .await;
        assert_eq!(names(&shallow), vec!["a.png"]);
        assert_eq!(shallow.total, 1);
    }

    #[tokio::test]
    async fn path_prefix_respects_soft_delete_and_ids() {
        let fx = fixture().await;
        let alive = insert_asset_at(&fx.db, "C:/media/box/alive.png", "alive.png").await;
        let gone = insert_asset_at(&fx.db, "C:/media/box/gone.png", "gone.png").await;
        sqlx::query("UPDATE assets SET deleted_at = ? WHERE id = ?")
            .bind(now_rfc3339())
            .bind(&gone)
            .execute(fx.db.pool())
            .await
            .unwrap();
        remove_from_fts_in(fx.db.pool(), &gone).await.unwrap();

        let response = search(&fx.db, r#"{"path_prefix":"C:/media/box"}"#).await;
        assert_eq!(response.total, 1);
        assert_eq!(response.items[0].id, alive);

        let ids = execute_search_ids(
            &fx.db,
            serde_json::from_str(r#"{"path_prefix":"C:/media/box"}"#).unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(ids.total, 1);
        assert_eq!(ids.ids, vec![alive]);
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
    async fn reindex_all_rebuilds_index_without_duplicates() {
        let fx = fixture().await;
        // 绕过 insert_asset 直接写库，验证全量重建能索引存量素材。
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

        reindex_all(&fx.db).await.unwrap();
        assert_eq!(search(&fx.db, r#"{"query":"legacy"}"#).await.total, 1);

        // 再重建一次不产生重复行。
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
    fn semantic_engine_defaults_to_text_and_falls_back() {
        // 缺省 text（CLIP 已退出文字检索）
        let filter = SearchFilter::from_request(SearchRequest::default()).unwrap();
        assert_eq!(filter.engine, SemanticEngine::Text);

        // 显式 subtitle 仍可用
        let request: SearchRequest =
            serde_json::from_str(r#"{"semantic_query":"女","semantic_engine":"subtitle"}"#)
                .unwrap();
        assert_eq!(
            SearchFilter::from_request(request).unwrap().engine,
            SemanticEngine::Subtitle
        );

        // 非法值回落 text，不报 400
        let request: SearchRequest =
            serde_json::from_str(r#"{"semantic_query":"女","semantic_engine":"bge"}"#).unwrap();
        assert_eq!(
            SearchFilter::from_request(request).unwrap().engine,
            SemanticEngine::Text
        );
    }

    #[tokio::test]
    async fn clip_engine_with_text_query_is_invalid() {
        // CLIP 只支持以图搜图，文字查询必须走 text / subtitle。
        let fx = fixture().await;
        let request: SearchRequest =
            serde_json::from_str(r#"{"semantic_query":"女","semantic_engine":"clip"}"#).unwrap();
        assert!(matches!(
            execute_search_with_engines(&fx.db, request, None, None).await,
            Err(ApiError::InvalidFilter)
        ));
    }

    #[test]
    fn similar_to_asset_always_uses_clip() {
        // 文本模型没有图像塔：即便前端传了 text，也强制回 clip。
        let request: SearchRequest =
            serde_json::from_str(r#"{"similar_to_asset_id":"abc","semantic_engine":"text"}"#)
                .unwrap();
        let filter = SearchFilter::from_request(request).unwrap();
        assert_eq!(filter.engine, SemanticEngine::Clip);
    }

    #[tokio::test]
    async fn text_engine_without_model_is_not_ready() {
        let fx = fixture().await;
        let request: SearchRequest =
            serde_json::from_str(r#"{"semantic_query":"女","semantic_engine":"text"}"#).unwrap();

        // 没注入服务（等价于进程里没有文本模型入口）
        assert!(matches!(
            execute_search_with_engines(&fx.db, request.clone(), None, None).await,
            Err(ApiError::ModelNotReady)
        ));

        // 注入了服务但模型未启用，同样是 MODEL_NOT_READY，而不是 500
        let models = std::sync::Arc::new(
            model_runtime::ModelManager::open(fx._dir.path().join("models")).unwrap(),
        );
        let text = std::sync::Arc::new(super::super::text_embed::TextEmbedService::new(models));
        assert!(matches!(
            execute_search_with_engines(&fx.db, request, None, Some(text)).await,
            Err(ApiError::ModelNotReady)
        ));
    }

    #[tokio::test]
    async fn semantic_fallback_candidates_ignore_fts() {
        // 回归：智能搜索「FTS 零命中 → 语义兜底」时，候选集不能带着同一个
        // FTS MATCH 条件，否则用零命中条件再筛一遍，结果恒为空（死锁）。
        let fx = fixture().await;
        insert_asset(&fx.db, "cat.png", "png", 100, 10, None).await;
        insert_asset(&fx.db, "dog.png", "png", 100, 10, None).await;

        let request: SearchRequest = serde_json::from_str(
            r#"{"query":"不存在的词","semantic_query":"不存在的词","semantic_fallback":true}"#,
        )
        .unwrap();
        let filter = SearchFilter::from_request(request).unwrap();
        assert!(filter.fts.is_some(), "fallback 模式保留 FTS 供第一步使用");

        // 模拟 execute_semantic_search 里的处理：清掉 fts 再取候选集。
        let mut semantic_filter = filter.clone();
        semantic_filter.fts = None;
        let ids = run_search_ids(&fx.db, &semantic_filter).await.unwrap().ids;
        assert_eq!(ids.len(), 2, "清掉 fts 后候选集应回到全部素材");

        // 对照：带 fts 的候选集确实为空，证明这是死锁根因。
        let empty = run_search_ids(&fx.db, &filter).await.unwrap().ids;
        assert!(empty.is_empty());
    }

    #[tokio::test]
    async fn text_engine_only_returns_described_assets() {
        let fx = fixture().await;
        let described = insert_asset(&fx.db, "a.png", "png", 100, 10, None).await;
        let bare = insert_asset(&fx.db, "b.png", "png", 100, 10, None).await;
        // 只有 described 有向量行：模拟「写了描述才有 embed_text」。
        super::super::embed::upsert_embedding(&fx.db, &described, "bge", 2, &[1.0, 0.0])
            .await
            .unwrap();

        let candidate_ids = run_search_ids(
            &fx.db,
            &SearchFilter::from_request(SearchRequest::default()).unwrap(),
        )
        .await
        .unwrap()
        .ids;
        assert_eq!(candidate_ids.len(), 2, "候选集是全部未删除素材");

        let model_rows = super::super::embed::load_embeddings_for_model(&fx.db, "bge")
            .await
            .unwrap();
        assert_eq!(model_rows.len(), 1);
        assert_eq!(model_rows[0].0, described);
        assert!(!model_rows.iter().any(|(id, _)| id == &bare));

        // 空向量空间（模型未建任何向量）时不应报错，只是 total=0。
        let empty = super::super::embed::load_embeddings_for_model(&fx.db, "other")
            .await
            .unwrap();
        assert!(empty.is_empty());
    }

    /// 分数只贴在语义分支的 DTO 上，且按 id 对应、不因 IN 查询的行序错位。
    #[tokio::test]
    async fn semantic_scores_are_attached_by_id() {
        use super::super::dto;

        let fx = fixture().await;
        let first = insert_asset(&fx.db, "portrait.png", "png", 100, 10, None).await;
        let second = insert_asset(&fx.db, "city.png", "png", 100, 10, None).await;

        // 模拟语义页：第二名的分数高于第一行（故意反转行序验证按 id 对齐）
        let rows = load_assets_by_ids_ordered(&fx.db, &[first.clone(), second.clone()])
            .await
            .unwrap();
        let mut items = dto::load_asset_dtos(&fx.db, &rows).await.unwrap();
        attach_scores(&mut items, &[(second.clone(), 0.91), (first.clone(), 0.42)]);

        assert_eq!(items[0].file_name, "portrait.png");
        assert_eq!(items[0].score, Some(0.42));
        assert_eq!(items[1].score, Some(0.91));

        // 关键词 / 普通列表不带分数
        let plain = search(&fx.db, "{}").await;
        assert!(plain.items.iter().all(|item| item.score.is_none()));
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

    /// 智能搜索：文件名 FTS 优先，零命中才走语义兜底；模型未就绪时兜底保持空结果。
    #[tokio::test]
    async fn semantic_fallback_prefers_filename_then_falls_back() {
        let fx = fixture().await;
        insert_asset(&fx.db, "sunset.png", "png", 100, 10, None).await;
        insert_asset(&fx.db, "city.png", "png", 100, 10, None).await;

        // 文件名命中：直接返回 FTS 结果，不需要语义模型。
        let hit = execute_search_with_engines(
            &fx.db,
            serde_json::from_str(
                r#"{"query":"sunset","search_field":"name","semantic_query":"sunset","semantic_fallback":true,"semantic_engine":"text"}"#,
            )
            .unwrap(),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(names(&hit), vec!["sunset.png"]);

        // 文件名零命中 + 模型未就绪：返回空结果而不是整页报错。
        let miss = execute_search_with_engines(
            &fx.db,
            serde_json::from_str(
                r#"{"query":"nothing","search_field":"name","semantic_query":"nothing","semantic_fallback":true,"semantic_engine":"text"}"#,
            )
            .unwrap(),
            None,
            None,
        )
        .await
        .unwrap();
        assert!(miss.items.is_empty());
        assert_eq!(miss.total, 0);

        // /api/search/ids 与 /api/search 同集。
        let ids = execute_search_ids_with_engines(
            &fx.db,
            serde_json::from_str(
                r#"{"query":"sunset","search_field":"name","semantic_query":"sunset","semantic_fallback":true}"#,
            )
            .unwrap(),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(ids.total, 1);
        let ids_miss = execute_search_ids_with_engines(
            &fx.db,
            serde_json::from_str(
                r#"{"query":"nothing","search_field":"name","semantic_query":"nothing","semantic_fallback":true}"#,
            )
            .unwrap(),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(ids_miss.total, 0);

        // 不开兜底时语义优先的行为不变：没有模型仍报 MODEL_NOT_READY。
        let pure_semantic: SearchRequest =
            serde_json::from_str(r#"{"query":"sunset","semantic_query":"sunset"}"#).unwrap();
        assert!(matches!(
            execute_search_with_engines(&fx.db, pure_semantic, None, None).await,
            Err(ApiError::ModelNotReady)
        ));
    }
}
