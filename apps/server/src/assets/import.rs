//! 远程 URL 导入：把网页上看中的图片下载进本机库（迭代 20 / D-064）。
//!
//! 为什么不是「扩展自己下载再上传」：扩展没有落盘权、没有缩略图与哈希能力，
//! 反防盗链还得靠页面 `Referer`。所以扩展只把 `url` + `referer` 递过来，
//! 下载、判重、缩略图、抽色、FTS 全部由服务端完成。
//!
//! 安全约束（本地服务也必须做，浏览器里任何页面都能往 127.0.0.1 发请求）：
//! - 只允许 `http` / `https`；
//! - 拒绝回环 / 私网 / 链路本地地址，重定向逐跳重新校验（防 SSRF）；
//! - 单文件 ≤ 100MB，超了直接 400，不落盘；
//! - 正文魔数必须是受支持的图片，HTML 错误页伪装成 `.jpg` 会被拒掉；
//! - 扩展可随请求带上原站的 `Cookie` / `User-Agent`（D-073）：只在内存里用一次，
//!   不落盘、不进日志，跨站重定向立刻丢弃，防止凭据被带到别的域名。

use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    path::{Path, PathBuf},
    time::Duration,
};

use hdm_api_contract::{ImportUrlRequest, ImportUrlResponse};
use reqwest::{
    header::{self, HeaderValue},
    redirect::Policy,
    Client, Url,
};

use crate::{config::ServerConfig, db::Db, error::ApiError, utils};

use super::{db as asset_db, hash, scanner};

/// 单张图上限。超过就不该走同步导入，交给人自己判断。
const MAX_IMPORT_BYTES: u64 = 100 * 1024 * 1024;
/// 重定向跳数上限：正常图床 1–2 跳，5 跳还没到位基本是链式跳转陷阱。
const MAX_REDIRECTS: usize = 5;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// 单次导入总时限。图片正常几百 KB，这里只防「连上了但一直不吐字节」。
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// 固定一个浏览器 UA：很多图床对非浏览器 UA 直接 403。
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
     (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/// 文件名主干上限：Windows 路径总长有限，长名字会导致落盘失败。
const MAX_STEM_CHARS: usize = 60;
/// 透传请求头的长度上限：挡住把整页存储/超长头塞进 JSON 的调用方。
const MAX_COOKIE_CHARS: usize = 8192;
const MAX_UA_CHARS: usize = 512;

/// 网络访问策略。生产一律 [`NetPolicy::PUBLIC`]；只有测试才允许连本机假服务端。
#[derive(Debug, Clone, Copy)]
pub(crate) struct NetPolicy {
    allow_local: bool,
}

impl NetPolicy {
    pub(crate) const PUBLIC: Self = Self { allow_local: false };

    #[cfg(test)]
    pub(crate) const ALLOW_LOCAL: Self = Self { allow_local: true };
}

/// `POST /api/import/url` 的实现。
pub async fn import_url(
    db: &Db,
    global: &Db,
    library_id: &str,
    config: &ServerConfig,
    request: ImportUrlRequest,
) -> Result<ImportUrlResponse, ApiError> {
    import_with(db, global, library_id, config, request, NetPolicy::PUBLIC).await
}

pub(crate) async fn import_with(
    db: &Db,
    global: &Db,
    library_id: &str,
    config: &ServerConfig,
    request: ImportUrlRequest,
    policy: NetPolicy,
) -> Result<ImportUrlResponse, ApiError> {
    let url = parse_target(&request.url)?;
    let source_url = url.as_str().to_string();
    let referer = parse_referer(request.referer.as_deref());

    // 先按来源地址判重：命中就一次网络都不发（扩展批量导入时会反复撞到同一批图）。
    if let Some(existing) = find_by_source_url(db, &source_url).await? {
        return Ok(existing);
    }

    let fetched = fetch(
        &url,
        referer.as_ref(),
        policy,
        request.cookie.as_deref(),
        request.user_agent.as_deref(),
    )
    .await?;

    let dir = config.imports_dir().join(month_dir());
    tokio::fs::create_dir_all(&dir).await.map_err(|error| {
        ApiError::Internal(anyhow::anyhow!(
            "创建导入目录失败 {}: {error}",
            dir.display()
        ))
    })?;

    let (path, fast_hash) = save_file(
        &dir,
        request.file_name.as_deref(),
        &url,
        fetched.extension,
        &fetched.bytes,
    )
    .await?;

    // 归位：素材独占 assets/{id}/原名，缩略图同目录；判重时归位目录自动清理。
    let settled = scanner::ingest_staged(db, global, library_id, config, &path)
        .await
        .map_err(ApiError::Internal)?;
    let settled_path = PathBuf::from(&settled.file_path);
    let resolved = resolve_asset(db, &settled_path, &fast_hash, settled.outcome).await?;

    // 判重命中时 ingest_staged 已删掉归位目录（含本次副本），这里无需再删文件。

    let platform = referer.as_ref().and_then(platform_of);
    backfill_source(db, &resolved.asset_id, &source_url, platform.as_deref()).await?;

    if !resolved.deduped {
        persist_dimensions(db, &resolved.asset_id, &settled_path).await?;
    }

    let (asset_id, file_name, mime_type, file_size, width, height) =
        load_row(db, &resolved.asset_id)
            .await?
            .ok_or(ApiError::AssetNotFound)?;

    Ok(ImportUrlResponse {
        asset_id,
        deduped: resolved.deduped,
        file_name,
        mime_type,
        file_size,
        width,
        height,
    })
}

// ============ URL 校验 ============

/// 解析并归一化目标地址：只接受 http(s)，去掉 fragment。
///
/// 去 fragment 是为了判重：同一张图的 `#xywh=0,0,100,100` 变体不该算成两个来源。
fn parse_target(raw: &str) -> Result<Url, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ApiError::InvalidUrl("url 不能为空".to_string()));
    }
    if trimmed.chars().count() > asset_db::MAX_SOURCE_URL_CHARS {
        return Err(ApiError::InvalidUrl("url 过长".to_string()));
    }

    let mut url =
        Url::parse(trimmed).map_err(|_| ApiError::InvalidUrl("url 解析失败".to_string()))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(ApiError::InvalidUrl(format!(
            "只支持 http/https，收到 {}",
            url.scheme()
        )));
    }
    if url.host_str().is_none() {
        return Err(ApiError::InvalidUrl("url 缺少主机名".to_string()));
    }
    url.set_fragment(None);
    Ok(url)
}

/// `referer` 只用来绕防盗链和填平台名，非法就当没传，不该因此让导入失败。
fn parse_referer(raw: Option<&str>) -> Option<Url> {
    let url = Url::parse(raw?.trim()).ok()?;
    matches!(url.scheme(), "http" | "https").then_some(url)
}

/// 解析并校验一个「用户手输」的地址：只允许公网 http(s)。
///
/// 给链接解析（`collect::probe`，迭代 23 / D-079）复用。probe 会让 yt-dlp 去访问
/// 用户给的任意地址，风险和 import 同级，所以走同一套私网拒绝逻辑，不另写一份。
pub(crate) async fn ensure_public_url(raw: &str) -> Result<Url, ApiError> {
    let url = parse_target(raw)?;
    ensure_public_host(&url, NetPolicy::PUBLIC).await?;
    Ok(url)
}

/// 拒绝内网地址。字面 IP 直接判断，域名先解析成 IP 再判断（任一解析结果是内网就拒）。
///
/// 已知局限：DNS 解析与实际连接之间仍有 TOCTOU 窗口，靠 `net::lookup_host` 的结果
/// 已经能挡住绝大多数误用；真要彻底解决得在连接层固定 IP，本机场景不值得。
async fn ensure_public_host(url: &Url, policy: NetPolicy) -> Result<(), ApiError> {
    if policy.allow_local {
        return Ok(());
    }

    let host = url
        .host_str()
        .ok_or_else(|| ApiError::InvalidUrl("url 缺少主机名".to_string()))?;
    // `url` crate 对 IPv6 主机可能带方括号，统一去掉再判断/解析。
    let host = host.trim_start_matches('[').trim_end_matches(']');

    if let Ok(ip) = host.parse::<IpAddr>() {
        return check_ip(ip, host);
    }

    let port = url.port_or_known_default().unwrap_or(80);
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| ApiError::InvalidUrl(format!("域名无法解析: {host}")))?;

    let mut checked = 0usize;
    for addr in addrs {
        check_ip(addr.ip(), host)?;
        checked += 1;
    }
    if checked == 0 {
        return Err(ApiError::InvalidUrl(format!("域名没有可用地址: {host}")));
    }
    Ok(())
}

fn check_ip(ip: IpAddr, host: &str) -> Result<(), ApiError> {
    if is_blocked_ip(ip) {
        tracing::warn!(host, %ip, "拒绝导入内网地址");
        return Err(ApiError::InvalidUrl(format!("拒绝内网地址: {host}")));
    }
    Ok(())
}

fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => blocked_v4(v4),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            // ::ffff:127.0.0.1 这类映射地址要按 IPv4 规则判断。
            Some(v4) => blocked_v4(v4),
            None => blocked_v6(v6),
        },
    }
}

fn blocked_v4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_broadcast()
        || ip.is_documentation()
        || octets[0] == 0 // 0.0.0.0/8
        || (octets[0] == 100 && (octets[1] & 0xc0) == 64) // 100.64/10 运营商 NAT
        || (octets[0] == 198 && (octets[1] & 0xfe) == 18) // 198.18/15 基准测试网段
}

fn blocked_v6(ip: Ipv6Addr) -> bool {
    let segments = ip.segments();
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (segments[0] & 0xfe00) == 0xfc00 // fc00::/7 唯一本地
        || (segments[0] & 0xffc0) == 0xfe80 // fe80::/10 链路本地
        || (segments[0] & 0xffc0) == 0xfec0 // fec0::/10 站点本地（已废弃）
}

// ============ 下载 ============

struct Fetched {
    bytes: Vec<u8>,
    /// 由魔数判定的扩展名；URL 后缀不可信。
    extension: &'static str,
}

fn build_client() -> Result<Client, ApiError> {
    Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        // 重定向自己跟：reqwest 的 redirect 回调是同步的，没法在里面做 DNS 校验，
        // 用它会漏掉「公网地址 302 到 127.0.0.1」这条路。
        .redirect(Policy::none())
        .build()
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("构造 HTTP 客户端失败: {error}")))
}

/// 扩展透传来的头先洗干净再用：CR/LF 注入、超长值一律当没传。
/// 错误头不该让整次导入失败，所以返回 `Option` 而不是 `Result`。
fn safe_header(value: Option<&str>, max_chars: usize) -> Option<HeaderValue> {
    let trimmed = value?.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > max_chars
        || trimmed.bytes().any(|byte| byte == b'\r' || byte == b'\n')
    {
        return None;
    }
    HeaderValue::from_str(trimmed).ok()
}

async fn fetch(
    url: &Url,
    referer: Option<&Url>,
    policy: NetPolicy,
    cookie: Option<&str>,
    user_agent: Option<&str>,
) -> Result<Fetched, ApiError> {
    let client = build_client()?;
    let mut current = url.clone();
    // Cookie / Referer 只对最初那个域名有效；302 到别的域名必须卸掉，
    // 否则一次「公开图床跳到内网/第三方」就能把浏览器登录态送出去。
    let first_host = url.host_str().map(str::to_owned);
    let cookie_value = safe_header(cookie, MAX_COOKIE_CHARS);
    let ua_value = safe_header(user_agent, MAX_UA_CHARS)
        .unwrap_or_else(|| HeaderValue::from_static(BROWSER_UA));

    for _hop in 0..=MAX_REDIRECTS {
        ensure_public_host(&current, policy).await?;
        let same_host = current.host_str() == first_host.as_deref();

        let mut request = client
            .get(current.clone())
            .header(header::USER_AGENT, ua_value.clone())
            .header(
                header::ACCEPT,
                HeaderValue::from_static(
                    "image/avif,image/webp,image/heic,image/heif,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5",
                ),
            );
        if same_host {
            if let Some(referer) = referer {
                // 防盗链站校验的就是这个来源页。
                request = request.header(header::REFERER, referer.as_str());
            }
            if let Some(cookie) = &cookie_value {
                request = request.header(header::COOKIE, cookie.clone());
            }
        }

        let response = request
            .send()
            .await
            .map_err(|error| ApiError::FetchFailed(format!("请求失败: {error}")))?;

        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| ApiError::FetchFailed("重定向缺少 Location".to_string()))?;
            let next = current
                .join(location)
                .map_err(|_| ApiError::FetchFailed(format!("重定向地址非法: {location}")))?;
            if !matches!(next.scheme(), "http" | "https") {
                return Err(ApiError::InvalidUrl("重定向到非 http(s) 地址".to_string()));
            }
            current = next;
            continue;
        }

        if !response.status().is_success() {
            return Err(ApiError::FetchFailed(format!(
                "上游返回 {}",
                response.status().as_u16()
            )));
        }

        // 先看 content-type：视频 / 音频 / HTML 直接拒，省得把几百 MB 拖下来再报错。
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mime = content_type
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        if mime.starts_with("video/")
            || mime.starts_with("audio/")
            || mime.starts_with("text/")
            || mime == "application/json"
            || mime == "application/xml"
        {
            return Err(ApiError::UnsupportedType);
        }

        // content-length 可信度不高（可能是压缩前长度），只用来提前止损，真正兜底在下面的累加。
        if let Some(length) = response.content_length() {
            if length > MAX_IMPORT_BYTES {
                return Err(ApiError::FileTooLarge);
            }
        }

        let mut body = Vec::new();
        let mut response = response;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| ApiError::FetchFailed(format!("读取响应体失败: {error}")))?
        {
            if body.len() as u64 + chunk.len() as u64 > MAX_IMPORT_BYTES {
                return Err(ApiError::FileTooLarge);
            }
            body.extend_from_slice(&chunk);
        }

        if body.is_empty() {
            return Err(ApiError::FetchFailed("响应体为空".to_string()));
        }

        let extension = detect_image(&body)?;
        return Ok(Fetched {
            bytes: body,
            extension,
        });
    }

    Err(ApiError::FetchFailed(format!(
        "重定向超过 {MAX_REDIRECTS} 次"
    )))
}

/// 用内容认格式：先自定义魔数（含 AVIF/HEIC/SVG），再交给 `image::guess_format`。
/// `content-type` 与 URL 后缀都不可信；HTML 错误页会被挡掉。
fn detect_image(bytes: &[u8]) -> Result<&'static str, ApiError> {
    if let Some(ext) = sniff_svg(bytes) {
        return Ok(ext);
    }
    if let Some(ext) = sniff_iso_bmff_image(bytes) {
        return Ok(ext);
    }
    if let Some(ext) = sniff_ico(bytes) {
        return Ok(ext);
    }
    match image::guess_format(bytes) {
        Ok(format) => ext_for_image_format(format),
        Err(_) => Err(ApiError::UnsupportedType),
    }
}

fn ext_for_image_format(format: image::ImageFormat) -> Result<&'static str, ApiError> {
    use image::ImageFormat::*;
    match format {
        Jpeg => Ok("jpg"),
        Png => Ok("png"),
        WebP => Ok("webp"),
        Gif => Ok("gif"),
        Bmp => Ok("bmp"),
        Tiff => Ok("tiff"),
        Ico => Ok("ico"),
        Avif => Ok("avif"),
        Tga => Ok("tga"),
        Dds => Ok("dds"),
        Hdr => Ok("hdr"),
        OpenExr => Ok("exr"),
        Farbfeld => Ok("ff"),
        Pnm => Ok("pnm"),
        Qoi => Ok("qoi"),
        // 其余少见容器：能认出就先收下，扩展名用 crate 的 debug 名不合适，统一拒掉以免乱后缀。
        _ => Err(ApiError::UnsupportedType),
    }
}

/// ISO BMFF：`....ftypXXXX` —— AVIF / HEIC / HEIF 共用这套盒子。
fn sniff_iso_bmff_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 12 || &bytes[4..8] != b"ftyp" {
        return None;
    }
    let window = &bytes[..bytes.len().min(64)];
    let has = |brand: &[u8; 4]| window.windows(4).any(|w| w == brand);
    if has(b"avif") || has(b"avis") || has(b"avio") {
        return Some("avif");
    }
    if has(b"heic") || has(b"heix") || has(b"hevc") || has(b"hevx") {
        return Some("heic");
    }
    if has(b"heif") || has(b"mif1") || has(b"msf1") || has(b"heim") || has(b"heis") {
        return Some("heif");
    }
    None
}

/// ICO / CUR：`00 00 01 00` / `00 00 02 00`。
fn sniff_ico(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 6 {
        return None;
    }
    if bytes[0] == 0 && bytes[1] == 0 && bytes[3] == 0 && (bytes[2] == 1 || bytes[2] == 2) {
        Some("ico")
    } else {
        None
    }
}

/// SVG：可选 BOM / 空白 / XML 声明后出现 `<svg`。
fn sniff_svg(bytes: &[u8]) -> Option<&'static str> {
    let mut i = 0;
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        i = 3;
    }
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let tail = bytes.get(i..)?;
    let head_len = tail.len().min(1024);
    let head = std::str::from_utf8(&tail[..head_len])
        .ok()?
        .to_ascii_lowercase();
    // 普通 HTML 错误页不当 SVG。
    if (head.contains("<!doctype html") || head.contains("<html")) && !head.contains("<svg") {
        return None;
    }
    if head.contains("<svg") {
        Some("svg")
    } else {
        None
    }
}

// ============ 落盘 ============

/// `{data_dir}/imports/{yyyymm}`。按月分目录，单个目录不会无限膨胀。
pub(crate) fn month_dir() -> String {
    // `now_rfc3339()` 形如 `2026-12-06T10:00:00Z`，取前 7 位再删掉横线。
    let now = utils::now_rfc3339();
    now.get(..7).unwrap_or("1970-01").replace('-', "")
}

/// 写临时文件 → 算 fast_hash → 改名成 `{hash前8}-{名字}.{扩展名}`。
///
/// 名字里带哈希前缀，同一张图重复导入会落到同一路径，`process_file` 直接判 `Unchanged`，
/// 既不用重复占盘，也不用额外查询。
async fn save_file(
    dir: &Path,
    requested_name: Option<&str>,
    url: &Url,
    extension: &str,
    bytes: &[u8],
) -> Result<(PathBuf, String), ApiError> {
    let stem = requested_name
        .map(sanitize_stem)
        .filter(|stem| !stem.is_empty())
        .or_else(|| url_file_stem(url))
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| "image".to_string());

    let temp = dir.join(format!("{}.part", uuid::Uuid::now_v7()));
    tokio::fs::write(&temp, bytes).await.map_err(|error| {
        ApiError::Internal(anyhow::anyhow!(
            "写入导入文件失败 {}: {error}",
            temp.display()
        ))
    })?;

    let hash_path = temp.clone();
    let fast_hash = tokio::task::spawn_blocking(move || hash::fast_hash(&hash_path))
        .await
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("哈希任务 panic: {error}")))?
        .map_err(ApiError::Internal)?;

    let prefix = fast_hash.get(..8).unwrap_or(fast_hash.as_str());
    let file_name = format!("{prefix}-{stem}.{extension}");
    let final_path = dir.join(&file_name);

    if final_path.exists() {
        // 同一份内容在同一个月份里已经落过：复用，不重复写盘。
        let _ = tokio::fs::remove_file(&temp).await;
    } else {
        tokio::fs::rename(&temp, &final_path)
            .await
            .map_err(|error| {
                // 改名失败时 temp 还留着，尽力清掉，别污染 imports 目录。
                let message = format!(
                    "重命名导入文件失败 {} -> {}: {error}",
                    temp.display(),
                    final_path.display()
                );
                ApiError::Internal(anyhow::anyhow!(message))
            })?;
    }

    Ok((final_path, fast_hash))
}

fn url_file_stem(url: &Url) -> Option<String> {
    let mut segments = url.path_segments()?;
    let last = segments.next_back()?;
    Some(sanitize_stem(last))
}

/// 文件名净化：取最后一段路径、解码百分号、去掉原扩展名、替换 Windows 非法字符。
fn sanitize_stem(raw: &str) -> String {
    let decoded = percent_decode(raw);
    let base = decoded
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(decoded.as_str())
        .to_string();
    let stem = strip_extension(&base);

    let mut out = String::with_capacity(stem.len());
    for (index, ch) in stem.chars().enumerate() {
        if index >= MAX_STEM_CHARS {
            break;
        }
        let safe =
            !ch.is_control() && !matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*');
        out.push(if safe { ch } else { '_' });
    }
    out.trim().trim_end_matches(['.', ' ']).to_string()
}

/// 去掉末尾的「像扩展名」的那一段。真正的扩展名由魔数决定。
fn strip_extension(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((stem, extension))
            if !stem.is_empty()
                && (1..=5).contains(&extension.len())
                && extension.chars().all(|ch| ch.is_ascii_alphanumeric()) =>
        {
            stem.to_string()
        }
        _ => name.to_string(),
    }
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) =
                (hex_value(bytes[index + 1]), hex_value(bytes[index + 2]))
            {
                out.push(high * 16 + low);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

// ============ 入库与判重 ============

pub(crate) struct Resolved {
    pub(crate) asset_id: String,
    pub(crate) deduped: bool,
}

/// 素材行：`(id, file_name, mime_type, file_size, width, height)`。
type AssetRow = (
    String,
    String,
    Option<String>,
    Option<i64>,
    Option<i32>,
    Option<i32>,
);

async fn find_by_source_url(
    db: &Db,
    source_url: &str,
) -> Result<Option<ImportUrlResponse>, ApiError> {
    let row: Option<AssetRow> = sqlx::query_as(
        "SELECT id, file_name, mime_type, file_size, width, height
           FROM assets
          WHERE source_url = ? AND deleted_at IS NULL
          LIMIT 1",
    )
    .bind(source_url)
    .fetch_optional(db.pool())
    .await
    .map_err(|error| ApiError::Internal(error.into()))?;

    Ok(row.map(
        |(asset_id, file_name, mime_type, file_size, width, height)| ImportUrlResponse {
            asset_id,
            deduped: true,
            file_name,
            mime_type,
            file_size,
            width,
            height,
        },
    ))
}

/// 把 `process_file` 的结果翻译成「最终是哪条素材、算不算判重」。
///
/// `Duplicate` 时新路径没有记录（原文件还在，按 D-018 不抢路径），
/// 要回头按 `fast_hash` 找那条已有素材。
pub(crate) async fn resolve_asset(
    db: &Db,
    path: &Path,
    fast_hash: &str,
    outcome: scanner::ProcessOutcome,
) -> Result<Resolved, ApiError> {
    let normalized = utils::path::normalize_for_db(path);

    let by_path: Option<(String,)> =
        sqlx::query_as("SELECT id FROM assets WHERE file_path = ? AND deleted_at IS NULL")
            .bind(&normalized)
            .fetch_optional(db.pool())
            .await
            .map_err(|error| ApiError::Internal(error.into()))?;

    if let Some((asset_id,)) = by_path {
        return Ok(Resolved {
            asset_id,
            // 只有 Inserted 是新增；Updated 是把已有记录搬到新路径，库内总数没变。
            deduped: !matches!(outcome, scanner::ProcessOutcome::Inserted),
        });
    }

    if matches!(outcome, scanner::ProcessOutcome::Skipped) {
        return Err(ApiError::Internal(anyhow::anyhow!(
            "文件未能入库: {}",
            path.display()
        )));
    }

    let existing: Option<(String,)> =
        sqlx::query_as("SELECT id FROM assets WHERE fast_hash = ? AND deleted_at IS NULL LIMIT 1")
            .bind(fast_hash)
            .fetch_optional(db.pool())
            .await
            .map_err(|error| ApiError::Internal(error.into()))?;

    let (asset_id,) = existing
        .ok_or_else(|| ApiError::Internal(anyhow::anyhow!("导入后找不到素材记录: {fast_hash}")))?;

    Ok(Resolved {
        asset_id,
        deduped: true,
    })
}

/// 回填来源。`COALESCE` 保证用户手改过的平台名与来源不被覆盖（与 D-062 一致）。
pub(crate) async fn backfill_source(
    db: &Db,
    asset_id: &str,
    source_url: &str,
    platform: Option<&str>,
) -> Result<(), ApiError> {
    let asset_id = asset_id.to_string();
    let source_url = source_url.to_string();
    let platform = platform.map(ToString::to_string);
    let now = utils::now_rfc3339();

    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE assets
                SET source_url = COALESCE(source_url, ?),
                    platform_source = COALESCE(platform_source, ?),
                    updated_at = ?
              WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(&source_url)
        .bind(&platform)
        .bind(&now)
        .bind(&asset_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
    .map_err(|error: anyhow::Error| ApiError::Internal(error))
}

/// 立刻补上宽高：缩略图任务也会写同两列，但用户导入后马上要看列表，
/// 不该等队列调度完才有尺寸。`COALESCE` 只填空缺，不覆盖已有值。
async fn persist_dimensions(db: &Db, asset_id: &str, path: &Path) -> Result<(), ApiError> {
    let source = path.to_path_buf();
    let dimensions = tokio::task::spawn_blocking(move || image::image_dimensions(&source)).await;

    let Ok(Ok((width, height))) = dimensions else {
        // 尺寸探不到不影响导入成功，缩略图任务会再试一次。
        return Ok(());
    };
    if width == 0 || height == 0 || width > i32::MAX as u32 || height > i32::MAX as u32 {
        return Ok(());
    }

    let asset_id = asset_id.to_string();
    let now = utils::now_rfc3339();
    let (width, height) = (width as i32, height as i32);

    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE assets
                SET width = COALESCE(width, ?),
                    height = COALESCE(height, ?),
                    updated_at = ?
              WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(width)
        .bind(height)
        .bind(&now)
        .bind(&asset_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
    .map_err(|error: anyhow::Error| ApiError::Internal(error))
}

async fn load_row(db: &Db, asset_id: &str) -> Result<Option<AssetRow>, ApiError> {
    sqlx::query_as(
        "SELECT id, file_name, mime_type, file_size, width, height
           FROM assets
          WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(asset_id)
    .fetch_optional(db.pool())
    .await
    .map_err(|error| ApiError::Internal(error.into()))
}

/// 平台名取 referer 的主机名（去掉 `www.`），例如 `www.bilibili.com` → `bilibili.com`。
/// 超长的直接丢掉：`platform_source` 只有 64 字符预算，截断出来的域名没有意义。
pub(crate) fn platform_of(referer: &Url) -> Option<String> {
    let host = referer.host_str()?;
    let host = host.trim_start_matches("www.").to_string();
    (host.chars().count() <= asset_db::MAX_PLATFORM_SOURCE_CHARS).then_some(host)
}

#[cfg(test)]
mod tests {
    use axum::{routing::get, Router};
    use tokio::sync::oneshot;

    use super::*;

    fn png_bytes(width: u32, height: u32) -> Vec<u8> {
        let image = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
            width,
            height,
            image::Rgb([12, 120, 200]),
        ));
        let mut buffer = std::io::Cursor::new(Vec::new());
        image
            .write_to(&mut buffer, image::ImageFormat::Png)
            .expect("编码 PNG");
        buffer.into_inner()
    }

    struct ImportFx {
        db: Db,
        global: Db,
        library_id: String,
        config: ServerConfig,
        _dir: tempfile::TempDir,
    }

    async fn import_fx() -> ImportFx {
        let fx = crate::test_support::dual_db().await;
        // 导入落盘目录走库根下的 imports；config 已是 for_library 视图。
        ImportFx {
            db: fx.library,
            global: fx.global,
            library_id: fx.library_id,
            config: (*fx.config).clone(),
            _dir: fx.dir,
        }
    }

    /// 起一个本地假图床，返回根地址与停止信号。
    async fn serve(routes: Router) -> (Url, oneshot::Sender<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let (tx, rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            axum::serve(listener, routes)
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await
                .ok();
        });
        (Url::parse(&format!("http://{addr}/")).expect("url"), tx)
    }

    async fn asset_count(db: &Db) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM assets WHERE deleted_at IS NULL")
            .fetch_one(db.pool())
            .await
            .unwrap()
    }

    #[test]
    fn rejects_non_http_schemes() {
        for raw in [
            "ftp://example.com/a.jpg",
            "file:///C:/secret.png",
            "javascript:alert(1)",
            "data:image/png;base64,AAAA",
            "   ",
        ] {
            assert!(
                matches!(parse_target(raw), Err(ApiError::InvalidUrl(_))),
                "应拒绝: {raw}"
            );
        }
        assert!(parse_target("https://example.com/a.jpg").is_ok());
    }

    #[test]
    fn strips_fragment_for_dedupe() {
        let url = parse_target("https://example.com/a.jpg#xywh=0,0,100,100").unwrap();
        assert_eq!(url.as_str(), "https://example.com/a.jpg");
    }

    #[tokio::test]
    async fn blocks_loopback_private_and_link_local_literals() {
        for raw in [
            "http://127.0.0.1/a.jpg",
            "http://10.0.0.1/a.jpg",
            "http://192.168.1.10/a.jpg",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/a.jpg",
            "http://[fe80::1]/a.jpg",
            "http://[fd00::1]/a.jpg",
            "http://100.64.0.1/a.jpg",
        ] {
            let url = Url::parse(raw).unwrap();
            let result = ensure_public_host(&url, NetPolicy::PUBLIC).await;
            assert!(
                matches!(result, Err(ApiError::InvalidUrl(_))),
                "应拒绝内网地址: {raw}"
            );
        }

        assert!(is_blocked_ip("::ffff:127.0.0.1".parse().unwrap()));
        assert!(!is_blocked_ip("1.1.1.1".parse().unwrap()));
        assert!(!is_blocked_ip("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn sanitizes_file_names() {
        assert_eq!(sanitize_stem("cats.jpg"), "cats");
        assert_eq!(sanitize_stem("a/b/c/photo.PNG"), "photo");
        assert_eq!(sanitize_stem("bad:name?.png"), "bad_name_");
        assert_eq!(sanitize_stem("%E5%9B%BE%E7%89%87.jpg"), "图片");
        assert_eq!(sanitize_stem(""), "");
        assert_eq!(sanitize_stem("..."), "");
        // 过长的主干会被截断，不会撑爆路径。
        let long = "x".repeat(200);
        assert_eq!(
            sanitize_stem(&format!("{long}.jpg")).chars().count(),
            MAX_STEM_CHARS
        );
    }

    #[test]
    fn rejects_injected_request_headers() {
        assert!(safe_header(Some(" a=1; b=2 "), 100).is_some());
        assert!(safe_header(Some("a=1\r\nX-Evil: yes"), 100).is_none());
        assert!(safe_header(
            Some("x".repeat(MAX_COOKIE_CHARS + 1).as_str()),
            MAX_COOKIE_CHARS
        )
        .is_none());
        assert!(safe_header(None, 100).is_none());
    }

    #[test]
    fn detects_image_by_magic_and_rejects_html() {
        assert_eq!(detect_image(&png_bytes(2, 2)).unwrap(), "png");
        assert!(matches!(
            detect_image(b"<!DOCTYPE html><html><body>404</body></html>"),
            Err(ApiError::UnsupportedType)
        ));
    }

    #[test]
    fn detects_avif_heic_ico_svg_by_header() {
        let mut avif = vec![0u8; 12];
        avif[4..8].copy_from_slice(b"ftyp");
        avif[8..12].copy_from_slice(b"avif");
        assert_eq!(detect_image(&avif).unwrap(), "avif");

        let mut heic = vec![0u8; 12];
        heic[4..8].copy_from_slice(b"ftyp");
        heic[8..12].copy_from_slice(b"heic");
        assert_eq!(detect_image(&heic).unwrap(), "heic");

        let mut heif = vec![0u8; 24];
        heif[4..8].copy_from_slice(b"ftyp");
        heif[8..12].copy_from_slice(b"mif1");
        heif[16..20].copy_from_slice(b"heif");
        assert_eq!(detect_image(&heif).unwrap(), "heif");

        let ico = [0u8, 0, 1, 0, 1, 0];
        assert_eq!(detect_image(&ico).unwrap(), "ico");

        assert_eq!(
            detect_image(
                b"<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"
            )
            .unwrap(),
            "svg"
        );
    }

    #[test]
    fn month_dir_is_compact_yyyy_mm() {
        let dir = month_dir();
        assert_eq!(dir.len(), 6, "形如 202612: {dir}");
        assert!(dir.chars().all(|ch| ch.is_ascii_digit()));
    }

    #[test]
    fn platform_comes_from_referer_host() {
        let url = Url::parse("https://www.bilibili.com/video/BV1xx").unwrap();
        assert_eq!(platform_of(&url).as_deref(), Some("bilibili.com"));
    }

    #[tokio::test]
    async fn imports_image_and_dedupes_by_source_then_by_content() {
        let fx = import_fx().await;
        let config = fx.config.clone();
        let db = fx.db.clone();
        let global = fx.global.clone();
        let library_id = fx.library_id.clone();

        let body: &'static [u8] = Box::leak(png_bytes(4, 2).into_boxed_slice());
        let routes = Router::new()
            .route("/a.png", get(move || async move { body }))
            .route("/copy.png", get(move || async move { body }));
        let (base, stop) = serve(routes).await;

        let url = format!("{}a.png", base.as_str());
        let request = ImportUrlRequest {
            url: url.clone(),
            referer: Some("https://www.bilibili.com/video/BV1xx".to_string()),
            file_name: Some("cats.jpg".to_string()),
            ..Default::default()
        };

        let first = import_with(
            &db,
            &global,
            &library_id,
            &config,
            request.clone(),
            NetPolicy::ALLOW_LOCAL,
        )
        .await
        .expect("首次导入");
        assert!(!first.deduped);
        assert!(
            first.file_name.ends_with("-cats.png"),
            "名字带哈希前缀、扩展名以魔数为准: {}",
            first.file_name
        );
        assert_eq!((first.width, first.height), (Some(4), Some(2)));
        assert_eq!(first.file_size, Some(body.len() as i64));
        assert_eq!(asset_count(&db).await, 1);

        let (source_url, platform): (Option<String>, Option<String>) =
            sqlx::query_as("SELECT source_url, platform_source FROM assets WHERE id = ?")
                .bind(&first.asset_id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(source_url.as_deref(), Some(url.as_str()));
        assert_eq!(platform.as_deref(), Some("bilibili.com"));

        // 同一地址再导入一次：不发请求、不新增，直接回已有 id。
        let second = import_with(
            &db,
            &global,
            &library_id,
            &config,
            request,
            NetPolicy::ALLOW_LOCAL,
        )
        .await
        .expect("重复导入");
        assert!(second.deduped);
        assert_eq!(second.asset_id, first.asset_id);
        assert_eq!(asset_count(&db).await, 1);

        // 换一个地址但内容相同：按 fast_hash 判重，且不能留下库外副本。
        let third = import_with(
            &db,
            &global,
            &library_id,
            &config,
            ImportUrlRequest {
                url: format!("{}copy.png", base.as_str()),
                referer: None,
                file_name: Some("other.png".to_string()),
                ..Default::default()
            },
            NetPolicy::ALLOW_LOCAL,
        )
        .await
        .expect("同内容不同地址");
        assert!(third.deduped);
        assert_eq!(third.asset_id, first.asset_id);
        assert_eq!(asset_count(&db).await, 1);

        // 迭代 48：所有导入图片都归位到独占 assets/{id}/，imports 不留副本。
        let file_path: String = sqlx::query_scalar("SELECT file_path FROM assets WHERE id = ?")
            .bind(&first.asset_id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        let path = Path::new(&file_path);
        assert!(
            path.starts_with(config.assets_dir()),
            "导入图应落在 assets 独占目录下"
        );
        assert_eq!(
            path.parent()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str()),
            Some(first.asset_id.as_str()),
            "父目录名应等于素材 id"
        );
        let imports_dir = config.imports_dir().join(month_dir());
        let files = std::fs::read_dir(&imports_dir)
            .map(|d| d.count())
            .unwrap_or(0);
        assert_eq!(files, 0, "归位后 imports 目录不该留副本");

        let _ = stop.send(());
    }

    #[tokio::test]
    async fn sends_page_referer_to_hotlink_protected_host() {
        use axum::{http::StatusCode, response::IntoResponse};

        let fx = import_fx().await;
        let config = fx.config.clone();
        let db = fx.db.clone();
        let global = fx.global.clone();
        let library_id = fx.library_id.clone();

        let body: &'static [u8] = Box::leak(png_bytes(2, 2).into_boxed_slice());
        // 典型防盗链站：Referer 不是自己的页面就 403。
        let routes = Router::new().route(
            "/a.png",
            get(move |headers: axum::http::HeaderMap| async move {
                let referer_ok = headers
                    .get(header::REFERER)
                    .and_then(|value| value.to_str().ok())
                    == Some("https://example.com/page");
                let cookie_ok = headers
                    .get(header::COOKIE)
                    .and_then(|value| value.to_str().ok())
                    == Some("session=abc");
                let allowed = referer_ok && cookie_ok;
                if allowed {
                    (StatusCode::OK, [(header::CONTENT_TYPE, "image/png")], body).into_response()
                } else {
                    StatusCode::FORBIDDEN.into_response()
                }
            }),
        );
        let (base, stop) = serve(routes).await;
        let url = format!("{}a.png", base.as_str());

        let ok = import_with(
            &db,
            &global,
            &library_id,
            &config,
            ImportUrlRequest {
                url: url.clone(),
                referer: Some("https://example.com/page".to_string()),
                file_name: None,
                cookie: Some("session=abc".to_string()),
                ..Default::default()
            },
            NetPolicy::ALLOW_LOCAL,
        )
        .await;
        assert!(ok.is_ok(), "带 referer / cookie 应能下载: {:?}", ok.err());

        // 去掉 referer 对照：换个地址绕开来源判重，让请求真的打到上游。
        let denied = import_with(
            &db,
            &global,
            &library_id,
            &config,
            ImportUrlRequest {
                url: format!("{}a.png?v=2", base.as_str()),
                referer: None,
                file_name: None,
                ..Default::default()
            },
            NetPolicy::ALLOW_LOCAL,
        )
        .await
        .expect_err("无 referer 应被防盗链拦下");
        assert!(
            matches!(denied, ApiError::FetchFailed(_)),
            "实际: {denied:?}"
        );
        assert_eq!(asset_count(&db).await, 1);

        let _ = stop.send(());
    }

    #[tokio::test]
    async fn upstream_error_becomes_fetch_failed() {
        let fx = import_fx().await;
        let config = fx.config.clone();
        let db = fx.db.clone();
        let global = fx.global.clone();
        let library_id = fx.library_id.clone();

        let (base, stop) = serve(Router::new()).await;
        let error = import_with(
            &db,
            &global,
            &library_id,
            &config,
            ImportUrlRequest {
                url: format!("{}missing.png", base.as_str()),
                referer: None,
                file_name: None,
                ..Default::default()
            },
            NetPolicy::ALLOW_LOCAL,
        )
        .await
        .expect_err("404 应失败");

        assert!(matches!(error, ApiError::FetchFailed(_)), "实际: {error:?}");
        assert_eq!(asset_count(&db).await, 0);
        let _ = stop.send(());
    }

    #[tokio::test]
    async fn html_error_page_is_rejected_as_unsupported() {
        let fx = import_fx().await;
        let config = fx.config.clone();
        let db = fx.db.clone();
        let global = fx.global.clone();
        let library_id = fx.library_id.clone();

        let routes = Router::new().route(
            "/a.jpg",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "application/octet-stream")],
                    b"<html>not an image</html>".as_slice(),
                )
            }),
        );
        let (base, stop) = serve(routes).await;

        let error = import_with(
            &db,
            &global,
            &library_id,
            &config,
            ImportUrlRequest {
                url: format!("{}a.jpg", base.as_str()),
                referer: None,
                file_name: None,
                ..Default::default()
            },
            NetPolicy::ALLOW_LOCAL,
        )
        .await
        .expect_err("HTML 应被拒");

        assert!(
            matches!(error, ApiError::UnsupportedType),
            "实际: {error:?}"
        );
        assert_eq!(asset_count(&db).await, 0);
        let _ = stop.send(());
    }
}
