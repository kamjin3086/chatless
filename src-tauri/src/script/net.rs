//! Explicit, bounded network host for embedded scripts (#326).
//!
//! The host never inherits Chatless's provider credentials, cookie jar or
//! browser headers. A script only gets `fetch` when the caller installed this
//! binding under the separate script-network grant; requests are HTTP(S),
//! bounded by method/header/body/response/time limits, and cancellable while
//! the Agent run or grant is revoked.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use reqwest::header::{HeaderName, HeaderValue};
use reqwest::{Client, Method, Url};
use rquickjs::{Ctx, Function};
use serde::Deserialize;

pub const FETCH_DEFAULT_TIMEOUT_MS: u64 = 30_000;
pub const FETCH_MAX_TIMEOUT_MS: u64 = 60_000;
pub const FETCH_MAX_RESPONSE_BYTES: usize = 512 * 1024;
const FETCH_MAX_REQUEST_BODY_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchRequest {
  pub method: String,
  pub url: String,
  pub headers: Vec<(String, String)>,
  pub body: Option<String>,
  pub timeout_ms: u64,
  pub max_response_bytes: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchResponse {
  pub status: u16,
  pub ok: bool,
  pub headers: Vec<(String, String)>,
  pub body: String,
  pub body_truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchError {
  pub code: &'static str,
  pub message: String,
}

impl FetchError {
  fn new(code: &'static str, message: impl Into<String>) -> Self {
    Self {
      code,
      message: message.into(),
    }
  }
}

/// Sync seam called by the QuickJS binding. The Tauri implementation blocks
/// its worker thread on the async HTTP client; tests can provide a fake host
/// for engine-level behavior.
pub trait ScriptNetworkHost: Send + Sync {
  fn fetch(
    &self,
    request: FetchRequest,
    cancel: &Arc<AtomicBool>,
  ) -> Result<FetchResponse, FetchError>;
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FetchWireRequest {
  url: String,
  #[serde(default)]
  method: Option<String>,
  #[serde(default)]
  headers: Option<BTreeMap<String, String>>,
  #[serde(default)]
  body: Option<String>,
  #[serde(default)]
  timeout_ms: Option<u64>,
}

fn parse_request(payload: &str) -> Result<FetchRequest, FetchError> {
  let wire: FetchWireRequest = serde_json::from_str(payload)
    .map_err(|e| FetchError::new("INVALID_REQUEST", format!("invalid fetch request: {e}")))?;
  let url = Url::parse(wire.url.trim())
    .map_err(|e| FetchError::new("INVALID_URL", format!("invalid fetch URL: {e}")))?;
  match url.scheme() {
    "http" | "https" => {}
    other => {
      return Err(FetchError::new(
        "UNSUPPORTED_SCHEME",
        format!("only http and https URLs are supported, not '{other}'"),
      ))
    }
  }
  if url.host_str().is_none() {
    return Err(FetchError::new("INVALID_URL", "fetch URL has no host"));
  }
  let method = wire
    .method
    .unwrap_or_else(|| "GET".to_string())
    .trim()
    .to_ascii_uppercase();
  if !matches!(
    method.as_str(),
    "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS"
  ) {
    return Err(FetchError::new(
      "INVALID_METHOD",
      format!("unsupported HTTP method '{method}'"),
    ));
  }
  let body = wire.body;
  if body.as_ref().is_some_and(|b| b.len() > FETCH_MAX_REQUEST_BODY_BYTES) {
    return Err(FetchError::new(
      "REQUEST_TOO_LARGE",
      format!("request body exceeds {FETCH_MAX_REQUEST_BODY_BYTES} bytes"),
    ));
  }
  let timeout_ms = wire
    .timeout_ms
    .unwrap_or(FETCH_DEFAULT_TIMEOUT_MS)
    .clamp(1, FETCH_MAX_TIMEOUT_MS);
  let headers = wire
    .headers
    .unwrap_or_default()
    .into_iter()
    .map(|(name, value)| (name, value))
    .collect();
  let request = FetchRequest {
    method,
    url: url.to_string(),
    headers,
    body,
    timeout_ms,
    max_response_bytes: FETCH_MAX_RESPONSE_BYTES,
  };
  validate_request(&request)?;
  Ok(request)
}

fn validate_request(request: &FetchRequest) -> Result<(Method, HeaderNameList, Url), FetchError> {
  if !(1..=FETCH_MAX_TIMEOUT_MS).contains(&request.timeout_ms) {
    return Err(FetchError::new("INVALID_REQUEST", "invalid fetch timeout"));
  }
  if request.max_response_bytes == 0 || request.max_response_bytes > FETCH_MAX_RESPONSE_BYTES {
    return Err(FetchError::new("INVALID_REQUEST", "invalid response limit"));
  }
  let url = Url::parse(request.url.trim())
    .map_err(|e| FetchError::new("INVALID_URL", format!("invalid fetch URL: {e}")))?;
  match url.scheme() {
    "http" | "https" => {}
    other => {
      return Err(FetchError::new(
        "UNSUPPORTED_SCHEME",
        format!("only http and https URLs are supported, not '{other}'"),
      ))
    }
  }
  if url.host_str().is_none() {
    return Err(FetchError::new("INVALID_URL", "fetch URL has no host"));
  }
  let method = Method::from_bytes(request.method.as_bytes())
    .map_err(|_| FetchError::new("INVALID_METHOD", "invalid HTTP method"))?;
  let mut headers = HeaderNameList::new();
  for (name, value) in &request.headers {
    let header_name = HeaderName::from_bytes(name.as_bytes())
      .map_err(|_| FetchError::new("INVALID_HEADER", format!("invalid header name '{name}'")))?;
    let header_value = HeaderValue::from_str(value)
      .map_err(|_| FetchError::new("INVALID_HEADER", format!("invalid value for header '{name}'")))?;
    headers.push((header_name, header_value));
  }
  if request
    .body
    .as_ref()
    .is_some_and(|body| body.len() > FETCH_MAX_REQUEST_BODY_BYTES)
  {
    return Err(FetchError::new(
      "REQUEST_TOO_LARGE",
      format!("request body exceeds {FETCH_MAX_REQUEST_BODY_BYTES} bytes"),
    ));
  }
  Ok((method, headers, url))
}

type HeaderNameList = Vec<(HeaderName, HeaderValue)>;

fn map_reqwest_error(error: reqwest::Error) -> FetchError {
  if error.is_timeout() {
    FetchError::new("FETCH_TIMEOUT", "fetch request timed out")
  } else {
    FetchError::new("NETWORK_ERROR", format!("fetch failed: {error}"))
  }
}

fn cancelled() -> FetchError {
  FetchError::new("FETCH_CANCELLED", "fetch was cancelled")
}

/// Fetch with a client that has no ambient cookies or Chatless credentials.
/// Cancellation is polled while waiting for headers and while streaming the
/// body, and the caller-provided timeout bounds the total request.
pub async fn fetch_with_client(
  client: &Client,
  request: FetchRequest,
  cancel: &Arc<AtomicBool>,
) -> Result<FetchResponse, FetchError> {
  let (method, headers, url) = validate_request(&request)?;
  if cancel.load(Ordering::Relaxed) {
    return Err(cancelled());
  }
  let mut builder = client
    .request(method, url)
    .timeout(Duration::from_millis(request.timeout_ms));
  for (name, value) in headers {
    builder = builder.header(name, value);
  }
  if let Some(body) = request.body {
    builder = builder.body(body);
  }

  let send = builder.send();
  tokio::pin!(send);
  let mut ticker = tokio::time::interval(Duration::from_millis(25));
  ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
  let response = loop {
    tokio::select! {
      result = &mut send => break result.map_err(map_reqwest_error)?,
      _ = ticker.tick() => {
        if cancel.load(Ordering::Relaxed) {
          return Err(cancelled());
        }
      }
    }
  };

  let status = response.status().as_u16();
  let ok = response.status().is_success();
  let mut response_headers = BTreeMap::<String, String>::new();
  for (name, value) in response.headers() {
    let key = name.as_str().to_ascii_lowercase();
    let text = value.to_str().unwrap_or("").to_string();
    response_headers
      .entry(key)
      .and_modify(|existing| {
        existing.push_str(", ");
        existing.push_str(&text);
      })
      .or_insert(text);
  }

  let mut stream = response.bytes_stream();
  let mut body = Vec::new();
  let mut truncated = false;
  loop {
    tokio::select! {
      chunk = stream.next() => {
        match chunk {
          Some(Ok(bytes)) => {
            if body.len().saturating_add(bytes.len()) > request.max_response_bytes {
              let remaining = request.max_response_bytes.saturating_sub(body.len());
              body.extend_from_slice(&bytes[..remaining]);
              truncated = true;
              break;
            }
            body.extend_from_slice(&bytes);
          }
          Some(Err(error)) => return Err(map_reqwest_error(error)),
          None => break,
        }
      }
      _ = ticker.tick() => {
        if cancel.load(Ordering::Relaxed) {
          return Err(cancelled());
        }
      }
    }
  }
  let text = match std::str::from_utf8(&body) {
    Ok(text) => text.to_string(),
    Err(error) => String::from_utf8_lossy(&body[..error.valid_up_to()]).into_owned(),
  };
  Ok(FetchResponse {
    status,
    ok,
    headers: response_headers.into_iter().collect(),
    body: text,
    body_truncated: truncated,
  })
}

fn envelope_ok(response: &FetchResponse) -> String {
  serde_json::json!({
    "ok": true,
    "value": {
      "status": response.status,
      "ok": response.ok,
      "headers": response.headers.iter().cloned().collect::<BTreeMap<_, _>>(),
      "body": response.body,
      "bodyTruncated": response.body_truncated,
    }
  })
  .to_string()
}

fn envelope_err(error: &FetchError) -> String {
  serde_json::json!({
    "ok": false,
    "code": error.code,
    "message": error.message,
  })
  .to_string()
}

const FETCH_PREAMBLE: &str = r#"(function () {
  function settle(run) {
    var raw;
    try { raw = run(); } catch (error) { return Promise.reject(error); }
    var envelope;
    try { envelope = JSON.parse(raw); } catch (error) { return Promise.reject(error); }
    if (envelope.ok) {
      var value = envelope.value;
      var body = value.body;
      return Promise.resolve({
        status: value.status,
        ok: value.ok,
        headers: value.headers || {},
        body: body,
        bodyTruncated: !!value.bodyTruncated,
        text: function () { return Promise.resolve(body); },
        json: function () { return Promise.resolve().then(function () { return JSON.parse(body); }); },
      });
    }
    var error = new Error(envelope.message || envelope.code || 'fetch failed');
    error.code = envelope.code;
    return Promise.reject(error);
  }
  globalThis.fetch = function (input, init) {
    var options = init || {};
    var headers = {};
    if (options.headers && typeof options.headers === 'object') {
      Object.keys(options.headers).forEach(function (key) { headers[String(key)] = String(options.headers[key]); });
    }
    var request = {
      url: String(input),
      method: options.method === undefined ? 'GET' : String(options.method),
      headers: headers,
      body: options.body === undefined || options.body === null ? null : String(options.body),
      timeoutMs: options.timeoutMs === undefined ? undefined : Number(options.timeoutMs),
    };
    return settle(function () { return globalThis.__chatlessFetch(JSON.stringify(request)); });
  };
})();"#;

/// Installs the Promise-based `fetch` global only for an authorized run. The
/// caller supplies the deadline so a fetch cannot outlive the script timeout;
/// `host` owns the actual request and cancellation checks.
pub fn install_bindings<'js>(
  ctx: &Ctx<'js>,
  host: &Arc<dyn ScriptNetworkHost>,
  cancel: &Arc<AtomicBool>,
  deadline: Instant,
) -> rquickjs::Result<()> {
  {
    let host = Arc::clone(host);
    let cancel = Arc::clone(cancel);
    ctx.globals().set(
      "__chatlessFetch",
      Function::new(ctx.clone(), move |payload: String| -> rquickjs::Result<String> {
        let mut request = match parse_request(&payload) {
          Ok(request) => request,
          Err(error) => return Ok(envelope_err(&error)),
        };
        let remaining = deadline
          .saturating_duration_since(Instant::now())
          .as_millis()
          .min(u128::from(FETCH_MAX_TIMEOUT_MS)) as u64;
        if remaining == 0 {
          return Ok(envelope_err(&FetchError::new(
            "FETCH_TIMEOUT",
            "fetch request timed out",
          )));
        }
        request.timeout_ms = request.timeout_ms.min(remaining).max(1);
        Ok(match host.fetch(request, &cancel) {
          Ok(response) => envelope_ok(&response),
          Err(error) => envelope_err(&error),
        })
      })?,
    )?;
  }
  ctx.eval::<(), _>(FETCH_PREAMBLE)?;
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::Arc;
  use tokio::io::{AsyncReadExt, AsyncWriteExt};
  use tokio::net::TcpListener;

  async fn one_http_server(status: &'static str, body: &'static str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
      if let Ok((mut socket, _)) = listener.accept().await {
        let mut request = [0u8; 8192];
        let _ = socket.read(&mut request).await;
        let response = format!(
          "HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
          body.len()
        );
        let _ = socket.write_all(response.as_bytes()).await;
        let _ = socket.shutdown().await;
      }
    });
    format!("http://{addr}/")
  }

  #[test]
  fn rejects_bad_urls_methods_and_headers_before_network() {
    let bad = [
      ("{\"url\":\"ftp://example.test/x\"}", "UNSUPPORTED_SCHEME"),
      ("{\"url\":\"not a url\"}", "INVALID_URL"),
      ("{\"url\":\"http://127.0.0.1/\",\"method\":\"TRACE\"}", "INVALID_METHOD"),
      ("{\"url\":\"http://127.0.0.1/\",\"headers\":{\"bad header\":\"x\"}}", "INVALID_HEADER"),
      ("not-json", "INVALID_REQUEST"),
    ];
    for (payload, code) in bad {
      assert_eq!(parse_request(payload).unwrap_err().code, code, "{payload}");
    }
  }

  #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
  async fn gets_headers_body_and_non_success_status_from_local_server() {
    let url = one_http_server("201 Created", "hello").await;
    let client = Client::builder().no_gzip().build().unwrap();
    let request = parse_request(&format!("{{\"url\":\"{url}\"}}")).unwrap();
    let cancel = Arc::new(AtomicBool::new(false));
    let response = fetch_with_client(&client, request, &cancel).await.unwrap();
    assert_eq!(response.status, 201);
    assert!(response.ok);
    assert_eq!(response.body, "hello");
    assert!(!response.body_truncated);
    assert!(!response.headers.is_empty());
  }

  #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
  async fn posts_body_with_headers_and_handles_cancellation() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
      let (mut socket, _) = listener.accept().await.unwrap();
      let mut bytes = Vec::new();
      let mut buf = [0u8; 4096];
      loop {
        let n = socket.read(&mut buf).await.unwrap();
        if n == 0 { break; }
        bytes.extend_from_slice(&buf[..n]);
        if bytes.windows(4).any(|w| w == b"\r\n\r\n") { break; }
      }
      let raw = String::from_utf8_lossy(&bytes);
      assert!(raw.starts_with("POST /submit HTTP/1.1"), "{raw}");
      assert!(raw.to_ascii_lowercase().contains("x-test: yes"));
      assert!(raw.contains("payload=data"));
      let response = "HTTP/1.1 404 Not Found\r\nContent-Length: 7\r\nConnection: close\r\n\r\nmissing";
      let _ = socket.write_all(response.as_bytes()).await;
    });
    let client = Client::builder().no_gzip().build().unwrap();
    let request = parse_request(&format!(
      "{{\"url\":\"http://{addr}/submit\",\"method\":\"POST\",\"headers\":{{\"X-Test\":\"yes\"}},\"body\":\"payload=data\"}}"
    ))
    .unwrap();
    let response = fetch_with_client(&client, request, &Arc::new(AtomicBool::new(false)))
      .await
      .unwrap();
    assert_eq!(response.status, 404);
    assert!(!response.ok);
    assert_eq!(response.body, "missing");
    server.await.unwrap();

    let hanging = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = hanging.local_addr().unwrap();
    tokio::spawn(async move {
      let (mut socket, _) = hanging.accept().await.unwrap();
      let _ = socket.read(&mut [0u8; 1024]).await;
      tokio::time::sleep(Duration::from_secs(5)).await;
    });
    let request = parse_request(&format!("{{\"url\":\"http://{addr}/slow\",\"timeoutMs\":200}}"))
      .unwrap();
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_task = cancel.clone();
    tokio::spawn(async move {
      tokio::time::sleep(Duration::from_millis(50)).await;
      cancel_task.store(true, Ordering::Relaxed);
    });
    let error = fetch_with_client(&client, request, &cancel).await.unwrap_err();
    assert_eq!(error.code, "FETCH_CANCELLED");
  }

  #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
  async fn times_out_a_slow_request_with_the_explicit_code() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
      if let Ok((mut socket, _)) = listener.accept().await {
        let _ = socket.read(&mut [0u8; 1024]).await;
        tokio::time::sleep(Duration::from_secs(5)).await;
      }
    });
    let client = Client::builder().no_gzip().build().unwrap();
    let request = parse_request(&format!(
      "{{\"url\":\"http://{addr}/slow\",\"timeoutMs\":120}}"
    ))
    .unwrap();
    let error = fetch_with_client(&client, request, &Arc::new(AtomicBool::new(false)))
      .await
      .unwrap_err();
    assert_eq!(error.code, "FETCH_TIMEOUT");
  }

  #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
  async fn caps_response_body_and_truncates_at_utf8_boundary() {
    let body = "abc".repeat(FETCH_MAX_RESPONSE_BYTES / 3 + 10);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let body_for_server: &'static str = Box::leak(body.into_boxed_str());
    tokio::spawn(async move {
      let (mut socket, _) = listener.accept().await.unwrap();
      let _ = socket.read(&mut [0u8; 4096]).await;
      let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body_for_server.len(),
        body_for_server
      );
      let _ = socket.write_all(response.as_bytes()).await;
    });
    let client = Client::builder().no_gzip().build().unwrap();
    let request = parse_request(&format!("{{\"url\":\"http://{addr}/big\"}}")).unwrap();
    let response = fetch_with_client(&client, request, &Arc::new(AtomicBool::new(false)))
      .await
      .unwrap();
    assert!(response.body_truncated);
    assert!(response.body.len() <= FETCH_MAX_RESPONSE_BYTES);
    assert!(response.body.is_ascii());
  }
}
