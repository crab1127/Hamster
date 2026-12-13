use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScanState {
    Running,
    Done,
    Failed,
    Cancelled,
}

/// 添加文件夹/文件时的存储策略（迭代 40）。
///
/// - `index`：原地索引，不复制（默认，与历史行为一致）；
/// - `copy`：复制进库，源文件保留；
/// - `move`：复制进库后删除源文件（破坏性，前端需二次确认）；
/// - `auto`：按每个根的类型自动决定——单文件 `copy` 进库，文件夹 `index` 原位索引（迭代 46，
///   系统拖拽专用：拖进来的散文件期望真正进库，而整目录通常已在用户整理好的位置，原位索引即可）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScanMode {
    #[default]
    Index,
    Copy,
    Move,
    Auto,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ScanRequest {
    /// 绝对路径数组，可同时包含文件与目录。
    pub paths: Vec<String>,
    /// 存储策略；缺省为原地索引。
    #[serde(default)]
    pub mode: ScanMode,
    /// 复制/移动进库后，按源目录层级建同名虚拟文件夹并把素材挂进去（迭代 51）。
    ///
    /// 只对 `copy` / `move` 生效：`index` 的文件留在原位，源目录层级本来由
    /// `watch_roots` 表达，再建一套虚拟夹是重复的。
    ///
    /// 放在服务端是因为相对路径只有遍历器知道；虚拟夹树是单行 JSON，
    /// 扫描期在内存累积、结束时一次事务提交，比前端逐级建夹省几十倍往返。
    #[serde(default)]
    pub mirror_folders: bool,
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
    pub inserted: u64,
    /// 被规则挡掉的个数（用户导入规则 + 内置忽略）。
    ///
    /// 准入是 default-allow，规则是唯一的准入控制，所以这个数字必须回给前端：
    /// 否则「0 个文件入库」在界面上无法与「路径写错」区分。
    pub filtered: u64,
    /// 其它原因跳过的个数：无扩展名、超过 4GB、读取失败。
    pub skipped: u64,
    /// 本次按源目录**新建**的虚拟文件夹个数（`mirror_folders` 才可能非 0）。
    /// 复用已有同名夹不计入。
    #[serde(default)]
    pub mirrored_folders: u64,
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
