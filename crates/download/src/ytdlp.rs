//! yt-dlp 命令行封装：参数构建 + 输出解析（迭代 18 / D-061）。
//!
//! 这一层刻意只做**纯函数**：给定输入产出 `Vec<String>` 参数或解析出结构体，
//! 不碰进程、不碰网络。好处是搜索的 412 绕行、进度行格式、最终路径回传这些
//! 容易写错的地方都能用单测盯住，不必每次都真跑一次下载。
//!
//! 实测约束（写进本模块常量与单测，勿再依赖已删除的迭代文档）：
//! - `bilisearch` 裸跑 412，必须带 `Referer` + 浏览器 UA；
//! - `--flat-playlist` 不返回标题 / 封面，所以搜索**不加** flat；
//! - `--continue` 续传会打印 `Resuming download at byte N`；
//! - `--print after_move:` / `after_video:` 给最终路径；已存在文件时 runner 再扫目录兜底。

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

/// 完成行前缀见 [`DONE_PREFIX`]。
///
/// - `after_move`：合并 / 改名之后（最理想）
/// - `after_video`：单路视频写完时（无合并、或已存在跳过 move 时仍可能打出）
///
/// 两行都用同一前缀，解析侧只认 `HDMDONE|`；已存在文件时两者都可能不打，
/// 那时由 runner 回落扫描下载目录。
pub const DONE_TEMPLATE_AFTER_MOVE: &str = "after_move:HDMDONE|%(filepath)s";
pub const DONE_TEMPLATE_AFTER_VIDEO: &str = "after_video:HDMDONE|%(filepath)s";
/// 兼容旧名：等同 `after_move`。
pub const DONE_TEMPLATE: &str = DONE_TEMPLATE_AFTER_MOVE;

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

/// 校验 probe 回来的格式选择器（迭代 23 / D-079）。
///
/// 这个值会被原样拼进 `yt-dlp -f`，所以只放行字母数字与 `. _ + -`：
/// 空格、引号、`--exec` 这类都进不来。服务端可能给出 `137+ba` 这种「视频轨 + 音轨」
/// 的组合选择器，`+` 必须允许。
pub fn validate_format_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("格式标识不能为空".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("格式标识不能以 - 开头".to_string());
    }
    if trimmed.len() > 64 {
        return Err("格式标识过长".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'))
    {
        return Err("格式标识含非法字符".to_string());
    }
    Ok(trimmed.to_string())
}

/// 追加透传的请求头。
///
/// Cookie 不在这里走 `--add-header`：那会把原站 Cookie 带到进程的所有请求上
/// （包括重定向到第三方 CDN 的请求），也会出现在进程命令行里。Cookie 一律由调用方
/// 写临时文件后通过 `--cookies` 传入（见 [`crate::cookies`]），这里跳过。
fn push_extra_headers(args: &mut Vec<String>, extra_headers: &[(String, String)]) {
    for (name, value) in extra_headers {
        let name = name.trim();
        let value = value.trim();
        if name.is_empty()
            || value.is_empty()
            || value.contains('\r')
            || value.contains('\n')
            || name.eq_ignore_ascii_case("cookie")
        {
            continue;
        }
        args.push("--add-header".to_string());
        args.push(format!("{name}:{value}"));
    }
}

fn push_cookie_file(args: &mut Vec<String>, cookie_file: Option<&std::path::Path>) {
    if let Some(path) = cookie_file {
        args.push("--cookies".to_string());
        args.push(path.to_string_lossy().to_string());
    }
}

/// 链接解析参数（迭代 23 / D-079）。
///
/// `-J`（`--dump-single-json`）只解析不下载；`--no-playlist` 保证一个链接只回一个条目——
/// 合集链接会解析第一个视频，而不是把几百条都拉一遍（那样一次要几十秒）。
///
/// `extra_headers` 是扩展透传来的原站请求头（Referer / UA 等），**必须已经洗过**
/// CR/LF 与长度；Cookie 不进 `extra_headers`，改用 `cookie_file`（Netscape 格式）按域限定。
pub fn probe_args(url: &str, extra_headers: &[(String, String)]) -> Vec<String> {
    probe_args_with_cookie(url, extra_headers, None)
}

/// 在 [`probe_args`] 基础上带上按域限定的 Cookie 文件。
pub fn probe_args_with_cookie(
    url: &str,
    extra_headers: &[(String, String)],
    cookie_file: Option<&std::path::Path>,
) -> Vec<String> {
    let mut args = vec![
        "--dump-single-json".to_string(),
        "--no-playlist".to_string(),
        "--skip-download".to_string(),
        "--no-warnings".to_string(),
        "--no-update".to_string(),
        // B 站 CDN 偶发 connect timeout（20s 默认值太短），解析阶段多给一点余量。
        "--socket-timeout".to_string(),
        "30".to_string(),
        "--retries".to_string(),
        "2".to_string(),
        "--add-header".to_string(),
        format!("User-Agent:{BROWSER_USER_AGENT}"),
    ];
    if needs_bilibili_headers(url) {
        args.push("--add-header".to_string());
        args.push(format!("Referer:{BILIBILI_REFERER}"));
    }
    push_extra_headers(&mut args, extra_headers);
    push_cookie_file(&mut args, cookie_file);
    args.push(url.to_string());
    args
}

/// 播放列表枚举参数（Step 4 / 订阅调度）。
///
/// `--flat-playlist` 只列条目元信息，不解析每条的格式/地址，速度比逐个 probe 快一个数量级；
/// 订阅只需要「有哪些新条目」，真正的格式选择留给入队时的 probe。
/// 输出是每行一个 JSON（`--dump-json`），用 [`parse_search_json`] 逐行解析。
pub fn flat_playlist_args(url: &str, extra_headers: &[(String, String)]) -> Vec<String> {
    flat_playlist_args_with_cookie(url, extra_headers, None)
}

/// 在 [`flat_playlist_args`] 基础上带上按域限定的 Cookie 文件。
pub fn flat_playlist_args_with_cookie(
    url: &str,
    extra_headers: &[(String, String)],
    cookie_file: Option<&std::path::Path>,
) -> Vec<String> {
    let mut args = vec![
        "--flat-playlist".to_string(),
        "--dump-json".to_string(),
        "--skip-download".to_string(),
        "--no-warnings".to_string(),
        "--no-update".to_string(),
        "--socket-timeout".to_string(),
        "30".to_string(),
        "--retries".to_string(),
        "2".to_string(),
        "--add-header".to_string(),
        format!("User-Agent:{BROWSER_USER_AGENT}"),
    ];
    if needs_bilibili_headers(url) {
        args.push("--add-header".to_string());
        args.push(format!("Referer:{BILIBILI_REFERER}"));
    }
    push_extra_headers(&mut args, extra_headers);
    push_cookie_file(&mut args, cookie_file);
    args.push(url.to_string());
    args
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
    format!(
        "{}{}:{}",
        provider.search_scheme(),
        clamp_limit(Some(limit)),
        keyword.trim()
    )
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
/// `output_dir` 由调用方决定；输出模板默认只用 id（见
/// [`crate::filename::YTDLP_OUTPUT_TEMPLATE`]）；`output_template` 只在调用方
/// 显式传入时覆盖，必须是**不含目录**的相对文件名模板，避免 `../` 把文件写到
/// 下载目录之外。
pub fn download_args(
    url: &str,
    quality: Quality,
    output_dir: &std::path::Path,
    ffmpeg_dir: Option<&std::path::Path>,
    subtitle_dir: Option<&std::path::Path>,
    // probe 给的选择器（可能形如 `137+ba`）；给了就覆盖 `quality` 的 4 档。
    format_id: Option<&str>,
    // 用户自定义输出模板（相对文件名）；缺省用标题模板。
    output_template: Option<&str>,
) -> Vec<String> {
    download_args_with_headers(
        url,
        quality,
        output_dir,
        ffmpeg_dir,
        subtitle_dir,
        format_id,
        output_template,
        &[],
        None,
    )
}

/// 在 [`download_args`] 基础上把原站请求头（Referer / UA 等）透传给 yt-dlp。
///
/// `extra_headers` 必须已经洗过（无 CR/LF、长度受限），否则会变成 `--add-header` 参数注入。
/// Cookie 不进 `extra_headers`：调用方用 [`crate::TempCookieFile`] 生成按域限定的文件，
/// 通过 `cookie_file` 传给 `--cookies`。
pub fn download_args_with_headers(
    url: &str,
    quality: Quality,
    output_dir: &std::path::Path,
    ffmpeg_dir: Option<&std::path::Path>,
    subtitle_dir: Option<&std::path::Path>,
    format_id: Option<&str>,
    output_template: Option<&str>,
    extra_headers: &[(String, String)],
    cookie_file: Option<&std::path::Path>,
) -> Vec<String> {
    // 选择器后面仍挂 `/bv*+ba/b` 兜底：probe 时能下的格式，到下载时可能已经过期
    // （B 站链接有签名有效期），宁可降档下成功，也不要直接失败。
    let selector = match format_id {
        Some(id) => format!("{id}/bv*+ba/b"),
        None => quality.format_selector().to_string(),
    };
    let mut args = vec![
        // 只下这一条，别把整个播放列表拖下来
        "--no-playlist".to_string(),
        "--no-update".to_string(),
        "--no-warnings".to_string(),
        // 截图里的 `connect timeout=20.0` 是 yt-dlp 默认值；B 站 CDN 抖动时
        // 单条连接很容易踩线，这里放宽超时并允许有限重试，避免整条任务直接失败。
        "--socket-timeout".to_string(),
        "30".to_string(),
        "--retries".to_string(),
        "3".to_string(),
        "--fragment-retries".to_string(),
        "3".to_string(),
        // B 站标题常带 `:?*|` 等，Windows 开文件会 Errno 22
        "--windows-filenames".to_string(),
        // 中文 Windows 管道默认 GBK；强制 UTF-8，进度行才能被服务端按行读完
        "--encoding".to_string(),
        "utf-8".to_string(),
        // 进度靠模板输出，必须逐行刷新
        "--newline".to_string(),
        "--progress".to_string(),
        "--progress-template".to_string(),
        PROGRESS_TEMPLATE.to_string(),
        // 两条完成线：已存在 / 无 merge 时 after_move 常缺席
        "--print".to_string(),
        DONE_TEMPLATE_AFTER_MOVE.to_string(),
        "--print".to_string(),
        DONE_TEMPLATE_AFTER_VIDEO.to_string(),
        // 断点续传：暂停后重跑就从 .part 接着下
        "--continue".to_string(),
        "-f".to_string(),
        selector,
        "--add-header".to_string(),
        format!("User-Agent:{BROWSER_USER_AGENT}"),
    ];

    if needs_bilibili_headers(url) {
        args.push("--add-header".to_string());
        args.push(format!("Referer:{BILIBILI_REFERER}"));
    }
    push_extra_headers(&mut args, extra_headers);
    push_cookie_file(&mut args, cookie_file);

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
    args.push(
        output_template
            .unwrap_or(crate::filename::YTDLP_OUTPUT_TEMPLATE)
            .to_string(),
    );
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
        "--encoding".to_string(),
        "utf-8".to_string(),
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

// ---------------- 链接解析（迭代 23 / D-079） ----------------

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ProbeFormat {
    pub format_id: String,
    pub ext: Option<String>,
    pub height: Option<i64>,
    pub fps: Option<f64>,
    /// `none` 表示纯音频轨。
    pub vcodec: Option<String>,
    pub acodec: Option<String>,
    pub filesize: Option<i64>,
    pub protocol: Option<String>,
    /// yt-dlp 解析出的拉流地址。直播录制直接用它。
    pub url: Option<String>,
    /// 站点档名，例如「超清」。
    pub format_note: Option<String>,
    /// `none` 表示没有独立音轨文件。
    pub audio_ext: Option<String>,
    /// 拉流请求头。
    pub http_headers: Vec<(String, String)>,
}

fn codec_present(raw: Option<&str>) -> bool {
    raw.map(|value| !value.is_empty() && value != "none")
        .unwrap_or(false)
}

impl ProbeFormat {
    /// 只有画面没有声音的轨（DASH 的常见形态）：下载时必须再拼一条音轨。
    pub fn is_video_only(&self) -> bool {
        codec_present(self.vcodec.as_deref()) && !codec_present(self.acodec.as_deref())
    }

    pub fn is_audio_only(&self) -> bool {
        !codec_present(self.vcodec.as_deref()) && codec_present(self.acodec.as_deref())
    }

    /// 真正交给 `-f` 的选择器：纯视频轨补 `+ba`，否则直接用 format_id。
    ///
    /// 拼选择器的职责放在这一层，前端只做透传——否则「要不要拼音轨」这个判断
    /// 会在服务端与扩展各写一遍，早晚漂移。
    pub fn selector(&self) -> String {
        self.selector_for(false)
    }

    /// 直播轨音画合一，不能按点播规则补 `+ba`。
    pub fn selector_for(&self, live: bool) -> String {
        if !live && self.is_video_only() {
            format!("{}+ba", self.format_id)
        } else {
            self.format_id.clone()
        }
    }

    /// 列表里给人看的标签：`1080p60 · mp4 · 42.1 MB`。
    pub fn label(&self) -> String {
        self.label_for(false)
    }

    /// 直播用站点档名，再补 `ext` / `vcodec` 区分同名档。
    pub fn label_for(&self, live: bool) -> String {
        if live {
            return self.live_label();
        }
        let mut parts: Vec<String> = Vec::new();
        match (self.height, self.fps) {
            (Some(height), Some(fps)) if fps >= 50.0 => {
                parts.push(format!("{height}p{:.0}", fps));
            }
            (Some(height), _) => parts.push(format!("{height}p")),
            (None, _) if self.is_audio_only() => parts.push("仅音频".to_string()),
            _ => {}
        }
        if let Some(ext) = self.ext.as_deref() {
            parts.push(ext.to_string());
        }
        if let Some(size) = self.filesize {
            parts.push(format_bytes(size));
        }
        if self.is_video_only() {
            parts.push("+音轨".to_string());
        }
        parts.join(" · ")
    }

    fn live_label(&self) -> String {
        let mut parts: Vec<String> = Vec::new();
        let note = self
            .format_note
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(self.format_id.as_str());
        parts.push(note.to_string());
        if let Some(ext) = self.ext.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
            parts.push(ext.to_string());
        }
        if let Some(codec) = self
            .vcodec
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty() && *v != "none" && *v != "unknown")
        {
            parts.push(codec.to_string());
        }
        parts.join(" · ")
    }
}

fn format_bytes(size: i64) -> String {
    let value = size.max(0) as f64;
    if value >= 1024.0 * 1024.0 * 1024.0 {
        format!("{:.1} GB", value / (1024.0 * 1024.0 * 1024.0))
    } else if value >= 1024.0 * 1024.0 {
        format!("{:.1} MB", value / (1024.0 * 1024.0))
    } else if value >= 1024.0 {
        format!("{:.0} KB", value / 1024.0)
    } else {
        format!("{size} B")
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ProbeInfo {
    pub id: String,
    pub title: String,
    pub uploader: Option<String>,
    pub duration_ms: Option<i64>,
    pub thumbnail_url: Option<String>,
    pub webpage_url: Option<String>,
    /// yt-dlp 的 extractor key，例如 `BiliBili` / `Youtube`；直链是 `Generic`。
    pub extractor: Option<String>,
    pub is_playlist: bool,
    /// yt-dlp 的 `live_status` 为 `is_live` / `is_upcoming` 时为 true。
    /// 直播没有固定时长，解析层据此给前端更准确的提示。
    pub is_live: bool,
    pub entry_count: u32,
    pub formats: Vec<ProbeFormat>,
    /// 顶层扩展名：图片 / 单个媒体文件只有它，没有 `formats`。
    pub ext: Option<String>,
}

/// 解析 `--dump-single-json` 的输出。
///
/// 输出是一整个 JSON 对象（不是 `--dump-json` 的每行一个），所以直接 `from_str`。
/// stderr 混进来时首字符不是 `{`，直接返回 None 交给上层报错。
pub fn parse_probe_json(text: &str) -> Option<ProbeInfo> {
    let trimmed = text.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let root: serde_json::Value = serde_json::from_str(trimmed).ok()?;

    let is_playlist = root.get("_type").and_then(|v| v.as_str()) == Some("playlist");
    // 直播取顶层状态：播放列表取第一项时条目本身也带 live_status，这里都读一遍。
    let live_status = root
        .get("live_status")
        .and_then(|v| v.as_str())
        .or_else(|| {
            root.get("entries")
                .and_then(|v| v.as_array())
                .and_then(|list| list.first())
                .and_then(|entry| entry.get("live_status"))
                .and_then(|v| v.as_str())
        });
    let is_live = matches!(live_status, Some("is_live" | "is_upcoming" | "post_live"));
    let entry_count = root
        .get("entries")
        .and_then(|v| v.as_array())
        .map(|list| list.len() as u32)
        .unwrap_or(0);

    // 播放列表取第一个条目当主条目：本轮固定 `--no-playlist`，正常走不到这里；
    // 留着是为了用户粘合集链接时至少能解析出一个可下的目标。
    let value = if is_playlist {
        root.get("entries")
            .and_then(|v| v.as_array())
            .and_then(|list| list.first())
            .cloned()
            .unwrap_or(root)
    } else {
        root
    };

    let title = value
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let id = value
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    // 标题与 id 全空说明这不是一个可解析的媒体地址（可能是 HTML 错误页）。
    if title.is_empty() && id.is_empty() {
        return None;
    }

    let uploader = value
        .get("uploader")
        .and_then(|v| v.as_str())
        .or_else(|| value.get("channel").and_then(|v| v.as_str()))
        .map(str::to_string);

    let duration_ms = value
        .get("duration")
        .and_then(|v| v.as_f64())
        .map(|secs| (secs * 1000.0).round() as i64);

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

    let webpage_url = value
        .get("webpage_url")
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let extractor = value
        .get("extractor_key")
        .and_then(|v| v.as_str())
        .or_else(|| value.get("extractor").and_then(|v| v.as_str()))
        .map(str::to_string);

    let formats = value
        .get("formats")
        .and_then(|v| v.as_array())
        .map(|list| {
            list.iter()
                .filter_map(parse_probe_format)
                // 故事板 / 封面这类「格式」既没画面也没声音，列出来只会让用户困惑。
                .filter(|format| {
                    codec_present(format.vcodec.as_deref())
                        || codec_present(format.acodec.as_deref())
                        || format.protocol.as_deref() == Some("m3u8_native")
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    Some(ProbeInfo {
        id,
        title,
        uploader,
        duration_ms,
        thumbnail_url,
        webpage_url,
        extractor,
        is_playlist,
        is_live,
        entry_count,
        formats,
        ext: value
            .get("ext")
            .and_then(|v| v.as_str())
            .map(str::to_string),
    })
}

fn parse_probe_format(value: &serde_json::Value) -> Option<ProbeFormat> {
    let format_id = value.get("format_id").and_then(|v| v.as_str())?.trim();
    if format_id.is_empty() {
        return None;
    }
    let text = |key: &str| value.get(key).and_then(|v| v.as_str()).map(str::to_string);
    Some(ProbeFormat {
        format_id: format_id.to_string(),
        ext: text("ext"),
        height: value.get("height").and_then(|v| v.as_i64()),
        fps: value.get("fps").and_then(|v| v.as_f64()),
        vcodec: text("vcodec"),
        acodec: text("acodec"),
        // 直播 / HLS 常常只有 filesize_approx，先取精确值再退估算值。
        filesize: value
            .get("filesize")
            .and_then(|v| v.as_i64())
            .or_else(|| value.get("filesize_approx").and_then(|v| v.as_i64())),
        protocol: text("protocol"),
        url: text("url").filter(|value| !value.trim().is_empty()),
        format_note: text("format_note").filter(|value| !value.trim().is_empty()),
        audio_ext: text("audio_ext"),
        http_headers: parse_http_headers(value.get("http_headers")),
    })
}

fn parse_http_headers(value: Option<&serde_json::Value>) -> Vec<(String, String)> {
    let Some(map) = value.and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    map.iter()
        .filter_map(|(name, raw)| {
            let value = raw.as_str()?.trim();
            if name.trim().is_empty() || value.is_empty() {
                return None;
            }
            Some((name.trim().to_string(), value.to_string()))
        })
        .collect()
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
    let file = parts
        .next()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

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
    // yt-dlp 模板取不到时会打印字面量 `NA`
    if body.is_empty() || body.eq_ignore_ascii_case("NA") {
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
        assert_eq!(
            search_target(Provider::Bilibili, " 猫 ", 3),
            "bilisearch3:猫"
        );
        assert_eq!(
            search_target(Provider::Youtube, "cat", 999),
            "ytsearch20:cat"
        );
        assert_eq!(clamp_limit(None), DEFAULT_SEARCH_LIMIT);
        assert_eq!(clamp_limit(Some(5)), 5);
        assert_eq!(clamp_limit(Some(1000)), MAX_SEARCH_LIMIT);
    }

    #[test]
    fn search_args_carry_anti_bot_headers_and_no_flat_playlist() {
        let args = search_args(Provider::Bilibili, "猫", 3);
        assert!(
            !args.iter().any(|a| a == "--flat-playlist"),
            "flat 模式没有标题"
        );
        assert!(args.windows(2).any(
            |w| w[0] == "--add-header" && w[1].starts_with("Referer:https://www.bilibili.com")
        ));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--add-header" && w[1].starts_with("User-Agent:Mozilla")));
        assert_eq!(args.last().unwrap(), "bilisearch3:猫");

        // YouTube 不该带 B 站 Referer
        let yt = search_args(Provider::Youtube, "cat", 3);
        assert!(!yt.iter().any(|a| a.contains("bilibili")));
    }

    #[test]
    fn flat_playlist_args_uses_flat_dump_and_keeps_headers() {
        let cookie_file = std::path::Path::new("C:/tmp/cookies.txt");
        let args = flat_playlist_args_with_cookie(
            "https://space.bilibili.com/123/channel/seriesdetail?sid=1",
            &[
                ("Cookie".to_string(), "SESSDATA=x".to_string()),
                (
                    "Referer".to_string(),
                    "https://space.bilibili.com/".to_string(),
                ),
            ],
            Some(cookie_file),
        );
        assert!(args.iter().any(|a| a == "--flat-playlist"));
        assert!(args.iter().any(|a| a == "--dump-json"));
        assert!(!args.iter().any(|a| a == "--dump-single-json"));
        assert!(
            !args.iter().any(|a| a == "--no-playlist"),
            "订阅要枚举整表，不能 no-playlist"
        );
        assert!(
            args.windows(2)
                .any(|w| w[0] == "--cookies" && w[1] == "C:/tmp/cookies.txt"),
            "Cookie 走按域限定的文件，不走 --add-header"
        );
        assert!(
            !args.iter().any(|a| a.starts_with("Cookie:")),
            "Cookie 不能进命令行参数"
        );
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--add-header" && w[1] == "Referer:https://space.bilibili.com/"));
        assert_eq!(
            args.last().unwrap(),
            "https://space.bilibili.com/123/channel/seriesdetail?sid=1"
        );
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
            None,
            None,
        );
        assert!(video
            .windows(2)
            .any(|w| w[0] == "-f" && w[1].contains("height<=720")));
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
        assert!(
            video.iter().any(|a| a == "--windows-filenames"),
            "Windows 标题落盘必须洗文件名"
        );
        assert!(
            video
                .windows(2)
                .any(|w| w[0] == "--encoding" && w[1] == "utf-8"),
            "管道输出必须是 UTF-8，否则中文路径会把读行打断"
        );
        assert_eq!(crate::filename::YTDLP_OUTPUT_TEMPLATE, "%(id)s.%(ext)s");
        assert!(video
            .windows(2)
            .any(|w| w[0] == "-P" && w[1] == "home:C:/tmp/dl"));
        assert!(video
            .windows(2)
            .any(|w| { w[0] == "-o" && w[1] == crate::filename::YTDLP_OUTPUT_TEMPLATE }));
        assert!(
            video
                .windows(2)
                .any(|w| w[0] == "--print" && w[1] == DONE_TEMPLATE_AFTER_MOVE),
            "需要 after_move 完成行"
        );
        assert!(
            video
                .windows(2)
                .any(|w| w[0] == "--print" && w[1] == DONE_TEMPLATE_AFTER_VIDEO),
            "需要 after_video 完成行兜底"
        );

        let audio = download_args(
            "https://example.com/x",
            Quality::Audio,
            dir,
            None,
            None,
            None,
            None,
        );
        assert!(audio.iter().any(|a| a == "--extract-audio"));
        assert!(audio
            .windows(2)
            .any(|w| w[0] == "--audio-format" && w[1] == "mp3"));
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
            None,
            None,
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
        assert!(args
            .windows(2)
            .any(|w| { w[0] == "-o" && w[1] == crate::filename::YTDLP_OUTPUT_TEMPLATE }));
    }

    #[test]
    fn download_args_without_ffmpeg_does_not_convert_subs() {
        let args = download_args(
            "https://example.com/a.mp4",
            Quality::P1080,
            std::path::Path::new("C:/tmp/dl"),
            None,
            Some(std::path::Path::new("C:/tmp/subs")),
            None,
            None,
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
        assert!(parse_done_line("HDMDONE|NA").is_none());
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

    #[test]
    fn format_id_rejects_injection() {
        assert_eq!(validate_format_id(" 137 ").unwrap(), "137");
        assert_eq!(validate_format_id("137+ba").unwrap(), "137+ba");
        assert!(validate_format_id("-f").is_err());
        assert!(validate_format_id("137; rm -rf /").is_err());
        assert!(validate_format_id("").is_err());
    }

    #[test]
    fn probe_args_dump_json_without_download() {
        let args = probe_args("https://www.bilibili.com/video/BV1", &[]);
        assert!(args.iter().any(|a| a == "--dump-single-json"));
        assert!(args.iter().any(|a| a == "--skip-download"));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--socket-timeout" && w[1] == "30"));
        // 解析不该打印进度行（那是下载才有的）
        assert!(!args.iter().any(|a| a == "--progress"));
        assert!(args.windows(2).any(
            |w| w[0] == "--add-header" && w[1].starts_with("Referer:https://www.bilibili.com")
        ));
        assert_eq!(args.last().unwrap(), "https://www.bilibili.com/video/BV1");

        let with_cookie = probe_args_with_cookie(
            "https://example.com/v",
            &[("Cookie".to_string(), "a=1".to_string())],
            Some(std::path::Path::new("C:/tmp/cookies.txt")),
        );
        assert!(with_cookie
            .windows(2)
            .any(|w| w[0] == "--cookies" && w[1] == "C:/tmp/cookies.txt"));
        assert!(
            !with_cookie.iter().any(|a| a.starts_with("Cookie:")),
            "Cookie 不能进命令行参数"
        );
        // 非 B 站不带 Referer，只带 UA 与 Cookie 文件
        assert_eq!(
            with_cookie.iter().filter(|a| *a == "--add-header").count(),
            1
        );
    }

    #[test]
    fn parses_probe_json_with_formats() {
        let json = r#"{"_type":"video","id":"BV1","title":"t","duration":12.5,
            "uploader":"up","thumbnail":"https://x/c.jpg",
            "webpage_url":"https://www.bilibili.com/video/BV1","extractor_key":"BiliBili",
            "formats":[
              {"format_id":"137","ext":"mp4","height":1080,"vcodec":"avc1.640028","acodec":"none","filesize":1000,"protocol":"https"},
              {"format_id":"sb0","ext":"mhtml","vcodec":"none","acodec":"none","protocol":"mhtml"}
            ]}"#;
        let info = parse_probe_json(json).expect("should parse");
        assert_eq!(info.title, "t");
        assert_eq!(info.duration_ms, Some(12_500));
        assert_eq!(info.extractor.as_deref(), Some("BiliBili"));
        assert_eq!(info.formats.len(), 1, "故事板要被过滤掉");
        assert_eq!(info.formats[0].format_id, "137");
        assert!(info.formats[0].is_video_only());
        assert_eq!(info.formats[0].selector(), "137+ba");
        assert!(info.formats[0].label().contains("1080p"));
    }

    #[test]
    fn probe_json_rejects_non_json_and_empty_payload() {
        assert!(parse_probe_json("ERROR: nope").is_none());
        assert!(parse_probe_json(r#"{"formats":[]}"#).is_none());
    }

    #[test]
    fn probe_json_detects_live_status() {
        let live = parse_probe_json(
            r#"{"id":"room-1","title":"live","live_status":"is_live","formats":[]}"#,
        )
        .expect("should parse");
        assert!(live.is_live);
        assert!(!live.is_playlist);

        let upcoming =
            parse_probe_json(r#"{"id":"room-2","title":"soon","live_status":"is_upcoming"}"#)
                .expect("should parse");
        assert!(upcoming.is_live);

        let vod = parse_probe_json(r#"{"id":"v-1","title":"vod","live_status":"not_live"}"#)
            .expect("should parse");
        assert!(!vod.is_live);
    }

    #[test]
    fn live_probe_keeps_stream_url_and_uses_format_note() {
        let json = r#"{
            "id":"12285059","title":"live","live_status":"is_live",
            "formats":[{
              "format_id":"ultra_high_res-0",
              "url":"https://cdn.example.com/live.flv?expires=1",
              "ext":"flv","vcodec":"hevc","audio_ext":"none",
              "format_note":"超清","protocol":"https",
              "http_headers":{"Referer":"https://live.bilibili.com/12285059"}
            }]
        }"#;
        let info = parse_probe_json(json).expect("should parse live");
        assert!(info.is_live);
        assert_eq!(info.formats.len(), 1);
        let format = &info.formats[0];
        assert_eq!(
            format.url.as_deref(),
            Some("https://cdn.example.com/live.flv?expires=1")
        );
        assert_eq!(format.selector_for(true), "ultra_high_res-0");
        assert_eq!(format.label_for(true), "超清 · flv · hevc");
        assert_eq!(
            format.http_headers,
            vec![(
                "Referer".to_string(),
                "https://live.bilibili.com/12285059".to_string()
            )]
        );
    }

    #[test]
    fn download_args_retry_against_cdn_timeout() {
        let args = download_args(
            "https://www.bilibili.com/video/BV1",
            Quality::Best,
            std::path::Path::new("C:/tmp/dl"),
            None,
            None,
            None,
            None,
        );
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--socket-timeout" && w[1] == "30"));
        assert!(args.windows(2).any(|w| w[0] == "--retries" && w[1] == "3"));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--fragment-retries" && w[1] == "3"));
    }

    #[test]
    fn download_args_use_probe_selector_with_fallback() {
        let args = download_args(
            "https://example.com/a.mp4",
            Quality::Best,
            std::path::Path::new("C:/tmp/dl"),
            None,
            None,
            Some("137+ba"),
            None,
        );
        assert!(args
            .windows(2)
            .any(|w| w[0] == "-f" && w[1] == "137+ba/bv*+ba/b"));
    }

    #[test]
    fn download_args_with_headers_uses_cookie_file_not_header() {
        let args = download_args_with_headers(
            "https://example.com/v",
            Quality::Best,
            std::path::Path::new("C:/tmp/dl"),
            None,
            None,
            None,
            None,
            &[
                ("Cookie".to_string(), "SESSDATA=secret".to_string()),
                (
                    "Referer".to_string(),
                    "https://example.com/page".to_string(),
                ),
            ],
            Some(std::path::Path::new("C:/tmp/cookies.txt")),
        );
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--cookies" && w[1] == "C:/tmp/cookies.txt"));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--add-header" && w[1] == "Referer:https://example.com/page"));
        assert!(
            !args.iter().any(|a| a.contains("SESSDATA")),
            "Cookie 不能出现在命令行"
        );
    }

    #[test]
    fn download_args_can_use_custom_output_template() {
        let args = download_args(
            "https://example.com/a.mp4",
            Quality::Best,
            std::path::Path::new("C:/tmp/dl"),
            None,
            None,
            None,
            Some("我的视频.%(ext)s"),
        );
        assert!(args
            .windows(2)
            .any(|w| w[0] == "-o" && w[1] == "我的视频.%(ext)s"));
    }
}
