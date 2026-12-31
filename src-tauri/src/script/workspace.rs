//! App-private, conversation-scoped workspace behind `workspace.*` (ADR-0007).
//!
//! The workspace is a flat directory of small text files: no tree, no symlinks,
//! no user files (#325 owns SAF-backed user files). Names are single segments
//! and every operation re-checks that the resolved path is a direct child of
//! the conversation root, so a hostile name can never escape the sandbox even
//! if the validation below ever regresses.

use std::fs;
use std::path::{Path, PathBuf};

/// Names stay short: the workspace is scratch space, not a file manager.
pub const MAX_NAME_BYTES: usize = 200;
/// Read and write caps keep one runaway script from filling app-private storage.
pub const MAX_FILE_BYTES: usize = 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub struct WorkspaceError {
  pub message: String,
}

fn err(message: impl Into<String>) -> WorkspaceError {
  WorkspaceError {
    message: message.into(),
  }
}

/// A workspace name is one safe flat segment: never a path, never `.`, never
/// control characters. Rejecting at the boundary keeps `join` from ever
/// producing a nested or escaping path.
fn validate_name(name: &str) -> Result<(), WorkspaceError> {
  if name.is_empty() {
    return Err(err("workspace file name must not be empty"));
  }
  if name.len() > MAX_NAME_BYTES {
    return Err(err(format!(
      "workspace file name exceeds {} bytes",
      MAX_NAME_BYTES
    )));
  }
  if name == "." || name == ".." {
    return Err(err("workspace file name must not be '.' or '..'"));
  }
  if name.contains('/') || name.contains('\\') || name.contains('\0') {
    return Err(err("workspace file name must not contain path separators"));
  }
  if name.chars().any(|c| c.is_control()) {
    return Err(err("workspace file name must not contain control characters"));
  }
  Ok(())
}

/// Resolves `name` under `root` and refuses anything that is not a direct child.
fn resolve(root: &Path, name: &str) -> Result<PathBuf, WorkspaceError> {
  validate_name(name)?;
  let root = root
    .canonicalize()
    .map_err(|e| err(format!("workspace root is unavailable: {e}")))?;
  let path = root.join(name);
  // Defense in depth: a validated single segment resolves to a direct child.
  // If a symlink inside the workspace ever re-points it elsewhere, the canonical
  // parent must still be the conversation root.
  if let Ok(canonical) = path.canonicalize() {
    if canonical.parent() != Some(root.as_path()) {
      return Err(err("workspace path escapes the conversation workspace"));
    }
  }
  Ok(path)
}

pub fn read_text(root: &Path, name: &str) -> Result<String, WorkspaceError> {
  let path = resolve(root, name)?;
  let meta = fs::metadata(&path).map_err(|e| io_error("read", name, &e))?;
  if !meta.is_file() {
    return Err(err(format!("'{name}' is not a regular file")));
  }
  if meta.len() > MAX_FILE_BYTES as u64 {
    return Err(err(format!(
      "'{name}' exceeds the {} KiB read limit",
      MAX_FILE_BYTES / 1024
    )));
  }
  let bytes = fs::read(&path).map_err(|e| io_error("read", name, &e))?;
  String::from_utf8(bytes).map_err(|_| err(format!("'{name}' is not valid UTF-8")))
}

pub fn write_text(root: &Path, name: &str, content: &str) -> Result<(), WorkspaceError> {
  let path = resolve(root, name)?;
  if content.len() > MAX_FILE_BYTES {
    return Err(err(format!(
      "'{name}' exceeds the {} KiB write limit",
      MAX_FILE_BYTES / 1024
    )));
  }
  fs::write(&path, content).map_err(|e| io_error("write", name, &e))
}

/// Sorted names of the regular files in the workspace, excluding hidden entries.
pub fn list(root: &Path) -> Result<Vec<String>, WorkspaceError> {
  let entries = fs::read_dir(root).map_err(|e| io_error("list", "", &e))?;
  let mut names = Vec::new();
  for entry in entries {
    let entry = entry.map_err(|e| io_error("list", "", &e))?;
    let name = entry.file_name().to_string_lossy().into_owned();
    if name.starts_with('.') {
      continue;
    }
    let Ok(meta) = entry.metadata() else { continue };
    if meta.is_file() {
      names.push(name);
    }
  }
  names.sort();
  Ok(names)
}

/// Removes one workspace file. A missing file is `false`, not an error: the
/// script asked for an idempotent cleanup, not an assertion.
pub fn remove(root: &Path, name: &str) -> Result<bool, WorkspaceError> {
  let path = resolve(root, name)?;
  match fs::remove_file(&path) {
    Ok(()) => Ok(true),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
    Err(e) if e.kind() == std::io::ErrorKind::IsADirectory => Ok(false),
    Err(e) => Err(io_error("remove", name, &e)),
  }
}

fn io_error(op: &str, name: &str, e: &std::io::Error) -> WorkspaceError {
  let target = if name.is_empty() {
    String::new()
  } else {
    format!("'{name}' ")
  };
  err(format!("workspace {op} of {target}failed: {}", e))
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::atomic::{AtomicU32, Ordering};

  static COUNTER: AtomicU32 = AtomicU32::new(0);

  fn temp_root() -> PathBuf {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!(
      "chatless-script-workspace-test-{}-{n}",
      std::process::id()
    ));
    fs::create_dir_all(&root).expect("temp workspace root");
    root
  }

  #[test]
  fn write_read_list_and_remove_round_trip() {
    let root = temp_root();
    write_text(&root, "notes.txt", "hello").expect("write");
    write_text(&root, "alpha.md", "# a").expect("write");
    assert_eq!(read_text(&root, "notes.txt").expect("read"), "hello");
    assert_eq!(
      list(&root).expect("list"),
      vec!["alpha.md".to_string(), "notes.txt".to_string()]
    );
    assert!(remove(&root, "notes.txt").expect("remove"));
    assert!(!remove(&root, "notes.txt").expect("remove of a missing file"));
    assert_eq!(list(&root).expect("list"), vec!["alpha.md".to_string()]);
    fs::remove_dir_all(&root).ok();
  }

  #[test]
  fn path_separators_and_dot_names_are_rejected() {
    let root = temp_root();
    for name in ["../escape", "a/b", ".", "..", "", "bad\u{0}name"] {
      assert!(
        write_text(&root, name, "x").is_err(),
        "name {name:?} must be rejected"
      );
      assert!(read_text(&root, name).is_err(), "name {name:?} must be rejected");
    }
    fs::remove_dir_all(&root).ok();
  }

  #[test]
  fn reads_and_writes_beyond_the_file_cap_fail() {
    let root = temp_root();
    let big = "x".repeat(MAX_FILE_BYTES + 1);
    assert!(write_text(&root, "big.txt", &big).is_err());
    write_text(&root, "big.txt", &"y".repeat(MAX_FILE_BYTES)).expect("write at cap");
    assert!(read_text(&root, "big.txt").is_ok());
    fs::remove_dir_all(&root).ok();
  }

  #[test]
  fn invalid_utf8_reads_fail_with_a_message() {
    let root = temp_root();
    fs::write(root.join("bin.dat"), [0xff, 0xfe]).expect("write raw bytes");
    let e = read_text(&root, "bin.dat").expect_err("invalid utf8 must fail");
    assert!(e.message.contains("UTF-8"), "message was: {}", e.message);
    fs::remove_dir_all(&root).ok();
  }
}