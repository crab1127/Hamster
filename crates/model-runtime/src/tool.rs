//! 外部可执行工具（ffmpeg / yt-dlp）的托管、下载与版本切换（D-060）。
//!
//! 与模型的区别：模型是「固定 catalog + 固定 sha256」，工具是「运行时查最新版」，
//! 所以不复用 `catalog`，只复用下载 / 校验 / 进度上报这套基建。
//!
//! 目录布局：
//! ```text
//! {root}/tool.json                      // {"github_proxy": ""}
//! {root}/yt-dlp/current                 // 纯文本版本目录名
//! {root}/yt-dlp/2026.11.23/yt-dlp.exe
//! {root}/yt-dlp/2026.11.23/tool.json    // 版本、来源、安装时间
//! ```
//! 按版本分目录 + `current` 指针，是为了在 Windows 上更新时不覆盖正在被进程占用的旧文件。

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use futures_util::StreamExt;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{
    fs,
    io::AsyncWriteExt,
};

use crate::error::{ModelError, Result};

pub const TOOL_FFMPEG: &str = "ffmpeg";
pub const TOOL_YTDLP: &str = "yt-dlp";
pub const TOOL_WHISPER: &str = "whisper";
pub const TOOL_ARIA2: &str = "aria2-next";
pub const TOOL_GALLERYDL: &str = "gallery-dl";

/// gyan.dev 的 rolling 包：URL 永远指向最新，版本号藏在重定向后的文件名里。
const FFMPEG_WINDOWS_ZIP: &str = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
const YTDLP_LATEST_API: &str = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";
const YTDLP_TAG_API: &str = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/tags";
/// whisper.cpp 仓库已迁到 `ggml-org`（旧路径 301）。**`releases/latest` 的 tag 资产是空的**，
/// 二进制只挂在 build 号 tag 上，所以这里一次拉最近若干个 release 自己挑。
const WHISPER_RELEASES_API: &str = "https://api.github.com/repos/ggml-org/whisper.cpp/releases";
/// 往回翻多少个 release 找一个带 `whisper-bin-x64.zip` 的。
const WHISPER_RELEASE_SCAN: u32 = 15;
const ARIA2_LATEST_API: &str = "https://api.github.com/repos/AnInsomniacy/aria2-next/releases/latest";
const ARIA2_TAG_API: &str = "https://api.github.com/repos/AnInsomniacy/aria2-next/releases/tags";
/// gallery-dl 主站已迁到 Codeberg；GitHub 只留镜像公告。
const GALLERYDL_LATEST_API: &str =
    "https://codeberg.org/api/v1/repos/mikf/gallery-dl/releases/latest";
const GALLERYDL_TAG_API: &str = "https://codeberg.org/api/v1/repos/mikf/gallery-dl/releases/tags";

/// 探测版本 / 执行工具的进程超时。yt-dlp 是 PyInstaller 单文件，冷启要一两秒。
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
/// 下载过程中连续多久没有新字节就判定停滞。
const DOWNLOAD_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// 查询类请求（GitHub API / gyan HEAD）的总超时。
const QUERY_TIMEOUT: Duration = Duration::from_secs(30);

/// Windows 下别弹控制台窗口（服务端可能被桌面壳以 GUI 方式拉起）。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 设置页要管的外部工具。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolId {
    Ffmpeg,
    YtDlp,
    Whisper,
    Aria2,
    GalleryDl,
}

impl ToolId {
    pub const ALL: [ToolId; 5] = [
        ToolId::Ffmpeg,
        ToolId::YtDlp,
        ToolId::Whisper,
        ToolId::Aria2,
        ToolId::GalleryDl,
    ];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            TOOL_FFMPEG => Some(Self::Ffmpeg),
            TOOL_YTDLP => Some(Self::YtDlp),
            TOOL_WHISPER => Some(Self::Whisper),
            TOOL_ARIA2 => Some(Self::Aria2),
            TOOL_GALLERYDL => Some(Self::GalleryDl),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ffmpeg => TOOL_FFMPEG,
            Self::YtDlp => TOOL_YTDLP,
            Self::Whisper => TOOL_WHISPER,
            Self::Aria2 => TOOL_ARIA2,
            Self::GalleryDl => TOOL_GALLERYDL,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Ffmpeg => "FFmpeg",
            Self::YtDlp => "yt-dlp",
            Self::Whisper => "whisper.cpp",
            Self::Aria2 => "aria2-next",
            Self::GalleryDl => "gallery-dl",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::Ffmpeg => "视频 / 音频缩略图抽帧依赖；缺失时这类素材只会得到占位图。",
            Self::YtDlp => "从视频站点下载素材时使用（下载入口后续接入）。",
            Self::Whisper => "本地语音转写（ASR）：给没有字幕的视频/音频生成时间轴字幕。",
            Self::Aria2 => "通用 HTTP(S) 直链下载（任意文件类型）；作为独立进程调用，GPL-2.0。",
            Self::GalleryDl => "图集 / 漫画站批量抓取；解析后由你选择再下载，GPL-2.0。",
        }
    }

    pub fn license(self) -> &'static str {
        match self {
            Self::Ffmpeg => "LGPL/GPL（取决于构建）",
            Self::YtDlp => "Unlicense",
            Self::Whisper => "MIT",
            Self::Aria2 => "GPL-2.0",
            Self::GalleryDl => "GPL-2.0",
        }
    }

    pub fn homepage(self) -> &'static str {
        match self {
            Self::Ffmpeg => "https://ffmpeg.org",
            Self::YtDlp => "https://github.com/yt-dlp/yt-dlp",
            Self::Whisper => "https://github.com/ggml-org/whisper.cpp",
            Self::Aria2 => "https://github.com/AnInsomniacy/aria2-next",
            Self::GalleryDl => "https://codeberg.org/mikf/gallery-dl",
        }
    }

    /// 可执行文件名（托管副本落盘用这个，也用于 `PATH` / `sidecars` 查找）。
    pub fn exe_name(self) -> String {
        if cfg!(windows) {
            format!("{}.exe", self.exe_stem())
        } else {
            self.exe_stem().to_string()
        }
    }

    fn exe_stem(self) -> &'static str {
        match self {
            Self::Ffmpeg => "ffmpeg",
            Self::YtDlp => "yt-dlp",
            Self::Whisper => "whisper-cli",
            Self::Aria2 => "aria2-next",
            Self::GalleryDl => "gallery-dl",
        }
    }

    /// 探测版本用的参数。
    pub fn version_arg(self) -> &'static str {
        match self {
            Self::Ffmpeg => "-version",
            Self::YtDlp => "--version",
            Self::Whisper => "--version",
            // aria2c / aria2-next：`-v` 打出版本后立刻退出。
            Self::Aria2 => "-v",
            Self::GalleryDl => "--version",
        }
    }

    /// yt-dlp 的资产名按平台区分；ffmpeg 只支持 Windows 的官方 zip。
    /// aria2-next 资产名带版本号，用 [`Self::aria2_asset_suffix`] 在 release 里匹配。
    fn asset_name(self) -> &'static str {
        match self {
            Self::Ffmpeg => "ffmpeg-release-essentials.zip",
            Self::YtDlp => {
                if cfg!(windows) {
                    "yt-dlp.exe"
                } else if cfg!(target_os = "macos") {
                    "yt-dlp_macos"
                } else {
                    "yt-dlp"
                }
            }
            Self::Whisper => "whisper-bin-x64.zip",
            Self::Aria2 => "",
            Self::GalleryDl => {
                if cfg!(windows) {
                    "gallery-dl.exe"
                } else {
                    "gallery-dl.bin"
                }
            }
        }
    }

    /// aria2-next release 资产后缀（不含版本号前缀）。
    fn aria2_asset_suffix(self) -> Option<&'static str> {
        if !matches!(self, Self::Aria2) {
            return None;
        }
        Some(if cfg!(windows) {
            if cfg!(target_arch = "aarch64") {
                "windows-arm64.exe"
            } else {
                "windows-x86_64.exe"
            }
        } else if cfg!(target_os = "macos") {
            if cfg!(target_arch = "aarch64") {
                "macos-arm64"
            } else {
                "macos-x86_64"
            }
        } else if cfg!(target_arch = "aarch64") {
            "linux-aarch64"
        } else {
            "linux-x86_64"
        })
    }

    /// 下载包是否需要解压。
    fn archive(self) -> bool {
        matches!(self, Self::Ffmpeg | Self::Whisper)
    }

    /// 解压后是否要保留整包（exe + 同目录 DLL），而不是只抽一个可执行文件。
    ///
    /// `whisper-cli.exe` 依赖同目录的 `whisper.dll` / `ggml*.dll`，只抽 exe 会得到一个
    /// 双击闪退的成品，且报错是系统级的（找不到 DLL），很难查。
    pub fn bundles_runtime(self) -> bool {
        matches!(self, Self::Whisper)
    }

    pub fn supported(self) -> bool {
        match self {
            // Linux/macOS 的 ffmpeg 是 tar.xz / 结构不一的静态包，本轮不做。
            Self::Ffmpeg => cfg!(windows),
            Self::YtDlp => true,
            Self::Whisper => cfg!(windows),
            Self::Aria2 => true,
            // 官方只发 Windows exe 与 Linux bin；macOS 请用 pip / PATH。
            Self::GalleryDl => cfg!(windows) || cfg!(target_os = "linux"),
        }
    }

    pub fn support_note(self) -> Option<&'static str> {
        if self.supported() {
            None
        } else {
            Some("当前平台暂不支持应用内下载，请用系统包管理器安装 ffmpeg，应用会自动从 PATH 识别。")
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolState {
    NotInstalled,
    Downloading,
    Extracting,
    Verifying,
    Ready,
    Failed,
    Cancelled,
}

/// 可执行文件当前来自哪里；只有 `Managed` 能被安全删除。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolOrigin {
    Managed,
    Sidecar,
    Path,
    /// 显式配置 `MEDIAFORGE_FFMPEG`（只对 ffmpeg 生效）
    Override,
}

#[derive(Debug, Clone)]
pub struct ResolvedTool {
    pub path: PathBuf,
    pub origin: ToolOrigin,
}

#[derive(Debug, Clone)]
pub struct ToolProgress {
    pub tool_id: String,
    pub state: ToolState,
    pub progress: f32,
    pub bytes_downloaded: u64,
    pub bytes_total: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolStatusDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub license: String,
    pub homepage: String,
    pub state: ToolState,
    pub progress: f32,
    pub bytes_downloaded: u64,
    pub bytes_total: u64,
    pub supported: bool,
    pub support_note: Option<String>,
    pub installed_version: Option<String>,
    pub installed_path: Option<String>,
    pub origin: Option<ToolOrigin>,
    pub error: Option<String>,
}

/// 远端 release 的样子；`url` 已套用加速前缀。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolRelease {
    pub version: String,
    pub url: String,
    pub size_bytes: u64,
    pub sha256: Option<String>,
    pub archive: bool,
    pub published_at: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ToolPreferences {
    #[serde(default)]
    pub github_proxy: String,
}

/// 落盘的安装记录，避免每次列状态都去跑 `-version`。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct ToolMetadata {
    id: String,
    /// 烟测得到的真实版本（例如 `9.1-essentials_build-www.gyan.dev`）
    version: String,
    /// 安装时请求的版本（release tag 或包名里的版本）
    release_version: String,
    sha256: Option<String>,
    source_url: String,
    installed_at: u64,
}

#[derive(Clone)]
pub struct ToolManager {
    inner: Arc<Mutex<Inner>>,
}

struct Inner {
    root: PathBuf,
    /// `MEDIAFORGE_FFMPEG`，只影响 ffmpeg。
    ffmpeg_override: Option<PathBuf>,
    progress: HashMap<String, ToolProgress>,
    cancel: HashMap<String, Arc<AtomicBool>>,
    /// 探测结果缓存：path -> (mtime, version)
    probes: HashMap<String, (u64, String)>,
    /// 是否允许回落到 `sidecars/` 与 `PATH`；关掉后只认显式配置与托管副本。
    system_lookup: bool,
}

impl ToolManager {
    pub fn new(root: impl Into<PathBuf>, ffmpeg_override: Option<PathBuf>) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner {
                root: root.into(),
                ffmpeg_override,
                progress: HashMap::new(),
                cancel: HashMap::new(),
                probes: HashMap::new(),
                system_lookup: true,
            })),
        }
    }

    /// 关掉 `sidecars/` 与 `PATH` 兜底：只认显式配置与托管副本。
    ///
    /// 产品上用于「必须由应用自己装工具」的部署；测试里用来构造「ffmpeg 缺失」的场景
    /// （开发机 PATH 里通常有 ffmpeg，否则造不出来）。
    pub fn with_system_lookup(self, enabled: bool) -> Self {
        self.inner.lock().system_lookup = enabled;
        self
    }

    pub fn root(&self) -> PathBuf {
        self.inner.lock().root.clone()
    }

    // ---------------- 首选项 ----------------

    pub fn preferences(&self) -> Result<ToolPreferences> {
        let path = self.root().join("preferences.json");
        if !path.is_file() {
            return Ok(ToolPreferences::default());
        }
        let text = std::fs::read_to_string(&path)?;
        // 手改坏了不该让整个设置页 500：坏文件按默认值处理。
        Ok(serde_json::from_str(&text).unwrap_or_default())
    }

    pub fn patch_preferences(&self, github_proxy: Option<&str>) -> Result<ToolPreferences> {
        let mut prefs = self.preferences()?;
        if let Some(raw) = github_proxy {
            let trimmed = raw.trim().trim_end_matches('/');
            if !trimmed.is_empty()
                && !(trimmed.starts_with("http://") || trimmed.starts_with("https://"))
            {
                return Err(ModelError::InvalidPreferences(
                    "加速前缀需要以 http:// 或 https:// 开头".into(),
                ));
            }
            prefs.github_proxy = trimmed.to_string();
        }
        let root = self.root();
        std::fs::create_dir_all(&root)?;
        std::fs::write(
            root.join("preferences.json"),
            serde_json::to_vec_pretty(&prefs)?,
        )?;
        Ok(prefs)
    }

    // ---------------- 解析现有可执行文件 ----------------

    /// 解析顺序：显式配置（仅 ffmpeg）→ 托管副本 → `sidecars/` → `PATH`。
    pub fn resolve(&self, id: ToolId) -> Option<ResolvedTool> {
        let guard = self.inner.lock();
        resolve_locked(&guard, id)
    }

    /// 给缩略图等业务用的便捷入口：只要路径。
    pub fn executable(&self, id: ToolId) -> Option<PathBuf> {
        self.resolve(id).map(|tool| tool.path)
    }

    /// ffmpeg 所在目录。yt-dlp 的 `--ffmpeg-location` 要的是目录而不是文件。
    pub fn ffmpeg_dir(&self) -> Option<PathBuf> {
        self.executable(ToolId::Ffmpeg)
            .and_then(|path| path.parent().map(PathBuf::from))
    }

    // ---------------- 状态 ----------------

    pub async fn list(&self) -> Vec<ToolStatusDto> {
        let mut out = Vec::with_capacity(ToolId::ALL.len());
        for id in ToolId::ALL {
            out.push(self.status(id).await);
        }
        out
    }

    /// 状态查询不该失败：文件系统异常也降级成 `not_installed` + 无版本。
    pub async fn status(&self, id: ToolId) -> ToolStatusDto {
        let (live, resolved) = {
            let guard = self.inner.lock();
            (guard.progress.get(id.as_str()).cloned(), resolve_locked(&guard, id))
        };

        let installed_version = match resolved.as_ref() {
            Some(tool) => match tool.origin {
                ToolOrigin::Managed => read_managed_version(&tool.path).await,
                _ => self.probe_cached(id, &tool.path).await,
            },
            None => None,
        };

        let active = live.as_ref().filter(|p| {
            matches!(
                p.state,
                ToolState::Downloading | ToolState::Extracting | ToolState::Verifying
            )
        });

        // 只有"没有可用副本"时，上次的失败/取消才决定状态；
        // 已经有能跑的副本时（例如更新失败但旧版还在），仍算 ready，
        // 失败只作为一条"上次安装失败"的提示，不能把整个工具打成不可用。
        let has_copy = resolved.is_some();
        let state = match active {
            Some(progress) => progress.state,
            None => match live.as_ref().map(|last| last.state) {
                Some(ToolState::Failed) if !has_copy => ToolState::Failed,
                Some(ToolState::Cancelled) if !has_copy => ToolState::Cancelled,
                _ if has_copy => ToolState::Ready,
                _ => ToolState::NotInstalled,
            },
        };

        let error = match live.as_ref() {
            Some(last) if active.is_none() && last.state == ToolState::Failed => {
                let reason = last.error.clone().unwrap_or_default();
                Some(if has_copy {
                    format!("上次安装失败：{reason}")
                } else {
                    reason
                })
            }
            _ => None,
        };

        let (progress, downloaded, total) = match active {
            Some(active) => (active.progress, active.bytes_downloaded, active.bytes_total),
            None => (if has_copy { 1.0 } else { 0.0 }, 0, 0),
        };

        ToolStatusDto {
            id: id.as_str().to_string(),
            name: id.name().to_string(),
            description: id.description().to_string(),
            license: id.license().to_string(),
            homepage: id.homepage().to_string(),
            state,
            progress,
            bytes_downloaded: downloaded,
            bytes_total: total,
            supported: id.supported(),
            support_note: id.support_note().map(str::to_string),
            installed_version,
            installed_path: resolved
                .as_ref()
                .map(|tool| tool.path.display().to_string()),
            origin: resolved.map(|tool| tool.origin),
            error,
        }
    }

}

/// 解析顺序：显式配置（仅 ffmpeg）→ 托管副本 → `sidecars/` → `PATH`。
fn resolve_locked(guard: &Inner, id: ToolId) -> Option<ResolvedTool> {
    if id == ToolId::Ffmpeg {
        if let Some(path) = guard.ffmpeg_override.as_ref() {
            if path.is_file() {
                return Some(ResolvedTool {
                    path: path.clone(),
                    origin: ToolOrigin::Override,
                });
            }
        }
    }

    if let Some(dir) = managed_dir(&guard.root, id) {
        let exe = dir.join(id.exe_name());
        if exe.is_file() {
            return Some(ResolvedTool {
                path: exe,
                origin: ToolOrigin::Managed,
            });
        }
    }

    if !guard.system_lookup {
        return None;
    }

    let exe_name = id.exe_name();
    if let Some(path) = sidecars_dir()
        .map(|dir| dir.join(&exe_name))
        .filter(|candidate| candidate.is_file())
    {
        return Some(ResolvedTool {
            path,
            origin: ToolOrigin::Sidecar,
        });
    }

    find_in_path(&exe_name).map(|path| ResolvedTool {
        path,
        origin: ToolOrigin::Path,
    })
}

impl ToolManager {
    async fn probe_cached(&self, id: ToolId, exe: &Path) -> Option<String> {
        let key = exe.display().to_string();
        let stamp = file_stamp(exe);
        {
            let guard = self.inner.lock();
            if let Some((cached_stamp, cached)) = guard.probes.get(&key) {
                if *cached_stamp == stamp {
                    return Some(cached.clone());
                }
            }
        }
        let version = probe_version(exe, id.version_arg()).await?;
        self.inner
            .lock()
            .probes
            .insert(key, (stamp, version.clone()));
        Some(version)
    }

    // ---------------- 远端最新版 ----------------

    pub async fn check_latest(&self, id: ToolId) -> Result<ToolRelease> {
        if !id.supported() {
            return Err(ModelError::UnsupportedTool(id.as_str().to_string()));
        }
        let proxy = self.preferences().map(|p| p.github_proxy).unwrap_or_default();
        let client = http_client()?;

        tokio::time::timeout(QUERY_TIMEOUT, async {
            match id {
                ToolId::YtDlp => fetch_ytdlp_release(&client, &proxy, None).await,
                ToolId::Ffmpeg => fetch_ffmpeg_release(&client).await,
                ToolId::Whisper => fetch_whisper_release(&client, &proxy).await,
                ToolId::Aria2 => fetch_aria2_release(&client, &proxy, None).await,
                ToolId::GalleryDl => fetch_gallerydl_release(&client, None).await,
            }
        })
        .await
        .map_err(|_| ModelError::ReleaseUnavailable {
            tool: id.as_str().to_string(),
            reason: "查询最新版超时，检查网络或 GitHub 加速前缀".into(),
        })?
    }

    // ---------------- 安装 / 取消 / 卸载 ----------------

    /// 异步安装：立即返回，进度看 `status`。`version` 为空表示装最新版。
    pub fn start_install(self: &Arc<Self>, id: ToolId, version: Option<String>) -> Result<()> {
        if !id.supported() {
            return Err(ModelError::UnsupportedTool(id.as_str().to_string()));
        }
        // yt-dlp / aria2-next 可以按 tag 回装；ffmpeg 是 rolling 包，只有最新版。
        if id.archive() && version.as_deref().is_some_and(|v| !v.trim().is_empty()) {
            return Err(ModelError::ReleaseUnavailable {
                tool: id.as_str().to_string(),
                reason: "上游只提供最新版，无法指定版本安装".into(),
            });
        }

        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut guard = self.inner.lock();
            if let Some(existing) = guard.progress.get(id.as_str()) {
                if matches!(
                    existing.state,
                    ToolState::Downloading | ToolState::Extracting | ToolState::Verifying
                ) {
                    return Err(ModelError::AlreadyDownloading(id.as_str().to_string()));
                }
            }
            guard.cancel.insert(id.as_str().to_string(), cancel.clone());
            guard.progress.insert(
                id.as_str().to_string(),
                ToolProgress {
                    tool_id: id.as_str().to_string(),
                    state: ToolState::Downloading,
                    progress: 0.0,
                    bytes_downloaded: 0,
                    bytes_total: 0,
                    error: None,
                },
            );
        }

        let manager = Arc::clone(self);
        tokio::spawn(async move {
            let result = run_install(&manager, id, version, &cancel).await;
            manager.finish(id, result);
        });
        Ok(())
    }

    pub fn cancel_install(&self, id: ToolId) -> Result<()> {
        let guard = self.inner.lock();
        match guard.cancel.get(id.as_str()) {
            Some(flag) => {
                flag.store(true, Ordering::SeqCst);
                Ok(())
            }
            None => Err(ModelError::InvalidPreferences(format!(
                "没有进行中的安装: {}",
                id.as_str()
            ))),
        }
    }

    /// 只删托管副本；`sidecars/` 与 `PATH` 里的文件永不触碰。
    pub fn uninstall(&self, id: ToolId) -> Result<()> {
        {
            let guard = self.inner.lock();
            if let Some(flag) = guard.cancel.get(id.as_str()) {
                flag.store(true, Ordering::SeqCst);
            }
        }
        let base = self.root().join(id.as_str());
        if base.exists() {
            std::fs::remove_dir_all(&base).map_err(|error| {
                ModelError::InvalidPreferences(format!(
                    "删除失败（可能正在被占用，请稍后重试）: {error}"
                ))
            })?;
        }
        let mut guard = self.inner.lock();
        guard.progress.remove(id.as_str());
        guard.cancel.remove(id.as_str());
        Ok(())
    }

    fn set_progress(&self, progress: ToolProgress) {
        self.inner
            .lock()
            .progress
            .insert(progress.tool_id.clone(), progress);
    }

    fn finish(&self, id: ToolId, result: Result<String>) {
        let mut guard = self.inner.lock();
        guard.cancel.remove(id.as_str());
        let (state, error) = match result {
            Ok(_) => (ToolState::Ready, None),
            Err(ModelError::Cancelled) => (ToolState::Cancelled, Some("已取消".to_string())),
            Err(error) => (ToolState::Failed, Some(describe_error(&error))),
        };
        guard.progress.insert(
            id.as_str().to_string(),
            ToolProgress {
                tool_id: id.as_str().to_string(),
                state,
                progress: if state == ToolState::Ready { 1.0 } else { 0.0 },
                bytes_downloaded: 0,
                bytes_total: 0,
                error,
            },
        );
        // 装完清掉探测缓存里的旧条目，避免版本显示滞后。
        let prefix = id.as_str().to_string();
        guard.probes.retain(|path, _| !path.contains(&prefix));
    }
}

// ==================== 安装流水线 ====================

async fn run_install(
    manager: &Arc<ToolManager>,
    id: ToolId,
    version: Option<String>,
    cancel: &Arc<AtomicBool>,
) -> Result<String> {
    let wanted = version.as_deref().map(str::trim).filter(|v| !v.is_empty());

    let release = match (id, wanted) {
        (ToolId::YtDlp, Some(tag)) => {
            let proxy = manager
                .preferences()
                .map(|p| p.github_proxy)
                .unwrap_or_default();
            let client = http_client()?;
            fetch_ytdlp_release(&client, &proxy, Some(tag)).await?
        }
        (ToolId::Aria2, Some(tag)) => {
            let proxy = manager
                .preferences()
                .map(|p| p.github_proxy)
                .unwrap_or_default();
            let client = http_client()?;
            fetch_aria2_release(&client, &proxy, Some(tag)).await?
        }
        (ToolId::GalleryDl, Some(tag)) => {
            let client = http_client()?;
            fetch_gallerydl_release(&client, Some(tag)).await?
        }
        _ => manager.check_latest(id).await?,
    };

    install_release(manager, id, &release, cancel).await?;
    Ok(release.version)
}

/// 下载 + 校验 + 解压 + 烟测 + 切指针。失败时尽量不留下半成品。
async fn install_release(
    manager: &Arc<ToolManager>,
    id: ToolId,
    release: &ToolRelease,
    cancel: &Arc<AtomicBool>,
) -> Result<PathBuf> {
    let version_dir = sanitize_version(&release.version)?;
    let root = manager.root();
    let base = root.join(id.as_str());
    let dir = base.join(&version_dir);
    let existed = dir.exists();
    fs::create_dir_all(&dir).await?;

    let exe = dir.join(id.exe_name());
    let part = dir.join(format!("{}.part", id.exe_name()));

    let outcome = async {
        let client = http_client()?;
        let total_hint = release.size_bytes;
        manager.set_progress(ToolProgress {
            tool_id: id.as_str().to_string(),
            state: ToolState::Downloading,
            progress: 0.0,
            bytes_downloaded: 0,
            bytes_total: total_hint,
            error: None,
        });

        let (bytes, sha) = download_to_part(
            &client,
            &release.url,
            &part,
            cancel,
            |got, total| {
                let total = if total > 0 { total } else { total_hint };
                manager.set_progress(ToolProgress {
                    tool_id: id.as_str().to_string(),
                    state: ToolState::Downloading,
                    progress: if total > 0 {
                        (got as f32 / total as f32).min(0.94)
                    } else {
                        0.0
                    },
                    bytes_downloaded: got,
                    bytes_total: total,
                    error: None,
                });
            },
        )
        .await?;

        if let Some(expected) = release.sha256.as_deref() {
            if !sha.eq_ignore_ascii_case(expected) {
                return Err(ModelError::ChecksumMismatch {
                    path: part.clone(),
                    expected: expected.to_string(),
                    actual: sha,
                });
            }
        }

        if release.archive {
            manager.set_progress(ToolProgress {
                tool_id: id.as_str().to_string(),
                state: ToolState::Extracting,
                progress: 0.95,
                bytes_downloaded: bytes,
                bytes_total: bytes,
                error: None,
            });
            let zip_path = part.clone();
            let exe_name = id.exe_name();
            if id.bundles_runtime() {
                // 整包落地：exe 与同目录 DLL 必须在一起，不能再做成单文件。
                let dest = dir.clone();
                tokio::task::spawn_blocking(move || extract_bundle(&zip_path, &exe_name, &dest))
                    .await
                    .map_err(|error| ModelError::ReleaseUnavailable {
                        tool: id.as_str().to_string(),
                        reason: format!("解压任务失败: {error}"),
                    })??;
                let _ = fs::remove_file(&part).await;
            } else {
                let unpacked = dir.join(format!("{}.unpacked", id.exe_name()));
                let target = unpacked.clone();
                tokio::task::spawn_blocking(move || extract_executable(&zip_path, &exe_name, &target))
                    .await
                    .map_err(|error| ModelError::ReleaseUnavailable {
                        tool: id.as_str().to_string(),
                        reason: format!("解压任务失败: {error}"),
                    })??;
                let _ = fs::remove_file(&part).await;
                if exe.exists() {
                    let _ = fs::remove_file(&exe).await;
                }
                fs::rename(&unpacked, &exe).await?;
            }
        } else {
            if exe.exists() {
                fs::remove_file(&exe).await?;
            }
            fs::rename(&part, &exe).await?;
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755));
        }

        manager.set_progress(ToolProgress {
            tool_id: id.as_str().to_string(),
            state: ToolState::Verifying,
            progress: 0.98,
            bytes_downloaded: bytes,
            bytes_total: bytes,
            error: None,
        });

        // 烟测：跑得起来才算装好；ffmpeg 上游不给哈希，这一关就是完整性兜底。
        let probed = probe_version(&exe, id.version_arg())
            .await
            .ok_or_else(|| ModelError::ReleaseUnavailable {
                tool: id.as_str().to_string(),
                reason: "下载的文件无法执行 -version，可能已损坏".into(),
            })?;

        write_metadata(
            &dir,
            &ToolMetadata {
                id: id.as_str().to_string(),
                version: probed.clone(),
                release_version: release.version.clone(),
                sha256: release.sha256.clone(),
                source_url: release.url.clone(),
                installed_at: unix_now(),
            },
        )?;
        write_current(&base, &version_dir)?;
        cleanup_other_versions(&base, &version_dir);
        Ok::<String, ModelError>(probed)
    }
    .await;

    match outcome {
        Ok(_) => {
            manager.set_progress(ToolProgress {
                tool_id: id.as_str().to_string(),
                state: ToolState::Ready,
                progress: 1.0,
                bytes_downloaded: 0,
                bytes_total: 0,
                error: None,
            });
            Ok(exe)
        }
        Err(error) => {
            // 本次新建的目录整个删掉；复用已有目录时只清掉临时文件。
            if existed {
                let _ = fs::remove_file(&part).await;
            } else {
                let _ = fs::remove_dir_all(&dir).await;
            }
            Err(error)
        }
    }
}

/// 流式下载到 `.part`，边下边算 sha256；取消时删掉临时文件。
async fn download_to_part(
    client: &reqwest::Client,
    url: &str,
    part: &Path,
    cancel: &Arc<AtomicBool>,
    mut on_bytes: impl FnMut(u64, u64),
) -> Result<(u64, String)> {
    let response = client.get(url).send().await?.error_for_status()?;
    let total = response.content_length().unwrap_or(0);
    let mut stream = response.bytes_stream();
    let mut out = fs::File::create(part).await?;
    let mut hasher = Sha256::new();
    let mut got: u64 = 0;

    loop {
        if cancel.load(Ordering::SeqCst) {
            drop(out);
            let _ = fs::remove_file(part).await;
            return Err(ModelError::Cancelled);
        }
        let next = match tokio::time::timeout(DOWNLOAD_IDLE_TIMEOUT, stream.next()).await {
            Ok(next) => next,
            Err(_) => {
                drop(out);
                let _ = fs::remove_file(part).await;
                return Err(ModelError::ReleaseUnavailable {
                    tool: "download".to_string(),
                    reason: format!(
                        "下载停滞超过 {} 秒（已收到 {got} 字节）",
                        DOWNLOAD_IDLE_TIMEOUT.as_secs()
                    ),
                });
            }
        };
        let Some(chunk) = next else { break };
        let chunk = chunk?;
        out.write_all(&chunk).await?;
        hasher.update(&chunk);
        got += chunk.len() as u64;
        on_bytes(got, total);
    }
    out.flush().await?;
    drop(out);
    Ok((got, hex::encode(hasher.finalize())))
}

/// 从 gyan / BtbN 的 zip 里只抽 `bin/ffmpeg(.exe)`，其余不要。
fn extract_executable(zip_path: &Path, exe_name: &str, dest: &Path) -> Result<()> {
    let file = std::fs::File::open(zip_path)?;
    let mut archive = zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(|error| {
        ModelError::ReleaseUnavailable {
            tool: TOOL_FFMPEG.to_string(),
            reason: format!("zip 解析失败: {error}"),
        }
    })?;

    let wanted = exe_name.to_ascii_lowercase();
    let wanted_in_bin = format!("bin/{wanted}");

    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| {
            ModelError::ReleaseUnavailable {
                tool: TOOL_FFMPEG.to_string(),
                reason: format!("读取压缩包条目失败: {error}"),
            }
        })?;
        if entry.is_dir() {
            continue;
        }
        let name = entry
            .name()
            .map_err(|error| ModelError::ReleaseUnavailable {
                tool: TOOL_FFMPEG.to_string(),
                reason: format!("压缩包条目名非法: {error}"),
            })?
            .replace('\\', "/")
            .to_ascii_lowercase();
        if !(name == wanted || name.ends_with(&format!("/{wanted_in_bin}"))) {
            continue;
        }
        let mut out = std::fs::File::create(dest)?;
        std::io::copy(&mut entry, &mut out)?;
        return Ok(());
    }

    Err(ModelError::ReleaseUnavailable {
        tool: TOOL_FFMPEG.to_string(),
        reason: format!("压缩包里找不到 bin/{exe_name}"),
    })
}

/// 整包解压：把压缩包里「含 `exe_name` 的那个目录」下的可执行文件与 DLL **平铺**到 `dest`。
///
/// whisper 的 `Release/` 里有十几个 `ggml-cpu-*.dll` 变体（运行时按 CPU 指令集挑一个），
/// 不能挑着抽；其余无关 exe（bench / test-* / wchess）不落盘，省体积也少噪声。
fn extract_bundle(zip_path: &Path, exe_name: &str, dest: &Path) -> Result<()> {
    let file = std::fs::File::open(zip_path)?;
    let mut archive = zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(|error| {
        ModelError::ReleaseUnavailable {
            tool: TOOL_WHISPER.to_string(),
            reason: format!("zip 解析失败: {error}"),
        }
    })?;
    let wanted = exe_name.to_ascii_lowercase();

    // 第一趟：定位 exe，记下它所在目录（whisper 是 `Release/`，不同打包方式可能是根目录）。
    let mut prefix: Option<String> = None;
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|error| ModelError::ReleaseUnavailable {
            tool: TOOL_WHISPER.to_string(),
            reason: format!("读取压缩包条目失败: {error}"),
        })?;
        if entry.is_dir() {
            continue;
        }
        let name = entry
            .name()
            .map_err(|error| ModelError::ReleaseUnavailable {
                tool: TOOL_WHISPER.to_string(),
                reason: format!("压缩包条目名非法: {error}"),
            })?
            .replace('\\', "/");
        let lower = name.to_ascii_lowercase();
        if lower == wanted || lower.ends_with(&format!("/{wanted}")) {
            prefix = Some(match name.rfind('/') {
                Some(cut) => name[..=cut].to_string(),
                None => String::new(),
            });
            break;
        }
    }

    let prefix = prefix.ok_or_else(|| ModelError::ReleaseUnavailable {
        tool: TOOL_WHISPER.to_string(),
        reason: format!("压缩包里找不到 {exe_name}"),
    })?;

    // 第二趟：同一目录下的 exe / dll 全部平铺到 dest。
    let mut written = 0usize;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| ModelError::ReleaseUnavailable {
            tool: TOOL_WHISPER.to_string(),
            reason: format!("读取压缩包条目失败: {error}"),
        })?;
        if entry.is_dir() {
            continue;
        }
        let raw = entry
            .name()
            .map_err(|error| ModelError::ReleaseUnavailable {
                tool: TOOL_WHISPER.to_string(),
                reason: format!("压缩包条目名非法: {error}"),
            })?
            .replace('\\', "/");
        if !raw.starts_with(&prefix) {
            continue;
        }
        let leaf = &raw[prefix.len()..];
        if leaf.is_empty() || leaf.contains('/') {
            continue;
        }
        let lower = leaf.to_ascii_lowercase();
        let keep = lower == wanted || lower.ends_with(".dll");
        if !keep {
            continue;
        }
        let out_path = dest.join(leaf);
        let mut out = std::fs::File::create(&out_path)?;
        std::io::copy(&mut entry, &mut out)?;
        written += 1;
    }

    if written == 0 {
        return Err(ModelError::ReleaseUnavailable {
            tool: TOOL_WHISPER.to_string(),
            reason: "解压后没有产出任何文件".into(),
        });
    }
    Ok(())
}

// ==================== 远端查询 ====================

/// 注意：**不要**设总超时。ffmpeg 包 119MB，慢网下几十分钟都正常；
/// 传输层的卡死由 `download_to_part` 的空闲超时负责，查询类请求各自加超时。
fn http_client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .user_agent("hdm-assets/model-runtime")
        .redirect(reqwest::redirect::Policy::limited(10))
        .connect_timeout(Duration::from_secs(20))
        .build()?)
}

/// gh-proxy 风格的前缀：`{proxy}/{原始地址}`。只对 GitHub 域名生效。
pub fn apply_proxy(url: &str, proxy: &str) -> String {
    let proxy = proxy.trim().trim_end_matches('/');
    if proxy.is_empty() {
        return url.to_string();
    }
    if url.starts_with("https://github.com/") || url.starts_with("https://api.github.com/") {
        format!("{proxy}/{url}")
    } else {
        url.to_string()
    }
}

async fn fetch_gallerydl_release(
    client: &reqwest::Client,
    tag: Option<&str>,
) -> Result<ToolRelease> {
    let url = match tag {
        Some(tag) => format!("{GALLERYDL_TAG_API}/{}", encode_tag(tag)),
        None => GALLERYDL_LATEST_API.to_string(),
    };
    // Codeberg 国内通常可达，不走 GitHub 加速前缀。
    let response = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await?
        .error_for_status()?;
    let json: serde_json::Value = response.json().await?;
    pick_gallerydl_release(&json)
}

fn pick_gallerydl_release(json: &serde_json::Value) -> Result<ToolRelease> {
    let version = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_GALLERYDL.to_string(),
            reason: "Codeberg 响应里没有 tag_name".into(),
        })?
        .trim_start_matches('v')
        .to_string();

    let asset_name = ToolId::GalleryDl.asset_name();
    let assets = json
        .get("assets")
        .and_then(|v| v.as_array())
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_GALLERYDL.to_string(),
            reason: "Codeberg 响应里没有 assets".into(),
        })?;

    let asset = assets
        .iter()
        .find(|asset| asset.get("name").and_then(|v| v.as_str()) == Some(asset_name))
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_GALLERYDL.to_string(),
            reason: format!("release {version} 里没有 {asset_name}"),
        })?;

    let download = asset
        .get("browser_download_url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_GALLERYDL.to_string(),
            reason: "资产缺少下载地址".into(),
        })?;

    Ok(ToolRelease {
        version,
        url: download.to_string(),
        size_bytes: asset.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
        sha256: None,
        archive: false,
        published_at: json
            .get("published_at")
            .or_else(|| json.get("created_at"))
            .and_then(|v| v.as_str())
            .map(str::to_string),
    })
}

async fn fetch_aria2_release(
    client: &reqwest::Client,
    proxy: &str,
    tag: Option<&str>,
) -> Result<ToolRelease> {
    let url = match tag {
        Some(tag) => format!("{ARIA2_TAG_API}/{}", encode_tag(tag)),
        None => ARIA2_LATEST_API.to_string(),
    };
    let response = client
        .get(apply_proxy(&url, proxy))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await?
        .error_for_status()?;
    let json: serde_json::Value = response.json().await?;
    pick_aria2_release(&json, proxy)
}

fn pick_aria2_release(json: &serde_json::Value, proxy: &str) -> Result<ToolRelease> {
    let version = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_ARIA2.to_string(),
            reason: "GitHub 响应里没有 tag_name".into(),
        })?
        .trim_start_matches('v')
        .to_string();

    let suffix = ToolId::Aria2.aria2_asset_suffix().ok_or_else(|| {
        ModelError::ReleaseUnavailable {
            tool: TOOL_ARIA2.to_string(),
            reason: "当前平台没有对应的 aria2-next 资产".into(),
        }
    })?;

    let assets = json
        .get("assets")
        .and_then(|v| v.as_array())
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_ARIA2.to_string(),
            reason: "GitHub 响应里没有 assets".into(),
        })?;

    let asset = assets
        .iter()
        .find(|asset| {
            asset
                .get("name")
                .and_then(|v| v.as_str())
                .is_some_and(|name| name.starts_with("aria2-next-") && name.ends_with(suffix))
        })
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_ARIA2.to_string(),
            reason: format!("release {version} 里没有 *-{suffix}"),
        })?;

    let download = asset
        .get("browser_download_url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_ARIA2.to_string(),
            reason: "资产缺少下载地址".into(),
        })?;

    Ok(ToolRelease {
        version,
        url: apply_proxy(download, proxy),
        size_bytes: asset.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
        sha256: asset
            .get("digest")
            .and_then(|v| v.as_str())
            .and_then(|raw| raw.strip_prefix("sha256:"))
            .map(|hex| hex.to_ascii_lowercase()),
        archive: false,
        published_at: json
            .get("published_at")
            .and_then(|v| v.as_str())
            .map(str::to_string),
    })
}

async fn fetch_ytdlp_release(
    client: &reqwest::Client,
    proxy: &str,
    tag: Option<&str>,
) -> Result<ToolRelease> {
    let url = match tag {
        Some(tag) => format!("{YTDLP_TAG_API}/{}", encode_tag(tag)),
        None => YTDLP_LATEST_API.to_string(),
    };
    let response = client
        .get(apply_proxy(&url, proxy))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await?
        .error_for_status()?;
    let json: serde_json::Value = response.json().await?;

    let version = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_YTDLP.to_string(),
            reason: "GitHub 响应里没有 tag_name".into(),
        })?
        .to_string();

    let asset_name = ToolId::YtDlp.asset_name();
    let assets = json
        .get("assets")
        .and_then(|v| v.as_array())
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_YTDLP.to_string(),
            reason: "GitHub 响应里没有 assets".into(),
        })?;

    let asset = assets
        .iter()
        .find(|asset| asset.get("name").and_then(|v| v.as_str()) == Some(asset_name))
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_YTDLP.to_string(),
            reason: format!("release {version} 里没有 {asset_name}"),
        })?;

    let download = asset
        .get("browser_download_url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_YTDLP.to_string(),
            reason: "资产缺少下载地址".into(),
        })?;

    Ok(ToolRelease {
        version,
        url: apply_proxy(download, proxy),
        size_bytes: asset.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
        // GitHub 新版资产带 digest: "sha256:..."; 老版本没有就退化为烟测兜底。
        sha256: asset
            .get("digest")
            .and_then(|v| v.as_str())
            .and_then(|raw| raw.strip_prefix("sha256:"))
            .map(|hex| hex.to_ascii_lowercase()),
        archive: false,
        published_at: json
            .get("published_at")
            .and_then(|v| v.as_str())
            .map(str::to_string),
    })
}

/// 在最近若干个 release 里挑第一个带 `whisper-bin-x64.zip` 的。
///
/// 上游把二进制挂在 build 号 tag（`b5907`…）上，而 `releases/latest` 指向语义版本 tag，
/// 那些 tag 的 assets 是空的 —— 所以不能只查 `/releases/latest`，否则「检查更新」永远
/// 拿不到下载地址。
async fn fetch_whisper_release(client: &reqwest::Client, proxy: &str) -> Result<ToolRelease> {
    let url = format!("{WHISPER_RELEASES_API}?per_page={WHISPER_RELEASE_SCAN}");
    let response = client
        .get(apply_proxy(&url, proxy))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await?
        .error_for_status()?;
    let releases: serde_json::Value = response.json().await?;
    pick_whisper_release(&releases, proxy)
}

/// 从 GitHub 的 release 数组里挑第一个带 `whisper-bin-x64.zip` 的。
///
/// 抽成纯函数是为了能单测：上游的「语义版本 tag 不带资产、build 号 tag 才带」这个形状
/// 光靠读代码看不出来，必须有一份真实响应结构做断言。
fn pick_whisper_release(releases: &serde_json::Value, proxy: &str) -> Result<ToolRelease> {
    let releases = releases
        .as_array()
        .ok_or_else(|| ModelError::ReleaseUnavailable {
            tool: TOOL_WHISPER.to_string(),
            reason: "GitHub 响应不是数组".into(),
        })?;

    let asset_name = ToolId::Whisper.asset_name();
    let mut saw_tag_without_asset = false;
    for release in releases {
        let version = release
            .get("tag_name")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let Some(asset) = release
            .get("assets")
            .and_then(|v| v.as_array())
            .and_then(|assets| {
                assets
                    .iter()
                    .find(|asset| asset.get("name").and_then(|v| v.as_str()) == Some(asset_name))
            })
        else {
            saw_tag_without_asset = true;
            continue;
        };

        let download = asset
            .get("browser_download_url")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ModelError::ReleaseUnavailable {
                tool: TOOL_WHISPER.to_string(),
                reason: "资产缺少下载地址".into(),
            })?;

        return Ok(ToolRelease {
            version,
            url: apply_proxy(download, proxy),
            size_bytes: asset.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
            sha256: asset
                .get("digest")
                .and_then(|v| v.as_str())
                .and_then(|raw| raw.strip_prefix("sha256:"))
                .map(|hex| hex.to_ascii_lowercase()),
            archive: true,
            published_at: release
                .get("published_at")
                .and_then(|v| v.as_str())
                .map(str::to_string),
        });
    }

    Err(ModelError::ReleaseUnavailable {
        tool: TOOL_WHISPER.to_string(),
        reason: if saw_tag_without_asset {
            format!("最近 {WHISPER_RELEASE_SCAN} 个 release 里都没有 {asset_name}")
        } else {
            "GitHub 没有返回任何 release".to_string()
        },
    })
}

async fn fetch_ffmpeg_release(client: &reqwest::Client) -> Result<ToolRelease> {
    // gyan.dev 用 303 跳到带版本号的包名，从最终 URL 反推版本，不额外读 119MB。
    let response = client.head(FFMPEG_WINDOWS_ZIP).send().await?.error_for_status()?;
    let final_name = response
        .url()
        .path_segments()
        .and_then(|mut segments| segments.next_back())
        .unwrap_or_default()
        .to_string();
    let version = version_from_ffmpeg_package(&final_name).ok_or_else(|| {
        ModelError::ReleaseUnavailable {
            tool: TOOL_FFMPEG.to_string(),
            reason: format!("无法从 {final_name} 解析版本号"),
        }
    })?;

    // HEAD 在部分服务端（gyan 的 HTTP/2）不给 Content-Length，退一步用 Range 探总量。
    let mut size_bytes = response.content_length().unwrap_or(0);
    if size_bytes == 0 {
        if let Ok(probe) = client
            .get(FFMPEG_WINDOWS_ZIP)
            .header(reqwest::header::RANGE, "bytes=0-0")
            .send()
            .await
        {
            size_bytes = probe
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.rsplit('/').next())
                .and_then(|total| total.trim().parse::<u64>().ok())
                .unwrap_or(0);
        }
    }

    Ok(ToolRelease {
        version,
        url: FFMPEG_WINDOWS_ZIP.to_string(),
        size_bytes,
        sha256: None,
        archive: true,
        published_at: None,
    })
}

/// `ffmpeg-9.1-essentials_build.zip` → `9.1`。
fn version_from_ffmpeg_package(file_name: &str) -> Option<String> {
    let rest = file_name.strip_prefix("ffmpeg-")?;
    let version: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    if version.is_empty() || !version.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    Some(version)
}

fn encode_tag(tag: &str) -> String {
    // tag 都是 2026.11.23 这种，做最小转义即可。
    tag.chars()
        .map(|c| match c {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '.' | '-' | '_' => c.to_string(),
            other => other.to_string(),
        })
        .collect()
}

// ==================== 版本字符串 ====================

/// 归一化成纯数字段：`9.1-essentials_build-www.gyan.dev` → `9.1`。
pub fn normalize_version(raw: &str) -> String {
    let trimmed = raw.trim();
    // ffmpeg 的首行形如 `ffmpeg version 9.1-essentials_build-www.gyan.dev ...`；
    // whisper-cli 则是 `whisper.cpp version: 1.9.6`（带冒号），不特判会把
    // `whisper.cpp` 整个当成版本号写进 tool.json，设置页显示成产品名。
    let body = if let Some((_, rest)) = trimmed.split_once("version:") {
        rest.trim()
    } else {
        trimmed.strip_prefix("ffmpeg version ").unwrap_or(trimmed)
    };
    let token = body.split_whitespace().next().unwrap_or(body);
    let version: String = token
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    if version.is_empty() {
        token.to_string()
    } else {
        version.trim_end_matches('.').to_string()
    }
}

/// `candidate` 是否比 `current` 新（逐段数值比较，缺位按 0）。
pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    let left = normalize_version(candidate);
    let right = normalize_version(current);
    let mut left_parts = left.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    let mut right_parts = right.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    loop {
        match (left_parts.next(), right_parts.next()) {
            (None, None) => return false,
            (Some(l), None) => return l > 0,
            // candidate 的段数更少，缺的位按 0 算，不可能更新。
            (None, Some(_)) => return false,
            (Some(l), Some(r)) => {
                if l != r {
                    return l > r;
                }
            }
        }
    }
}

// ==================== 杂项 ====================

fn sanitize_version(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('.')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err(ModelError::InvalidPreferences(format!(
            "版本号不合法: {raw}"
        )));
    }
    Ok(trimmed.to_string())
}

fn sidecars_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()?
        .parent()
        .map(|dir| dir.join("sidecars"))
}

fn find_in_path(exe_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    std::env::split_paths(&path_var)
        .map(|dir| dir.join(exe_name))
        .find(|candidate| candidate.is_file())
}

/// 修改时间戳（纳秒）。用秒会在「同一秒内装两次」时比不出新旧，兜底选版本会选错。
fn file_stamp(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|delta| delta.as_nanos().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

/// 安装失败的原因：网络类错误要告诉用户下一步做什么，别只丢一句 reqwest 的英文。
fn describe_error(error: &ModelError) -> String {
    match error {
        ModelError::Http(_) => format!(
            "{error}（网络不可达：检查本机代理，或到设置里填 GitHub 加速前缀后重试）"
        ),
        ModelError::ChecksumMismatch { .. } => {
            "下载内容校验失败（sha256 与上游不一致），可能被网络中间层改写；请重试或换一个加速前缀".to_string()
        }
        other => other.to_string(),
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|delta| delta.as_secs())
        .unwrap_or(0)
}

/// `current` 指针 + 「指针丢了就取最新的版本目录」的兜底。
fn managed_dir(root: &Path, id: ToolId) -> Option<PathBuf> {
    let base = root.join(id.as_str());
    if !base.is_dir() {
        return None;
    }
    let exe_name = id.exe_name();
    if let Ok(text) = std::fs::read_to_string(base.join("current")) {
        let name = text.trim();
        if !name.is_empty() {
            let dir = base.join(name);
            if dir.join(&exe_name).is_file() {
                return Some(dir);
            }
        }
    }

    let mut best: Option<(u64, PathBuf)> = None;
    let entries = std::fs::read_dir(&base).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() || !path.join(&exe_name).is_file() {
            continue;
        }
        let stamp = file_stamp(&path);
        let newer = match &best {
            None => true,
            Some((known, known_path)) => {
                stamp > *known
                    || (stamp == *known
                        && is_newer_version(
                            path.file_name().and_then(|name| name.to_str()).unwrap_or(""),
                            known_path
                                .file_name()
                                .and_then(|name| name.to_str())
                                .unwrap_or(""),
                        ))
            }
        };
        if newer {
            best = Some((stamp, path));
        }
    }
    best.map(|(_, path)| path)
}

fn write_current(base: &Path, version: &str) -> Result<()> {
    let pointer = base.join("current");
    let temp = base.join("current.tmp");
    std::fs::write(&temp, version)?;
    // Windows 上 rename 到已存在的文件会失败，先删旧的。
    if pointer.exists() {
        let _ = std::fs::remove_file(&pointer);
    }
    std::fs::rename(&temp, &pointer)?;
    Ok(())
}

fn write_metadata(dir: &Path, metadata: &ToolMetadata) -> Result<()> {
    std::fs::write(
        dir.join("tool.json"),
        serde_json::to_vec_pretty(metadata)?,
    )?;
    Ok(())
}

/// 只保留当前版本，旧目录尽力删除（正被占用就留着）。
fn cleanup_other_versions(base: &Path, keep: &str) {
    let Ok(entries) = std::fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        if path.file_name().and_then(|name| name.to_str()) == Some(keep) {
            continue;
        }
        let _ = std::fs::remove_dir_all(&path);
    }
}

/// 读托管副本的安装记录；坏文件就当没有。
async fn read_managed_version(exe: &Path) -> Option<String> {
    let dir = exe.parent()?;
    let text = fs::read_to_string(dir.join("tool.json")).await.ok()?;
    let metadata: ToolMetadata = serde_json::from_str(&text).ok()?;
    Some(metadata.version)
}

/// 跑一次 `-version` / `--version` 取版本号；失败返回 `None`。
pub async fn probe_version(exe: &Path, arg: &str) -> Option<String> {
    let mut command = tokio::process::Command::new(exe);
    command
        .arg(arg)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let output = tokio::time::timeout(PROBE_TIMEOUT, command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let first_line = stdout.lines().find(|line| !line.trim().is_empty())?;
    let version = normalize_version(first_line);
    if version.is_empty() {
        None
    } else {
        Some(version)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whisper_tool_metadata_matches_upstream_layout() {
        let id = ToolId::Whisper;
        assert_eq!(id.as_str(), "whisper");
        assert_eq!(ToolId::parse("whisper"), Some(id));
        // 上游包里的可执行文件叫 whisper-cli；zip 里是 Release/whisper-cli.exe。
        assert_eq!(id.exe_name(), if cfg!(windows) { "whisper-cli.exe" } else { "whisper-cli" });
        assert_eq!(id.asset_name(), "whisper-bin-x64.zip");
        assert!(id.archive(), "whisper 是 zip 包");
        assert!(
            id.bundles_runtime(),
            "whisper-cli 依赖同目录 DLL，必须整包解压"
        );
        // ffmpeg / yt-dlp 仍然走「只抽一个可执行文件」的老路径。
        assert!(!ToolId::Ffmpeg.bundles_runtime());
        assert!(!ToolId::YtDlp.bundles_runtime());
        assert_eq!(ToolId::ALL.len(), 5);
    }

    #[test]
    fn extract_bundle_keeps_exe_and_dlls_only() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;

        let dir = std::env::temp_dir().join(format!("mf-bundle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let zip_path = dir.join("bundle.zip");

        // 造一个形状与上游一致的包：Release/ 下 exe + dll + 无关 exe。
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
        let opts = SimpleFileOptions::default();
        for (name, body) in [
            ("Release/whisper-cli.exe", "exe"),
            ("Release/whisper.dll", "dll-whisper"),
            ("Release/ggml-cpu-haswell.dll", "dll-cpu"),
            ("Release/bench.exe", "junk"),
            ("README.md", "junk"),
        ] {
            writer.start_file(name, opts).unwrap();
            writer.write_all(body.as_bytes()).unwrap();
        }
        writer.finish().unwrap();

        let dest = dir.join("out");
        std::fs::create_dir_all(&dest).unwrap();
        extract_bundle(&zip_path, "whisper-cli.exe", &dest).unwrap();

        let mut names: Vec<String> = std::fs::read_dir(&dest)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        // exe 与两个 dll 平铺在根目录；无关的 bench.exe / README 不落盘。
        assert_eq!(names, vec!["ggml-cpu-haswell.dll", "whisper-cli.exe", "whisper.dll"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn extract_bundle_reports_missing_executable() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;

        let dir = std::env::temp_dir().join(format!("mf-bundle-miss-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let zip_path = dir.join("bundle.zip");
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
        writer
            .start_file("Release/other.exe", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"x").unwrap();
        writer.finish().unwrap();

        let dest = dir.join("out");
        std::fs::create_dir_all(&dest).unwrap();
        let error = extract_bundle(&zip_path, "whisper-cli.exe", &dest).unwrap_err();
        assert!(error.to_string().contains("whisper-cli.exe"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pick_aria2_release_matches_platform_suffix() {
        let json: serde_json::Value = serde_json::json!({
            "tag_name": "v3.1.3",
            "published_at": "2026-11-30T00:00:00Z",
            "assets": [
                {
                    "name": "aria2-next-3.1.3-windows-x86_64.exe",
                    "size": 17_000_000,
                    "digest": "sha256:abcd",
                    "browser_download_url": "https://github.com/AnInsomniacy/aria2-next/releases/download/v3.1.3/aria2-next-3.1.3-windows-x86_64.exe"
                },
                {
                    "name": "aria2-next-3.1.3-linux-x86_64",
                    "size": 18_000_000,
                    "browser_download_url": "https://github.com/AnInsomniacy/aria2-next/releases/download/v3.1.3/aria2-next-3.1.3-linux-x86_64"
                }
            ]
        });
        let release = pick_aria2_release(&json, "").unwrap();
        assert_eq!(release.version, "3.1.3");
        assert!(release.url.contains("aria2-next-3.1.3-"));
        assert!(!release.archive);
    }

    #[test]
    fn pick_whisper_release_skips_tags_without_assets() {
        // 真实形状：releases/latest 指向语义版本 tag，assets 为空；
        // 二进制挂在 build 号 tag 上。挑的时候必须往后翻。
        let json: serde_json::Value = serde_json::from_str(
            r#"[
              {"tag_name":"v1.9.6","assets":[],"published_at":"2026-11-25T00:00:00Z"},
              {"tag_name":"b5907","assets":[
                 {"name":"whisper-bin-Win32.zip","size":5742070,"digest":"sha256:aa","browser_download_url":"https://github.com/x/Win32.zip"},
                 {"name":"whisper-bin-x64.zip","size":9168428,"digest":"sha256:ECCA07B2","browser_download_url":"https://github.com/x/x64.zip"}
              ],"published_at":"2026-11-20T15:48:53Z"}
            ]"#,
        )
        .unwrap();
        let release = pick_whisper_release(&json, "").unwrap();
        assert_eq!(release.version, "b5907");
        assert_eq!(release.url, "https://github.com/x/x64.zip");
        assert_eq!(release.size_bytes, 9_168_428);
        // digest 统一小写，方便与本地 sha256 直接比对。
        assert_eq!(release.sha256.as_deref(), Some("ecca07b2"));
        assert!(release.archive);
    }

    #[test]
    fn pick_whisper_release_errors_when_no_asset_anywhere() {
        let json: serde_json::Value =
            serde_json::from_str(r#"[{"tag_name":"v1.9.6","assets":[]}]"#).unwrap();
        let error = pick_whisper_release(&json, "").unwrap_err();
        let text = error.to_string();
        assert!(text.contains("whisper-bin-x64.zip"), "错误信息要说清缺什么: {text}");
    }

    #[test]
    fn pick_whisper_release_applies_github_proxy() {
        let json: serde_json::Value = serde_json::from_str(
            r#"[{"tag_name":"b1","assets":[{"name":"whisper-bin-x64.zip","size":1,
                "browser_download_url":"https://github.com/g/x.zip"}]}]"#,
        )
        .unwrap();
        let release = pick_whisper_release(&json, "https://gh-proxy.com").unwrap();
        assert_eq!(release.url, "https://gh-proxy.com/https://github.com/g/x.zip");
    }

    #[test]
    fn normalize_version_keeps_numeric_prefix() {
        // ffmpeg 的版本行带构建信息，比对前必须砍掉。
        assert_eq!(
            normalize_version("ffmpeg version 9.1-essentials_build-www.gyan.dev Copyright"),
            "9.1"
        );
        assert_eq!(normalize_version("2026.11.23"), "2026.11.23");
        assert_eq!(normalize_version("7.1"), "7.1");
    }

    #[test]
    fn normalize_version_handles_whisper_cpp_version_line() {
        // whisper-cli --version 输出 `whisper.cpp version: 1.9.6`：
        // 冒号后才是版本号，不能把产品名当版本。
        assert_eq!(normalize_version("whisper.cpp version: 1.9.6"), "1.9.6");
        assert_eq!(normalize_version("whisper.cpp version: 1.9.6\n"), "1.9.6");
        // 原有形状不受影响。
        assert_eq!(
            normalize_version("ffmpeg version 9.1-essentials_build-www.gyan.dev Copyright"),
            "9.1"
        );
        assert_eq!(normalize_version("2026.07.04"), "2026.07.04");
    }

    #[test]
    fn is_newer_version_compares_numerically() {
        assert!(is_newer_version("9.1", "7.1"));
        assert!(is_newer_version("2026.11.23", "2026.09.05"));
        assert!(!is_newer_version("2026.11.23", "2026.11.23"));
        assert!(!is_newer_version("7.1", "9.1"));
        // 段数少的按 0 补齐：9.1 == 9.1.0
        assert!(!is_newer_version("9.1", "9.1.0"));
        assert!(is_newer_version("9.1.1", "9.1"));
    }

    #[test]
    fn apply_proxy_only_touches_github() {
        let proxy = "https://gh-proxy.com/";
        assert_eq!(
            apply_proxy("https://github.com/yt-dlp/yt-dlp/releases/download/1/a.exe", proxy),
            "https://gh-proxy.com/https://github.com/yt-dlp/yt-dlp/releases/download/1/a.exe"
        );
        assert_eq!(
            apply_proxy("https://www.gyan.dev/ffmpeg.zip", proxy),
            "https://www.gyan.dev/ffmpeg.zip"
        );
        assert_eq!(apply_proxy("https://github.com/x/y", ""), "https://github.com/x/y");
    }

    #[test]
    fn version_from_package_name() {
        assert_eq!(
            version_from_ffmpeg_package("ffmpeg-9.1-essentials_build.zip").as_deref(),
            Some("9.1")
        );
        assert!(version_from_ffmpeg_package("ffmpeg-release-essentials.zip").is_none());
    }

    #[test]
    fn sanitize_version_rejects_path_tricks() {
        assert!(sanitize_version("../etc").is_err());
        assert!(sanitize_version("").is_err());
        assert!(sanitize_version("2026.11.23").is_ok());
    }

    fn write_managed(root: &Path, version: &str, body: &str) -> PathBuf {
        let dir = root.join(TOOL_YTDLP).join(version);
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join(ToolId::YtDlp.exe_name());
        std::fs::write(&exe, body).unwrap();
        std::fs::write(
            dir.join("tool.json"),
            serde_json::to_vec(&ToolMetadata {
                id: TOOL_YTDLP.to_string(),
                version: version.to_string(),
                release_version: version.to_string(),
                sha256: None,
                source_url: "http://example".into(),
                installed_at: 0,
            })
            .unwrap(),
        )
        .unwrap();
        exe
    }

    #[tokio::test]
    async fn status_reports_managed_copy_and_version() {
        let dir = tempfile::tempdir().unwrap();
        let manager = ToolManager::new(dir.path(), None);
        let exe = write_managed(dir.path(), "2026.11.23", "fake");
        std::fs::write(
            dir.path().join(TOOL_YTDLP).join("current"),
            "2026.11.23",
        )
        .unwrap();

        let status = manager.status(ToolId::YtDlp).await;
        assert_eq!(status.state, ToolState::Ready);
        assert_eq!(status.origin, Some(ToolOrigin::Managed));
        assert_eq!(status.installed_version.as_deref(), Some("2026.11.23"));
        assert_eq!(
            status.installed_path.as_deref(),
            Some(exe.display().to_string().as_str())
        );
        assert!(manager.executable(ToolId::YtDlp).is_some());
    }

    #[tokio::test]
    async fn failed_update_keeps_ready_when_a_copy_exists() {
        let dir = tempfile::tempdir().unwrap();
        let manager = ToolManager::new(dir.path(), None);
        write_managed(dir.path(), "2026.07.04", "fake");
        std::fs::write(dir.path().join(TOOL_YTDLP).join("current"), "2026.07.04").unwrap();

        manager.set_progress(ToolProgress {
            tool_id: TOOL_YTDLP.to_string(),
            state: ToolState::Failed,
            progress: 0.0,
            bytes_downloaded: 0,
            bytes_total: 0,
            error: Some("下载内容校验失败".into()),
        });

        let status = manager.status(ToolId::YtDlp).await;
        // 更新失败但旧副本还能用：不能把整个工具显示成「失败」。
        assert_eq!(status.state, ToolState::Ready);
        assert_eq!(status.installed_version.as_deref(), Some("2026.07.04"));
        assert!(status
            .error
            .as_deref()
            .unwrap_or_default()
            .starts_with("上次安装失败"));

        // 一份副本都没有时，失败就是失败。
        let empty_root = dir.path().join("empty-tools");
        let empty = ToolManager::new(&empty_root, None).with_system_lookup(false);
        empty.set_progress(ToolProgress {
            tool_id: TOOL_YTDLP.to_string(),
            state: ToolState::Failed,
            progress: 0.0,
            bytes_downloaded: 0,
            bytes_total: 0,
            error: Some("网络不可达".into()),
        });
        let status = empty.status(ToolId::YtDlp).await;
        assert_eq!(status.state, ToolState::Failed);
        assert_eq!(status.error.as_deref(), Some("网络不可达"));
    }

    #[tokio::test]
    async fn missing_pointer_falls_back_to_newest_dir() {
        let dir = tempfile::tempdir().unwrap();
        let manager = ToolManager::new(dir.path(), None);
        let old = write_managed(dir.path(), "2025.01.01", "old");
        let new = write_managed(dir.path(), "2026.11.23", "new");
        // current 丢了（用户手删、异常退出），不能因此判成「未安装」。
        std::thread::sleep(std::time::Duration::from_millis(20));
        let status = manager.status(ToolId::YtDlp).await;
        assert_eq!(status.state, ToolState::Ready);
        let resolved = manager.resolve(ToolId::YtDlp).unwrap();
        assert_eq!(resolved.path, new);
        assert_ne!(old, new);
    }

    #[tokio::test]
    async fn managed_copy_wins_over_path_and_override_wins_over_managed() {
        let dir = tempfile::tempdir().unwrap();
        let manager = ToolManager::new(dir.path(), None);
        let managed = write_managed(dir.path(), "2026.11.23", "fake");
        std::fs::write(dir.path().join(TOOL_YTDLP).join("current"), "2026.11.23").unwrap();

        // 托管副本必须压过系统 PATH（开发机 PATH 里通常有 ffmpeg / 但未必有 yt-dlp，
        // 这里只看 yt-dlp 的托管分支是否被选中即可）。
        let resolved = manager.resolve(ToolId::YtDlp).unwrap();
        assert_eq!(resolved.origin, ToolOrigin::Managed);
        assert_eq!(resolved.path, managed);

        // 显式配置只对 ffmpeg 生效，且优先级最高。
        let explicit = dir.path().join("custom-ffmpeg.exe");
        std::fs::write(&explicit, "fake").unwrap();
        let with_override = ToolManager::new(dir.path(), Some(explicit.clone()));
        let resolved = with_override.resolve(ToolId::Ffmpeg).unwrap();
        assert_eq!(resolved.origin, ToolOrigin::Override);
        assert_eq!(resolved.path, explicit);

        // 关掉系统查找后，没有托管副本就是 None。
        let isolated =
            ToolManager::new(dir.path().join("empty"), None).with_system_lookup(false);
        assert!(isolated.resolve(ToolId::YtDlp).is_none());
        assert!(isolated.resolve(ToolId::Ffmpeg).is_none());
    }

    #[tokio::test]
    async fn uninstall_only_removes_managed_dir() {
        let dir = tempfile::tempdir().unwrap();
        let manager = ToolManager::new(dir.path(), None);
        write_managed(dir.path(), "2026.11.23", "fake");
        manager.uninstall(ToolId::YtDlp).unwrap();
        assert!(!dir.path().join(TOOL_YTDLP).exists());
    }

    #[test]
    fn extract_picks_bin_executable_from_zip() {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("ffmpeg.zip");
        {
            let file = std::fs::File::create(&zip_path).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            writer.start_file("ffmpeg-9.1-essentials_build/README.txt", options).unwrap();
            std::io::Write::write_all(&mut writer, b"readme").unwrap();
            writer
                .start_file("ffmpeg-9.1-essentials_build/bin/ffmpeg.exe", options)
                .unwrap();
            std::io::Write::write_all(&mut writer, b"MZ-fake-binary").unwrap();
            writer.finish().unwrap();
        }

        let dest = dir.path().join("ffmpeg.exe");
        extract_executable(&zip_path, "ffmpeg.exe", &dest).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"MZ-fake-binary");
    }

    /// 解压分支的完整链路：下载 zip → 解压出可执行文件 → 烟测版本 → 写指针。
    ///
    /// 用系统里的 yt-dlp 当「真实可执行文件」构造 zip（23MB，比拿 119MB 的 ffmpeg 做夹具轻），
    /// 走的是同一段 archive 代码；没有 yt-dlp 的环境直接跳过。
    #[tokio::test]
    async fn archive_pipeline_extracts_probes_and_switches_pointer() {
        use axum::{routing::get, Router};
        use tokio::sync::oneshot;

        let Some(system) = find_in_path(&ToolId::YtDlp.exe_name()) else {
            eprintln!("skip: 系统里没有 yt-dlp，跳过解压链路测试");
            return;
        };
        let payload = std::fs::read(&system).unwrap();

        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("fixture.zip");
        {
            let file = std::fs::File::create(&zip_path).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            writer
                .start_file("yt-dlp-9999.01.01/bin/yt-dlp.exe", options)
                .unwrap();
            std::io::Write::write_all(&mut writer, &payload).unwrap();
            writer.finish().unwrap();
        }
        let zip_bytes = std::fs::read(&zip_path).unwrap();
        let zip_sha = hex::encode(Sha256::digest(&zip_bytes));

        let body: &'static [u8] = Box::leak(zip_bytes.into_boxed_slice());
        let app = Router::new().route("/pkg.zip", get(move || async move { body }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await
                .ok();
        });

        let root = dir.path().join("tools");
        let manager = Arc::new(ToolManager::new(&root, None));
        let release = ToolRelease {
            version: "9999.01.01".into(),
            url: format!("http://{addr}/pkg.zip"),
            size_bytes: payload.len() as u64,
            sha256: Some(zip_sha),
            archive: true,
            published_at: None,
        };
        let exe = install_release(&manager, ToolId::YtDlp, &release, &Arc::new(AtomicBool::new(false)))
            .await
            .unwrap();

        // 指针指向新版本，zip 与临时文件都清干净了。
        assert_eq!(
            std::fs::read_to_string(root.join(TOOL_YTDLP).join("current"))
                .unwrap()
                .trim(),
            "9999.01.01"
        );
        assert_eq!(std::fs::read(&exe).unwrap(), payload);
        let version_dir = exe.parent().unwrap();
        assert!(!version_dir.join("yt-dlp.exe.part").exists());
        assert!(!version_dir.join("yt-dlp.exe.unpacked").exists());

        // 烟测跑的是解压出来的这份，版本号来自真实二进制。
        let status = manager.status(ToolId::YtDlp).await;
        assert_eq!(status.state, ToolState::Ready);
        assert_eq!(status.origin, Some(ToolOrigin::Managed));
        assert_eq!(status.installed_version.as_deref(), Some("2026.07.04"));
        let _ = tx.send(());
    }

    #[tokio::test]
    async fn download_verifies_sha256() {
        use axum::{routing::get, Router};
        use tokio::sync::oneshot;

        let payload: &'static [u8] = b"tool-download-fixture";
        let app = Router::new().route("/bin", get(move || async move { payload }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await
                .ok();
        });

        let dir = tempfile::tempdir().unwrap();
        let part = dir.path().join("x.part");
        let client = http_client().unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let (bytes, sha) = download_to_part(
            &client,
            &format!("http://{addr}/bin"),
            &part,
            &cancel,
            |_, _| {},
        )
        .await
        .unwrap();
        assert_eq!(bytes, payload.len() as u64);
        assert_eq!(sha, hex::encode(Sha256::digest(payload)));

        // 取消后再下载必须删掉临时文件
        cancel.store(true, Ordering::SeqCst);
        let again = download_to_part(
            &client,
            &format!("http://{addr}/bin"),
            &part,
            &cancel,
            |_, _| {},
        )
        .await;
        assert!(matches!(again, Err(ModelError::Cancelled)));
        assert!(!part.exists());
        let _ = tx.send(());
    }
}
