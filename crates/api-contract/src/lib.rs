//! 服务端与客户端共享的 HTTP 契约：路径常量 + DTO。
//!
//! 业务逻辑只存在于服务端，这里只放“线上传输长什么样”的定义。

pub const API_PREFIX: &str = "/api";
pub const HEALTH_PATH: &str = "/api/health";
pub const ECHO_PATH: &str = "/api/echo";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct HealthResponse {
    pub status: String,
    pub version: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct EchoRequest {
    pub message: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct EchoResponse {
    pub message: String,
}
