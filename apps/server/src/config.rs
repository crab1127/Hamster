use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
};

use axum::http::HeaderValue;

/// 库根/应用目录一律先走 `normalize_for_db` 再使用。
///
/// 搬库重定位靠**字符串前缀相等**判断，`D:/lib/x` 与 `D:\lib\x` 必须视为同一路径；
/// 否则从配置拼出来的缩略图、字幕路径会和 `library.json` 里规范化的根对不上，
/// 表现就是「素材搬过去了，缩略图还指着旧盘」。
fn normalize_dir(raw: impl AsRef<Path>) -> PathBuf {
    PathBuf::from(crate::utils::path::normalize_for_db(raw.as_ref()))
}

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
    /// 全局应用目录：模型、外部工具、全局库（`{app_dir}/mediaforge.db`，库存注册表与设置）。
    ///
    /// 这些资源跨库共享且体积大（模型/ffmpeg 动辄几百 MB），不能每个库各存一份。
    /// `None` 表示退回 `data_dir`（独立部署没有独立 app_dir）。
    pub app_dir: Option<PathBuf>,
    /// 库根目录：数据库、缩略图、托管素材、导入/下载、字幕、转写临时目录。
    ///
    /// **物理多库的边界就是它**：搬库 = 搬这个目录，托管素材随库走。
    pub data_dir: PathBuf,
    /// SQLite 文件路径，默认 `{data_dir}/mediaforge.db`。
    pub db_path: PathBuf,
    /// ffmpeg 可执行文件；None 表示未配置，视频/音频缩略图任务会返回 FFMPEG_UNAVAILABLE。
    pub ffmpeg_path: Option<PathBuf>,
    /// 独立部署访问口令。`None` = 不鉴权（本机默认）；Docker/NAS 暴露网络前应设置。
    pub auth_token: Option<String>,
    /// 覆盖嵌入的前端目录（开发热修 / 自定义 UI）。`None` 用编译进二进制的 `web/`。
    pub web_dir: Option<PathBuf>,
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
        let data_dir = normalize_dir(default_data_dir());
        Self {
            host: IpAddr::V4(Ipv4Addr::LOCALHOST),
            port: EMBEDDED_PORT_START,
            port_attempts: 1,
            cors_allow_origins: vec!["*".to_string()],
            db_path: data_dir.join("mediaforge.db"),
            data_dir,
            app_dir: None,
            ffmpeg_path: None,
            auth_token: None,
            web_dir: None,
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

    /// 桌面壳启动：`app_dir` 既是全局资源目录，也是全局库（注册表）所在目录。
    ///
    /// **没有「启动库」这个概念**：要打开哪些库只由全局注册表决定，一个都没登记时
    /// 服务照常起来，由前端 `/init` 引导建库。所以这里不需要、也不接受库根参数。
    pub fn embedded_library(app_dir: PathBuf) -> Self {
        let app_dir = normalize_dir(app_dir);
        Self {
            port: EMBEDDED_PORT_START,
            port_attempts: EMBEDDED_PORT_ATTEMPTS,
            db_path: app_dir.join("mediaforge.db"),
            data_dir: app_dir.clone(),
            app_dir: Some(app_dir),
            ..Self::default()
        }
    }

    /// 以某个库根为 `data_dir` 的配置视图（迭代 42）。
    ///
    /// 常驻多库后每个库都有自己的数据库与目录，而端口、CORS、模型/工具目录
    /// （`app_dir`）全进程只有一份。与其把六个 `*_dir()` 拆出去，不如直接派生一份
    /// 配置：`data_dir` 换成库根，全局项原样带过来。
    ///
    /// 这样「`state.config.thumbnails_dir()`」这类调用在任意库上都自动指向正确的目录，
    /// 不需要每个 handler 记得换成 `lib.dirs`。
    pub fn for_library(&self, root: impl AsRef<Path>) -> Self {
        let root = normalize_dir(root);
        Self {
            db_path: root.join("mediaforge.db"),
            data_dir: root,
            ..self.clone()
        }
    }

    /// 独立部署：读取 HDM_SERVER_HOST / HDM_SERVER_PORT / HDM_SERVER_CORS_ORIGIN 等。
    ///
    /// CORS 来源支持逗号分隔，例如：
    /// `HDM_SERVER_CORS_ORIGIN=https://app.example.com,https://admin.example.com`
    ///
    /// Docker / NAS 暴露端口时务必设置 `HDM_AUTH_TOKEN`，并把 `HDM_SERVER_HOST=0.0.0.0`。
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
        if let Ok(dir) = std::env::var("MEDIAFORGE_APP_DIR") {
            let dir = dir.trim();
            if !dir.is_empty() {
                config.app_dir = Some(normalize_dir(dir));
            }
        }
        if let Ok(dir) = std::env::var("MEDIAFORGE_DATA_DIR") {
            let dir = dir.trim();
            if !dir.is_empty() {
                config.data_dir = normalize_dir(dir);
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
        if let Ok(token) = std::env::var("HDM_AUTH_TOKEN") {
            let token = token.trim();
            if !token.is_empty() {
                config.auth_token = Some(token.to_string());
            }
        }
        if let Ok(dir) = std::env::var("MEDIAFORGE_WEB_DIR") {
            let dir = dir.trim();
            if !dir.is_empty() {
                config.web_dir = Some(normalize_dir(dir));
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

    /// 全局应用目录；未显式配置时退回库根（单库场景与旧行为一致）。
    pub fn app_dir(&self) -> &PathBuf {
        self.app_dir.as_ref().unwrap_or(&self.data_dir)
    }

    /// 全局库路径：`{app_dir}/mediaforge.db`（库注册表、应用设置、后续的任务队列）。
    ///
    /// 独立部署 / 单库场景没有 `app_dir`，全局库与库库落在同一个目录，
    /// 这时必须换个文件名（`global.db`）——否则两套 migration 会撞在同一个
    /// `_sqlx_migrations` 表上，报「版本相同但内容不同」。
    pub fn global_db_path(&self) -> PathBuf {
        match &self.app_dir {
            Some(dir) => dir.join("mediaforge.db"),
            None => self.data_dir.join("global.db"),
        }
    }

    /// 缩略图输出目录：`{data_dir}/thumbnails`。
    pub fn thumbnails_dir(&self) -> PathBuf {
        self.data_dir.join("thumbnails")
    }

    /// 托管（复制/移动入库）素材根目录：`{data_dir}/assets`。
    ///
    /// 放在库内是「整体搬库」成立的前提：托管素材必须随库根一起走。
    pub fn assets_dir(&self) -> PathBuf {
        self.data_dir.join("assets")
    }

    /// 本地模型根目录：`{app_dir}/models`（D-056）。全局共享，不随库走。
    pub fn models_dir(&self) -> PathBuf {
        self.app_dir().join("models")
    }

    /// 转写工作的临时目录：`{data_dir}/tmp/asr`（D-069）。
    ///
    /// 抽出来的 wav 与 whisper 产物都落这里，转写完立刻删；启动时整体清空。
    pub fn asr_tmp_dir(&self) -> PathBuf {
        self.data_dir.join("tmp").join("asr")
    }

    /// 外部工具（ffmpeg / yt-dlp）托管目录：`{app_dir}/tools`（D-060）。全局共享。
    pub fn tools_dir(&self) -> PathBuf {
        self.app_dir().join("tools")
    }

    /// 采集下载目录：`{data_dir}/downloads`（D-061）。
    ///
    /// 固定放在数据目录下：下载完成后由 `scanner::process_file_managed_in` 入库（托管），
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
        // 没有 app_dir 时全局库必须换文件名，否则和库库撞同一个文件、两套 migration 打架。
        assert_eq!(config.global_db_path(), config.data_dir.join("global.db"));
        assert!(!config.data_dir.as_os_str().is_empty());
        assert!(config.ffmpeg_path.is_none());
    }

    #[test]
    fn global_db_lives_in_app_dir_when_configured() {
        // 桌面壳：只有 app_dir，全局库固定在它下面；库库路径由 `for_library` 派生。
        let config = ServerConfig::embedded_library("/app".into());
        assert_eq!(
            config.global_db_path().parent(),
            Some(config.app_dir().as_path()),
            "全局库应落在 app_dir"
        );
        assert_eq!(
            config.global_db_path().file_name().unwrap(),
            "mediaforge.db"
        );

        let library = config.for_library("/libs/a");
        assert_eq!(
            library.db_path.parent(),
            Some(library.data_dir.as_path()),
            "库库应落在库根"
        );
        assert_eq!(library.global_db_path(), config.global_db_path());
    }

    #[test]
    fn explicit_ffmpeg_path_is_kept_as_override() {
        // 解析顺序（env → 托管 → sidecars → PATH）在 ToolManager 里，这里只保证 env 不丢。
        let config = ServerConfig {
            ffmpeg_path: Some(PathBuf::from("/opt/ffmpeg")),
            ..ServerConfig::default()
        };
        assert_eq!(
            config.ffmpeg_path.as_deref(),
            Some(std::path::Path::new("/opt/ffmpeg"))
        );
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
