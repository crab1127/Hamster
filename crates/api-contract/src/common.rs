use serde::{Deserialize, Serialize};

/// 健康检查响应。DB 异常时由服务端返回 503 + ErrorResponse，不在此结构里加字段。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResponse {
    pub status: String,
    pub version: String,
}
