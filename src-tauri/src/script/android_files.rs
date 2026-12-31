//! The Android file host (#325): every operation is one `android_directory`
//! plugin command, so authorization, revocation and path resolution keep
//! their single implementation in the Kotlin plugin. The bridge adds nothing
//! but the conversation scope, the receipt mapping and one thread bridge.
//!
//! The engine runs on a worker thread while the plugin answers on the Android
//! main thread, so each call parks this thread until the receipt arrives. A
//! plugin failure is an UNAVAILABLE receipt for the script, never a panic:
//! the script's next operation - or its cancellation - decides what happens.
//!
//! Not compiled on the host: the contract it implements (receipt mapping,
//! argument validation, the Promise envelope) is proven in `super::files`
//! against synthetic receipts; the device walk is
//! `docs/acceptance/android-script-files-325.md`.

use serde_json::{json, Value};
use tauri::{plugin::PluginHandle, Wry};

use crate::script::files::{
  self, FileErrorCode, ScriptFileCreated, ScriptFileDeleted, ScriptFileEntry, ScriptFileError,
  ScriptFileHost, ScriptFileMoved, ScriptFileRead, ScriptFileRoot, ScriptFileWrite, WriteMode,
};

pub struct AndroidScriptFileHost {
  handle: PluginHandle<Wry>,
  conversation_id: String,
}

impl AndroidScriptFileHost {
  pub fn new(handle: PluginHandle<Wry>, conversation_id: String) -> Self {
    Self {
      handle,
      conversation_id,
    }
  }

  /// One plugin command, scoped to this conversation. The receipt is the
  /// plugin's own answer; a transport failure becomes UNAVAILABLE, which the
  /// script sees as a recoverable error and the next call retries the truth.
  fn call(
    &self,
    command: &str,
    operation: &str,
    body: Value,
  ) -> Result<Value, ScriptFileError> {
    let mut body = body;
    if let Some(object) = body.as_object_mut() {
      object.insert("conversationId".into(), json!(self.conversation_id));
    }
    tauri::async_runtime::block_on(crate::android_plugin::call(
      &self.handle,
      "android_directory",
      command,
      body,
    ))
    .map_err(|error| {
      ScriptFileError::new(
        FileErrorCode::Unavailable,
        format!("the folder provider did not answer: {error}"),
        operation,
      )
    })
  }
}

impl ScriptFileHost for AndroidScriptFileHost {
  fn list_roots(&self) -> Result<Vec<ScriptFileRoot>, ScriptFileError> {
    let receipt = self.call("listRoots", "listRoots", json!({}))?;
    files::map_list_roots_receipt(&receipt)
  }

  fn list(&self, root: &str, path: &str) -> Result<Vec<ScriptFileEntry>, ScriptFileError> {
    let receipt = self.call(
      "list",
      "list",
      json!({ "root": root, "under": path }),
    )?;
    files::map_list_receipt(&receipt, "list")
  }

  fn read(
    &self,
    root: &str,
    path: &str,
    offset: u64,
    limit: u64,
  ) -> Result<ScriptFileRead, ScriptFileError> {
    let receipt = self.call(
      "readFile",
      "read",
      json!({ "root": root, "under": path, "offset": offset, "limit": limit }),
    )?;
    files::map_read_receipt(&receipt, "read")
  }

  fn write(
    &self,
    root: &str,
    path: &str,
    content: &str,
    mode: WriteMode,
  ) -> Result<ScriptFileWrite, ScriptFileError> {
    let receipt = self.call(
      "writeFile",
      "write",
      json!({ "root": root, "under": path, "content": content, "mode": mode.as_wire() }),
    )?;
    files::map_write_receipt(&receipt, "write")
  }

  fn rename(
    &self,
    root: &str,
    path: &str,
    new_name: &str,
  ) -> Result<ScriptFileMoved, ScriptFileError> {
    let receipt = self.call(
      "rename",
      "rename",
      json!({ "root": root, "under": path, "name": new_name }),
    )?;
    files::map_rename_receipt(&receipt, "rename")
  }

  fn move_path(
    &self,
    root: &str,
    path: &str,
    to: &str,
  ) -> Result<ScriptFileMoved, ScriptFileError> {
    let receipt = self.call(
      "move",
      "move",
      json!({ "root": root, "under": path, "to": to }),
    )?;
    files::map_move_receipt(&receipt, "move")
  }

  fn mkdir(&self, root: &str, path: &str) -> Result<ScriptFileCreated, ScriptFileError> {
    let receipt = self.call("mkdir", "mkdir", json!({ "root": root, "under": path }))?;
    files::map_mkdir_receipt(&receipt, "mkdir")
  }

  fn delete(&self, root: &str, path: &str) -> Result<ScriptFileDeleted, ScriptFileError> {
    let receipt = self.call("delete", "delete", json!({ "root": root, "under": path }))?;
    files::map_delete_receipt(&receipt, "delete")
  }
}