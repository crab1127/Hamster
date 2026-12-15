//! 进程内 ToolBackend：直接读 AppState / 库上下文。

use std::sync::Arc;

use async_trait::async_trait;
use hdm_api_contract::{
    AssetListResponse, HealthResponse, LibraryDTO, LibraryListResponse, SearchRequest,
};
use hdm_mcp_core::ToolBackend;
use serde_json::{json, Value};

use crate::{
    assets::{db as asset_db, dto, search, web},
    library,
    library_ctx::LibraryContext,
    AppState,
};

pub struct AppToolBackend {
    state: AppState,
}

impl AppToolBackend {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    async fn resolve_library(
        &self,
        library_id: Option<&str>,
    ) -> Result<Arc<LibraryContext>, String> {
        match library_id {
            Some(id) => self
                .state
                .registry
                .resolve(id)
                .await
                .map_err(|e| e.into_api_error().to_string()),
            None => self
                .state
                .registry
                .default_library()
                .await
                .ok_or_else(|| "没有默认库；请先创建库或传入 library_id".to_string()),
        }
    }
}

#[async_trait]
impl ToolBackend for AppToolBackend {
    async fn health(&self) -> Result<Value, String> {
        self.state
            .global
            .ping()
            .await
            .map_err(|e| format!("database unavailable: {e:#}"))?;
        Ok(serde_json::to_value(HealthResponse {
            status: "ok".to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
        })
        .unwrap_or_else(|_| json!({ "status": "ok" })))
    }

    async fn list_libraries(&self) -> Result<Value, String> {
        let entries = library::list(&self.state.global)
            .await
            .map_err(|e| format!("{e:#}"))?;
        let default_id = self
            .state
            .registry
            .default_library()
            .await
            .map(|ctx| ctx.id().to_string());

        let mut libraries = entries
            .into_iter()
            .map(|entry| LibraryDTO {
                current: default_id.as_deref() == Some(entry.id.as_str()),
                id: entry.id,
                name: entry.name,
                root: entry.root,
                last_opened: entry.last_opened,
            })
            .collect::<Vec<_>>();

        for ctx in self.state.registry.all() {
            if !libraries.iter().any(|item| item.id == ctx.id()) {
                let meta = ctx.meta();
                libraries.insert(
                    0,
                    LibraryDTO {
                        id: ctx.id().to_string(),
                        name: meta.name.clone(),
                        root: meta.root.clone(),
                        last_opened: meta.created_at.clone(),
                        current: default_id.as_deref() == Some(ctx.id()),
                    },
                );
            }
        }

        serde_json::to_value(LibraryListResponse {
            libraries,
            current_id: default_id,
        })
        .map_err(|e| e.to_string())
    }

    async fn search_assets(
        &self,
        query: &str,
        library_id: Option<&str>,
        limit: u64,
    ) -> Result<Value, String> {
        let ctx = self.resolve_library(library_id).await?;
        let request = SearchRequest {
            query: Some(query.to_string()),
            page: Some(1),
            page_size: Some(limit as i64),
            ..SearchRequest::default()
        };
        let response: AssetListResponse = search::execute_search_with_engines(
            &ctx.db,
            request,
            Some(Arc::clone(&self.state.clip)),
            Some(Arc::clone(&self.state.text)),
        )
        .await
        .map_err(|e| e.to_string())?;
        serde_json::to_value(response).map_err(|e| e.to_string())
    }

    async fn get_asset(&self, id: &str, library_id: Option<&str>) -> Result<Value, String> {
        let ctx = self.resolve_library(library_id).await?;
        let row = asset_db::get_asset(&ctx.db, id)
            .await
            .map_err(|e| format!("{e:#}"))?
            .ok_or_else(|| format!("asset not found: {id}"))?;
        let items = dto::load_asset_dtos(&ctx.db, std::slice::from_ref(&row))
            .await
            .map_err(|e| format!("{e:#}"))?;
        let mut asset = items
            .into_iter()
            .next()
            .ok_or_else(|| format!("asset not found: {id}"))?;
        asset.content = web::read_content(&ctx.db, id)
            .await
            .map_err(|e| e.to_string())?;
        serde_json::to_value(asset).map_err(|e| e.to_string())
    }
}
