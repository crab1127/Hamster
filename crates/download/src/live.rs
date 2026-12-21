//! 直播录制：按 probe 带回的拉流地址拼 ffmpeg 参数，并挑选默认可录格式。
//!
//! FLV 是一条 HTTP 长连接；m3u8 是分片列表。两种都用 ffmpeg `-c copy`，
//! 录制中不转码。m3u8 先落 MPEG-TS，避免中途停止时普通 mp4 无法播放。

use super::ytdlp::ProbeFormat;

/// 直播录制至少要有这么多字节，暂停/结束才值得封装入库。
pub const MIN_RECORD_BYTES: u64 = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveContainer {
    Flv,
    MpegTs,
}

impl LiveContainer {
    pub const fn ext(self) -> &'static str {
        match self {
            Self::Flv => "flv",
            Self::MpegTs => "ts",
        }
    }

    pub const fn ffmpeg_format(self) -> &'static str {
        match self {
            Self::Flv => "flv",
            Self::MpegTs => "mpegts",
        }
    }
}

/// 按协议和后缀判断录制封装。m3u8 / fmp4 走 TS，其余按 FLV。
pub fn container_for(protocol: Option<&str>, ext: Option<&str>) -> LiveContainer {
    let protocol = protocol.unwrap_or("").to_ascii_lowercase();
    let ext = ext.unwrap_or("").to_ascii_lowercase();
    if protocol.contains("m3u8") || ext == "fmp4" || ext == "m3u8" || ext == "ts" {
        LiveContainer::MpegTs
    } else {
        LiveContainer::Flv
    }
}

pub struct RecordRequest<'a> {
    pub stream_url: &'a str,
    pub output: &'a str,
    pub container: LiveContainer,
    pub referer: Option<&'a str>,
    pub user_agent: Option<&'a str>,
    pub cookie: Option<&'a str>,
}

/// 直播拉流参数。stdin 留给调用方写 `q` 做优雅停录，所以这里不加 `-nostdin`。
pub fn record_args(request: &RecordRequest<'_>) -> Vec<String> {
    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "warning".to_string(),
        "-progress".to_string(),
        "pipe:1".to_string(),
        "-nostats".to_string(),
    ];
    if let Some(ua) = request
        .user_agent
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        args.push("-user_agent".to_string());
        args.push(ua.to_string());
    }
    if let Some(headers) = header_block(request.referer, request.cookie) {
        args.push("-headers".to_string());
        args.push(headers);
    }
    args.extend([
        "-reconnect".to_string(),
        "1".to_string(),
        "-reconnect_streamed".to_string(),
        "1".to_string(),
        "-reconnect_delay_max".to_string(),
        "5".to_string(),
        "-i".to_string(),
        request.stream_url.to_string(),
        "-c".to_string(),
        "copy".to_string(),
        "-f".to_string(),
        request.container.ffmpeg_format().to_string(),
        "-y".to_string(),
        request.output.to_string(),
    ]);
    args
}

/// 录完后封装成 mp4，方便沿用现有入库与预览。
pub fn remux_mp4_args(input: &str, output: &str) -> Vec<String> {
    vec![
        "-hide_banner".to_string(),
        "-nostdin".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        input.to_string(),
        "-c".to_string(),
        "copy".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-y".to_string(),
        output.to_string(),
    ]
}

/// 解析 ffmpeg `-progress` 的 `total_size=` 行。
pub fn parse_progress_bytes(line: &str) -> Option<u64> {
    let value = line.trim().strip_prefix("total_size=")?;
    value.parse().ok()
}

/// 解析 ffmpeg `-progress` 的已录时长。优先 `out_time` / `out_time_us`，
/// 不用 `out_time_ms`：旧版 ffmpeg 把微秒写进了这个字段。
pub fn parse_progress_duration_ms(line: &str) -> Option<u64> {
    let line = line.trim();
    if let Some(value) = line.strip_prefix("out_time_us=") {
        let micros: i64 = value.parse().ok()?;
        return (micros >= 0).then_some((micros / 1000) as u64);
    }
    let value = line.strip_prefix("out_time=")?;
    parse_out_time_ms(value)
}

fn parse_out_time_ms(value: &str) -> Option<u64> {
    let mut parts = value.split(':');
    let hours: u64 = parts.next()?.parse().ok()?;
    let minutes: u64 = parts.next()?.parse().ok()?;
    let seconds: f64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || minutes >= 60 || !(0.0..60.0).contains(&seconds) {
        return None;
    }
    let millis = ((hours * 3600 + minutes * 60) as f64 + seconds) * 1000.0;
    millis.is_finite().then_some(millis.round() as u64)
}

/// 用户指定了 format_id 就用那一条；否则优先最后一条 FLV，再退回最后一条带地址的格式。
pub fn pick_format<'a>(
    formats: &'a [ProbeFormat],
    preferred_id: Option<&str>,
) -> Option<&'a ProbeFormat> {
    let preferred = preferred_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.split('+').next().unwrap_or(value));
    if let Some(id) = preferred {
        if let Some(found) = formats.iter().find(|format| format.format_id == id) {
            if found
                .url
                .as_deref()
                .is_some_and(|url| !url.trim().is_empty())
            {
                return Some(found);
            }
        }
    }
    formats
        .iter()
        .rev()
        .find(|format| {
            format.ext.as_deref() == Some("flv")
                && format
                    .url
                    .as_deref()
                    .is_some_and(|url| !url.trim().is_empty())
        })
        .or_else(|| {
            formats.iter().rev().find(|format| {
                format
                    .url
                    .as_deref()
                    .is_some_and(|url| !url.trim().is_empty())
            })
        })
}

fn header_block(referer: Option<&str>, cookie: Option<&str>) -> Option<String> {
    let mut lines = Vec::new();
    if let Some(referer) = referer.map(str::trim).filter(|value| !value.is_empty()) {
        lines.push(format!("Referer: {referer}"));
    }
    if let Some(cookie) = cookie.map(str::trim).filter(|value| !value.is_empty()) {
        lines.push(format!("Cookie: {cookie}"));
    }
    if lines.is_empty() {
        None
    } else {
        Some(format!("{}\r\n", lines.join("\r\n")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn format(id: &str, ext: &str, url: &str) -> ProbeFormat {
        ProbeFormat {
            format_id: id.to_string(),
            ext: Some(ext.to_string()),
            url: Some(url.to_string()),
            protocol: Some(if ext == "flv" { "https" } else { "m3u8" }.to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn prefers_requested_format_then_last_flv() {
        let formats = vec![
            format("ultra_high_res-0", "flv", "https://cdn/a.flv"),
            format("ultra_high_res-2", "fmp4", "https://cdn/a.m3u8"),
            format("ultra_high_res-4", "flv", "https://cdn/b.flv"),
        ];
        assert_eq!(
            pick_format(&formats, Some("ultra_high_res-2+ba"))
                .unwrap()
                .format_id,
            "ultra_high_res-2"
        );
        assert_eq!(
            pick_format(&formats, None).unwrap().format_id,
            "ultra_high_res-4"
        );
    }

    #[test]
    fn flv_and_m3u8_use_different_containers() {
        assert_eq!(
            container_for(Some("https"), Some("flv")),
            LiveContainer::Flv
        );
        assert_eq!(
            container_for(Some("m3u8"), Some("fmp4")),
            LiveContainer::MpegTs
        );
        let flv = record_args(&RecordRequest {
            stream_url: "https://cdn/a.flv",
            output: "C:/tmp/a.flv.part",
            container: LiveContainer::Flv,
            referer: Some("https://live.bilibili.com/1"),
            user_agent: Some("UA"),
            cookie: None,
        });
        assert!(flv.windows(2).any(|w| w[0] == "-f" && w[1] == "flv"));
        assert!(flv.iter().any(|arg| arg.contains("Referer:")));
        let hls = record_args(&RecordRequest {
            stream_url: "https://cdn/a.m3u8",
            output: "C:/tmp/a.ts.part",
            container: LiveContainer::MpegTs,
            referer: None,
            user_agent: None,
            cookie: None,
        });
        assert!(hls.windows(2).any(|w| w[0] == "-f" && w[1] == "mpegts"));
    }

    #[test]
    fn parses_ffmpeg_out_time() {
        assert_eq!(
            parse_progress_duration_ms("out_time=00:01:02.345678"),
            Some(62_346)
        );
        assert_eq!(
            parse_progress_duration_ms("out_time_us=75400000"),
            Some(75_400)
        );
        assert_eq!(parse_progress_duration_ms("out_time_ms=75400000"), None);
        assert_eq!(parse_progress_duration_ms("total_size=12"), None);
        assert_eq!(parse_progress_duration_ms("out_time=N/A"), None);
    }
}
