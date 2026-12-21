//! `.torrent` 解析（bencode，纯函数）与文件列表提取。
//!
//! 只解析下载所需的最小信息：种子名称与文件列表（aria2 `--select-file` 按 1 起的文件序号选）。
//! 不校验 info-hash，也不挑 tracker——交种任务时 aria2 会照着 `.torrent` 里的 tracker 走。

use std::collections::BTreeMap;

use hdm_api_contract::{TorrentContent, TorrentFileDTO};

/// 上传种子上限：一般种子几十 KB，10 MiB 足够兜住异常输入。
pub const MAX_TORRENT_BYTES: usize = 10 * 1024 * 1024;
/// 文件数上限：防止巨型种子把预览与选择接口打爆。
pub const MAX_TORRENT_FILES: usize = 5000;
/// 种子暂存有效期（秒）。
pub const TORRENT_STAGE_TTL_SECS: i64 = 30 * 60;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TorrentFile {
    /// 1 起的序号，与 aria2 `--select-file` 一致。
    pub index: u32,
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TorrentMeta {
    pub name: String,
    pub total_size: u64,
    pub files: Vec<TorrentFile>,
}

impl TorrentMeta {
    /// 选中文件的总字节；空选择 = 全部。
    pub fn selected_total(&self, selected: &[u32]) -> u64 {
        if selected.is_empty() {
            return self.total_size;
        }
        self.files
            .iter()
            .filter(|file| selected.contains(&file.index))
            .map(|file| file.size)
            .sum()
    }
}

/// 解析种子字节 → 元信息。失败给一句可展示的中文原因。
pub fn parse(bytes: &[u8]) -> Result<TorrentMeta, String> {
    if bytes.is_empty() {
        return Err("种子文件为空".to_string());
    }
    if bytes.len() > MAX_TORRENT_BYTES {
        return Err("种子文件过大（上限 10 MB）".to_string());
    }
    let root = Parser::new(bytes)
        .parse_value(0)
        .map_err(|reason| format!("不是有效的种子文件（{reason}）"))?;
    let Bencode::Dict(root) = root else {
        return Err("不是有效的种子文件（顶层不是字典）".to_string());
    };
    let info = match root.get(b"info".as_slice()) {
        Some(Bencode::Dict(info)) => info,
        _ => return Err("不是有效的种子文件（缺少 info）".to_string()),
    };

    let name = info
        .get(b"name.utf-8".as_slice())
        .or_else(|| info.get(b"name".as_slice()))
        .and_then(bytes_text)
        .unwrap_or_default();
    let name = normalize_name(&name);

    let single_len = info.get(b"length".as_slice()).and_then(as_u64);
    if let Some(size) = single_len {
        let path = name.clone();
        return Ok(TorrentMeta {
            name,
            total_size: size,
            files: vec![TorrentFile {
                index: 1,
                path,
                size,
            }],
        });
    }

    let Some(Bencode::List(entries)) = info.get(b"files".as_slice()) else {
        return Err("种子文件里既没有 length 也没有 files".to_string());
    };
    if entries.len() > MAX_TORRENT_FILES {
        return Err(format!("种子内文件过多（超过 {MAX_TORRENT_FILES} 个）"));
    }

    let mut files = Vec::with_capacity(entries.len());
    let mut total: u64 = 0;
    for (position, entry) in entries.iter().enumerate() {
        let Bencode::Dict(file) = entry else {
            return Err("种子的 files 项格式不对".to_string());
        };
        let size = file
            .get(b"length".as_slice())
            .and_then(as_u64)
            .ok_or_else(|| "种子文件缺少 length".to_string())?;
        let path_value = file
            .get(b"path.utf-8".as_slice())
            .or_else(|| file.get(b"path".as_slice()));
        let Some(Bencode::List(parts)) = path_value else {
            return Err("种子文件缺少 path".to_string());
        };
        if parts.is_empty() {
            return Err("种子文件路径为空".to_string());
        }
        let mut components = Vec::with_capacity(parts.len());
        for part in parts {
            let text = bytes_text(part).ok_or_else(|| "种子文件路径无法解码".to_string())?;
            if text.is_empty()
                || text == "."
                || text == ".."
                || text.contains('/')
                || text.contains('\\')
                || text.chars().any(char::is_control)
            {
                return Err("种子包含非法文件路径".to_string());
            }
            components.push(text);
        }
        total = total
            .checked_add(size)
            .ok_or_else(|| "种子文件总大小溢出".to_string())?;
        files.push(TorrentFile {
            index: position as u32 + 1,
            path: components.join("/"),
            size,
        });
    }
    if files.is_empty() {
        return Err("种子内没有任何文件".to_string());
    }

    Ok(TorrentMeta {
        name,
        total_size: total,
        files,
    })
}

/// 转成契约结构。`token` / `expires_at` 由暂存层给。
pub fn to_content(meta: &TorrentMeta, token: String, expires_at: String) -> TorrentContent {
    TorrentContent {
        token,
        name: meta.name.clone(),
        total_size: meta.total_size,
        files: meta
            .files
            .iter()
            .map(|file| TorrentFileDTO {
                index: file.index,
                path: file.path.clone(),
                size: file.size,
            })
            .collect(),
        expires_at,
    }
}

/// 校验并归一化调用方选中的文件序号；重复序号去重并排序。空 = 全部。
pub fn normalize_selection(
    meta: &TorrentMeta,
    selected: Option<&[u32]>,
) -> Result<Vec<u32>, String> {
    let Some(raw) = selected else {
        return Ok(Vec::new());
    };
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    let mut picked: Vec<u32> = raw.to_vec();
    picked.sort_unstable();
    picked.dedup();
    let max = meta.files.len() as u32;
    if let Some(bad) = picked.iter().find(|index| **index == 0 || **index > max) {
        return Err(format!("选中的文件序号 {bad} 超出范围（1-{max}）"));
    }
    Ok(picked)
}

fn normalize_name(raw: &str) -> String {
    let trimmed = raw.trim();
    let sanitized = download::sanitize_filename(trimmed);
    if sanitized.is_empty() || sanitized == "_" || sanitized == "." {
        "未命名种子".to_string()
    } else {
        sanitized.chars().take(200).collect()
    }
}

fn bytes_text(value: &Bencode) -> Option<String> {
    match value {
        Bencode::Bytes(bytes) => Some(String::from_utf8_lossy(bytes).into_owned()),
        _ => None,
    }
}

fn as_u64(value: &Bencode) -> Option<u64> {
    match value {
        Bencode::Int(number) if *number >= 0 => Some(*number as u64),
        _ => None,
    }
}

// ============ bencode ============

#[derive(Debug, Clone)]
enum Bencode {
    Int(i64),
    Bytes(Vec<u8>),
    List(Vec<Bencode>),
    Dict(BTreeMap<Vec<u8>, Bencode>),
}

struct Parser<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn peek(&self) -> Option<u8> {
        self.data.get(self.pos).copied()
    }

    fn parse_value(&mut self, depth: usize) -> Result<Bencode, String> {
        if depth > 32 {
            return Err("嵌套过深".to_string());
        }
        match self.peek().ok_or_else(|| "意外结束".to_string())? {
            b'i' => self.parse_int(),
            b'l' => self.parse_list(depth),
            b'd' => self.parse_dict(depth),
            b'0'..=b'9' => self.parse_bytes().map(Bencode::Bytes),
            other => Err(format!("未知标记字节 {other}")),
        }
    }

    fn parse_int(&mut self) -> Result<Bencode, String> {
        self.pos += 1; // 'i'
        let start = self.pos;
        let end = self.data[start..]
            .iter()
            .position(|byte| *byte == b'e')
            .map(|offset| start + offset)
            .ok_or_else(|| "整数没有终止符".to_string())?;
        let text =
            std::str::from_utf8(&self.data[start..end]).map_err(|_| "整数非法".to_string())?;
        let value: i64 = text.parse().map_err(|_| "整数非法".to_string())?;
        self.pos = end + 1;
        Ok(Bencode::Int(value))
    }

    fn parse_bytes(&mut self) -> Result<Vec<u8>, String> {
        let start = self.pos;
        let colon = self.data[start..]
            .iter()
            .position(|byte| *byte == b':')
            .map(|offset| start + offset)
            .ok_or_else(|| "字符串缺少长度".to_string())?;
        let length_text = std::str::from_utf8(&self.data[start..colon])
            .map_err(|_| "字符串长度非法".to_string())?;
        let length: usize = length_text
            .parse()
            .map_err(|_| "字符串长度非法".to_string())?;
        let body_start = colon + 1;
        let body_end = body_start
            .checked_add(length)
            .filter(|end| *end <= self.data.len())
            .ok_or_else(|| "字符串越界".to_string())?;
        self.pos = body_end;
        Ok(self.data[body_start..body_end].to_vec())
    }

    fn parse_list(&mut self, depth: usize) -> Result<Bencode, String> {
        self.pos += 1; // 'l'
        let mut items = Vec::new();
        loop {
            match self.peek() {
                Some(b'e') => {
                    self.pos += 1;
                    return Ok(Bencode::List(items));
                }
                Some(_) => items.push(self.parse_value(depth + 1)?),
                None => return Err("列表没有终止符".to_string()),
            }
        }
    }

    fn parse_dict(&mut self, depth: usize) -> Result<Bencode, String> {
        self.pos += 1; // 'd'
        let mut map = BTreeMap::new();
        loop {
            match self.peek() {
                Some(b'e') => {
                    self.pos += 1;
                    return Ok(Bencode::Dict(map));
                }
                Some(byte) if byte.is_ascii_digit() => {
                    let key = self.parse_bytes()?;
                    let value = self.parse_value(depth + 1)?;
                    map.insert(key, value);
                }
                Some(_) => return Err("字典键不是字符串".to_string()),
                None => return Err("字典没有终止符".to_string()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_single_file_torrent() {
        // d 4:info d 6:length i1024e 4:name 8:clip.mp4 e e
        let raw = b"d4:infod6:lengthi1024e4:name8:clip.mp4ee";
        let meta = parse(raw).unwrap();
        assert_eq!(meta.name, "clip.mp4");
        assert_eq!(meta.total_size, 1024);
        assert_eq!(meta.files.len(), 1);
        assert_eq!(meta.files[0].index, 1);
        assert_eq!(meta.files[0].path, "clip.mp4");
        assert_eq!(meta.files[0].size, 1024);
    }

    #[test]
    fn parses_multi_file_torrent_in_order() {
        // files = [ {length:100, path:["a","1.jpg"]}, {length:200, path:["b.jpg"]} ]
        let raw = b"d4:infod5:filesld6:lengthi100e4:pathl1:a5:1.jpgeed6:lengthi200e4:pathl5:b.jpgeee4:name4:packee";
        let meta = parse(raw).unwrap();
        assert_eq!(meta.name, "pack");
        assert_eq!(meta.total_size, 300);
        assert_eq!(meta.files.len(), 2);
        assert_eq!(meta.files[0].path, "a/1.jpg");
        assert_eq!(meta.files[0].index, 1);
        assert_eq!(meta.files[1].path, "b.jpg");
        assert_eq!(meta.files[1].index, 2);
        assert_eq!(meta.selected_total(&[2]), 200);
        assert_eq!(meta.selected_total(&[]), 300);
    }

    #[test]
    fn rejects_invalid_or_unsafe_torrents() {
        assert!(parse(b"").is_err());
        assert!(parse(b"not bencode").is_err());
        assert!(
            parse(b"d4:infod5:fileslee").is_err(),
            "空的 files 列表应被拒绝"
        );
        // path 含 ..（entry: d 6:length i1e 4:path l 2:.. 2:ok e e；files l ... e；info d ... e）
        let raw = b"d4:infod5:filesld6:lengthi1e4:pathl2:..2:okeee4:name1:xee";
        assert!(parse(raw).is_err());
    }

    #[test]
    fn selection_must_be_in_range() {
        let raw =
            b"d4:infod5:filesld6:lengthi100e4:pathl1:aeed6:lengthi200e4:pathl1:beee4:name1:xee";
        let meta = parse(raw).unwrap();
        assert_eq!(
            normalize_selection(&meta, Some(&[2, 1, 2])).unwrap(),
            vec![1, 2]
        );
        assert!(normalize_selection(&meta, Some(&[3])).is_err());
        assert!(normalize_selection(&meta, Some(&[0])).is_err());
        assert!(normalize_selection(&meta, None).unwrap().is_empty());
    }
}
