//! Cookie 的域限定与临时文件封装。
//!
//! 为什么不再用 `--add-header Cookie:...` 透传：`--add-header` 会带到进程的**每一个**
//! HTTP 请求上（包括重定向到第三方 CDN 的请求），命令行参数也会出现在同机其他进程
//! 可见的进程列表里。改为写一份 Netscape 格式的临时 cookie 文件，交给工具自己按域
//! 匹配发送：
//! - yt-dlp：`--cookies <file>`
//! - aria2：`--load-cookies=<file>`
//! - gallery-dl：`--cookies <file>`
//!
//! 域按「任务 URL 的可注册域」限定（`www.bilibili.com` → `.bilibili.com`）：
//! 同站子域能带上登录态，第三方 CDN 域名带不到。临时文件由 [`TempCookieFile`]
//! 在 Drop 时删除。

use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

/// 常见的二级后缀：这些域名要保留三段（`foo.co.uk`），否则会把 `.co.uk` 当作用户域。
const TWO_LEVEL_SUFFIXES: &[&str] = &[
    "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn", "com.hk", "com.tw", "com.mo",
    "co.jp", "ne.jp", "or.jp", "co.uk", "org.uk", "ac.uk", "gov.uk", "co.kr", "or.kr", "com.au",
    "net.au", "com.br", "com.sg", "com.my", "co.in", "co.nz", "co.za", "com.tr", "com.mx",
    "com.ar", "co.id", "com.vn", "com.ph", "com.ua", "com.ru",
];

/// 单份 Cookie 头最多拆多少对，防止异常超长值把临时文件写爆。
const MAX_COOKIE_PAIRS: usize = 200;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// 从 URL 里取小写 host（不含端口 / 用户信息）；IPv6 字面量保留方括号。
pub fn host_of(url: &str) -> Option<String> {
    let rest = url.split_once("://")?.1;
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    if authority.starts_with('[') {
        let end = authority.find(']')?;
        return Some(authority[..=end].to_ascii_lowercase());
    }
    let host = authority
        .split(':')
        .next()
        .unwrap_or(authority)
        .trim()
        .to_ascii_lowercase();
    (!host.is_empty()).then_some(host)
}

fn is_ip_literal(host: &str) -> bool {
    if host.starts_with('[') {
        return true;
    }
    host.chars().all(|c| c.is_ascii_digit() || c == '.')
}

/// 任务 URL 的 Cookie 作用域：可注册域加前导点；IP / localhost / 单段主机原样返回。
pub fn cookie_scope_domain(host: &str) -> String {
    let host = host.trim().trim_start_matches('.').to_ascii_lowercase();
    if host.is_empty() || is_ip_literal(&host) || host == "localhost" || !host.contains('.') {
        return host;
    }
    let labels: Vec<&str> = host.split('.').collect();
    let n = labels.len();
    let last_two = if n >= 2 {
        format!("{}.{}", labels[n - 2], labels[n - 1])
    } else {
        String::new()
    };
    let suffix_len = if n >= 3 && TWO_LEVEL_SUFFIXES.contains(&last_two.as_str()) {
        2
    } else {
        1
    };
    let keep = (suffix_len + 1).min(n);
    format!(".{}", labels[n - keep..].join("."))
}

/// 拆 `name=value; name2=value2`；丢弃空名、含控制字符或制表符的项（Netscape 用制表符分列）。
pub fn parse_cookie_header(header: &str) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    for part in header.split(';') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let Some((name, value)) = part.split_once('=') else {
            continue;
        };
        let name = name.trim();
        let value = value.trim();
        if name.is_empty() {
            continue;
        }
        if name.contains(['\t', '\r', '\n']) || value.contains(['\t', '\r', '\n']) {
            continue;
        }
        pairs.push((name.to_string(), value.to_string()));
        if pairs.len() >= MAX_COOKIE_PAIRS {
            break;
        }
    }
    pairs
}

/// 生成 Netscape HTTP Cookie File 内容；没有可用 Cookie 或解析不出 host 时返回 None。
pub fn netscape_cookie_file(host: &str, cookie_header: &str) -> Option<String> {
    let domain = cookie_scope_domain(host);
    if domain.is_empty() {
        return None;
    }
    let pairs = parse_cookie_header(cookie_header);
    if pairs.is_empty() {
        return None;
    }
    let include_sub = if domain.starts_with('.') {
        "TRUE"
    } else {
        "FALSE"
    };
    let mut out = String::from("# Netscape HTTP Cookie File\n");
    for (name, value) in pairs {
        out.push_str(&format!(
            "{domain}\t{include_sub}\t/\tFALSE\t0\t{name}\t{value}\n"
        ));
    }
    Some(out)
}

/// 从透传的请求头列表里取 Cookie 值（大小写不敏感）。
pub fn cookie_header_value(headers: &[(String, String)]) -> Option<&str> {
    headers
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("cookie"))
        .map(|(_, value)| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

/// 两个 URL 是否在同一个 Cookie 作用域（用于重定向跳转时决定要不要继续带 Cookie）。
pub fn same_cookie_scope(a: &str, b: &str) -> bool {
    match (host_of(a), host_of(b)) {
        (Some(ha), Some(hb)) => cookie_scope_domain(&ha) == cookie_scope_domain(&hb),
        _ => false,
    }
}

fn temp_path() -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!(
        "hdm-cookies-{}-{}-{}.txt",
        std::process::id(),
        nanos,
        seq
    ))
}

/// 临时 Cookie 文件；Drop 时自动删除。
///
/// 用法：`let cookie_file = TempCookieFile::create(&url, cookie);`
/// 然后把 `cookie_file.path()` 传给参数构建函数，变量活到子进程结束即可。
pub struct TempCookieFile {
    path: Option<PathBuf>,
}

impl TempCookieFile {
    /// `cookie_header` 为 `None` / 空 / 解析不出 host 时返回空壳（不写文件）。
    pub fn create(url: &str, cookie_header: Option<&str>) -> Self {
        let Some(cookie) = cookie_header
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            return Self { path: None };
        };
        let Some(host) = host_of(url) else {
            return Self { path: None };
        };
        let Some(content) = netscape_cookie_file(&host, cookie) else {
            return Self { path: None };
        };
        let path = temp_path();
        match std::fs::write(&path, content) {
            Ok(()) => Self { path: Some(path) },
            // 写不进临时目录就退化为不带 Cookie，不让整个任务失败。
            Err(_) => Self { path: None },
        }
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }
}

impl Drop for TempCookieFile {
    fn drop(&mut self) {
        if let Some(path) = &self.path {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_extraction_handles_ports_and_ipv6() {
        assert_eq!(
            host_of("https://www.bilibili.com/video/BV1?a=1").as_deref(),
            Some("www.bilibili.com")
        );
        assert_eq!(
            host_of("http://127.0.0.1:8080/x").as_deref(),
            Some("127.0.0.1")
        );
        assert_eq!(host_of("http://[::1]:8080/x").as_deref(), Some("[::1]"));
        assert_eq!(
            host_of("http://user:pw@Example.COM:81/").as_deref(),
            Some("example.com")
        );
        assert!(host_of("not a url").is_none());
    }

    #[test]
    fn scope_keeps_registrable_domain() {
        assert_eq!(cookie_scope_domain("www.bilibili.com"), ".bilibili.com");
        assert_eq!(cookie_scope_domain("bilibili.com"), ".bilibili.com");
        assert_eq!(cookie_scope_domain("i0.hdslb.com"), ".hdslb.com");
        assert_eq!(cookie_scope_domain("www.foo.co.uk"), ".foo.co.uk");
        assert_eq!(cookie_scope_domain("foo.com.cn"), ".foo.com.cn");
        assert_eq!(cookie_scope_domain("127.0.0.1"), "127.0.0.1");
        assert_eq!(cookie_scope_domain("localhost"), "localhost");
        assert_eq!(cookie_scope_domain("[::1]"), "[::1]");
    }

    #[test]
    fn same_scope_compares_registrable_domains() {
        assert!(same_cookie_scope(
            "https://www.bilibili.com/a",
            "https://api.bilibili.com/b"
        ));
        assert!(!same_cookie_scope(
            "https://www.bilibili.com/a",
            "https://cdn.bilivideo.com/b"
        ));
        assert!(!same_cookie_scope("not a url", "https://a.com"));
    }

    #[test]
    fn cookie_header_parsing_skips_garbage() {
        let pairs =
            parse_cookie_header("SESSDATA=abc==; bili_jct=xyz ; ; broken; bad\tname=1; =empty");
        assert_eq!(
            pairs,
            vec![
                ("SESSDATA".to_string(), "abc==".to_string()),
                ("bili_jct".to_string(), "xyz".to_string()),
            ]
        );
    }

    #[test]
    fn netscape_file_contains_domain_scoped_lines() {
        let content =
            netscape_cookie_file("www.bilibili.com", "SESSDATA=abc; bili_jct=xyz").unwrap();
        let mut lines = content.lines();
        assert_eq!(lines.next(), Some("# Netscape HTTP Cookie File"));
        assert_eq!(
            lines.next(),
            Some(".bilibili.com\tTRUE\t/\tFALSE\t0\tSESSDATA\tabc")
        );
        assert_eq!(
            lines.next(),
            Some(".bilibili.com\tTRUE\t/\tFALSE\t0\tbili_jct\txyz")
        );
        assert!(netscape_cookie_file("www.bilibili.com", "   ").is_none());
    }

    #[test]
    fn cookie_header_value_is_case_insensitive() {
        let headers = vec![("cookie".to_string(), " a=1 ".to_string())];
        assert_eq!(cookie_header_value(&headers), Some("a=1"));
        assert_eq!(cookie_header_value(&[]), None);
    }

    #[test]
    fn temp_cookie_file_is_removed_on_drop() {
        let file = TempCookieFile::create("https://example.com/a", Some("a=1"));
        let path = file.path().expect("应当写出临时文件").to_path_buf();
        assert!(path.exists());
        let content = std::fs::read_to_string(&path).unwrap();
        assert!(content.contains(".example.com\tTRUE\t/\tFALSE\t0\ta\t1"));
        drop(file);
        assert!(!path.exists());
    }

    #[test]
    fn temp_cookie_file_skips_missing_inputs() {
        assert!(TempCookieFile::create("https://example.com/a", None)
            .path()
            .is_none());
        assert!(TempCookieFile::create("https://example.com/a", Some("  "))
            .path()
            .is_none());
        assert!(TempCookieFile::create("not-a-url", Some("a=1"))
            .path()
            .is_none());
    }
}
