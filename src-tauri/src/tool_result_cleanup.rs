//! Confined cleanup of app-generated tool result files.
//!
//! `src/lib/mcp/toolResultAttachments.ts` externalizes large tool outputs to
//! `<app_data>/tool-results/<conversation_id>/<run_id>/result_<uuid-v4>.txt`.
//! When a conversation is deleted - or a legacy orphan run is confirmed on
//! upgrade - the delete path queues the conversation id in the durable table
//! `pending_tool_result_cleanup` (migration 022). This command drains that
//! queue: it reads the queued ids from the app database itself, so callers
//! never pass paths, file names or arbitrary ids.
//!
//! Safety contract:
//! - The command acts only on the pinned main-database pool
//!   ([`TRUSTED_DB_POOL_KEY`]); a caller never supplies a database, so
//!   cleanup authority cannot be aimed at another file.
//! - A queued id is only acted on when the conversation no longer exists in
//!   `conversations`; live or re-created conversations are skipped and stay
//!   queued. The liveness re-check and the queue acknowledgement run inside
//!   one per-id `BEGIN IMMEDIATE` write transaction, so a conversation
//!   re-created mid-drain cannot have its fresh files removed, and two
//!   concurrent drains cannot acknowledge the same row differently. The lock
//!   is never held across the whole queue.
//! - Ids must be a single safe path segment (alnum/`_`/`-`, no dots, no
//!   separators); anything else is rejected and stays queued.
//! - Symlinks and Windows junctions/reparse points are never followed and
//!   never deleted: at the `tool-results` root that aborts the whole drain,
//!   at a conversation directory it blocks that id, and linked or unexpected
//!   entries inside are preserved untouched.
//! - Only regular files named exactly `result_<uuid-v4 lowercase>.txt` at
//!   `tool-results/<conversation_id>/<run_id>/` are deleted. Directories are
//!   removed only when empty (`std::fs::remove_dir`), so unrelated files
//!   always survive. There is no recursive deletion of arbitrary paths.
//! - The queue row is deleted only after the conversation's generated files
//!   are gone; any failure leaves the row queued so a later drain retries it
//!   (the whole drain is idempotent). Failure text stays free of raw
//!   filesystem paths and OS error details: the report crosses to the UI.

use sqlx::SqlitePool;
use std::path::Path;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_sql::{DbInstances, DbPool};

/// The only pool this command may act on: the app's main database, pinned to
/// the plugin's preloaded connection (`plugins.sql.preload` in
/// `src-tauri/tauri.conf.json`, matching `DATABASE_CONFIG.MAIN_DATABASE` in
/// `src/lib/config/database.ts`). Callers never choose the database.
const TRUSTED_DB_POOL_KEY: &str = "sqlite:mychat.db";

/// Liveness probe for a queued id. On macOS and Windows the filesystem is
/// case-insensitive, so a queued id differing from a live conversation only
/// in case would resolve to the same directory; NOCASE keeps the skip
/// honest there. Linux compares exactly.
#[cfg(any(target_os = "macos", windows))]
const LIVENESS_SQL: &str = "SELECT 1 FROM conversations WHERE id = ? COLLATE NOCASE LIMIT 1";
#[cfg(not(any(target_os = "macos", windows)))]
const LIVENESS_SQL: &str = "SELECT 1 FROM conversations WHERE id = ? LIMIT 1";

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CleanupFailure {
  pub conversation_id: String,
  pub error: String,
  /// False for deterministic rejections (unsafe id, symlinked directory):
  /// a later drain meets the same state. True for I/O or database errors
  /// worth retrying.
  pub retryable: bool,
}

#[derive(serde::Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolResultCleanupReport {
  /// False until migration 022 creates the queue table; there is nothing to drain.
  pub queue_present: bool,
  /// Queued ids whose generated files are gone and whose queue row was deleted.
  pub cleaned: usize,
  pub files_deleted: usize,
  pub dirs_removed: usize,
  /// Conversation still exists (re-created or racing a delete); files untouched, row kept.
  pub skipped_live: Vec<String>,
  /// Ids that could not be cleaned: rejected as unsafe (row kept, retry will
  /// not help) or hit an I/O/database error (row kept, retry later may pass).
  pub failed: Vec<CleanupFailure>,
}

/// Why a single conversation's cleanup could not complete. The distinction is
/// reported as `retryable` so the drain's caller can tell a permanent
/// rejection from a transient failure without parsing messages.
#[derive(Debug)]
struct CleanupError {
  retryable: bool,
  message: String,
}

impl CleanupError {
  fn rejected(message: impl Into<String>) -> CleanupError {
    CleanupError {
      retryable: false,
      message: message.into(),
    }
  }

  fn transient(message: impl Into<String>) -> CleanupError {
    CleanupError {
      retryable: true,
      message: message.into(),
    }
  }
}

/// A queued id is only usable as a path when it cannot traverse or escape:
/// conversation ids look like `conv_<ms>_<rand>` and run ids are uuid v4, so
/// allowing alphanumerics plus `_`/`-` and excluding dots outright makes `.`
/// and `..` unrepresentable. Non-ASCII and control characters are rejected.
fn is_safe_path_segment(segment: &str) -> bool {
  !segment.is_empty()
    && segment.len() <= 128
    && segment
      .chars()
      .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn is_lower_hex(s: &str, len: usize) -> bool {
  s.len() == len
    && s
      .bytes()
      .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// True for anything that must not be traversed or deleted as if it were a
/// plain file or directory: symlinks everywhere, and on Windows also
/// junctions/other reparse points, which `file_type().is_symlink()` alone
/// may not classify. The `cfg(windows)` half is compiled by Windows CI or a
/// `cargo check --target x86_64-pc-windows-msvc`; it went uncompiled on the
/// Linux hosts used for development.
fn is_unsafe_link(meta: &std::fs::Metadata) -> bool {
  if meta.file_type().is_symlink() {
    return true;
  }
  #[cfg(windows)]
  {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
      return true;
    }
  }
  false
}

/// True for `result_<uuid-v4 lowercase>.txt` - the exact shape
/// `externalizeLargeToolResult` writes (`result_${generateId()}.txt`,
/// `generateId` in `src/lib/utils/id.ts` is a uuid v4). Keep in sync with
/// that writer; a naming change here and there must move together.
fn is_generated_result_file(name: &str) -> bool {
  let Some(stem) = name
    .strip_prefix("result_")
    .and_then(|s| s.strip_suffix(".txt"))
  else {
    return false;
  };
  let parts: Vec<&str> = stem.split('-').collect();
  if parts.len() != 5 {
    return false;
  }
  is_lower_hex(parts[0], 8)
    && is_lower_hex(parts[1], 4)
    && is_lower_hex(parts[2], 4)
    && is_lower_hex(parts[3], 4)
    && is_lower_hex(parts[4], 12)
    && parts[2].starts_with('4')
    && matches!(parts[3].chars().next(), Some('8' | '9' | 'a' | 'b'))
}

#[derive(Debug)]
struct ConversationCleanup {
  files_deleted: usize,
  dirs_removed: usize,
}

/// Deletes the app-generated result files under
/// `<tool_results_root>/<conversation_id>`. Ok means every generated file is
/// gone (or was never there) and the queue row may be dropped; Err is an
/// I/O-level failure the caller retries later. Symlinks and unexpected
/// entries are preserved and never followed; nothing outside the validated
/// conversation directory is ever touched.
fn cleanup_conversation_dir(
  tool_results_root: &Path,
  conversation_id: &str,
) -> Result<ConversationCleanup, CleanupError> {
  if !is_safe_path_segment(conversation_id) {
    return Err(CleanupError::rejected("unsafe conversation id rejected"));
  }
  let conv_dir = tool_results_root.join(conversation_id);
  let mut outcome = ConversationCleanup {
    files_deleted: 0,
    dirs_removed: 0,
  };
  let conv_meta = match std::fs::symlink_metadata(&conv_dir) {
    Ok(meta) => meta,
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(outcome),
    Err(_) => {
      return Err(CleanupError::transient(
        "filesystem error while inspecting the conversation directory",
      ))
    }
  };
  if is_unsafe_link(&conv_meta) {
    return Err(CleanupError::rejected(
      "refusing to traverse a symlinked conversation directory",
    ));
  }
  if !conv_meta.is_dir() {
    return Err(CleanupError::rejected(
      "conversation path is not a directory",
    ));
  }
  for entry in std::fs::read_dir(&conv_dir).map_err(|_| {
    CleanupError::transient("filesystem error while reading the conversation directory")
  })? {
    let entry = entry.map_err(|_| {
      CleanupError::transient("filesystem error while reading the conversation directory")
    })?;
    let name = entry.file_name().to_string_lossy().into_owned();
    let meta = std::fs::symlink_metadata(entry.path()).map_err(|_| {
      CleanupError::transient("filesystem error while inspecting the conversation directory")
    })?;
    let file_type = meta.file_type();
    if is_unsafe_link(&meta) {
      // Preserved: never followed, never deleted, even when named like a
      // generated file.
      continue;
    }
    if file_type.is_dir() {
      if !is_safe_path_segment(&name) {
        // Unexpected subdirectory name: preserved, not entered.
        continue;
      }
      cleanup_run_dir(&entry.path(), &mut outcome)?;
    }
    // Regular files and other entry types at conversation level are not part
    // of the app-generated layout; preserved untouched.
  }
  remove_dir_if_empty(&conv_dir, &mut outcome)?;
  Ok(outcome)
}

/// Deletes generated result files one level deep inside a run directory.
/// Nested directories, symlinks and non-matching files are preserved; the
/// recursion never goes deeper than this single level.
fn cleanup_run_dir(run_dir: &Path, outcome: &mut ConversationCleanup) -> Result<(), CleanupError> {
  for entry in std::fs::read_dir(run_dir)
    .map_err(|_| CleanupError::transient("filesystem error while reading a run directory"))?
  {
    let entry = entry
      .map_err(|_| CleanupError::transient("filesystem error while reading a run directory"))?;
    let name = entry.file_name().to_string_lossy().into_owned();
    let meta = std::fs::symlink_metadata(entry.path())
      .map_err(|_| CleanupError::transient("filesystem error while inspecting a generated file"))?;
    let file_type = meta.file_type();
    if !is_unsafe_link(&meta) && file_type.is_file() && is_generated_result_file(&name) {
      match std::fs::remove_file(entry.path()) {
        Ok(()) => outcome.files_deleted += 1,
        // A concurrent drain may have removed it first; that is success, not a failure.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => {
          return Err(CleanupError::transient(
            "filesystem error while deleting a generated file",
          ));
        }
      }
    }
    // Symlinks, directories and non-matching files are preserved untouched.
  }
  remove_dir_if_empty(run_dir, outcome)
}

/// Removes a directory only when it is empty. NotEmpty means unrelated files
/// survived, which the contract requires; any other error is a real failure
/// the drain retries.
fn remove_dir_if_empty(dir: &Path, outcome: &mut ConversationCleanup) -> Result<(), CleanupError> {
  match std::fs::remove_dir(dir) {
    Ok(()) => {
      outcome.dirs_removed += 1;
      Ok(())
    }
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
    Err(e) if e.kind() == std::io::ErrorKind::DirectoryNotEmpty => Ok(()),
    Err(_) => Err(CleanupError::transient(
      "filesystem error while removing an empty directory",
    )),
  }
}

/// Drains `pending_tool_result_cleanup`: for every queued id whose conversation
/// is gone, deletes the app-generated result files under
/// `<tool_results_root>/<id>` and drops the queue row. Failures keep the row
/// for a later drain; re-draining is always safe.
pub async fn drain_pending_tool_result_cleanup(
  pool: &SqlitePool,
  tool_results_root: &Path,
) -> Result<ToolResultCleanupReport, String> {
  let mut report = ToolResultCleanupReport::default();
  // The root itself must be a plain directory: a symlinked or junctioned
  // tool-results root would carry every deletion outside the app data
  // directory. A missing root means nothing was ever generated there.
  match std::fs::symlink_metadata(tool_results_root) {
    Ok(meta) => {
      if is_unsafe_link(&meta) {
        return Err("refusing to clean: the tool-results root is a symlink or junction".into());
      }
      if !meta.is_dir() {
        return Err("refusing to clean: the tool-results root is not a directory".into());
      }
    }
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
    Err(_) => return Err("could not inspect the tool-results root".into()),
  }
  let queue_table: Option<i64> = sqlx::query_scalar(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pending_tool_result_cleanup'",
  )
  .fetch_optional(pool)
  .await
  .map_err(|e| format!("queue table probe failed: {e}"))?;
  report.queue_present = queue_table.is_some();
  if !report.queue_present {
    return Ok(report);
  }

  let queued: Vec<String> =
    sqlx::query_scalar("SELECT conversation_id FROM pending_tool_result_cleanup")
      .fetch_all(pool)
      .await
      .map_err(|e| format!("reading cleanup queue failed: {e}"))?;

  for conversation_id in queued {
    // One short write transaction per id: BEGIN IMMEDIATE takes the database
    // write lock before the liveness re-check and the queue acknowledgement,
    // so a conversation re-created mid-drain cannot have its fresh files
    // removed, and two concurrent drains cannot acknowledge the same row in
    // conflicting ways. The lock is never held across the whole queue.
    let mut tx = match pool.begin_with("BEGIN IMMEDIATE").await {
      Ok(tx) => tx,
      Err(e) => {
        report.failed.push(CleanupFailure {
          conversation_id,
          error: format!("could not lock the cleanup queue for update: {e}"),
          retryable: true,
        });
        continue;
      }
    };
    // Re-check liveness inside the write transaction. A query error here
    // (missing conversations table, locked db) fails only this id; its row
    // stays queued.
    let live: Option<i64> = match sqlx::query_scalar(LIVENESS_SQL)
      .bind(&conversation_id)
      .fetch_optional(&mut *tx)
      .await
    {
      Ok(live) => live,
      Err(e) => {
        let _ = tx.rollback().await;
        report.failed.push(CleanupFailure {
          conversation_id,
          error: format!("liveness check failed: {e}"),
          retryable: true,
        });
        continue;
      }
    };
    if live.is_some() {
      // Conversation still exists (re-created or racing a delete): files
      // untouched, row kept.
      let _ = tx.rollback().await;
      report.skipped_live.push(conversation_id);
      continue;
    }

    match cleanup_conversation_dir(tool_results_root, &conversation_id) {
      Err(e) => {
        let _ = tx.rollback().await;
        report.failed.push(CleanupFailure {
          conversation_id,
          error: e.message,
          retryable: e.retryable,
        });
      }
      Ok(outcome) => {
        // The row is the retry token: retire it only inside the same
        // transaction that verified the conversation is gone. If this fails
        // the files are already removed, so the row is reported as a
        // retryable failure and a later drain retires it.
        match sqlx::query("DELETE FROM pending_tool_result_cleanup WHERE conversation_id = ?")
          .bind(&conversation_id)
          .execute(&mut *tx)
          .await
        {
          Ok(_) => match tx.commit().await {
            Ok(_) => {
              report.cleaned += 1;
              report.files_deleted += outcome.files_deleted;
              report.dirs_removed += outcome.dirs_removed;
            }
            Err(e) => {
              // The transaction stays open and rolls back on drop: the row
              // survives for a later drain.
              report.failed.push(CleanupFailure {
                conversation_id,
                error: format!(
                  "files removed but the transaction could not commit: {e}; a later drain will retire the row"
                ),
                retryable: true,
              });
            }
          },
          Err(e) => {
            let _ = tx.rollback().await;
            report.failed.push(CleanupFailure {
              conversation_id,
              error: format!(
                "files removed but dropping the queue row failed: {e}; a later drain will retire the row"
              ),
              retryable: true,
            });
          }
        }
      }
    }
  }
  Ok(report)
}

#[tauri::command]
pub async fn drain_tool_result_cleanup(
  app: AppHandle,
  instances: State<'_, DbInstances>,
) -> Result<ToolResultCleanupReport, String> {
  // The pool key is pinned, never caller-supplied: cleanup authority cannot
  // be pointed at another database file.
  let pool = {
    let pools = instances.0.read().await;
    match pools.get(TRUSTED_DB_POOL_KEY) {
      Some(DbPool::Sqlite(pool)) => pool.clone(),
      _ => return Err("database is not loaded".into()),
    }
  };
  let data_dir = app
    .path()
    .app_data_dir()
    .map_err(|_| "could not resolve the app data directory".to_string())?;
  drain_pending_tool_result_cleanup(&pool, &data_dir.join("tool-results")).await
}

#[cfg(test)]
mod tests {
  use super::*;
  use sqlx::sqlite::SqlitePoolOptions;
  use std::path::PathBuf;
  use std::sync::atomic::{AtomicUsize, Ordering};

  static COUNTER: AtomicUsize = AtomicUsize::new(0);

  /// Real temp directory per test, removed on drop even when an assert panics.
  struct TempRoot(PathBuf);

  impl TempRoot {
    fn new() -> TempRoot {
      let n = COUNTER.fetch_add(1, Ordering::SeqCst);
      let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
      let dir = std::env::temp_dir().join(format!(
        "chatless-tool-result-cleanup-{}-{n}-{nanos}",
        std::process::id()
      ));
      std::fs::create_dir_all(dir.join("tool-results")).unwrap();
      TempRoot(dir)
    }

    fn tool_results(&self) -> PathBuf {
      self.0.join("tool-results")
    }
  }

  impl Drop for TempRoot {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  const SCHEMA_SQL: [&str; 2] = [
    "CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT)",
    "CREATE TABLE pending_tool_result_cleanup (conversation_id TEXT PRIMARY KEY NOT NULL)",
  ];

  async fn apply_schema(pool: &SqlitePool) {
    for sql in SCHEMA_SQL {
      sqlx::query(sql).execute(pool).await.unwrap();
    }
  }

  async fn test_pool() -> SqlitePool {
    // max_connections(1): one in-memory database shared by every query.
    let pool = SqlitePoolOptions::new()
      .max_connections(1)
      .connect("sqlite::memory:")
      .await
      .unwrap();
    apply_schema(&pool).await;
    pool
  }

  /// File-backed pool for tests that need two connections (a blocker holding
  /// the write lock and the drain). The schema is applied once by the caller.
  /// The short busy timeout keeps the busy failure immediate instead of
  /// waiting the sqlx default of five seconds.
  async fn file_pool(path: &Path) -> SqlitePool {
    let options = sqlx::sqlite::SqliteConnectOptions::new()
      .filename(path)
      .create_if_missing(true)
      .busy_timeout(std::time::Duration::from_millis(250));
    SqlitePoolOptions::new()
      .max_connections(1)
      .connect_with(options)
      .await
      .unwrap()
  }

  fn write_file(path: &Path, content: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
  }

  fn write_result_file(root: &Path, conv: &str, run: &str, name: &str, content: &str) {
    write_file(&root.join(conv).join(run).join(name), content);
  }

  fn exists(path: &Path) -> bool {
    path.exists()
  }

  const UUID_A: &str = "3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b";
  const UUID_B: &str = "00000000-0000-4000-8000-000000000000";

  fn name_of(uuid: &str) -> String {
    format!("result_{uuid}.txt")
  }

  #[test]
  fn accepts_exactly_the_generated_uuid_shape() {
    assert!(is_generated_result_file(&name_of(UUID_A)));
    assert!(is_generated_result_file(&name_of(UUID_B)));
    // Not app-generated: wrong version/variant nibbles, wrong lengths, case,
    // extra extensions, or missing prefix/suffix.
    assert!(!is_generated_result_file(
      "result_3b1e6f2a-1c4d-1e8f-9a2b-5c7d9e0f1a2b.txt"
    )); // v1
    assert!(!is_generated_result_file(
      "result_3b1e6f2a-1c4d-4e8f-0a2b-5c7d9e0f1a2b.txt"
    )); // variant 0
    assert!(!is_generated_result_file(
      "result_3B1E6F2A-1C4D-4E8F-9A2B-5C7D9E0F1A2B.txt"
    )); // uppercase
    assert!(!is_generated_result_file("result_short.txt"));
    assert!(!is_generated_result_file(&format!(
      "result_{UUID_A}.txt.bak"
    )));
    assert!(!is_generated_result_file(&format!("RESULT_{UUID_A}.txt")));
    assert!(!is_generated_result_file("result_.txt"));
    assert!(!is_generated_result_file("notes.txt"));
  }

  #[test]
  fn rejects_unsafe_path_segments() {
    for bad in [
      "",
      "..",
      ".",
      "../evil",
      "a/b",
      "a\\b",
      ".hidden",
      "conv_../x",
      "ünicode",
      "with space",
      "with\0nul",
      &"x".repeat(129),
    ] {
      assert!(!is_safe_path_segment(bad), "should reject {bad:?}");
    }
    for good in ["conv_1700000000000_abc123", UUID_A, "run-1", "a_b-c9"] {
      assert!(is_safe_path_segment(good), "should accept {good:?}");
    }
  }

  #[test]
  fn deletes_generated_files_and_preserves_everything_else() {
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    // Queued conversation: two run dirs.
    write_result_file(
      &tool_results,
      "conv_a",
      "run_1",
      &name_of(UUID_A),
      "big output",
    );
    write_file(&tool_results.join("conv_a/run_1/notes.txt"), "user file");
    write_result_file(
      &tool_results,
      "conv_a",
      "run_2",
      &name_of(UUID_B),
      "another",
    );
    write_file(
      &tool_results.join("conv_a/stray.txt"),
      "unexpected at conversation level",
    );
    // Control: a conversation that is not queued stays untouched.
    write_result_file(
      &tool_results,
      "conv_other",
      "run_1",
      &name_of(UUID_A),
      "not mine",
    );

    let outcome = cleanup_conversation_dir(&tool_results, "conv_a").unwrap();

    assert_eq!(outcome.files_deleted, 2);
    // run_2 held only a generated file and was removed; run_1 still holds
    // notes.txt and conv_a still holds stray.txt, so neither is removed.
    assert_eq!(outcome.dirs_removed, 1);
    assert!(!exists(&tool_results.join(
      "conv_a/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
    assert!(exists(&tool_results.join("conv_a/run_1/notes.txt")));
    assert!(exists(&tool_results.join("conv_a/run_1")));
    assert!(!exists(&tool_results.join("conv_a/run_2")));
    assert!(exists(&tool_results.join("conv_a/stray.txt")));
    // The unqueued conversation is fully intact.
    assert!(exists(&tool_results.join(
      "conv_other/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
  }

  #[test]
  fn removes_the_conversation_directory_when_it_becomes_empty() {
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    write_result_file(&tool_results, "conv_a", "run_1", &name_of(UUID_A), "x");
    write_result_file(&tool_results, "conv_a", "run_2", &name_of(UUID_B), "y");

    let outcome = cleanup_conversation_dir(&tool_results, "conv_a").unwrap();

    assert_eq!(outcome.files_deleted, 2);
    assert_eq!(outcome.dirs_removed, 3); // both run dirs + the conversation dir
    assert!(!exists(&tool_results.join("conv_a")));
  }

  #[test]
  fn missing_conversation_directory_is_a_success() {
    let root = TempRoot::new();
    let outcome = cleanup_conversation_dir(&root.tool_results(), "conv_never_written").unwrap();
    assert_eq!(outcome.files_deleted, 0);
    assert_eq!(outcome.dirs_removed, 0);
  }

  #[test]
  fn unsafe_ids_are_rejected_before_any_filesystem_access() {
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    // Sentinel outside the tool-results root that traversal must not reach.
    let sentinel = root.0.join("evil-target.txt");
    write_file(&sentinel, "keep me");

    for bad in ["..", "../evil", "a/b", ".hidden", ""] {
      let err = cleanup_conversation_dir(&tool_results, bad).unwrap_err();
      assert!(
        err.message.contains("unsafe conversation id"),
        "unexpected error for {bad:?}: {}",
        err.message
      );
      assert!(!err.retryable);
    }
    assert!(exists(&sentinel));
    assert!(!exists(&root.0.join("evil-target")));
  }

  #[test]
  fn preserves_non_matching_files_and_never_recurses_into_directories() {
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    let run = tool_results.join("conv_a/run_1");
    for name in [
      "notes.txt",
      "result_short.txt",
      &format!("RESULT_{UUID_A}.txt"),
      &format!("result_{UUID_A}.txt.bak"),
      "result_3b1e6f2a-1c4d-1e8f-9a2b-5c7d9e0f1a2b.txt", // uuid v1: not the app shape
    ] {
      write_file(&run.join(name), "preserve");
    }
    // A nested directory holding generated names must not be recursed into.
    write_file(
      &tool_results.join("conv_a/run_1/nested/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"),
      "preserve",
    );

    let outcome = cleanup_conversation_dir(&tool_results, "conv_a").unwrap();

    assert_eq!(outcome.files_deleted, 0);
    assert_eq!(outcome.dirs_removed, 0);
    for name in [
      "notes.txt",
      "result_short.txt",
      &format!("RESULT_{UUID_A}.txt"),
      &format!("result_{UUID_A}.txt.bak"),
      "result_3b1e6f2a-1c4d-1e8f-9a2b-5c7d9e0f1a2b.txt",
      "nested/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt",
    ] {
      assert!(exists(&run.join(name)), "should preserve {name}");
    }
  }

  #[test]
  fn deletes_a_partially_written_result_file() {
    // An interrupted write leaves a truncated file with a valid generated
    // name; content is irrelevant, cleanup must still remove it.
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    write_result_file(&tool_results, "conv_a", "run_1", &name_of(UUID_A), "trunc");

    let outcome = cleanup_conversation_dir(&tool_results, "conv_a").unwrap();

    assert_eq!(outcome.files_deleted, 1);
    assert!(!exists(&tool_results.join(
      "conv_a/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
  }

  #[test]
  fn is_idempotent() {
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    write_result_file(&tool_results, "conv_a", "run_1", &name_of(UUID_A), "x");

    let first = cleanup_conversation_dir(&tool_results, "conv_a").unwrap();
    let second = cleanup_conversation_dir(&tool_results, "conv_a").unwrap();

    assert_eq!(first.files_deleted, 1);
    assert_eq!(second.files_deleted, 0);
    assert_eq!(second.dirs_removed, 0);
  }

  #[cfg(unix)]
  #[test]
  fn never_follows_symlinks() {
    use std::os::unix::fs::symlink;

    let root = TempRoot::new();
    let tool_results = root.tool_results();
    // Outside the tool-results tree: the target a planted symlink would reach.
    let outside = root.0.join("outside");
    write_result_file(&outside, "victim", "run_1", &name_of(UUID_A), "user data");
    // Create the conversation directory before planting symlinks into it.
    write_file(&tool_results.join("conv_a/run_1/real.txt"), "keep");

    // 1. Symlinked run directory inside the conversation: not entered.
    symlink(outside.join("victim"), tool_results.join("conv_a/link_run")).unwrap();
    // 2. Symlinked file named like a generated file: not deleted, target kept.
    symlink(
      outside.join("victim/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"),
      tool_results.join("conv_a/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"),
    )
    .unwrap();

    let outcome = cleanup_conversation_dir(&tool_results, "conv_a").unwrap();

    assert_eq!(outcome.files_deleted, 0);
    assert!(
      exists(&tool_results.join("conv_a/link_run")),
      "symlink preserved"
    );
    assert!(exists(&tool_results.join(
      "conv_a/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
    assert!(exists(&outside.join(
      "victim/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
    assert_eq!(
      std::fs::read_to_string(
        outside.join("victim/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt")
      )
      .unwrap(),
      "user data"
    );

    // 3. A symlinked conversation directory blocks cleanup of that id.
    let root2 = TempRoot::new();
    let target = root2.0.join("target");
    write_file(
      &target.join("run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"),
      "x",
    );
    symlink(&target, root2.tool_results().join("conv_b")).unwrap();
    let err = cleanup_conversation_dir(&root2.tool_results(), "conv_b").unwrap_err();
    assert!(
      err.message.contains("symlinked"),
      "unexpected error: {}",
      err.message
    );
    assert!(!err.retryable);
    assert!(exists(
      &target.join("run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt")
    ));
  }

  #[tokio::test]
  async fn drains_a_queued_absent_conversation() {
    // The test pool has no tool_result_attachments table at all: cleanup is
    // driven by the disk layout, so orphan files from a failed insert are
    // removed exactly like fully-recorded ones.
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    let pool = test_pool().await;
    write_result_file(&tool_results, "conv_gone", "run_1", &name_of(UUID_A), "x");
    write_result_file(&tool_results, "conv_gone", "run_1", &name_of(UUID_B), "y");
    write_file(&tool_results.join("conv_gone/run_1/keep.txt"), "unrelated");
    sqlx::query("INSERT INTO pending_tool_result_cleanup (conversation_id) VALUES ('conv_gone')")
      .execute(&pool)
      .await
      .unwrap();

    let report = drain_pending_tool_result_cleanup(&pool, &tool_results)
      .await
      .unwrap();

    assert!(report.queue_present);
    assert_eq!(report.cleaned, 1);
    assert_eq!(report.files_deleted, 2);
    assert!(report.skipped_live.is_empty());
    assert!(report.failed.is_empty());
    assert!(!exists(&tool_results.join(
      "conv_gone/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
    assert!(exists(&tool_results.join("conv_gone/run_1/keep.txt")));
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_tool_result_cleanup")
      .fetch_one(&pool)
      .await
      .unwrap();
    assert_eq!(rows, 0, "queue row retired after successful cleanup");
  }

  #[tokio::test]
  async fn keeps_files_and_row_for_a_live_conversation() {
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    let pool = test_pool().await;
    sqlx::query("INSERT INTO conversations (id, title) VALUES ('conv_live', 'live')")
      .execute(&pool)
      .await
      .unwrap();
    write_result_file(&tool_results, "conv_live", "run_1", &name_of(UUID_A), "x");
    sqlx::query("INSERT INTO pending_tool_result_cleanup (conversation_id) VALUES ('conv_live')")
      .execute(&pool)
      .await
      .unwrap();

    let report = drain_pending_tool_result_cleanup(&pool, &tool_results)
      .await
      .unwrap();

    assert_eq!(report.cleaned, 0);
    assert_eq!(report.skipped_live, vec!["conv_live".to_string()]);
    assert!(exists(&tool_results.join(
      "conv_live/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_tool_result_cleanup")
      .fetch_one(&pool)
      .await
      .unwrap();
    assert_eq!(
      rows, 1,
      "row stays queued until the conversation is really gone"
    );
  }

  #[tokio::test]
  async fn reports_and_keeps_an_unsafe_queued_id() {
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    let pool = test_pool().await;
    sqlx::query("INSERT INTO pending_tool_result_cleanup (conversation_id) VALUES ('../evil')")
      .execute(&pool)
      .await
      .unwrap();

    let report = drain_pending_tool_result_cleanup(&pool, &tool_results)
      .await
      .unwrap();

    assert_eq!(report.cleaned, 0);
    assert_eq!(report.failed.len(), 1);
    assert_eq!(report.failed[0].conversation_id, "../evil");
    assert!(report.failed[0].error.contains("unsafe"));
    assert!(
      !report.failed[0].retryable,
      "an unsafe id will never clean on retry"
    );
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_tool_result_cleanup")
      .fetch_one(&pool)
      .await
      .unwrap();
    assert_eq!(rows, 1);
  }

  #[tokio::test]
  async fn missing_queue_table_is_a_noop() {
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    let pool = SqlitePoolOptions::new()
      .max_connections(1)
      .connect("sqlite::memory:")
      .await
      .unwrap();
    sqlx::query("CREATE TABLE conversations (id TEXT PRIMARY KEY)")
      .execute(&pool)
      .await
      .unwrap();
    write_result_file(&tool_results, "conv_a", "run_1", &name_of(UUID_A), "x");

    let report = drain_pending_tool_result_cleanup(&pool, &tool_results)
      .await
      .unwrap();

    assert!(!report.queue_present);
    assert_eq!(report.cleaned, 0);
    assert!(exists(&tool_results.join(
      "conv_a/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
  }

  #[cfg(unix)]
  #[tokio::test]
  async fn retries_a_failed_cleanup_later() {
    if unsafe { libc::geteuid() } == 0 {
      // Root ignores permission bits; the failure injection below cannot fail.
      eprintln!("skipping retry test under root");
      return;
    }
    use std::os::unix::fs::PermissionsExt;

    let root = TempRoot::new();
    let tool_results = root.tool_results();
    let pool = test_pool().await;
    let conv = tool_results.join("conv_a");
    write_result_file(&tool_results, "conv_a", "run_1", &name_of(UUID_A), "x");
    sqlx::query("INSERT INTO pending_tool_result_cleanup (conversation_id) VALUES ('conv_a')")
      .execute(&pool)
      .await
      .unwrap();

    // Make the conversation directory unreadable: the drain must fail and keep
    // the row. While the permissions are blocked the file cannot even be
    // stat'd (Path::exists traverses parents), so the intactness check runs
    // after restoring them.
    std::fs::set_permissions(&conv, std::fs::Permissions::from_mode(0o000)).unwrap();
    let failed = drain_pending_tool_result_cleanup(&pool, &tool_results)
      .await
      .unwrap();
    assert_eq!(failed.cleaned, 0);
    assert_eq!(failed.failed.len(), 1);
    assert_eq!(failed.failed[0].conversation_id, "conv_a");
    assert!(
      failed.failed[0].retryable,
      "a permission error is worth retrying"
    );
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_tool_result_cleanup")
      .fetch_one(&pool)
      .await
      .unwrap();
    assert_eq!(rows, 1);

    // Restore permissions: the file survived the failure, and the next drain
    // retires the row.
    std::fs::set_permissions(&conv, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(exists(
      &conv.join("run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt")
    ));
    let retried = drain_pending_tool_result_cleanup(&pool, &tool_results)
      .await
      .unwrap();
    assert_eq!(retried.cleaned, 1);
    assert_eq!(retried.files_deleted, 1);
    assert!(!exists(
      &conv.join("run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt")
    ));
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_tool_result_cleanup")
      .fetch_one(&pool)
      .await
      .unwrap();
    assert_eq!(rows, 0);
  }

  #[tokio::test]
  async fn only_queued_ids_are_touched() {
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    let pool = test_pool().await;
    write_result_file(&tool_results, "conv_queued", "run_1", &name_of(UUID_A), "x");
    write_result_file(
      &tool_results,
      "conv_unqueued",
      "run_1",
      &name_of(UUID_A),
      "y",
    );
    sqlx::query("INSERT INTO pending_tool_result_cleanup (conversation_id) VALUES ('conv_queued')")
      .execute(&pool)
      .await
      .unwrap();

    let report = drain_pending_tool_result_cleanup(&pool, &tool_results)
      .await
      .unwrap();

    assert_eq!(report.cleaned, 1);
    assert_eq!(report.files_deleted, 1);
    assert!(exists(&tool_results.join(
      "conv_unqueued/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
  }

  #[cfg(unix)]
  #[tokio::test]
  async fn refuses_to_clean_through_a_symlinked_root() {
    use std::os::unix::fs::symlink;

    let root = TempRoot::new();
    // Replace the plain tool-results directory with a symlink to a target
    // outside it: every deletion through the root would escape app data.
    std::fs::remove_dir(root.tool_results()).unwrap();
    let outside = root.0.join("outside");
    write_result_file(
      &outside,
      "conv_gone",
      "run_1",
      &name_of(UUID_A),
      "user data",
    );
    symlink(&outside, root.tool_results()).unwrap();

    let pool = test_pool().await;
    sqlx::query("INSERT INTO pending_tool_result_cleanup (conversation_id) VALUES ('conv_gone')")
      .execute(&pool)
      .await
      .unwrap();

    let err = drain_pending_tool_result_cleanup(&pool, &root.tool_results())
      .await
      .unwrap_err();
    assert!(err.contains("symlink"), "unexpected error: {err}");
    // Nothing was touched: the queued file behind the link is intact and the
    // row stays queued.
    assert!(exists(&outside.join(
      "conv_gone/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_tool_result_cleanup")
      .fetch_one(&pool)
      .await
      .unwrap();
    assert_eq!(rows, 1);
  }

  #[tokio::test]
  async fn a_missing_root_retires_rows_without_touching_anything() {
    // Nothing was ever generated under the root: the queued files cannot
    // exist, so the rows retire and the drain is not an error.
    let root = TempRoot::new();
    std::fs::remove_dir(root.tool_results()).unwrap();
    let pool = test_pool().await;
    sqlx::query("INSERT INTO pending_tool_result_cleanup (conversation_id) VALUES ('conv_gone')")
      .execute(&pool)
      .await
      .unwrap();

    let report = drain_pending_tool_result_cleanup(&pool, &root.tool_results())
      .await
      .unwrap();

    assert!(report.queue_present);
    assert_eq!(report.cleaned, 1);
    assert_eq!(report.files_deleted, 0);
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_tool_result_cleanup")
      .fetch_one(&pool)
      .await
      .unwrap();
    assert_eq!(rows, 0);
  }

  #[tokio::test]
  async fn a_locked_database_defers_cleanup_without_losing_rows() {
    // A second connection holds the write lock: the drain's per-id
    // BEGIN IMMEDIATE cannot take it, must fail as retryable, and must keep
    // both the files and the row. After the lock is released the next drain
    // completes normally.
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    write_result_file(&tool_results, "conv_gone", "run_1", &name_of(UUID_A), "x");
    let db_path = root.0.join("queue.db");
    let blocker = file_pool(&db_path).await;
    apply_schema(&blocker).await;
    let pool = file_pool(&db_path).await;
    sqlx::query("INSERT INTO pending_tool_result_cleanup (conversation_id) VALUES ('conv_gone')")
      .execute(&blocker)
      .await
      .unwrap();

    let hold = blocker.begin_with("BEGIN IMMEDIATE").await.unwrap();
    let report = drain_pending_tool_result_cleanup(&pool, &tool_results)
      .await
      .unwrap();
    assert_eq!(report.cleaned, 0);
    assert_eq!(report.failed.len(), 1);
    assert_eq!(report.failed[0].conversation_id, "conv_gone");
    assert!(report.failed[0].retryable);
    assert!(exists(&tool_results.join(
      "conv_gone/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
    // Read through the drain pool: its connection is free again, and a plain
    // reader coexists with the blocker's write lock.
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_tool_result_cleanup")
      .fetch_one(&pool)
      .await
      .unwrap();
    assert_eq!(rows, 1, "the row survives a deferred drain");
    hold.rollback().await.unwrap();

    let retried = drain_pending_tool_result_cleanup(&pool, &tool_results)
      .await
      .unwrap();
    assert_eq!(retried.cleaned, 1);
    assert!(!exists(&tool_results.join(
      "conv_gone/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
  }

  #[cfg(any(target_os = "macos", windows))]
  #[tokio::test]
  async fn a_case_variant_of_a_live_conversation_is_not_cleaned() {
    // On case-insensitive filesystems the queued id and the live
    // conversation resolve to the same directory, so the liveness check
    // must match case-insensitively.
    let root = TempRoot::new();
    let tool_results = root.tool_results();
    let pool = test_pool().await;
    sqlx::query("INSERT INTO conversations (id, title) VALUES ('conv_live', 'live')")
      .execute(&pool)
      .await
      .unwrap();
    write_result_file(&tool_results, "conv_live", "run_1", &name_of(UUID_A), "x");
    sqlx::query("INSERT INTO pending_tool_result_cleanup (conversation_id) VALUES ('CONV_LIVE')")
      .execute(&pool)
      .await
      .unwrap();

    let report = drain_pending_tool_result_cleanup(&pool, &tool_results)
      .await
      .unwrap();

    assert_eq!(report.cleaned, 0);
    assert_eq!(report.skipped_live, vec!["CONV_LIVE".to_string()]);
    assert!(exists(&tool_results.join(
      "conv_live/run_1/result_3b1e6f2a-1c4d-4e8f-9a2b-5c7d9e0f1a2b.txt"
    )));
  }
}
