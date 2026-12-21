//! 媒体元数据探测：跑 `ffmpeg -i` 解析 stderr（D-062）。
//!
//! 为什么不用 ffprobe：托管目录只解压 `ffmpeg.exe`（迭代 17 的 `extract_executable`
//! 只取一个文件），managed 场景下 ffprobe 根本不存在。而一段 stderr 已经带全了
//! `Duration` / `WxH` / `fps` / `Hz` / `stereo|mono`。
//!
//! 注意：`ffmpeg -i` 不带输出时退出码是 **1**（`At least one output file must be
//! specified`），这是正常现象，信息全在 stderr，不能当失败处理。

use std::{path::Path, process::Stdio, time::Duration};

use tokio::process::Command;

/// 探测超时。非 faststart 的 mp4 需要跳到文件尾找 moov，慢盘上会多花几秒。
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);

/// 探测到的媒体元数据。取不到的项保持 `None`，不写 0（0 会被 UI 当成真实值）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MediaProbe {
    pub width: Option<i32>,
    pub height: Option<i32>,
    pub duration_ms: Option<i64>,
    pub fps: Option<f64>,
    pub sample_rate: Option<i32>,
    pub channels: Option<i32>,
}

impl MediaProbe {
    /// 一项都没探测到：调用方据此跳过写库。
    pub fn is_empty(&self) -> bool {
        self.width.is_none()
            && self.height.is_none()
            && self.duration_ms.is_none()
            && self.fps.is_none()
            && self.sample_rate.is_none()
            && self.channels.is_none()
    }
}

/// 解析 `ffmpeg -hide_banner -i <file>` 的 stderr。
///
/// 真实输出长这样（已实测）：
/// ```text
///   Duration: 00:59:59.00, start: 0.000000, bitrate: 453 kb/s
///   Stream #0:0[0x1](und): Video: av1 (libdav1d) (Main) (av01 / 0x31307661), yuv420p(tv, bt709), 1280x720, 250 kb/s, SAR 1:1 DAR 16:9, 30 fps, 30 tbr, 16k tbn (default)
///   Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 194 kb/s (default)
/// ```
pub fn parse_probe_output(text: &str) -> MediaProbe {
    let mut probe = MediaProbe {
        duration_ms: find_duration(text),
        ..Default::default()
    };

    for line in text.lines() {
        // mp3 内嵌封面会伪装成一条 Video 流；不跳过就会把 600×600 封面当成视频尺寸。
        if line.contains("attached pic") {
            continue;
        }
        if probe.width.is_none() && probe.height.is_none() && line.contains("Video:") {
            if let Some((width, height)) = find_resolution(line) {
                probe.width = Some(width);
                probe.height = Some(height);
            }
            probe.fps = find_fps(line);
        }
        if probe.sample_rate.is_none() && line.contains("Audio:") {
            probe.sample_rate = find_sample_rate(line);
            probe.channels = find_channels(line);
        }
    }

    // 手机竖拍：编码尺寸是横的，显示时要转 90°。
    if let Some(rotation) = find_rotation(text) {
        let degrees = rotation.abs();
        if (89.0..=91.0).contains(&degrees) || (269.0..=271.0).contains(&degrees) {
            if let (Some(width), Some(height)) = (probe.width, probe.height) {
                probe.width = Some(height);
                probe.height = Some(width);
            }
        }
    }

    probe
}

/// `Duration: 00:59:59.00,` → 毫秒；`Duration: N/A` 返回 `None`。
fn find_duration(text: &str) -> Option<i64> {
    let start = text.find("Duration:")? + "Duration:".len();
    let rest = text[start..].trim_start();
    let stamp: &str = rest.split(',').next()?.trim();
    parse_timecode(stamp)
}

/// `HH:MM:SS.cc`（小时可能超过两位）→ 毫秒。
fn parse_timecode(stamp: &str) -> Option<i64> {
    let mut parts = stamp.split(':');
    let hours: i64 = parts.next()?.trim().parse().ok()?;
    let minutes: i64 = parts.next()?.trim().parse().ok()?;
    let seconds = parts.next()?.trim();
    if parts.next().is_some() {
        return None;
    }
    // 秒部分可能带小数（`.00`），也可能不带
    let (whole, fraction) = match seconds.split_once('.') {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (seconds, None),
    };
    let secs: i64 = whole.parse().ok()?;
    let millis = match fraction {
        Some(raw) if !raw.is_empty() => {
            let digits: String = raw.chars().take(3).collect();
            let padded = format!("{digits:0<3}");
            padded.parse::<i64>().ok()?
        }
        _ => 0,
    };
    if !(0..60).contains(&minutes) || !(0..60).contains(&secs) {
        return None;
    }
    Some(((hours * 60 + minutes) * 60 + secs) * 1000 + millis)
}

/// 在一行里找 `1280x720`。
///
/// 不能用简单的 `split('x')`：编码器标签 `0x31307661` 里也有 `x`。这里要求 `x`
/// 两侧都是 2–5 位数字且结果在合理区间，`0x...` 前面只有一位数字，天然被排除。
fn find_resolution(line: &str) -> Option<(i32, i32)> {
    let bytes = line.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'x' {
            index += 1;
            continue;
        }
        let mut left = index;
        while left > 0 && bytes[left - 1].is_ascii_digit() {
            left -= 1;
        }
        let mut right = index + 1;
        while right < bytes.len() && bytes[right].is_ascii_digit() {
            right += 1;
        }
        let width_digits = index - left;
        let height_digits = right - index - 1;
        if (2..=5).contains(&width_digits) && (2..=5).contains(&height_digits) {
            if let (Ok(width), Ok(height)) = (
                line[left..index].parse::<i32>(),
                line[index + 1..right].parse::<i32>(),
            ) {
                // 排除 "1x1" 这类占位；上限给 8K 留余量
                if width >= 16 && height >= 16 && width <= 20_000 && height <= 20_000 {
                    return Some((width, height));
                }
            }
        }
        index = right.max(index + 1);
    }
    None
}

/// 找 `30 fps` / `29.97 fps` / `30000/1001 fps`。
fn find_fps(line: &str) -> Option<f64> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    for (position, token) in tokens.iter().enumerate() {
        let cleaned = token.trim_end_matches(',');
        if cleaned != "fps" {
            continue;
        }
        let raw = tokens.get(position.checked_sub(1)?)?.trim_end_matches(',');
        return parse_rate(raw);
    }
    None
}

/// 分数形式（`30000/1001`）与小数形式都支持。
fn parse_rate(raw: &str) -> Option<f64> {
    if let Some((numerator, denominator)) = raw.split_once('/') {
        let numerator: f64 = numerator.parse().ok()?;
        let denominator: f64 = denominator.parse().ok()?;
        if denominator == 0.0 {
            return None;
        }
        let value = numerator / denominator;
        return (value > 0.0).then_some(value);
    }
    let value: f64 = raw.parse().ok()?;
    (value > 0.0).then_some(value)
}

/// `48000 Hz` → 48000。
fn find_sample_rate(line: &str) -> Option<i32> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    for (position, token) in tokens.iter().enumerate() {
        if token.trim_end_matches(',') != "Hz" {
            continue;
        }
        let raw = tokens.get(position.checked_sub(1)?)?.trim_end_matches(',');
        return raw.parse::<i32>().ok().filter(|value| *value > 0);
    }
    None
}

/// `stereo` → 2，`mono` → 1，`5.1(side)` → 6。
fn find_channels(line: &str) -> Option<i32> {
    let lower = line.to_ascii_lowercase();
    for token in lower.split([',', ' ']) {
        let value = match token {
            "mono" => 1,
            "stereo" => 2,
            "2.1" => 3,
            "quad" => 4,
            "4.0" => 4,
            "5.0" => 5,
            "5.1" | "5.1(side)" => 6,
            "6.1" => 7,
            "7.1" => 8,
            _ => continue,
        };
        return Some(value);
    }
    None
}

/// `displaymatrix: rotation of -90.00 degrees` → -90.0。
fn find_rotation(text: &str) -> Option<f64> {
    let start = text.find("rotation of ")? + "rotation of ".len();
    let rest = &text[start..];
    let number: String = rest
        .chars()
        .take_while(|ch| ch.is_ascii_digit() || *ch == '.' || *ch == '-' || *ch == '+')
        .collect();
    if number.is_empty() || !rest[number.len()..].trim_start().starts_with("degrees") {
        return None;
    }
    number.parse().ok()
}

/// 探测失败原因。调用方只记日志，不因此判任务失败（缩略图仍有价值）。
pub async fn probe(ffmpeg: &Path, source: &Path) -> Result<MediaProbe, String> {
    let mut command = Command::new(ffmpeg);
    command
        .arg("-hide_banner")
        .arg("-nostdin")
        .arg("-i")
        .arg(source)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        // tokio 的 `Command::creation_flags` 是固有方法，不需要引入 `CommandExt`。
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let child = command
        .spawn()
        .map_err(|error| format!("启动 ffmpeg 探测失败: {error}"))?;

    let output = match tokio::time::timeout(PROBE_TIMEOUT, child.wait_with_output()).await {
        Err(_) => return Err("ffmpeg 探测超时".to_string()),
        Ok(Err(error)) => return Err(format!("等待 ffmpeg 探测失败: {error}")),
        Ok(Ok(output)) => output,
    };

    // 退出码 1 是预期结果（没有输出文件），只看解析出来什么。
    let stderr = String::from_utf8_lossy(&output.stderr);
    if stderr.trim().is_empty() {
        return Err(format!("ffmpeg 没有输出信息（退出码 {}）", output.status));
    }
    let probe = parse_probe_output(&stderr);
    if probe.is_empty() {
        return Err("ffmpeg 输出里没有可识别的媒体信息".to_string());
    }
    Ok(probe)
}

/// 落库：只覆盖探到的项。
///
/// 用 `COALESCE(新值, 原值)` 而不是直接赋值：探测拿不到某项时（老容器缺 duration、
/// 音频没有视频流）不能把已有值刷成 NULL。
pub async fn persist(db: &crate::db::Db, asset_id: &str, probe: &MediaProbe) -> anyhow::Result<()> {
    let asset_id = asset_id.to_string();
    let probe = probe.clone();
    let now = crate::utils::now_rfc3339();
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE assets
                SET width = COALESCE(?, width),
                    height = COALESCE(?, height),
                    duration_ms = COALESCE(?, duration_ms),
                    fps = COALESCE(?, fps),
                    sample_rate = COALESCE(?, sample_rate),
                    channels = COALESCE(?, channels),
                    updated_at = ?
              WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(probe.width)
        .bind(probe.height)
        .bind(probe.duration_ms)
        .bind(probe.fps)
        .bind(probe.sample_rate)
        .bind(probe.channels)
        .bind(&now)
        .bind(&asset_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 实测抓下来的完整 stderr（`ffmpeg 8.0.1`，203MB 的 B 站 mp4）。
    const REAL_VIDEO: &str = "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'C:/x/BV15byaBfEkT.mp4':\n\
  Metadata:\n\
    major_brand     : isom\n\
    encoder         : Lavf62.3.100\n\
  Duration: 00:59:59.00, start: 0.000000, bitrate: 453 kb/s\n\
  Stream #0:0[0x1](und): Video: av1 (libdav1d) (Main) (av01 / 0x31307661), yuv420p(tv, bt709), 1280x720, 250 kb/s, SAR 1:1 DAR 16:9, 30 fps, 30 tbr, 16k tbn (default)\n\
    Metadata:\n\
      handler_name    : Bento4 Video Handler\n\
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 194 kb/s (default)\n\
At least one output file must be specified\n";

    #[test]
    fn parses_real_mp4_output() {
        let probe = parse_probe_output(REAL_VIDEO);
        assert_eq!(probe.width, Some(1280));
        assert_eq!(probe.height, Some(720));
        // 59 分 59 秒
        assert_eq!(probe.duration_ms, Some(((59 * 60) + 59) * 1000));
        assert_eq!(probe.fps, Some(30.0));
        assert_eq!(probe.sample_rate, Some(48_000));
        assert_eq!(probe.channels, Some(2));
        assert!(!probe.is_empty());
    }

    #[test]
    fn ignores_attached_cover_art() {
        // mp3 内嵌封面：Video 流是 600×600 的 jpeg，不能当视频尺寸
        let text = "  Duration: 00:03:21.53, start: 0.000000, bitrate: 192 kb/s\n\
  Stream #0:0: Audio: mp3, 44100 Hz, mono, fltp, 192 kb/s\n\
  Stream #0:1: Video: mjpeg (Baseline), yuvj420p(pc, bt470bg/unknown/unknown), 600x600 [SAR 1:1 DAR 1:1], 90k tbr, 90k tbn (attached pic)\n";
        let probe = parse_probe_output(text);
        assert_eq!(probe.width, None, "封面尺寸不能当成视频宽");
        assert_eq!(probe.height, None);
        assert_eq!(probe.sample_rate, Some(44_100));
        assert_eq!(probe.channels, Some(1));
        assert_eq!(probe.duration_ms, Some(201_530));
    }

    #[test]
    fn swaps_dimensions_when_rotated() {
        let text = "  Duration: 00:00:10.00, start: 0.000000, bitrate: 1000 kb/s\n\
  Stream #0:0[0x1](und): Video: h264, yuv420p, 1920x1080, 30 fps, 30 tbr, 90k tbn\n\
    Side data:\n\
      displaymatrix: rotation of -90.00 degrees\n";
        let probe = parse_probe_output(text);
        assert_eq!((probe.width, probe.height), (Some(1080), Some(1920)));
    }

    #[test]
    fn unavailable_duration_is_none() {
        let text = "  Duration: N/A, start: 0.000000, bitrate: N/A\n\
  Stream #0:0: Video: h264, yuv420p, 640x360, 25 fps\n";
        let probe = parse_probe_output(text);
        assert_eq!(probe.duration_ms, None);
        assert_eq!((probe.width, probe.height), (Some(640), Some(360)));
        assert_eq!(probe.fps, Some(25.0));
    }

    #[test]
    fn hex_codec_tag_is_not_a_resolution() {
        // 0x31307661 / 0x6134706D 里都有 x，前面只有一位数字
        let probe = parse_probe_output(REAL_VIDEO);
        assert_eq!(probe.width, Some(1280), "不能把编码标签解析成尺寸");
    }

    #[test]
    fn fractional_frame_rate_is_parsed() {
        let text =
            "  Stream #0:0: Video: h264, yuv420p, 1920x1080, 30000/1001 fps, 30000/1001 tbr\n";
        let probe = parse_probe_output(text);
        assert!((probe.fps.unwrap() - 29.97).abs() < 0.01);
    }

    #[test]
    fn timecode_edge_cases() {
        assert_eq!(parse_timecode("00:00:01.5"), Some(1500));
        assert_eq!(parse_timecode("00:00:01"), Some(1000));
        assert_eq!(
            parse_timecode("01:02:03.04"),
            Some((3600 + 123) * 1000 + 40)
        );
        // 小时超过两位（直播录制）
        assert_eq!(parse_timecode("100:00:00.00"), Some(100 * 3600 * 1000));
        assert_eq!(parse_timecode("N/A"), None);
        assert_eq!(parse_timecode("00:99:00.00"), None);
    }

    #[test]
    fn empty_output_yields_no_fields() {
        let probe = parse_probe_output("At least one output file must be specified\n");
        assert!(probe.is_empty());
    }
}
