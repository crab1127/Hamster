use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SortField {
    CreatedAt,
    FileName,
    FileSize,
    DurationMs,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SortOrder {
    Asc,
    Desc,
}

/// 关键词搜索限定到哪一列（FTS 列过滤）。
///
/// 只作用于 FTS 分支；语义检索（`semantic_query` / `similar_to_asset_id`）不走 FTS，
/// 字段选择被忽略。`all` 匹配全部列（文件名/路径/标签/转写/描述/剪藏正文），
/// `name_description` 只打文件名与描述（智能搜索默认），其余单列各自收窄。
/// 非法值回落 `all`，与 `semantic_engine` 的宽松解析一致。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchField {
    /// 全列匹配（默认）。
    #[default]
    All,
    /// 只匹配 `file_name`。
    Name,
    /// 只匹配 `description`。
    Description,
    /// 文件名 **或** 描述（智能搜索）。
    NameDescription,
    /// 只匹配 `tags_text`。
    Tags,
}

/// 智能集合保存的筛选条件，也是 `SearchRequest` 的子集。
///
/// 序列化时省略 `None` 字段：`filter_json` 落库的是紧凑形式，不带一堆 `null`。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct FilterCondition {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    /// 文件名优先、语义兜底：与 `query` / `semantic_query` 同时传时，先跑 FTS，
    /// 零命中才走语义检索；FTS 有结果时不调模型。缺省 false（旧语义优先行为）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub semantic_fallback: Option<bool>,
    /// 关键词搜索限定字段（`all` / `name` / `description` / `tags`）；缺省 `all`。
    /// 只作用于 `query` 的 FTS 分支，语义检索忽略。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search_field: Option<SearchField>,
    /// 标签名，AND 语义。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extensions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_width: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_width: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_height: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_height: Option<i32>,
    /// 长边（`max(width, height)`）下界（像素，含）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_long_edge: Option<i32>,
    /// 长边（`max(width, height)`）上界（像素，含）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_long_edge: Option<i32>,
    /// 精确星级多选：1–5 星；0 代表未评分。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ratings: Option<Vec<i32>>,
    /// 形状多选：`landscape`（横图）/ `portrait`（竖图）/ `square`（方图）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orientations: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_duration_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_duration_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_file_size: Option<i64>,
    /// 文件大小上界（字节）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_file_size: Option<i64>,
    /// 修改时间下界（含，RFC3339）。按文件系统 mtime 比较；无 mtime 的行回落 created_at。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_after: Option<String>,
    /// 修改时间上界（含，RFC3339）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_status: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform_source: Option<String>,
    /// 主色相近匹配：`#rrggbb`（或短前缀归一成完整色后按 HSV 色相容差）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_dominant: Option<String>,
    /// 需要取反的筛选字段名列表（`extensions` / `tags` / `ratings` / `orientations` /
    /// `width` / `height` / `long_edge` / `duration` / `size` / `modified` / `status` /
    /// `source` / `color`）。未知名字忽略。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exclude: Option<Vec<String>>,
    /// 绝对路径前缀（与入库 `normalize_for_db` 一致）。用于文件夹浏览。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path_prefix: Option<String>,
    /// 是否包含子目录；缺省 / `null` 视为 `true`。仅在 `path_prefix` 有值时生效。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_subfolders: Option<bool>,
    /// 虚拟文件夹直接成员（不含子夹递归）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub virtual_folder_id: Option<String>,
    /// 只看未分类素材：无标签、无虚拟文件夹，且不在任何真实文件夹（watch_roots）下。
    /// `Some(true)` 生效，与 `tags` / `virtual_folder_id` 条件互斥；`path_prefix` 可叠加。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unclassified: Option<bool>,
}

/// 语义检索用哪个模型空间（D-059）。
///
/// `clip` 只走图片向量（以图搜图），`text` 走 `description` 的纯文本向量，
/// `subtitle` 走字幕窗口向量（迭代 22 / D-069）。
/// 三个空间的向量不可比，所以请求必须显式选一个，服务端不融合。
/// `clip` 不再接受文字查询：文字语义检索请用 `text` / `subtitle`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SemanticEngine {
    Clip,
    #[default]
    Text,
    Subtitle,
}

/// `POST /api/search` 的结果形态：素材列表（默认）或字幕句命中。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchResultKind {
    #[default]
    Assets,
    SubtitleHits,
}

/// `POST /api/search` 请求体。全部字段可选，`{}` 等价于“全部未删除素材”。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SearchRequest {
    /// 缺省 `assets`；`subtitle_hits` 时响应为 [`crate::SubtitleSearchResponse`]。
    #[serde(default, deserialize_with = "lenient_result_kind")]
    pub result: Option<SearchResultKind>,
    pub query: Option<String>,
    /// 文件名优先、语义兜底：与 `query` / `semantic_query` 同时传时，先跑 FTS，
    /// 零命中才走语义检索。缺省 false（旧语义优先行为）。
    pub semantic_fallback: Option<bool>,
    /// 关键词搜索限定字段（`all` / `name` / `description` / `tags`）；缺省 `all`，
    /// 非法值回落 `all`。只作用于 `query` 的 FTS 分支。
    #[serde(default, deserialize_with = "lenient_search_field")]
    pub search_field: Option<SearchField>,
    pub tags: Option<Vec<String>>,
    pub extensions: Option<Vec<String>>,
    pub min_width: Option<i32>,
    pub max_width: Option<i32>,
    pub min_height: Option<i32>,
    pub max_height: Option<i32>,
    pub min_long_edge: Option<i32>,
    pub max_long_edge: Option<i32>,
    /// 精确星级多选：1–5 星；0 代表未评分。
    pub ratings: Option<Vec<i32>>,
    /// 形状多选：`landscape` / `portrait` / `square`。
    pub orientations: Option<Vec<String>>,
    pub min_duration_ms: Option<i64>,
    pub max_duration_ms: Option<i64>,
    pub min_file_size: Option<i64>,
    pub max_file_size: Option<i64>,
    /// 修改时间下界（含，RFC3339）；缺省不限制。
    pub modified_after: Option<String>,
    /// 修改时间上界（含，RFC3339）；缺省不限制。
    pub modified_before: Option<String>,
    pub usage_status: Option<i32>,
    pub platform_source: Option<String>,
    pub color_dominant: Option<String>,
    /// 需要取反的筛选字段名列表；见 [`FilterCondition::exclude`]。
    pub exclude: Option<Vec<String>>,
    pub path_prefix: Option<String>,
    pub include_subfolders: Option<bool>,
    pub virtual_folder_id: Option<String>,
    /// 只看未分类素材：无标签、无虚拟文件夹，且不在任何真实文件夹（watch_roots）下。
    /// 与 `tags` / `virtual_folder_id` 同时传时结果为空；`path_prefix` 可叠加。
    pub unclassified: Option<bool>,
    /// 自然语言语义检索（D-057）。与 `query` 同时传且未开 `semantic_fallback` 时只走语义。
    pub semantic_query: Option<String>,
    /// 以库内素材为 query 找相似图；与 `semantic_query` 同时传时优先 `semantic_query`。
    pub similar_to_asset_id: Option<String>,
    /// 语义检索引擎；缺省 `text`（BGE 描述向量），非法值回落 `text`。
    /// `similar_to_asset_id` 恒走 `clip`。
    #[serde(default, deserialize_with = "lenient_engine")]
    pub semantic_engine: Option<SemanticEngine>,
    /// 非法排序值**不报错**，反序列化成 `None` 由服务端回落默认值。
    #[serde(default, deserialize_with = "lenient_sort")]
    pub sort: Option<SortField>,
    #[serde(default, deserialize_with = "lenient_order")]
    pub order: Option<SortOrder>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

fn lenient_result_kind<'de, D>(deserializer: D) -> Result<Option<SearchResultKind>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(
        Option::<String>::deserialize(deserializer)?.and_then(|raw| match raw.as_str() {
            "assets" => Some(SearchResultKind::Assets),
            "subtitle_hits" => Some(SearchResultKind::SubtitleHits),
            _ => None,
        }),
    )
}

/// 宽松反序列化：老前端 / 手写 curl 传了不认识的字段名时按 `all` 处理，不整页 400。
fn lenient_search_field<'de, D>(deserializer: D) -> Result<Option<SearchField>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(
        Option::<String>::deserialize(deserializer)?.and_then(|raw| match raw.as_str() {
            "all" => Some(SearchField::All),
            "name" => Some(SearchField::Name),
            "description" => Some(SearchField::Description),
            "name_description" => Some(SearchField::NameDescription),
            "tags" => Some(SearchField::Tags),
            _ => None,
        }),
    )
}

/// 宽松反序列化：前端切换排序传了未知字段名时，服务端用默认排序，而不是整页 400。
fn lenient_sort<'de, D>(deserializer: D) -> Result<Option<SortField>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(
        Option::<String>::deserialize(deserializer)?.and_then(|raw| match raw.as_str() {
            "created_at" => Some(SortField::CreatedAt),
            "file_name" => Some(SortField::FileName),
            "file_size" => Some(SortField::FileSize),
            "duration_ms" => Some(SortField::DurationMs),
            _ => None,
        }),
    )
}

fn lenient_order<'de, D>(deserializer: D) -> Result<Option<SortOrder>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(
        Option::<String>::deserialize(deserializer)?.and_then(|raw| match raw.as_str() {
            "asc" => Some(SortOrder::Asc),
            "desc" => Some(SortOrder::Desc),
            _ => None,
        }),
    )
}

/// 宽松反序列化：不认识的引擎名按 `None`（随后回落 Default=`text`），不整页 400。
fn lenient_engine<'de, D>(deserializer: D) -> Result<Option<SemanticEngine>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(
        Option::<String>::deserialize(deserializer)?.and_then(|raw| match raw.as_str() {
            "clip" => Some(SemanticEngine::Clip),
            "text" => Some(SemanticEngine::Text),
            "subtitle" => Some(SemanticEngine::Subtitle),
            _ => None,
        }),
    )
}

/// `POST /api/search/ids` 响应：只返回命中的 id，不拉完整 DTO。
/// 用于“按筛选全选”，让“看到的筛选结果”和“选中的结果”共用同一套 WHERE。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchIdsResponse {
    pub ids: Vec<String>,
    pub total: i64,
}

impl From<FilterCondition> for SearchRequest {
    fn from(filter: FilterCondition) -> Self {
        Self {
            result: None,
            query: filter.query,
            semantic_fallback: filter.semantic_fallback,
            search_field: filter.search_field,
            tags: filter.tags,
            extensions: filter.extensions,
            min_width: filter.min_width,
            max_width: filter.max_width,
            min_height: filter.min_height,
            max_height: filter.max_height,
            min_long_edge: filter.min_long_edge,
            max_long_edge: filter.max_long_edge,
            ratings: filter.ratings,
            orientations: filter.orientations,
            min_duration_ms: filter.min_duration_ms,
            max_duration_ms: filter.max_duration_ms,
            min_file_size: filter.min_file_size,
            max_file_size: filter.max_file_size,
            modified_after: filter.modified_after,
            modified_before: filter.modified_before,
            usage_status: filter.usage_status,
            platform_source: filter.platform_source,
            color_dominant: filter.color_dominant,
            exclude: filter.exclude,
            path_prefix: filter.path_prefix,
            include_subfolders: filter.include_subfolders,
            virtual_folder_id: filter.virtual_folder_id,
            unclassified: filter.unclassified,
            semantic_query: None,
            similar_to_asset_id: None,
            semantic_engine: None,
            // 分页与排序由调用方决定，集合本身不保存。
            sort: None,
            order: None,
            page: None,
            page_size: None,
        }
    }
}
