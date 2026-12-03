//! 文件哈希。
//!
//! - [`fast_hash`]：扫描期用。≤2MB 全读，>2MB 读头尾各 1MB，并混入文件长度，
//!   目的是用极小 IO 换到“几乎不会碰撞”的判重能力。
//! - [`full_hash`]：后台任务用。64KB 分块流式读，用来确认 fast_hash 命中的两条记录
//!   是否真的完全相同。
//!
//! 两者都是**同步阻塞**函数：调用方必须放在 `spawn_blocking` 里，别在 async 上下文直接读大文件。

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use anyhow::Context;

/// 小于等于该大小直接全量读取。
const FULL_READ_LIMIT: u64 = 2 * 1024 * 1024;
/// 头/尾各读 1MB。
const EDGE_CHUNK: u64 = 1024 * 1024;
/// full_hash 的读块大小。
const STREAM_CHUNK: usize = 64 * 1024;

/// 快速哈希：长度 + 头 1MB + 尾 1MB（小文件则全量）。
pub fn fast_hash(path: &Path) -> anyhow::Result<String> {
    let mut file = File::open(path).with_context(|| format!("打开文件失败: {}", path.display()))?;
    let len = file
        .metadata()
        .with_context(|| format!("读取文件元数据失败: {}", path.display()))?
        .len();

    let mut hasher = blake3::Hasher::new();
    // 混入长度，避免“头尾相同但长度不同”的文件被判为同一份。
    hasher.update(&len.to_le_bytes());

    if len <= FULL_READ_LIMIT {
        let mut buffer = Vec::with_capacity(len as usize);
        file.read_to_end(&mut buffer)
            .with_context(|| format!("读取文件失败: {}", path.display()))?;
        hasher.update(&buffer);
    } else {
        let mut head = vec![0u8; EDGE_CHUNK as usize];
        file.read_exact(&mut head)
            .with_context(|| format!("读取文件头失败: {}", path.display()))?;
        hasher.update(&head);

        file.seek(SeekFrom::End(-(EDGE_CHUNK as i64)))
            .with_context(|| format!("定位文件尾失败: {}", path.display()))?;
        let mut tail = vec![0u8; EDGE_CHUNK as usize];
        file.read_exact(&mut tail)
            .with_context(|| format!("读取文件尾失败: {}", path.display()))?;
        hasher.update(&tail);
    }

    Ok(hasher.finalize().to_hex().to_string())
}

/// 完整哈希：整个文件的 BLAKE3，小写 hex。
pub fn full_hash(path: &Path) -> anyhow::Result<String> {
    let mut file = File::open(path).with_context(|| format!("打开文件失败: {}", path.display()))?;
    let mut hasher = blake3::Hasher::new();
    let mut buffer = vec![0u8; STREAM_CHUNK];

    loop {
        let read = file
            .read(&mut buffer)
            .with_context(|| format!("读取文件失败: {}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }

    Ok(hasher.finalize().to_hex().to_string())
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn write_file(dir: &Path, name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn hash_is_stable_for_same_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_file(dir.path(), "a.bin", b"hello mediaforge");
        let first = fast_hash(&path).unwrap();
        let second = fast_hash(&path).unwrap();
        assert_eq!(first, second);
        assert_eq!(first.len(), 64);
        assert_eq!(full_hash(&path).unwrap(), full_hash(&path).unwrap());
    }

    #[test]
    fn empty_file_hashes_without_panic() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_file(dir.path(), "empty.bin", b"");
        let fast = fast_hash(&path).unwrap();
        let full = full_hash(&path).unwrap();
        // BLAKE3 空串的已知值。
        assert_eq!(
            full,
            "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262"
        );
        assert_ne!(fast, full, "fast_hash 混入了长度，不等同于纯内容哈希");
    }

    #[test]
    fn size_boundary_changes_hash() {
        let dir = tempfile::tempdir().unwrap();
        let at_limit = vec![7u8; FULL_READ_LIMIT as usize];
        let over_limit = vec![7u8; FULL_READ_LIMIT as usize + 1];

        let a = write_file(dir.path(), "limit.bin", &at_limit);
        let b = write_file(dir.path(), "over.bin", &over_limit);

        assert_ne!(fast_hash(&a).unwrap(), fast_hash(&b).unwrap());
    }

    #[test]
    fn middle_change_only_affects_full_hash() {
        let dir = tempfile::tempdir().unwrap();
        let mut left = vec![1u8; 3 * 1024 * 1024];
        let mut right = left.clone();
        // 中间位置（既不在头 1MB 也不在尾 1MB 内）改一个字节。
        let middle = left.len() / 2;
        left[middle] = 2;
        right[middle] = 3;
        let a = write_file(dir.path(), "left.bin", &left);
        let b = write_file(dir.path(), "right.bin", &right);

        // fast_hash 只读头尾，本来就看不到中间差异——这正是需要 full_hash 的原因。
        assert_eq!(fast_hash(&a).unwrap(), fast_hash(&b).unwrap());
        assert_ne!(full_hash(&a).unwrap(), full_hash(&b).unwrap());
    }

    #[test]
    fn head_or_tail_change_is_detected_by_fast_hash() {
        let dir = tempfile::tempdir().unwrap();
        let left = vec![1u8; 3 * 1024 * 1024];
        let mut right = left.clone();
        right[10] = 9;

        let a = write_file(dir.path(), "head_a.bin", &left);
        let b = write_file(dir.path(), "head_b.bin", &right);
        assert_ne!(fast_hash(&a).unwrap(), fast_hash(&b).unwrap());

        let mut tail_changed = left.clone();
        let last = tail_changed.len() - 1;
        tail_changed[last] = 7;
        let c = write_file(dir.path(), "tail_c.bin", &tail_changed);
        assert_ne!(fast_hash(&a).unwrap(), fast_hash(&c).unwrap());
    }

    #[test]
    fn missing_file_returns_error() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nope.bin");
        assert!(fast_hash(&missing).is_err());
        assert!(full_hash(&missing).is_err());
    }

    #[test]
    fn full_hash_matches_reference_blake3() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ref.bin");
        let mut file = File::create(&path).unwrap();
        file.write_all(b"abc").unwrap();
        drop(file);

        assert_eq!(
            full_hash(&path).unwrap(),
            blake3::hash(b"abc").to_hex().to_string()
        );
    }
}
