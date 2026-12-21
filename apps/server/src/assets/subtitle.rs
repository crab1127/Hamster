//! 字幕域：VTT/SRT 解析与清洗、落盘、入库、全文检索（迭代 21 / D-066）。
//!
//! 设计要点（见 D-066）：
//! - 字幕是素材的 **sidecar**，固定落 `{data_dir}/subtitles/{asset_id}.{lang}.vtt`，不进素材库。
//! - 片段按 **cue 级**存；跳转精度就等于 cue 起点，不做句级合并。
//! - 全文索引走 `tokenize='trigram'`（中文子串可命中）；
//!   trigram 对 < 3 字符的查询词不产生 token，检索端回退 `LIKE`。
//! - 所有 `*_in` 函数都在**调用方已持有的 `Db::write` 闭包内**运行（D-026 不可重入）。

use std::path::{Path, PathBuf};

use hdm_api_contract::{
    SubtitleHitDTO, SubtitleSearchRequest, SubtitleSearchResponse, SubtitleSegmentDTO,
    SubtitleSegmentsDTO, SubtitleTrackDTO, DEFAULT_SUBTITLE_LIMIT, MAX_HIT_TEXT_CHARS,
    MAX_SUBTITLE_LIMIT, TRIGRAM_MIN_CHARS,
};
use sqlx::{QueryBuilder, Row, Sqlite, SqlitePool};
use uuid::Uuid;

use crate::db::Db;

use super::search::{self, SearchFilter};

/// 原站下载来的字幕。
pub const SOURCE_DOWNLOADED: &str = "downloaded";
/// 本地模型转写（迭代 22 用）。
pub const SOURCE_ASR: &str = "asr";

/// 语言优先级：第一个命中的就用它，其余语言忽略（多语言并排留到后续）。
pub const LANG_PRIORITY: [&str; 5] = ["zh-Hans", "zh-CN", "zh", "zh-Hant", "en"];

/// 字幕文件体积上限。真实字幕几百 KB 顶天，超过就是拿错文件了。
const MAX_SUBTITLE_BYTES: usize = 8 * 1024 * 1024;

/// 一条字幕 cue。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cue {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}

/// 字幕文件路径：`{subtitles_dir}/{asset_id}.{lang}.vtt`。
pub fn subtitle_path(dir: &Path, asset_id: &str, lang: &str) -> PathBuf {
    dir.join(format!("{asset_id}.{}.vtt", safe_lang(lang)))
}

/// 语言串只允许 `[A-Za-z0-9-]`，防止从外部传入 `../` 之类拼出目录穿越。
pub fn safe_lang(lang: &str) -> String {
    let cleaned: String = lang
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    if cleaned.is_empty() {
        "und".to_string()
    } else {
        cleaned
    }
}

// ---------------- 解析 ----------------

/// 解析时间码：`HH:MM:SS.mmm` / `MM:SS.mmm` / SRT 的逗号毫秒。
pub fn parse_timestamp(raw: &str) -> Option<i64> {
    let normalized = raw.trim().replace(',', ".");
    if normalized.is_empty() {
        return None;
    }
    let parts: Vec<&str> = normalized.split(':').collect();
    let (hours, minutes, seconds) = match parts.as_slice() {
        [h, m, s] => (
            h.trim().parse::<i64>().ok()?,
            m.trim().parse::<i64>().ok()?,
            *s,
        ),
        [m, s] => (0, m.trim().parse::<i64>().ok()?, *s),
        _ => return None,
    };
    let (secs, millis) = match seconds.split_once('.') {
        Some((secs, frac)) => {
            let secs = secs.trim().parse::<i64>().ok()?;
            let frac = frac.trim();
            let value = frac.parse::<i64>().ok()?;
            let millis = match frac.len() {
                1 => value * 100,
                2 => value * 10,
                3 => value,
                _ => return None,
            };
            (secs, millis)
        }
        None => (seconds.trim().parse::<i64>().ok()?, 0),
    };
    if secs < 0 || minutes < 0 || hours < 0 {
        return None;
    }
    Some(((hours * 3600 + minutes * 60 + secs) * 1000) + millis)
}

/// 一行时间码 → `(start_ms, end_ms)`。兼容时间码后面的 cue 设置（`align:start …`）。
fn parse_timing_line(line: &str) -> Option<(i64, i64)> {
    let (left, right) = line.split_once("-->")?;
    // 有的 SRT 把序号与时间码写在同一行，取最后一个 token
    let start = left.split_whitespace().last()?;
    let start_ms = parse_timestamp(start)?;
    let end = right.split_whitespace().next()?;
    let end_ms = parse_timestamp(end)?;
    Some((start_ms, end_ms))
}

/// 去行内标签与实体，折叠空白。
pub fn clean_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '<' => {
                // 标签或 VTT 的词级时间戳 `<00:00:01.000>`：整段丢掉
                for inner in chars.by_ref() {
                    if inner == '>' {
                        break;
                    }
                }
            }
            '&' => {
                let mut entity = String::new();
                let mut closed = false;
                for inner in chars.by_ref() {
                    if inner == ';' {
                        closed = true;
                        break;
                    }
                    if entity.len() > 8 || inner.is_whitespace() {
                        break;
                    }
                    entity.push(inner);
                }
                if !closed {
                    out.push('&');
                    out.push_str(&entity);
                    continue;
                }
                let decoded = match entity.as_str() {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    "nbsp" => Some(' '),
                    // 数字实体（&#39; / &#x27;）不常见，原样保留成空格更安全
                    _ => entity
                        .strip_prefix('#')
                        .and_then(|value| {
                            if let Some(hex) = value.strip_prefix('x').or(value.strip_prefix("X")) {
                                u32::from_str_radix(hex, 16).ok()
                            } else {
                                value.parse::<u32>().ok()
                            }
                        })
                        .and_then(char::from_u32),
                };
                match decoded {
                    Some(ch) => out.push(ch),
                    None => {
                        out.push('&');
                        out.push_str(&entity);
                        out.push(';');
                    }
                }
            }
            other => out.push(other),
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 纯标点 / 纯音符行：B 站与 YouTube 自动字幕里大量存在，直接丢。
fn is_noise(text: &str) -> bool {
    const NOISE: &str = ".,!?;:-–—_…·、。，！？；：‘’“”()（）[]【】《》<>♪♫・〜~｜|/\\*\"'`";
    text.chars()
        .all(|ch| ch.is_whitespace() || ch.is_ascii_digit() || NOISE.contains(ch))
}

/// 解析 VTT / SRT 文本（同一个解析器，两者只差逗号毫秒与序号行）。
pub fn parse_cues(content: &str) -> Vec<Cue> {
    let stripped = content.trim_start_matches('\u{feff}');
    let lines: Vec<&str> = stripped.lines().collect();
    let mut cues: Vec<Cue> = Vec::new();
    let mut index = 0;

    while index < lines.len() {
        let line = lines[index].trim();

        // 头与注释块
        if line.starts_with("WEBVTT") || line.starts_with("STYLE") || line.starts_with("REGION") {
            index += 1;
            continue;
        }
        if line.starts_with("NOTE") {
            while index < lines.len() && !lines[index].trim().is_empty() {
                index += 1;
            }
            index += 1;
            continue;
        }

        let Some((start_ms, end_ms)) = parse_timing_line(line) else {
            index += 1;
            continue;
        };
        index += 1;

        let mut texts: Vec<&str> = Vec::new();
        while index < lines.len() {
            let text_line = lines[index].trim();
            if text_line.is_empty() {
                index += 1;
                break;
            }
            if parse_timing_line(text_line).is_some() {
                // 缺少空行分隔时，下一条时间码就是边界
                break;
            }
            // SRT 少了空行时，序号行会黏在上一条末尾
            let digits_only = !text_line.is_empty()
                && text_line.chars().all(|ch| ch.is_ascii_digit())
                && texts.is_empty();
            if !digits_only {
                texts.push(lines[index]);
            }
            index += 1;
        }

        let text = clean_text(&texts.join(" "));
        if text.is_empty() || is_noise(&text) {
            continue;
        }
        cues.push(Cue {
            start_ms,
            end_ms,
            text,
        });
    }

    cues
}

/// 清洗时间轴：去重复行、修正重叠、保证 end > start。
///
/// B 站 `ai-zh` 与 YouTube 自动字幕都是「滚动窗口」式输出：同一句会出现两三次，
/// 且后一条常是前一条加上几个字。这里的合并规则专门对付这种情况。
pub fn normalize_cues(raw: Vec<Cue>) -> Vec<Cue> {
    let mut out: Vec<Cue> = Vec::with_capacity(raw.len());

    for cue in raw {
        let text = cue.text.trim().to_string();
        if text.is_empty() {
            continue;
        }
        let mut start = cue.start_ms.max(0);
        let mut end = cue.end_ms;

        if let Some(prev) = out.last_mut() {
            // 与上一条时间相接（或重叠）时判重
            let touching = start <= prev.end_ms + 500;
            if touching {
                let identical = prev.text == text;
                let grew = text.len() > prev.text.len()
                    && text.starts_with(&prev.text)
                    && prev.text.chars().count() >= 4;
                let shrunk = prev.text.len() > text.len()
                    && prev.text.starts_with(&text)
                    && text.chars().count() >= 4;

                if identical || grew || shrunk {
                    if grew {
                        prev.text = text;
                    }
                    prev.end_ms = prev.end_ms.max(end);
                    continue;
                }
            }
            if start < prev.end_ms {
                // 重叠会让浮层同时显示两条，抬到下一条起点
                start = prev.end_ms;
            }
        }

        if end <= start {
            end = start + 1000;
        }
        out.push(Cue {
            start_ms: start,
            end_ms: end,
            text,
        });
    }

    out
}

/// 把 cue 渲染成规范 VTT（落盘用，播放器/人工查看都读这份）。
pub fn render_vtt(cues: &[Cue]) -> String {
    let mut out = String::from("WEBVTT\n\n");
    for cue in cues {
        out.push_str(&format!(
            "{} --> {}\n{}\n\n",
            format_timestamp(cue.start_ms),
            format_timestamp(cue.end_ms),
            cue.text
        ));
    }
    out
}

fn format_timestamp(ms: i64) -> String {
    let ms = ms.max(0);
    let hours = ms / 3_600_000;
    let minutes = (ms % 3_600_000) / 60_000;
    let seconds = (ms % 60_000) / 1000;
    let millis = ms % 1000;
    format!("{hours:02}:{minutes:02}:{seconds:02}.{millis:03}")
}

/// 目录里的字幕文件（`.vtt` / `.srt`），按文件名排序。
pub fn list_subtitle_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| {
            matches!(
                path.extension()
                    .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
                    .as_deref(),
                Some("vtt") | Some("srt")
            )
        })
        .collect();
    files.sort();
    files
}

/// 从候选文件里按语言优先级挑一份。yt-dlp 的命名是 `{video_id}.{lang}.{ext}`。
///
/// 同一语言可能同时存在 `.vtt` 与 `.srt`，优先 `.vtt`（浏览器原生，且是我们转换的目标格式）。
pub fn pick_preferred(files: Vec<PathBuf>) -> Option<(String, PathBuf)> {
    let mut ranked: Vec<(usize, u8, String, PathBuf)> = Vec::new();
    for file in files {
        let Some(lang) = lang_of(&file) else {
            continue;
        };
        // 未知语言码（HLS 的 `und`、冷门语种）排在最后但仍然收：
        // 「语言码不认识」不等于「字幕没用」，丢掉整份是最差的选择。
        let rank = rank_of(&lang).unwrap_or(usize::MAX);
        let ext_rank = match file
            .extension()
            .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
            .as_deref()
        {
            Some("vtt") => 0u8,
            Some("srt") => 1,
            _ => 2,
        };
        ranked.push((rank, ext_rank, lang, file));
    }
    ranked.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    ranked
        .into_iter()
        .next()
        .map(|(_, _, lang, file)| (lang, file))
}

/// 从文件名取语言码：`BV1xx.zh-Hans.vtt` → `zh-Hans`。
fn lang_of(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_string_lossy();
    let stem = name.rsplit_once('.').map(|(stem, _)| stem)?;
    // 语言码永远是最后一段：视频 id 本身可能带点（`master [master].und.vtt`）
    let (_, lang) = stem.rsplit_once('.')?;
    if lang.is_empty() {
        None
    } else {
        Some(lang.to_string())
    }
}

/// 语言码在 `LANG_PRIORITY` 里的位次。
///
/// 额外处理两件事：B 站的自动字幕语言码是 `ai-zh`（去掉 `ai-` 再比），
/// YouTube 会给 `en-US` / `zh-TW` 这类带地区的码（前缀匹配）。
fn rank_of(lang: &str) -> Option<usize> {
    let lower = lang.to_ascii_lowercase();
    let lower = lower.strip_prefix("ai-").unwrap_or(&lower).to_string();
    LANG_PRIORITY.iter().position(|candidate| {
        let candidate = candidate.to_ascii_lowercase();
        lower == candidate || lower.starts_with(&format!("{candidate}-"))
    })
}

/// 读磁盘上的字幕文件 → 规范化 cue。超过上限或解析不出内容返回 `Ok(None)`。
pub async fn read_cues(path: &Path) -> anyhow::Result<Option<Vec<Cue>>> {
    let metadata = match tokio::fs::metadata(path).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if metadata.len() as usize > MAX_SUBTITLE_BYTES {
        tracing::warn!(path = %path.display(), size = metadata.len(), "字幕文件超过上限，跳过");
        return Ok(None);
    }
    let bytes = tokio::fs::read(path).await?;
    let content = String::from_utf8_lossy(&bytes);
    let cues = normalize_cues(parse_cues(&content));
    if cues.is_empty() {
        return Ok(None);
    }
    Ok(Some(cues))
}

// ---------------- 入库 ----------------

/// 把字幕文件规范化后落盘并入库。返回片段数。
///
/// 幂等：同一 `(asset_id, lang)` 先删后插，重跑不会产生重复片段。
pub async fn ingest_file(
    db: &Db,
    global: &Db,
    library_id: &str,
    subtitles_dir: &Path,
    asset_id: &str,
    lang: &str,
    source: &str,
    source_file: &Path,
) -> anyhow::Result<usize> {
    let Some(cues) = read_cues(source_file).await? else {
        anyhow::bail!("字幕文件解析不出片段：{}", source_file.display());
    };

    let lang = safe_lang(lang);
    tokio::fs::create_dir_all(subtitles_dir).await?;
    let target = subtitle_path(subtitles_dir, asset_id, &lang);
    tokio::fs::write(&target, render_vtt(&cues)).await?;

    let asset_id_owned = asset_id.to_string();
    let source_owned = source.to_string();
    let target_str = target.to_string_lossy().to_string();
    let cues_for_write = cues.clone();
    db.write(move |pool| async move {
        replace_segments_in(
            &pool,
            &asset_id_owned,
            &lang,
            &source_owned,
            &target_str,
            &cues_for_write,
        )
        .await?;
        Ok(())
    })
    .await?;

    // 字幕变了 → 窗口向量作废，补一次编码任务（幂等：同素材同类型只留一个活跃任务）。
    if let Err(error) = enqueue_window_embed(global, library_id, asset_id).await {
        tracing::warn!(asset_id, error = %format!("{error:#}"), "入队字幕窗口编码失败");
    }

    Ok(cues.len())
}

/// 入库写事务部分。调用方必须已持有写锁。
pub async fn replace_segments_in(
    pool: &SqlitePool,
    asset_id: &str,
    lang: &str,
    source: &str,
    file_path: &str,
    cues: &[Cue],
) -> Result<(), sqlx::Error> {
    let now = now_rfc3339();
    let subtitle_id = Uuid::now_v7().to_string();

    // 先删旧片段（FTS 行也要摘，否则 MATCH 命中后 JOIN 落空）
    sqlx::query("DELETE FROM subtitle_segments_fts WHERE asset_id = ? AND lang = ?")
        .bind(asset_id)
        .bind(lang)
        .execute(pool)
        .await?;
    sqlx::query("DELETE FROM subtitle_segments WHERE asset_id = ? AND lang = ?")
        .bind(asset_id)
        .bind(lang)
        .execute(pool)
        .await?;

    // 逐条插入：一条 INSERT 带多行在 sqlx 里要动态拼占位符，字幕段落数不大，
    // 单条走预编译语句反而更简单，且事务在一个连接上顺序执行不会慢到哪去。
    for cue in cues {
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO subtitle_segments (asset_id, lang, start_ms, end_ms, text)
             VALUES (?, ?, ?, ?, ?) RETURNING id",
        )
        .bind(asset_id)
        .bind(lang)
        .bind(cue.start_ms)
        .bind(cue.end_ms)
        .bind(&cue.text)
        .fetch_one(pool)
        .await?;

        sqlx::query(
            "INSERT INTO subtitle_segments_fts (text, segment_id, asset_id, lang)
             VALUES (?, ?, ?, ?)",
        )
        .bind(&cue.text)
        .bind(id)
        .bind(asset_id)
        .bind(lang)
        .execute(pool)
        .await?;
    }

    sqlx::query(
        "INSERT INTO asset_subtitles
             (id, asset_id, lang, source, file_path, segment_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(asset_id, lang) DO UPDATE SET
             source = excluded.source,
             file_path = excluded.file_path,
             segment_count = excluded.segment_count,
             updated_at = excluded.updated_at",
    )
    .bind(&subtitle_id)
    .bind(asset_id)
    .bind(lang)
    .bind(source)
    .bind(file_path)
    .bind(cues.len() as i64)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(())
}

/// 素材被软删 / 彻底删除时清掉字幕索引与文件。
///
/// 返回需要物理删除的 `.vtt` 路径（文件系统操作不能放在写事务里）。
pub async fn remove_for_asset(db: &Db, asset_id: &str) -> anyhow::Result<Vec<String>> {
    let asset_id = asset_id.to_string();
    db.write(move |pool| async move {
        let files: Vec<(String,)> =
            sqlx::query_as("SELECT file_path FROM asset_subtitles WHERE asset_id = ?")
                .bind(&asset_id)
                .fetch_all(&pool)
                .await?;

        sqlx::query("DELETE FROM subtitle_segments_fts WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        sqlx::query("DELETE FROM subtitle_segments WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        sqlx::query("DELETE FROM asset_subtitles WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;

        Ok(files.into_iter().map(|(path,)| path).collect::<Vec<_>>())
    })
    .await
}

/// 删除一组字幕文件，失败只记日志（文件不在不影响库状态）。
pub async fn remove_files(paths: &[String]) {
    for path in paths {
        if let Err(error) = tokio::fs::remove_file(path).await {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(path = %path, %error, "删除字幕文件失败");
            }
        }
    }
}

/// 补拉字幕的等待上限。yt-dlp 只取字幕通常 3–10s，超过基本是网络卡住。
const FETCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);

/// 用 yt-dlp 只拉字幕（`--skip-download`），不重新下载视频。
///
/// 返回 `true` = 拿到并入库，`false` = 原站确实没有字幕（也会清空暂存目录）。
/// 工具缺失 / 上游报错走 `Err`，由调用方映射成对应的错误码。
pub async fn fetch_from_source(
    executable: &Path,
    ffmpeg_dir: Option<&Path>,
    db: &Db,
    global: &Db,
    library_id: &str,
    subtitles_dir: &Path,
    asset_id: &str,
    url: &str,
) -> anyhow::Result<bool> {
    let staging = subtitles_dir
        .join("tmp")
        .join(format!("fetch-{}", safe_lang(asset_id)));
    let _ = tokio::fs::remove_dir_all(&staging).await;
    tokio::fs::create_dir_all(&staging).await?;

    let args = model_runtime::subtitle_fetch_args(url, &staging, ffmpeg_dir);
    let mut command = tokio::process::Command::new(executable);
    command
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    tracing::debug!(args = ?args, "启动 yt-dlp 补拉字幕");
    let child = command
        .spawn()
        .map_err(|error| anyhow::anyhow!("启动 yt-dlp 失败: {error}"))?;
    let output = tokio::time::timeout(FETCH_TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| anyhow::anyhow!("补拉字幕超时（{}s）", FETCH_TIMEOUT.as_secs()))??;

    let files = list_subtitle_files(&staging);
    if files.is_empty() {
        let _ = tokio::fs::remove_dir_all(&staging).await;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let reason = stderr
                .lines()
                .rev()
                .find(|line| !line.trim().is_empty())
                .map(|line| line.trim().to_string())
                .unwrap_or_else(|| {
                    // 没有 stderr 时至少把退出码带出去，否则线上完全无从下手
                    format!(
                        "yt-dlp 退出码 {:?}（没有输出错误信息）",
                        output.status.code()
                    )
                });
            anyhow::bail!("{reason}");
        }
        return Ok(false);
    }

    let result = match pick_preferred(files) {
        Some((lang, file)) => {
            ingest_file(
                db,
                global,
                library_id,
                subtitles_dir,
                asset_id,
                &lang,
                SOURCE_DOWNLOADED,
                &file,
            )
            .await
        }
        None => anyhow::bail!("字幕文件的语言码无法识别"),
    };
    let _ = tokio::fs::remove_dir_all(&staging).await;
    Ok(result? > 0)
}

// ---------------- 查询 ----------------

pub async fn list_tracks(db: &Db, asset_id: &str) -> anyhow::Result<Vec<SubtitleTrackDTO>> {
    let rows = sqlx::query(
        "SELECT lang, source, segment_count, created_at
         FROM asset_subtitles WHERE asset_id = ? ORDER BY lang",
    )
    .bind(asset_id)
    .fetch_all(db.pool())
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| SubtitleTrackDTO {
            lang: row.get("lang"),
            source: row.get("source"),
            segment_count: row.get("segment_count"),
            created_at: row.get("created_at"),
        })
        .collect())
}

pub async fn get_segments(
    db: &Db,
    asset_id: &str,
    lang: &str,
) -> anyhow::Result<Option<SubtitleSegmentsDTO>> {
    let track = sqlx::query("SELECT source FROM asset_subtitles WHERE asset_id = ? AND lang = ?")
        .bind(asset_id)
        .bind(lang)
        .fetch_optional(db.pool())
        .await?;
    let Some(track) = track else {
        return Ok(None);
    };

    let rows = sqlx::query(
        "SELECT start_ms, end_ms, text FROM subtitle_segments
         WHERE asset_id = ? AND lang = ? ORDER BY start_ms, id",
    )
    .bind(asset_id)
    .bind(lang)
    .fetch_all(db.pool())
    .await?;

    Ok(Some(SubtitleSegmentsDTO {
        lang: lang.to_string(),
        source: track.get("source"),
        segments: rows
            .into_iter()
            .map(|row| SubtitleSegmentDTO {
                start_ms: row.get("start_ms"),
                end_ms: row.get("end_ms"),
                text: row.get("text"),
            })
            .collect(),
    }))
}

// ---------------- 检索 ----------------

#[derive(Debug, Clone)]
struct HitRow {
    segment_id: i64,
    asset_id: String,
    lang: String,
    start_ms: i64,
    end_ms: i64,
    text: String,
    file_name: String,
    extension: Option<String>,
    mime_type: Option<String>,
    has_thumbnail: bool,
}

/// 把单个检索词包成 FTS5 短语字符串。
///
/// 必须包引号：`AND` / `OR` / `NOT` / `*` / `(` 在 FTS5 里都是运算符，
/// 用户搜 `a AND b` 会变成表达式而不是字面量。内部引号按 FTS5 规则翻倍转义。
pub fn fts_phrase(query: &str) -> String {
    let escaped = query.replace('"', "\"\"");
    format!("\"{escaped}\"")
}

/// 多词查询拆成词，空词丢掉。
///
/// 用户按空格分词（`字幕 检索`）时期望是「同时包含」，而不是「包含这个带空格的串」。
pub fn split_terms(query: &str) -> Vec<String> {
    query
        .split_whitespace()
        .map(|term| term.trim().to_string())
        .filter(|term| !term.is_empty())
        .collect()
}

/// 多词 → FTS5 表达式：每个词一条短语，词之间 `AND`。
pub fn fts_expression(query: &str) -> String {
    fts_expression_terms(&split_terms(query))
}

pub fn fts_expression_terms(terms: &[String]) -> String {
    terms
        .iter()
        .map(|term| fts_phrase(term))
        .collect::<Vec<_>>()
        .join(" AND ")
}

/// `LIKE` 通配符转义（配合 `ESCAPE '\\'`）。
pub fn like_pattern(query: &str) -> String {
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

/// 查询词按「字符」计数（不是字节）：中文 2 个字就是 2。
pub fn char_len(query: &str) -> usize {
    query.chars().count()
}

fn limit_of(raw: Option<u32>) -> i64 {
    let value = raw.unwrap_or(DEFAULT_SUBTITLE_LIMIT);
    value.clamp(1, MAX_SUBTITLE_LIMIT) as i64
}

pub async fn search(
    db: &Db,
    request: SubtitleSearchRequest,
) -> anyhow::Result<SubtitleSearchResponse> {
    search_with_asset_filter(db, request, None).await
}

/// 字面字幕检索；`asset_filter` 叠加与 `/api/search` 相同的素材侧筛选。
pub async fn search_with_asset_filter(
    db: &Db,
    request: SubtitleSearchRequest,
    asset_filter: Option<&SearchFilter>,
) -> anyhow::Result<SubtitleSearchResponse> {
    let query = request.query.trim().to_string();
    if query.is_empty() {
        anyhow::bail!("empty query");
    }
    let terms = split_terms(&query);
    if terms.is_empty() {
        anyhow::bail!("empty query");
    }
    let limit = limit_of(request.limit);
    let offset = request.offset.unwrap_or(0) as i64;

    let pool = db.pool();
    let asset_id = request.asset_id.as_deref();
    // trigram 对 < 3 字符的词恒不命中：只要有一个词太短，整条 MATCH 就空，
    // 所以「全部词都够长」才走 trigram，否则整句退回 LIKE（D-066）。
    let use_trigram = terms.iter().all(|term| char_len(term) >= TRIGRAM_MIN_CHARS);

    let hits = if use_trigram {
        query_trigram(pool, &terms, asset_id, asset_filter, limit, offset).await?
    } else {
        query_like(pool, &terms, asset_id, asset_filter, limit, offset).await?
    };
    let total = count_matches(pool, &terms, asset_id, asset_filter, use_trigram, false).await?;
    let asset_total =
        count_matches(pool, &terms, asset_id, asset_filter, use_trigram, true).await?;

    let items = enrich(pool, hits).await?;

    Ok(SubtitleSearchResponse {
        items,
        total,
        asset_total,
        matcher: if use_trigram { "trigram" } else { "like" }.to_string(),
    })
}

const HIT_SELECT: &str =
    "SELECT s.id AS segment_id, s.asset_id, s.lang, s.start_ms, s.end_ms, s.text,
       a.file_name, a.extension, a.mime_type,
       (a.thumbnail_path IS NOT NULL AND a.thumbnail_path <> '') AS has_thumbnail
FROM subtitle_segments s
JOIN assets a ON a.id = s.asset_id AND a.deleted_at IS NULL";

fn push_trigram_match(qb: &mut QueryBuilder<'_, Sqlite>, terms: &[String]) {
    qb.push(
        "s.id IN (SELECT segment_id FROM subtitle_segments_fts
                  WHERE subtitle_segments_fts MATCH ",
    );
    qb.push_bind(fts_expression_terms(terms));
    qb.push(")");
}

fn push_like_match(qb: &mut QueryBuilder<'_, Sqlite>, terms: &[String]) {
    for (index, term) in terms.iter().enumerate() {
        if index > 0 {
            qb.push(" AND ");
        }
        qb.push("(s.text LIKE ");
        qb.push_bind(like_pattern(term));
        qb.push(" ESCAPE '\\')");
    }
}

fn push_asset_scope(
    qb: &mut QueryBuilder<'_, Sqlite>,
    asset_id: Option<&str>,
    asset_filter: Option<&SearchFilter>,
) {
    if let Some(id) = asset_id {
        qb.push(" AND s.asset_id = ");
        qb.push_bind(id.to_string());
    }
    if let Some(filter) = asset_filter {
        if search::has_asset_metadata_constraints(filter) {
            search::push_asset_metadata_filters(qb, filter);
        } else {
            // 无元数据筛选时仍隐藏剪藏内联附件，与素材列表可见性一致。
            qb.push(" AND a.attachment_of IS NULL");
        }
    } else {
        qb.push(" AND a.attachment_of IS NULL");
    }
}

async fn query_trigram(
    pool: &SqlitePool,
    terms: &[String],
    asset_id: Option<&str>,
    asset_filter: Option<&SearchFilter>,
    limit: i64,
    offset: i64,
) -> Result<Vec<HitRow>, sqlx::Error> {
    let mut qb = QueryBuilder::new(HIT_SELECT);
    qb.push(" WHERE ");
    push_trigram_match(&mut qb, terms);
    push_asset_scope(&mut qb, asset_id, asset_filter);
    qb.push(" ORDER BY s.asset_id, s.start_ms LIMIT ");
    qb.push_bind(limit);
    qb.push(" OFFSET ");
    qb.push_bind(offset);
    let rows = qb.build().fetch_all(pool).await?;
    Ok(rows.into_iter().map(map_hit).collect())
}

async fn query_like(
    pool: &SqlitePool,
    terms: &[String],
    asset_id: Option<&str>,
    asset_filter: Option<&SearchFilter>,
    limit: i64,
    offset: i64,
) -> Result<Vec<HitRow>, sqlx::Error> {
    let mut qb = QueryBuilder::new(HIT_SELECT);
    qb.push(" WHERE ");
    push_like_match(&mut qb, terms);
    push_asset_scope(&mut qb, asset_id, asset_filter);
    qb.push(" ORDER BY s.asset_id, s.start_ms LIMIT ");
    qb.push_bind(limit);
    qb.push(" OFFSET ");
    qb.push_bind(offset);
    let rows = qb.build().fetch_all(pool).await?;
    Ok(rows.into_iter().map(map_hit).collect())
}

fn map_hit(row: sqlx::sqlite::SqliteRow) -> HitRow {
    HitRow {
        segment_id: row.get("segment_id"),
        asset_id: row.get("asset_id"),
        lang: row.get("lang"),
        start_ms: row.get("start_ms"),
        end_ms: row.get("end_ms"),
        text: row.get("text"),
        file_name: row.get("file_name"),
        extension: row.get("extension"),
        mime_type: row.get("mime_type"),
        has_thumbnail: row.get::<i64, _>("has_thumbnail") != 0,
    }
}

/// 同一套命中条件下算 total（片段数）或 asset_total（素材数）。
async fn count_matches(
    pool: &SqlitePool,
    terms: &[String],
    asset_id: Option<&str>,
    asset_filter: Option<&SearchFilter>,
    use_trigram: bool,
    distinct_assets: bool,
) -> Result<i64, sqlx::Error> {
    let projection = if distinct_assets {
        "COUNT(DISTINCT s.asset_id)"
    } else {
        "COUNT(*)"
    };
    let mut qb = QueryBuilder::new(format!(
        "SELECT {projection} FROM subtitle_segments s
         JOIN assets a ON a.id = s.asset_id AND a.deleted_at IS NULL WHERE "
    ));
    if use_trigram {
        push_trigram_match(&mut qb, terms);
    } else {
        push_like_match(&mut qb, terms);
    }
    push_asset_scope(&mut qb, asset_id, asset_filter);
    qb.build_query_scalar().fetch_one(pool).await
}

/// 给命中片段补上前后各一条上下文。
///
/// 用一条 `IN` 查询 + 相关子查询（`idx_subtitle_segments_asset` 走索引），
/// 避免在循环里 N 次往返。
async fn enrich(pool: &SqlitePool, hits: Vec<HitRow>) -> Result<Vec<SubtitleHitDTO>, sqlx::Error> {
    if hits.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; hits.len()].join(",");
    let sql = format!(
        "SELECT s.id AS segment_id,
                (SELECT p.text FROM subtitle_segments p
                 WHERE p.asset_id = s.asset_id AND p.start_ms < s.start_ms
                 ORDER BY p.start_ms DESC LIMIT 1) AS context_before,
                (SELECT n.text FROM subtitle_segments n
                 WHERE n.asset_id = s.asset_id AND n.start_ms > s.start_ms
                 ORDER BY n.start_ms ASC LIMIT 1) AS context_after
         FROM subtitle_segments s WHERE s.id IN ({placeholders})"
    );
    let mut statement = sqlx::query(&sql);
    for hit in &hits {
        statement = statement.bind(hit.segment_id);
    }
    let neighbors = statement.fetch_all(pool).await?;

    let mut before = std::collections::HashMap::new();
    let mut after = std::collections::HashMap::new();
    for row in neighbors {
        let id: i64 = row.get("segment_id");
        if let Some(text) = row.get::<Option<String>, _>("context_before") {
            before.insert(id, text);
        }
        if let Some(text) = row.get::<Option<String>, _>("context_after") {
            after.insert(id, text);
        }
    }

    Ok(hits
        .into_iter()
        .map(|hit| SubtitleHitDTO {
            context_before: before.get(&hit.segment_id).map(|text| truncate(text)),
            context_after: after.get(&hit.segment_id).map(|text| truncate(text)),
            asset_id: hit.asset_id,
            file_name: hit.file_name,
            extension: hit.extension,
            mime_type: hit.mime_type,
            has_thumbnail: hit.has_thumbnail,
            lang: hit.lang,
            start_ms: hit.start_ms,
            end_ms: hit.end_ms,
            text: truncate(&hit.text),
            score: None,
        })
        .collect())
}

fn truncate(text: &str) -> String {
    let count = text.chars().count();
    if count <= MAX_HIT_TEXT_CHARS {
        return text.to_string();
    }
    let mut out: String = text.chars().take(MAX_HIT_TEXT_CHARS).collect();
    out.push('…');
    out
}

fn now_rfc3339() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string())
}

// ==================== 字幕窗口向量（迭代 22 / D-069） ====================

/// 窗口最长时长；超过就断开另起一个窗口。
pub const WINDOW_MAX_MS: i64 = 12_000;
/// 窗口最多字符数；中文一屏能读完的量，再多向量就被稀释了。
pub const WINDOW_MAX_CHARS: usize = 120;
/// 语义检索的最低分：BGE 对完全无关的中文句子余弦通常在 0.3 上下，低于此视为噪声。
pub const SEMANTIC_MIN_SCORE: f32 = 0.35;
/// 窗口向量的编码任务类型。
pub const JOB_EMBED_SUBTITLE: &str = "embed_subtitle";

/// 一个编码单位：相邻 cue 合并后的文本片段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Window {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}

/// 把 cue 序列合并成窗口：**先判断再合并**，宁可短一点也不越过上限。
///
/// 不做「句子边界」识别：字幕 cue 本身已经是断句结果，再切一次容易把一句话劈开。
pub fn build_windows(cues: &[Cue]) -> Vec<Window> {
    let mut windows: Vec<Window> = Vec::new();
    let mut current: Option<Window> = None;

    for cue in cues {
        let text = cue.text.trim();
        if text.is_empty() {
            continue;
        }
        match current.as_mut() {
            None => {
                current = Some(Window {
                    start_ms: cue.start_ms,
                    end_ms: cue.end_ms,
                    text: text.to_string(),
                });
            }
            Some(window) => {
                let merged_chars = char_len(&window.text) + 1 + char_len(text);
                let span = cue.end_ms.max(window.end_ms) - window.start_ms;
                if span <= WINDOW_MAX_MS && merged_chars <= WINDOW_MAX_CHARS {
                    window.end_ms = cue.end_ms.max(window.end_ms);
                    window.text.push(' ');
                    window.text.push_str(text);
                } else {
                    let done = std::mem::replace(
                        window,
                        Window {
                            start_ms: cue.start_ms,
                            end_ms: cue.end_ms,
                            text: text.to_string(),
                        },
                    );
                    windows.push(done);
                }
            }
        }
    }
    if let Some(window) = current {
        windows.push(window);
    }
    windows
}

/// 重写某个素材某个语言的窗口向量：先删后插（换模型时旧行一并清掉）。
pub async fn replace_windows_in(
    pool: &SqlitePool,
    asset_id: &str,
    lang: &str,
    model_id: &str,
    windows: &[Window],
    embeddings: &[Vec<f32>],
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM subtitle_windows WHERE asset_id = ? AND lang = ?")
        .bind(asset_id)
        .bind(lang)
        .execute(pool)
        .await?;

    let now = crate::utils::now_rfc3339();
    for (window, embedding) in windows.iter().zip(embeddings.iter()) {
        sqlx::query(
            "INSERT INTO subtitle_windows
                 (asset_id, lang, start_ms, end_ms, text, model_id, dim, embedding, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(asset_id)
        .bind(lang)
        .bind(window.start_ms)
        .bind(window.end_ms)
        .bind(&window.text)
        .bind(model_id)
        .bind(embedding.len() as i64)
        .bind(super::embed::packing_f32_le(embedding))
        .bind(&now)
        .execute(pool)
        .await?;
    }
    Ok(())
}

/// 软删 / 硬删素材时清掉窗口向量（表有外键，但软删只是置 `deleted_at`，必须显式删）。
pub async fn remove_windows_in(pool: &SqlitePool, asset_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM subtitle_windows WHERE asset_id = ?")
        .bind(asset_id)
        .execute(pool)
        .await?;
    Ok(())
}

/// 一个带向量的窗口（读出后用于排序）。
#[derive(Debug, Clone)]
pub struct WindowVector {
    pub asset_id: String,
    pub lang: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
    pub embedding: Vec<f32>,
}

pub async fn load_window_vectors(
    pool: &SqlitePool,
    model_id: &str,
) -> Result<Vec<WindowVector>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT asset_id, lang, start_ms, end_ms, text, embedding
         FROM subtitle_windows WHERE model_id = ?",
    )
    .bind(model_id)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .filter_map(|row| {
            let embedding = super::embed::unpacking_f32_le(&row.get::<Vec<u8>, _>("embedding"))?;
            Some(WindowVector {
                asset_id: row.get("asset_id"),
                lang: row.get("lang"),
                start_ms: row.get("start_ms"),
                end_ms: row.get("end_ms"),
                text: row.get("text"),
                embedding,
            })
        })
        .collect())
}

/// 某素材某语言的全部 cue（语义命中后要回填到具体那一句）。
async fn cues_with_ids(
    pool: &SqlitePool,
    asset_id: &str,
    lang: &str,
) -> Result<Vec<HitRow>, sqlx::Error> {
    let sql = format!("{HIT_SELECT} WHERE s.asset_id = ? AND s.lang = ? ORDER BY s.start_ms ASC");
    let rows = sqlx::query(&sql)
        .bind(asset_id)
        .bind(lang)
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| HitRow {
            segment_id: row.get("segment_id"),
            asset_id: row.get("asset_id"),
            lang: row.get("lang"),
            start_ms: row.get("start_ms"),
            end_ms: row.get("end_ms"),
            text: row.get("text"),
            file_name: row.get("file_name"),
            extension: row.get("extension"),
            mime_type: row.get("mime_type"),
            has_thumbnail: row.get::<i64, _>("has_thumbnail") != 0,
        })
        .collect())
}

/// 窗口 → 该窗口起点所在的 cue；找不到就退到窗口内第一条、最后一条。
fn cue_for_window(cues: &[HitRow], start_ms: i64) -> Option<&HitRow> {
    cues.iter()
        .find(|cue| cue.start_ms <= start_ms && start_ms < cue.end_ms)
        .or_else(|| cues.iter().find(|cue| cue.start_ms >= start_ms))
        .or_else(|| cues.last())
}

/// 语义检索字幕：query 向量在窗口空间里取 Top-K，再回填到 cue 级命中。
pub async fn search_semantic(
    db: &Db,
    request: &SubtitleSearchRequest,
    model_id: &str,
    query_vec: &[f32],
) -> anyhow::Result<SubtitleSearchResponse> {
    search_semantic_with_asset_filter(db, request, model_id, query_vec, None).await
}

/// 语义字幕检索 + 可选素材侧筛选（标签 / 虚拟夹等）。
pub async fn search_semantic_with_asset_filter(
    db: &Db,
    request: &SubtitleSearchRequest,
    model_id: &str,
    query_vec: &[f32],
    asset_filter: Option<&SearchFilter>,
) -> anyhow::Result<SubtitleSearchResponse> {
    let limit = limit_of(request.limit) as usize;
    let offset = request.offset.unwrap_or(0) as usize;

    let allowed_assets = match asset_filter {
        Some(filter) if search::has_asset_metadata_constraints(filter) => {
            Some(matching_asset_ids(db, filter).await?)
        }
        _ => None,
    };
    if let Some(allowed) = allowed_assets.as_ref() {
        if allowed.is_empty() {
            return Ok(SubtitleSearchResponse {
                items: Vec::new(),
                total: 0,
                asset_total: 0,
                matcher: "semantic".to_string(),
            });
        }
    }

    let all = load_window_vectors(db.pool(), model_id).await?;
    let mut scored: Vec<(usize, f32)> = all
        .iter()
        .enumerate()
        .filter(|(_, window)| {
            request
                .asset_id
                .as_deref()
                .is_none_or(|asset_id| window.asset_id == asset_id)
                && allowed_assets
                    .as_ref()
                    .is_none_or(|allowed| allowed.contains(&window.asset_id))
        })
        .map(|(index, window)| {
            (
                index,
                model_runtime::cosine_similarity(query_vec, &window.embedding),
            )
        })
        .filter(|(_, score)| *score >= SEMANTIC_MIN_SCORE)
        .collect();
    scored.sort_by(|a, b| b.1.total_cmp(&a.1));

    let total = scored.len() as i64;
    let page: Vec<(usize, f32)> = scored.into_iter().skip(offset).take(limit).collect();

    // 同一 (asset_id, lang) 只查一次 cue 列表。
    let mut cue_cache: std::collections::HashMap<(String, String), Vec<HitRow>> =
        std::collections::HashMap::new();
    let mut hits: Vec<HitRow> = Vec::new();
    let mut scores: Vec<f32> = Vec::new();
    for (index, score) in page {
        let window = &all[index];
        let key = (window.asset_id.clone(), window.lang.clone());
        if !cue_cache.contains_key(&key) {
            let cues = cues_with_ids(db.pool(), &window.asset_id, &window.lang).await?;
            cue_cache.insert(key.clone(), cues);
        }
        let Some(cue) = cue_cache
            .get(&key)
            .and_then(|cues| cue_for_window(cues, window.start_ms))
        else {
            continue;
        };
        hits.push(cue.clone());
        scores.push(score);
    }

    let asset_total = hits
        .iter()
        .map(|hit| hit.asset_id.as_str())
        .collect::<std::collections::HashSet<_>>()
        .len() as i64;
    let mut items = enrich(db.pool(), hits).await?;
    for (item, score) in items.iter_mut().zip(scores) {
        item.score = Some(score);
    }

    Ok(SubtitleSearchResponse {
        items,
        total,
        asset_total,
        matcher: "semantic".to_string(),
    })
}

/// 语义路径：先用与列表相同的 WHERE 取出允许的素材 id。
async fn matching_asset_ids(
    db: &Db,
    filter: &SearchFilter,
) -> anyhow::Result<std::collections::HashSet<String>> {
    let mut qb = QueryBuilder::new("SELECT a.id FROM assets a WHERE a.deleted_at IS NULL");
    search::push_asset_metadata_filters(&mut qb, filter);
    let ids: Vec<String> = qb.build_query_scalar().fetch_all(db.pool()).await?;
    Ok(ids.into_iter().collect())
}

/// 给素材排一次窗口编码任务（字幕变更后调用，幂等靠唯一活跃索引）。
pub async fn enqueue_window_embed(
    global: &Db,
    library_id: &str,
    asset_id: &str,
) -> anyhow::Result<()> {
    super::analysis::enqueue_job(global, library_id, asset_id, JOB_EMBED_SUBTITLE, 4).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cue(start: i64, end: i64, text: &str) -> Cue {
        Cue {
            start_ms: start,
            end_ms: end,
            text: text.to_string(),
        }
    }

    #[test]
    fn build_windows_merges_neighbours_within_limits() {
        let cues = vec![
            cue(0, 2000, "第一句"),
            cue(2000, 4000, "第二句"),
            cue(4000, 6000, "第三句"),
        ];
        let windows = build_windows(&cues);
        assert_eq!(windows.len(), 1, "6 秒 / 11 字应合成一个窗口");
        assert_eq!(windows[0].start_ms, 0);
        assert_eq!(windows[0].end_ms, 6000);
        assert_eq!(windows[0].text, "第一句 第二句 第三句");
    }

    #[test]
    fn build_windows_splits_on_duration_without_cutting_a_cue() {
        // 每条 3 秒，第 5 条会让窗口跨到 15s > 12s，所以在第 5 条之前断开。
        let cues: Vec<Cue> = (0..5)
            .map(|i| cue(i * 3000, (i + 1) * 3000, &format!("第{i}句")))
            .collect();
        let windows = build_windows(&cues);
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0].start_ms, 0);
        assert_eq!(windows[0].end_ms, 12_000, "前 4 条正好 12 秒");
        assert_eq!(windows[0].text, "第0句 第1句 第2句 第3句");
        assert_eq!(windows[1].start_ms, 12_000);
        assert_eq!(windows[1].end_ms, 15_000);
        assert_eq!(windows[1].text, "第4句");
        for window in &windows {
            assert!(window.end_ms - window.start_ms <= WINDOW_MAX_MS);
        }
    }

    #[test]
    fn build_windows_splits_on_char_limit() {
        let long = "甲".repeat(80);
        let cues = vec![
            cue(0, 1000, &long),
            cue(1000, 2000, &long),
            cue(2000, 3000, "收尾"),
        ];
        let windows = build_windows(&cues);
        assert_eq!(windows.len(), 2, "两条 80 字相加超过 120 字上限");
        assert_eq!(windows[0].text, long);
        assert_eq!(windows[1].text, format!("{long} 收尾"));
        for window in &windows {
            assert!(char_len(&window.text) <= WINDOW_MAX_CHARS);
        }
    }

    #[test]
    fn build_windows_skips_empty_and_takes_max_end() {
        let cues = vec![
            cue(0, 2000, "  "),
            cue(0, 2000, "开场"),
            cue(1500, 1000, "重叠且结束时间倒退"),
        ];
        let windows = build_windows(&cues);
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0].start_ms, 0);
        assert_eq!(
            windows[0].end_ms, 2000,
            "end_ms 取出现过的最小值以上的最大值"
        );
        assert_eq!(windows[0].text, "开场 重叠且结束时间倒退");
    }

    #[test]
    fn build_windows_handles_empty_input() {
        assert!(build_windows(&[]).is_empty());
        assert!(build_windows(&[cue(0, 100, "  ")]).is_empty());
    }

    #[test]
    fn parses_basic_vtt() {
        let content = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n你好，世界\n\n00:00:04.500 --> 00:00:07.000\n第二句\n";
        let cues = parse_cues(content);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].start_ms, 1000);
        assert_eq!(cues[0].end_ms, 4000);
        assert_eq!(cues[0].text, "你好，世界");
        assert_eq!(cues[1].start_ms, 4500);
    }

    #[test]
    fn parses_srt_with_comma_millis() {
        let content = "1\n00:00:02,500 --> 00:00:05,000\n第一行\n第二行\n\n2\n00:00:06,000 --> 00:00:08,000\n下一句\n";
        let cues = parse_cues(content);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].start_ms, 2500);
        assert_eq!(cues[0].end_ms, 5000);
        assert_eq!(cues[0].text, "第一行 第二行");
    }

    #[test]
    fn drops_inline_tags_and_entities() {
        let content =
            "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<c.yellow>你好</c>&nbsp;<00:00:01.500>世界 &amp; 你\n";
        let cues = parse_cues(content);
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].text, "你好 世界 & 你");
    }

    #[test]
    fn skips_note_and_style_blocks() {
        let content = "WEBVTT\n\nSTYLE\n::cue { color: red }\n\nNOTE 这是一条注释\n继续注释\n\n00:00:01.000 --> 00:00:02.000\n正文\n";
        let cues = parse_cues(content);
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].text, "正文");
    }

    #[test]
    fn drops_punctuation_only_cues() {
        let content = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n♪♪\n\n00:00:03.000 --> 00:00:04.000\n。\n\n00:00:05.000 --> 00:00:06.000\n真的内容\n";
        let cues = parse_cues(content);
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].text, "真的内容");
    }

    #[test]
    fn merges_repeated_rolling_lines() {
        // YouTube 自动字幕的滚动窗口：同一句被重复输出并逐步加长
        let raw = vec![
            Cue {
                start_ms: 0,
                end_ms: 2000,
                text: "今天我们来聊".to_string(),
            },
            Cue {
                start_ms: 2000,
                end_ms: 4000,
                text: "今天我们来聊".to_string(),
            },
            Cue {
                start_ms: 4000,
                end_ms: 6000,
                text: "今天我们来聊聊字幕".to_string(),
            },
        ];
        let cues = normalize_cues(raw);
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].text, "今天我们来聊聊字幕");
        assert_eq!(cues[0].end_ms, 6000);
    }

    #[test]
    fn fixes_overlap_and_invalid_duration() {
        let raw = vec![
            Cue {
                start_ms: 0,
                end_ms: 5000,
                text: "第一句".to_string(),
            },
            Cue {
                start_ms: 3000,
                end_ms: 3000,
                text: "第二句".to_string(),
            },
        ];
        let cues = normalize_cues(raw);
        assert_eq!(cues[1].start_ms, 5000);
        assert!(cues[1].end_ms > cues[1].start_ms);
    }

    #[test]
    fn render_vtt_round_trips() {
        let cue = Cue {
            start_ms: 3_723_004,
            end_ms: 3_725_500,
            text: "你好".to_string(),
        };
        let rendered = render_vtt(std::slice::from_ref(&cue));
        assert!(rendered.starts_with("WEBVTT"));
        assert!(rendered.contains("01:02:03.004 --> 01:02:05.500"));
        let parsed = parse_cues(&rendered);
        assert_eq!(parsed, vec![cue]);
    }

    #[test]
    fn timestamp_accepts_short_forms() {
        assert_eq!(parse_timestamp("00:00:01.500"), Some(1500));
        assert_eq!(parse_timestamp("01:02.250"), Some(62_250));
        assert_eq!(parse_timestamp("00:00:01,250"), Some(1250));
        assert_eq!(parse_timestamp("junk"), None);
    }

    #[test]
    fn multi_term_expression_ands_phrases() {
        assert_eq!(fts_expression("字幕 检索"), "\"字幕\" AND \"检索\"");
        assert_eq!(fts_expression("  字幕   "), "\"字幕\"");
    }

    #[test]
    fn fts_phrase_escapes_operators() {
        assert_eq!(fts_phrase("美食"), "\"美食\"");
        assert_eq!(fts_phrase("a AND b"), "\"a AND b\"");
        assert_eq!(fts_phrase("说\"你好\""), "\"说\"\"你好\"\"\"");
    }

    #[test]
    fn like_pattern_escapes_wildcards() {
        assert_eq!(like_pattern("100%"), "%100\\%%");
        assert_eq!(like_pattern("a_b"), "%a\\_b%");
        assert_eq!(like_pattern("c:\\x"), "%c:\\\\x%");
    }

    #[test]
    fn char_len_counts_unicode_scalars() {
        assert_eq!(char_len("你好"), 2);
        assert_eq!(char_len("hello"), 5);
    }

    #[test]
    fn safe_lang_strips_path_separators() {
        assert_eq!(safe_lang("zh-Hans"), "zh-Hans");
        assert_eq!(safe_lang("../../etc/passwd"), "etcpasswd");
        assert_eq!(safe_lang(""), "und");
    }

    #[test]
    fn truncate_respects_char_boundary() {
        let text = "字".repeat(MAX_HIT_TEXT_CHARS + 10);
        let out = truncate(&text);
        assert_eq!(out.chars().count(), MAX_HIT_TEXT_CHARS + 1);
        assert!(out.ends_with('…'));
    }

    fn paths(names: &[&str]) -> Vec<PathBuf> {
        names.iter().map(PathBuf::from).collect()
    }

    #[test]
    fn picks_chinese_over_english() {
        let picked = pick_preferred(paths(&["BV1.en.vtt", "BV1.zh-Hans.vtt"])).unwrap();
        assert_eq!(picked.0, "zh-Hans");
    }

    #[test]
    fn picks_vtt_over_srt_for_same_lang() {
        let picked = pick_preferred(paths(&["BV1.zh.srt", "BV1.zh.vtt"])).unwrap();
        assert_eq!(picked.0, "zh");
        assert!(picked.1.to_string_lossy().ends_with(".vtt"));
    }

    #[test]
    fn understands_bilibili_auto_caption_lang() {
        // B 站自动字幕的语言码是 ai-zh
        let picked = pick_preferred(paths(&["BV1.ai-zh.vtt", "BV1.en.vtt"])).unwrap();
        assert_eq!(picked.0, "ai-zh");
    }

    #[test]
    fn understands_regional_lang_codes() {
        assert_eq!(
            rank_of("en-US"),
            LANG_PRIORITY.iter().position(|c| *c == "en")
        );
        assert_eq!(
            rank_of("zh-TW"),
            LANG_PRIORITY.iter().position(|c| *c == "zh")
        );
        assert_eq!(rank_of("ko"), None);
    }

    // ---------------- DB 级（trigram / LIKE / 幂等 / 软删） ----------------

    struct Fixture {
        db: Db,
        global: Db,
        library_id: String,
        _dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let fx = crate::test_support::dual_db().await;
        Fixture {
            db: fx.library,
            global: fx.global,
            library_id: fx.library_id,
            _dir: fx.dir,
        }
    }

    async fn insert_asset(db: &Db, name: &str) -> String {
        let id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, usage_status,
                                 created_at, updated_at)
             VALUES (?, ?, ?, 'mp4', 1024, 0, ?, ?)",
        )
        .bind(&id)
        .bind(format!("C:/media/{name}"))
        .bind(name)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        id
    }

    const SAMPLE_VTT: &str = "WEBVTT\n\n\
00:00:01.000 --> 00:00:04.000\n今天我们来聊聊本地字幕检索\n\n\
00:00:04.500 --> 00:00:08.000\n第二句讲的是时间点跳转\n\n\
00:00:08.500 --> 00:00:12.000\n最后一句无关内容\n";

    async fn ingest_sample(fx: &Fixture, asset_id: &str) -> usize {
        let subs_dir = fx._dir.path().join("subtitles");
        tokio::fs::create_dir_all(&subs_dir).await.unwrap();
        let staging = fx._dir.path().join("sub.vtt");
        tokio::fs::write(&staging, SAMPLE_VTT).await.unwrap();
        ingest_file(
            &fx.db,
            &fx.global,
            &fx.library_id,
            &subs_dir,
            asset_id,
            "zh-Hans",
            SOURCE_DOWNLOADED,
            &staging,
        )
        .await
        .unwrap()
    }

    fn request(query: &str) -> SubtitleSearchRequest {
        SubtitleSearchRequest {
            query: query.to_string(),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn trigram_matches_chinese_substring() {
        let fx = fixture().await;
        let asset = insert_asset(&fx.db, "clip.mp4").await;
        assert_eq!(ingest_sample(&fx, &asset).await, 3);

        // 「本地字幕」在句子中间：老 assets_fts 的 unicode61 前缀匹配做不到这个
        let response = search(&fx.db, request("本地字幕")).await.unwrap();
        assert_eq!(response.matcher, "trigram");
        assert_eq!(response.total, 1);
        assert_eq!(response.asset_total, 1);
        assert_eq!(response.items[0].start_ms, 1000);
        assert_eq!(response.items[0].asset_id, asset);
        assert!(response.items[0].text.contains("本地字幕检索"));

        // trigram 是「精确子串」语义：不连续的三字窗口不该命中
        let miss = search(&fx.db, request("聊聊字")).await.unwrap();
        assert_eq!(miss.total, 0, "trigram 不做模糊匹配，必须整段连续");
    }

    #[tokio::test]
    async fn literal_search_respects_tag_filter() {
        use hdm_api_contract::SearchRequest;

        let fx = fixture().await;
        let tagged = insert_asset(&fx.db, "tagged.mp4").await;
        let other = insert_asset(&fx.db, "other.mp4").await;
        ingest_sample(&fx, &tagged).await;
        ingest_sample(&fx, &other).await;

        let tag_id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query("INSERT INTO tags (id, name, color, created_at) VALUES (?, 'demo', NULL, ?)")
            .bind(&tag_id)
            .bind(&now)
            .execute(fx.db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO asset_tags (asset_id, tag_id) VALUES (?, ?)")
            .bind(&tagged)
            .bind(&tag_id)
            .execute(fx.db.pool())
            .await
            .unwrap();

        let filter = SearchFilter::from_request(SearchRequest {
            tags: Some(vec!["demo".into()]),
            ..Default::default()
        })
        .unwrap();
        let response = search_with_asset_filter(&fx.db, request("本地字幕"), Some(&filter))
            .await
            .unwrap();
        assert_eq!(response.total, 1);
        assert_eq!(response.items[0].asset_id, tagged);

        let miss = search_with_asset_filter(
            &fx.db,
            request("本地字幕"),
            Some(
                &SearchFilter::from_request(SearchRequest {
                    tags: Some(vec!["missing".into()]),
                    ..Default::default()
                })
                .unwrap(),
            ),
        )
        .await
        .unwrap();
        assert_eq!(miss.total, 0);
    }

    #[tokio::test]
    async fn two_char_query_falls_back_to_like() {
        let fx = fixture().await;
        let asset = insert_asset(&fx.db, "clip.mp4").await;
        ingest_sample(&fx, &asset).await;

        // trigram 对 2 字符查询恒不命中，必须走 LIKE
        let response = search(&fx.db, request("字幕")).await.unwrap();
        assert_eq!(response.matcher, "like");
        assert_eq!(response.total, 1);
    }

    #[tokio::test]
    async fn mixed_term_length_falls_back_to_like() {
        let fx = fixture().await;
        let asset = insert_asset(&fx.db, "clip.mp4").await;
        ingest_sample(&fx, &asset).await;

        // 「时间点」够长但「跳转」只有 2 字：走 trigram 会整条落空，必须退 LIKE
        let response = search(&fx.db, request("时间点 跳转")).await.unwrap();
        assert_eq!(response.matcher, "like");
        assert_eq!(response.total, 1);

        // 两个词都够长时仍走 trigram，且要求同时出现
        let both = search(&fx.db, request("时间点 讲的是")).await.unwrap();
        assert_eq!(both.matcher, "trigram");
        assert_eq!(both.total, 1);
        let missing = search(&fx.db, request("时间点 没有的词")).await.unwrap();
        assert_eq!(missing.total, 0);
    }

    #[tokio::test]
    async fn search_returns_neighbour_context() {
        let fx = fixture().await;
        let asset = insert_asset(&fx.db, "clip.mp4").await;
        ingest_sample(&fx, &asset).await;

        let response = search(&fx.db, request("时间点跳转")).await.unwrap();
        assert_eq!(response.items.len(), 1);
        let hit = &response.items[0];
        assert!(hit
            .context_before
            .as_deref()
            .unwrap_or("")
            .contains("今天我们来聊"));
        assert!(hit
            .context_after
            .as_deref()
            .unwrap_or("")
            .contains("最后一句"));
    }

    #[tokio::test]
    async fn ingest_is_idempotent() {
        let fx = fixture().await;
        let asset = insert_asset(&fx.db, "clip.mp4").await;
        ingest_sample(&fx, &asset).await;
        ingest_sample(&fx, &asset).await;

        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM subtitle_segments WHERE asset_id = ?")
                .bind(&asset)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert_eq!(count, 3, "重跑 ingest 不能产生重复片段");

        let fts_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM subtitle_segments_fts WHERE asset_id = ?")
                .bind(&asset)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert_eq!(fts_count, 3);
    }

    #[tokio::test]
    async fn tracks_and_segments_read_back() {
        let fx = fixture().await;
        let asset = insert_asset(&fx.db, "clip.mp4").await;
        ingest_sample(&fx, &asset).await;

        let tracks = list_tracks(&fx.db, &asset).await.unwrap();
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].lang, "zh-Hans");
        assert_eq!(tracks[0].source, SOURCE_DOWNLOADED);
        assert_eq!(tracks[0].segment_count, 3);

        let segments = get_segments(&fx.db, &asset, "zh-Hans")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(segments.segments.len(), 3);
        assert_eq!(segments.segments[0].start_ms, 1000);
        assert_eq!(segments.segments[0].end_ms, 4000);

        assert!(get_segments(&fx.db, &asset, "en").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn soft_deleted_asset_drops_out_of_search() {
        let fx = fixture().await;
        let asset = insert_asset(&fx.db, "clip.mp4").await;
        ingest_sample(&fx, &asset).await;
        assert_eq!(
            search(&fx.db, request("时间点跳转")).await.unwrap().total,
            1
        );

        sqlx::query("UPDATE assets SET deleted_at = ? WHERE id = ?")
            .bind(now_rfc3339())
            .bind(&asset)
            .execute(fx.db.pool())
            .await
            .unwrap();

        let response = search(&fx.db, request("时间点跳转")).await.unwrap();
        assert_eq!(response.total, 0, "软删素材的字幕不能还被搜到");
        assert!(response.items.is_empty());
    }

    #[tokio::test]
    async fn remove_for_asset_clears_index_and_files() {
        let fx = fixture().await;
        let asset = insert_asset(&fx.db, "clip.mp4").await;
        ingest_sample(&fx, &asset).await;

        let files = remove_for_asset(&fx.db, &asset).await.unwrap();
        assert_eq!(files.len(), 1);
        remove_files(&files).await;
        assert!(!std::path::Path::new(&files[0]).exists());

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM subtitle_segments")
            .fetch_one(fx.db.pool())
            .await
            .unwrap();
        assert_eq!(count, 0);
        assert!(list_tracks(&fx.db, &asset).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn empty_query_is_rejected() {
        let fx = fixture().await;
        assert!(search(&fx.db, request("   ")).await.is_err());
    }

    #[test]
    fn ignores_files_without_lang() {
        assert_eq!(pick_preferred(paths(&["BV1.vtt"])), None);
        let picked = pick_preferred(paths(&["BV1.vtt", "BV1.zh.vtt"])).unwrap();
        assert_eq!(picked.0, "zh");
    }

    #[test]
    fn keeps_unknown_lang_as_last_resort() {
        // HLS 字幕轨没有语言码，yt-dlp 给 und：不能因为排不上优先级就整份丢掉
        let picked = pick_preferred(paths(&["master [master].und.vtt"])).unwrap();
        assert_eq!(picked.0, "und");
        let ranked = pick_preferred(paths(&["master [master].und.vtt", "BV1.zh.vtt"])).unwrap();
        assert_eq!(ranked.0, "zh", "已知语言优先，und 兜底");
    }

    #[test]
    fn lang_of_handles_ids_containing_dots() {
        // `{id}.{lang}.{ext}`：语言码是扩展名前的最后一段
        assert_eq!(
            lang_of(std::path::Path::new("video.v2.zh-Hans.vtt")),
            Some("zh-Hans".to_string())
        );
    }
}
