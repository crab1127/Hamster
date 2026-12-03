use serde::{Deserialize, Serialize};

use crate::FilterCondition;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollectionDTO {
    pub id: String,
    pub name: String,
    pub filter: FilterCondition,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CreateCollectionRequest {
    pub name: String,
    pub filter: FilterCondition,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateCollectionRequest {
    pub name: Option<String>,
    pub filter: Option<FilterCondition>,
}
