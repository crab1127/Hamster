//! 任务中心：把散落在五个来源的后台任务聚合成一份统一视图（迭代 28 / D-084）。
//!
//! 为什么必须由服务端聚合：下载在 `download_tasks`、分析在 `analysis_jobs`、扫描在
//! 内存 `ScanRegistry`、模型与工具安装各自在 `model-runtime` 里，状态机、可枚举性、
//! 可取消性全都不一样。前端并发发五路请求既浪费又会各自轮询，所以合成一份
//! `TaskSummaryDTO`，任务页、侧栏角标、标题栏指示器共用同一个数据源。
//!
//! **只暴露「还在进行中」与「失败待处理」的任务**：已完成的留在各自业务页面
//! （采集页、设置页）里看，不往这里堆，否则任务页会退化成日志查看器。

use serde::{Deserialize, Serialize};

/// 任务来源。前端按它分组、选图标，也用它拼取消/重试的 URL。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskSource {
    /// yt-dlp 视频下载（`download_tasks`）
    Download,
    /// 文件夹扫描（内存 `ScanRegistry`）
    Scan,
    /// 素材分析：缩略图 / 主色 / 完整哈希 / 向量 / 转写（`analysis_jobs`）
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
}

/// 归一化状态。
///
/// 五套原始状态机（`queued/preparing/downloading/paused`、`pending/running`、
/// `downloading/extracting/verifying`）压成三态，页面只认这三个；以后新增任务类型
/// 只需在聚合层加一段映射，前端不用改。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskState {
    /// 排队 / 已暂停（`queued`、`pending`、`paused`）
    Waiting,
    Running,
    Failed,
}

impl TaskState {
    /// 还没结束（含排队）。侧栏角标统计的就是这个。
    pub const fn is_active(self) -> bool {
        matches!(self, Self::Waiting | Self::Running)
    }
}

/// 单条任务明细（分组展开后看到的一行）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskItemDTO {
    /// 在各自域里的主键：download 是 task id、scan 是 scan_id、analysis 是 job id、
    /// model / tool 是模型或工具 id。
    pub id: String,
    /// 所属库；扫描 / 模型 / 工具等非库任务为空串。
    #[serde(default)]
    pub library_id: String,
    pub source: TaskSource,
    pub state: TaskState,
    /// 主标题：文件名 / 目录 / 素材名 / 模型名。
    pub title: String,
    /// 副标题：UP 主、任务类型中文名、版本号等。
    pub subtitle: Option<String>,
    /// 0.0..=1.0。分析任务是离散 job，没有连续进度，给 `None`。
    pub progress: Option<f32>,
    /// 服务端拼好的细节文案：「12.3 MB / 45.6 MB · 2.1 MB/s」「128 / 300 个文件」。
    pub detail: Option<String>,
    pub error: Option<String>,
    pub cancelable: bool,
    pub retryable: bool,
    /// RFC3339，只对 `Running` 有意义。
    pub started_at: Option<String>,
}

/// 一组同类任务。页面按组折叠，默认只展开有任务在跑的那几组。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskGroupDTO {
    pub source: TaskSource,
    /// 组标题：「视频下载」「文件夹扫描」「素材分析」「模型安装」「工具安装」
    pub title: String,
    /// 一句话现状：「3 个下载中 · 2 个排队」
    pub summary: String,
    pub running: u32,
    pub waiting: u32,
    pub failed: u32,
    /// 逐条明细。分析任务可能上千条，会被服务端 `limit` 截断。
    pub items: Vec<TaskItemDTO>,
    /// `items` 是否被截断（截断时前端要提示「仅显示前 N 条」）。
    pub truncated: bool,
}

impl TaskGroupDTO {
    pub fn is_empty(&self) -> bool {
        self.running == 0 && self.waiting == 0 && self.failed == 0
    }
}

/// `GET /api/tasks` 的响应：顶部汇总 + 分组明细。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskSummaryDTO {
    pub running: u32,
    pub waiting: u32,
    pub failed: u32,
    /// 只含非空分组；有失败的组排前面，其次按运行中数量降序。
    pub groups: Vec<TaskGroupDTO>,
}
