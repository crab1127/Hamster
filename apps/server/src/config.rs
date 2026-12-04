use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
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
    ///
    /// 本地优先阶段保持 `*`；远程部署前应改为显式白名单（见 DECISIONS D-014）。
    pub cors_allow_origins: Vec<String>,
    /// 数据目录：数据库、缩略图、日志的根。
    pub data_dir: PathBuf,
    /// SQLite 文件路径，默认 `{data_dir}/mediaforge.db`。
    pub db_path: PathBuf,
    /// ffmpeg 可执行文件；None 表示未配置，视频/音频缩略图任务会返回 FFMPEG_UNAVAILABLE。
    pub ffmpeg_path: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigError {
    EmptyCorsOrigins,
    EmptyDataDir,
    WildcardWithOtherOrigins,
    InvalidCorsOrigin(String),
}

impl fmt::Display for ConfigError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyCorsOrigins => {
                write!(formatter, "HDM_SERVER_CORS_ORIGIN 不能为空")
            }
            Self::EmptyDataDir => write!(formatter, "数据目录不能为空"),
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
        let data_dir = default_data_dir();
        Self {
            host: IpAddr::V4(Ipv4Addr::LOCALHOST),
            port: 3000,
            cors_allow_origins: vec!["*".to_string()],
            db_path: data_dir.join("mediaforge.db"),
            data_dir,
            ffmpeg_path: None,
        }
    }
}

/// 平台标准数据目录；取不到环境变量时退回当前目录下的 `.mediaforge`。
fn default_data_dir() -> PathBuf {
    if cfg!(target_os = "windows") {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join("mediaforge");
        }
    } else if cfg!(target_os = "macos") {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join("Library/Application Support/mediaforge");
        }
    } else {
        if let Ok(data_home) = std::env::var("XDG_DATA_HOME") {
            return PathBuf::from(data_home).join("mediaforge");
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(".local/share/mediaforge");
        }
    }
    PathBuf::from(".mediaforge")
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
        if let Ok(dir) = std::env::var("MEDIAFORGE_DATA_DIR") {
            let dir = dir.trim();
            if !dir.is_empty() {
                config.data_dir = PathBuf::from(dir);
                config.db_path = config.data_dir.join("mediaforge.db");
            }
        }
        if let Ok(path) = std::env::var("MEDIAFORGE_DB_PATH") {
            let path = path.trim();
            if !path.is_empty() {
                config.db_path = PathBuf::from(path);
            }
        }
        if let Ok(ffmpeg) = std::env::var("MEDIAFORGE_FFMPEG") {
            let ffmpeg = ffmpeg.trim();
            if !ffmpeg.is_empty() {
                config.ffmpeg_path = Some(PathBuf::from(ffmpeg));
            }
        }
        config
    }

    pub fn addr(&self) -> SocketAddr {
        SocketAddr::new(self.host, self.port)
    }

    /// 缩略图输出目录：`{data_dir}/thumbnails`。
    pub fn thumbnails_dir(&self) -> PathBuf {
        self.data_dir.join("thumbnails")
    }

    /// 本地模型根目录：`{data_dir}/models`（D-056）。
    pub fn models_dir(&self) -> PathBuf {
        self.data_dir.join("models")
    }

    /// 解析 ffmpeg 可执行文件。
    ///
    /// 顺序：显式配置（`MEDIAFORGE_FFMPEG`）→ 可执行文件同级的 `sidecars/ffmpeg[.exe]` → `PATH`。
    /// 都找不到返回 `None`，视频/音频缩略图任务会落 `FFMPEG_UNAVAILABLE`。
    pub fn resolve_ffmpeg(&self) -> Option<PathBuf> {
        if let Some(path) = &self.ffmpeg_path {
            return Some(path.clone());
        }

        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                if let Some(found) = find_in_dir(&dir.join("sidecars")) {
                    return Some(found);
                }
            }
        }

        let path_var = std::env::var_os("PATH")?;
        std::env::split_paths(&path_var).find_map(|dir| find_in_dir(&dir))
    }

    /// 启动前校验，避免非法配置静默放开所有来源。
    pub fn validate(&self) -> Result<(), ConfigError> {
        if self.data_dir.as_os_str().is_empty() {
            return Err(ConfigError::EmptyDataDir);
        }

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

/// 在单个目录里找 ffmpeg（Windows 优先 `ffmpeg.exe`）。
fn find_in_dir(dir: &std::path::Path) -> Option<PathBuf> {
    ["ffmpeg.exe", "ffmpeg"]
        .iter()
        .map(|name| dir.join(name))
        .find(|candidate| candidate.is_file())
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

    #[test]
    fn empty_data_dir_is_rejected() {
        let config = ServerConfig {
            data_dir: PathBuf::new(),
            ..ServerConfig::default()
        };
        assert_eq!(config.validate(), Err(ConfigError::EmptyDataDir));
    }

    #[test]
    fn data_paths_are_consistent() {
        let config = ServerConfig::default();
        assert_eq!(config.db_path, config.data_dir.join("mediaforge.db"));
        assert_eq!(config.thumbnails_dir(), config.data_dir.join("thumbnails"));
        assert!(!config.data_dir.as_os_str().is_empty());
        assert!(config.ffmpeg_path.is_none());
    }

    #[test]
    fn explicit_ffmpeg_path_wins() {
        let config = ServerConfig {
            ffmpeg_path: Some(PathBuf::from("/opt/ffmpeg")),
            ..ServerConfig::default()
        };
        assert_eq!(config.resolve_ffmpeg(), Some(PathBuf::from("/opt/ffmpeg")));
    }
}
