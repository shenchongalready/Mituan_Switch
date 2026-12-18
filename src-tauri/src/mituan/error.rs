//! MITUAN account IPC. Only a stable code crosses the boundary. Never forward
//! error text from the panel, keychain, database or third-party tools.
use mituan_account::ApiError;
use serde::Serialize;

pub type AccountResult<T> = Result<T, AccountError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "code", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AccountError {
    InvalidLoginInput,
    PasswordLoginDisabled,
    MissingVerificationCode,
    LoginRejected,
    VerificationRejected,
    VerificationEnded,
    UnsupportedVerification,
    AlreadySignedIn,
    SessionChanged,
    Unauthorized,
    AccountDisabled,
    TokenDisabled,
    TokenRetirementUnconfirmed,
    PoolUnavailable,
    RateLimited,
    Network,
    Protocol,
    Keychain,
    Rejected,
    InvalidRequest,
    UnsupportedTool,
    DatabaseUnavailable,
    CardWriteFailed,
    WorkBuddyModelConflict { index: usize },
    CardReadbackFailed,
    OriginalNotFound,
    RestoreFailed,
    LogoutInProgress,
}

impl From<ApiError> for AccountError {
    fn from(e: ApiError) -> Self {
        match e {
            ApiError::InvalidLoginInput => Self::InvalidLoginInput,
            ApiError::PasswordLoginDisabled => Self::PasswordLoginDisabled,
            ApiError::MissingVerificationCode => Self::MissingVerificationCode,
            ApiError::LoginRejected => Self::LoginRejected,
            ApiError::VerificationRejected => Self::VerificationRejected,
            ApiError::VerificationEnded => Self::VerificationEnded,
            ApiError::UnsupportedVerification(_) => Self::UnsupportedVerification,
            ApiError::AlreadySignedIn => Self::AlreadySignedIn,
            ApiError::SessionChanged => Self::SessionChanged,
            ApiError::Unauthorized | ApiError::InvalidSession => Self::Unauthorized,
            ApiError::AccountDisabled => Self::AccountDisabled,
            ApiError::TokenDisabled => Self::TokenDisabled,
            ApiError::TokenRetirementUnconfirmed => Self::TokenRetirementUnconfirmed,
            ApiError::PoolUnavailable => Self::PoolUnavailable,
            ApiError::RateLimited => Self::RateLimited,
            ApiError::Network(_) => Self::Network,
            ApiError::Incompatible { .. } => Self::Protocol,
            ApiError::Credentials(_) => Self::Keychain,
            ApiError::Rejected(_) => Self::Rejected,
        }
    }
}
