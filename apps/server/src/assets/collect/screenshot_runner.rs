//! 截图任务执行器：把建任务时落盘的 PNG 交给 `screenshot::create_screenshot` 入库。
//!
//! 与其它 runner 不同，这里不跑外部进程：字节在建任务时已由前端 base64 上传并落在
//! `downloads/{task_id}/screenshot.png`，runner 只负责校验、入库、挂 `capture_kind`。

use std::sync::Arc;

use hdm_api_contract::{CaptureKind, DownloadStateDto};
use tokio::sync::OwnedSemaphorePermit;

use super::{task, CollectService};

/// 拿一个已 `preparing` 的截图任务跑到底。
pub async fn run(svc: &Arc<CollectService>, row: task::TaskRow, permit: OwnedSemaphorePermit) {
    execute(svc, &row).await;
    svc.drop_control(&row.id);
    drop(permit);
    svc.pump();
}

async fn execute(svc: &Arc<CollectService>, row: &task::TaskRow) {
    let control = svc.control_for(&row.id);
    if control.cancel.load(std::sync::atomic::Ordering::SeqCst) {
        remove_dir(&svc.aria2_task_dir(&row.id)).await;
        svc.set_state(&row.id, task::STATE_CANCELLED).await;
        return;
    }

    let Ok(lib) = svc.resolve_library(&row.library_id).await else {
        svc.fail(&row.id, "目标库不存在或未打开").await;
        return;
    };
    let task_dir = svc.aria2_task_dir_for(&lib, &row.id);
    let rel = row
        .source_path
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(task::SCREENSHOT_SOURCE_NAME);
    let path = task_dir.join(rel);
    let bytes = match tokio::fs::read(&path).await {
        Ok(bytes) => bytes,
        Err(error) => {
            svc.fail(&row.id, &format!("读取截图暂存文件失败: {error}"))
                .await;
            return;
        }
    };

    let kind = match row.shot_kind.as_deref() {
        Some("region") => CaptureKind::Region,
        _ => CaptureKind::Page,
    };
    let page = row.url.trim();
    let page_url = (!page.is_empty()).then_some(page);

    svc.seed_live(&row.id, &row.library_id, row.progress as f32);
    svc.set_state(&row.id, task::STATE_DOWNLOADING).await;

    match crate::assets::screenshot::create_screenshot(
        &lib.db,
        &svc.global,
        &row.library_id,
        &lib.config,
        kind,
        page_url,
        row.title.as_deref(),
        &bytes,
    )
    .await
    {
        Ok(created) => {
            let note = created
                .deduped
                .then_some("内容与已有素材重复，已并入原记录");
            if let Err(error) = task::complete(
                &svc.global,
                &row.id,
                &created.asset.file_path,
                Some(&created.asset.id),
                note,
            )
            .await
            {
                tracing::warn!(task_id = %row.id, error = %format!("{error:#}"), "写入截图任务完成状态出错");
            }
            svc.emit_task(&row.id, DownloadStateDto::Completed, 1.0);
            remove_dir(&task_dir).await;
        }
        Err(error) => {
            svc.fail(&row.id, &format!("截图入库失败: {error}")).await;
        }
    }
}

/// 暂存 PNG 已归位到 assets/{id}/，删掉任务目录不留垃圾；失败不影响主流程。
async fn remove_dir(dir: &std::path::Path) {
    if dir.exists() {
        let _ = tokio::fs::remove_dir_all(dir).await;
    }
}
