//! 服务端与客户端共享的 HTTP 契约：路径常量 + DTO。
//!
//! 业务逻辑只存在于服务端，这里只放“线上传输长什么样”的定义。
//! 字段一律 `snake_case`，时间一律 RFC3339 字符串，数值对齐 SQLite 的 `i32/i64`。

mod asset;
mod board;
mod collect;
mod common;
mod error;
mod import;
mod library;
mod model;
mod notifications;
mod paths;
mod scan;
mod search;
mod settings;
mod subtitle;
mod tag;
mod tasks;
mod tool;
mod virtual_folder;
mod watch;

pub use asset::*;
pub use board::*;
pub use collect::*;
pub use common::*;
pub use error::*;
pub use import::*;
pub use library::*;
pub use model::*;
pub use notifications::*;
pub use paths::*;
pub use scan::*;
pub use search::*;
pub use settings::*;
pub use subtitle::*;
pub use tag::*;
pub use tasks::*;
pub use tool::*;
pub use virtual_folder::*;
pub use watch::*;
