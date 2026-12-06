//! 外部可执行工具（ffmpeg / yt-dlp）的安装与更新契约（迭代 17 / D-060）。

use serde::{Deserialize, Serialize};

/// 安装状态机；`extracting` 只有需要解压的包（Windows 的 ffmpeg）才会出现。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolStateDto {
    NotInstalled,
    Downloading,
    Extracting,
    Verifying,
    Ready,
    Failed,
    Cancelled,
}

/// 可执行文件当前来自哪里。删除只对 `managed` 生效。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolOriginDto {
    /// 设置页下载到 `{data_dir}/tools` 的副本
    Managed,
    /// 服务端可执行文件同级的 `sidecars/`
    Sidecar,
    /// 系统 `PATH`
    Path,
    /// 服务端显式配置（`MEDIAFORGE_FFMPEG`），只对 ffmpeg 出现
    Override,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolStatusDTO {
    pub id: String,
    pub name: String,
    pub description: String,
    pub license: String,
    pub homepage: String,
    pub state: ToolStateDto,
    /// 0.0..=1.0；`ready` 时为 1.0。
    pub progress: f32,
    pub bytes_downloaded: u64,
    pub bytes_total: u64,
    /// 当前平台能否在应用内下载安装。
    pub supported: bool,
    /// `supported=false` 时的说明（例如让用户用系统包管理器装）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub support_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<ToolOriginDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 「检查更新」的结果：远端最新版的样子。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolReleaseDTO {
    pub version: String,
    pub size_bytes: u64,
    /// 实际会下载的地址（已套用 GitHub 加速前缀）。
    pub url: String,
    /// 有上游哈希时给出，前端只用来展示「可校验」。
    pub sha256: Option<String>,
    pub published_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolPreferencesDTO {
    /// GitHub 加速前缀（如 `https://gh-proxy.com`），空串表示直连。
    pub github_proxy: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateToolPreferencesRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_proxy: Option<String>,
}

/// 安装 / 更新；不传 `version` 则装远端最新版。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallToolRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}
