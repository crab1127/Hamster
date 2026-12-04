//! 服务端与客户端共享的 HTTP 契约：路径常量 + DTO。
//!
//! 业务逻辑只存在于服务端，这里只放“线上传输长什么样”的定义。
//! 字段一律 `snake_case`，时间一律 RFC3339 字符串，数值对齐 SQLite 的 `i32/i64`。

mod asset;
mod collection;
mod common;
mod error;
mod model;
mod paths;
mod scan;
mod search;
mod tag;
mod virtual_folder;
mod watch;

pub use asset::*;
pub use collection::*;
pub use common::*;
pub use error::*;
pub use model::*;
pub use paths::*;
pub use scan::*;
pub use search::*;
pub use tag::*;
pub use virtual_folder::*;
pub use watch::*;
