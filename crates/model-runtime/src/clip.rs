//! Chinese-CLIP / CLIP ONNX 图片编码（迭代 14 / D-057）。
//!
//! Xenova 联合模型需要同时喂 `input_ids` + `pixel_values`；
//! 本模块只编码图片：文本塔喂 `[CLS][SEP]` 占位符，取 `image_embeds` 输出。
//! 文字语义检索由 `embedding_text`（BGE）负责，不在此处。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use image::imageops::FilterType;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;

use crate::{
    error::{ModelError, Result},
    ModelManager, ModelRole,
};

const SEQ_LEN: usize = 52;
const IMAGE_SIZE: u32 = 224;
const EMBED_DIM: usize = 512;

const IMAGE_MEAN: [f32; 3] = [0.481_454_66, 0.457_827_5, 0.408_210_73];
const IMAGE_STD: [f32; 3] = [0.268_629_54, 0.261_302_6, 0.275_777_1];

/// 已加载的 CLIP 会话（ort rc.10：环境全局 commit，Session 自持）。
///
/// 本模型只做**图片 → 向量**（以图搜图 / 图像分析）；文字语义检索交给
/// `embedding_text`（BGE），两者住在不同的向量空间，不可混用。图片侧无需
/// tokenizer：喂给文本塔的是固定的 `[CLS][SEP]` 占位符（见 `dummy_text_tokens`）。
pub struct ClipEncoder {
    model_id: String,
    session: Session,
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
        Self::load_dir(&dir, &model_id)
    }

    pub fn load_dir(dir: &Path, model_id: &str) -> Result<Self> {
        let onnx = find_onnx(dir)?;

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
        })
    }

    pub fn encode_image_path(&mut self, path: &Path) -> Result<Vec<f32>> {
        let pixels = preprocess_image(path)?;
        let (ids, mask) = dummy_text_tokens();
        self.run_embeds(ids, mask, pixels)
    }

    pub fn encode_image_bytes(&mut self, bytes: &[u8]) -> Result<Vec<f32>> {
        let img = image::load_from_memory(bytes)
            .map_err(|e| ModelError::InvalidPreferences(format!("无法解码图片: {e}")))?
            .to_rgb8();
        let pixels = preprocess_rgb8(&img);
        let (ids, mask) = dummy_text_tokens();
        self.run_embeds(ids, mask, pixels)
    }

    fn run_embeds(&mut self, ids: Vec<i64>, mask: Vec<i64>, pixels: Vec<f32>) -> Result<Vec<f32>> {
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

        let name = "image_embeds";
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
