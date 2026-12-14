//! 应用偏好设置契约：跨库共享的扁平 KV（存于全局库 `app_settings`）。
//!
//! 与 models / tools 的 preferences 不同，这里收的是「散落各处、此前硬编码或只存在
//! localStorage」的界面与行为偏好（默认视图、采集画质、后台任务开关等）。服务端集中
//! 校验 key 与值，防止脏值写入；未设置的 key 回落到服务端定义的默认值。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// `GET /api/settings` 的响应：key → 字符串值。
///
/// 值统一用字符串承载（`app_settings.value` 就是 TEXT），布尔/数字由前端按 key 解释。
/// 返回的是「默认值 + 用户覆盖」的合并结果，前端不必内置默认值。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AppSettingsDTO {
    pub values: HashMap<String, String>,
}

/// `PATCH /api/settings` 的请求体：只提交要改的 key。
///
/// 未知 key 整批拒绝（400 `INVALID_SETTING`），不会出现「写进去了但没人读」的脏设置。
/// 传空串表示恢复默认（服务端删除该 key 的记录）。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct UpdateSettingsRequest {
    pub values: HashMap<String, String>,
}
