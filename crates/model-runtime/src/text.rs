//! 中文文本向量编码（bge-small-zh-v1.5 ONNX，迭代 16 / D-059）。
//!
//! 与 CLIP 的跨模态不同，这条链路只做「文本 → 文本」：`description` 存 passage
//! 向量，搜索词存 query 向量，两者在同一空间，点积即余弦。
//!
//! 池化按 BGE 官方 sentence-transformers 配置：取 `last_hidden_state` 的首 token
//! （CLS）再 L2 normalize。

use std::path::{Path, PathBuf};

use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;
use tokenizers::Tokenizer;

use crate::{
    clip::l2_normalize,
    error::{ModelError, Result},
    ModelManager, ModelRole,
};

/// BGE-small-zh 隐层维度。
pub const EMBED_DIM: usize = 512;
/// BERT 位置编码上限。
pub const MAX_TOKENS: usize = 512;
/// 序列按此粒度对齐，避免每个短句都跑一次不同 shape 的 ONNX 会话。
pub const PAD_STEP: usize = 8;

/// BGE 官方检索用法：query 侧加指令前缀，passage 侧不加。
pub const QUERY_INSTRUCTION: &str = "为这个句子生成表示以用于检索相关文章：";

const ONNX_CANDIDATES: [&str; 2] = ["model_quantized.onnx", "model.onnx"];
const TOKENIZER_NAME: &str = "tokenizer.json";
const OUTPUT_NAME: &str = "last_hidden_state";

/// 已加载的文本编码会话（ort rc.10：环境全局 commit，Session 自持）。
pub struct TextEncoder {
    model_id: String,
    session: Session,
    tokenizer: Tokenizer,
    /// 不同导出是否带 `token_type_ids` 输入不一致，按实际图结构喂。
    has_token_type_ids: bool,
}

impl TextEncoder {
    pub fn model_id(&self) -> &str {
        &self.model_id
    }

    pub fn dim(&self) -> usize {
        EMBED_DIM
    }

    /// 从已启用的 `embedding_text` 模型目录加载。
    pub fn load_enabled(manager: &ModelManager) -> Result<Self> {
        let dir = manager
            .enabled_model_dir(ModelRole::EmbeddingText)?
            .ok_or_else(|| ModelError::InvalidPreferences("未启用 embedding_text 模型".into()))?;
        let prefs = manager.preferences()?;
        let model_id = prefs
            .enabled
            .get(ModelRole::EmbeddingText.as_str())
            .cloned()
            .ok_or_else(|| ModelError::InvalidPreferences("未启用 embedding_text".into()))?;
        Self::load_dir(&dir, &model_id)
    }

    pub fn load_dir(dir: &Path, model_id: &str) -> Result<Self> {
        let onnx = find_onnx(dir)?;
        let tokenizer_path = dir.join(TOKENIZER_NAME);
        let tokenizer = Tokenizer::from_file(&tokenizer_path).map_err(|error| {
            ModelError::InvalidPreferences(format!(
                "加载 tokenizer 失败 {}: {error}",
                tokenizer_path.display()
            ))
        })?;

        let _ = ort::init()
            .with_name("hdm-text")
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

        let has_token_type_ids = session
            .inputs
            .iter()
            .any(|input| input.name == "token_type_ids");

        Ok(Self {
            model_id: model_id.to_string(),
            session,
            tokenizer,
            has_token_type_ids,
        })
    }

    /// 素材描述（passage）向量。
    pub fn encode_passage(&mut self, text: &str) -> Result<Vec<f32>> {
        self.encode(text)
    }

    /// 搜索词（query）向量：加 BGE 检索指令前缀后再编码。
    pub fn encode_query(&mut self, text: &str) -> Result<Vec<f32>> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Err(ModelError::EmptyInput("query".into()));
        }
        let with_instruction = format!("{QUERY_INSTRUCTION}{trimmed}");
        self.encode(&with_instruction)
    }

    fn encode(&mut self, text: &str) -> Result<Vec<f32>> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Err(ModelError::EmptyInput("text".into()));
        }

        let (ids, mask, seq) = self.tokenize(trimmed)?;
        let ids_t = Tensor::from_array(([1usize, seq], ids))
            .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?;
        let mask_t = Tensor::from_array(([1usize, seq], mask))
            .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?;

        let outputs = if self.has_token_type_ids {
            let types = vec![0_i64; seq];
            let types_t = Tensor::from_array(([1usize, seq], types))
                .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?;
            self.session.run(ort::inputs![
                "input_ids" => ids_t,
                "attention_mask" => mask_t,
                "token_type_ids" => types_t,
            ])
        } else {
            self.session.run(ort::inputs![
                "input_ids" => ids_t,
                "attention_mask" => mask_t,
            ])
        }
        .map_err(|e| ModelError::InvalidPreferences(format!("ONNX 推理失败: {e}")))?;

        let tensor = outputs
            .get(OUTPUT_NAME)
            .ok_or_else(|| ModelError::InvalidPreferences(format!("缺少输出 {OUTPUT_NAME}")))?;
        let (shape, data) = tensor
            .try_extract_tensor::<f32>()
            .map_err(|e| ModelError::InvalidPreferences(e.to_string()))?;

        // [1, seq, dim] → 取 CLS（首 token）
        let dim = shape.last().copied().unwrap_or(0) as usize;
        if dim != EMBED_DIM {
            return Err(ModelError::InvalidPreferences(format!(
                "文本向量维数异常: {dim}"
            )));
        }
        if data.len() < dim {
            return Err(ModelError::InvalidPreferences(format!(
                "文本向量长度不足: {}",
                data.len()
            )));
        }
        let mut vec: Vec<f32> = data[..dim].to_vec();
        l2_normalize(&mut vec);
        Ok(vec)
    }

    fn tokenize(&self, text: &str) -> Result<(Vec<i64>, Vec<i64>, usize)> {
        let encoding = self
            .tokenizer
            .encode(text, true)
            .map_err(|e| ModelError::InvalidPreferences(format!("分词失败: {e}")))?;
        let mut ids: Vec<i64> = encoding.get_ids().iter().map(|&x| x as i64).collect();
        if ids.len() > MAX_TOKENS {
            ids.truncate(MAX_TOKENS);
        }
        let used = ids.len();
        let seq = padded_len(used);
        let mut mask = vec![1_i64; used];
        ids.resize(seq, 0);
        mask.resize(seq, 0);
        Ok((ids, mask, seq))
    }
}

/// 向上对齐到 [`PAD_STEP`]，并夹在 `[PAD_STEP, MAX_TOKENS]`。
fn padded_len(used: usize) -> usize {
    let clamped = used.clamp(1, MAX_TOKENS);
    let rounded = clamped.div_ceil(PAD_STEP) * PAD_STEP;
    rounded.min(MAX_TOKENS)
}

fn find_onnx(dir: &Path) -> Result<PathBuf> {
    for name in ONNX_CANDIDATES {
        let path = dir.join(name);
        if path.is_file() {
            return Ok(path);
        }
    }
    Err(ModelError::NotReady(format!(
        "目录中无文本 ONNX: {}",
        dir.display()
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn padded_len_aligns_and_clamps() {
        assert_eq!(padded_len(0), PAD_STEP);
        assert_eq!(padded_len(1), PAD_STEP);
        assert_eq!(padded_len(8), PAD_STEP);
        assert_eq!(padded_len(9), PAD_STEP * 2);
        assert_eq!(padded_len(100), 104);
        assert_eq!(padded_len(MAX_TOKENS), MAX_TOKENS);
        assert_eq!(padded_len(MAX_TOKENS + 40), MAX_TOKENS);
    }

    #[test]
    fn query_prefix_is_applied() {
        let query = format!("{QUERY_INSTRUCTION}{}", "女");
        assert!(query.starts_with("为这个句子"));
        assert!(query.ends_with('女'));
    }

    /// 真模型联调：设置 `HDM_TEXT_MODEL_DIR` 指向含 tokenizer.json + ONNX 的目录后生效。
    #[test]
    fn encodes_with_real_model_when_configured() {
        let Ok(dir) = std::env::var("HDM_TEXT_MODEL_DIR") else {
            return;
        };
        let mut encoder = TextEncoder::load_dir(Path::new(&dir), "bge-small-zh-v1.5").unwrap();
        let passage = encoder
            .encode_passage("一张年轻女性的人像照片")
            .expect("passage 编码");
        let other = encoder
            .encode_passage("城市夜景的建筑群")
            .expect("passage 编码");
        let query = encoder.encode_query("女").expect("query 编码");

        assert_eq!(passage.len(), EMBED_DIM);
        let norm: f32 = passage.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!((norm - 1.0).abs() < 1e-3, "向量应已 L2 归一化: {norm}");

        let hit = crate::cosine_similarity(&query, &passage);
        let miss = crate::cosine_similarity(&query, &other);
        eprintln!("query×女性描述 = {hit:.3}, query×夜景描述 = {miss:.3}");
        assert!(hit > miss, "相关描述得分应更高: {hit} vs {miss}");
    }
}
