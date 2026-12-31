//! QuickJS-NG runner for the Android embedded script runtime (ADR-0007, #324).
//!
//! Platform-neutral on purpose: everything here is plain Rust plus rquickjs,
//! with no Tauri or Android types, so the memory/stack/time/output bounds and
//! the cancellation path are unit-testable on the host. The Tauri seam lives
//! in [`super`]; desktop builds compile this module but never expose a
//! JavaScript tool.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rquickjs::{Context, Error as JsError, Function, Runtime, Value};
use rquickjs::promise::MaybePromise;

use crate::script::clock;
use crate::script::files::{self, ScriptFileHost};
use crate::script::net::{self, ScriptNetworkHost};
use crate::script::workspace::{self, WorkspaceError};

pub const DEFAULT_TIMEOUT_MS: u64 = 30_000;
pub const MAX_TIMEOUT_MS: u64 = 120_000;
pub const DEFAULT_MEMORY_LIMIT_BYTES: usize = 32 * 1024 * 1024;
pub const MIN_MEMORY_LIMIT_BYTES: usize = 1024 * 1024;
pub const MAX_MEMORY_LIMIT_BYTES: usize = 256 * 1024 * 1024;
pub const DEFAULT_STACK_LIMIT_BYTES: usize = 512 * 1024;
pub const MIN_STACK_LIMIT_BYTES: usize = 64 * 1024;
pub const MAX_STACK_LIMIT_BYTES: usize = 8 * 1024 * 1024;
pub const DEFAULT_MAX_OUTPUT_BYTES: usize = 64 * 1024;
pub const MIN_OUTPUT_LIMIT_BYTES: usize = 1024;
pub const MAX_OUTPUT_LIMIT_BYTES: usize = 1024 * 1024;
pub const MAX_SOURCE_BYTES: usize = 256 * 1024;

/// One run's bounds. Out-of-range values are clamped rather than rejected so a
/// stale or hand-edited grant can never turn into a silent no-op call.
#[derive(Clone, Copy, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptLimits {
  pub timeout_ms: u64,
  pub memory_limit_bytes: usize,
  pub stack_limit_bytes: usize,
  pub max_output_bytes: usize,
}

impl Default for ScriptLimits {
  fn default() -> Self {
    Self {
      timeout_ms: DEFAULT_TIMEOUT_MS,
      memory_limit_bytes: DEFAULT_MEMORY_LIMIT_BYTES,
      stack_limit_bytes: DEFAULT_STACK_LIMIT_BYTES,
      max_output_bytes: DEFAULT_MAX_OUTPUT_BYTES,
    }
  }
}

impl ScriptLimits {
  pub fn clamped(self) -> Self {
    Self {
      timeout_ms: self.timeout_ms.clamp(1, MAX_TIMEOUT_MS),
      memory_limit_bytes: self
        .memory_limit_bytes
        .clamp(MIN_MEMORY_LIMIT_BYTES, MAX_MEMORY_LIMIT_BYTES),
      stack_limit_bytes: self.stack_limit_bytes.clamp(MIN_STACK_LIMIT_BYTES, MAX_STACK_LIMIT_BYTES),
      max_output_bytes: self.max_output_bytes.clamp(MIN_OUTPUT_LIMIT_BYTES, MAX_OUTPUT_LIMIT_BYTES),
    }
  }
}

/// Stable codes the TS layer switches on. An enum keeps the wire string and
/// the internal switch from drifting apart.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ScriptErrorCode {
  Cancelled,
  Timeout,
  Memory,
  Stack,
  Syntax,
  Runtime,
  Host,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptErrorInfo {
  pub code: ScriptErrorCode,
  pub message: String,
}

/// What one run cost, in structured form. `stdout` is everything the script
/// printed, capped at `limits.max_output_bytes`; the TS layer re-bounds what
/// reaches the model through the existing large-result externalization.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptRunReceipt {
  pub ok: bool,
  pub result: Option<serde_json::Value>,
  pub result_truncated: bool,
  pub error: Option<ScriptErrorInfo>,
  pub stdout: String,
  pub stdout_truncated: bool,
  pub duration_ms: u64,
  pub timed_out: bool,
  pub cancelled: bool,
}

#[derive(Clone)]
pub struct ScriptRunRequest {
  pub source: String,
  pub limits: ScriptLimits,
  pub workspace_root: PathBuf,
  /// The granted file host for this conversation's attached roots (#325).
  /// `None` installs no `files` global: desktop and ungranted conversations
  /// run without it, and a revoked conversation simply stops seeing roots.
  pub files: Option<Arc<dyn ScriptFileHost>>,
  /// The network host is installed only when the separate script-network
  /// grant is active (#326); otherwise no `fetch` global exists.
  pub network: Option<Arc<dyn ScriptNetworkHost>>,
}

// The host is a trait object, so Debug is written by hand: it reports the
// shape of the request, never the host's internals.
impl std::fmt::Debug for ScriptRunRequest {
  fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    f.debug_struct("ScriptRunRequest")
      .field("source_len", &self.source.len())
      .field("limits", &self.limits)
      .field("workspace_root", &self.workspace_root)
      .field("files", &self.files.is_some())
      .field("network", &self.network.is_some())
      .finish()
  }
}

/// Capped stdout capture. The cap is the hard ceiling: once reached the buffer
/// keeps what it has and reports the truncation instead of growing.
pub(crate) struct OutputBuffer {
  text: String,
  cap: usize,
  truncated: bool,
}

impl OutputBuffer {
  pub(crate) fn new(cap: usize) -> Self {
    Self {
      text: String::new(),
      cap,
      truncated: false,
    }
  }

  pub(crate) fn push_line(&mut self, line: &str) {
    if self.truncated {
      return;
    }
    let joined = format!("{}{}\n", self.text, line);
    if joined.len() > self.cap {
      let mut end = self.cap.min(joined.len());
      while !joined.is_char_boundary(end) {
        end -= 1;
      }
      self.text = joined[..end].to_string();
      self.truncated = true;
    } else {
      self.text = joined;
    }
  }

  pub(crate) fn finish(&mut self) -> (String, bool) {
    (std::mem::take(&mut self.text), self.truncated)
  }
}

/// Runs one script to completion under the given bounds. Script misbehavior
/// never panics: every QuickJS failure becomes a receipt with a code.
pub fn run(request: &ScriptRunRequest, cancel: &Arc<AtomicBool>) -> ScriptRunReceipt {
  let limits = request.limits.clamped();
  let started = Instant::now();
  let deadline = started + Duration::from_millis(limits.timeout_ms);
  let timed_out = Arc::new(AtomicBool::new(false));
  let output = Arc::new(Mutex::new(OutputBuffer::new(limits.max_output_bytes)));

  let runtime = match Runtime::new() {
    Ok(runtime) => runtime,
    Err(err) => return host_failure(&format!("script runtime unavailable: {err}"), started),
  };
  runtime.set_memory_limit(limits.memory_limit_bytes);
  runtime.set_max_stack_size(limits.stack_limit_bytes);
  {
    let cancel = cancel.clone();
    let timed_out = timed_out.clone();
    runtime.set_interrupt_handler(Some(Box::new(move || {
      if cancel.load(Ordering::Relaxed) {
        return true;
      }
      if Instant::now() >= deadline {
        timed_out.store(true, Ordering::Relaxed);
        return true;
      }
      false
    })));
  }
  let context = match Context::full(&runtime) {
    Ok(context) => context,
    Err(err) => return host_failure(&format!("script context unavailable: {err}"), started),
  };

  let outcome = context.with(|ctx| {
    let installed = install_host_bindings(
      &ctx,
      &output,
      &request.workspace_root,
      request.files.as_ref(),
      request.network.as_ref(),
      cancel,
      deadline,
    );
    match installed.and_then(|()| eval_source(&ctx, &request.source, limits.max_output_bytes)) {
      Ok(value) => Ok(value),
      Err(err) => {
        let caught = ctx.catch();
        Err(classify_error(
          &ctx,
          &err,
          caught,
          cancel.load(Ordering::Relaxed),
          timed_out.load(Ordering::Relaxed),
        ))
      }
    }
  });

  let duration_ms = started.elapsed().as_millis() as u64;
  let (stdout, stdout_truncated) = match output.lock() {
    Ok(mut buffer) => buffer.finish(),
    Err(_) => (String::new(), false),
  };
  match outcome {
    Ok((result, result_truncated)) => ScriptRunReceipt {
      ok: true,
      result: Some(result),
      result_truncated,
      error: None,
      stdout,
      stdout_truncated,
      duration_ms,
      timed_out: false,
      cancelled: false,
    },
    Err(info) => ScriptRunReceipt {
      ok: false,
      result: None,
      result_truncated: false,
      error: Some(info),
      stdout,
      stdout_truncated,
      duration_ms,
      timed_out: timed_out.load(Ordering::Relaxed),
      cancelled: cancel.load(Ordering::Relaxed),
    },
  }
}

fn host_failure(message: &str, started: Instant) -> ScriptRunReceipt {
  ScriptRunReceipt {
    ok: false,
    result: None,
    result_truncated: false,
    error: Some(ScriptErrorInfo {
      code: ScriptErrorCode::Host,
      message: message.to_string(),
    }),
    stdout: String::new(),
    stdout_truncated: false,
    duration_ms: started.elapsed().as_millis() as u64,
    timed_out: false,
    cancelled: false,
  }
}

fn eval_source(
  ctx: &rquickjs::Ctx<'_>,
  source: &str,
  result_cap: usize,
) -> rquickjs::Result<(serde_json::Value, bool)> {
  let value = ctx.eval::<Value, _>(source)?;
  // A script that returns a promise gets its job queue drained here, under the
  // same interrupt handler, so an async script cannot outlive the time limit.
  let value = MaybePromise::from_value(value).finish::<Value>()?;
  if value.is_undefined() || value.is_null() {
    return Ok((serde_json::Value::Null, false));
  }
  let globals = ctx.globals();
  globals.set("__chatlessScriptResult", value)?;
  let json: rquickjs::String = ctx.eval(
    "(function () { try { var s = JSON.stringify(globalThis.__chatlessScriptResult); delete globalThis.__chatlessScriptResult; return s === undefined ? 'null' : s; } catch (e) { try { delete globalThis.__chatlessScriptResult; } catch (e2) {} return 'null'; } })()",
  )?;
  let mut text = json.to_string()?;
  let truncated = text.len() > result_cap;
  if truncated {
    let mut end = result_cap;
    while !text.is_char_boundary(end) {
      end -= 1;
    }
    text.truncate(end);
  }
  let parsed =
    serde_json::from_str::<serde_json::Value>(&text).unwrap_or(serde_json::Value::String(text));
  Ok((parsed, truncated))
}

/// Classifies a failed eval into a stable code. Cancel and timeout are decided
/// by the flags the interrupt handler set, not by message text, so a revoked
/// grant can never be reported as a syntax error.
fn classify_error<'js>(
  ctx: &rquickjs::Ctx<'js>,
  err: &JsError,
  caught: Value<'js>,
  cancelled: bool,
  timed_out: bool,
) -> ScriptErrorInfo {
  if cancelled {
    return error_info(ScriptErrorCode::Cancelled, "script cancelled");
  }
  if timed_out {
    return error_info(ScriptErrorCode::Timeout, "script exceeded its time limit");
  }
  let globals = ctx.globals();
  let description: serde_json::Value = match globals
    .set("__chatlessScriptCaught", caught)
    .and_then(|()| {
      let json: rquickjs::String = ctx.eval(
        "(function () { var v = globalThis.__chatlessScriptCaught; try { delete globalThis.__chatlessScriptCaught; } catch (e) {} try { if (typeof v === 'string') { return JSON.stringify({ kind: 'string', message: v }); } if (v && typeof v === 'object') { var name = typeof v.name === 'string' ? v.name : ''; var message = typeof v.message === 'string' ? v.message : ''; return JSON.stringify({ kind: 'error', name: name, message: message }); } return JSON.stringify({ kind: 'value', message: String(v) }); } catch (e) { return JSON.stringify({ kind: 'value', message: '' }); } })()",
      )?;
      Ok(json.to_string()?)
    })
  {
    Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
    Err(_) => serde_json::Value::Null,
  };

  let kind = description
    .get("kind")
    .and_then(|value| value.as_str())
    .unwrap_or("value");
  let message = description
    .get("message")
    .and_then(|value| value.as_str())
    .unwrap_or("")
    .to_string();
  let name = description
    .get("name")
    .and_then(|value| value.as_str())
    .unwrap_or("")
    .to_string();

  let text = if name.is_empty() { message.clone() } else { format!("{name}: {message}") };
  let lowered = text.to_lowercase();
  if lowered.contains("interrupted") {
    return error_info(ScriptErrorCode::Timeout, "script exceeded its time limit");
  }
  if name == "SyntaxError" {
    return error_info(ScriptErrorCode::Syntax, &text);
  }
  if matches!(err, JsError::Allocation)
    || lowered.contains("out of memory")
    || lowered.contains("memory allocation")
  {
    return error_info(ScriptErrorCode::Memory, "script exceeded its memory limit");
  }
  if lowered.contains("stack overflow") || lowered.contains("call stack size exceeded") {
    return error_info(ScriptErrorCode::Stack, "script exceeded its stack limit");
  }
  // QuickJS reports syntax errors as bare strings; thrown Error objects are
  // runtime failures. Anything else is a failed call, not a script bug.
  match kind {
    "string" => error_info(ScriptErrorCode::Syntax, &message),
    "error" => error_info(ScriptErrorCode::Runtime, &text),
    _ => error_info(
      ScriptErrorCode::Runtime,
      if message.is_empty() {
        "script failed without a usable error value"
      } else {
        &message
      },
    ),
  }
}

fn error_info(code: ScriptErrorCode, message: &str) -> ScriptErrorInfo {
  ScriptErrorInfo {
    code,
    message: message.to_string(),
  }
}

const CONSOLE_PREAMBLE: &str = r#"(function () {
  var sink = globalThis.__chatlessConsoleSink;
  var target = globalThis.console || {};
  function fmt(args) {
    var parts = [];
    for (var i = 0; i < args.length; i++) {
      var a = args[i];
      if (typeof a === 'string') { parts.push(a); continue; }
      try { var s = JSON.stringify(a); parts.push(s === undefined ? String(a) : s); }
      catch (e) { parts.push(String(a)); }
    }
    return parts.join(' ');
  }
  var names = ['log', 'info', 'warn', 'error', 'debug'];
  for (var i = 0; i < names.length; i++) {
    (function (name) {
      target[name] = function () { sink(fmt(Array.prototype.slice.call(arguments))); };
    })(names[i]);
  }
  globalThis.console = target;
})();"#;

const WORKSPACE_PREAMBLE: &str = r#"globalThis.workspace = {
  readText: function (name) { return globalThis.__chatlessWorkspaceRead(name); },
  writeText: function (name, content) { return globalThis.__chatlessWorkspaceWrite(name, content); },
  list: function () { var raw = globalThis.__chatlessWorkspaceList(); return raw === '' ? [] : raw.split('\n'); },
  remove: function (name) { return globalThis.__chatlessWorkspaceRemove(name); },
};"#;

const CLOCK_PREAMBLE: &str = r#"globalThis.clock = {
  now: function () { return JSON.parse(globalThis.__chatlessClockNow()); },
};"#;

fn workspace_js_error(op: &'static str, error: WorkspaceError) -> JsError {
  JsError::new_into_js_message("script", op, error.message)
}

fn install_host_bindings<'js>(
  ctx: &rquickjs::Ctx<'js>,
  output: &Arc<Mutex<OutputBuffer>>,
  workspace_root: &std::path::Path,
  file_host: Option<&Arc<dyn ScriptFileHost>>,
  network_host: Option<&Arc<dyn ScriptNetworkHost>>,
  cancel: &Arc<AtomicBool>,
  deadline: Instant,
) -> rquickjs::Result<()> {
  let globals = ctx.globals();

  let sink = output.clone();
  // The closure must not capture a Ctx: a handle captured this way keeps
  // QuickJS GC objects alive past context teardown (JS_FreeRuntime assert).
  // Returning `()` lets the framework convert with the call's own context.
  globals.set(
    "__chatlessConsoleSink",
    Function::new(ctx.clone(), move |line: rquickjs::String| -> rquickjs::Result<()> {
      if let (Ok(mut buffer), Ok(text)) = (sink.lock(), line.to_string()) {
        buffer.push_line(&text);
      }
      Ok(())
    })?,
  )?;
  ctx.eval::<(), _>(CONSOLE_PREAMBLE)?;

  let read_root = workspace_root.to_path_buf();
  globals.set(
    "__chatlessWorkspaceRead",
    Function::new(ctx.clone(), move |name: rquickjs::String| -> rquickjs::Result<String> {
      workspace::read_text(&read_root, &name.to_string()?)
        .map_err(|e| workspace_js_error("read", e))
    })?,
  )?;
  let write_root = workspace_root.to_path_buf();
  globals.set(
    "__chatlessWorkspaceWrite",
    Function::new(
      ctx.clone(),
      move |name: rquickjs::String, content: rquickjs::String| -> rquickjs::Result<()> {
        workspace::write_text(&write_root, &name.to_string()?, &content.to_string()?)
          .map_err(|e| workspace_js_error("write", e))
      },
    )?,
  )?;
  let list_root = workspace_root.to_path_buf();
  globals.set(
    "__chatlessWorkspaceList",
    Function::new(ctx.clone(), move || -> rquickjs::Result<String> {
      workspace::list(&list_root)
        .map(|names| names.join("\n"))
        .map_err(|e| workspace_js_error("list", e))
    })?,
  )?;
  let remove_root = workspace_root.to_path_buf();
  globals.set(
    "__chatlessWorkspaceRemove",
    Function::new(
      ctx.clone(),
      move |name: rquickjs::String| -> rquickjs::Result<bool> {
        workspace::remove(&remove_root, &name.to_string()?)
        .map_err(|e| workspace_js_error("remove", e))
      },
    )?,
  )?;
  ctx.eval::<(), _>(WORKSPACE_PREAMBLE)?;

  globals.set(
    "__chatlessClockNow",
    Function::new(ctx.clone(), || -> rquickjs::Result<String> {
      serde_json::to_string(&clock::now())
        .map_err(|e| JsError::new_into_js_message("script", "clock", e.to_string()))
    })?,
  )?;
  ctx.eval::<(), _>(CLOCK_PREAMBLE)?;

  if let Some(host) = file_host {
    files::install_bindings(ctx, host)?;
  }
  if let Some(host) = network_host {
    net::install_bindings(ctx, host, cancel, deadline)?;
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  fn request(source: &str) -> ScriptRunRequest {
    ScriptRunRequest {
      source: source.to_string(),
      limits: ScriptLimits::default(),
      workspace_root: std::env::temp_dir().join("chatless-script-engine-test"),
      files: None,
      network: None,
    }
  }

  fn no_cancel() -> Arc<AtomicBool> {
    Arc::new(AtomicBool::new(false))
  }

  #[test]
  fn expression_result_is_returned_as_json() {
    let receipt = run(&request("1 + 41"), &no_cancel());
    assert!(receipt.ok, "{receipt:?}");
    assert_eq!(receipt.result, Some(serde_json::json!(42)));
    assert!(!receipt.timed_out && !receipt.cancelled);
  }

  #[test]
  fn object_result_serializes_and_stdout_captures_console_lines() {
    let receipt = run(
      &request("console.log('a', { b: 1 }); console.warn('second'); ({ ok: true })"),
      &no_cancel(),
    );
    assert!(receipt.ok, "{receipt:?}");
    assert_eq!(receipt.result, Some(serde_json::json!({ "ok": true })));
    assert_eq!(receipt.stdout, "a {\"b\":1}\nsecond\n");
    assert!(!receipt.stdout_truncated);
  }

  #[test]
  fn stdout_is_capped_and_flagged() {
    let mut request = request("console.log('x'.repeat(2000)); console.log('lost');");
    request.limits.max_output_bytes = 1024;
    let receipt = run(&request, &no_cancel());
    assert!(receipt.ok);
    assert!(receipt.stdout_truncated, "{receipt:?}");
    assert!(receipt.stdout.len() <= 1024);
    assert!(!receipt.stdout.contains("lost"));
  }

  #[test]
  fn syntax_errors_report_the_syntax_code() {
    let receipt = run(&request("function broken( {"), &no_cancel());
    assert!(!receipt.ok);
    let error = receipt.error.expect("syntax error");
    assert_eq!(error.code, ScriptErrorCode::Syntax, "{error:?}");
    assert!(!error.message.is_empty());
  }

  #[test]
  fn runtime_errors_report_the_thrown_value() {
    let receipt = run(&request("throw new TypeError('bad thing')"), &no_cancel());
    assert!(!receipt.ok);
    let error = receipt.error.expect("runtime error");
    assert_eq!(error.code, ScriptErrorCode::Runtime, "{error:?}");
    assert!(error.message.contains("bad thing"), "{error:?}");
  }

  #[test]
  fn infinite_loops_hit_the_time_limit() {
    let mut request = request("while (true) {}");
    request.limits.timeout_ms = 300;
    let started = Instant::now();
    let receipt = run(&request, &no_cancel());
    assert!(receipt.timed_out, "{receipt:?}");
    assert_eq!(receipt.error.expect("timeout error").code, ScriptErrorCode::Timeout);
    assert!(started.elapsed() < Duration::from_secs(10), "run never returned");
  }

  #[test]
  fn cancellation_stops_a_running_script() {
    let cancel = Arc::new(AtomicBool::new(false));
    let token = cancel.clone();
    let handle = std::thread::spawn(move || {
      std::thread::sleep(Duration::from_millis(300));
      token.store(true, Ordering::Relaxed);
    });
    let mut request = request("while (true) {}");
    request.limits.timeout_ms = 30_000;
    let receipt = run(&request, &cancel);
    handle.join().expect("canceller thread");
    assert!(receipt.cancelled, "{receipt:?}");
    assert!(!receipt.timed_out);
    assert_eq!(receipt.error.expect("cancel error").code, ScriptErrorCode::Cancelled);
  }

  #[test]
  fn memory_hog_is_stopped_by_the_memory_limit() {
    let mut request = request("const blobs = []; while (true) { blobs.push(new Array(1024 * 1024).fill('x')); }");
    request.limits.memory_limit_bytes = 8 * 1024 * 1024;
    request.limits.timeout_ms = 10_000;
    let receipt = run(&request, &no_cancel());
    assert!(!receipt.ok, "{receipt:?}");
    let error = receipt.error.expect("memory error");
    assert!(
      error.code == ScriptErrorCode::Memory || error.code == ScriptErrorCode::Timeout,
      "memory limit must stop the script, got {error:?}"
    );
  }

  #[test]
  fn unbounded_recursion_hits_the_stack_limit() {
    let mut request = request("function f() { return f() + 1; } f();");
    request.limits.stack_limit_bytes = 128 * 1024;
    request.limits.timeout_ms = 10_000;
    let receipt = run(&request, &no_cancel());
    assert!(!receipt.ok, "{receipt:?}");
    let error = receipt.error.expect("stack error");
    assert_eq!(error.code, ScriptErrorCode::Stack, "{error:?}");
  }

  #[test]
  fn workspace_round_trip_is_visible_to_the_script() {
    let root = std::env::temp_dir().join(format!(
      "chatless-script-engine-ws-{}",
      std::process::id()
    ));
    std::fs::create_dir_all(&root).expect("workspace root");
    let mut request = request(
      "workspace.writeText('a.txt', 'from script'); console.log(workspace.list().join(',')); workspace.readText('a.txt')",
    );
    request.workspace_root = root.clone();
    let receipt = run(&request, &no_cancel());
    assert!(receipt.ok, "{receipt:?}");
    assert_eq!(receipt.result, Some(serde_json::json!("from script")));
    assert_eq!(receipt.stdout, "a.txt\n");
    std::fs::remove_dir_all(&root).ok();
  }

  #[test]
  fn workspace_writes_stay_inside_the_conversation_root() {
    let root = std::env::temp_dir().join(format!(
      "chatless-script-engine-escape-{}",
      std::process::id()
    ));
    std::fs::create_dir_all(&root).expect("workspace root");
    let mut request = request("workspace.writeText('../escape.txt', 'nope'); 'done'");
    request.workspace_root = root.clone();
    let receipt = run(&request, &no_cancel());
    assert!(!receipt.ok, "{receipt:?}");
    assert_eq!(
      receipt.error.expect("escape error").code,
      ScriptErrorCode::Runtime,
      "a host refusal reaches the script as a thrown error"
    );
    assert!(!root.join("../escape.txt").exists());
    std::fs::remove_dir_all(&root).ok();
  }

  struct FakeNetworkHost {
    response: crate::script::net::FetchResponse,
  }

  impl crate::script::net::ScriptNetworkHost for FakeNetworkHost {
    fn fetch(
      &self,
      request: crate::script::net::FetchRequest,
      cancel: &Arc<AtomicBool>,
    ) -> Result<crate::script::net::FetchResponse, crate::script::net::FetchError> {
      assert!(!cancel.load(Ordering::Relaxed));
      assert_eq!(request.method, "POST");
      assert_eq!(request.url, "https://example.test/items");
      assert_eq!(request.body.as_deref(), Some("raw-body"));
      assert_eq!(request.headers, vec![("X-Test".to_string(), "yes".to_string())]);
      Ok(self.response.clone())
    }
  }

  #[test]
  fn fetch_is_absent_without_a_network_host() {
    let receipt = run(&request("typeof fetch"), &no_cancel());
    assert!(receipt.ok, "{receipt:?}");
    assert_eq!(receipt.result, Some(serde_json::json!("undefined")));
  }

  #[test]
  fn fetch_returns_an_async_response_with_json_and_headers_when_granted() {
    let mut request = request(
      "(async () => { const r = await fetch('https://example.test/items', { method: 'POST', headers: { 'X-Test': 'yes' }, body: 'raw-body' }); return { status: r.status, ok: r.ok, body: await r.text(), json: await r.json(), header: r.headers['x-test'] }; })()",
    );
    request.network = Some(Arc::new(FakeNetworkHost {
      response: crate::script::net::FetchResponse {
        status: 201,
        ok: true,
        headers: vec![("x-test".to_string(), "yes".to_string())],
        body: "{\"a\":1}".to_string(),
        body_truncated: false,
      },
    }));
    let receipt = run(&request, &no_cancel());
    assert!(receipt.ok, "{receipt:?}");
    assert_eq!(
      receipt.result,
      Some(serde_json::json!({
        "status": 201,
        "ok": true,
        "body": "{\"a\":1}",
        "json": { "a": 1 },
        "header": "yes"
      }))
    );
  }

  #[test]
  fn clock_now_reports_consistent_fields() {
    let receipt = run(
      &request("var c = clock.now(); console.log(c.isoUtc); [c.unixMs > 0, c.isoUtc.endsWith('Z'), c.weekday.length > 0]"),
      &no_cancel(),
    );
    assert!(receipt.ok, "{receipt:?}");
    assert_eq!(
      receipt.result,
      Some(serde_json::json!([true, true, true])),
      "{receipt:?}"
    );
  }

  #[test]
  fn promises_are_drained_before_the_result_is_read() {
    let receipt = run(&request("Promise.resolve(7)"), &no_cancel());
    assert!(receipt.ok, "{receipt:?}");
    assert_eq!(receipt.result, Some(serde_json::json!(7)));
  }
}