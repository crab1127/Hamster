//! 下载、sha256、进度与取消。

use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use tokio::{
    fs::{self, File},
    io::{AsyncReadExt, AsyncWriteExt},
};

use crate::{
    catalog::ModelSpec,
    error::{ModelError, Result},
    source::DownloadSourceKind,
    store::ModelStore,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallPhase {
    Queued,
    Downloading,
    Verifying,
    Ready,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone)]
pub struct InstallProgress {
    pub model_id: String,
    pub phase: InstallPhase,
    /// 0.0..=1.0
    pub progress: f32,
    pub bytes_downloaded: u64,
    pub bytes_total: u64,
    pub error: Option<String>,
}

impl InstallProgress {
    pub fn idle(model_id: impl Into<String>) -> Self {
        Self {
            model_id: model_id.into(),
            phase: InstallPhase::Queued,
            progress: 0.0,
            bytes_downloaded: 0,
            bytes_total: 0,
            error: None,
        }
    }
}

pub fn sha256_file(path: &Path) -> Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0_u8; 1024 * 64];
    loop {
        let n = std::io::Read::read(&mut file, &mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

#[allow(dead_code)]
pub async fn sha256_file_async(path: &Path) -> Result<String> {
    let mut file = File::open(path).await?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0_u8; 1024 * 64];
    loop {
        let n = file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// 下载并校验整个模型；`cancel` 置位则中止。
pub async fn install_model(
    store: &ModelStore,
    spec: &ModelSpec,
    source: DownloadSourceKind,
    domestic_base: &str,
    cancel: Arc<AtomicBool>,
    on_progress: impl Fn(InstallProgress),
) -> Result<()> {
    let model_id = spec.id.clone();
    let dir = store.blob_dir(&model_id);
    fs::create_dir_all(&dir).await?;

    let mut total: u64 = spec.total_size_bytes().max(1);
    let mut downloaded: u64 = 0;
    let client = reqwest::Client::builder()
        .user_agent("hdm-assets/model-runtime")
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()?;

    for (url, file) in spec.file_urls(source, domestic_base) {
        if cancel.load(Ordering::SeqCst) {
            return Err(ModelError::Cancelled);
        }

        let dest = dir.join(&file.relative_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).await?;
        }
        let part = PathBuf::from(format!("{}.part", dest.display()));

        on_progress(InstallProgress {
            model_id: model_id.clone(),
            phase: InstallPhase::Downloading,
            progress: downloaded as f32 / total as f32,
            bytes_downloaded: downloaded,
            bytes_total: total,
            error: None,
        });

        tracing::info!(%url, model_id = %model_id, "downloading model file");
        let response = client.get(&url).send().await?.error_for_status()?;
        if let Some(len) = response.content_length() {
            // 用真实 Content-Length 校正进度总量（catalog 体积可能略有偏差）。
            let other: u64 = spec
                .files
                .iter()
                .filter(|f| f.relative_path != file.relative_path)
                .map(|f| f.size_bytes)
                .sum();
            total = other.saturating_add(len).max(1);
        }

        let mut stream = response.bytes_stream();
        let mut out = File::create(&part).await?;
        let mut hasher = Sha256::new();
        let mut file_got: u64 = 0;

        while let Some(chunk) = stream.next().await {
            if cancel.load(Ordering::SeqCst) {
                let _ = fs::remove_file(&part).await;
                return Err(ModelError::Cancelled);
            }
            let chunk = chunk?;
            out.write_all(&chunk).await?;
            hasher.update(&chunk);
            file_got += chunk.len() as u64;
            let overall = downloaded.saturating_add(file_got).min(total);
            on_progress(InstallProgress {
                model_id: model_id.clone(),
                phase: InstallPhase::Downloading,
                progress: (overall as f32 / total as f32).min(0.99),
                bytes_downloaded: overall,
                bytes_total: total,
                error: None,
            });
        }
        out.flush().await?;
        drop(out);

        on_progress(InstallProgress {
            model_id: model_id.clone(),
            phase: InstallPhase::Verifying,
            progress: 0.99,
            bytes_downloaded: downloaded.saturating_add(file_got),
            bytes_total: total,
            error: None,
        });

        let actual = hex::encode(hasher.finalize());
        if !actual.eq_ignore_ascii_case(&file.sha256) {
            let _ = fs::remove_file(&part).await;
            return Err(ModelError::ChecksumMismatch {
                path: dest,
                expected: file.sha256.clone(),
                actual,
            });
        }

        if dest.exists() {
            fs::remove_file(&dest).await?;
        }
        fs::rename(&part, &dest).await?;
        downloaded = downloaded.saturating_add(file_got.max(file.size_bytes));
    }

    if !store.is_ready(spec)? {
        return Err(ModelError::NotReady(model_id));
    }

    on_progress(InstallProgress {
        model_id,
        phase: InstallPhase::Ready,
        progress: 1.0,
        bytes_downloaded: total,
        bytes_total: total,
        error: None,
    });
    Ok(())
}
