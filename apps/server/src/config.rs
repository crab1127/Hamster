use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
};

use axum::http::HeaderValue;

/// 桌面版优先使用的端口（迭代 20 / D-066）。
///
/// 浏览器扩展没有别的办法发现本机服务端，只能按固定区间探测，
/// 所以桌面版的端口必须可预测：从 18321 起，被占用就依次 +1。
/// 刻意避开 3000/8000/8080 等常见开发端口，减少和本机其它服务撞车。
pub const EMBEDDED_PORT_START: u16 = 18321;

/// 桌面版的端口尝试个数，即 18321–18331。
///
/// **扩展侧 `apps/browser-extension/src/shared/config.ts` 必须用同一区间**，
/// 两边任何一边改动都要同步，否则扩展会显示“未启动”。
pub const EMBEDDED_PORT_ATTEMPTS: u16 = 11;

/// 服务端运行配置。
///
/// - 内嵌到 Tauri 时用 [`ServerConfig::embedded`]：只监听本机，端口从
///   [`EMBEDDED_PORT_START`] 起、占用则递增（扩展靠这段区间找服务端）。
/// - 单独部署时用 [`ServerConfig::from_env`]：默认 127.0.0.1:18321，可用环境变量覆盖，
///   **只试这一个端口**（部署环境的端口是运维约定，静默漂移比启动失败更难排查）。
#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub host: IpAddr,
    pub port: u16,
    /// 从 `port` 起最多尝试几个连续端口；1 表示只认 `port`。
    pub port_attempts: u16,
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
            port: EMBEDDED_PORT_START,
            port_attempts: 1,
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
    /// Tauri 壳内启动：本机回环地址 + 可预测的端口区间。
    ///
    /// 不用 `port: 0`（系统随机分配）：端口随机等于浏览器扩展永远连不上。
    /// 18321 被占用时依次试 18322…18331，扩展在同一个区间内探测（D-066）。
    pub fn embedded() -> Self {
        Self {
            port: EMBEDDED_PORT_START,
            port_attempts: EMBEDDED_PORT_ATTEMPTS,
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

    /// 启动时要依次尝试的端口，按优先级排列。
    ///
    /// `port == 0`（系统分配）或只试一个端口时只有一项，不做递增。
    pub fn port_candidates(&self) -> Vec<u16> {
        if self.port == 0 || self.port_attempts <= 1 {
            return vec![self.port];
        }
        let last = self.port.saturating_add(self.port_attempts - 1);
        (self.port..=last).collect()
    }

    /// 缩略图输出目录：`{data_dir}/thumbnails`。
    pub fn thumbnails_dir(&self) -> PathBuf {
        self.data_dir.join("thumbnails")
    }

    /// 本地模型根目录：`{data_dir}/models`（D-056）。
    pub fn models_dir(&self) -> PathBuf {
        self.data_dir.join("models")
    }

    /// 转写工作的临时目录：`{data_dir}/tmp/asr`（D-069）。
    ///
    /// 抽出来的 wav 与 whisper 产物都落这里，转写完立刻删；启动时整体清空。
    pub fn asr_tmp_dir(&self) -> PathBuf {
        self.data_dir.join("tmp").join("asr")
    }

    /// 外部工具（ffmpeg / yt-dlp）托管目录：`{data_dir}/tools`（D-060）。
    pub fn tools_dir(&self) -> PathBuf {
        self.data_dir.join("tools")
    }

    /// 采集下载目录：`{data_dir}/downloads`（D-061）。
    ///
    /// 固定放在数据目录下：下载完成后由 `scanner::process_file` 入库，
    /// 用户不需要（也不应该）关心文件落在哪。
    pub fn downloads_dir(&self) -> PathBuf {
        self.data_dir.join("downloads")
    }

    /// 浏览器扩展导入目录：`{data_dir}/imports/{yyyymm}`（迭代 20）。
    ///
    /// 与采集下载分开：这里都是图片，按月分目录，方便用户直接翻看原图。
    pub fn imports_dir(&self) -> PathBuf {
        self.data_dir.join("imports")
    }

    /// 字幕目录：`{data_dir}/subtitles`（迭代 21 / D-066）。
    ///
    /// 字幕是素材的 sidecar，固定命名 `{asset_id}.{lang}.vtt`，不参与扫描、不进素材库。
    pub fn subtitles_dir(&self) -> PathBuf {
        self.data_dir.join("subtitles")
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
        assert_eq!(config.tools_dir(), config.data_dir.join("tools"));
        assert!(!config.data_dir.as_os_str().is_empty());
        assert!(config.ffmpeg_path.is_none());
    }

    #[test]
    fn explicit_ffmpeg_path_is_kept_as_override() {
        // 解析顺序（env → 托管 → sidecars → PATH）在 ToolManager 里，这里只保证 env 不丢。
        let config = ServerConfig {
            ffmpeg_path: Some(PathBuf::from("/opt/ffmpeg")),
            ..ServerConfig::default()
        };
        assert_eq!(config.ffmpeg_path.as_deref(), Some(std::path::Path::new("/opt/ffmpeg")));
    }

    #[test]
    fn embedded_uses_predictable_port_range() {
        // 扩展按 18321–18331 探测；这里锁死区间，改了要同步扩展的 config.ts。
        let config = ServerConfig::embedded();
        assert_eq!(config.port, EMBEDDED_PORT_START);
        assert_eq!(
            config.port_candidates(),
            (EMBEDDED_PORT_START..=EMBEDDED_PORT_START + EMBEDDED_PORT_ATTEMPTS - 1)
                .collect::<Vec<u16>>()
        );
    }

    #[test]
    fn standalone_config_only_tries_the_configured_port() {
        // 部署环境的端口是运维约定，不允许静默漂移。
        let config = ServerConfig::default();
        assert_eq!(config.port_candidates(), vec![EMBEDDED_PORT_START]);

        let config = ServerConfig {
            port: 0,
            port_attempts: 11,
            ..ServerConfig::default()
        };
        // 系统分配（port 0）时递增毫无意义。
        assert_eq!(config.port_candidates(), vec![0]);
    }
}
