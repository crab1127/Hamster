//! 任务中心：下载 / 模型安装 / 工具安装的统一进度视图（迭代 28 / D-084，后收窄）。
//!
//! 扫描与素材分析改为静默后台任务，失败进通知页，不占用任务中心。
//! 服务端仍聚合多源状态机，前端只消费扁平 `items`。
//!
//! 进行中 / 排队 / 失败为主；下载另带最近完成若干条，便于「打开素材 / 清除」。

use serde::{Deserialize, Serialize};

/// 任务来源。前端按它选图标，也用它拼取消/重试的 URL。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskSource {
    /// yt-dlp 视频下载（`download_tasks`）
    Download,
    /// 文件夹扫描（内存 `ScanRegistry`）——任务中心不再展示，枚举保留兼容。
    Scan,
    /// 素材分析——任务中心不再展示，枚举保留兼容。
    Analysis,
    /// 本地模型安装（`ModelManager`）
    Model,
    /// 外部工具安装（`ToolManager`）
    Tool,
}

impl TaskSource {
    pub const ALL: [Self; 5] = [
        Self::Download,
        Self::Scan,
        Self::Analysis,
        Self::Model,
        Self::Tool,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Download => "download",
            Self::Scan => "scan",
            Self::Analysis => "analysis",
            Self::Model => "model",
            Self::Tool => "tool",
        }
    }

    /// 宽松解析：非法值返回 `None`，由路由层转成 400。
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "download" => Some(Self::Download),
            "scan" => Some(Self::Scan),
            "analysis" => Some(Self::Analysis),
            "model" => Some(Self::Model),
            "tool" => Some(Self::Tool),
            _ => None,
        }
    }

    /// 复合任务 id：`{source}:{raw_id}`，控制接口只认这种形式。
    pub fn composite_id(self, raw_id: &str) -> String {
        format!("{}:{raw_id}", self.as_str())
    }

    /// 拆复合 id；非法或缺少冒号返回 `None`。
    pub fn split_composite(raw: &str) -> Option<(Self, &str)> {
        let (source, id) = raw.split_once(':')?;
        if id.is_empty() {
            return None;
        }
        Some((Self::parse(source)?, id))
    }
}

/// 归一化状态（筛选 / 角标用）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskState {
    /// 排队 / 已暂停
    Waiting,
    Running,
    Failed,
    /// 最近完成（下载短暂保留）。
    Completed,
}

impl TaskState {
    /// 还没结束（含排队）。侧栏角标统计的就是这个。
    pub const fn is_active(self) -> bool {
        matches!(self, Self::Waiting | Self::Running)
    }
}

/// 单条任务明细。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskItemDTO {
    pub id: String,
    #[serde(default)]
    pub library_id: String,
    pub source: TaskSource,
    pub state: TaskState,
    /// 细粒度阶段：`queued` / `preparing` / `downloading` / `paused` /
    /// `failed` / `completed` / `verifying` / `extracting` 等。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
    pub title: String,
    pub subtitle: Option<String>,
    pub progress: Option<f32>,
    /// 服务端拼好的细节文案（兼容旧前端）。
    pub detail: Option<String>,
    pub error: Option<String>,
    pub cancelable: bool,
    pub retryable: bool,
    #[serde(default)]
    pub pausable: bool,
    /// 可删除任务记录（完成 / 失败 / 已取消 / 暂停）。
    #[serde(default)]
    pub removable: bool,
    pub started_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes_downloaded: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes_total: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed_bps: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eta_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    /// 机器可读的下载引擎代码（`aria2` / `http` / `gallerydl` / `ytdlp`）。
    /// `engine` 是供旧前端直接展示的本地化标签，新前端应使用本字段并按当前语言取词。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
}

/// 一组同类任务（服务端内部聚合用；对外响应已改为扁平 `items`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskGroupDTO {
    pub source: TaskSource,
    pub title: String,
    pub summary: String,
    pub running: u32,
    pub waiting: u32,
    pub failed: u32,
    pub items: Vec<TaskItemDTO>,
    pub truncated: bool,
}

impl TaskGroupDTO {
    pub fn is_empty(&self) -> bool {
        self.running == 0 && self.waiting == 0 && self.failed == 0 && self.items.is_empty()
    }
}

/// `GET /api/tasks` 的响应。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskSummaryDTO {
    pub running: u32,
    pub waiting: u32,
    pub failed: u32,
    /// 列表里「最近完成」条数（不含进行中）。
    #[serde(default)]
    pub completed: u32,
    /// 所有 downloading 任务的瞬时速度之和（字节/秒）。
    #[serde(default)]
    pub total_speed_bps: u64,
    pub items: Vec<TaskItemDTO>,
}
