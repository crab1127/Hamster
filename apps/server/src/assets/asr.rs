//! 本地语音转写：whisper.cpp 托管二进制 + ggml 模型（迭代 22 / D-069）。
//!
//! 只负责「把源文件变成一份 VTT」这一件事；落盘 / 入库 / 索引全部复用
//! [`super::subtitle::ingest_file`]，这样 ASR 字幕与下载来的字幕在库里完全同构。

use std::path::{Path, PathBuf};
use std::time::Duration;

use model_runtime::{ModelManager, ModelRole, ToolId, ToolManager};

/// 转写任务在 `analysis_jobs` 里的类型名。
pub const JOB_TRANSCRIBE: &str = "transcribe";

/// 抽音轨的上限：10 分钟视频一两秒就完，超过半小时基本是文件异常或磁盘卡死。
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// 转写墙钟上限：small-q5_1 约 0.8× 实时，留足 3 小时余量（≈3.5 小时视频）。
const TRANSCRIBE_TIMEOUT: Duration = Duration::from_secs(3 * 60 * 60);
/// whisper 的线程数默认值：留两个核给 ffmpeg 与 UI，4 线程是 4 核以上的稳妥值。
/// 实际值可被设置页 `asr.threads` 覆盖，见 [`TranscribeOptions`]。
pub const DEFAULT_THREADS: u32 = 4;
/// 语言默认值：`auto` 让 whisper 自己判断（日志里有 `auto-detected language:`）。
pub const DEFAULT_LANG: &str = "auto";

/// 一次转写的可调参数（设置页 `asr.*` 每次转写现读，改完立即生效）。
#[derive(Debug, Clone)]
pub struct TranscribeOptions {
    /// whisper `-l` 的值：`auto` 或具体语言码（`zh` / `en` / `ja` …）。
    ///
    /// 显式指定语言比自动检测快且稳——尤其是中英混说、短音频或带 BGM 的素材，
    /// 自动检测容易判错语种，进而把整段字幕转成拼音式乱码。
    pub lang: String,
    /// whisper `-t` 的线程数。
    pub threads: u32,
}

impl Default for TranscribeOptions {
    fn default() -> Self {
        Self {
            lang: DEFAULT_LANG.to_string(),
            threads: DEFAULT_THREADS,
        }
    }
}
/// PCM 峰值低于此值视为静音（约 -54 dBFS）。真语音远高于此，纯静音是 0。
const SILENCE_PEAK: i32 = 64;

/// 转写需要的三样东西都解析好了（缺一样就别入队，省一轮轮询）。
#[derive(Debug, Clone)]
pub struct AsrEngine {
    pub whisper: PathBuf,
    pub model: PathBuf,
    pub ffmpeg: PathBuf,
}

/// 缺依赖的原因；路由层用它决定 409 的错误码与文案。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AsrUnavailable {
    /// 没装 whisper 二进制。
    NoTool,
    /// 没下载 / 没启用 ggml 模型。
    NoModel,
    /// 没装 ffmpeg（抽音轨要用）。
    NoFfmpeg,
}

impl AsrUnavailable {
    pub fn code(self) -> &'static str {
        match self {
            Self::NoTool => "ASR_TOOL_MISSING",
            Self::NoModel => "ASR_MODEL_MISSING",
            Self::NoFfmpeg => "FFMPEG_MISSING",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::NoTool => "本地转写需要 whisper.cpp，请到设置页安装 whisper 工具",
            Self::NoModel => "本地转写需要 Whisper Small 模型，请到设置页下载并启用",
            Self::NoFfmpeg => "本地转写需要 ffmpeg 抽取音轨，请到设置页安装 ffmpeg",
        }
    }
}

impl AsrEngine {
    /// 每次转写都重新解析：设置页装完立刻生效，不用重启（同 D-060 的工具解析约定）。
    pub fn resolve(tools: &ToolManager, models: &ModelManager) -> Result<Self, AsrUnavailable> {
        let whisper = tools
            .executable(ToolId::Whisper)
            .ok_or(AsrUnavailable::NoTool)?;
        let model = models
            .enabled_file(ModelRole::AsrWhisper)
            .map_err(|_| AsrUnavailable::NoModel)?
            .ok_or(AsrUnavailable::NoModel)?;
        if !model.exists() {
            return Err(AsrUnavailable::NoModel);
        }
        // ffmpeg 要在**入队前**确认：否则任务跑起来才失败，用户白等一轮轮询。
        let ffmpeg = tools
            .executable(ToolId::Ffmpeg)
            .ok_or(AsrUnavailable::NoFfmpeg)?;
        Ok(Self {
            whisper,
            model,
            ffmpeg,
        })
    }

    pub fn is_ready(tools: &ToolManager, models: &ModelManager) -> bool {
        Self::resolve(tools, models).is_ok()
            && ModelManager::is_role_enabled(models, ModelRole::AsrWhisper)
    }
}

/// 一次转写的产物。
#[derive(Debug, Clone)]
pub struct TranscribeOutput {
    /// whisper 自动检测出的语言码；抓不到时是 `und`。
    pub lang: String,
    /// 产物 VTT（位于 `work_dir`，调用方负责搬走或清理）。
    pub vtt: PathBuf,
    /// 日志里读到的实时倍数，写进任务结果便于排查性能。
    pub elapsed_secs: f64,
}

/// 抽音轨 → 转写 → 读回 VTT。全程在 `work_dir` 里干活，调用方收尾。
///
/// 返回 `Ok(None)` 表示**纯静音**：不跑 whisper、不产字幕。whisper 在无语音输入上
/// 会幻觉出 "you" / "Thanks for watching" 之类，写成字幕轨反而污染检索。
pub async fn transcribe(
    engine: &AsrEngine,
    source: &Path,
    work_dir: &Path,
    options: &TranscribeOptions,
) -> anyhow::Result<Option<TranscribeOutput>> {
    tokio::fs::create_dir_all(work_dir).await?;

    let wav = work_dir.join("audio.wav");
    extract_audio(&engine.ffmpeg, source, &wav).await?;

    let wav_check = wav.clone();
    let silent = tokio::task::spawn_blocking(move || wav_is_silent_sync(&wav_check))
        .await
        .map_err(|error| anyhow::anyhow!("静音检测 panic: {error}"))??;
    if silent {
        let _ = tokio::fs::remove_file(&wav).await;
        return Ok(None);
    }

    let prefix = work_dir.join("asr");
    let started = std::time::Instant::now();
    let output = run_whisper(engine, &wav, &prefix, options).await;
    let elapsed_secs = started.elapsed().as_secs_f64();
    // 无论成败，wav 都删掉：10 分钟视频约 19MB，攒着没意义。
    let _ = tokio::fs::remove_file(&wav).await;
    let logs = output?;

    let vtt = prefix.with_extension("vtt");
    if !vtt.exists() {
        anyhow::bail!("whisper 没有产出 VTT（日志尾部：{}）", tail_of(&logs, 300));
    }

    Ok(Some(TranscribeOutput {
        lang: detect_lang(&logs),
        vtt,
        elapsed_secs,
    }))
}

/// 顺序扫 WAV 的 chunk，找到 `data` 后看 PCM 峰值是否低于静音阈值。
///
/// 不用整文件读内存（10 分钟约 19MB），也不假设 `fmt` chunk 一定 16 字节 ——
/// ffmpeg 的版本不同会插 `LIST` / `fact` 等 chunk。解析不出来一律**不判静音**，
/// 交给 whisper 处理，宁可多跑一次也别误杀有声音的素材。
fn wav_is_silent_sync(path: &Path) -> std::io::Result<bool> {
    use std::io::Read;

    let mut file = std::fs::File::open(path)?;
    let mut riff = [0u8; 12];
    if file.read_exact(&mut riff).is_err() {
        return Ok(false); // 文件太短，交给 whisper 判断，别把转写直接判失败
    }
    if &riff[0..4] != b"RIFF" || &riff[8..12] != b"WAVE" {
        return Ok(false);
    }
    loop {
        let mut header = [0u8; 8];
        if file.read_exact(&mut header).is_err() {
            return Ok(false);
        }
        let size = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        if &header[0..4] == b"data" {
            let mut pcm = vec![0u8; size];
            if file.read_exact(&mut pcm).is_err() {
                return Ok(false); // data 长度与文件不符，同样不判静音
            }
            return Ok(pcm.chunks_exact(2).all(|pair| {
                (i16::from_le_bytes([pair[0], pair[1]]) as i32).abs() <= SILENCE_PEAK
            }));
        }
        // WAV chunk 按偶数字节对齐，奇数长度后面有 1 字节 padding。
        let mut skip = vec![0u8; size + (size % 2)];
        if file.read_exact(&mut skip).is_err() {
            return Ok(false);
        }
    }
}

/// `ffmpeg -vn -ac 1 -ar 16000 -c:a pcm_s16le`：whisper 只认 16k 单声道 PCM 最稳。
async fn extract_audio(ffmpeg: &Path, source: &Path, wav: &Path) -> anyhow::Result<()> {
    let mut command = tokio::process::Command::new(ffmpeg);
    command
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-y")
        .arg("-i")
        .arg(source)
        .arg("-vn")
        .arg("-ac")
        .arg("1")
        .arg("-ar")
        .arg("16000")
        .arg("-c:a")
        .arg("pcm_s16le")
        .arg(wav);
    #[cfg(windows)]
    {
        // 服务端可能被桌面壳以 GUI 方式拉起，别弹控制台窗口。
        command.creation_flags(0x0800_0000);
    }

    let output = tokio::time::timeout(EXTRACT_TIMEOUT, command.output())
        .await
        .map_err(|_| anyhow::anyhow!("ffmpeg 抽音轨超时（源文件可能损坏或磁盘卡住）"))??;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        anyhow::bail!("ffmpeg 抽音轨失败：{}", first_lines(&stderr, 2));
    }
    if !wav.exists() {
        anyhow::bail!("ffmpeg 没有产出音频文件");
    }
    Ok(())
}

/// 跑 whisper-cli。返回**合并后的日志**：语言检测与进度都在里面。
///
/// 特意不加 `-np`：它会把 `auto-detected language:` 一起吞掉，那样就只剩 `und`。
async fn run_whisper(
    engine: &AsrEngine,
    wav: &Path,
    prefix: &Path,
    options: &TranscribeOptions,
) -> anyhow::Result<String> {
    let mut command = tokio::process::Command::new(&engine.whisper);
    command
        .arg("-m")
        .arg(&engine.model)
        .arg("-f")
        .arg(wav)
        .arg("-l")
        .arg(&options.lang)
        .arg("-osrt")
        .arg("-ovtt")
        .arg("-of")
        .arg(prefix)
        .arg("-t")
        .arg(options.threads.max(1).to_string());
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000);
    }

    let output = tokio::time::timeout(TRANSCRIBE_TIMEOUT, command.output())
        .await
        .map_err(|_| anyhow::anyhow!("whisper 转写超时（音频过长或机器过载）"))??;

    let mut logs = String::from_utf8_lossy(&output.stdout).into_owned();
    logs.push('\n');
    logs.push_str(&String::from_utf8_lossy(&output.stderr));

    if !output.status.success() {
        anyhow::bail!(
            "whisper 退出码 {:?}：{}",
            output.status.code(),
            tail_of(&logs, 300)
        );
    }
    Ok(logs)
}

/// 从日志里取自动检测的语言码；抓不到落 `und`（未知语言仍可检索）。
fn detect_lang(logs: &str) -> String {
    const MARKER: &str = "auto-detected language:";
    for line in logs.lines() {
        if let Some(rest) = line.split(MARKER).nth(1) {
            let code: String = rest
                .trim()
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
                .collect();
            if !code.is_empty() {
                return code.to_ascii_lowercase();
            }
        }
    }
    "und".to_string()
}

fn tail_of(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= max_chars {
        return trimmed.to_string();
    }
    chars[chars.len() - max_chars..].iter().collect()
}

fn first_lines(text: &str, count: usize) -> String {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(count)
        .collect::<Vec<_>>()
        .join(" / ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detect_lang_reads_auto_detected_line() {
        let logs = "whisper_model_load: loading model\n\
                    whisper_full_with_state: auto-detected language: en (p = 0.964400)\n\
                    [00:00:00.000 --> 00:00:11.000]  text";
        assert_eq!(detect_lang(logs), "en");
    }

    #[test]
    fn detect_lang_falls_back_to_und() {
        assert_eq!(detect_lang("whisper_full: nothing here"), "und");
        // 只出现标记但后面没有语言码（截断日志）也要落 und，不能返回空串。
        assert_eq!(detect_lang("auto-detected language:"), "und");
    }

    #[test]
    fn detect_lang_keeps_region_codes() {
        let logs = "auto-detected language: zh-Hans (p = 0.51)";
        assert_eq!(detect_lang(logs), "zh-hans");
    }

    #[test]
    fn tail_of_keeps_the_end() {
        assert_eq!(tail_of("abcdef", 3), "def");
        assert_eq!(tail_of("ab", 3), "ab");
    }

    #[test]
    fn wav_silence_detection_covers_plain_and_prefixed_chunks() {
        use std::io::Write;

        fn write_wav(path: &Path, samples: &[i16], extra_chunk: bool) {
            let data_len = (samples.len() * 2) as u32;
            let mut file = std::fs::File::create(path).unwrap();
            // 手动拼 WAV：RIFF / fmt(16) / [LIST] / data
            let chunks = 16 + if extra_chunk { 12 } else { 0 };
            let riff_size = 4 + 8 + chunks + 8 + data_len;
            file.write_all(b"RIFF").unwrap();
            file.write_all(&riff_size.to_le_bytes()).unwrap();
            file.write_all(b"WAVEfmt ").unwrap();
            file.write_all(&16u32.to_le_bytes()).unwrap();
            file.write_all(&1u16.to_le_bytes()).unwrap(); // PCM
            file.write_all(&1u16.to_le_bytes()).unwrap(); // mono
            file.write_all(&16000u32.to_le_bytes()).unwrap();
            file.write_all(&32000u32.to_le_bytes()).unwrap();
            file.write_all(&2u16.to_le_bytes()).unwrap();
            file.write_all(&16u16.to_le_bytes()).unwrap();
            if extra_chunk {
                file.write_all(b"LIST").unwrap();
                file.write_all(&4u32.to_le_bytes()).unwrap();
                file.write_all(b"INFO").unwrap();
            }
            file.write_all(b"data").unwrap();
            file.write_all(&data_len.to_le_bytes()).unwrap();
            for sample in samples {
                file.write_all(&sample.to_le_bytes()).unwrap();
            }
        }

        let dir = std::env::temp_dir().join(format!("mf-wav-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let silent = dir.join("silent.wav");
        write_wav(&silent, &vec![0i16; 1600], false);
        assert!(wav_is_silent_sync(&silent).unwrap(), "全 0 PCM 应判静音");

        let quiet = dir.join("quiet.wav");
        write_wav(&quiet, &vec![12i16; 1600], true);
        assert!(
            wav_is_silent_sync(&quiet).unwrap(),
            "底噪 + 额外 chunk 仍应判静音"
        );

        let loud = dir.join("loud.wav");
        let mut samples = vec![0i16; 1600];
        samples[100] = 8000;
        write_wav(&loud, &samples, true);
        assert!(
            !wav_is_silent_sync(&loud).unwrap(),
            "有一个明显采样就不能判静音"
        );

        let not_wav = dir.join("not.wav");
        std::fs::write(&not_wav, b"garbage").unwrap();
        assert!(
            !wav_is_silent_sync(&not_wav).unwrap(),
            "非 WAV 不能误判静音"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unavailable_codes_are_stable() {
        // 前端按这两个码提示「去设置页装什么」，改字符串要同步前端。
        assert_eq!(AsrUnavailable::NoTool.code(), "ASR_TOOL_MISSING");
        assert_eq!(AsrUnavailable::NoModel.code(), "ASR_MODEL_MISSING");
        assert_eq!(AsrUnavailable::NoFfmpeg.code(), "FFMPEG_MISSING");
    }
}
