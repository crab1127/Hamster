use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScanState {
    Running,
    Done,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ScanRequest {
    /// 绝对路径数组，可同时包含文件与目录。
    pub paths: Vec<String>,
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResponse {
    pub scan_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanStatusResponse {
    pub scan_id: String,
    pub scanned: u64,
    pub total: u64,
    /// 本次真正新入库的个数。`scanned` 是「处理过的文件数」，两者不能混用：
    /// 全部命中重复素材时 `scanned` 很大而 `inserted` 为 0。
    #[serde(default)]
    pub inserted: u64,
    /// 被规则挡掉的个数（用户导入规则 + 内置忽略）。
    ///
    /// 准入是 default-allow，规则是唯一的准入控制，所以这个数字必须回给前端：
    /// 否则「0 个文件入库」在界面上无法与「路径写错」区分。
    #[serde(default)]
    pub filtered: u64,
    /// 其它原因跳过的个数：无扩展名、超过 4GB、读取失败。
    #[serde(default)]
    pub skipped: u64,
    pub state: ScanState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 导入过滤规则（迭代 34）：`.gitignore` 语法，一套规则对每个扫描根各自生效。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanFilterResponse {
    /// 当前规则文本；空串表示没有任何自定义排除。
    pub content: String,
    /// 预置规则文本，设置页「插入默认规则」直接用。
    pub defaults: String,
    /// 语法错误行。**不阻断保存**：出错的单行在扫描时被跳过，其余照常生效。
    #[serde(default)]
    pub warnings: Vec<ScanFilterWarning>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanFilterWarning {
    /// 行号，从 1 开始。
    pub line: usize,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateScanFilterRequest {
    pub content: String,
}
