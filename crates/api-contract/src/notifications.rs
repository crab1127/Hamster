//! 应用内通知：扫描 / 分析等静默后台任务的失败与摘要。
//!
//! 任务中心只留下载 / 模型 / 工具；其它「需要人知道」的事件进这里。

use serde::{Deserialize, Serialize};

/// 通知类别。前端按它选图标与文案分组。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NotificationKind {
    /// 文件夹扫描失败（整次扫描挂掉）。
    ScanFailed,
    /// 扫描结束但仍有单文件失败。
    ScanWarning,
    /// 素材分析最终失败（缩略图 / 主色 / 向量等）。
    AnalysisFailed,
}

impl NotificationKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ScanFailed => "scan_failed",
            Self::ScanWarning => "scan_warning",
            Self::AnalysisFailed => "analysis_failed",
        }
    }
}

/// 单条通知。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotificationDTO {
    pub id: String,
    pub kind: NotificationKind,
    /// 主标题，例如「缩略图失败」。
    pub title: String,
    /// 详情：错误信息或摘要。
    pub body: String,
    /// 相关库；没有则空串。
    #[serde(default)]
    pub library_id: String,
    /// 相关素材；扫描类为空。
    #[serde(default)]
    pub asset_id: String,
    pub read: bool,
    /// RFC3339。
    pub created_at: String,
}

/// `GET /api/notifications` 响应。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotificationListDTO {
    pub unread: u32,
    pub items: Vec<NotificationDTO>,
}
