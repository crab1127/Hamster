//! 内置模型清单。URL 指向 Hugging Face 真实可下载产物；sha256 = LFS oid。

use serde::{Deserialize, Serialize};

use crate::source::DownloadSourceKind;

/// 模型能力角色：同 role 同时只能启用一个。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelRole {
    EmbeddingClip,
    LlmInstruct,
}

impl ModelRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::EmbeddingClip => "embedding_clip",
            Self::LlmInstruct => "llm_instruct",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "embedding_clip" => Some(Self::EmbeddingClip),
            "llm_instruct" => Some(Self::LlmInstruct),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelFileSpec {
    /// 相对 `blobs/{model_id}/` 的路径。
    pub relative_path: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub official_url: String,
    /// 若设置，国内源优先用此完整 URL。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domestic_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelSpec {
    pub id: String,
    pub name: String,
    pub role: ModelRole,
    pub description: String,
    pub license: String,
    pub files: Vec<ModelFileSpec>,
}

impl ModelSpec {
    pub fn total_size_bytes(&self) -> u64 {
        self.files.iter().map(|f| f.size_bytes).sum()
    }

    pub fn file_urls(
        &self,
        kind: DownloadSourceKind,
        domestic_base: &str,
    ) -> Vec<(String, &ModelFileSpec)> {
        self.files
            .iter()
            .map(|file| {
                let url = crate::source::resolve_url(
                    &file.official_url,
                    file.domestic_url.as_deref(),
                    kind,
                    domestic_base,
                );
                (url, file)
            })
            .collect()
    }
}

/// 内置清单：Xenova ONNX + Qwen2.5-0.5B GGUF（体积可接受，checksum 为 HF LFS oid）。
pub fn builtin_catalog() -> Vec<ModelSpec> {
    vec![
        ModelSpec {
            id: "chinese-clip-vit-b-16".into(),
            name: "Chinese-CLIP ViT-B/16 (quantized)".into(),
            role: ModelRole::EmbeddingClip,
            description: "中文图文向量（Xenova ONNX 量化版），供后续语义搜索 / 以图搜图。".into(),
            license: "Apache-2.0".into(),
            files: vec![ModelFileSpec {
                relative_path: "model_quantized.onnx".into(),
                // HF LFS oid = 文件内容 sha256
                sha256: "a2c2849329eafb24100acec5a9421a39f8cb445296444c5c98855b69e5e7a751".into(),
                size_bytes: 190_842_404,
                official_url: "https://huggingface.co/Xenova/chinese-clip-vit-base-patch16/resolve/main/onnx/model_quantized.onnx".into(),
                domestic_url: Some(
                    "https://hf-mirror.com/Xenova/chinese-clip-vit-base-patch16/resolve/main/onnx/model_quantized.onnx".into(),
                ),
            }],
        },
        ModelSpec {
            id: "clip-vit-b-32-openai".into(),
            name: "CLIP ViT-B/32 (quantized)".into(),
            role: ModelRole::EmbeddingClip,
            description: "英文 CLIP（Xenova ONNX 量化版），作无 GPU / 兜底 embedding。".into(),
            license: "MIT".into(),
            files: vec![ModelFileSpec {
                relative_path: "model_quantized.onnx".into(),
                sha256: "0898a3facfdb27f0a041e57649b4989cfd094e4a0040d6ae75ed69917dfc7328".into(),
                size_bytes: 153_695_702,
                official_url: "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/model_quantized.onnx".into(),
                domestic_url: Some(
                    "https://hf-mirror.com/Xenova/clip-vit-base-patch32/resolve/main/onnx/model_quantized.onnx".into(),
                ),
            }],
        },
        ModelSpec {
            id: "qwen2.5-instruct-0.5b-q4".into(),
            name: "Qwen2.5 Instruct 0.5B (Q4_K_M)".into(),
            role: ModelRole::LlmInstruct,
            description: "小尺寸中文指令模型（GGUF），供后续合集规则助写；比 3B 更易本机下载。".into(),
            license: "Apache-2.0".into(),
            files: vec![ModelFileSpec {
                relative_path: "model.gguf".into(),
                sha256: "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db".into(),
                size_bytes: 491_400_032,
                official_url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf".into(),
                domestic_url: Some(
                    "https://hf-mirror.com/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf".into(),
                ),
            }],
        },
    ]
}

pub fn find_in_catalog<'a>(catalog: &'a [ModelSpec], id: &str) -> Option<&'a ModelSpec> {
    catalog.iter().find(|m| m.id == id)
}
