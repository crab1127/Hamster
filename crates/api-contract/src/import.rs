//! 远程 URL 导入（迭代 20 / D-064）：浏览器扩展把网页上的图片送回本机库。
//!
//! 只处理**图片**：视频 / 音频体积大、要进度与断点，走既有的
//! `/api/collect/tasks`（yt-dlp），不在这里重复一套状态机。

use serde::{Deserialize, Serialize};

/// `POST /api/import/url`
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ImportUrlRequest {
    /// 远程图片地址，只允许 `http` / `https`。
    pub url: String,
    /// 图片所在页面地址。服务端拿它当 `Referer` 绕防盗链，并回填 `platform_source`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub referer: Option<String>,
    /// 期望文件名（不含扩展名也可以）。HTTP 头里拿不到名字时的兜底，
    /// 最终扩展名一律以文件魔数为准。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    /// 浏览器原请求的 Cookie（D-073）。只用于本次下载，服务端不落盘、不记日志；
    /// 跨站重定向立即丢弃。扩展侧只在内存里 transient 持有。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cookie: Option<String>,
    /// 浏览器原请求的 User-Agent；缺省时服务端用自己的浏览器 UA。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_agent: Option<String>,
}

/// 导入结果。重复导入**不报错**：`deduped = true` 并返回已有素材 id。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportUrlResponse {
    pub asset_id: String,
    /// true 表示库里已有同一张图（按 `source_url` 或内容哈希命中），本次没有新增。
    pub deduped: bool,
    pub file_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_size: Option<i64>,
    /// 图片宽高（像素）。非图片或探测失败时省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<i32>,
}
