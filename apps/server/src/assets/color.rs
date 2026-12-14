//! 主色与调色板提取。
//!
//! 做法是“先采样、再量化”：
//! 1. 缩到 64×64 再统计——4K 图逐像素会让单任务从 50ms 变 3s；
//! 2. 每通道取高 4 bit 作为桶 key（共 4096 个桶），桶内累计 RGB 和与像素数；
//! 3. 取计数最高的桶，用桶内均值作为主色，避免量化误差把纯红算成 `#f00000`；
//! 4. 前 5 个桶按计数排序去重后作为调色板。
//!
//! 输出统一小写 `#rrggbb`：搜索按前缀匹配，大小写混用会漏。

use std::{collections::HashMap, path::Path};

use anyhow::Context;
use image::{imageops::FilterType, DynamicImage, GenericImageView};

/// 采样边长。64×64 = 4096 个像素，足够稳定又几乎不耗时。
const SAMPLE_EDGE: u32 = 64;
/// 调色板最多几色。
const PALETTE_SIZE: usize = 5;
/// 低于该 alpha 的像素视为“看不见”，不参与颜色统计。
const MIN_ALPHA: u8 = 8;

/// 参与颜色提取的扩展名。视频/音频一律跳过，不靠解码失败来兜底。
/// 抽色需要 `image` 能直接打开的位图；AVIF/HEIC/SVG 走缩略图回落，不在此列。
pub const SUPPORTED_EXTENSIONS: [&str; 9] =
    ["jpg", "jpeg", "png", "webp", "bmp", "gif", "tif", "tiff", "ico"];

/// 生成 SQL 的 `IN ('jpg','jpeg',...)` 片段。
///
/// 取值全部来自上面的常量，不含用户输入，因此可以安全拼进 SQL。
pub fn extension_sql_list() -> String {
    SUPPORTED_EXTENSIONS
        .iter()
        .map(|extension| format!("'{extension}'"))
        .collect::<Vec<_>>()
        .join(", ")
}

pub fn is_supported_extension(extension: Option<&str>) -> bool {
    let extension = extension.unwrap_or("").to_ascii_lowercase();
    SUPPORTED_EXTENSIONS.contains(&extension.as_str())
}

#[derive(Debug, Default, Clone, Copy)]
struct Bucket {
    red: u64,
    green: u64,
    blue: u64,
    count: u64,
}

impl Bucket {
    fn add(&mut self, red: u8, green: u8, blue: u8) {
        self.red += u64::from(red);
        self.green += u64::from(green);
        self.blue += u64::from(blue);
        self.count += 1;
    }

    /// 桶内均值。`count` 恒大于 0（只有加过像素的桶才会被放进 map）。
    fn mean_hex(self) -> String {
        let count = self.count.max(1);
        let channel = |sum: u64| ((sum + count / 2) / count).min(255) as u8;
        format!(
            "#{:02x}{:02x}{:02x}",
            channel(self.red),
            channel(self.green),
            channel(self.blue)
        )
    }
}

/// 解码 + 统计。文件读不了 / 格式不支持才会 `Err`。
///
/// 调用方应放在 `spawn_blocking` 里：解码是同步 CPU 活。
pub fn extract_colors(path: &Path) -> anyhow::Result<(String, Vec<String>)> {
    let image = image::open(path).with_context(|| format!("解码图片失败: {}", path.display()))?;
    Ok(extract_colors_from(&image))
}

/// 纯计算版本，单测直接喂内存图，不落磁盘。
pub fn extract_colors_from(image: &DynamicImage) -> (String, Vec<String>) {
    let (width, height) = image.dimensions();
    if width == 0 || height == 0 {
        return fallback();
    }

    // resize_exact 而不是 resize：图片尺寸不影响统计，固定采样量更可预测。
    let sample = image
        .resize_exact(SAMPLE_EDGE, SAMPLE_EDGE, FilterType::Triangle)
        .to_rgba8();

    let mut buckets: HashMap<(u8, u8, u8), Bucket> = HashMap::new();
    let mut has_opaque = false;
    for pixel in sample.pixels() {
        let [red, green, blue, alpha] = pixel.0;
        if alpha < MIN_ALPHA {
            continue;
        }
        has_opaque = true;
        accumulate(&mut buckets, red, green, blue);
    }

    // 全透明图（如带 alpha 的占位图）不能返回空：忽略 alpha 再统计一次。
    if !has_opaque {
        for pixel in sample.pixels() {
            let [red, green, blue, _] = pixel.0;
            accumulate(&mut buckets, red, green, blue);
        }
    }

    if buckets.is_empty() {
        return fallback();
    }

    let mut ranked: Vec<((u8, u8, u8), Bucket)> = buckets.into_iter().collect();
    // 计数相同时按桶 key 排序，保证同图多次提取结果一致。
    ranked.sort_by(|left, right| {
        right
            .1
            .count
            .cmp(&left.1.count)
            .then_with(|| left.0.cmp(&right.0))
    });

    let mut palette: Vec<String> = Vec::with_capacity(PALETTE_SIZE);
    for (_, bucket) in ranked.iter().take(PALETTE_SIZE) {
        let hex = bucket.mean_hex();
        if !palette.contains(&hex) {
            palette.push(hex);
        }
    }

    match palette.first() {
        Some(dominant) => (dominant.clone(), palette),
        None => fallback(),
    }
}

fn accumulate(buckets: &mut HashMap<(u8, u8, u8), Bucket>, red: u8, green: u8, blue: u8) {
    // 高 4 bit 量化：16 级/通道，既能合并噪点，又不会把两种主色混在一起。
    let key = (red >> 4, green >> 4, blue >> 4);
    buckets.entry(key).or_default().add(red, green, blue);
}

fn fallback() -> (String, Vec<String>) {
    let black = "#000000".to_string();
    (black.clone(), vec![black])
}

#[cfg(test)]
mod tests {
    use image::{DynamicImage, Rgba, RgbaImage};

    use super::*;

    fn solid(width: u32, height: u32, rgba: [u8; 4]) -> DynamicImage {
        DynamicImage::ImageRgba8(RgbaImage::from_pixel(width, height, Rgba(rgba)))
    }

    #[test]
    fn solid_red_is_exact() {
        let (dominant, palette) = extract_colors_from(&solid(64, 64, [255, 0, 0, 255]));
        assert_eq!(dominant, "#ff0000");
        assert_eq!(palette, vec!["#ff0000"]);
    }

    #[test]
    fn dominant_wins_and_palette_keeps_minor_color() {
        let mut image = RgbaImage::from_pixel(64, 64, Rgba([255, 255, 255, 255]));
        for x in 0..4 {
            for y in 0..4 {
                image.put_pixel(x, y, Rgba([0, 0, 255, 255]));
            }
        }

        let (dominant, palette) = extract_colors_from(&DynamicImage::ImageRgba8(image));
        assert_eq!(dominant, "#ffffff");
        assert!(
            palette.contains(&"#0000ff".to_string()),
            "调色板应含蓝色: {palette:?}"
        );
        assert_eq!(palette[0], dominant, "调色板首位必须是主色");
    }

    #[test]
    fn single_pixel_image_works() {
        let (dominant, palette) = extract_colors_from(&solid(1, 1, [18, 52, 86, 255]));
        assert_eq!(dominant, "#123456");
        assert_eq!(palette.len(), 1);
    }

    #[test]
    fn fully_transparent_image_uses_rgb_channels() {
        let (dominant, palette) = extract_colors_from(&solid(32, 32, [0, 128, 0, 0]));
        assert_eq!(dominant, "#008000", "全透明也不能返回空");
        assert!(!palette.is_empty());
    }

    #[test]
    fn palette_is_capped_and_deduplicated() {
        let mut image = RgbaImage::new(64, 64);
        // 8 种明显不同的颜色，各占 1/8 面积。
        let colors = [
            [0, 0, 0, 255],
            [32, 0, 0, 255],
            [0, 32, 0, 255],
            [0, 0, 32, 255],
            [32, 32, 0, 255],
            [32, 0, 32, 255],
            [0, 32, 32, 255],
            [255, 255, 255, 255],
        ];
        for (index, color) in colors.iter().enumerate() {
            for x in 0..64 {
                for y in 0..64 {
                    if (y % 8) as usize == index {
                        image.put_pixel(x, y, Rgba(*color));
                    }
                }
            }
        }

        let (_, palette) = extract_colors_from(&DynamicImage::ImageRgba8(image));
        assert_eq!(palette.len(), PALETTE_SIZE, "调色板最多 5 色");
        let unique: std::collections::HashSet<_> = palette.iter().collect();
        assert_eq!(unique.len(), palette.len(), "调色板不能有重复色");
    }

    #[test]
    fn extension_list_and_sql_agree() {
        assert!(is_supported_extension(Some("PNG")));
        assert!(!is_supported_extension(Some("mp4")));
        assert!(!is_supported_extension(None));

        let sql = extension_sql_list();
        for extension in SUPPORTED_EXTENSIONS {
            assert!(
                sql.contains(&format!("'{extension}'")),
                "SQL 缺少 {extension}"
            );
        }
    }
}
