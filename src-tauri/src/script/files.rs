//! Granted file host for the embedded script runtime (#325).
//!
//! Platform-neutral on purpose, like the engine: [`ScriptFileHost`] describes
//! what a host can do over the conversation's attached roots, and
//! [`install_bindings`] shapes the Promise-based `files` global. The Android
//! implementation bridges to the `android_directory` plugin (see
//! `super::android_files`); the tests below run a synthetic in-memory tree so
//! the contract - live grants, read-only roots, name-path validation, stable
//! error codes - is provable on the host without a device.
//!
//! Rules this module owns:
//! - A script sees root *names* and relative name paths only. A raw tree URI
//!   or an absolute path never crosses this boundary, in either direction.
//! - Every operation goes to the host; the host (on Android, the plugin)
//!   re-checks the live grant, so a revocation between two calls fails the
//!   next one instead of being cached away.
//! - Mutations on a read-only root are refused before anything changes;
//!   observation (roots, list, read) stays allowed.

use std::sync::Arc;

use rquickjs::{Ctx, Error as JsError, Function, Value};
use serde_json::json;

/// The plugin reads and write caps the bridge mirrors; anything past them is
/// the provider's answer (`too_large`), not something the bridge invents.
const READ_LIMIT_MAX: u64 = 40_000;
const DEFAULT_READ_LIMIT: u64 = 8_000;
const MAX_ROOT_NAME_LEN: usize = 120;
const MAX_REL_PATH_LEN: usize = 240;

/// Stable wire code for one refused operation. The script's rejection and the
/// TS layer switch on these; the plugin's own status vocabulary stays inside
/// the bridge and never reaches the model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileErrorCode {
  InvalidArgument,
  NoRoots,
  RootNotFound,
  AmbiguousRoot,
  ReadOnly,
  NoSuchPath,
  Exists,
  IsAFolder,
  IsAFile,
  Binary,
  Refused,
  Unavailable,
  TooLarge,
}

impl FileErrorCode {
  /// The exact string the script's rejection carries.
  pub fn to_wire(self) -> &'static str {
    match self {
      Self::InvalidArgument => "INVALID_ARGUMENT",
      Self::NoRoots => "NO_ROOTS",
      Self::RootNotFound => "ROOT_NOT_FOUND",
      Self::AmbiguousRoot => "AMBIGUOUS_ROOT",
      Self::ReadOnly => "READ_ONLY",
      Self::NoSuchPath => "NO_SUCH_PATH",
      Self::Exists => "EXISTS",
      Self::IsAFolder => "IS_A_FOLDER",
      Self::IsAFile => "IS_A_FILE",
      Self::Binary => "BINARY",
      Self::Refused => "REFUSED",
      Self::Unavailable => "UNAVAILABLE",
      Self::TooLarge => "TOO_LARGE",
    }
  }
}

/// One refused operation, in the shape the script's rejection carries: a
/// stable code, a human message, the operation it happened on, the path it
/// happened at, and (for root problems) the names that *are* attached. Never
/// a tree URI or an absolute path, in either direction.
#[derive(Clone, Debug, PartialEq)]
pub struct ScriptFileError {
  pub code: FileErrorCode,
  pub message: String,
  pub operation: String,
  pub path: Option<String>,
  pub roots: Option<Vec<String>>,
}

impl ScriptFileError {
  pub fn new(
    code: FileErrorCode,
    message: impl Into<String>,
    operation: impl Into<String>,
  ) -> Self {
    Self {
      code,
      message: message.into(),
      operation: operation.into(),
      path: None,
      roots: None,
    }
  }

  pub fn with_path(mut self, path: impl Into<String>) -> Self {
    self.path = Some(path.into());
    self
  }

  pub fn with_roots(mut self, roots: Vec<String>) -> Self {
    self.roots = Some(roots);
    self
  }
}

fn invalid(operation: &str, message: impl Into<String>) -> ScriptFileError {
  ScriptFileError::new(FileErrorCode::InvalidArgument, message, operation)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
  File,
  Directory,
}

impl EntryKind {
  fn from_wire(raw: Option<&str>) -> Self {
    match raw {
      Some("directory") => Self::Directory,
      _ => Self::File,
    }
  }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WriteMode {
  Create,
  Append,
  Overwrite,
}

impl WriteMode {
  pub(crate) fn as_wire(self) -> &'static str {
    match self {
      Self::Create => "create",
      Self::Append => "append",
      Self::Overwrite => "overwrite",
    }
  }
}

fn parse_write_mode(raw: &str) -> Result<WriteMode, ScriptFileError> {
  match raw.trim().to_ascii_lowercase().as_str() {
    "create" => Ok(WriteMode::Create),
    "append" => Ok(WriteMode::Append),
    "overwrite" => Ok(WriteMode::Overwrite),
    _ => Err(invalid(
      "write",
      format!("'{raw}' is not a write mode; use create, append or overwrite"),
    )),
  }
}

/// One attached folder as a script may see it: a name, never a URI.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptFileRoot {
  pub name: String,
  pub writable: bool,
}

/// One direct child of a listed folder.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptFileEntry {
  pub name: String,
  pub kind: EntryKind,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub size_bytes: Option<u64>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub modified_at: Option<i64>,
}

/// One bounded read of a text file.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptFileRead {
  pub text: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub size_bytes: Option<u64>,
  pub offset: u64,
  pub chars: u64,
  pub truncated: bool,
  pub next_offset: u64,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub mime_type: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptFileWrite {
  pub path: String,
  pub bytes: u64,
  pub mode: WriteMode,
  pub created: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptFileMoved {
  pub path: String,
  pub to: String,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptFileCreated {
  pub path: String,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptFileDeleted {
  pub path: String,
  pub kind: EntryKind,
}

/// What a host can do over one conversation's attached roots. Every method
/// re-checks the live grant on the host side; nothing is cached across calls,
/// so a revocation between two operations fails the next one.
pub trait ScriptFileHost: Send + Sync {
  fn list_roots(&self) -> Result<Vec<ScriptFileRoot>, ScriptFileError>;
  fn list(&self, root: &str, path: &str) -> Result<Vec<ScriptFileEntry>, ScriptFileError>;
  fn read(
    &self,
    root: &str,
    path: &str,
    offset: u64,
    limit: u64,
  ) -> Result<ScriptFileRead, ScriptFileError>;
  fn write(
    &self,
    root: &str,
    path: &str,
    content: &str,
    mode: WriteMode,
  ) -> Result<ScriptFileWrite, ScriptFileError>;
  fn rename(&self, root: &str, path: &str, new_name: &str)
    -> Result<ScriptFileMoved, ScriptFileError>;
  fn move_path(
    &self,
    root: &str,
    path: &str,
    to: &str,
  ) -> Result<ScriptFileMoved, ScriptFileError>;
  fn mkdir(&self, root: &str, path: &str) -> Result<ScriptFileCreated, ScriptFileError>;
  fn delete(&self, root: &str, path: &str) -> Result<ScriptFileDeleted, ScriptFileError>;
}

// ---------------------------------------------------------------------------
// Argument validation: root names and relative name paths only.
// ---------------------------------------------------------------------------

/// A root is addressed by the name `files.listRoots()` reported - one name,
/// never a path, a URI or a control character.
fn validate_root_name(raw: &str) -> Result<String, ScriptFileError> {
  let trimmed = raw.trim();
  if trimmed.is_empty() || trimmed.chars().count() > MAX_ROOT_NAME_LEN {
    return Err(invalid(
      "argument",
      "a root name of 1 to 120 characters is required",
    ));
  }
  if trimmed.contains('/')
    || trimmed.contains('\\')
    || trimmed.contains('／')
    || trimmed.chars().any(char::is_control)
  {
    return Err(invalid(
      "argument",
      "a root is a single name; use a name files.listRoots() reported",
    ));
  }
  Ok(trimmed.to_string())
}

/// A path is relative to the root: non-empty segments separated by `/`, never
/// `.`, `..`, an absolute path or a control character. Returns the normalized
/// path so what the host sees is what the result reports.
fn validate_rel_path(raw: &str, required: bool) -> Result<String, ScriptFileError> {
  let trimmed = raw.trim();
  if trimmed.is_empty() {
    return if required {
      Err(invalid(
        "argument",
        "a relative name path is required, like 'notes/2026.md'",
      ))
    } else {
      Ok(String::new())
    };
  }
  if trimmed.chars().count() > MAX_REL_PATH_LEN {
    return Err(invalid("argument", "a path of up to 240 characters is required"));
  }
  if trimmed.contains('\\')
    || trimmed.contains('／')
    || trimmed.chars().any(char::is_control)
  {
    return Err(invalid(
      "argument",
      "path segments are separated by '/' only",
    ));
  }
  let mut normalized = Vec::new();
  for segment in trimmed.split('/') {
    let segment = segment.trim();
    if segment.is_empty() || segment == "." || segment == ".." {
      return Err(invalid(
        "argument",
        "a path is relative to the root: no empty segments, '.' or '..'",
      ));
    }
    normalized.push(segment.to_string());
  }
  Ok(normalized.join("/"))
}

// ---------------------------------------------------------------------------
// Plugin receipt mapping: one home for the directory plugin's status
// vocabulary. An unknown status is UNAVAILABLE, never a silent success.
// ---------------------------------------------------------------------------

fn path_of(receipt: &serde_json::Value) -> Option<String> {
  receipt
    .get("path")
    .and_then(|value| value.as_str())
    .map(str::to_string)
}

fn roots_of(receipt: &serde_json::Value) -> Option<Vec<String>> {
  let roots = receipt.get("roots")?.as_array()?;
  let names: Vec<String> = roots
    .iter()
    .filter_map(|value| value.as_str().map(str::to_string))
    .collect();
  if names.is_empty() { None } else { Some(names) }
}

/// Maps one plugin status receipt to the stable error the script carries. The
/// message says what to do next; the code is what the model's retry logic (or
/// the user's next prompt) switches on.
fn error_for_status(
  status: &str,
  receipt: &serde_json::Value,
  operation: &str,
) -> ScriptFileError {
  let code = match status {
    "none" => FileErrorCode::NoRoots,
    "root_not_found" => FileErrorCode::RootNotFound,
    "ambiguous" => FileErrorCode::AmbiguousRoot,
    "read_only" => FileErrorCode::ReadOnly,
    "no_path" | "no_such_file" | "no_such_path" => FileErrorCode::NoSuchPath,
    "exists" => FileErrorCode::Exists,
    "not_a_file" | "is_a_folder" => FileErrorCode::IsAFolder,
    "not_a_folder" | "is_a_file" => FileErrorCode::IsAFile,
    "binary" => FileErrorCode::Binary,
    "refused" => FileErrorCode::Refused,
    "too_large" => FileErrorCode::TooLarge,
    "unavailable" | "revoked" => FileErrorCode::Unavailable,
    other => {
      let mut unknown = ScriptFileError::new(
        FileErrorCode::Unavailable,
        format!("the folder provider answered '{other}'"),
        operation,
      );
      if let Some(path) = path_of(receipt) {
        unknown.path = Some(path);
      }
      return unknown;
    }
  };
  let message = match code {
    FileErrorCode::NoRoots => {
      "No folder is authorized for this conversation. Ask the user to attach one from the attachment menu."
    }
    FileErrorCode::RootNotFound => "No attached folder matches that name.",
    FileErrorCode::AmbiguousRoot => "That name matches more than one attached folder.",
    FileErrorCode::ReadOnly => {
      "That folder is attached read-only. Ask the user to allow writing for it before changing anything."
    }
    FileErrorCode::NoSuchPath => "No file or folder at that path inside the attached folder.",
    FileErrorCode::Exists => "Something already exists at that path.",
    FileErrorCode::IsAFolder => "That path is a folder, not a file.",
    FileErrorCode::IsAFile => "That path is a file, not a folder.",
    FileErrorCode::Binary => "That file is not UTF-8 text.",
    FileErrorCode::Refused => "The folder provider refused the operation.",
    FileErrorCode::TooLarge => "The content is larger than the folder provider accepts.",
    FileErrorCode::Unavailable => {
      "The folder provider did not answer; the folder may have been moved, deleted or revoked."
    }
    FileErrorCode::InvalidArgument => "invalid argument",
  };
  let mut error = ScriptFileError::new(code, message, operation);
  if let Some(path) = path_of(receipt) {
    error.path = Some(path);
  }
  if let Some(roots) = roots_of(receipt) {
    error.roots = Some(roots);
  }
  error
}

pub fn map_list_roots_receipt(
  receipt: &serde_json::Value,
) -> Result<Vec<ScriptFileRoot>, ScriptFileError> {
  if let Some(status) = receipt.get("status").and_then(|value| value.as_str()) {
    return Err(error_for_status(status, receipt, "listRoots"));
  }
  let roots = receipt
    .get("roots")
    .and_then(|value| value.as_array())
    .ok_or_else(|| {
      ScriptFileError::new(
        FileErrorCode::Unavailable,
        "the folder provider returned no root list",
        "listRoots",
      )
    })?;
  roots
    .iter()
    .map(|root| {
      Ok(ScriptFileRoot {
        name: root
          .get("name")
          .and_then(|value| value.as_str())
          .unwrap_or("")
          .to_string(),
        writable: root
          .get("writable")
          .and_then(|value| value.as_bool())
          .unwrap_or(false),
      })
    })
    .collect()
}

fn status_of(receipt: &serde_json::Value) -> Option<&str> {
  receipt.get("status").and_then(|value| value.as_str())
}

pub fn map_list_receipt(
  receipt: &serde_json::Value,
  operation: &str,
) -> Result<Vec<ScriptFileEntry>, ScriptFileError> {
  match status_of(receipt) {
    Some("ready") => {}
    Some(status) => return Err(error_for_status(status, receipt, operation)),
    None => {
      return Err(ScriptFileError::new(
        FileErrorCode::Unavailable,
        "the folder provider returned no listing",
        operation,
      ))
    }
  }
  let entries = receipt
    .get("entries")
    .and_then(|value| value.as_array())
    .ok_or_else(|| {
      ScriptFileError::new(
        FileErrorCode::Unavailable,
        "the folder provider returned no entries",
        operation,
      )
    })?;
  entries
    .iter()
    .map(|entry| {
      Ok(ScriptFileEntry {
        name: entry
          .get("name")
          .and_then(|value| value.as_str())
          .unwrap_or("")
          .to_string(),
        kind: EntryKind::from_wire(entry.get("kind").and_then(|value| value.as_str())),
        size_bytes: entry.get("sizeBytes").and_then(|value| value.as_u64()),
        modified_at: entry.get("modifiedAt").and_then(|value| value.as_i64()),
      })
    })
    .collect()
}

pub fn map_read_receipt(
  receipt: &serde_json::Value,
  operation: &str,
) -> Result<ScriptFileRead, ScriptFileError> {
  match status_of(receipt) {
    Some("file") => {}
    Some(status) => return Err(error_for_status(status, receipt, operation)),
    None => {
      return Err(ScriptFileError::new(
        FileErrorCode::Unavailable,
        "the folder provider returned no file",
        operation,
      ))
    }
  }
  Ok(ScriptFileRead {
    text: receipt
      .get("text")
      .and_then(|value| value.as_str())
      .unwrap_or("")
      .to_string(),
    size_bytes: receipt.get("sizeBytes").and_then(|value| value.as_u64()),
    offset: receipt.get("offset").and_then(|value| value.as_u64()).unwrap_or(0),
    chars: receipt.get("chars").and_then(|value| value.as_u64()).unwrap_or(0),
    truncated: receipt
      .get("truncated")
      .and_then(|value| value.as_bool())
      .unwrap_or(false),
    next_offset: receipt
      .get("nextOffset")
      .and_then(|value| value.as_u64())
      .unwrap_or(0),
    mime_type: receipt
      .get("mimeType")
      .and_then(|value| value.as_str())
      .map(str::to_string),
  })
}

pub fn map_write_receipt(
  receipt: &serde_json::Value,
  operation: &str,
) -> Result<ScriptFileWrite, ScriptFileError> {
  match status_of(receipt) {
    Some("written") => {}
    Some(status) => return Err(error_for_status(status, receipt, operation)),
    None => {
      return Err(ScriptFileError::new(
        FileErrorCode::Unavailable,
        "the folder provider returned no write result",
        operation,
      ))
    }
  }
  let mode = receipt
    .get("mode")
    .and_then(|value| value.as_str())
    .and_then(|raw| parse_write_mode(raw).ok())
    .unwrap_or(WriteMode::Create);
  Ok(ScriptFileWrite {
    path: path_of(receipt).unwrap_or_default(),
    bytes: receipt.get("bytes").and_then(|value| value.as_u64()).unwrap_or(0),
    mode,
    created: receipt
      .get("created")
      .and_then(|value| value.as_bool())
      .unwrap_or(false),
  })
}

pub fn map_rename_receipt(
  receipt: &serde_json::Value,
  operation: &str,
) -> Result<ScriptFileMoved, ScriptFileError> {
  match status_of(receipt) {
    Some("renamed") => {}
    Some(status) => return Err(error_for_status(status, receipt, operation)),
    None => {
      return Err(ScriptFileError::new(
        FileErrorCode::Unavailable,
        "the folder provider returned no rename result",
        operation,
      ))
    }
  }
  Ok(ScriptFileMoved {
    path: path_of(receipt).unwrap_or_default(),
    to: receipt
      .get("to")
      .and_then(|value| value.as_str())
      .unwrap_or("")
      .to_string(),
  })
}

pub fn map_move_receipt(
  receipt: &serde_json::Value,
  operation: &str,
) -> Result<ScriptFileMoved, ScriptFileError> {
  match status_of(receipt) {
    Some("moved") => {}
    Some(status) => return Err(error_for_status(status, receipt, operation)),
    None => {
      return Err(ScriptFileError::new(
        FileErrorCode::Unavailable,
        "the folder provider returned no move result",
        operation,
      ))
    }
  }
  Ok(ScriptFileMoved {
    path: path_of(receipt).unwrap_or_default(),
    to: receipt
      .get("to")
      .and_then(|value| value.as_str())
      .unwrap_or("")
      .to_string(),
  })
}

pub fn map_mkdir_receipt(
  receipt: &serde_json::Value,
  operation: &str,
) -> Result<ScriptFileCreated, ScriptFileError> {
  match status_of(receipt) {
    Some("created") => {}
    Some(status) => return Err(error_for_status(status, receipt, operation)),
    None => {
      return Err(ScriptFileError::new(
        FileErrorCode::Unavailable,
        "the folder provider returned no mkdir result",
        operation,
      ))
    }
  }
  Ok(ScriptFileCreated {
    path: path_of(receipt).unwrap_or_default(),
  })
}

pub fn map_delete_receipt(
  receipt: &serde_json::Value,
  operation: &str,
) -> Result<ScriptFileDeleted, ScriptFileError> {
  match status_of(receipt) {
    Some("deleted") => {}
    Some(status) => return Err(error_for_status(status, receipt, operation)),
    None => {
      return Err(ScriptFileError::new(
        FileErrorCode::Unavailable,
        "the folder provider returned no delete result",
        operation,
      ))
    }
  }
  Ok(ScriptFileDeleted {
    path: path_of(receipt).unwrap_or_default(),
    kind: EntryKind::from_wire(receipt.get("kind").and_then(|value| value.as_str())),
  })
}

// ---------------------------------------------------------------------------
// The `files` global: Promise-based, envelope-answerd, argument-validated.
// ---------------------------------------------------------------------------

fn text_of(value: &Value, name: &str, operation: &str) -> Result<String, ScriptFileError> {
  match value.as_string() {
    Some(text) => text.to_string().map_err(|error| {
      ScriptFileError::new(
        FileErrorCode::Unavailable,
        format!("could not read the '{name}' argument: {error}"),
        operation,
      )
    }),
    None if value.is_undefined() || value.is_null() => {
      Err(invalid(operation, format!("'{name}' is required")))
    }
    None => Err(invalid(
      operation,
      format!("'{name}' must be a string"),
    )),
  }
}

fn root_arg(value: &Value, operation: &str) -> Result<String, ScriptFileError> {
  let raw = text_of(value, "root", operation)?;
  validate_root_name(&raw)
}

fn path_arg(value: &Value, required: bool, operation: &str) -> Result<String, ScriptFileError> {
  if value.is_undefined() || value.is_null() {
    return if required {
      Err(invalid(
        operation,
        "'path' is required; it is a name path like 'notes/2026.md', relative to the root",
      ))
    } else {
      Ok(String::new())
    };
  }
  let raw = text_of(value, "path", operation)?;
  validate_rel_path(&raw, required)
}

fn number_arg(value: &Value, name: &str, default: u64, operation: &str) -> Result<u64, ScriptFileError> {
  if value.is_undefined() || value.is_null() {
    return Ok(default);
  }
  match value.as_number() {
    // Negative and fractional inputs are coerced, the way the plugin coerces
    // them, so a stale snippet cannot turn into a refused call.
    Some(number) if number.is_finite() => Ok(number.max(0.0).floor() as u64),
    _ => Err(invalid(
      operation,
      format!("'{name}' must be a number"),
    )),
  }
}

fn content_arg(value: &Value, operation: &str) -> Result<String, ScriptFileError> {
  if let Some(text) = value.as_string() {
    return text.to_string().map_err(|error| {
      ScriptFileError::new(
        FileErrorCode::Unavailable,
        format!("could not read the 'content' argument: {error}"),
        operation,
      )
    });
  }
  if let Some(number) = value.as_number() {
    return Ok(format_number(number));
  }
  Err(invalid(
    operation,
    "'content' is required and must be text or a number",
  ))
}

fn format_number(number: f64) -> String {
  if number.fract() == 0.0 && number.abs() < 9.2e18 {
    format!("{}", number as i64)
  } else {
    format!("{number}")
  }
}

fn mode_arg(value: &Value, operation: &str) -> Result<WriteMode, ScriptFileError> {
  if value.is_undefined() || value.is_null() {
    return Ok(WriteMode::Create);
  }
  let raw = text_of(value, "mode", operation)?;
  parse_write_mode(&raw)
}

fn name_arg(value: &Value, operation: &str) -> Result<String, ScriptFileError> {
  let raw = text_of(value, "newName", operation)?;
  let trimmed = raw.trim();
  if trimmed.is_empty() {
    return Err(invalid(operation, "'newName' is required"));
  }
  if trimmed.contains('/')
    || trimmed.contains('\\')
    || trimmed.contains('／')
    || trimmed.chars().any(char::is_control)
    || trimmed.chars().count() > MAX_ROOT_NAME_LEN
  {
    return Err(invalid(
      operation,
      "'newName' is a single name, not a path",
    ));
  }
  Ok(trimmed.to_string())
}

/// Wraps one host call into the envelope the preamble settles. A host refusal
/// is an `ok: false` envelope, never a thrown JS error: the script's rejection
/// handler gets the structured error, and an unexpected host fault (a
/// serialization failure) is the only thing thrown.
fn answer<T: serde::Serialize>(result: Result<T, ScriptFileError>) -> rquickjs::Result<String> {
  let envelope = match result {
    Ok(value) => match serde_json::to_value(value) {
      Ok(value) => json!({ "ok": true, "value": value }),
      Err(error) => {
        return Err(JsError::new_into_js_message(
          "script",
          "files",
          error.to_string(),
        ))
      }
    },
    Err(error) => json!({
      "ok": false,
      "code": error.code.to_wire(),
      "message": error.message,
      "operation": error.operation,
      "path": error.path,
      "roots": error.roots,
    }),
  };
  serde_json::to_string(&envelope)
    .map_err(|error| JsError::new_into_js_message("script", "files", error.to_string()))
}

fn list_op(
  host: &Arc<dyn ScriptFileHost>,
  root: &Value,
  path: &Value,
) -> Result<Vec<ScriptFileEntry>, ScriptFileError> {
  let root = root_arg(root, "list")?;
  let path = path_arg(path, false, "list")?;
  host.list(&root, &path)
}

fn read_op(
  host: &Arc<dyn ScriptFileHost>,
  root: &Value,
  path: &Value,
  offset: &Value,
  limit: &Value,
) -> Result<ScriptFileRead, ScriptFileError> {
  let root = root_arg(root, "read")?;
  let path = path_arg(path, true, "read")?;
  let offset = number_arg(offset, "offset", 0, "read")?;
  let limit = number_arg(limit, "limit", DEFAULT_READ_LIMIT, "read")?.clamp(1, READ_LIMIT_MAX);
  host.read(&root, &path, offset, limit)
}

fn write_op(
  host: &Arc<dyn ScriptFileHost>,
  root: &Value,
  path: &Value,
  content: &Value,
  mode: &Value,
) -> Result<ScriptFileWrite, ScriptFileError> {
  let root = root_arg(root, "write")?;
  let path = path_arg(path, true, "write")?;
  let content = content_arg(content, "write")?;
  let mode = mode_arg(mode, "write")?;
  host.write(&root, &path, &content, mode)
}

fn rename_op(
  host: &Arc<dyn ScriptFileHost>,
  root: &Value,
  path: &Value,
  new_name: &Value,
) -> Result<ScriptFileMoved, ScriptFileError> {
  let root = root_arg(root, "rename")?;
  let path = path_arg(path, true, "rename")?;
  let name = name_arg(new_name, "rename")?;
  host.rename(&root, &path, &name)
}

fn move_op(
  host: &Arc<dyn ScriptFileHost>,
  root: &Value,
  path: &Value,
  to: &Value,
) -> Result<ScriptFileMoved, ScriptFileError> {
  let root = root_arg(root, "move")?;
  let path = path_arg(path, true, "move")?;
  let to = path_arg(to, true, "move")?;
  host.move_path(&root, &path, &to)
}

fn mkdir_op(
  host: &Arc<dyn ScriptFileHost>,
  root: &Value,
  path: &Value,
) -> Result<ScriptFileCreated, ScriptFileError> {
  let root = root_arg(root, "mkdir")?;
  let path = path_arg(path, true, "mkdir")?;
  host.mkdir(&root, &path)
}

fn delete_op(
  host: &Arc<dyn ScriptFileHost>,
  root: &Value,
  path: &Value,
) -> Result<ScriptFileDeleted, ScriptFileError> {
  let root = root_arg(root, "delete")?;
  let path = path_arg(path, true, "delete")?;
  host.delete(&root, &path)
}

const FILES_PREAMBLE: &str = r#"(function () {
  function settle(run) {
    var raw;
    try { raw = run(); } catch (error) { return Promise.reject(error); }
    var envelope;
    try { envelope = JSON.parse(raw); } catch (error) { return Promise.reject(error); }
    if (envelope.ok) return Promise.resolve(envelope.value);
    var error = new Error(envelope.message || envelope.code || 'the files host failed');
    error.code = envelope.code;
    if (envelope.operation) error.operation = envelope.operation;
    if (envelope.path) error.path = envelope.path;
    if (envelope.roots) error.roots = envelope.roots;
    return Promise.reject(error);
  }
  globalThis.files = {
    listRoots: function () { return settle(function () { return globalThis.__chatlessFilesListRoots(); }); },
    list: function (root, path) { return settle(function () { return globalThis.__chatlessFilesList(root, path); }); },
    read: function (root, path, offset, limit) { return settle(function () { return globalThis.__chatlessFilesRead(root, path, offset, limit); }); },
    write: function (root, path, content, mode) { return settle(function () { return globalThis.__chatlessFilesWrite(root, path, content, mode); }); },
    rename: function (root, path, newName) { return settle(function () { return globalThis.__chatlessFilesRename(root, path, newName); }); },
    move: function (root, path, to) { return settle(function () { return globalThis.__chatlessFilesMove(root, path, to); }); },
    mkdir: function (root, path) { return settle(function () { return globalThis.__chatlessFilesMkdir(root, path); }); },
    delete: function (root, path) { return settle(function () { return globalThis.__chatlessFilesDelete(root, path); }); },
  };
})();"#;

/// Installs the Promise-based `files` global backed by `host`. Platform-neutral
/// like the engine: the closures validate arguments, call the trait, and answer
/// with a JSON envelope; the preamble turns each envelope into a settled
/// Promise, so a script can chain and a rejection carries the structured error.
pub fn install_bindings<'js>(
  ctx: &Ctx<'js>,
  host: &Arc<dyn ScriptFileHost>,
) -> rquickjs::Result<()> {
  let globals = ctx.globals();

  // Same rule as the engine's other bindings: never capture a Ctx; each
  // closure owns an Arc clone of the host, block-scoped so no binding is
  // cloned twice after being moved.
  {
    let host = Arc::clone(host);
    globals.set(
      "__chatlessFilesListRoots",
      Function::new(ctx.clone(), move || -> rquickjs::Result<String> {
        answer(host.list_roots())
      })?,
    )?;
  }
  {
    let host = Arc::clone(host);
    globals.set(
      "__chatlessFilesList",
      Function::new(
        ctx.clone(),
        move |root: Value, path: Value| -> rquickjs::Result<String> {
          answer(list_op(&host, &root, &path))
        },
      )?,
    )?;
  }
  {
    let host = Arc::clone(host);
    globals.set(
      "__chatlessFilesRead",
      Function::new(
        ctx.clone(),
        move |root: Value, path: Value, offset: Value, limit: Value| -> rquickjs::Result<String> {
          answer(read_op(&host, &root, &path, &offset, &limit))
        },
      )?,
    )?;
  }
  {
    let host = Arc::clone(host);
    globals.set(
      "__chatlessFilesWrite",
      Function::new(
        ctx.clone(),
        move |root: Value, path: Value, content: Value, mode: Value| -> rquickjs::Result<String> {
          answer(write_op(&host, &root, &path, &content, &mode))
        },
      )?,
    )?;
  }
  {
    let host = Arc::clone(host);
    globals.set(
      "__chatlessFilesRename",
      Function::new(
        ctx.clone(),
        move |root: Value, path: Value, new_name: Value| -> rquickjs::Result<String> {
          answer(rename_op(&host, &root, &path, &new_name))
        },
      )?,
    )?;
  }
  {
    let host = Arc::clone(host);
    globals.set(
      "__chatlessFilesMove",
      Function::new(
        ctx.clone(),
        move |root: Value, path: Value, to: Value| -> rquickjs::Result<String> {
          answer(move_op(&host, &root, &path, &to))
        },
      )?,
    )?;
  }
  {
    let host = Arc::clone(host);
    globals.set(
      "__chatlessFilesMkdir",
      Function::new(
        ctx.clone(),
        move |root: Value, path: Value| -> rquickjs::Result<String> {
          answer(mkdir_op(&host, &root, &path))
        },
      )?,
    )?;
  }
  {
    let host = Arc::clone(host);
    globals.set(
      "__chatlessFilesDelete",
      Function::new(
        ctx.clone(),
        move |root: Value, path: Value| -> rquickjs::Result<String> {
          answer(delete_op(&host, &root, &path))
        },
      )?,
    )?;
  }

  ctx.eval::<(), _>(FILES_PREAMBLE)?;
  Ok(())
}

// ---------------------------------------------------------------------------
// Tests first (TDD): the suite below is the contract for the implementation
// that follows in this file.
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
  use std::collections::{BTreeMap, BTreeSet};
  use std::sync::atomic::{AtomicBool, Ordering};
  use std::sync::{Arc, Mutex};
  use std::time::{Duration, Instant};

  use super::*;
  use crate::script::engine::{self, ScriptLimits, ScriptRunReceipt};

  // -- Synthetic in-memory host ------------------------------------------

  /// Models a revocation landing between two operations of one script: the
  /// script cannot observe the UI revoking, so the fake does it for them.
  #[derive(Clone, Copy, PartialEq, Eq)]
  enum Revoke {
    WriteGrant,
    Root,
  }

  #[derive(Default)]
  struct FakeRoot {
    name: String,
    writable: bool,
    files: BTreeMap<String, String>,
    dirs: BTreeSet<String>,
  }

  #[derive(Default)]
  struct FakeState {
    roots: Vec<FakeRoot>,
    ops: usize,
  }

  struct FakeHost {
    state: Mutex<FakeState>,
    calls: Mutex<Vec<String>>,
    /// `(ordinal, kind)`: the revocation lands at the start of the Nth host
    /// call, so calls `1..N` see the granted state and call `N` onward see
    /// the revoked one - a revocation landing between two operations of one
    /// script, which the script itself cannot observe.
    revoke_after: Option<(usize, Revoke)>,
  }

  impl FakeHost {
    fn with_roots(roots: Vec<(&str, bool)>) -> Arc<Self> {
      Arc::new(Self {
        state: Mutex::new(FakeState {
          roots: roots
            .into_iter()
            .map(|(name, writable)| FakeRoot {
              name: name.to_string(),
              writable,
              ..FakeRoot::default()
            })
            .collect(),
          ops: 0,
        }),
        calls: Mutex::new(Vec::new()),
        revoke_after: None,
      })
    }

    fn revoking(ordinal: usize, kind: Revoke) -> Arc<Self> {
      Arc::new(Self {
        state: Mutex::new(FakeState {
          roots: vec![FakeRoot {
            name: "Notes".to_string(),
            writable: true,
            ..FakeRoot::default()
          }],
          ops: 0,
        }),
        calls: Mutex::new(Vec::new()),
        revoke_after: Some((ordinal, kind)),
      })
    }

    fn put_file(self: &Arc<Self>, root: &str, path: &str, content: &str) {
      let mut state = self.state.lock().unwrap();
      let entry = state
        .roots
        .iter_mut()
        .find(|r| r.name == root)
        .expect("root exists");
      entry.files.insert(path.to_string(), content.to_string());
      let mut parent = parent_of(path);
      while !parent.is_empty() {
        entry.dirs.insert(parent.to_string());
        parent = parent_of(parent);
      }
    }

    fn seed_dirs(self: &Arc<Self>, root: &str, dirs: &[&str]) {
      let mut state = self.state.lock().unwrap();
      let entry = state.roots.iter_mut().find(|r| r.name == root).unwrap();
      for dir in dirs {
        entry.dirs.insert(dir.to_string());
      }
    }

    fn call_log(self: &Arc<Self>) -> Vec<String> {
      self.calls.lock().unwrap().clone()
    }

    fn record(&self, op: &str) {
      self.calls.lock().unwrap().push(op.to_string());
      let mut state = self.state.lock().unwrap();
      state.ops += 1;
      if let Some((ordinal, kind)) = self.revoke_after {
        if state.ops >= ordinal {
          match kind {
            Revoke::WriteGrant => {
              for root in &mut state.roots {
                root.writable = false;
              }
            }
            Revoke::Root => state.roots.clear(),
          }
        }
      }
    }

    fn find_root<'a>(&self, state: &'a FakeState, name: &str) -> Option<&'a FakeRoot> {
      state
        .roots
        .iter()
        .find(|root| root.name.eq_ignore_ascii_case(name))
    }

    fn find_root_mut<'a>(
      &self,
      state: &'a mut FakeState,
      name: &str,
    ) -> Option<&'a mut FakeRoot> {
      state
        .roots
        .iter_mut()
        .find(|root| root.name.eq_ignore_ascii_case(name))
    }

    fn root_names(&self, state: &FakeState) -> Vec<String> {
      state.roots.iter().map(|root| root.name.clone()).collect()
    }
  }

  fn parent_of(path: &str) -> &str {
    match path.rfind('/') {
      Some(index) => &path[..index],
      None => "",
    }
  }

  fn children_of(root: &FakeRoot, dir: &str) -> Vec<(String, bool)> {
    let prefix = if dir.is_empty() {
      String::new()
    } else {
      format!("{dir}/")
    };
    let mut entries: Vec<(String, bool)> = root
      .dirs
      .iter()
      .filter_map(|dir| dir.strip_prefix(&prefix))
      .filter(|rest| !rest.contains('/'))
      .map(|rest| (rest.to_string(), true))
      .collect();
    entries.extend(
      root.files
        .keys()
        .filter_map(|path| path.strip_prefix(&prefix))
        .filter(|rest| !rest.contains('/'))
        .map(|rest| (rest.to_string(), false)),
    );
    entries.sort();
    entries
  }

  fn missing_root_error(names: &[String], operation: &str) -> ScriptFileError {
    if names.is_empty() {
      ScriptFileError::new(
        FileErrorCode::NoRoots,
        "no folder is authorized for this conversation",
        operation,
      )
    } else {
      ScriptFileError::new(
        FileErrorCode::RootNotFound,
        "no attached folder matches that name",
        operation,
      )
      .with_roots(names.to_vec())
    }
  }

  fn root_error(state: &FakeState, operation: &str) -> ScriptFileError {
    missing_root_error(&root_names_of(state), operation)
  }

  fn root_names_of(state: &FakeState) -> Vec<String> {
    state.roots.iter().map(|root| root.name.clone()).collect()
  }

  impl ScriptFileHost for FakeHost {
    fn list_roots(&self) -> Result<Vec<ScriptFileRoot>, ScriptFileError> {
      self.record("listRoots");
      let state = self.state.lock().unwrap();
      Ok(state
        .roots
        .iter()
        .map(|root| ScriptFileRoot {
          name: root.name.clone(),
          writable: root.writable,
        })
        .collect())
    }

    fn list(&self, root: &str, path: &str) -> Result<Vec<ScriptFileEntry>, ScriptFileError> {
      self.record("list");
      let state = self.state.lock().unwrap();
      let root = self
        .find_root(&state, root)
        .ok_or_else(|| root_error(&state, "list"))?;
      if !path.is_empty() {
        if root.files.contains_key(path) {
          return Err(ScriptFileError::new(
            FileErrorCode::IsAFile,
            "that path is a file",
            "list",
          )
          .with_path(path));
        }
        if !root.dirs.contains(path) {
          return Err(ScriptFileError::new(
            FileErrorCode::NoSuchPath,
            "no file or folder at that path",
            "list",
          )
          .with_path(path));
        }
      }
      Ok(children_of(root, path)
        .into_iter()
        .map(|(name, is_dir)| ScriptFileEntry {
          name,
          kind: if is_dir { EntryKind::Directory } else { EntryKind::File },
          size_bytes: None,
          modified_at: None,
        })
        .collect())
    }

    fn read(
      &self,
      root: &str,
      path: &str,
      offset: u64,
      limit: u64,
    ) -> Result<ScriptFileRead, ScriptFileError> {
      self.record("read");
      let state = self.state.lock().unwrap();
      let root = self
        .find_root(&state, root)
        .ok_or_else(|| root_error(&state, "read"))?;
      let content = root
        .files
        .get(path)
        .ok_or_else(|| {
          ScriptFileError::new(FileErrorCode::NoSuchPath, "no file at that path", "read")
            .with_path(path)
        })?;
      let chars: Vec<char> = content.chars().collect();
      let start = (offset as usize).min(chars.len());
      let end = (start + limit as usize).min(chars.len());
      let text: String = chars[start..end].iter().collect();
      Ok(ScriptFileRead {
        text,
        size_bytes: Some(content.len() as u64),
        offset,
        chars: (end - start) as u64,
        truncated: end < chars.len(),
        // The plugin reports `offset + chars`, not the clamped position: a
        // read past the end stays stable at the requested offset.
        next_offset: offset + (end - start) as u64,
        mime_type: None,
      })
    }

    fn write(
      &self,
      root: &str,
      path: &str,
      content: &str,
      mode: WriteMode,
    ) -> Result<ScriptFileWrite, ScriptFileError> {
      self.record("write");
      let mut state = self.state.lock().unwrap();
      let names = root_names_of(&state);
      let root = self
        .find_root_mut(&mut state, root)
        .ok_or_else(|| missing_root_error(&names, "write"))?;
      if !root.writable {
        return Err(ScriptFileError::new(
          FileErrorCode::ReadOnly,
          "that folder is attached read-only",
          "write",
        )
        .with_path(path));
      }
      if root.dirs.contains(path) {
        return Err(ScriptFileError::new(
          FileErrorCode::IsAFolder,
          "that path is a folder",
          "write",
        )
        .with_path(path));
      }
      let created = !root.files.contains_key(path);
      let existing = root.files.get(path).cloned().unwrap_or_default();
      let body = match mode {
        WriteMode::Create if !created => {
          return Err(ScriptFileError::new(
            FileErrorCode::Exists,
            "something already exists at that path",
            "write",
          )
          .with_path(path));
        }
        WriteMode::Append => format!("{existing}{content}"),
        _ => content.to_string(),
      };
      root.files.insert(path.to_string(), body.clone());
      let mut parent = parent_of(path);
      while !parent.is_empty() {
        root.dirs.insert(parent.to_string());
        parent = parent_of(parent);
      }
      Ok(ScriptFileWrite {
        path: path.to_string(),
        bytes: content.len() as u64,
        mode,
        created,
      })
    }

    fn rename(
      &self,
      root: &str,
      path: &str,
      new_name: &str,
    ) -> Result<ScriptFileMoved, ScriptFileError> {
      self.record("rename");
      let mut state = self.state.lock().unwrap();
      let names = root_names_of(&state);
      let root = self
        .find_root_mut(&mut state, root)
        .ok_or_else(|| missing_root_error(&names, "rename"))?;
      if !root.writable {
        return Err(ScriptFileError::new(
          FileErrorCode::ReadOnly,
          "that folder is attached read-only",
          "rename",
        )
        .with_path(path));
      }
      let content = root
        .files
        .remove(path)
        .ok_or_else(|| {
          ScriptFileError::new(FileErrorCode::NoSuchPath, "no file at that path", "rename")
            .with_path(path)
        })?;
      let target = match parent_of(path) {
        "" => new_name.to_string(),
        parent => format!("{parent}/{new_name}"),
      };
      if root.files.contains_key(&target) || root.dirs.contains(&target) {
        root.files.insert(path.to_string(), content);
        return Err(ScriptFileError::new(
          FileErrorCode::Exists,
          "something already exists at that path",
          "rename",
        )
        .with_path(&target));
      }
      root.files.insert(target.clone(), content);
      Ok(ScriptFileMoved {
        path: path.to_string(),
        to: target,
      })
    }

    fn move_path(
      &self,
      root: &str,
      path: &str,
      to: &str,
    ) -> Result<ScriptFileMoved, ScriptFileError> {
      self.record("move");
      let mut state = self.state.lock().unwrap();
      let names = root_names_of(&state);
      let root = self
        .find_root_mut(&mut state, root)
        .ok_or_else(|| missing_root_error(&names, "move"))?;
      if !root.writable {
        return Err(ScriptFileError::new(
          FileErrorCode::ReadOnly,
          "that folder is attached read-only",
          "move",
        )
        .with_path(path));
      }
      let content = root
        .files
        .remove(path)
        .ok_or_else(|| {
          ScriptFileError::new(FileErrorCode::NoSuchPath, "no file at that path", "move")
            .with_path(path)
        })?;
      let name = path.rsplit('/').next().unwrap_or(path);
      let target = if to.is_empty() {
        name.to_string()
      } else if to == parent_of(path) {
        path.to_string()
      } else {
        format!("{to}/{name}")
      };
      if target != path && (root.files.contains_key(&target) || root.dirs.contains(&target)) {
        root.files.insert(path.to_string(), content);
        return Err(ScriptFileError::new(
          FileErrorCode::Exists,
          "something already exists at that path",
          "move",
        )
        .with_path(&target));
      }
      root.files.insert(target.clone(), content);
      let mut parent = parent_of(&target);
      while !parent.is_empty() {
        root.dirs.insert(parent.to_string());
        parent = parent_of(parent);
      }
      Ok(ScriptFileMoved {
        path: path.to_string(),
        to: target,
      })
    }

    fn mkdir(&self, root: &str, path: &str) -> Result<ScriptFileCreated, ScriptFileError> {
      self.record("mkdir");
      let mut state = self.state.lock().unwrap();
      let names = root_names_of(&state);
      let root = self
        .find_root_mut(&mut state, root)
        .ok_or_else(|| missing_root_error(&names, "mkdir"))?;
      if !root.writable {
        return Err(ScriptFileError::new(
          FileErrorCode::ReadOnly,
          "that folder is attached read-only",
          "mkdir",
        )
        .with_path(path));
      }
      if root.dirs.contains(path) {
        return Err(ScriptFileError::new(
          FileErrorCode::Exists,
          "that folder already exists",
          "mkdir",
        )
        .with_path(path));
      }
      if root.files.contains_key(path) {
        return Err(ScriptFileError::new(
          FileErrorCode::IsAFile,
          "that path is a file",
          "mkdir",
        )
        .with_path(path));
      }
      let mut parent = parent_of(path);
      while !parent.is_empty() {
        if root.files.contains_key(parent) {
          return Err(ScriptFileError::new(
            FileErrorCode::IsAFile,
            "that path is a file",
            "mkdir",
          )
          .with_path(parent));
        }
        root.dirs.insert(parent.to_string());
        parent = parent_of(parent);
      }
      root.dirs.insert(path.to_string());
      Ok(ScriptFileCreated {
        path: path.to_string(),
      })
    }

    fn delete(&self, root: &str, path: &str) -> Result<ScriptFileDeleted, ScriptFileError> {
      self.record("delete");
      let mut state = self.state.lock().unwrap();
      let names = root_names_of(&state);
      let root = self
        .find_root_mut(&mut state, root)
        .ok_or_else(|| missing_root_error(&names, "delete"))?;
      if !root.writable {
        return Err(ScriptFileError::new(
          FileErrorCode::ReadOnly,
          "that folder is attached read-only",
          "delete",
        )
        .with_path(path));
      }
      if let Some(content) = root.files.remove(path) {
        let _ = content;
        return Ok(ScriptFileDeleted {
          path: path.to_string(),
          kind: EntryKind::File,
        });
      }
      if root.dirs.remove(path) {
        root.files
          .retain(|key, _| !key.starts_with(&format!("{path}/")));
        root.dirs.retain(|key| !key.starts_with(&format!("{path}/")));
        return Ok(ScriptFileDeleted {
          path: path.to_string(),
          kind: EntryKind::Directory,
        });
      }
      Err(ScriptFileError::new(
        FileErrorCode::NoSuchPath,
        "no file or folder at that path",
        "delete",
      )
      .with_path(path))
    }
  }

  // -- Harness -------------------------------------------------------------

  fn request(source: &str, host: Option<Arc<dyn ScriptFileHost>>) -> engine::ScriptRunRequest {
    engine::ScriptRunRequest {
      source: source.to_string(),
      limits: ScriptLimits::default(),
      workspace_root: std::env::temp_dir().join("chatless-script-files-test"),
      files: host,
      network: None,
    }
  }

  fn no_cancel() -> Arc<AtomicBool> {
    Arc::new(AtomicBool::new(false))
  }

  fn run_files(source: &str, host: Arc<FakeHost>) -> ScriptRunReceipt {
    engine::run(&request(source, Some(host)), &no_cancel())
  }

  /// A script that reports what a rejected `files` call carried back.
  fn rejection_script(call: &str) -> String {
    let mut source = String::from(call);
    source.push_str(
      ".then(\n\
         function () { return { resolved: true }; },\n\
         function (error) {\n\
           return {\n\
             code: error.code,\n\
             message: error.message,\n\
             path: error.path,\n\
             operation: error.operation,\n\
             roots: error.roots,\n\
           };\n\
         }\n\
       )",
    );
    source
  }

  fn rejected(receipt: &ScriptRunReceipt) -> serde_json::Value {
    assert!(receipt.ok, "run failed: {receipt:?}");
    receipt
      .result
      .clone()
      .expect("the script reported the rejection")
  }

  fn resolved(receipt: &ScriptRunReceipt) -> serde_json::Value {
    assert!(receipt.ok, "run failed: {receipt:?}");
    receipt.result.clone().expect("a result")
  }

  // -- Roots ---------------------------------------------------------------

  #[test]
  fn list_roots_reports_attached_roots_and_write_status() {
    let host = FakeHost::with_roots(vec![("Notes", true), ("Archive", false)]);
    let receipt = run_files("files.listRoots()", host.clone());
    assert_eq!(
      resolved(&receipt),
      serde_json::json!([
        { "name": "Notes", "writable": true },
        { "name": "Archive", "writable": false },
      ]),
      "{receipt:?}"
    );
    // No URI, no absolute path: names only, in both directions.
    assert!(!receipt
      .result
      .as_ref()
      .map(|value| value.to_string())
      .unwrap_or_default()
      .contains("content://"));
  }

  #[test]
  fn no_roots_reports_no_roots_for_operations_and_an_empty_list_for_list_roots() {
    let host = FakeHost::with_roots(vec![]);
    let receipt = run_files("files.listRoots()", host.clone());
    assert_eq!(resolved(&receipt), serde_json::json!([]), "{receipt:?}");

    let receipt = run_files(
      &rejection_script("files.read('Notes', 'a.txt')"),
      host.clone(),
    );
    let error = rejected(&receipt);
    assert_eq!(error["code"], "NO_ROOTS", "{receipt:?}");
    assert_eq!(error["operation"], "read");
  }

  #[test]
  fn unknown_root_reports_root_not_found_with_the_attached_names() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    let receipt = run_files(
      &rejection_script("files.list('Inbox', '')"),
      host.clone(),
    );
    let error = rejected(&receipt);
    assert_eq!(error["code"], "ROOT_NOT_FOUND", "{receipt:?}");
    assert_eq!(error["roots"], serde_json::json!(["Notes"]));
  }

  // -- Read / write ---------------------------------------------------------

  #[test]
  fn read_returns_bounded_text_with_offset_and_limit() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    host.put_file("Notes", "a.txt", "0123456789");
    let receipt = run_files("files.read('Notes', 'a.txt', 2, 4)", host.clone());
    assert_eq!(
      resolved(&receipt),
      serde_json::json!({
        "text": "2345",
        "sizeBytes": 10,
        "offset": 2,
        "chars": 4,
        "truncated": true,
        "nextOffset": 6,
      }),
      "{receipt:?}"
    );
  }

  #[test]
  fn read_past_the_end_is_empty_and_not_truncated() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    host.put_file("Notes", "a.txt", "abc");
    let receipt = run_files("files.read('Notes', 'a.txt', 10, 100)", host);
    let value = resolved(&receipt);
    assert_eq!(value["text"], "", "{receipt:?}");
    assert_eq!(value["truncated"], false, "{receipt:?}");
    assert_eq!(value["nextOffset"], 10, "{receipt:?}");
  }

  #[test]
  fn write_round_trips_create_append_and_overwrite() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    let receipt = run_files(
      "files.write('Notes', 'a.txt', 'one', 'create')\
         .then(function (first) {\
           return files.write('Notes', 'a.txt', '-two', 'append').then(function () { return [first]; });\
         })\
         .then(function (firsts) {\
           return files.write('Notes', 'a.txt', 'final', 'overwrite').then(function () {\
             return files.read('Notes', 'a.txt').then(function (read) {\
               return [firsts[0], read.text];\
             });\
           });\
         })",
      host.clone(),
    );
    assert_eq!(
      resolved(&receipt),
      serde_json::json!([
        { "path": "a.txt", "bytes": 3, "mode": "create", "created": true },
        "final",
      ]),
      "{receipt:?}"
    );
  }

  #[test]
  fn write_of_an_existing_path_with_create_mode_reports_exists() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    host.put_file("Notes", "a.txt", "old");
    let receipt = run_files(
      &rejection_script("files.write('Notes', 'a.txt', 'new', 'create')"),
      host.clone(),
    );
    let error = rejected(&receipt);
    assert_eq!(error["code"], "EXISTS", "{receipt:?}");
    assert_eq!(error["path"], "a.txt");
    assert_eq!(error["operation"], "write");
  }

  #[test]
  fn missing_file_read_reports_no_such_path() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    let receipt = run_files(
      &rejection_script("files.read('Notes', 'ghost.txt')"),
      host.clone(),
    );
    let error = rejected(&receipt);
    assert_eq!(error["code"], "NO_SUCH_PATH", "{receipt:?}");
    assert_eq!(error["path"], "ghost.txt");
  }

  // -- Read-only roots ------------------------------------------------------

  #[test]
  fn read_only_roots_allow_observation_and_refuse_every_mutation() {
    let host = FakeHost::with_roots(vec![("Notes", false)]);
    host.put_file("Notes", "a.txt", "keep me");

    let roots = run_files("files.listRoots()", host.clone());
    assert_eq!(
      resolved(&roots),
      serde_json::json!([{ "name": "Notes", "writable": false }]),
      "{roots:?}"
    );
    let listed = run_files("files.list('Notes', '')", host.clone());
    assert_eq!(
      resolved(&listed),
      serde_json::json!([{ "name": "a.txt", "kind": "file" }]),
      "{listed:?}"
    );
    let read = run_files("files.read('Notes', 'a.txt')", host.clone());
    assert_eq!(resolved(&read)["text"], "keep me", "{read:?}");

    for call in [
      "files.write('Notes', 'b.txt', 'x')",
      "files.rename('Notes', 'a.txt', 'b.txt')",
      "files.move('Notes', 'a.txt', 'sub')",
      "files.mkdir('Notes', 'sub')",
      "files.delete('Notes', 'a.txt')",
    ] {
      let receipt = run_files(&rejection_script(call), host.clone());
      let error = rejected(&receipt);
      assert_eq!(error["code"], "READ_ONLY", "{call} must be refused: {receipt:?}");
    }
    // Nothing changed: the file is still there, untouched.
    let read = run_files("files.read('Notes', 'a.txt')", host);
    assert_eq!(resolved(&read)["text"], "keep me", "{read:?}");
  }

  // -- Validation: nothing malformed reaches the host ------------------------

  #[test]
  fn malformed_root_and_path_arguments_never_reach_the_host() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    let cases = [
      "files.read('', 'a.txt')",
      "files.read('Notes', '')",
      "files.read('Notes')",
      "files.read('No/te', 'a.txt')",
      "files.read('Notes', '/etc/passwd')",
      "files.read('Notes', '../secret')",
      "files.read('Notes', 'a/../../b')",
      "files.read('Notes', 'a//b')",
      "files.read('Notes', 'a/./b')",
      "files.read('Notes', 'a\\b')",
      "files.read('Notes', 'a\0b')",
      "files.rename('Notes', 'a.txt', '')",
      "files.rename('Notes', 'a.txt', 'sub/b.txt')",
      "files.write('Notes', 'a.txt', 'x', 'nope')",
      "files.write('Notes', 'a.txt')",
      "files.list('Notes', 42)",
    ];
    for call in cases {
      let receipt = run_files(&rejection_script(call), host.clone());
      let error = rejected(&receipt);
      assert_eq!(
        error["code"], "INVALID_ARGUMENT",
        "{call} must be refused as invalid: {receipt:?}"
      );
    }
    assert!(
      host.call_log().is_empty(),
      "the host saw calls it should never receive: {:?}",
      host.call_log()
    );
  }

  // -- Traversal and isolation ----------------------------------------------

  #[test]
  fn a_script_cannot_escape_the_root_via_traversal_or_handles() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    host.put_file("Notes", "secret.txt", "inside");
    // The plugin resolves opaque 16-hex handles; the script API must not offer them.
    let receipt = run_files(
      &rejection_script("files.read('Notes', '0123456789abcdef')"),
      host.clone(),
    );
    let error = rejected(&receipt);
    assert_eq!(error["code"], "NO_SUCH_PATH", "{receipt:?}");
    // An absolute path is not a way out either; it is simply not a name path.
    let receipt = run_files(
      &rejection_script("files.write('Notes', '/sdcard/evil.txt', 'x')"),
      host.clone(),
    );
    assert_eq!(rejected(&receipt)["code"], "INVALID_ARGUMENT", "{receipt:?}");
  }

  // -- Unicode names ----------------------------------------------------------

  #[test]
  fn unicode_names_survive_write_list_read_rename_move_and_delete() {
    let host = FakeHost::with_roots(vec![("笔记", true)]);
    let receipt = run_files(
      "files.write('笔记', '报告/2026 年度总结.txt', '内容')\
         .then(function () { return files.write('笔记', '报告/旧文件.txt', 'x'); })\
         .then(function () { return files.list('笔记', '报告'); })\
         .then(function (entries) {\
           return files.rename('笔记', '报告/2026 年度总结.txt', '总结.txt')\
             .then(function () { return files.move('笔记', '报告/总结.txt', '报告/archive'); })\
             .then(function () { return files.delete('笔记', '报告/旧文件.txt'); })\
             .then(function () {\
               return files.read('笔记', '报告/archive/总结.txt').then(function (read) { return [entries, read]; });\
             });\
         })",
      host.clone(),
    );
    let value = resolved(&receipt);
    assert_eq!(
      value[0],
      serde_json::json!([
        { "name": "2026 年度总结.txt", "kind": "file" },
        { "name": "旧文件.txt", "kind": "file" },
      ]),
      "{receipt:?}"
    );
    assert_eq!(value[1]["text"], "内容", "{receipt:?}");
  }

  // -- mkdir / delete ---------------------------------------------------------

  #[test]
  fn mkdir_creates_nested_folders_and_list_shows_them() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    let receipt = run_files(
      "files.mkdir('Notes', 'a/b/c')\
         .then(function () { return files.list('Notes', ''); })\
         .then(function (root) {\
           return files.list('Notes', 'a/b').then(function (deep) { return [root, deep]; });\
         })",
      host.clone(),
    );
    assert_eq!(
      resolved(&receipt),
      serde_json::json!([
        [{ "name": "a", "kind": "directory" }],
        [{ "name": "c", "kind": "directory" }],
      ]),
      "{receipt:?}"
    );
    let receipt = run_files(
      &rejection_script("files.mkdir('Notes', 'a')"),
      host.clone(),
    );
    assert_eq!(rejected(&receipt)["code"], "EXISTS", "{receipt:?}");
  }

  #[test]
  fn mkdir_over_a_file_and_delete_of_a_missing_path_report_clearly() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    host.put_file("Notes", "a.txt", "x");
    let receipt = run_files(
      &rejection_script("files.mkdir('Notes', 'a.txt')"),
      host.clone(),
    );
    assert_eq!(rejected(&receipt)["code"], "IS_A_FILE", "{receipt:?}");

    let receipt = run_files(
      &rejection_script("files.delete('Notes', 'ghost')"),
      host.clone(),
    );
    assert_eq!(rejected(&receipt)["code"], "NO_SUCH_PATH", "{receipt:?}");
  }

  #[test]
  fn delete_removes_a_folder_with_its_contents() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    host.put_file("Notes", "sub/a.txt", "x");
    host.put_file("Notes", "sub/deep/b.txt", "y");
    host.put_file("Notes", "keep.txt", "z");
    let receipt = run_files(
      "files.delete('Notes', 'sub')\
         .then(function (deleted) {\
           return files.list('Notes', '').then(function (rest) { return [deleted, rest]; });\
         })",
      host.clone(),
    );
    assert_eq!(
      resolved(&receipt),
      serde_json::json!([
        { "path": "sub", "kind": "directory" },
        [{ "name": "keep.txt", "kind": "file" }],
      ]),
      "{receipt:?}"
    );
  }

  // -- Revocation while a script runs ------------------------------------------

  #[test]
  fn revoking_the_write_grant_fails_the_next_mutation() {
    // The revocation lands at call 2: the first write runs granted, the next
    // one meets the read-only root.
    let host = FakeHost::revoking(2, Revoke::WriteGrant);
    let receipt = run_files(
      "files.write('Notes', 'a.txt', 'one')\
         .then(function () {\
           return files.write('Notes', 'b.txt', 'two').then(\
             function () { return { resolved: true }; },\
             function (error) { return { code: error.code }; },\
           );\
         })",
      host,
    );
    let value = resolved(&receipt);
    assert_eq!(value, serde_json::json!({ "code": "READ_ONLY" }), "{receipt:?}");
  }

  #[test]
  fn revoking_a_root_fails_the_next_call_even_mid_script() {
    // The revocation lands at call 1: even the first read of the run fails,
    // and the next call sees an empty root list instead of a stale one.
    let host = FakeHost::revoking(1, Revoke::Root);
    let receipt = run_files(
      "files.read('Notes', 'a.txt')\
         .then(\
           function () { return { resolved: true }; },\
           function (error) { return { code: error.code }; },\
         )\
         .then(function (first) {\
           return files.listRoots().then(function (roots) { return [first, roots]; });\
         })",
      host,
    );
    let value = resolved(&receipt);
    // The first read itself fails (revoked before it ran), and the next call
    // sees an empty root list instead of a stale one.
    assert_eq!(
      value,
      serde_json::json!([{ "code": "NO_ROOTS" }, []]),
      "{receipt:?}"
    );
  }

  // -- Cancellation stays alive with the files host installed ------------------

  #[test]
  fn a_cancelled_run_with_the_files_host_reports_cancelled() {
    let cancel = Arc::new(AtomicBool::new(false));
    cancel.store(true, Ordering::Relaxed);
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    let receipt = engine::run(
      &request("files.listRoots()", Some(host)),
      &cancel,
    );
    assert!(receipt.cancelled, "{receipt:?}");
    assert_eq!(
      receipt.error.expect("cancel error").code,
      engine::ScriptErrorCode::Cancelled
    );
  }

  #[test]
  fn a_files_loop_is_still_cancellable() {
    // QuickJS polls the interrupt handler every 10000 counter decrements at
    // loop back-edges and calls, so a loop of fast host calls reaches that
    // checkpoint quickly: the stop signal ends the run instead of outliving
    // it. (A loop dominated by slow native calls notices later - the engine's
    // counter design, unchanged by #325 - and the wall-time limit is the
    // outer bound there.)
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    let cancel = Arc::new(AtomicBool::new(false));
    let token = cancel.clone();
    let handle = std::thread::spawn(move || {
      std::thread::sleep(Duration::from_millis(300));
      token.store(true, Ordering::Relaxed);
    });
    let mut run_request = request("while (true) { files.listRoots(); }", Some(host));
    run_request.limits.timeout_ms = 30_000;
    let started = Instant::now();
    let receipt = engine::run(&run_request, &cancel);
    handle.join().expect("canceller thread");
    assert!(receipt.cancelled, "{receipt:?}");
    assert!(!receipt.timed_out);
    assert!(started.elapsed() < Duration::from_secs(10), "run never returned");
  }

  // -- Coexistence with the #324 globals ---------------------------------------

  #[test]
  fn workspace_clock_and_files_coexist_in_one_run() {
    let host = FakeHost::with_roots(vec![("Notes", true)]);
    host.put_file("Notes", "a.txt", "from root");
    let root = std::env::temp_dir().join(format!(
      "chatless-script-files-coexist-{}",
      std::process::id()
    ));
    std::fs::create_dir_all(&root).expect("workspace root");
    let mut run_request = request(
      "workspace.writeText('w.txt', 'from workspace');\
         clock.now();\
         Promise.all([files.read('Notes', 'a.txt'), workspace.readText('w.txt')])",
      Some(host),
    );
    run_request.workspace_root = root.clone();
    let receipt = engine::run(&run_request, &no_cancel());
    assert!(receipt.ok, "{receipt:?}");
    let value = resolved(&receipt);
    assert_eq!(value[0]["text"], "from root", "{receipt:?}");
    assert_eq!(value[0]["chars"], 9, "{receipt:?}");
    assert_eq!(value[1], "from workspace", "{receipt:?}");
    std::fs::remove_dir_all(&root).ok();
  }

  #[test]
  fn the_files_global_is_absent_without_a_host() {
    let receipt = engine::run(&request("typeof files", None), &no_cancel());
    assert!(receipt.ok, "{receipt:?}");
    assert_eq!(resolved(&receipt), serde_json::json!("undefined"), "{receipt:?}");
  }

  // -- Plugin receipt mapping (the Android bridge's contract) -------------------

  #[test]
  fn every_plugin_status_maps_to_a_stable_error_code() {
    let cases: Vec<(&str, &str)> = vec![
      ("none", "NO_ROOTS"),
      ("root_not_found", "ROOT_NOT_FOUND"),
      ("ambiguous", "AMBIGUOUS_ROOT"),
      ("read_only", "READ_ONLY"),
      ("no_path", "NO_SUCH_PATH"),
      ("no_such_file", "NO_SUCH_PATH"),
      ("no_such_path", "NO_SUCH_PATH"),
      ("exists", "EXISTS"),
      ("not_a_file", "IS_A_FOLDER"),
      ("is_a_folder", "IS_A_FOLDER"),
      ("not_a_folder", "IS_A_FILE"),
      ("is_a_file", "IS_A_FILE"),
      ("binary", "BINARY"),
      ("refused", "REFUSED"),
      ("unavailable", "UNAVAILABLE"),
      ("revoked", "UNAVAILABLE"),
      ("too_large", "TOO_LARGE"),
    ];
    for (status, code) in cases {
      let receipt = serde_json::json!({
        "status": status,
        "path": "a.txt",
        "roots": ["Notes", "Archive"],
      });
      let error = map_read_receipt(&receipt, "read").expect_err("a status is never a result");
      assert_eq!(error.code, code_of(status), "status {status} must map to {code}");
      assert_eq!(error.code.to_wire(), code);
      if matches!(status, "root_not_found" | "ambiguous") {
        assert_eq!(error.roots.as_deref(), Some(&["Notes".to_string(), "Archive".to_string()][..]));
      }
      if !matches!(status, "none" | "root_not_found" | "ambiguous") {
        assert_eq!(error.path.as_deref(), Some("a.txt"));
      }
      assert_eq!(error.operation, "read");
      assert!(!error.message.is_empty());
    }
  }

  fn code_of(status: &str) -> FileErrorCode {
    match status {
      "none" => FileErrorCode::NoRoots,
      "root_not_found" => FileErrorCode::RootNotFound,
      "ambiguous" => FileErrorCode::AmbiguousRoot,
      "read_only" => FileErrorCode::ReadOnly,
      "no_path" | "no_such_file" | "no_such_path" => FileErrorCode::NoSuchPath,
      "exists" => FileErrorCode::Exists,
      "not_a_file" | "is_a_folder" => FileErrorCode::IsAFolder,
      "not_a_folder" | "is_a_file" => FileErrorCode::IsAFile,
      "binary" => FileErrorCode::Binary,
      "refused" => FileErrorCode::Refused,
      "too_large" => FileErrorCode::TooLarge,
      _ => FileErrorCode::Unavailable,
    }
  }

  #[test]
  fn an_unknown_plugin_status_fails_safe_as_unavailable() {
    let receipt = serde_json::json!({ "status": "something_new" });
    let error = map_read_receipt(&receipt, "read").expect_err("unknown is never a result");
    assert_eq!(error.code, FileErrorCode::Unavailable);
    assert!(error.message.contains("something_new"));
  }

  #[test]
  fn success_receipts_map_to_typed_results() {
    let roots = map_list_roots_receipt(&serde_json::json!({
      "roots": [
        { "name": "Notes", "writable": true },
        { "name": "Archive", "writable": false },
      ],
    }))
    .expect("a root list");
    assert_eq!(roots.len(), 2);
    assert_eq!(roots[0].name, "Notes");
    assert!(!roots[1].writable);

    let entries = map_list_receipt(
      &serde_json::json!({
        "status": "ready",
        "path": "notes",
        "entries": [
          { "name": "a.txt", "kind": "file", "mimeType": null, "sizeBytes": 10, "modifiedAt": null },
          { "name": "sub", "kind": "directory" },
        ],
      }),
      "list",
    )
    .expect("a listing");
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].kind, EntryKind::File);
    assert_eq!(entries[0].size_bytes, Some(10));
    assert_eq!(entries[1].kind, EntryKind::Directory);

    let read = map_read_receipt(
      &serde_json::json!({
        "status": "file",
        "path": "a.txt",
        "mimeType": "text/plain",
        "sizeBytes": 100,
        "offset": 10,
        "text": "hello",
        "chars": 5,
        "truncated": true,
        "nextOffset": 15,
      }),
      "read",
    )
    .expect("a read");
    assert_eq!(read.text, "hello");
    assert_eq!(read.size_bytes, Some(100));
    assert_eq!(read.offset, 10);
    assert_eq!(read.chars, 5);
    assert!(read.truncated);
    assert_eq!(read.next_offset, 15);
    assert_eq!(read.mime_type.as_deref(), Some("text/plain"));

    let write = map_write_receipt(
      &serde_json::json!({ "status": "written", "path": "a.txt", "bytes": 5, "mode": "append", "created": false }),
      "write",
    )
    .expect("a write");
    assert_eq!(write.path, "a.txt");
    assert_eq!(write.bytes, 5);
    assert_eq!(write.mode, WriteMode::Append);
    assert!(!write.created);

    let renamed = map_rename_receipt(
      &serde_json::json!({ "status": "renamed", "path": "a.txt", "to": "b.txt", "directory": false }),
      "rename",
    )
    .expect("a rename");
    assert_eq!(renamed.path, "a.txt");
    assert_eq!(renamed.to, "b.txt");

    let moved = map_move_receipt(
      &serde_json::json!({ "status": "moved", "path": "a.txt", "to": "sub/a.txt", "directory": false }),
      "move",
    )
    .expect("a move");
    assert_eq!(moved.to, "sub/a.txt");

    let created = map_mkdir_receipt(
      &serde_json::json!({ "status": "created", "path": "notes/2026" }),
      "mkdir",
    )
    .expect("a mkdir");
    assert_eq!(created.path, "notes/2026");

    let deleted = map_delete_receipt(
      &serde_json::json!({ "status": "deleted", "path": "a.txt", "kind": "file" }),
      "delete",
    )
    .expect("a delete");
    assert_eq!(deleted.path, "a.txt");
    assert_eq!(deleted.kind, EntryKind::File);

    let deleted_dir = map_delete_receipt(
      &serde_json::json!({ "status": "deleted", "path": "sub", "kind": "directory" }),
      "delete",
    )
    .expect("a delete");
    assert_eq!(deleted_dir.kind, EntryKind::Directory);
  }

  #[test]
  fn a_root_list_without_the_roots_array_is_unavailable() {
    let error = map_list_roots_receipt(&serde_json::json!({ "status": "unavailable" }))
      .expect_err("a failure is never a root list");
    assert_eq!(error.code, FileErrorCode::Unavailable);
    let error = map_list_roots_receipt(&serde_json::json!({}))
      .expect_err("an empty receipt is never a root list");
    assert_eq!(error.code, FileErrorCode::Unavailable);
  }

  // -- Argument validation at the host boundary ----------------------------------

  #[test]
  fn root_names_and_paths_are_validated_before_the_host_is_called() {
    assert!(validate_root_name("Notes").is_ok());
    assert!(validate_root_name("").is_err());
    assert!(validate_root_name("  ").is_err());
    assert!(validate_root_name("a/b").is_err());
    assert!(validate_root_name("a\\b").is_err());
    assert!(validate_root_name("a\nb").is_err());
    assert!(validate_root_name(&"n".repeat(121)).is_err());

    assert!(validate_rel_path("a/b.txt", true).is_ok());
    assert!(validate_rel_path("", false).is_ok());
    assert!(validate_rel_path("", true).is_err());
    assert!(validate_rel_path("/etc/passwd", true).is_err());
    assert!(validate_rel_path("../x", true).is_err());
    assert!(validate_rel_path("a/../b", true).is_err());
    assert!(validate_rel_path("a//b", true).is_err());
    assert!(validate_rel_path("./a", true).is_err());
    assert!(validate_rel_path("a/./b", true).is_err());
    assert!(validate_rel_path("a\\b", true).is_err());
    assert!(validate_rel_path("a\0b", true).is_err());
    assert!(validate_rel_path(&"a".repeat(241), true).is_err());
    // A name with spaces and unicode is a name, not a malformed path.
    assert!(validate_rel_path("报告/2026 年度总结.txt", true).is_ok());
  }

  #[test]
  fn write_modes_and_numbers_are_coerced_or_rejected() {
    assert_eq!(parse_write_mode("create"), Ok(WriteMode::Create));
    assert_eq!(parse_write_mode("APPEND"), Ok(WriteMode::Append));
    assert_eq!(parse_write_mode("Overwrite"), Ok(WriteMode::Overwrite));
    assert!(parse_write_mode("nope").is_err());
    assert!(parse_write_mode("").is_err());
  }


}
