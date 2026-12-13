//! 本地模型目录与 preferences 持久化。

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use crate::{
    catalog::{ModelRole, ModelSpec},
    error::{ModelError, Result},
    source::{parse_source_kind, DownloadSourceKind, DEFAULT_DOMESTIC_BASE},
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelPreferences {
    pub source: DownloadSourceKind,
    /// 国内镜像基址。
    pub domestic_base: String,
    /// role -> enabled model id
    #[serde(default)]
    pub enabled: HashMap<String, String>,
}

impl Default for ModelPreferences {
    fn default() -> Self {
        Self {
            source: DownloadSourceKind::Domestic,
            domestic_base: DEFAULT_DOMESTIC_BASE.to_string(),
            enabled: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ModelStore {
    root: PathBuf,
}

impl ModelStore {
    pub fn new(models_root: impl Into<PathBuf>) -> Result<Self> {
        let root = models_root.into();
        fs::create_dir_all(root.join("blobs"))?;
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn state_path(&self) -> PathBuf {
        self.root.join("state.json")
    }

    pub fn blob_dir(&self, model_id: &str) -> PathBuf {
        self.root.join("blobs").join(model_id)
    }

    pub fn load_preferences(&self) -> Result<ModelPreferences> {
        let path = self.state_path();
        if !path.exists() {
            return Ok(ModelPreferences::default());
        }
        let raw = fs::read_to_string(&path)?;
        let prefs: ModelPreferences = serde_json::from_str(&raw)?;
        Ok(prefs)
    }

    pub fn save_preferences(&self, prefs: &ModelPreferences) -> Result<()> {
        let path = self.state_path();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let raw = serde_json::to_string_pretty(prefs)?;
        fs::write(path, raw)?;
        Ok(())
    }

    /// 文件齐全且大小与清单一致 → ready。
    ///
    /// **故意不做整文件 sha256**：安装时已经校验过；列表 / 任务中心会高频调用
    /// `is_ready`，对几百 MB 的 GGUF/ONNX 每次重算会堵死异步运行时（持锁同步读盘），
    /// 表现为 `/api/models`、`/api/tasks` 挂起并拖垮后续请求。
    /// 内容损坏靠安装期校验 + 大小对不上检出截断/半文件。
    pub fn is_ready(&self, spec: &ModelSpec) -> Result<bool> {
        let dir = self.blob_dir(&spec.id);
        if !dir.is_dir() {
            return Ok(false);
        }
        for file in &spec.files {
            let path = dir.join(&file.relative_path);
            let meta = match fs::metadata(&path) {
                Ok(meta) if meta.is_file() => meta,
                _ => return Ok(false),
            };
            if meta.len() != file.size_bytes {
                return Ok(false);
            }
        }
        Ok(true)
    }

    pub fn remove_model_files(&self, model_id: &str) -> Result<()> {
        let dir = self.blob_dir(model_id);
        if dir.exists() {
            fs::remove_dir_all(&dir)?;
        }
        Ok(())
    }

    pub fn set_enabled(&self, role: ModelRole, model_id: Option<&str>) -> Result<ModelPreferences> {
        let mut prefs = self.load_preferences()?;
        let key = role.as_str().to_string();
        match model_id {
            Some(id) => {
                prefs.enabled.insert(key, id.to_string());
            }
            None => {
                prefs.enabled.remove(&key);
            }
        }
        self.save_preferences(&prefs)?;
        Ok(prefs)
    }

    pub fn patch_preferences(
        &self,
        source: Option<&str>,
        domestic_base: Option<&str>,
        enable: Option<(ModelRole, String)>,
        disable_role: Option<ModelRole>,
    ) -> Result<ModelPreferences> {
        let mut prefs = self.load_preferences()?;
        if let Some(raw) = source {
            prefs.source = parse_source_kind(raw)
                .ok_or_else(|| ModelError::InvalidPreferences(format!("unknown source: {raw}")))?;
        }
        if let Some(base) = domestic_base {
            let trimmed = base.trim();
            if trimmed.is_empty() {
                return Err(ModelError::InvalidPreferences(
                    "domestic_base 不能为空".into(),
                ));
            }
            prefs.domestic_base = trimmed.trim_end_matches('/').to_string();
        }
        if let Some(role) = disable_role {
            prefs.enabled.remove(role.as_str());
        }
        if let Some((role, id)) = enable {
            prefs.enabled.insert(role.as_str().to_string(), id);
        }
        self.save_preferences(&prefs)?;
        Ok(prefs)
    }
}
