//! Chinese-CLIP / CLIP ONNX 编码（迭代 14 / D-057）。
//!
//! Xenova 联合模型需要同时喂 `input_ids` + `pixel_values`；
//! 只编码图时喂 `[CLS][SEP]`，只编码文时喂全零像素。

use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

use image::imageops::FilterType;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;
use tokenizers::Tokenizer;

use crate::{
    download::sha256_file,
    error::{ModelError, Result},
    source::{resolve_url, DownloadSourceKind},
    ModelManager, ModelRole,
};

const SEQ_LEN: usize = 52;
const IMAGE_SIZE: u32 = 224;
const EMBED_DIM: usize = 512;

const IMAGE_MEAN: [f32; 3] = [0.481_454_66, 0.457_827_5, 0.408_210_73];
const IMAGE_STD: [f32; 3] = [0.268_629_54, 0.261_302_6, 0.275_777_1];

const TOKENIZER_NAME: &str = "tokenizer.json";
const TOKENIZER_SHA256: &str = "7dfbf1966ebf99d471c3796e9b457329d2b2182b817e144f1e904b957745c839";
const TOKENIZER_OFFICIAL: &str =
    "https://huggingface.co/Xenova/chinese-clip-vit-base-patch16/resolve/main/tokenizer.json";
const TOKENIZER_DOMESTIC: &str =
    "https://hf-mirror.com/Xenova/chinese-clip-vit-base-patch16/resolve/main/tokenizer.json";

/// 已加载的 CLIP 会话（ort rc.10：环境全局 commit，Session 自持）。
pub struct ClipEncoder {
    model_id: String,
    session: Session,
    tokenizer: Tokenizer,
}

impl ClipEncoder {
    pub fn model_id(&self) -> &str {
        &self.model_id
    }

    pub fn dim(&self) -> usize {
        EMBED_DIM
    }

    /// 从已启用的 embedding_clip 模型目录加载；缺 tokenizer 时按源补下。
    pub fn load_enabled(manager: &ModelManager) -> Result<Self> {
        let dir = manager
            .enabled_model_dir(ModelRole::EmbeddingClip)?
            .ok_or_else(|| ModelError::InvalidPreferences("未启用 embedding_clip 模型".into()))?;
        let prefs = manager.preferences()?;
        let model_id = prefs
            .enabled
            .get(ModelRole::EmbeddingClip.as_str())
            .cloned()
            .ok_or_else(|| ModelError::InvalidPreferences("未启用 embedding_clip".into()))?;
        Self::load_dir(&dir, &model_id, prefs.source, &prefs.domestic_base)
    }

    pub fn load_dir(
        dir: &Path,
        model_id: &str,
        source: DownloadSourceKind,
        domestic_base: &str,
    ) -> Result<Self> {
        ensure_tokenizer(dir, source, domestic_base)?;

        let onnx = find_onnx(dir)?;
        let tokenizer_path = dir.join(TOKENIZER_NAME);
        let tokenizer = Tokenizer::from_file(&tokenizer_path).map_err(|error| {
            ModelError::InvalidPreferences(format!("加载 tokenizer 失败: {error}"))
        })?;

        let _ = ort::init()
            .with_name("hdm-clip")
            .commit()
            .map_err(|e| ModelError::InvalidPreferences(format!("初始化 ORT 失败: {e}")))?;

        let session = Session::builder()
            .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?
            .with_intra_threads(2)
            .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?
            .commit_from_file(&onnx)
            .map_err(|e| ModelError::InvalidPreferences(format!("加载 ONNX 失败: {e}")))?;

        Ok(Self {
            model_id: model_id.to_string(),
            session,
            tokenizer,
        })
    }

    pub fn encode_text(&mut self, text: &str) -> Result<Vec<f32>> {
        let (ids, mask) = self.tokenize(text)?;
        let pixels = vec![0.0_f32; 3 * IMAGE_SIZE as usize * IMAGE_SIZE as usize];
        self.run_embeds(ids, mask, pixels, true)
    }

    pub fn encode_image_path(&mut self, path: &Path) -> Result<Vec<f32>> {
        let pixels = preprocess_image(path)?;
        let (ids, mask) = dummy_text_tokens();
        self.run_embeds(ids, mask, pixels, false)
    }

    pub fn encode_image_bytes(&mut self, bytes: &[u8]) -> Result<Vec<f32>> {
        let img = image::load_from_memory(bytes)
            .map_err(|e| ModelError::InvalidPreferences(format!("无法解码图片: {e}")))?
            .to_rgb8();
        let pixels = preprocess_rgb8(&img);
        let (ids, mask) = dummy_text_tokens();
        self.run_embeds(ids, mask, pixels, false)
    }

    fn tokenize(&self, text: &str) -> Result<(Vec<i64>, Vec<i64>)> {
        let encoding = self
            .tokenizer
            .encode(text, true)
            .map_err(|e| ModelError::InvalidPreferences(format!("分词失败: {e}")))?;
        let mut ids: Vec<i64> = encoding.get_ids().iter().map(|&x| x as i64).collect();
        if ids.len() > SEQ_LEN {
            ids.truncate(SEQ_LEN);
        }
        let mut mask = vec![1_i64; ids.len()];
        while ids.len() < SEQ_LEN {
            ids.push(0);
            mask.push(0);
        }
        Ok((ids, mask))
    }

    fn run_embeds(
        &mut self,
        ids: Vec<i64>,
        mask: Vec<i64>,
        pixels: Vec<f32>,
        want_text: bool,
    ) -> Result<Vec<f32>> {
        let ids_t = Tensor::from_array(([1usize, SEQ_LEN], ids))
            .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?;
        let mask_t = Tensor::from_array(([1usize, SEQ_LEN], mask))
            .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?;
        let pix_t = Tensor::from_array(
            (
                [1usize, 3, IMAGE_SIZE as usize, IMAGE_SIZE as usize],
                pixels,
            ),
        )
        .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?;

        let outputs = self
            .session
            .run(ort::inputs![
                "input_ids" => ids_t,
                "attention_mask" => mask_t,
                "pixel_values" => pix_t,
            ])
            .map_err(|e| ModelError::InvalidPreferences(format!("ONNX 推理失败: {e}")))?;

        let name = if want_text {
            "text_embeds"
        } else {
            "image_embeds"
        };
        let tensor = outputs
            .get(name)
            .ok_or_else(|| ModelError::InvalidPreferences(format!("缺少输出 {name}")))?;
        let (_shape, data) = tensor
            .try_extract_tensor::<f32>()
            .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?;
        let mut vec: Vec<f32> = data.iter().copied().take(EMBED_DIM).collect();
        if vec.len() != EMBED_DIM {
            return Err(ModelError::InvalidPreferences(format!(
                "embedding 维数异常: {}",
                vec.len()
            )));
        }
        l2_normalize(&mut vec);
        Ok(vec)
    }
}

fn dummy_text_tokens() -> (Vec<i64>, Vec<i64>) {
    let mut ids = vec![0_i64; SEQ_LEN];
    let mut mask = vec![0_i64; SEQ_LEN];
    ids[0] = 101;
    ids[1] = 102;
    mask[0] = 1;
    mask[1] = 1;
    (ids, mask)
}

fn find_onnx(dir: &Path) -> Result<PathBuf> {
    for name in ["model_quantized.onnx", "model.onnx"] {
        let path = dir.join(name);
        if path.is_file() {
            return Ok(path);
        }
    }
    Err(ModelError::NotReady(format!(
        "目录中无 ONNX: {}",
        dir.display()
    )))
}

fn ensure_tokenizer(dir: &Path, source: DownloadSourceKind, domestic_base: &str) -> Result<()> {
    let path = dir.join(TOKENIZER_NAME);
    if path.is_file() {
        if let Ok(actual) = sha256_file(&path) {
            if actual.eq_ignore_ascii_case(TOKENIZER_SHA256) {
                return Ok(());
            }
        }
    }

    let url = resolve_url(
        TOKENIZER_OFFICIAL,
        Some(TOKENIZER_DOMESTIC),
        source,
        domestic_base,
    );
    tracing::info!(%url, "补下 CLIP tokenizer.json");

    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| ModelError::Io(std::io::Error::other(e)))?;

    runtime.block_on(async {
        let client = reqwest::Client::builder()
            .user_agent("hdm-assets/model-runtime")
            .build()?;
        let bytes = client
            .get(&url)
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?;
        let mut hasher = sha2::Sha256::new();
        use sha2::Digest;
        hasher.update(&bytes);
        let actual = hex::encode(hasher.finalize());
        if !actual.eq_ignore_ascii_case(TOKENIZER_SHA256) {
            return Err(ModelError::ChecksumMismatch {
                path: path.clone(),
                expected: TOKENIZER_SHA256.into(),
                actual,
            });
        }
        fs::create_dir_all(dir)?;
        fs::write(&path, &bytes)?;
        Ok::<(), ModelError>(())
    })?;
    Ok(())
}

fn preprocess_image(path: &Path) -> Result<Vec<f32>> {
    let img = image::open(path)
        .map_err(|e| {
            ModelError::InvalidPreferences(format!("打开图片失败 {}: {e}", path.display()))
        })?
        .to_rgb8();
    Ok(preprocess_rgb8(&img))
}

fn preprocess_rgb8(img: &image::RgbImage) -> Vec<f32> {
    let resized = image::imageops::resize(img, IMAGE_SIZE, IMAGE_SIZE, FilterType::CatmullRom);
    let mut out = vec![0.0_f32; 3 * IMAGE_SIZE as usize * IMAGE_SIZE as usize];
    let hw = (IMAGE_SIZE as usize) * (IMAGE_SIZE as usize);
    for y in 0..IMAGE_SIZE as usize {
        for x in 0..IMAGE_SIZE as usize {
            let p = resized.get_pixel(x as u32, y as u32).0;
            let idx = y * IMAGE_SIZE as usize + x;
            for c in 0..3 {
                let v = f32::from(p[c]) / 255.0;
                out[c * hw + idx] = (v - IMAGE_MEAN[c]) / IMAGE_STD[c];
            }
        }
    }
    out
}

pub(crate) fn l2_normalize(v: &mut [f32]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-12 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

/// 余弦相似度（向量需已 L2 normalize → 点积即可）。
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() {
        return 0.0;
    }
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
}

/// Top-K：（asset_id, score）按 score 降序。
pub fn top_k(query: &[f32], items: &[(String, Vec<f32>)], k: usize) -> Vec<(String, f32)> {
    let mut scored: Vec<(String, f32)> = items
        .iter()
        .map(|(id, emb)| (id.clone(), cosine_similarity(query, emb)))
        .collect();
    scored.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    scored.truncate(k.max(1));
    scored
}

/// 预热：尝试加载，失败返回错误。
pub fn try_load(manager: &Arc<ModelManager>) -> Result<ClipEncoder> {
    ClipEncoder::load_enabled(manager)
}
