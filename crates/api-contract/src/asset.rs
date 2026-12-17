use serde::{Deserialize, Serialize};

use crate::{SortField, SortOrder, TagDTO};

/// 素材种类。三者共用 `assets` 一张表，列表 / 搜索 / 标签 / 回收站全部复用。
///
/// - `file`：本地文件，`file_path` 是磁盘绝对路径；
/// - `link`：网页链接，`file_path` 与 `source_url` 都是那个网址，没有扩展名与哈希；
/// - `text`：选中文本，正文放在 `description`（已被 FTS 收录），`file_path` 为空串。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetKind {
    #[default]
    File,
    Link,
    Text,
}

impl AssetKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::File => "file",
            Self::Link => "link",
            Self::Text => "text",
        }
    }

    /// 库里读出来的字符串转枚举；脏数据按 `file` 处理（只有服务端自己写入，正常不会出现）。
    pub fn from_db(raw: &str) -> Self {
        match raw {
            "link" => Self::Link,
            "text" => Self::Text,
            _ => Self::File,
        }
    }
}

/// 存储归属（迭代 40）：回答「搬库时这个素材跟不跟着走」。
///
/// 与 `AssetKind` 正交：`kind` 说的是内容类型（文件/链接/摘录），
/// `storage_mode` 说的是文件存在哪。`link` / `text` 没有文件，一律按 `reference` 给。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageMode {
    /// 原地索引的外部文件：库里只存路径，搬库时**不动**（源文件夹还在原处）。
    #[default]
    Reference,
    /// 托管副本：文件在库内（`assets/`、`imports/`、`downloads/`），随库搬迁。
    Managed,
}

impl StorageMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Reference => "reference",
            Self::Managed => "managed",
        }
    }

    /// 库里读出来的字符串转枚举；脏数据按 `reference` 处理（引用比托管更保守）。
    pub fn from_db(raw: &str) -> Self {
        match raw {
            "managed" => Self::Managed,
            _ => Self::Reference,
        }
    }
}

/// 截图来源（迭代 25）。**不是** `AssetKind`：截图仍是 `file` 素材，
/// 这一列只回答「这张图是从页面上截下来的吗、怎么截的」（D-076）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CaptureKind {
    /// 整页：扩展滚动逐屏截图后拼接。
    Page,
    /// 区域：用户在页面上拖框。
    Region,
}

impl CaptureKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Page => "page",
            Self::Region => "region",
        }
    }

    /// 脏数据 / 未知值返回 `None`，按「普通素材」处理而不是报错——
    /// 这一列只影响角标，不该让整条素材读不出来。
    pub fn from_db(raw: Option<&str>) -> Option<Self> {
        match raw? {
            "page" => Some(Self::Page),
            "region" => Some(Self::Region),
            _ => None,
        }
    }
}

/// 素材完整信息。`file_path` 是本地工具需要的字段；缩略图接口不返回磁盘路径。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetDTO {
    pub id: String,
    /// 素材种类；`file` 时是磁盘路径，`link` 时是网址，`text` 时是空串。
    #[serde(default)]
    pub kind: AssetKind,
    pub file_path: String,
    pub file_name: String,
    /// 存储归属：`reference` 是原地索引的外部文件（搬库不动），`managed` 是库内副本。
    ///
    /// 缺省按 `reference`：链接/摘录素材没有文件，旧客户端读不到这个字段也不该当成托管。
    #[serde(default)]
    pub storage_mode: StorageMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_size: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    /// 音频采样率（Hz）；图片/视频为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_rate: Option<i32>,
    /// 音频声道数；图片/视频为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channels: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_dominant: Option<String>,
    /// Top 5 调色板，元素是小写 `#rrggbb`；没提取过时为空数组。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub color_palette: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform_source: Option<String>,
    /// 采集下载的原始链接（`http` / `https`）；手动导入的素材没有来源。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    /// 1–5 星；未评分时省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rating: Option<i32>,
    /// 用户备注 / 描述；空则省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// 剪藏正文（markdown）。只有**详情接口**会返回；列表 / 搜索一律省略，
    /// 避免一页 50 条各带几万字把响应撑成几 MB。
    ///
    /// 正文里的图片是 `mf-asset://<asset_id>` 占位，前端渲染时换成
    /// `/api/assets/<id>/content`——这样图片本地化后仍能显示，又不依赖服务端的对外地址。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    /// 有没有剪藏正文。列表 / 搜索也返回，供卡片区分「剪藏」与「纯链接」。
    /// 正文本身仍然只在详情接口返回（见 [`AssetDTO::content`]）。
    #[serde(default)]
    pub has_content: bool,
    /// 截图来源；普通素材省略。截图本身仍是 `kind = file`（D-076）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capture_kind: Option<CaptureKind>,
    pub usage_status: i32,
    pub tags: Vec<TagDTO>,
    pub has_thumbnail: bool,
    pub created_at: String,
    pub updated_at: String,
    /// 软删除时间；未删除时省略。回收站列表会带上。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<String>,
    /// 语义检索命中分数：L2 归一后的点积（≈余弦相似度），越大越相似。
    ///
    /// 只由 `/api/search` 的语义分支（`semantic_query` / `similar_to_asset_id`）填充，
    /// 列表、详情、回收站等接口一律省略——跨引擎（clip / text）的分数不可比（D-059）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetListResponse {
    pub items: Vec<AssetDTO>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

/// 缩略图尺寸。三档都由服务端预生成，前端按容器大小选。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThumbnailSize {
    Small,
    #[default]
    Medium,
    Large,
}

impl ThumbnailSize {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Small => "small",
            Self::Medium => "medium",
            Self::Large => "large",
        }
    }

    /// 最长边像素。
    pub const fn max_edge(self) -> u32 {
        match self {
            Self::Small => 128,
            Self::Medium => 256,
            Self::Large => 512,
        }
    }

    pub const fn all() -> [Self; 3] {
        [Self::Small, Self::Medium, Self::Large]
    }
}

/// `GET /api/assets` 的查询参数（兼容入口；语义等同空条件的 `POST /api/search`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AssetListQuery {
    pub page: Option<i64>,
    pub page_size: Option<i64>,
    pub sort: Option<SortField>,
    pub order: Option<SortOrder>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateAssetRequest {
    pub usage_status: Option<i32>,
    pub platform_source: Option<String>,
    /// 传空串 = 清空。
    pub description: Option<String>,
    /// 采集来源链接；传空串 = 清空，非 `http(s)` 前缀会被拒（400 `INVALID_FILTER`）。
    pub source_url: Option<String>,
    /// 1–5；传 0 = 清除评分。
    pub rating: Option<i32>,
}

// ============ 网页素材：链接与摘录（迭代 23） ============

/// `POST /api/assets/links`：把一个网址存成素材（「稍后阅读」就是它）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateLinkRequest {
    /// 必须是 `http(s)`；不做 SSRF 拦截——只保存，不访问。
    pub url: String,
    /// 页面标题；为空时服务端用域名兜底。
    #[serde(default)]
    pub title: Option<String>,
}

/// `POST /api/assets/texts`：把一段选中文字存成素材，正文进 `description`。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateTextRequest {
    /// 来源页地址，可为空（比如从别处粘贴的一段话）。
    #[serde(default)]
    pub url: Option<String>,
    /// 标题，可为空；为空时取正文首行。
    #[serde(default)]
    pub title: Option<String>,
    /// 正文，必填且去空白后不能为空。
    pub content: String,
}

/// 新建网页素材的结果。`deduped=true` 表示这个网址之前已经存过，返回的是那条记录。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateWebAssetResponse {
    pub asset: AssetDTO,
    pub deduped: bool,
}

/// 正文里引用的一张图片。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipImage {
    /// 绝对地址（扩展侧已经把相对路径按页面 URL 解析过）。
    pub url: String,
    /// 原 `alt` 文本，替换后写回 markdown，保留无障碍语义。
    #[serde(default)]
    pub alt: Option<String>,
}

/// `POST /api/assets/clips`：把网页正文（markdown）存成一条链接素材。
///
/// 按 `url` 幂等：先收藏过链接的话，这次把正文补到同一条记录上（只升不降），
/// 不会变成两条素材。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateClipRequest {
    /// 页面地址，必须是 `http(s)`。
    pub url: String,
    /// 页面标题；为空时用域名兜底。
    #[serde(default)]
    pub title: Option<String>,
    /// 正文 markdown（Readability 提取 + turndown 转换的结果）。
    pub markdown: String,
    /// 正文里引用的图片，服务端逐张下载并替换成 `mf-asset://<id>`。
    #[serde(default)]
    pub images: Vec<ClipImage>,
    /// 原站请求头：图片防盗链要靠它们，与 `/api/import/url` 同一套（D-073）。
    #[serde(default)]
    pub cookie: Option<String>,
    #[serde(default)]
    pub user_agent: Option<String>,
}

/// 剪藏结果：除了素材本身，还告诉用户图片落地了几张。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipCreateResponse {
    pub asset: AssetDTO,
    pub deduped: bool,
    pub images_saved: usize,
    /// 下载失败的图片数（正文里保留原始地址，不阻断整篇入库）。
    pub images_failed: usize,
}

// ============ 网页截图（迭代 25 / D-076）============

/// `POST /api/assets/screenshots` 的查询参数。
///
/// PNG 字节走请求体（`image/png` 原始 body），元信息挂 query：
/// 自定义请求头会多一次 preflight，而页面标题这种短文本放 query 完全够用。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ScreenshotQuery {
    /// 截的是哪个页面。只用于回填 `source_url` / `platform_source`，**不访问它**。
    pub page_url: Option<String>,
    /// 页面标题，用来给素材起名（同页面多张截图靠 `capture_kind` 区分）。
    pub title: Option<String>,
    /// 缺省按整页处理。
    pub kind: Option<CaptureKind>,
}

/// 截图入库结果。与链接 / 剪藏一致：`deduped=true` 表示同内容的图已经在库里。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenshotCreateResponse {
    pub asset: AssetDTO,
    pub deduped: bool,
}

// ============ 批量操作 ============

/// 批量动作。未知取值会让请求体解析失败（400 `INVALID_REQUEST`），不做静默回落。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BatchAction {
    AddTags,
    RemoveTags,
    Delete,
    Update,
}

/// `POST /api/assets/batch` 请求体。
///
/// 字段按动作取用：`tag_ids` 只给打标/移标，`usage_status`/`platform_source` 只给 update，
/// `delete_file` 只给 delete。多传的字段会被忽略，不算错误。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchRequest {
    pub action: BatchAction,
    /// 上限 500：前端“全选”可能上万条，一次事务会长时间锁库。
    pub asset_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_status: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delete_file: Option<bool>,
}

/// `affected` 是真正发生变更的行数，`skipped` 是请求里不存在/已软删的素材数。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchResponse {
    pub affected: i64,
    pub skipped: i64,
}

// ============ 导出到本地目录 ============

/// `POST /api/assets/export` 请求体：把选中素材复制到 `target_dir`。
///
/// `target_dir` 由桌面端原生对话框选出（浏览器端无目录选择，禁用该功能）。
/// `mark_exported` 为真时把**导出成功**的素材 `usage_status` 置 2（已导出）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportAssetsRequest {
    /// 上限同批量：一次请求别超过 500，前端按批切分。
    pub asset_ids: Vec<String>,
    pub target_dir: String,
    #[serde(default)]
    pub mark_exported: bool,
}

/// 单条导出失败原因（文件缺失、目标不可写等）。只在失败时出现。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportFailure {
    pub asset_id: String,
    pub file_name: String,
    pub reason: String,
}

/// `exported` 按**素材**计（多虚拟夹归属仍算 1）；`files_written` 是实际写出的文件数
/// （一个素材属于多个虚拟夹时会多于 `exported`）；`skipped` 是 link/text 等无实体文件的素材。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportAssetsResponse {
    pub exported: i64,
    pub files_written: i64,
    pub skipped: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub failed: Vec<ExportFailure>,
}

// ============ 重复检测 ============

/// 一组 `full_hash` 相同的素材。`items` 至少 2 条，最多 10 条（防止单组过大）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateGroup {
    pub full_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_size: Option<i64>,
    pub items: Vec<AssetDTO>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateListResponse {
    pub groups: Vec<DuplicateGroup>,
    /// 全部重复组数（不只是本页）。
    pub total_groups: i64,
    /// 每组多出来的副本占用字节数之和。
    pub wasted_bytes: i64,
}
