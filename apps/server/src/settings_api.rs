//! 应用偏好设置（跨库共享的扁平 KV，落在全局库 `app_settings`）。
//!
//! 这里收的是「散落各处、此前硬编码或只存在 localStorage」的界面与行为偏好。
//! 设计要点：
//! - **集中注册**：所有可写 key 与默认值写死在 [`DEFINITIONS`] 里，未知 key 一律拒绝，
//!   避免「写进去了但没人读」的脏设置，也保证默认值只有一处权威来源。
//! - **类型化校验**：每个 key 带 [`SettingKind`]，PATCH 时逐项校验，任一项非法则整批不写。
//! - **恢复默认**：传空串（或等于默认值）即删除该 key 的覆盖行，读时回落默认值。
//!
//! 刻意**不**纳入 `collect.default_library_id`：那个 key 有 [`crate::library_ctx`] 的三态
//! 缓存（Unknown ≠ Configured(None)）与专用写入口 `POST /api/libraries/{id}/default`，
//! 通用接口绕过缓存会造成「默认库缓存与实际值脱节」。它继续由库管理接口独占。

use std::collections::HashMap;

use axum::{extract::State, routing::get, Json, Router};
use hdm_api_contract::{AppSettingsDTO, UpdateSettingsRequest, SETTINGS_PATH};
use sqlx::Row;

use crate::{error::ApiError, utils::now_rfc3339, AppState};

/// 值的类型约束。字符串在传输层统一承载，校验在这里做，防止脏值落到 KV。
#[derive(Debug, Clone, Copy)]
enum SettingKind {
    /// "true" / "false"。
    Bool,
    /// 只能取列出的枚举值之一。
    OneOf(&'static [&'static str]),
    /// 无符号整数，闭区间 [min, max]。
    UInt { min: u32, max: u32 },
}

impl SettingKind {
    fn validate(self, value: &str) -> bool {
        match self {
            Self::Bool => value == "true" || value == "false",
            Self::OneOf(allowed) => allowed.contains(&value),
            Self::UInt { min, max } => value
                .parse::<u32>()
                .map(|number| (min..=max).contains(&number))
                .unwrap_or(false),
        }
    }
}

/// 一个已知设置项的定义：key、默认值、值类型。
#[derive(Debug, Clone, Copy)]
struct SettingDef {
    key: &'static str,
    default_value: &'static str,
    kind: SettingKind,
}

/// 默认排序用「字段:方向」复合值，与前端 `SORT_OPTIONS` 的 value 一一对应：
/// 用户选的是预设（最近导入 / 最早导入 / 名称 A→Z …），不是裸字段。
const SORT_PRESETS: &[&str] = &[
    "created_at:desc",
    "created_at:asc",
    "file_name:asc",
    "file_size:desc",
    "duration_ms:desc",
];
/// 与前端 `LibraryViewMode` 同值域（阶段 1 修正：此前误写成 fluid）。
const ASSET_VIEWS: &[&str] = &["grid", "list", "justified", "masonry"];
/// 历史兼容：智能搜索语义兜底已固定为 text（BGE），此设置不再驱动检索。
const SEMANTIC_ENGINES: &[&str] = &["clip", "text", "subtitle"];
const COLLECT_QUALITIES: &[&str] = &["best", "p1080", "p720", "audio"];
const THEME_MODES: &[&str] = &["system", "light", "dark"];
/// 拖拽 / 托盘「添加素材」时的默认存储策略。
///
/// 刻意**不含 `move`**：默认策略会在用户没留意的情况下删源文件，破坏性太强；
/// 需要移动时由前端在单次操作里显式选择。`auto` 是系统拖拽的按类型回退，不是用户偏好。
const SCAN_DEFAULT_MODES: &[&str] = &["index", "copy"];
/// whisper 显式指定语言的可选值；`auto` 走自动检测。
const ASR_LANGUAGES: &[&str] = &[
    "auto", "zh", "en", "ja", "ko", "yue", "fr", "de", "es", "ru",
];

/// 全部可写设置的注册表。新增设置 = 加一行 + 前端 types.ts 镜像；不改 API 形状。
///
/// 默认值与 `apps/web/src/pages/settings/_/defaults.ts` 一一对应，改这里必须同步那边。
const DEFINITIONS: &[SettingDef] = &[
    SettingDef {
        key: "ui.theme_mode",
        default_value: "system",
        kind: SettingKind::OneOf(THEME_MODES),
    },
    // 界面语言是纯本地偏好（localStorage），不进服务端 KV：见 @hdm/i18n。
    SettingDef {
        key: "ui.assets_default_view",
        default_value: "grid",
        kind: SettingKind::OneOf(ASSET_VIEWS),
    },
    SettingDef {
        key: "ui.assets_default_sort",
        default_value: "created_at:desc",
        kind: SettingKind::OneOf(SORT_PRESETS),
    },
    SettingDef {
        key: "search.default_engine",
        // 遗留 key：前端已不再选择；保留以免旧客户端 PUT 失败。
        default_value: "text",
        kind: SettingKind::OneOf(SEMANTIC_ENGINES),
    },
    SettingDef {
        key: "collect.default_quality",
        default_value: "best",
        kind: SettingKind::OneOf(COLLECT_QUALITIES),
    },
    SettingDef {
        key: "collect.max_concurrent",
        default_value: "8",
        kind: SettingKind::UInt { min: 1, max: 32 },
    },
    // 订阅默认检查间隔（秒）。仅在新建订阅未显式指定 interval_seconds 时使用；
    // 默认值须与 scheduler 的 DEFAULT_*_INTERVAL_SECS 同步，key 见 scheduler 常量。
    SettingDef {
        key: "collect.playlist_interval_seconds",
        default_value: "3600",
        kind: SettingKind::UInt {
            min: 60,
            max: 604_800,
        },
    },
    SettingDef {
        key: "collect.live_interval_seconds",
        default_value: "300",
        kind: SettingKind::UInt {
            min: 60,
            max: 86_400,
        },
    },
    SettingDef {
        key: "analysis.thumbnail_enabled",
        default_value: "true",
        kind: SettingKind::Bool,
    },
    SettingDef {
        key: "analysis.color_enabled",
        default_value: "true",
        kind: SettingKind::Bool,
    },
    SettingDef {
        key: "analysis.embed_enabled",
        default_value: "true",
        kind: SettingKind::Bool,
    },
    SettingDef {
        key: "analysis.asr_enabled",
        default_value: "true",
        kind: SettingKind::Bool,
    },
    // 分析并发闸门。范围与 analysis.rs 的 limit_range() 一一对应，两处必须同步。
    SettingDef {
        key: "analysis.max_total",
        default_value: "16",
        kind: SettingKind::UInt { min: 1, max: 64 },
    },
    SettingDef {
        key: "analysis.max_image",
        default_value: "8",
        kind: SettingKind::UInt { min: 1, max: 64 },
    },
    SettingDef {
        key: "analysis.max_video",
        default_value: "2",
        kind: SettingKind::UInt { min: 1, max: 16 },
    },
    SettingDef {
        key: "analysis.max_hash",
        default_value: "4",
        kind: SettingKind::UInt { min: 1, max: 32 },
    },
    SettingDef {
        key: "analysis.max_embed",
        default_value: "1",
        kind: SettingKind::UInt { min: 1, max: 8 },
    },
    SettingDef {
        key: "analysis.max_text",
        default_value: "2",
        kind: SettingKind::UInt { min: 1, max: 16 },
    },
    SettingDef {
        key: "analysis.max_asr",
        default_value: "1",
        kind: SettingKind::UInt { min: 1, max: 8 },
    },
    // ---- 扫描（导入）策略 ----
    SettingDef {
        key: "scan.default_mode",
        default_value: "index",
        kind: SettingKind::OneOf(SCAN_DEFAULT_MODES),
    },
    SettingDef {
        key: "scan.mirror_folders",
        default_value: "false",
        kind: SettingKind::Bool,
    },
    // 单文件准入上限。下限 100MB：再小会挡掉正常视频；上限 8GB 对齐 FAT32 单文件极限。
    // 实际生效值写进 scanner 的进程级原子变量，两处默认值必须同步。
    SettingDef {
        key: "scan.max_file_size_mb",
        default_value: "4096",
        kind: SettingKind::UInt {
            min: 100,
            max: 8192,
        },
    },
    // ---- 转写偏好（analysis worker 每次转写现读，改完立即生效）----
    SettingDef {
        key: "asr.language",
        default_value: "auto",
        kind: SettingKind::OneOf(ASR_LANGUAGES),
    },
    SettingDef {
        key: "asr.threads",
        default_value: "4",
        kind: SettingKind::UInt { min: 1, max: 16 },
    },
];

fn find_definition(key: &str) -> Option<&'static SettingDef> {
    DEFINITIONS.iter().find(|def| def.key == key)
}

/// 读全局库里所有已覆盖的设置。未知 key（历史脏数据）直接忽略，不回给前端。
async fn load_overrides(state: &AppState) -> anyhow::Result<HashMap<String, String>> {
    let rows = sqlx::query("SELECT key, value FROM app_settings")
        .fetch_all(state.global.pool())
        .await?;
    Ok(rows
        .into_iter()
        .filter_map(|row| {
            let key: String = row.get("key");
            let value: String = row.get("value");
            find_definition(&key).map(|_| (key, value))
        })
        .collect())
}

pub fn router() -> Router<AppState> {
    Router::new().route(SETTINGS_PATH, get(get_settings).patch(update_settings))
}

/// `GET /api/settings`：返回全部已知 key 的「当前生效值」（默认值 + 覆盖）。
async fn get_settings(State(state): State<AppState>) -> Result<Json<AppSettingsDTO>, ApiError> {
    let overrides = load_overrides(&state).await?;
    let values = DEFINITIONS
        .iter()
        .map(|def| {
            let value = overrides
                .get(def.key)
                .filter(|raw| !raw.is_empty())
                .cloned()
                .unwrap_or_else(|| def.default_value.to_string());
            (def.key.to_string(), value)
        })
        .collect();
    Ok(Json(AppSettingsDTO { values }))
}

/// `PATCH /api/settings`：先整批校验，再单事务写入；空串或等于默认值 = 删除覆盖行。
async fn update_settings(
    State(state): State<AppState>,
    Json(payload): Json<UpdateSettingsRequest>,
) -> Result<Json<AppSettingsDTO>, ApiError> {
    // 先校验全部，避免「前几个写进去了、后一个非法」的半截状态。
    for (key, value) in &payload.values {
        let def = find_definition(key)
            .ok_or_else(|| ApiError::InvalidSetting(format!("未知设置 key: {key}")))?;
        if !value.is_empty() && value != def.default_value && !def.kind.validate(value) {
            return Err(ApiError::InvalidSetting(format!(
                "设置 {key} 的值 {value:?} 不符合约束"
            )));
        }
    }

    // 采集 / 分析需要热更新到内存闸门；在 values 被 move 进写事务前先摘出来。
    // 空串 = 恢复默认（注册表里的默认值），此时也要把闸门 / 开关调回去。
    let concurrency = payload.values.get("collect.max_concurrent").map(|raw| {
        if raw.is_empty() {
            find_definition("collect.max_concurrent")
                .expect("注册表已包含该 key")
                .default_value
                .parse::<u32>()
                .expect("默认值已校验")
        } else {
            raw.parse::<u32>().expect("上面已校验")
        }
    });
    // 分析设置：把本次提交里 analysis.* 的「生效值」摘出来（空串换成注册表默认值），
    // 事务提交后一次性应用到 worker 的闸门与开关。
    let analysis_values: HashMap<String, String> = payload
        .values
        .iter()
        .filter(|(key, _)| key.starts_with("analysis."))
        .map(|(key, raw)| {
            let value = if raw.is_empty() {
                find_definition(key)
                    .expect("注册表已包含该 key")
                    .default_value
            } else {
                raw.as_str()
            };
            (key.clone(), value.to_string())
        })
        .collect();

    // 单文件上限是 scanner 的进程级原子变量；同样在 move 前摘出生效值（字节）。
    let max_file_size = payload.values.get("scan.max_file_size_mb").map(|raw| {
        let mb = if raw.is_empty() {
            find_definition("scan.max_file_size_mb")
                .expect("注册表已包含该 key")
                .default_value
                .parse::<u64>()
                .expect("默认值已校验")
        } else {
            raw.parse::<u64>().expect("上面已校验")
        };
        mb * 1024 * 1024
    });

    let now = now_rfc3339();
    state
        .global
        .write(move |pool| async move {
            let mut tx = pool.begin().await?;
            for (key, value) in payload.values {
                let def = find_definition(&key).expect("上面已校验过 key");
                if value.is_empty() || value == def.default_value {
                    sqlx::query("DELETE FROM app_settings WHERE key = ?")
                        .bind(&key)
                        .execute(&mut *tx)
                        .await?;
                } else {
                    sqlx::query(
                        "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) \
                         ON CONFLICT(key) DO UPDATE SET value = excluded.value, \
                         updated_at = excluded.updated_at",
                    )
                    .bind(&key)
                    .bind(&value)
                    .bind(&now)
                    .execute(&mut *tx)
                    .await?;
                }
            }
            tx.commit().await?;
            Ok(())
        })
        .await?;

    // 事务提交后才动闸门：写失败时不改运行时行为。
    if let Some(limit) = concurrency {
        state.collect.set_max_concurrent(limit);
    }
    if !analysis_values.is_empty() {
        state.analysis_limits.apply_all(&analysis_values);
    }
    if let Some(bytes) = max_file_size {
        crate::assets::scanner::set_max_file_size(bytes);
    }

    get_settings(State(state)).await
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::{assets::collect::CollectService, db::Db};

    async fn test_state() -> (AppState, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let global = Db::connect_global(&dir.path().join("global.db"))
            .await
            .expect("global connect");
        let models =
            crate::local_models::open_manager(&dir.path().join("models")).expect("models manager");
        let state = AppState::new(ServerConfig::default(), global, models);
        (state, dir)
    }

    use crate::config::ServerConfig;

    #[tokio::test]
    async fn get_settings_returns_all_defaults_when_empty() {
        let (state, _dir) = test_state().await;
        let dto = get_settings(State(state)).await.expect("get").0;
        assert_eq!(dto.values.len(), DEFINITIONS.len());
        assert_eq!(dto.values["ui.theme_mode"], "system");
        assert_eq!(dto.values["collect.max_concurrent"], "8");
        assert_eq!(dto.values["analysis.embed_enabled"], "true");
    }

    #[tokio::test]
    async fn patch_writes_and_restores_default() {
        let (state, _dir) = test_state().await;
        let patch = UpdateSettingsRequest {
            values: HashMap::from([
                ("ui.theme_mode".to_string(), "dark".to_string()),
                ("collect.max_concurrent".to_string(), "4".to_string()),
            ]),
        };
        let dto = update_settings(State(state.clone()), Json(patch))
            .await
            .expect("patch")
            .0;
        assert_eq!(dto.values["ui.theme_mode"], "dark");
        assert_eq!(dto.values["collect.max_concurrent"], "4");

        // 空串恢复默认。
        let restore = UpdateSettingsRequest {
            values: HashMap::from([("ui.theme_mode".to_string(), String::new())]),
        };
        let dto = update_settings(State(state.clone()), Json(restore))
            .await
            .expect("restore")
            .0;
        assert_eq!(dto.values["ui.theme_mode"], "system");
    }

    #[tokio::test]
    async fn patch_applies_analysis_settings_to_runtime() {
        let (state, _dir) = test_state().await;
        // 关掉缩略图 + 调整 embed 并发，PATCH 后运行时应立刻生效。
        let patch = UpdateSettingsRequest {
            values: HashMap::from([
                (
                    "analysis.thumbnail_enabled".to_string(),
                    "false".to_string(),
                ),
                ("analysis.max_embed".to_string(), "3".to_string()),
            ]),
        };
        update_settings(State(state.clone()), Json(patch))
            .await
            .expect("patch");
        // 用 crate 内的 JobRow 常量对应的 job_type 字符串验证开关。
        assert!(!state
            .analysis_limits
            .job_enabled(crate::assets::analysis::JOB_THUMBNAIL));
        assert!(state
            .analysis_limits
            .job_enabled(crate::assets::analysis::JOB_HASH_FULL));
        // 空串恢复默认：开关回 true。
        let restore = UpdateSettingsRequest {
            values: HashMap::from([("analysis.thumbnail_enabled".to_string(), String::new())]),
        };
        update_settings(State(state.clone()), Json(restore))
            .await
            .expect("restore");
        assert!(state
            .analysis_limits
            .job_enabled(crate::assets::analysis::JOB_THUMBNAIL));
    }

    #[tokio::test]
    async fn patch_rejects_unknown_key_entirely() {
        let (state, _dir) = test_state().await;
        let patch = UpdateSettingsRequest {
            values: HashMap::from([
                ("ui.theme_mode".to_string(), "dark".to_string()),
                ("no.such.key".to_string(), "x".to_string()),
            ]),
        };
        let result = update_settings(State(state.clone()), Json(patch)).await;
        assert!(matches!(result, Err(ApiError::InvalidSetting(_))));
        // 整批拒绝：合法的那个也不该被写进去。
        let dto = get_settings(State(state)).await.expect("get").0;
        assert_eq!(dto.values["ui.theme_mode"], "system");
    }

    #[tokio::test]
    async fn patch_rejects_invalid_values() {
        let (state, _dir) = test_state().await;
        for (key, bad) in [
            ("ui.theme_mode", "neon"),
            ("analysis.asr_enabled", "yes"),
            ("collect.max_concurrent", "0"),
            ("collect.max_concurrent", "999"),
            ("collect.max_concurrent", "abc"),
            ("analysis.max_embed", "9"),
            ("analysis.max_total", "0"),
            ("analysis.color_enabled", "yes"),
        ] {
            let patch = UpdateSettingsRequest {
                values: HashMap::from([(key.to_string(), bad.to_string())]),
            };
            let result = update_settings(State(state.clone()), Json(patch)).await;
            assert!(
                matches!(result, Err(ApiError::InvalidSetting(_))),
                "{key}={bad}"
            );
        }
    }

    #[tokio::test]
    async fn patch_updates_collect_concurrency_in_place() {
        let (state, _dir) = test_state().await;
        assert_eq!(state.collect.max_concurrent(), 8);

        let patch = UpdateSettingsRequest {
            values: HashMap::from([("collect.max_concurrent".to_string(), "3".to_string())]),
        };
        let _ = update_settings(State(state.clone()), Json(patch))
            .await
            .expect("patch");
        assert_eq!(state.collect.max_concurrent(), 3);

        // 空串恢复默认：闸门也要跟着回到 8，不能只改数据库。
        let restore = UpdateSettingsRequest {
            values: HashMap::from([("collect.max_concurrent".to_string(), String::new())]),
        };
        let _ = update_settings(State(state.clone()), Json(restore))
            .await
            .expect("restore");
        assert_eq!(state.collect.max_concurrent(), 8);
    }

    #[tokio::test]
    async fn stored_concurrency_survives_restart() {
        let (state, _dir) = test_state().await;
        let patch = UpdateSettingsRequest {
            values: HashMap::from([("collect.max_concurrent".to_string(), "5".to_string())]),
        };
        let _ = update_settings(State(state.clone()), Json(patch))
            .await
            .expect("patch");

        // 模拟重启：新服务从同一个全局库读回设置。
        let fresh = CollectService::new(
            state.global.clone(),
            Arc::clone(&state.tools),
            Arc::clone(&state.registry),
            state.events.clone(),
        );
        assert_eq!(fresh.max_concurrent(), 8);
        fresh.apply_stored_concurrency().await;
        assert_eq!(fresh.max_concurrent(), 5);
    }

    #[tokio::test]
    async fn patch_applies_scan_max_file_size() {
        // 上限是进程级原子变量，会和其它用例共享进程，结束必须还原。
        let before = crate::assets::scanner::max_file_size();
        let (state, _dir) = test_state().await;

        let patch = UpdateSettingsRequest {
            values: HashMap::from([("scan.max_file_size_mb".to_string(), "512".to_string())]),
        };
        let _ = update_settings(State(state.clone()), Json(patch))
            .await
            .expect("patch");
        assert_eq!(crate::assets::scanner::max_file_size(), 512 * 1024 * 1024);

        // 空串恢复默认 4GB，运行时上限也要跟着回退。
        let restore = UpdateSettingsRequest {
            values: HashMap::from([("scan.max_file_size_mb".to_string(), String::new())]),
        };
        let _ = update_settings(State(state), Json(restore))
            .await
            .expect("restore");
        assert_eq!(
            crate::assets::scanner::max_file_size(),
            crate::assets::scanner::DEFAULT_MAX_FILE_SIZE
        );

        crate::assets::scanner::set_max_file_size(before);
    }

    #[test]
    fn scan_and_asr_domains_reject_unsafe_values() {
        let find = |key: &str| find_definition(key).expect("key exists");
        // 默认导入策略刻意不含 move / auto：批量默认删源或按类型猜都太危险。
        assert!(!find("scan.default_mode").kind.validate("move"));
        assert!(!find("scan.default_mode").kind.validate("auto"));
        assert!(find("scan.default_mode").kind.validate("copy"));
        assert!(find("scan.max_file_size_mb").kind.validate("100"));
        assert!(!find("scan.max_file_size_mb").kind.validate("10"));
        assert!(find("asr.language").kind.validate("zh"));
        assert!(!find("asr.language").kind.validate("klingon"));
        assert!(!find("asr.threads").kind.validate("0"));
    }

    #[test]
    fn subscription_interval_settings_match_scheduler_defaults() {
        let find = |key: &str| find_definition(key).expect("key exists");
        let playlist = find(crate::assets::collect::scheduler::PLAYLIST_INTERVAL_SETTING);
        let live = find(crate::assets::collect::scheduler::LIVE_INTERVAL_SETTING);
        assert_eq!(playlist.default_value, "3600");
        assert_eq!(live.default_value, "300");
        assert_eq!(
            playlist.default_value.parse::<i64>().unwrap(),
            crate::assets::collect::scheduler::DEFAULT_INTERVAL_SECS
        );
        assert_eq!(
            live.default_value.parse::<i64>().unwrap(),
            crate::assets::collect::scheduler::DEFAULT_LIVE_INTERVAL_SECS
        );
        // 下限 60 秒，低于下限的集中值拒写。
        assert!(!playlist.kind.validate("30"));
        assert!(!live.kind.validate("10"));
        assert!(playlist.kind.validate("7200"));
        assert!(live.kind.validate("600"));
    }

    #[test]
    fn view_and_sort_value_domains_match_frontend() {
        let find = |key: &str| find_definition(key).expect("key exists");
        assert_eq!(find("ui.assets_default_view").default_value, "grid");
        for view in ["grid", "list", "justified", "masonry"] {
            assert!(find("ui.assets_default_view").kind.validate(view), "{view}");
        }
        assert!(!find("ui.assets_default_view").kind.validate("fluid"));
        assert_eq!(
            find("ui.assets_default_sort").default_value,
            "created_at:desc"
        );
        assert!(find("ui.assets_default_sort")
            .kind
            .validate("duration_ms:desc"));
        assert!(!find("ui.assets_default_sort").kind.validate("created_at"));
    }

    #[test]
    fn every_default_satisfies_its_own_constraint() {
        for def in DEFINITIONS {
            assert!(
                def.kind.validate(def.default_value),
                "默认值 {} 不满足 key {} 的约束",
                def.default_value,
                def.key
            );
        }
    }
}
