//! SSE 事件定义。
//!
//! 事件名与载荷形状是前后端契约的一部分，**不要在各 handler 里手拼字符串**。
//! 统一走 [`SseEvent::name`] 与 [`SseEvent::into_event`]，改一处即可。

use axum::response::sse::Event;
use hdm_api_contract::{
    CollectTaskEventPayload, NotificationDTO, ScanState, WatchChangeKind,
    COLLECT_TASK_CHANGED_EVENT, WATCH_CHANGED_EVENT,
};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct ScanProgressPayload {
    pub scan_id: String,
    pub scanned: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScanDonePayload {
    pub scan_id: String,
    pub state: ScanState,
    pub scanned: u64,
    pub total: u64,
    pub inserted: u64,
    pub updated: u64,
    pub duplicates: u64,
    pub skipped: u64,
    /// 被过滤规则挡掉的个数（用户规则 + 内置规则），与 `skipped` 分开。
    pub filtered: u64,
    pub failed: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AnalysisDonePayload {
    pub library_id: String,
    pub asset_id: String,
    /// 直接用数据库里的原值（`thumbnail` / `hash_full`），前端按字符串匹配。
    pub job_type: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AnalysisFailedPayload {
    pub library_id: String,
    pub asset_id: String,
    pub job_type: String,
    pub error: String,
}

/// 监控目录变更：前端收到后刷新列表/搜索即可，不必重新拉全量。
#[derive(Debug, Clone, Serialize)]
pub struct WatchChangedPayload {
    /// 规范化后的绝对路径。
    pub path: String,
    pub kind: WatchChangeKind,
}

/// 新通知写入：载荷直接是完整通知，前端可本地插入或 invalidate。
#[derive(Debug, Clone, Serialize)]
pub struct NotificationCreatedPayload {
    pub notification: NotificationDTO,
}

/// 下载任务进度 / 状态变化（载荷直接复用契约，前后端同一份定义）。
pub type CollectTaskChangedPayload = CollectTaskEventPayload;

#[derive(Debug, Clone)]
pub enum SseEvent {
    ScanProgress(ScanProgressPayload),
    ScanDone(ScanDonePayload),
    AnalysisDone(AnalysisDonePayload),
    AnalysisFailed(AnalysisFailedPayload),
    WatchChanged(WatchChangedPayload),
    NotificationCreated(NotificationCreatedPayload),
    CollectTaskChanged(CollectTaskChangedPayload),
}

impl SseEvent {
    pub const fn name(&self) -> &'static str {
        match self {
            Self::ScanProgress(_) => "scan://progress",
            Self::ScanDone(_) => "scan://done",
            Self::AnalysisDone(_) => "analysis://done",
            Self::AnalysisFailed(_) => "analysis://failed",
            Self::WatchChanged(_) => WATCH_CHANGED_EVENT,
            Self::NotificationCreated(_) => "notification://created",
            Self::CollectTaskChanged(_) => COLLECT_TASK_CHANGED_EVENT,
        }
    }

    /// 序列化失败时退化成 `{}`：宁可丢一个事件，也不要让 SSE 连接断掉。
    pub fn data_json(&self) -> String {
        let result = match self {
            Self::ScanProgress(payload) => serde_json::to_string(payload),
            Self::ScanDone(payload) => serde_json::to_string(payload),
            Self::AnalysisDone(payload) => serde_json::to_string(payload),
            Self::AnalysisFailed(payload) => serde_json::to_string(payload),
            Self::WatchChanged(payload) => serde_json::to_string(payload),
            Self::NotificationCreated(payload) => serde_json::to_string(payload),
            Self::CollectTaskChanged(payload) => serde_json::to_string(payload),
        };
        result.unwrap_or_else(|_| "{}".to_string())
    }

    pub fn into_event(self) -> Event {
        Event::default().event(self.name()).data(self.data_json())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_names_are_stable() {
        let event = SseEvent::ScanDone(ScanDonePayload {
            scan_id: "s1".into(),
            state: ScanState::Done,
            scanned: 1,
            total: 1,
            inserted: 1,
            updated: 0,
            duplicates: 0,
            skipped: 0,
            filtered: 0,
            failed: 0,
        });
        assert_eq!(event.name(), "scan://done");
        let json = event.data_json();
        assert!(json.contains("\"state\":\"done\""), "{json}");

        let event = SseEvent::AnalysisFailed(AnalysisFailedPayload {
            library_id: "lib1".into(),
            asset_id: "a1".into(),
            job_type: "thumbnail".into(),
            error: "boom".into(),
        });
        assert_eq!(event.name(), "analysis://failed");
        assert!(event.data_json().contains("\"job_type\":\"thumbnail\""));

        let event = SseEvent::NotificationCreated(NotificationCreatedPayload {
            notification: NotificationDTO {
                id: "n1".into(),
                kind: hdm_api_contract::NotificationKind::AnalysisFailed,
                title: "缩略图失败".into(),
                body: "boom".into(),
                library_id: "lib1".into(),
                asset_id: "a1".into(),
                read: false,
                created_at: "2026-01-01T00:00:00Z".into(),
            },
        });
        assert_eq!(event.name(), "notification://created");
        assert!(event.data_json().contains("\"kind\":\"analysis_failed\""));

        let event = SseEvent::CollectTaskChanged(CollectTaskEventPayload {
            task_id: "t1".into(),
            library_id: "lib1".into(),
            state: hdm_api_contract::DownloadStateDto::Downloading,
            progress: 0.42,
        });
        assert_eq!(event.name(), COLLECT_TASK_CHANGED_EVENT);
        let json = event.data_json();
        assert!(json.contains("\"task_id\":\"t1\""), "{json}");
        assert!(json.contains("\"state\":\"downloading\""), "{json}");
    }

    #[test]
    fn watch_event_name_comes_from_contract() {
        let event = SseEvent::WatchChanged(WatchChangedPayload {
            path: r"D:\media\a.png".into(),
            kind: WatchChangeKind::Created,
        });
        assert_eq!(event.name(), WATCH_CHANGED_EVENT);
        assert!(event.data_json().contains("\"kind\":\"created\""));
    }
}
