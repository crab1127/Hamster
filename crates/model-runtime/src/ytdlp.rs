//! yt-dlp 命令行封装：参数构建 + 输出解析（迭代 18 / D-061）。
//!
//! 这一层刻意只做**纯函数**：给定输入产出 `Vec<String>` 参数或解析出结构体，
//! 不碰进程、不碰网络。好处是搜索的 412 绕行、进度行格式、最终路径回传这些
//! 容易写错的地方都能用单测盯住，不必每次都真跑一次下载。
//!
//! 实测依据（见 `docs/iterations/18-*.md` §3）：
//! - `bilisearch` 裸跑 412，必须带 `Referer` + 浏览器 UA；
//! - `--flat-playlist` 不返回标题 / 封面，所以搜索**不加** flat；
//! - `--continue` 续传会打印 `Resuming download at byte N`；
//! - `--print after_move:filepath` 给最终绝对路径，不必 glob。

/// B 站搜索与下载都必须带的 Referer（缺它返回 412 Precondition Failed）。
pub const BILIBILI_REFERER: &str = "https://www.bilibili.com/";

/// 固定浏览器 UA。B 站对默认的 `yt-dlp/...` UA 同样会拦。
pub const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) \
AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// 进度行前缀。用大写标记避免和 yt-dlp 自己的输出混淆。
pub const PROGRESS_PREFIX: &str = "HDMPROG|";
/// 完成行前缀，内容是合并后的最终路径。
pub const DONE_PREFIX: &str = "HDMDONE|";

/// 进度模板：文件名放**最后**，这样按 `|` 切 5 段是安全的（路径里可能有 `|`）。
pub const PROGRESS_TEMPLATE: &str =
    "HDMPROG|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.filename)s";

/// 完成模板：`after_move` 表示「合并 / 改名之后」，此时路径才是最终文件。
pub const DONE_TEMPLATE: &str = "after_move:HDMDONE|%(filepath)s";

/// 搜索条数上限。非 flat 模式下每条要顺序解析（实测 ~0.8s），
/// 放到 20 条已经是 15s 量级，再高用户会以为卡死。
pub const MAX_SEARCH_LIMIT: u32 = 20;
pub const DEFAULT_SEARCH_LIMIT: u32 = 8;

/// 请求的字幕语言，按优先级排列（迭代 21 / D-066）。
///
/// B 站给 `zh-Hans` / `ai-zh`，YouTube 给 `zh` / `en`；一次全要，
/// 落盘时由 `subtitle::pick_preferred` 按同样的优先级只取一份。
/// 末尾的 `und` 是为 HLS / 通用源服务：它们的字幕轨没有语言码（实测 yt-dlp 报 `und`），
/// 不列出来就一条都下不到。
pub const SUBTITLE_LANGS: &str = "zh-Hans,zh-CN,zh,zh-Hant,en,und";
/// 字幕格式偏好：能拿 VTT 就不拿 SRT（SRT 也能解析，只是 VTT 是浏览器原生）。
pub const SUBTITLE_FORMAT: &str = "vtt/srt/best";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    Bilibili,
    Youtube,
}

impl Provider {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Bilibili => "bilibili",
            Self::Youtube => "youtube",
        }
    }

    /// yt-dlp 的「搜索伪 URL」前缀。
    const fn search_scheme(self) -> &'static str {
        match self {
            // B 站搜索提取器
            Self::Bilibili => "bilisearch",
            Self::Youtube => "ytsearch",
        }
    }

    /// 宽松解析，非法值回落 B 站。
    pub fn parse_loose(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("youtube") => Self::Youtube,
            _ => Self::Bilibili,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Quality {
    Best,
    P1080,
    P720,
    Audio,
}

impl Quality {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Best => "best",
            Self::P1080 => "p1080",
            Self::P720 => "p720",
            Self::Audio => "audio",
        }
    }

    pub fn parse_loose(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("p1080") => Self::P1080,
            Some("p720") => Self::P720,
            Some("audio") => Self::Audio,
            _ => Self::Best,
        }
    }

    /// 只需音轨时要抽音频，必须依赖 ffmpeg。
    pub const fn needs_ffmpeg(self) -> bool {
        matches!(self, Self::Audio)
    }

    /// `-f` 的选择器。都带 `/b` 之类的兜底，避免某些站点没有独立音轨时直接失败。
    pub const fn format_selector(self) -> &'static str {
        match self {
            Self::Best => "bv*+ba/b",
            Self::P1080 => "bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b",
            Self::P720 => "bv*[height<=720]+ba/b[height<=720]/bv*+ba/b",
            // 只要音轨：优先 bestaudio，其次退回「有音轨的最佳单文件」
            Self::Audio => "ba/b",
        }
    }

    /// 是否走「抽音轨」分支。
    pub const fn extracts_audio(self) -> bool {
        matches!(self, Self::Audio)
    }
}

/// 校验并规范化用户给的 URL。
///
/// 只允许 `http` / `https`，且**不能以 `-` 开头**：yt-dlp 没有 `--` 之类的
/// 参数终止符，一个 `--exec=...` 会被当成选项执行任意命令。
pub fn validate_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("链接不能为空".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("链接不能以 - 开头".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("只支持 http / https 链接".to_string());
    }
    if trimmed.chars().any(|c| c.is_whitespace()) {
        return Err("链接里不能有空白字符".to_string());
    }
    Ok(trimmed.to_string())
}

/// URL 是否该带 B 站 Referer。
pub fn needs_bilibili_headers(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("bilibili.com") || lower.contains("b23.tv")
}

/// 搜索条数归一：0 取默认，超过上限截断。
pub fn clamp_limit(raw: Option<u32>) -> u32 {
    match raw {
        None | Some(0) => DEFAULT_SEARCH_LIMIT,
        Some(value) => value.min(MAX_SEARCH_LIMIT),
    }
}

/// 拼 yt-dlp 的搜索伪 URL，例如 `bilisearch8:猫`。
pub fn search_target(provider: Provider, keyword: &str, limit: u32) -> String {
    format!("{}{}:{}", provider.search_scheme(), clamp_limit(Some(limit)), keyword.trim())
}

/// 搜索参数。
///
/// 注意**没有** `--flat-playlist`：实测 flat 模式下 `title` / `duration` /
/// `thumbnails` 全是 null，界面没法展示。
pub fn search_args(provider: Provider, keyword: &str, limit: u32) -> Vec<String> {
    let mut args = vec![
        "--dump-json".to_string(),
        "--skip-download".to_string(),
        "--no-warnings".to_string(),
        // 老版本 yt-dlp 会先尝试自我更新，慢且吵
        "--no-update".to_string(),
        "--ignore-errors".to_string(),
        "--add-header".to_string(),
        format!("User-Agent:{BROWSER_USER_AGENT}"),
    ];
    if provider == Provider::Bilibili {
        args.push("--add-header".to_string());
        args.push(format!("Referer:{BILIBILI_REFERER}"));
    }
    args.push(search_target(provider, keyword, limit));
    args
}

/// 下载参数。
///
/// `output_dir` 由调用方决定，**输出模板写死** `%(id)s.%(ext)s`：不接受用户
/// 提供的模板，避免 `../` 之类把文件写到下载目录之外。
pub fn download_args(
    url: &str,
    quality: Quality,
    output_dir: &std::path::Path,
    ffmpeg_dir: Option<&std::path::Path>,
    subtitle_dir: Option<&std::path::Path>,
) -> Vec<String> {
    let mut args = vec![
        // 只下这一条，别把整个播放列表拖下来
        "--no-playlist".to_string(),
        "--no-update".to_string(),
        "--no-warnings".to_string(),
        // 进度靠模板输出，必须逐行刷新
        "--newline".to_string(),
        "--progress".to_string(),
        "--progress-template".to_string(),
        PROGRESS_TEMPLATE.to_string(),
        "--print".to_string(),
        DONE_TEMPLATE.to_string(),
        // 断点续传：暂停后重跑就从 .part 接着下
        "--continue".to_string(),
        "-f".to_string(),
        quality.format_selector().to_string(),
        "--add-header".to_string(),
        format!("User-Agent:{BROWSER_USER_AGENT}"),
    ];

    if needs_bilibili_headers(url) {
        args.push("--add-header".to_string());
        args.push(format!("Referer:{BILIBILI_REFERER}"));
    }

    if quality.extracts_audio() {
        args.push("--extract-audio".to_string());
        args.push("--audio-format".to_string());
        args.push("mp3".to_string());
    } else {
        args.push("--merge-output-format".to_string());
        args.push("mp4".to_string());
    }

    if let Some(dir) = ffmpeg_dir {
        args.push("--ffmpeg-location".to_string());
        args.push(dir.to_string_lossy().to_string());
    }

    // 字幕是「顺带」的：没有字幕时 yt-dlp 只 warn，视频照常下载成功（D-066）。
    push_subtitle_args(&mut args, subtitle_dir, ffmpeg_dir.is_some());

    // 视频目录用 `-P home:` + 相对 `-o`，不能用绝对 `-o`：
    // 实测（yt-dlp 2026.07.04）`-o` 带绝对路径时会把 `-P subtitle:` 直接吃掉，
    // 字幕跟着视频落到下载目录，暂存目录始终为空。
    args.push("-P".to_string());
    args.push(format!(
        "home:{}",
        output_dir.to_string_lossy().replace('\\', "/")
    ));
    args.push("-o".to_string());
    args.push("%(id)s.%(ext)s".to_string());
    args.push(url.to_string());
    args
}

/// 只拉字幕、不下载视频（给「已有素材补拉字幕」用）。
pub fn subtitle_fetch_args(
    url: &str,
    subtitle_dir: &std::path::Path,
    ffmpeg_dir: Option<&std::path::Path>,
) -> Vec<String> {
    let mut args = vec![
        "--skip-download".to_string(),
        "--no-playlist".to_string(),
        "--no-update".to_string(),
        "--no-warnings".to_string(),
        "--add-header".to_string(),
        format!("User-Agent:{BROWSER_USER_AGENT}"),
    ];
    if needs_bilibili_headers(url) {
        args.push("--add-header".to_string());
        args.push(format!("Referer:{BILIBILI_REFERER}"));
    }
    if let Some(dir) = ffmpeg_dir {
        args.push("--ffmpeg-location".to_string());
        args.push(dir.to_string_lossy().to_string());
    }
    push_subtitle_args(&mut args, Some(subtitle_dir), ffmpeg_dir.is_some());
    args.push(url.to_string());
    args
}

fn push_subtitle_args(
    args: &mut Vec<String>,
    subtitle_dir: Option<&std::path::Path>,
    has_ffmpeg: bool,
) {
    let Some(dir) = subtitle_dir else {
        return;
    };
    args.push("--write-subs".to_string());
    args.push("--write-auto-subs".to_string());
    args.push("--sub-langs".to_string());
    args.push(SUBTITLE_LANGS.to_string());
    args.push("--sub-format".to_string());
    // 没 ffmpeg 时不能要求转 vtt：SRT 也能解析，格式偏好放宽到两边都收
    args.push(if has_ffmpeg {
        SUBTITLE_FORMAT.to_string()
    } else {
        "srt/vtt/best".to_string()
    });
    if has_ffmpeg {
        args.push("--convert-subs".to_string());
        args.push("vtt".to_string());
    }
    // 字幕单独收一个目录：yt-dlp 用 video id 命名，拿不到 asset_id 之前无法定终名
    args.push("-P".to_string());
    args.push(format!(
        "subtitle:{}",
        dir.to_string_lossy().replace('\\', "/")
    ));
}

// ---------------- 输出解析 ----------------

#[derive(Debug, Clone, PartialEq, Default)]
pub struct SearchHit {
    pub id: String,
    pub title: String,
    pub url: String,
    pub uploader: Option<String>,
    pub duration_ms: Option<i64>,
    pub view_count: Option<i64>,
    pub thumbnail_url: Option<String>,
}

/// 解析一行 `--dump-json` 输出。非 JSON 行返回 None（stderr 混进来时能兜住）。
pub fn parse_search_json(line: &str) -> Option<SearchHit> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(trimmed).ok()?;

    let id = value.get("id")?.as_str()?.to_string();
    // flat 模式（我们没用）会没有 title；这里保持宽容，交给上层决定要不要过滤
    let title = value
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let url = value
        .get("webpage_url")
        .and_then(|v| v.as_str())
        .or_else(|| value.get("url").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();

    let uploader = value
        .get("uploader")
        .and_then(|v| v.as_str())
        .or_else(|| value.get("channel").and_then(|v| v.as_str()))
        .map(str::to_string);

    let duration_ms = value
        .get("duration")
        .and_then(|v| v.as_f64())
        .map(|secs| (secs * 1000.0).round() as i64);

    let view_count = value.get("view_count").and_then(|v| v.as_i64());

    let thumbnail_url = value
        .get("thumbnail")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| {
            value
                .get("thumbnails")
                .and_then(|v| v.as_array())
                .and_then(|list| list.last())
                .and_then(|entry| entry.get("url"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });

    if url.is_empty() {
        return None;
    }

    Some(SearchHit {
        id,
        title,
        url,
        uploader,
        duration_ms,
        view_count,
        thumbnail_url,
    })
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ProgressLine {
    /// `downloading` / `finished` / `error`
    pub status: String,
    pub file: Option<String>,
    pub downloaded: Option<u64>,
    pub total: Option<u64>,
    pub total_estimate: Option<u64>,
}

impl ProgressLine {
    /// 这一行反映的总量：优先精确值，其次估算值。
    pub fn effective_total(&self) -> Option<u64> {
        self.total.or(self.total_estimate)
    }
}

/// yt-dlp 的模板里未取到的值会打印成 `NA`，不能直接 `parse()`。
fn parse_number(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("na") || trimmed == "None" {
        return None;
    }
    // 大文件会带小数点（`4162618.0`）
    trimmed
        .parse::<u64>()
        .ok()
        .or_else(|| trimmed.parse::<f64>().ok().map(|v| v as u64))
}

pub fn parse_progress_line(line: &str) -> Option<ProgressLine> {
    let body = line.trim().strip_prefix(PROGRESS_PREFIX)?;
    // 文件名放最后，所以只切 5 段，剩下的（含路径里的 `|`）都归文件名
    let mut parts = body.splitn(5, '|');
    let status = parts.next()?.trim().to_string();
    let downloaded = parse_number(parts.next().unwrap_or(""));
    let total = parse_number(parts.next().unwrap_or(""));
    let total_estimate = parse_number(parts.next().unwrap_or(""));
    let file = parts.next().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    Some(ProgressLine {
        status,
        file,
        downloaded,
        total,
        total_estimate,
    })
}

pub fn parse_done_line(line: &str) -> Option<String> {
    let body = line.trim().strip_prefix(DONE_PREFIX)?.trim();
    if body.is_empty() {
        None
    } else {
        Some(body.to_string())
    }
}

/// 从 `ERROR:` 行里取出人话。yt-dlp 的错误经常带长串 URL，截断一下便于展示。
pub fn parse_error_line(line: &str) -> Option<String> {
    let trimmed = line.trim();
    let body = trimmed.strip_prefix("ERROR:")?.trim();
    if body.is_empty() {
        return None;
    }
    const MAX: usize = 240;
    if body.chars().count() <= MAX {
        return Some(body.to_string());
    }
    let cut: String = body.chars().take(MAX).collect();
    Some(format!("{cut}…"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_option_like_and_non_http_urls() {
        assert!(validate_url("--exec=touch /tmp/pwn").is_err());
        assert!(validate_url("-o x").is_err());
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("ftp://example.com/a.mp4").is_err());
        assert!(validate_url("   ").is_err());
        assert!(validate_url("https://a b.com").is_err());
        assert_eq!(
            validate_url("  https://www.bilibili.com/video/BV1  ".trim()).unwrap(),
            "https://www.bilibili.com/video/BV1"
        );
    }

    #[test]
    fn search_target_clamps_limit() {
        assert_eq!(search_target(Provider::Bilibili, "猫", 0), "bilisearch8:猫");
        assert_eq!(search_target(Provider::Bilibili, " 猫 ", 3), "bilisearch3:猫");
        assert_eq!(search_target(Provider::Youtube, "cat", 999), "ytsearch20:cat");
        assert_eq!(clamp_limit(None), DEFAULT_SEARCH_LIMIT);
        assert_eq!(clamp_limit(Some(5)), 5);
        assert_eq!(clamp_limit(Some(1000)), MAX_SEARCH_LIMIT);
    }

    #[test]
    fn search_args_carry_anti_bot_headers_and_no_flat_playlist() {
        let args = search_args(Provider::Bilibili, "猫", 3);
        assert!(!args.iter().any(|a| a == "--flat-playlist"), "flat 模式没有标题");
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--add-header" && w[1].starts_with("Referer:https://www.bilibili.com")));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--add-header" && w[1].starts_with("User-Agent:Mozilla")));
        assert_eq!(args.last().unwrap(), "bilisearch3:猫");

        // YouTube 不该带 B 站 Referer
        let yt = search_args(Provider::Youtube, "cat", 3);
        assert!(!yt.iter().any(|a| a.contains("bilibili")));
    }

    #[test]
    fn download_args_video_vs_audio() {
        let dir = std::path::Path::new("C:/tmp/dl");
        let video = download_args(
            "https://www.bilibili.com/video/BV1",
            Quality::P720,
            dir,
            Some(std::path::Path::new("C:/ffmpeg/bin")),
            Some(std::path::Path::new("C:/tmp/subs")),
        );
        assert!(video.windows(2).any(|w| w[0] == "-f" && w[1].contains("height<=720")));
        assert!(video
            .windows(2)
            .any(|w| w[0] == "--merge-output-format" && w[1] == "mp4"));
        assert!(video
            .windows(2)
            .any(|w| w[0] == "--ffmpeg-location" && w[1] == "C:/ffmpeg/bin"));
        assert!(video
            .windows(2)
            .any(|w| w[0] == "--add-header" && w[1].starts_with("Referer:")));
        assert!(video.iter().any(|a| a == "--continue"), "恢复依赖断点续传");
        assert!(video
            .windows(2)
            .any(|w| w[0] == "-P" && w[1] == "home:C:/tmp/dl"));
        assert!(video.windows(2).any(|w| w[0] == "-o" && w[1] == "%(id)s.%(ext)s"));

        let audio = download_args("https://example.com/x", Quality::Audio, dir, None, None);
        assert!(audio.iter().any(|a| a == "--extract-audio"));
        assert!(audio.windows(2).any(|w| w[0] == "--audio-format" && w[1] == "mp3"));
        assert!(!audio.iter().any(|a| a == "--merge-output-format"));
        assert!(!audio.iter().any(|a| a == "--ffmpeg-location"));
        // 非 B 站链接不带 Referer
        assert!(!audio.iter().any(|a| a.starts_with("Referer:")));
        // 没给字幕目录就完全不碰字幕
        assert!(!audio.iter().any(|a| a == "--write-subs"));
    }

    #[test]
    fn download_args_request_subtitles_when_dir_given() {
        let dir = std::path::Path::new("C:/tmp/dl");
        let subs = std::path::Path::new("C:/tmp/subs");
        let args = download_args(
            "https://www.bilibili.com/video/BV1",
            Quality::P720,
            dir,
            Some(std::path::Path::new("C:/ffmpeg/bin")),
            Some(subs),
        );
        assert!(args.iter().any(|a| a == "--write-subs"));
        assert!(args.iter().any(|a| a == "--write-auto-subs"));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--sub-langs" && w[1].contains("zh-Hans")));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--convert-subs" && w[1] == "vtt"));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "-P" && w[1] == "subtitle:C:/tmp/subs"));
        // 视频与字幕各走各的 `-P`，输出模板保持相对
        assert!(args
            .windows(2)
            .any(|w| w[0] == "-P" && w[1] == "home:C:/tmp/dl"));
        assert!(args.windows(2).any(|w| w[0] == "-o" && w[1] == "%(id)s.%(ext)s"));
    }

    #[test]
    fn download_args_without_ffmpeg_does_not_convert_subs() {
        let args = download_args(
            "https://example.com/a.mp4",
            Quality::P1080,
            std::path::Path::new("C:/tmp/dl"),
            None,
            Some(std::path::Path::new("C:/tmp/subs")),
        );
        assert!(!args.iter().any(|a| a == "--convert-subs"));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--sub-format" && w[1] == "srt/vtt/best"));
    }

    #[test]
    fn subtitle_fetch_args_skips_video() {
        let args = subtitle_fetch_args(
            "https://www.bilibili.com/video/BV1",
            std::path::Path::new("C:/tmp/subs"),
            Some(std::path::Path::new("C:/ffmpeg/bin")),
        );
        assert!(args.iter().any(|a| a == "--skip-download"));
        assert!(args.iter().any(|a| a == "--write-subs"));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "-P" && w[1] == "subtitle:C:/tmp/subs"));
        assert!(args.last().unwrap().contains("bilibili.com"));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--add-header" && w[1].starts_with("Referer:")));
        // 不下载视频，所以不带 -f / -o
        assert!(!args.iter().any(|a| a == "-f"));
        assert!(!args.iter().any(|a| a == "-o"));
    }

    #[test]
    fn parses_bilibili_search_json() {
        let line = r#"{"id":"BV15QCwztEXU","title":"胖猫","duration":233.681,
            "uploader":"某UP","view_count":2070,"thumbnail":"https://i0.hdslb.com/x.jpg",
            "webpage_url":"https://www.bilibili.com/video/BV15QCwztEXU","_type":"url"}"#;
        let hit = parse_search_json(line).expect("should parse");
        assert_eq!(hit.id, "BV15QCwztEXU");
        assert_eq!(hit.title, "胖猫");
        assert_eq!(hit.duration_ms, Some(233_681));
        assert_eq!(hit.uploader.as_deref(), Some("某UP"));
        assert_eq!(hit.view_count, Some(2070));
        assert_eq!(
            hit.thumbnail_url.as_deref(),
            Some("https://i0.hdslb.com/x.jpg")
        );
    }

    #[test]
    fn search_json_falls_back_to_thumbnails_and_channel() {
        let line = r#"{"id":"x","title":"t","channel":"CH",
            "thumbnails":[{"url":"a.jpg"},{"url":"b.jpg"}],
            "url":"https://example.com/x"}"#;
        let hit = parse_search_json(line).unwrap();
        assert_eq!(hit.uploader.as_deref(), Some("CH"));
        assert_eq!(hit.thumbnail_url.as_deref(), Some("b.jpg"));
        assert_eq!(hit.url, "https://example.com/x");
        assert_eq!(hit.duration_ms, None);
    }

    #[test]
    fn ignores_non_json_and_json_without_url() {
        assert!(parse_search_json("[BiliBili] Extracting URL: https://x").is_none());
        assert!(parse_search_json(r#"{"id":"a","title":"b"}"#).is_none());
        assert!(parse_search_json("").is_none());
    }

    #[test]
    fn parses_progress_line_with_na_and_pipes_in_filename() {
        let line = "HDMPROG|downloading|1024|4162618|NA|C:\\dl\\a|b.mp4";
        let parsed = parse_progress_line(line).unwrap();
        assert_eq!(parsed.status, "downloading");
        assert_eq!(parsed.downloaded, Some(1024));
        assert_eq!(parsed.total, Some(4_162_618));
        assert_eq!(parsed.total_estimate, None);
        assert_eq!(parsed.file.as_deref(), Some("C:\\dl\\a|b.mp4"));

        let est = parse_progress_line("HDMPROG|downloading|0|NA|1000|").unwrap();
        assert_eq!(est.total, None);
        assert_eq!(est.effective_total(), Some(1000));

        let floaty = parse_progress_line("HDMPROG|downloading|1234.0|9999.0|NA|f").unwrap();
        assert_eq!(floaty.downloaded, Some(1234));
        assert_eq!(floaty.total, Some(9999));

        assert!(parse_progress_line("[download] 10% of 1MiB").is_none());
        assert!(parse_progress_line("HDMPROG|broken").is_some());
    }

    #[test]
    fn parses_done_and_error_lines() {
        assert_eq!(
            parse_done_line("HDMDONE|C:\\Users\\x\\a.mp4").as_deref(),
            Some("C:\\Users\\x\\a.mp4")
        );
        assert!(parse_done_line("HDMDONE|   ").is_none());
        assert!(parse_done_line("[download] 100%").is_none());

        assert_eq!(
            parse_error_line("ERROR: [BiliBili] HTTP Error 412").as_deref(),
            Some("[BiliBili] HTTP Error 412")
        );
        assert!(parse_error_line("WARNING: x").is_none());
        let long = parse_error_line(&format!("ERROR: {}", "x".repeat(400))).unwrap();
        assert!(long.ends_with('…'));
        assert!(long.chars().count() <= 241);
    }

    #[test]
    fn quality_needs_ffmpeg_only_for_audio() {
        assert!(Quality::Audio.needs_ffmpeg());
        assert!(Quality::Audio.extracts_audio());
        assert!(!Quality::Best.needs_ffmpeg());
        assert!(!Quality::P1080.extracts_audio());
        assert_eq!(Quality::parse_loose(Some("p720")), Quality::P720);
        assert_eq!(Quality::parse_loose(Some("nonsense")), Quality::Best);
    }

    #[test]
    fn bilibili_header_detection() {
        assert!(needs_bilibili_headers("https://www.bilibili.com/video/BV1"));
        assert!(needs_bilibili_headers("https://b23.tv/abc"));
        assert!(!needs_bilibili_headers("https://www.youtube.com/watch?v=1"));
    }
}
