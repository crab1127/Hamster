//! 跨平台路径处理。
//!
//! 入库路径必须先经过 [`normalize_for_db`]：Windows 大小写、斜杠方向、`..`、符号链接
//! 都会让同一个文件被当成两条记录。所有比较（查重、根目录校验）都用规范化后的字符串。

use std::path::{Path, PathBuf};

/// 规范化路径，产出可直接写库的字符串。
///
/// - 优先 `canonicalize()`；文件不存在时退回“绝对路径拼接”（不因临时缺失而失败）。
/// - Windows：去 verbatim 前缀、盘符大写、分隔符统一 `\`。
/// - 去掉尾部多余分隔符（根目录保留）。
pub fn normalize_for_db(path: &Path) -> String {
    let absolute = canonicalize_lossy(path);
    let raw = absolute.to_string_lossy().to_string();
    let raw = strip_verbatim(&raw);
    let mut normalized = raw;

    if cfg!(windows) {
        normalized = normalized.replace('/', "\\");
        normalized = uppercase_drive_letter(&normalized);
    }

    trim_trailing_separator(&normalized)
}

/// `canonicalize` 的宽松版本：失败时尽量拼出绝对路径，实在不行原样返回。
pub fn canonicalize_lossy(path: &Path) -> PathBuf {
    if let Ok(path) = path.canonicalize() {
        return path;
    }
    if path.is_absolute() {
        return path.to_path_buf();
    }
    match std::env::current_dir() {
        Ok(cwd) => cwd.join(path),
        Err(_) => path.to_path_buf(),
    }
}

/// `path` 是否位于 `root` 之内（两者都先规范化，防 `..` 与符号链接逃逸）。
///
/// 相等也算“在内”，用于扫描单个文件的场景。
pub fn is_within_root(path: &Path, root: &Path) -> bool {
    let path = canonicalize_lossy(path);
    let root = canonicalize_lossy(root);
    path.starts_with(&root)
}

/// 两个**已规范化**的路径字符串是否构成覆盖关系。
///
/// 与 [`is_within_root`] 的区别：不做 `canonicalize`（调用方拿到的已经是
/// `normalize_for_db` 的产物），因此可以比较**还不存在的目录**——添加监控根时
/// 目录已经存在，但要拦截的是“已登记的根”，逐条 canonicalize 既慢又会受权限影响。
///
/// Windows 上不区分大小写（`D:\Media` 与 `D:\media` 是同一个目录），
/// 边界必须落在分隔符上，否则 `D:\media` 会误判为覆盖 `D:\media2`。
pub fn is_path_within(outer: &str, inner: &str) -> bool {
    fn fold(raw: &str) -> String {
        let unified = raw.replace('/', "\\");
        if cfg!(windows) {
            unified.to_lowercase()
        } else {
            unified
        }
    }

    let outer = fold(outer);
    let inner = fold(inner);
    if outer == inner {
        return true;
    }
    let prefix = if outer.ends_with('\\') {
        outer
    } else {
        format!("{outer}\\")
    };
    inner.starts_with(&prefix)
}

/// 只有“绝对路径 + 普通文件 + 不是符号链接”才允许物理删除。
///
/// `symlink_metadata` 读的是链接本身，指向文件的符号链接在这里会返回 `is_file() == false`，
/// 从而被拒——避免“删一个快捷方式却删掉了别处的真文件”。
pub fn is_deletable_file(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata.file_type().is_file(),
        Err(_) => false,
    }
}

/// 按扩展名猜 MIME。只覆盖素材库会收录的格式，未知返回 `None`。
pub fn guess_mime(extension: &str) -> Option<&'static str> {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    Some(match extension.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "gif" => "image/gif",
        "tif" | "tiff" => "image/tiff",
        "mp4" => "video/mp4",
        "m4v" => "video/x-m4v",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "webm" => "video/webm",
        "flv" => "video/x-flv",
        "ts" => "video/mp2t",
        "wmv" => "video/x-ms-wmv",
        "mpg" | "mpeg" => "video/mpeg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "opus" => "audio/opus",
        "psd" => "image/vnd.adobe.photoshop",
        "svg" => "image/svg+xml",
        // 文档类：前端有预览器，服务端只负责给对 Content-Type。
        "pdf" => "application/pdf",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" | "xlsm" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "csv" => "text/csv",
        "tsv" => "text/tab-separated-values",
        "md" | "markdown" => "text/markdown",
        "txt" => "text/plain",
        _ => return None,
    })
}

/// Windows 上 `canonicalize` 会返回 `\\?\C:\...` 或 `\\?\UNC\server\share`，
/// 直接入库会让前端展示很难看，也会让 starts_with 比较失效。
fn strip_verbatim(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = path.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    path.to_string()
}

/// `c:\x` → `C:\x`。只处理 `X:` 形式，UNC 路径不含盘符。
fn uppercase_drive_letter(path: &str) -> String {
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_lowercase() {
        let mut chars = path.chars();
        let first = chars.next().unwrap().to_ascii_uppercase();
        return format!("{first}{}", chars.as_str());
    }
    path.to_string()
}

/// 去掉尾部多余的 `/` 或 `\`，但保留根（`C:\`、`/`、`\\server\share`）。
fn trim_trailing_separator(path: &str) -> String {
    let is_root = |candidate: &str| {
        candidate == "/"
            || candidate == "\\"
            // 裸盘符（`C:`）与 `C:\` 都算根，不能继续裁。
            || (candidate.len() == 2 && candidate.as_bytes()[1] == b':')
            || (candidate.len() == 3
                && candidate.as_bytes()[1] == b':'
                && (candidate.ends_with('\\') || candidate.ends_with('/')))
            || candidate.chars().filter(|c| *c == '\\').count() == 3 && candidate.starts_with(r"\\")
    };

    let mut trimmed = path;
    while trimmed.len() > 1 && (trimmed.ends_with('/') || trimmed.ends_with('\\')) {
        let candidate = &trimmed[..trimmed.len() - 1];
        if is_root(candidate) {
            break;
        }
        trimmed = candidate;
    }
    trimmed.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_removes_trailing_separator() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.png");
        std::fs::write(&file, b"x").unwrap();

        let with_sep = format!("{}{}", file.display(), std::path::MAIN_SEPARATOR);
        assert_eq!(
            normalize_for_db(Path::new(&with_sep)),
            normalize_for_db(&file)
        );
    }

    #[test]
    fn normalize_resolves_relative_path() {
        let relative = Path::new("some/relative/file.png");
        let normalized = normalize_for_db(relative);
        assert!(
            Path::new(&normalized).is_absolute(),
            "应产出绝对路径: {normalized}"
        );
    }

    #[test]
    fn normalize_keeps_non_ascii() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("美食视频.mp4");
        std::fs::write(&file, b"x").unwrap();
        let normalized = normalize_for_db(&file);
        assert!(normalized.contains("美食视频.mp4"), "{normalized}");
    }

    #[test]
    fn normalize_strips_verbatim_prefix() {
        assert_eq!(strip_verbatim(r"\\?\C:\media\a.png"), r"C:\media\a.png");
        assert_eq!(
            strip_verbatim(r"\\?\UNC\server\share\a.png"),
            r"\\server\share\a.png"
        );
        assert_eq!(strip_verbatim("/home/a.png"), "/home/a.png");
    }

    #[cfg(windows)]
    #[test]
    fn windows_normalizes_slashes_and_drive_case() {
        assert_eq!(uppercase_drive_letter("c:\\media"), "C:\\media");
        assert_eq!(uppercase_drive_letter(r"\\server\share"), r"\\server\share");

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("b.png");
        std::fs::write(&file, b"x").unwrap();
        let mixed = file.to_string_lossy().replace('\\', "/");
        let normalized = normalize_for_db(Path::new(&mixed));
        assert!(
            !normalized.contains('/'),
            "分隔符应统一为反斜杠: {normalized}"
        );
    }

    #[test]
    fn root_separator_is_preserved() {
        assert_eq!(trim_trailing_separator("/"), "/");
        assert_eq!(trim_trailing_separator("/home/media/"), "/home/media");
        assert_eq!(trim_trailing_separator("C:\\"), "C:\\");
        assert_eq!(trim_trailing_separator("C:\\media\\"), "C:\\media");
    }

    #[test]
    fn within_root_detects_escape() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        let inside = root.join("sub").join("a.png");
        std::fs::write(&inside, b"x").unwrap();
        let outside = dir.path().join("outside.png");
        std::fs::write(&outside, b"x").unwrap();

        assert!(is_within_root(&inside, &root));
        assert!(is_within_root(&root, &root));
        assert!(!is_within_root(&outside, &root));
    }

    #[test]
    fn deletable_only_for_absolute_regular_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.png");
        std::fs::write(&file, b"x").unwrap();

        assert!(is_deletable_file(&file));
        assert!(!is_deletable_file(dir.path()), "目录不能删");
        assert!(
            !is_deletable_file(Path::new("relative.png")),
            "相对路径不能删"
        );
        assert!(!is_deletable_file(&dir.path().join("missing.png")));
    }

    #[test]
    fn path_within_respects_separator_boundary() {
        // 边界必须落在分隔符上：`D:\media` 不覆盖 `D:\media2`。
        assert!(is_path_within(r"D:\media", r"D:\media\2024"));
        assert!(is_path_within(r"D:\media", r"D:\media"));
        assert!(!is_path_within(r"D:\media", r"D:\media2"));
        assert!(!is_path_within(r"D:\media\2024", r"D:\media"));
        // 分隔符方向与尾部斜杠都归一化后再比。
        assert!(is_path_within("D:/media", r"D:\media\2024\"));
        // 盘符大小写不敏感（Windows）；非 Windows 上两者本就不同路径。
        #[cfg(windows)]
        assert!(is_path_within(r"D:\Media", r"d:\media\2024"));
    }

    #[test]
    fn mime_is_guessed_for_supported_formats() {
        assert_eq!(guess_mime("JPG"), Some("image/jpeg"));
        assert_eq!(guess_mime(".mp4"), Some("video/mp4"));
        assert_eq!(guess_mime("mp3"), Some("audio/mpeg"));
        // 文档类（迭代 33）已入库，MIME 必须能猜出来，否则预览拿不到类型。
        assert_eq!(guess_mime("txt"), Some("text/plain"));
        assert_eq!(guess_mime("pdf"), Some("application/pdf"));
        // 白名单之外的格式仍然返回 None。
        assert_eq!(guess_mime("exe"), None);
    }
}
