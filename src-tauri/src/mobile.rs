//! Experimental mobile composition root. Desktop process, workspace and embedding
//! commands are deliberately not registered until their mobile boundaries exist.
use crate::{agent_runtime, http_client, http_request, mcp, sse, tool_result_cleanup};

#[cfg(target_os = "android")]
mod android_countdown;
#[cfg(target_os = "android")]
mod android_photo;

#[cfg(target_os = "android")]
pub(crate) mod android_directory;

#[cfg(target_os = "android")]
mod android_document;

#[cfg(target_os = "android")]
mod android_photo_batch;

#[cfg(target_os = "android")]
mod android_export;

// The opener 2.2.3 JS command calls the desktop free function. The app
// handle routes through Android's ACTION_VIEW instead. Only allow web URLs.
#[cfg(target_os = "android")]
#[tauri::command]
async fn open_android_web_url(app: tauri::AppHandle, url: tauri::Url) -> Result<(), String> {
  use tauri_plugin_opener::OpenerExt;
  if !matches!(url.scheme(), "https" | "http") || url.host_str().is_none() {
    return Err("Expected a web URL".into());
  }
  app.opener()
    .open_url(url.as_str(), None::<&str>)
    .map_err(|_| "Could not open a browser".to_string())
}

pub fn run() {
  let builder = tauri::Builder::default();
  #[cfg(target_os = "android")]
  let builder = builder.plugin(android_countdown::init());
  #[cfg(target_os = "android")]
  let builder = builder.plugin(android_photo::init());
  #[cfg(target_os = "android")]
  let builder = builder.plugin(android_photo_batch::init());
  #[cfg(target_os = "android")]
  let builder = builder.plugin(android_export::init());
  let builder = builder.plugin(android_document::init());
  let builder = builder.plugin(android_directory::init());

  builder
    .plugin(tauri_plugin_os::init())
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_http::init())
    .plugin(tauri_plugin_store::Builder::new().build())
    .plugin(tauri_plugin_sql::Builder::default().build())
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_log::Builder::new().level(log::LevelFilter::Info).build())
    .manage(sse::AppState::new())
    .manage(mcp::state::McpState::new())
    .invoke_handler(tauri::generate_handler![
      crate::greet,
      #[cfg(target_os = "android")]
      open_android_web_url,
      crate::set_log_level,
      #[cfg(target_os = "android")]
      android_countdown::start_android_countdown,
      #[cfg(target_os = "android")]
      android_photo::acquire_android_photo,
      #[cfg(target_os = "android")]
      android_document::pick_android_document,
      #[cfg(target_os = "android")]
      android_directory::pick_android_directory,
      #[cfg(target_os = "android")]
      android_directory::android_directory_selection,
      #[cfg(target_os = "android")]
      android_directory::android_directory_roots,
      #[cfg(target_os = "android")]
      android_directory::set_android_directory_root,
      #[cfg(target_os = "android")]
      android_directory::revoke_android_directory_root,
      #[cfg(target_os = "android")]
      crate::script::script_run,
      #[cfg(target_os = "android")]
      crate::script::script_cancel,
      #[cfg(target_os = "android")]
      android_directory::forget_android_directory,
      #[cfg(target_os = "android")]
      android_directory::inventory_android_directory,
      #[cfg(target_os = "android")]
      android_directory::summarize_android_directory,
      #[cfg(target_os = "android")]
      android_directory::export_android_directory,
      #[cfg(target_os = "android")]
      android_directory::read_android_directory_file,
      #[cfg(target_os = "android")]
      android_directory::write_android_directory_file,
            android_directory::rename_android_directory,
            android_directory::move_android_directory,
      #[cfg(target_os = "android")]
      android_directory::authorize_android_directory_write,
      #[cfg(target_os = "android")]
      android_photo_batch::pick_android_photo_batch,
      #[cfg(target_os = "android")]
      android_photo_batch::android_photo_batch_selection,
      #[cfg(target_os = "android")]
      android_photo_batch::forget_android_photo_batch,
      #[cfg(target_os = "android")]
      android_photo_batch::inventory_android_photo_batch,
      #[cfg(target_os = "android")]
      android_export::create_android_pdf,
      #[cfg(target_os = "android")]
      android_export::share_android_export_file,
      #[cfg(target_os = "android")]
      android_export::save_android_export_file,
      sse::start_sse,
      sse::stop_sse,
      http_client::get_http_client_info,
      http_request::send_http_request,
      crate::web_search::commands::native_web_search,
      crate::web_search::commands::native_web_fetch,
      agent_runtime::agent_create_run,
      agent_runtime::agent_append_event,
      agent_runtime::agent_commit_model_step,
      agent_runtime::agent_set_run_status,
      agent_runtime::agent_save_checkpoint,
      agent_runtime::agent_request_approval,
      agent_runtime::agent_decide_approval,
      tool_result_cleanup::drain_tool_result_cleanup,
      mcp::commands::mcp_connect,
      mcp::commands::mcp_disconnect,
      mcp::commands::mcp_list_tools,
      mcp::commands::mcp_call_tool,
      mcp::commands::mcp_list_resources,
      mcp::commands::mcp_read_resource,
      mcp::commands::mcp_list_prompts,
      mcp::commands::mcp_get_prompt,
    ])
    .run(tauri::generate_context!())
    .expect("error while running experimental mobile application");
}
