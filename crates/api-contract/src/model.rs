//! 本地模型管理契约（迭代 13 / D-056）。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelStateDto {
    NotInstalled,
    Downloading,
    Verifying,
    Ready,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelStatusDTO {
    pub id: String,
    pub name: String,
    pub role: String,
    pub description: String,
    pub license: String,
    pub size_bytes: u64,
    pub state: ModelStateDto,
    pub progress: f32,
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadSourceDto {
    Official,
    Domestic,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelPreferencesDTO {
    pub source: DownloadSourceDto,
    pub domestic_base: String,
    /// role -> model id
    pub enabled: std::collections::HashMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateModelPreferencesRequest {
    pub source: Option<DownloadSourceDto>,
    pub domestic_base: Option<String>,
    /// 启用已 ready 的模型（同 role 互斥覆盖）。
    pub enable_model_id: Option<String>,
    /// 清除某 role 的启用。
    pub disable_role: Option<String>,
}
