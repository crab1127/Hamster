//! 本地模型目录、下载与启用（D-056），以及外部工具 ffmpeg / yt-dlp 的安装与版本切换（D-060）。
//!
//! 模型 Ready = 文件齐全且大小匹配（安装时做 sha256）；工具 Ready = 烟测能跑出 `-version`。
//! 不在本 crate 内加载推理引擎。

mod catalog;
mod clip;
mod download;
mod error;
mod source;
mod store;
mod text;
mod tool;

pub use catalog::{builtin_catalog, find_in_catalog, ModelFileSpec, ModelRole, ModelSpec};
pub use clip::{cosine_similarity, top_k, try_load, ClipEncoder};
pub use download::{sha256_file, InstallPhase, InstallProgress};
pub use error::{ModelError, Result};
pub use source::{parse_source_kind, DownloadSourceKind, DEFAULT_DOMESTIC_BASE};
pub use store::{ModelPreferences, ModelStore};
pub use text::TextEncoder;
pub use tool::{
    is_newer_version, normalize_version, probe_version, ToolId, ToolManager, ToolOrigin,
    ToolPreferences, ToolProgress, ToolRelease, ToolState, ToolStatusDto,
};
/// yt-dlp 参数与解析已迁至 `download` crate；此处 re-export 保持旧调用方兼容。
pub use ::download::{
    clamp_limit, download_args, parse_done_line, parse_error_line, parse_probe_json,
    parse_progress_line, parse_search_json, probe_args, search_args, search_target,
    subtitle_fetch_args, validate_format_id, validate_url, ProbeFormat, ProbeInfo, ProgressLine,
    Provider, Quality, SearchHit, DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT, SUBTITLE_FORMAT,
    SUBTITLE_LANGS,
};

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use parking_lot::Mutex;
use serde::Serialize;

use catalog::ModelSpec as Spec;
use download::InstallPhase as Phase;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelState {
    NotInstalled,
    Downloading,
    Verifying,
    Ready,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelStatusDto {
    pub id: String,
    pub name: String,
    pub role: String,
    pub description: String,
    pub license: String,
    pub size_bytes: u64,
    pub state: ModelState,
    pub progress: f32,
    pub enabled: bool,
    pub error: Option<String>,
}

#[derive(Clone)]
pub struct ModelManager {
    inner: Arc<Mutex<ManagerInner>>,
}

struct ManagerInner {
    store: ModelStore,
    catalog: Vec<Spec>,
    progress: HashMap<String, InstallProgress>,
    cancel_flags: HashMap<String, Arc<AtomicBool>>,
}

impl ModelManager {
    pub fn open(models_root: impl Into<PathBuf>) -> Result<Self> {
        Self::open_with_catalog(models_root, builtin_catalog())
    }

    pub fn open_with_catalog(models_root: impl Into<PathBuf>, catalog: Vec<Spec>) -> Result<Self> {
        let store = ModelStore::new(models_root)?;
        Ok(Self {
            inner: Arc::new(Mutex::new(ManagerInner {
                store,
                catalog,
                progress: HashMap::new(),
                cancel_flags: HashMap::new(),
            })),
        })
    }

    pub fn preferences(&self) -> Result<ModelPreferences> {
        self.inner.lock().store.load_preferences()
    }

    pub fn patch_preferences(
        &self,
        source: Option<&str>,
        domestic_base: Option<&str>,
        enable_model_id: Option<&str>,
        disable_role: Option<&str>,
    ) -> Result<ModelPreferences> {
        let guard = self.inner.lock();
        let enable = if let Some(id) = enable_model_id {
            let spec = find_in_catalog(&guard.catalog, id)
                .ok_or_else(|| ModelError::UnknownModel(id.to_string()))?
                .clone();
            if !guard.store.is_ready(&spec)? {
                return Err(ModelError::NotReady(id.to_string()));
            }
            // 同 role 互斥：写入即覆盖
            Some((spec.role, spec.id))
        } else {
            None
        };
        let disable = match disable_role {
            Some(raw) => Some(
                ModelRole::parse(raw)
                    .ok_or_else(|| ModelError::InvalidPreferences(format!("unknown role: {raw}")))?,
            ),
            None => None,
        };
        guard
            .store
            .patch_preferences(source, domestic_base, enable, disable)
    }

    pub fn list(&self) -> Result<Vec<ModelStatusDto>> {
        let guard = self.inner.lock();
        let prefs = guard.store.load_preferences()?;
        let mut out = Vec::with_capacity(guard.catalog.len());
        for spec in &guard.catalog {
            out.push(status_for(&guard, spec, &prefs)?);
        }
        Ok(out)
    }

    pub fn status(&self, model_id: &str) -> Result<ModelStatusDto> {
        let guard = self.inner.lock();
        let prefs = guard.store.load_preferences()?;
        let spec = find_in_catalog(&guard.catalog, model_id)
            .ok_or_else(|| ModelError::UnknownModel(model_id.to_string()))?;
        status_for(&guard, spec, &prefs)
    }

    /// 异步安装：立即返回，进度见 `status`。
    pub fn start_install(self: &Arc<Self>, model_id: &str) -> Result<()> {
        let (spec, source, domestic_base, cancel) = {
            let mut guard = self.inner.lock();
            let spec = find_in_catalog(&guard.catalog, model_id)
                .ok_or_else(|| ModelError::UnknownModel(model_id.to_string()))?
                .clone();
            if let Some(existing) = guard.progress.get(&spec.id) {
                if matches!(existing.phase, Phase::Downloading | Phase::Verifying | Phase::Queued)
                {
                    return Err(ModelError::AlreadyDownloading(spec.id));
                }
            }
            let prefs = guard.store.load_preferences()?;
            let cancel = Arc::new(AtomicBool::new(false));
            guard.cancel_flags.insert(spec.id.clone(), cancel.clone());
            guard.progress.insert(
                spec.id.clone(),
                InstallProgress {
                    model_id: spec.id.clone(),
                    phase: Phase::Queued,
                    progress: 0.0,
                    bytes_downloaded: 0,
                    bytes_total: spec.total_size_bytes(),
                    error: None,
                },
            );
            (spec, prefs.source, prefs.domestic_base, cancel)
        };

        let manager = Arc::clone(self);
        let model_id = spec.id.clone();
        tokio::spawn(async move {
            let store = {
                let guard = manager.inner.lock();
                // ModelStore is cheap to clone via root path
                ModelStore::new(guard.store.root()).expect("models root")
            };
            let mgr = Arc::clone(&manager);
            let result = download::install_model(
                &store,
                &spec,
                source,
                &domestic_base,
                cancel,
                move |progress| {
                    let mut guard = mgr.inner.lock();
                    guard.progress.insert(progress.model_id.clone(), progress);
                },
            )
            .await;

            let mut guard = manager.inner.lock();
            guard.cancel_flags.remove(&model_id);
            match result {
                Ok(()) => {
                    guard.progress.insert(
                        model_id.clone(),
                        InstallProgress {
                            model_id,
                            phase: Phase::Ready,
                            progress: 1.0,
                            bytes_downloaded: spec.total_size_bytes(),
                            bytes_total: spec.total_size_bytes(),
                            error: None,
                        },
                    );
                }
                Err(ModelError::Cancelled) => {
                    let _ = guard.store.remove_model_files(&model_id);
                    guard.progress.insert(
                        model_id.clone(),
                        InstallProgress {
                            model_id,
                            phase: Phase::Cancelled,
                            progress: 0.0,
                            bytes_downloaded: 0,
                            bytes_total: 0,
                            error: Some("已取消".into()),
                        },
                    );
                }
                Err(error) => {
                    let _ = guard.store.remove_model_files(&model_id);
                    guard.progress.insert(
                        model_id.clone(),
                        InstallProgress {
                            model_id,
                            phase: Phase::Failed,
                            progress: 0.0,
                            bytes_downloaded: 0,
                            bytes_total: 0,
                            error: Some(error.to_string()),
                        },
                    );
                }
            }
        });

        Ok(())
    }

    pub fn cancel_install(&self, model_id: &str) -> Result<()> {
        let guard = self.inner.lock();
        if let Some(flag) = guard.cancel_flags.get(model_id) {
            flag.store(true, Ordering::SeqCst);
            Ok(())
        } else {
            Err(ModelError::InvalidPreferences(format!(
                "没有进行中的安装: {model_id}"
            )))
        }
    }

    pub fn uninstall(&self, model_id: &str) -> Result<()> {
        let mut guard = self.inner.lock();
        let spec = find_in_catalog(&guard.catalog, model_id)
            .ok_or_else(|| ModelError::UnknownModel(model_id.to_string()))?
            .clone();
        if let Some(flag) = guard.cancel_flags.get(model_id) {
            flag.store(true, Ordering::SeqCst);
        }
        guard.store.remove_model_files(model_id)?;
        let mut prefs = guard.store.load_preferences()?;
        prefs.enabled.retain(|_, id| id != model_id);
        // also clear if this role pointed here
        prefs
            .enabled
            .retain(|role, id| !(role == spec.role.as_str() && id == model_id));
        guard.store.save_preferences(&prefs)?;
        guard.progress.remove(model_id);
        guard.cancel_flags.remove(model_id);
        Ok(())
    }

    /// 返回已启用且 ready 的模型目录（供后续推理迭代使用）。
    /// 该角色启用模型的**第一个文件**的绝对路径。
    ///
    /// whisper 的 ggml 权重是单文件模型，调用方只关心「模型文件在哪」，
    /// 不该自己拼 `blob_dir + relative_path`（文件名属于 catalog 的私有知识）。
    pub fn enabled_file(&self, role: ModelRole) -> Result<Option<PathBuf>> {
        let dir = match self.enabled_model_dir(role)? {
            Some(dir) => dir,
            None => return Ok(None),
        };
        let guard = self.inner.lock();
        let prefs = guard.store.load_preferences()?;
        let Some(id) = prefs.enabled.get(role.as_str()) else {
            return Ok(None);
        };
        let spec = find_in_catalog(&guard.catalog, id)
            .ok_or_else(|| ModelError::UnknownModel(id.clone()))?;
        Ok(spec.files.first().map(|file| dir.join(&file.relative_path)))
    }

    /// 该角色是否有「已启用且文件齐全」的模型（不返回路径，供就绪判断用）。
    pub fn is_role_enabled(&self, role: ModelRole) -> bool {
        matches!(self.enabled_model_dir(role), Ok(Some(_)))
    }

    pub fn enabled_model_dir(&self, role: ModelRole) -> Result<Option<PathBuf>> {
        let guard = self.inner.lock();
        let prefs = guard.store.load_preferences()?;
        let Some(id) = prefs.enabled.get(role.as_str()) else {
            return Ok(None);
        };
        let spec = find_in_catalog(&guard.catalog, id)
            .ok_or_else(|| ModelError::UnknownModel(id.clone()))?;
        if !guard.store.is_ready(spec)? {
            return Ok(None);
        }
        Ok(Some(guard.store.blob_dir(id)))
    }
}

fn status_for(
    guard: &ManagerInner,
    spec: &Spec,
    prefs: &ModelPreferences,
) -> Result<ModelStatusDto> {
    let ready = guard.store.is_ready(spec)?;
    let live = guard.progress.get(&spec.id);
    let (state, progress, error) = match live.map(|p| p.phase) {
        Some(Phase::Downloading) => (
            ModelState::Downloading,
            live.map(|p| p.progress).unwrap_or(0.0),
            None,
        ),
        Some(Phase::Verifying) => (ModelState::Verifying, 0.99, None),
        Some(Phase::Queued) => (ModelState::Downloading, 0.0, None),
        Some(Phase::Failed) => (
            ModelState::Failed,
            0.0,
            live.and_then(|p| p.error.clone()),
        ),
        Some(Phase::Cancelled) => (
            ModelState::Cancelled,
            0.0,
            live.and_then(|p| p.error.clone()),
        ),
        Some(Phase::Ready) | None => {
            if ready {
                (ModelState::Ready, 1.0, None)
            } else {
                (ModelState::NotInstalled, 0.0, None)
            }
        }
    };

    let enabled = prefs
        .enabled
        .get(spec.role.as_str())
        .is_some_and(|id| id == &spec.id);

    Ok(ModelStatusDto {
        id: spec.id.clone(),
        name: spec.name.clone(),
        role: spec.role.as_str().to_string(),
        description: spec.description.clone(),
        license: spec.license.clone(),
        size_bytes: spec.total_size_bytes(),
        state,
        progress,
        enabled: enabled && ready,
        error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use catalog::{ModelFileSpec, ModelRole, ModelSpec};
    use sha2::{Digest, Sha256};
    use std::net::SocketAddr;
    use tokio::sync::oneshot;

    fn sha256_hex(bytes: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(bytes);
        hex::encode(hasher.finalize())
    }

    async fn serve_bytes(body: &'static [u8]) -> (SocketAddr, oneshot::Sender<()>) {
        use axum::{routing::get, Router};
        let (tx, rx) = oneshot::channel::<()>();
        let app = Router::new().route(
            "/fixture.bin",
            get(move || async move { body }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = rx.await;
                })
                .await
                .ok();
        });
        (addr, tx)
    }

    #[tokio::test]
    async fn download_verify_enable_uninstall() {
        let payload: &'static [u8] = b"hdm-model-runtime-fixture-v1";
        let hash = sha256_hex(payload);
        let (addr, shutdown) = serve_bytes(payload).await;
        let url = format!("http://{addr}/fixture.bin");

        let dir = tempfile::tempdir().unwrap();
        let catalog = vec![ModelSpec {
            id: "fixture-tiny".into(),
            name: "Fixture".into(),
            role: ModelRole::EmbeddingClip,
            description: "test".into(),
            license: "MIT".into(),
            files: vec![ModelFileSpec {
                relative_path: "weights.bin".into(),
                sha256: hash,
                size_bytes: payload.len() as u64,
                official_url: url.clone(),
                domestic_url: Some(url),
            }],
        }];

        let manager = Arc::new(
            ModelManager::open_with_catalog(dir.path().join("models"), catalog).unwrap(),
        );
        manager.start_install("fixture-tiny").unwrap();

        // 等待 ready
        for _ in 0..100 {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            let status = manager.status("fixture-tiny").unwrap();
            if status.state == ModelState::Ready {
                break;
            }
            if status.state == ModelState::Failed {
                panic!("install failed: {:?}", status.error);
            }
        }
        let status = manager.status("fixture-tiny").unwrap();
        assert_eq!(status.state, ModelState::Ready);

        manager
            .patch_preferences(None, None, Some("fixture-tiny"), None)
            .unwrap();
        let prefs = manager.preferences().unwrap();
        assert_eq!(
            prefs.enabled.get("embedding_clip").map(String::as_str),
            Some("fixture-tiny")
        );
        assert!(manager
            .enabled_model_dir(ModelRole::EmbeddingClip)
            .unwrap()
            .is_some());

        manager.uninstall("fixture-tiny").unwrap();
        let status = manager.status("fixture-tiny").unwrap();
        assert_eq!(status.state, ModelState::NotInstalled);
        assert!(manager
            .enabled_model_dir(ModelRole::EmbeddingClip)
            .unwrap()
            .is_none());

        let _ = shutdown.send(());
    }

    #[test]
    fn size_mismatch_is_not_ready() {
        let dir = tempfile::tempdir().unwrap();
        let store = ModelStore::new(dir.path()).unwrap();
        let spec = ModelSpec {
            id: "bad".into(),
            name: "Bad".into(),
            role: ModelRole::LlmInstruct,
            description: "".into(),
            license: "".into(),
            files: vec![ModelFileSpec {
                relative_path: "a.bin".into(),
                sha256: "deadbeef".into(),
                size_bytes: 999,
                official_url: "http://example".into(),
                domestic_url: None,
            }],
        };
        std::fs::create_dir_all(store.blob_dir("bad")).unwrap();
        std::fs::write(store.blob_dir("bad").join("a.bin"), b"x").unwrap();
        assert!(!store.is_ready(&spec).unwrap());
    }

    #[test]
    fn matching_size_is_ready_without_hashing() {
        let dir = tempfile::tempdir().unwrap();
        let store = ModelStore::new(dir.path()).unwrap();
        let spec = ModelSpec {
            id: "ok".into(),
            name: "Ok".into(),
            role: ModelRole::LlmInstruct,
            description: "".into(),
            license: "".into(),
            files: vec![ModelFileSpec {
                relative_path: "a.bin".into(),
                sha256: "deadbeef".into(),
                size_bytes: 1,
                official_url: "http://example".into(),
                domestic_url: None,
            }],
        };
        std::fs::create_dir_all(store.blob_dir("ok")).unwrap();
        std::fs::write(store.blob_dir("ok").join("a.bin"), b"x").unwrap();
        assert!(store.is_ready(&spec).unwrap());
    }
}
