//! API error type rendered as JSON `{ error, details }`.

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

use crate::dto::ErrorBody;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("{0}")]
    NotFound(String),
    #[error("{message}")]
    BadRequest {
        message: String,
        details: Vec<String>,
    },
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    Unavailable(String),
    #[error("{0}")]
    Upstream(String),
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl ApiError {
    pub fn bad(message: impl Into<String>) -> Self {
        Self::BadRequest {
            message: message.into(),
            details: vec![],
        }
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        Self::Internal(e.into())
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(e: serde_json::Error) -> Self {
        Self::Internal(e.into())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, details) = match &self {
            Self::NotFound(_) => (StatusCode::NOT_FOUND, vec![]),
            Self::BadRequest { details, .. } => (StatusCode::BAD_REQUEST, details.clone()),
            Self::Conflict(_) => (StatusCode::CONFLICT, vec![]),
            Self::Unavailable(_) => (StatusCode::SERVICE_UNAVAILABLE, vec![]),
            Self::Upstream(_) => (StatusCode::BAD_GATEWAY, vec![]),
            Self::Internal(e) => {
                tracing::error!(error = ?e, "internal error");
                (StatusCode::INTERNAL_SERVER_ERROR, vec![])
            }
        };
        (
            status,
            Json(ErrorBody {
                error: self.to_string(),
                details,
            }),
        )
            .into_response()
    }
}

pub type ApiResult<T> = Result<T, ApiError>;
