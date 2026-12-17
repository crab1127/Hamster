//! 内置 Resolver 适配器。

pub mod direct;
pub mod gallery;
pub mod ytdlp;

pub use direct::DirectResolver;
pub use gallery::GalleryResolver;
pub use ytdlp::YtdlpResolver;
