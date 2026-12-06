//! 素材管理域：扫描、监控、哈希、缩略图、任务队列、颜色、查询、标签、搜索与智能集合。

pub mod analysis;
pub mod asr;
pub mod batch;
pub mod collect;
pub mod collection;
pub mod color;
pub mod content;
pub mod db;
pub mod dto;
pub mod duplicate;
pub mod embed;
pub mod events;
pub mod hash;
pub mod import;
pub mod models;
pub mod probe;
pub mod routes;
pub mod scanner;
pub mod search;
pub mod subtitle;
pub mod tags;
pub mod text_embed;
pub mod thumbnail;
pub mod trash;
pub mod virtual_folder;
pub mod watcher;
