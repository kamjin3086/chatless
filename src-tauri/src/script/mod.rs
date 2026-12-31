//! Tauri seam for the built-in `script` extension (ADR-0007, #324).
//!
//! The engine ([`engine`]) is platform-neutral; this module is where Tauri
//! meets it: argument validation, the app-private per-conversation workspace
//! directory, and the active-job registry that lets a stop or a grant
//! revocation cancel a running script. Only the mobile composition root
//! registers [`script_run`] and [`script_cancel`]; desktop builds compile this
//! module (so its tests run on the host) but never expose a JavaScript tool.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use tauri::{AppHandle, Manager};

use crate::script::engine::{ScriptLimits, ScriptRunReceipt};
use crate::script::net::{FetchError, FetchRequest, FetchResponse, ScriptNetworkHost};

mod clock;
mod engine;
mod files;
mod net;
mod workspace;

#[cfg(target_os = "android")]
mod android_files;

/// Active jobs per conversation: a stop or a revocation flips every token in
/// the list, and the engine's interrupt handler notices within one poll.
static ACTIVE_JOBS: OnceLock<Mutex<HashMap<String, Vec<Arc<AtomicBool>>>>> =
  OnceLock::new();

fn active_jobs() -> &'static Mutex<HashMap<String, Vec<Arc<AtomicBool>>>> {
  ACTIVE_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn register_job(conversation_id: &str, token: Arc<AtomicBool>) {
  if let Ok(mut jobs) = active_jobs().lock() {
    jobs.entry(conversation_id.to_string()).or_default().push(token);
  }
}

fn deregister_job(conversation_id: &str, token: &Arc<AtomicBool>) {
  if let Ok(mut jobs) = active_jobs().lock() {
    if let Some(tokens) = jobs.get_mut(conversation_id) {
      tokens.retain(|t| !Arc::ptr_eq(t, token));
      if tokens.is_empty() {
        jobs.remove(conversation_id);
      }
    }
  }
}

/// Conversation ids become workspace directory names here, so they must be a
/// single path-safe segment. That is stricter than the plugin-key check in
/// `android_plugin`: the workspace turns the id into a path on disk.
pub fn validate_conversation_id(raw: &str) -> Result<String, String> {
  let trimmed = raw.trim();
  if trimmed.is_empty() || trimmed.len() > 128 {
    return Err("A conversation id of 1 to 128 bytes is required.".into());
  }
  if trimmed.contains('/')
    || trimmed.contains('\\')
    || trimmed.contains('\0')
    || trimmed.chars().any(char::is_control)
  {
    return Err("A conversation id must be a single path-safe segment.".into());
  }
  Ok(trimmed.to_string())
}

/// App-private, conversation-scoped: `<app data>/script-workspace/<conversation>`.
pub fn workspace_root(app: &AppHandle, conversation_id: &str) -> Result<PathBuf, String> {
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("app data dir unavailable: {e}"))?;
  Ok(base.join("script-workspace").join(conversation_id))
}

/// The granted file host for this conversation's attached roots (#325). Only
/// Android has attached roots and the plugin that guards them; every other
/// platform runs without a `files` global.
#[cfg(target_os = "android")]
fn script_file_host(
  app: &AppHandle,
  conversation_id: &str,
) -> Option<Arc<dyn files::ScriptFileHost>> {
  use crate::mobile::android_directory::AndroidDirectory;

  let directory = app.state::<AndroidDirectory>();
  Some(Arc::new(android_files::AndroidScriptFileHost::new(
    directory.0.clone(),
    conversation_id.to_string(),
  )))
}

#[cfg(not(target_os = "android"))]
fn script_file_host(
  _app: &AppHandle,
  _conversation_id: &str,
) -> Option<Arc<dyn files::ScriptFileHost>> {
  None
}

/// The app's HTTP client is reused only as a transport; it has no cookie jar
/// or provider credentials, and each script request applies its own limits.
struct TauriFetchHost {
  client: Arc<reqwest::Client>,
}

impl ScriptNetworkHost for TauriFetchHost {
  fn fetch(
    &self,
    request: FetchRequest,
    cancel: &Arc<AtomicBool>,
  ) -> Result<FetchResponse, FetchError> {
    tauri::async_runtime::block_on(net::fetch_with_client(&self.client, request, cancel))
  }
}

fn script_network_host() -> Result<Arc<dyn ScriptNetworkHost>, String> {
  let client = crate::http_client::get_minimal_client()
    .map_err(|error| format!("script network client unavailable: {error}"))?;
  Ok(Arc::new(TauriFetchHost { client }))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptRunPayload {
  pub conversation_id: String,
  pub source: String,
  /// Optional caller-chosen deadline; memory and stack bounds are never
  /// caller-controlled so a hostile grant cannot raise them.
  #[serde(default)]
  pub timeout_ms: Option<u64>,
  /// The adapter checks the separate script-network grant and sets this only
  /// when it is active; Rust then injects the `fetch` host (#326).
  #[serde(default)]
  pub network_enabled: bool,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptCancelPayload {
  /// Absent or empty cancels every active job (a global grant revocation).
  #[serde(default)]
  pub conversation_id: Option<String>,
}

#[tauri::command]
pub async fn script_run(
  app: AppHandle,
  payload: ScriptRunPayload,
) -> Result<ScriptRunReceipt, String> {
  let conversation_id = validate_conversation_id(&payload.conversation_id)?;
  if payload.source.is_empty() {
    return Err("Script source is empty.".into());
  }
  if payload.source.len() > engine::MAX_SOURCE_BYTES {
    return Err(format!(
      "Script source exceeds {} bytes.",
      engine::MAX_SOURCE_BYTES
    ));
  }
  let limits = ScriptLimits {
    timeout_ms: payload.timeout_ms.unwrap_or(engine::DEFAULT_TIMEOUT_MS),
    ..ScriptLimits::default()
  }
  .clamped();
  let workspace_root = workspace_root(&app, &conversation_id)?;
  std::fs::create_dir_all(&workspace_root)
    .map_err(|e| format!("script workspace unavailable: {e}"))?;

  let cancel = Arc::new(AtomicBool::new(false));
  register_job(&conversation_id, cancel.clone());
  let request = engine::ScriptRunRequest {
    source: payload.source,
    limits,
    workspace_root,
    files: script_file_host(&app, &conversation_id),
    network: if payload.network_enabled {
      Some(script_network_host()?)
    } else {
      None
    },
  };
  let token = cancel.clone();
  let receipt = tokio::task::spawn_blocking(move || engine::run(&request, &token))
    .await
    .map_err(|e| format!("script worker failed: {e}"));
  deregister_job(&conversation_id, &cancel);
  receipt
}

/// Cancels active script jobs. Returns how many were signalled; jobs that
/// already finished simply are not in the registry.
fn cancel_jobs(conversation_id: Option<&str>) -> Result<u32, String> {
  let mut jobs = active_jobs()
    .lock()
    .map_err(|_| "script job registry is poisoned".to_string())?;
  let mut cancelled = 0u32;
  match conversation_id {
    Some(id) => {
      let id = validate_conversation_id(id)?;
      if let Some(tokens) = jobs.get_mut(&id) {
        for token in tokens {
          token.store(true, Ordering::Relaxed);
          cancelled += 1;
        }
      }
    }
    None => {
      for tokens in jobs.values() {
        for token in tokens {
          token.store(true, Ordering::Relaxed);
          cancelled += 1;
        }
      }
    }
  }
  Ok(cancelled)
}

#[tauri::command]
pub async fn script_cancel(payload: ScriptCancelPayload) -> Result<u32, String> {
  cancel_jobs(payload.conversation_id.as_deref())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn conversation_ids_must_be_single_safe_segments() {
    assert!(validate_conversation_id("conv-1").is_ok());
    assert!(validate_conversation_id(&"a".repeat(128)).is_ok());
    assert!(validate_conversation_id("").is_err());
    assert!(validate_conversation_id(&"a".repeat(129)).is_err());
    assert!(validate_conversation_id("../etc").is_err());
    assert!(validate_conversation_id("a/b").is_err());
    assert!(validate_conversation_id("a\\b").is_err());
    assert!(validate_conversation_id("a\nb").is_err());
  }

  #[test]
  fn cancel_signals_every_token_of_a_conversation() {
    let first = Arc::new(AtomicBool::new(false));
    let second = Arc::new(AtomicBool::new(false));
    let other = Arc::new(AtomicBool::new(false));
    register_job("conv-cancel", first.clone());
    register_job("conv-cancel", second.clone());
    register_job("conv-other", other.clone());

    let count = cancel_jobs(Some("conv-cancel")).expect("cancel command");
    assert_eq!(count, 2, "only the named conversation is cancelled");
    assert!(first.load(Ordering::Relaxed));
    assert!(second.load(Ordering::Relaxed));
    deregister_job("conv-cancel", &first);
    deregister_job("conv-cancel", &second);
    deregister_job("conv-other", &other);
    assert!(active_jobs().lock().unwrap().is_empty());
  }
}