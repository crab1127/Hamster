use serde::{Deserialize, Serialize};

/// 统一错误响应体，所有非 2xx 都必须长这样。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErrorResponse {
    pub error: ErrorBody,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
    /// 仅 debug 构建返回，生产环境为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
}
