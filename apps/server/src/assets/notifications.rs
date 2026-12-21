//! 应用内通知中心（进程内环形缓冲）。
//!
//! 扫描 / 分析等静默任务失败时写入这里，并通过 SSE `notification://created` 推前端。
//! 不落库：桌面进程常驻期间足够；重启后历史清空可接受。

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get, post},
    Json, Router,
};
use hdm_api_contract::{
    NotificationDTO, NotificationKind, NotificationListDTO, NOTIFICATIONS_PATH,
    NOTIFICATIONS_READ_ALL_PATH, NOTIFICATION_BY_ID_PATH, NOTIFICATION_READ_PATH,
};
use tokio::sync::broadcast;

use crate::{
    assets::events::{NotificationCreatedPayload, SseEvent},
    error::ApiError,
    utils::now_rfc3339,
    AppState,
};

const CAPACITY: usize = 200;

#[derive(Clone)]
pub struct NotificationHub {
    inner: Arc<Mutex<VecDeque<NotificationDTO>>>,
    events: broadcast::Sender<SseEvent>,
}

impl NotificationHub {
    pub fn new(events: broadcast::Sender<SseEvent>) -> Self {
        Self {
            inner: Arc::new(Mutex::new(VecDeque::with_capacity(CAPACITY))),
            events,
        }
    }

    /// 写入一条通知并广播。返回写入后的 DTO。
    pub fn push(
        &self,
        kind: NotificationKind,
        title: impl Into<String>,
        body: impl Into<String>,
        library_id: impl Into<String>,
        asset_id: impl Into<String>,
    ) -> NotificationDTO {
        let item = NotificationDTO {
            id: uuid::Uuid::now_v7().to_string(),
            kind,
            title: title.into(),
            body: body.into(),
            library_id: library_id.into(),
            asset_id: asset_id.into(),
            read: false,
            created_at: now_rfc3339(),
        };

        {
            let mut guard = self.inner.lock().expect("notifications poisoned");
            while guard.len() >= CAPACITY {
                guard.pop_back();
            }
            guard.push_front(item.clone());
        }

        let _ = self
            .events
            .send(SseEvent::NotificationCreated(NotificationCreatedPayload {
                notification: item.clone(),
            }));
        item
    }

    pub fn list(&self) -> NotificationListDTO {
        let guard = self.inner.lock().expect("notifications poisoned");
        let unread = guard.iter().filter(|item| !item.read).count() as u32;
        NotificationListDTO {
            unread,
            items: guard.iter().cloned().collect(),
        }
    }

    pub fn mark_read(&self, id: &str) -> bool {
        let mut guard = self.inner.lock().expect("notifications poisoned");
        if let Some(item) = guard.iter_mut().find(|item| item.id == id) {
            item.read = true;
            return true;
        }
        false
    }

    pub fn mark_all_read(&self) {
        let mut guard = self.inner.lock().expect("notifications poisoned");
        for item in guard.iter_mut() {
            item.read = true;
        }
    }

    pub fn remove(&self, id: &str) -> bool {
        let mut guard = self.inner.lock().expect("notifications poisoned");
        let before = guard.len();
        guard.retain(|item| item.id != id);
        guard.len() != before
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(NOTIFICATIONS_PATH, get(list))
        .route(NOTIFICATIONS_READ_ALL_PATH, post(read_all))
        .route(NOTIFICATION_READ_PATH, post(read_one))
        .route(NOTIFICATION_BY_ID_PATH, delete(remove_one))
}

async fn list(State(state): State<AppState>) -> Json<NotificationListDTO> {
    Json(state.notifications.list())
}

async fn read_all(State(state): State<AppState>) -> StatusCode {
    state.notifications.mark_all_read();
    StatusCode::NO_CONTENT
}

async fn read_one(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    if state.notifications.mark_read(&id) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::NotificationNotFound)
    }
}

async fn remove_one(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    if state.notifications.remove(&id) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::NotificationNotFound)
    }
}
