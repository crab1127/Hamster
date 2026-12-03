use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, SocketAddr},
};

use axum::http::HeaderValue;

/// 服务端运行配置。
///
/// - 内嵌到 Tauri 时用 [`ServerConfig::embedded`]：只监听本机，端口 0 由系统分配，
///   避免用户机器上端口被占用。
/// - 单独部署时用 [`ServerConfig::from_env`]：默认 127.0.0.1:3000，可用环境变量覆盖。
#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub host: IpAddr,
    pub port: u16,
    /// 允许的前端来源。`["*"]` 表示全部；否则是具体的 origin 列表。
    pub cors_allow_origins: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigError {
    EmptyCorsOrigins,
    WildcardWithOtherOrigins,
    InvalidCorsOrigin(String),
}

impl fmt::Display for ConfigError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyCorsOrigins => {
                write!(formatter, "HDM_SERVER_CORS_ORIGIN 不能为空")
            }
            Self::WildcardWithOtherOrigins => write!(
                formatter,
                "HDM_SERVER_CORS_ORIGIN 中的 * 不能和其他来源混用"
            ),
            Self::InvalidCorsOrigin(origin) => write!(
                formatter,
                "无效的 CORS 来源 {origin:?}，需要 http://、https:// 或 tauri:// 开头"
            ),
        }
    }
}

impl std::error::Error for ConfigError {}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            host: IpAddr::V4(Ipv4Addr::LOCALHOST),
            port: 3000,
            cors_allow_origins: vec!["*".to_string()],
        }
    }
}

impl ServerConfig {
    /// Tauri 壳内启动：本机回环地址 + 随机可用端口。
    pub fn embedded() -> Self {
        Self {
            port: 0,
            ..Self::default()
        }
    }

    /// 独立部署：读取 HDM_SERVER_HOST / HDM_SERVER_PORT / HDM_SERVER_CORS_ORIGIN。
    ///
    /// CORS 来源支持逗号分隔，例如：
    /// `HDM_SERVER_CORS_ORIGIN=https://app.example.com,https://admin.example.com`
    pub fn from_env() -> Self {
        let mut config = Self::default();
        if let Ok(host) = std::env::var("HDM_SERVER_HOST") {
            if let Ok(host) = host.parse() {
                config.host = host;
            }
        }
        if let Ok(port) = std::env::var("HDM_SERVER_PORT") {
            if let Ok(port) = port.parse() {
                config.port = port;
            }
        }
        if let Ok(origins) = std::env::var("HDM_SERVER_CORS_ORIGIN") {
            config.cors_allow_origins = origins
                .split(',')
                .map(str::trim)
                .filter(|origin| !origin.is_empty())
                .map(ToString::to_string)
                .collect();
        }
        config
    }

    pub fn addr(&self) -> SocketAddr {
        SocketAddr::new(self.host, self.port)
    }

    /// 启动前校验，避免非法配置静默放开所有来源。
    pub fn validate(&self) -> Result<(), ConfigError> {
        if self.cors_allow_origins.is_empty() {
            return Err(ConfigError::EmptyCorsOrigins);
        }

        let has_wildcard = self.cors_allow_origins.iter().any(|origin| origin == "*");
        if has_wildcard && self.cors_allow_origins.len() > 1 {
            return Err(ConfigError::WildcardWithOtherOrigins);
        }

        for origin in &self.cors_allow_origins {
            if origin == "*" {
                continue;
            }
            if !(origin.starts_with("http://")
                || origin.starts_with("https://")
                || origin.starts_with("tauri://"))
            {
                return Err(ConfigError::InvalidCorsOrigin(origin.clone()));
            }
            HeaderValue::from_str(origin)
                .map_err(|_| ConfigError::InvalidCorsOrigin(origin.clone()))?;
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wildcard_alone_is_valid() {
        let config = ServerConfig::default();
        assert!(config.validate().is_ok());
    }

    #[test]
    fn wildcard_cannot_be_mixed_with_origins() {
        let config = ServerConfig {
            cors_allow_origins: vec!["*".into(), "https://app.example.com".into()],
            ..ServerConfig::default()
        };
        assert_eq!(
            config.validate(),
            Err(ConfigError::WildcardWithOtherOrigins)
        );
    }

    #[test]
    fn invalid_origin_is_rejected() {
        let config = ServerConfig {
            cors_allow_origins: vec!["app.example.com".into()],
            ..ServerConfig::default()
        };
        assert!(matches!(
            config.validate(),
            Err(ConfigError::InvalidCorsOrigin(_))
        ));
    }

    #[test]
    fn multiple_origins_are_valid() {
        let config = ServerConfig {
            cors_allow_origins: vec![
                "https://app.example.com".into(),
                "http://localhost:5173".into(),
            ],
            ..ServerConfig::default()
        };
        assert!(config.validate().is_ok());
    }
}
