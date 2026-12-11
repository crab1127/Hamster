//! 全局导入过滤规则（`.gitignore` 语法，迭代 34）。
//!
//! 规则存在 `{data_dir}/scan-filter.txt`，**一套规则对所有扫描根各自生效**：
//! 匹配前先把路径按 root 剥前缀，所以 `D:\` 与 `D:\media` 对同一条 `node_modules/`
//! 得到一致结果，盘符不会被带进匹配。
//!
//! 语义按 **git** 实现，不走 [`ignore::gitignore::Gitignore::matched_path_or_any_parents`]：
//! 该 API 会先匹配路径本身、再向上找父目录，于是 `!node_modules/a.png` 能把被排除
//! 目录里的文件救回来 —— 这和 git 相反，用户会困惑。这里改为**从根往下逐段判定**，
//! 一旦某级目录命中忽略规则，整棵子树直接判定为忽略，`!` 救不回来。
//!
//! 内置规则（`.`/`~` 开头、Thumbs.db 等）留在 `super::scanner::is_builtin_ignored`，
//! 与本模块的规则叠加生效，不受用户配置影响。
//!
//! ## 唯一的准入控制
//!
//! 准入策略是 **default-allow**：一个文件能入库，只取决于这里（加内置规则、大小上限、
//! 无扩展名判定），不再有「扩展名白名单」。扩展名清单（`thumbnail::*_EXTENSIONS`）
//! 降级为**能力声明**，只决定「怎么处理」——缩略图解码路径、色彩、embedding、预览路由。
//!
//! 因此默认规则必须覆盖系统目录与二进制产物：规则文件缺失时由
//! [`ScanFilter::ensure_defaults`] 播种，否则空规则等于全放行。

use std::{
    fmt, fs, io,
    path::{Path, PathBuf},
};

use ignore::gitignore::{Gitignore, GitignoreBuilder};

use crate::utils::path as path_utils;

/// 规则文件名，落在数据目录下。
pub const FILTER_FILE_NAME: &str = "scan-filter.txt";

/// 预置规则：首次启动播种进文件，也是设置页「插入默认规则」的内容。
///
/// 准入策略是 default-allow，所以这份清单**不是「建议」，而是实际的安全网**：
/// 少了任何一组，扫系统盘或用户主目录就会把成千上万个程序文件收进库
/// （每个入库文件都要算 SHA，未知格式虽不再出缩略图，仍然要占记录与索引）。
///
/// 只排除「几乎必然不该进素材库」的东西；`*.sql`、`*.json`、`*.log` 之外
/// 的文本类一律放行，用户想拦再自己加。
pub const DEFAULT_RULES: &[&str] = &[
    "# 导入过滤规则：唯一准入控制（default-allow，命中即排除）",
    "# 语法同 .gitignore，相对每个扫描根各自生效；`/` 结尾只匹配目录",
    "# 目录命中后整棵子树跳过，`!` 救不回被排除目录里的文件（与 git 一致）",
    "",
    "# ── 开发与构建产物 ──",
    "node_modules/",
    ".git/",
    ".svn/",
    ".hg/",
    "__pycache__/",
    ".venv/",
    "venv/",
    ".tox/",
    ".idea/",
    ".vscode/",
    "target/",
    "dist/",
    "build/",
    "out/",
    ".next/",
    ".cache/",
    "",
    "# ── 系统与程序目录 ──",
    "Windows/",
    "Program Files/",
    "Program Files (x86)/",
    "ProgramData/",
    "AppData/",
    "$RECYCLE.BIN/",
    "System Volume Information/",
    "",
    "# ── 编译产物与二进制 ──",
    "*.exe",
    "*.dll",
    "*.sys",
    "*.msi",
    "*.msix",
    "*.cab",
    "*.pdb",
    "*.obj",
    "*.lib",
    "*.a",
    "*.so",
    "*.dylib",
    "*.class",
    "*.jar",
    "*.pyc",
    "*.pyo",
    "*.wasm",
    "",
    "# ── 日志与临时/库文件 ──",
    "*.log",
    "*.tmp",
    "*.part",
    "*.crdownload",
    "*.partial",
    "*.db",
    "*.db-wal",
    "*.db-shm",
    "*.sqlite",
    "*.sqlite3",
    "",
    "# ── 系统垃圾 ──",
    "Thumbs.db",
    "desktop.ini",
    ".DS_Store",
];

/// 迭代 34 的默认规则原文：只用于识别「文件还停在旧默认值上」。
///
/// 改成 default-allow 之后，旧默认值缺了系统目录与二进制噪音，相当于把
/// `.exe`/`.dll`/`Windows/` 全放进来。这里做一次**逐字比对**升级：
/// 内容与旧默认值完全一致才替换，用户改过一个字就一点不动 ——
/// 绝不能拿默认值覆盖用户的实际配置。
const LEGACY_DEFAULT_RULES_34: &[&str] = &[
    "# 每行一条，语法与 .gitignore 相同（相对每个扫描根生效）",
    "# `!` 取反救不回被排除目录里的文件；`/` 结尾只匹配目录",
    "node_modules/",
    ".git/",
    ".svn/",
    ".hg/",
    "__pycache__/",
    ".venv/",
    ".tox/",
    ".idea/",
    ".vscode/",
    "target/",
    "dist/",
    "build/",
    "*.tmp",
    "*.part",
    "*.crdownload",
    "Thumbs.db",
    "desktop.ini",
];

/// 校验时的一条错误。`line` 从 1 开始，前端直接标红对应行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilterRuleError {
    pub line: usize,
    pub message: String,
}

impl fmt::Display for FilterRuleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "第 {} 行: {}", self.line, self.message)
    }
}

/// 默认规则拼成文本（保留结尾换行，编辑器里游标落在新行）。
pub fn default_rules_text() -> String {
    let mut text = DEFAULT_RULES.join("\n");
    text.push('\n');
    text
}

/// 迭代 34 的默认规则文本，仅用于升级比对。
fn legacy_default_rules_text() -> String {
    let mut text = LEGACY_DEFAULT_RULES_34.join("\n");
    text.push('\n');
    text
}

/// 配置文件的读写入口。无状态，每次按需读盘，避免缓存失效问题。
#[derive(Debug, Clone)]
pub struct ScanFilter {
    file: PathBuf,
}

impl ScanFilter {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            file: data_dir.join(FILTER_FILE_NAME),
        }
    }

    pub fn path(&self) -> &Path {
        &self.file
    }

    /// 读规则文本。文件不存在时返回空串（等价于全放行）。
    ///
    /// 正常启动流程里 [`Self::ensure_defaults`] 已经播过种，「不存在」只会在
    /// 数据目录被手工清理后出现。
    pub fn read(&self) -> String {
        match fs::read_to_string(&self.file) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
            Err(error) => {
                tracing::warn!(path = %self.file.display(), %error, "读取导入过滤规则失败，按空规则处理");
                String::new()
            }
        }
    }

    /// 写规则文本。缺目录时先建，保证首次保存不失败。
    pub fn write(&self, content: &str) -> io::Result<()> {
        if let Some(parent) = self.file.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&self.file, content)
    }

    /// 首次启动播种默认规则；旧版默认值升级；其余情况一律不动。
    ///
    /// 三种情形：
    /// 1. 文件不存在 → 写默认规则（default-allow 下「没有规则」等于全放行，必须播种）；
    /// 2. 内容**逐字等于**迭代 34 的旧默认值 → 升级成新默认值（补上系统/二进制噪音）；
    /// 3. 其它（含用户清空后的空文件）→ 原样保留，返回 `false`。
    ///
    /// 空文件是「我就是要全收」的显式表达，绝不能被下次启动改回去。
    pub fn ensure_defaults(&self) -> io::Result<bool> {
        if !self.file.exists() {
            self.write(&default_rules_text())?;
            return Ok(true);
        }

        if self.read().trim() == legacy_default_rules_text().trim() {
            self.write(&default_rules_text())?;
            return Ok(true);
        }

        Ok(false)
    }

    /// 读盘并编译出本轮的匹配器。`roots` 是本次扫描/监控的根目录。
    pub fn compile(&self, roots: &[PathBuf]) -> CompiledFilter {
        CompiledFilter::compile(&self.read(), roots)
    }

    /// 只校验，不落盘。PUT 接口先校验再写，避免把坏规则写进文件。
    pub fn validate(content: &str) -> Vec<FilterRuleError> {
        let mut errors = Vec::new();
        let mut builder = GitignoreBuilder::new(std::env::temp_dir());
        // Windows 文件名本身大小写不敏感，规则也按不敏感匹配；失败不影响校验主流程。
        if cfg!(windows) {
            let _ = builder.case_insensitive(true);
        }
        for (index, raw) in content.lines().enumerate() {
            let line = raw.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Err(error) = builder.add_line(None, line) {
                errors.push(FilterRuleError {
                    line: index + 1,
                    message: error.to_string(),
                });
            }
        }
        errors
    }
}

/// 编译后的过滤器：每个根一个 `Gitignore`（规则相对根解释）。
#[derive(Debug, Clone, Default)]
pub struct CompiledFilter {
    /// 按根路径长度降序：嵌套根场景取最具体的那一个。
    matchers: Vec<(PathBuf, Gitignore)>,
}

impl CompiledFilter {
    /// 没有任何规则时返回空过滤器，`is_ignored` 恒为 false。
    pub fn empty() -> Self {
        Self::default()
    }

    /// 用规则文本 + 根目录列表编译。单行语法错误只告警，不阻断扫描。
    pub fn compile(content: &str, roots: &[PathBuf]) -> Self {
        let lines: Vec<&str> = content
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .collect();

        if lines.is_empty() || roots.is_empty() {
            return Self::empty();
        }

        let mut matchers = Vec::new();
        for root in roots {
            let root = clean_path(root);
            let mut builder = GitignoreBuilder::new(&root);
            // Windows 文件名大小写不敏感，规则随之不敏感，避免 `Node_Modules/` 漏判。
            if cfg!(windows) {
                if let Err(error) = builder.case_insensitive(true) {
                    tracing::warn!(root = %root.display(), %error, "过滤规则无法设为大小写不敏感，按区分大小写处理");
                }
            }
            let mut usable = false;
            for line in &lines {
                match builder.add_line(None, line) {
                    Ok(_) => usable = true,
                    Err(error) => {
                        tracing::warn!(rule = %line, %error, "导入过滤规则有语法错误，已跳过该行");
                    }
                }
            }
            if !usable {
                continue;
            }
            match builder.build() {
                Ok(matcher) => matchers.push((root, matcher)),
                Err(error) => {
                    tracing::warn!(root = %root.display(), %error, "导入过滤规则编译失败，该根不启用");
                }
            }
        }

        // 长根优先：`D:\media\sub` 比 `D:\media` 更具体。
        matchers.sort_by(|a, b| b.0.as_os_str().len().cmp(&a.0.as_os_str().len()));
        Self { matchers }
    }

    pub fn is_empty(&self) -> bool {
        self.matchers.is_empty()
    }

    /// 该路径是否被用户规则排除。`is_dir` 只有最后一段用得上。
    ///
    /// 判定顺序是「从根往下逐段」：某级目录一旦命中忽略，整棵子树就忽略，
    /// 因此 `!` 无法救回被排除目录里的文件（与 git 一致）。
    pub fn is_ignored(&self, path: &Path, is_dir: bool) -> bool {
        if self.matchers.is_empty() {
            return false;
        }

        let candidate = clean_path(path);
        let Some((root, matcher)) = self.matchers.iter().find(|(root, _)| {
            candidate.starts_with(root) && candidate != *root
        }) else {
            return false;
        };

        // 从根往下的每一级：中间层级一定是目录。
        let mut chain: Vec<&Path> = candidate
            .ancestors()
            .take_while(|node| *node != root.as_path() && node.starts_with(root))
            .collect();
        chain.reverse();

        for (index, node) in chain.iter().enumerate() {
            let node_is_dir = index + 1 != chain.len() || is_dir;
            if matcher.matched(node, node_is_dir).is_ignore() {
                return true;
            }
        }

        false
    }
}

/// 统一路径形态：去掉 Windows verbatim 前缀、盘符大写、分隔符统一。
///
/// 复用 [`path_utils::normalize_for_db`]，保证和入库路径、`watch_roots.path`
/// 是同一套表示，前缀比较不会因为 `\\?\` 或 `d:` / `D:` 而失配。
fn clean_path(path: &Path) -> PathBuf {
    PathBuf::from(path_utils::normalize_for_db(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roots(list: &[&str]) -> Vec<PathBuf> {
        list.iter().map(PathBuf::from).collect()
    }

    #[test]
    fn default_rules_text_ends_with_newline() {
        let text = default_rules_text();
        assert!(text.ends_with('\n'));
        assert!(text.contains("node_modules/"));
    }

    #[test]
    fn validate_reports_line_number_of_bad_pattern() {
        // 未闭合的 `{` 会让 glob 编译失败；`[` 之类是允许的（按字面量处理）。
        let errors = ScanFilter::validate("node_modules/\n*.tmp\n{a,b\n");
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].line, 3);
    }

    #[test]
    fn validate_skips_comments_and_blank_lines() {
        let errors = ScanFilter::validate("# 注释\n\n   \nnode_modules/\n");
        assert!(errors.is_empty());
    }

    #[test]
    fn empty_rules_never_ignore() {
        let filter = CompiledFilter::compile("", &roots(&["D:/lib"]));
        assert!(filter.is_empty());
        assert!(!filter.is_ignored(Path::new("D:/lib/node_modules/a.png"), false));
    }

    /// 目录级规则要整棵子树生效，并且不误伤同名前缀目录。
    #[test]
    fn directory_rule_covers_subtree_but_not_prefix_twins() {
        let filter = CompiledFilter::compile("node_modules/\n", &roots(&["D:/lib"]));
        assert!(filter.is_ignored(Path::new("D:/lib/node_modules/a.png"), false));
        assert!(filter.is_ignored(
            Path::new("D:/lib/pkg/node_modules/deep/b.png"),
            false
        ));
        assert!(filter.is_ignored(Path::new("D:/lib/node_modules"), true));
        // `node_modules_backup` 不等于 `node_modules`
        assert!(!filter.is_ignored(Path::new("D:/lib/node_modules_backup/a.png"), false));
    }

    /// git 语义：`!` 救不回被排除目录里的文件。
    #[test]
    fn negation_cannot_rescue_file_inside_ignored_dir() {
        let filter = CompiledFilter::compile(
            "node_modules/\n!node_modules/keep.png\n",
            &roots(&["D:/lib"]),
        );
        assert!(filter.is_ignored(Path::new("D:/lib/node_modules/keep.png"), false));
    }

    /// 取反对未被排除的路径仍然有效。
    #[test]
    fn negation_sibling_rule_still_works() {
        let filter = CompiledFilter::compile("*.log\n!keep.log\n", &roots(&["D:/lib"]));
        assert!(filter.is_ignored(Path::new("D:/lib/a.log"), false));
        assert!(!filter.is_ignored(Path::new("D:/lib/keep.log"), false));
    }

    /// 根锚定：`/build/` 只匹配根下的 build。
    #[test]
    fn anchored_rule_only_matches_at_root() {
        let filter = CompiledFilter::compile("/build/\n", &roots(&["D:/lib"]));
        assert!(filter.is_ignored(Path::new("D:/lib/build/a.png"), false));
        assert!(!filter.is_ignored(Path::new("D:/lib/pkg/build/a.png"), false));
    }

    /// 扫描根自身永远不被规则排除。
    #[test]
    fn scan_root_itself_is_exempt() {
        let filter = CompiledFilter::compile("*\n", &roots(&["D:/lib"]));
        assert!(!filter.is_ignored(Path::new("D:/lib"), true));
    }

    /// 规则的语义是相对每个根，不是绝对路径。
    #[test]
    fn same_rule_applies_relative_to_each_root() {
        let filter = CompiledFilter::compile("build/\n", &roots(&["D:/a", "D:/b"]));
        assert!(filter.is_ignored(Path::new("D:/a/build/x.png"), false));
        assert!(filter.is_ignored(Path::new("D:/b/build/x.png"), false));
        assert!(!filter.is_ignored(Path::new("D:/c/build/x.png"), false));
    }

    /// Windows 反斜杠与盘符大小写都要归一，否则前缀比较会失配。
    #[test]
    fn windows_separator_and_drive_case_are_normalized() {
        let filter = CompiledFilter::compile("build/\n", &roots(&["d:\\lib"]));
        assert!(filter.is_ignored(Path::new("D:\\lib\\build\\x.png"), false));
        assert!(filter.is_ignored(Path::new("D:/lib/build/x.png"), false));
    }

    /// 嵌套根取更具体的那个：外层的规则不该压到内层。
    #[test]
    fn nested_roots_pick_the_deepest() {
        let filter = CompiledFilter::compile("build/\n", &roots(&["D:/lib", "D:/lib/pkg"]));
        // 内层根下的 build 也应被拦（规则相对内层根）
        assert!(filter.is_ignored(Path::new("D:/lib/pkg/build/x.png"), false));
        // 外层根下仍然生效
        assert!(filter.is_ignored(Path::new("D:/lib/build/x.png"), false));
    }

    /// 未命中任何规则的路径返回 false。
    #[test]
    fn unrelated_path_is_not_ignored() {
        let filter = CompiledFilter::compile("node_modules/\n", &roots(&["D:/lib"]));
        assert!(!filter.is_ignored(Path::new("D:/lib/photo/a.png"), false));
    }

    /// 默认规则之外的格式必须放行 —— 这是 default-allow 的核心承诺。
    ///
    /// 回归锚点：`.sql` 曾被扩展名白名单静默挡掉，导入 8MB 的数据库脚本时
    /// 界面只显示「处理 0 个文件」，用户无法判断原因。
    #[test]
    fn default_rules_admit_sql_and_other_text_formats() {
        let filter = CompiledFilter::compile(&default_rules_text(), &roots(&["D:/lib"]));
        for path in [
            "D:/lib/geli_ronda_20241226.sql",
            "D:/lib/export.json",
            "D:/lib/config.yaml",
            "D:/lib/notes.md",
            "D:/lib/photo/a.png",
        ] {
            assert!(
                !filter.is_ignored(Path::new(path), false),
                "{path} 不该被默认规则排除"
            );
        }
    }

    /// 默认规则要挡住系统盘噪音，否则扫大目录会雪崩。
    #[test]
    fn default_rules_block_binary_and_system_noise() {
        let filter = CompiledFilter::compile(&default_rules_text(), &roots(&["D:/lib"]));
        for path in [
            "D:/lib/tool.exe",
            "D:/lib/core.dll",
            "D:/lib/app.log",
            "D:/lib/cache.db",
            "D:/lib/Windows/System32/kernel32.dll",
            "D:/lib/node_modules/pkg/index.js",
        ] {
            assert!(
                filter.is_ignored(Path::new(path), false),
                "{path} 应被默认规则排除"
            );
        }
    }

    /// 播种只在文件缺失时发生；空文件是用户主动清空的结果，不能被覆盖。
    #[test]
    fn ensure_defaults_seeds_once_without_overwriting_empty_file() {
        let dir = tempfile::tempdir().unwrap();
        let filter = ScanFilter::new(dir.path());

        assert!(filter.ensure_defaults().unwrap(), "文件缺失时应播种");
        assert!(filter.read().contains("node_modules/"));
        assert!(!filter.ensure_defaults().unwrap(), "已存在时不应重复写");

        // 用户清空后保持空，下次启动不再回填。
        filter.write("").unwrap();
        assert!(!filter.ensure_defaults().unwrap());
        assert_eq!(filter.read(), "");
    }

    /// 升级路径：旧默认值升级，用户改过的不动。
    #[test]
    fn ensure_defaults_upgrades_untouched_legacy_rules_only() {
        let dir = tempfile::tempdir().unwrap();
        let filter = ScanFilter::new(dir.path());

        filter.write(&legacy_default_rules_text()).unwrap();
        assert!(filter.ensure_defaults().unwrap(), "旧默认值应升级");
        let upgraded = filter.read();
        assert!(upgraded.contains("*.exe"), "升级后应包含二进制噪音规则");
        assert!(upgraded.contains("Windows/"));

        // 用户改过的内容（哪怕只多一行）保持原样，不能被默认值覆盖。
        filter.write("node_modules/\nmy-private/\n").unwrap();
        assert!(!filter.ensure_defaults().unwrap());
        assert_eq!(filter.read(), "node_modules/\nmy-private/\n");
    }
}
