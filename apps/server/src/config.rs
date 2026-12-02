use std::net::{IpAddr, Ipv4Addr, SocketAddr};

/// 服务端运行配置。
///
/// - 内嵌到 Tauri 时用 [`ServerConfig::embedded`]：只监听本机，端口 0 由系统分配，
///   避免用户机器上端口被占用。
/// - 单独部署时用 [`ServerConfig::from_env`]：默认 127.0.0.1:3000，可用环境变量覆盖。
#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub host: IpAddr,
    pub port: u16,
    pub cors_allow_origin: String,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            host: IpAddr::V4(Ipv4Addr::LOCALHOST),
            port: 3000,
            cors_allow_origin: "*".to_string(),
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
        if let Ok(origin) = std::env::var("HDM_SERVER_CORS_ORIGIN") {
            config.cors_allow_origin = origin;
        }
        config
    }

    pub fn addr(&self) -> SocketAddr {
        SocketAddr::new(self.host, self.port)
    }
}
