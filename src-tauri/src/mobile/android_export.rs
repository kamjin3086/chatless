use crate::android_plugin;
use serde::{Deserialize, Serialize};
const PDF_DOCUMENT_CHAR_LIMIT: usize = 4_000_000;

use tauri::{
  plugin::{PluginHandle, TauriPlugin},
  State, Wry,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShareRequest {
  name: String,
  mime_type: String,
  base64: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ShareReceipt {
  pub status: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveRequest {
  name: String,
  mime_type: String,
  text: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SaveReceipt {
  pub status: String,
  pub name: String,
  pub location: String,
}

#[derive(Serialize)]
struct PdfRequest {
  document: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PdfReceipt {
  pub pdf_base64: String,
}

pub(super) struct AndroidExport(PluginHandle<Wry>);

pub(super) fn init() -> TauriPlugin<Wry> {
  android_plugin::init("android_export", "AndroidExportPlugin", AndroidExport)
}

#[tauri::command]
pub(super) async fn create_android_pdf(
  export: State<'_, AndroidExport>,
  document: String,
) -> Result<PdfReceipt, String> {
  if document.trim().is_empty() || document.chars().count() > PDF_DOCUMENT_CHAR_LIMIT {
    return Err("PDF export is too large (maximum 4 MB of text).".into());
  }
  android_plugin::call(
    &export.0,
    "android_export",
    "createPdf",
    PdfRequest { document },
  )
  .await
}

#[tauri::command]
pub(super) async fn share_android_export_file(
  export: State<'_, AndroidExport>,
  name: String,
  mime_type: String,
  base64: String,
) -> Result<ShareReceipt, String> {
  let safe_name = name.trim();
  if safe_name.is_empty()
    || safe_name.len() > 180
    || !safe_name.ends_with(match mime_type.as_str() {
      "application/pdf" => ".pdf",
      "application/json;charset=utf-8" => ".json",
      "text/markdown;charset=utf-8" => ".md",
      "text/plain;charset=utf-8" => ".txt",
      _ => return Err("Unsupported export format.".into()),
    })
  {
    return Err("Invalid export file name.".into());
  }
  android_plugin::call(
    &export.0,
    "android_export",
    "shareFile",
    ShareRequest { name: safe_name.to_owned(), mime_type, base64 },
  )
  .await
}
#[tauri::command]
pub(super) async fn save_android_export_file(
  export: State<'_, AndroidExport>,
  name: String,
  mime_type: String,
  text: String,
) -> Result<SaveReceipt, String> {
  let safe_name = name.trim();
  if safe_name.is_empty()
    || safe_name.len() > 180
    || !safe_name.ends_with(".txt")
    || mime_type != "text/plain;charset=utf-8"
  {
    return Err("Invalid text export file.".into());
  }
  if text.len() > 4_000_000 {
    return Err("Text export is too large.".into());
  }
  android_plugin::call(
    &export.0,
    "android_export",
    "saveTextFile",
    SaveRequest {
      name: safe_name.to_owned(),
      mime_type,
      text,
    },
  )
  .await
}
