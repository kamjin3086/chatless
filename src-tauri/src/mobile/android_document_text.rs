use pdf_extract::content::{Content, Operation};
use pdf_extract::{Dictionary, Document, Object, ObjectId, Stream};
use serde::Serialize;
use std::{fmt, io::Read, panic::catch_unwind};

const MAX_INPUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_TEXT_BYTES: usize = 1024 * 1024;
const MAX_PDF_PAGES: usize = 200;

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DocumentFormat {
  Pdf,
  Text,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum DocumentPickResult {
  Ready {
    name: String,
    format: DocumentFormat,
    sections: Vec<String>,
  },
  Cancelled,
  Empty,
  Inaccessible,
  Oversized,
  Scanned,
  Unsupported,
}

use DocumentPickResult::*;

pub(crate) fn extract_document(reader: impl Read, name: String, mime: &str) -> DocumentPickResult {
  let lowercase_name = name.to_ascii_lowercase();
  let format = if mime == "application/pdf" || lowercase_name.ends_with(".pdf") {
    DocumentFormat::Pdf
  } else if mime == "text/plain" || lowercase_name.ends_with(".txt") {
    DocumentFormat::Text
  } else {
    return Unsupported;
  };

  let max_bytes = match format {
    DocumentFormat::Pdf => MAX_INPUT_BYTES,
    DocumentFormat::Text => MAX_TEXT_BYTES,
  };
  let mut bytes = Vec::new();
  if reader
    .take((max_bytes + 1) as u64)
    .read_to_end(&mut bytes)
    .is_err()
  {
    return Inaccessible;
  }
  if bytes.len() > max_bytes {
    return Oversized;
  }

  let sections = match format {
    DocumentFormat::Pdf => {
      if !bytes.starts_with(b"%PDF-") {
        return Unsupported;
      }
      // The existing PDF parser can panic on malformed structures, not just return errors.
      match catch_unwind(|| extract_pdf(&bytes)).unwrap_or(Err(Unsupported)) {
        Ok(sections) => sections,
        Err(result) => return result,
      }
    }
    DocumentFormat::Text => {
      let Ok(text) = String::from_utf8(bytes) else {
        return Unsupported;
      };
      let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
      if text
        .chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\t' | '\n' | '\r' | '\u{c}'))
      {
        return Unsupported;
      }
      if text.trim().is_empty() {
        return Empty;
      }
      vec![text.to_owned()]
    }
  };
  Ready {
    name,
    format,
    sections,
  }
}

struct BoundedPage {
  text: String,
  remaining: usize,
  overflow: bool,
}

impl fmt::Write for BoundedPage {
  fn write_str(&mut self, text: &str) -> fmt::Result {
    if text.len() > self.remaining {
      self.overflow = true;
      return Err(fmt::Error);
    }
    self.remaining -= text.len();
    self.text.push_str(text);
    Ok(())
  }
}

impl<'a> pdf_extract::ConvertToFmt for &'a mut BoundedPage {
  type Writer = Self;
  fn convert(self) -> Self::Writer {
    self
  }
}

fn extract_pdf(bytes: &[u8]) -> Result<Vec<String>, DocumentPickResult> {
  let mut document = pdf_extract::Document::load_mem(bytes).map_err(|_| Unsupported)?;
  if document.is_encrypted() {
    return Err(Unsupported);
  }
  let pages = document.get_pages();
  if pages.is_empty() {
    return Err(Unsupported);
  }
  if pages.len() > MAX_PDF_PAGES {
    return Err(Oversized);
  }

  let mut remaining = MAX_TEXT_BYTES;
  let mut sections = Vec::with_capacity(pages.len());
  for (page, object_id) in pages {
    let mut writer = BoundedPage {
      text: String::new(),
      remaining,
      overflow: false,
    };
    if !document.get_page_contents(object_id).is_empty() {
      let mut output = pdf_extract::PlainTextOutput::new(&mut writer);
      output_doc_page_with_quotes(&mut document, page, object_id, &mut output).map_err(|_| {
        if writer.overflow {
          Oversized
        } else {
          Unsupported
        }
      })?;
    }
    remaining = writer.remaining;
    sections.push(writer.text.trim().to_owned());
  }
  if sections.iter().all(|page| page.trim().is_empty()) {
    return Err(Scanned);
  }
  Ok(sections)
}

/// pdf-extract 0.7.12 has no `process_stream` arm for the `'` and `"` text
/// operators, so producers that write consecutive lines with `TL` + `'`
/// (Ghostscript does) lose every line after the first `Tj` (#216). lopdf
/// concatenates a page's content streams and pdf-extract decodes that
/// concatenation once, so normalization parses the same bytes; an operand
/// or operator split across streams stays whole. Only well-formed parsed
/// operators are rewritten: `string '` == `T*` + `string Tj`, and
/// `aw ac string "` == `aw Tw` + `ac Tc` + `T*` + `string Tj`.
fn quote_operator_content(document: &Document, page_id: ObjectId) -> Option<Vec<u8>> {
  let decoded = document.get_page_content(page_id).ok()?;
  if !decoded.contains(&b'\'') && !decoded.contains(&b'"') {
    return None;
  }
  let (operations, changed) = rewrite_quote_operations(Content::decode(&decoded).ok()?.operations);
  if !changed {
    return None;
  }
  Content { operations }.encode().ok()
}

/// Extraction over one page whose decoded content may hold those dropped
/// operators. The rewritten content lives in a fresh stream that replaces the
/// page's Contents only for the duration of `output_doc_page`; the original
/// Contents and the temporary object are put right back afterwards, including
/// on the error path. Original streams are never mutated or removed, and a
/// panic unwinds the whole in-memory document.
fn output_doc_page_with_quotes(
  document: &mut Document,
  page: u32,
  page_id: ObjectId,
  output: &mut dyn pdf_extract::OutputDev,
) -> Result<(), pdf_extract::OutputError> {
  let Some(bytes) = quote_operator_content(document, page_id) else {
    return pdf_extract::output_doc_page(document, output, page);
  };
  let Some(original) = page_contents(document, page_id) else {
    return pdf_extract::output_doc_page(document, output, page);
  };
  let temporary = document.add_object(Stream::new(Dictionary::new(), bytes));
  if !set_page_contents(document, page_id, Object::Reference(temporary)) {
    document.objects.remove(&temporary);
    return pdf_extract::output_doc_page(document, output, page);
  }
  let result = pdf_extract::output_doc_page(document, output, page);
  set_page_contents(document, page_id, original);
  document.objects.remove(&temporary);
  result
}

fn page_contents(document: &Document, page_id: ObjectId) -> Option<Object> {
  document
    .get_object(page_id)
    .ok()?
    .as_dict()
    .ok()?
    .get(b"Contents")
    .ok()
    .cloned()
}

fn set_page_contents(document: &mut Document, page_id: ObjectId, contents: Object) -> bool {
  match document
    .get_object_mut(page_id)
    .and_then(|object| object.as_dict_mut())
  {
    Ok(dict) => {
      dict.set("Contents", contents);
      true
    }
    Err(_) => false,
  }
}

fn rewrite_quote_operations(operations: Vec<Operation>) -> (Vec<Operation>, bool) {
  let mut rewritten = Vec::with_capacity(operations.len());
  let mut changed = false;
  for operation in operations {
    let Operation { operator, mut operands } = operation;
    if operator == "'"
      && operands.len() == 1
      && matches!(operands[0], Object::String(_, _))
    {
      let text = operands.pop().unwrap();
      rewritten.push(Operation::new("T*", Vec::new()));
      rewritten.push(Operation::new("Tj", vec![text]));
      changed = true;
      continue;
    }
    if operator == "\""
      && operands.len() == 3
      && matches!(operands[0], Object::Integer(_) | Object::Real(_))
      && matches!(operands[1], Object::Integer(_) | Object::Real(_))
      && matches!(operands[2], Object::String(_, _))
    {
      let text = operands.pop().unwrap();
      let character_spacing = operands.pop().unwrap();
      let word_spacing = operands.pop().unwrap();
      rewritten.push(Operation::new("Tw", vec![word_spacing]));
      rewritten.push(Operation::new("Tc", vec![character_spacing]));
      rewritten.push(Operation::new("T*", Vec::new()));
      rewritten.push(Operation::new("Tj", vec![text]));
      changed = true;
      continue;
    }
    rewritten.push(Operation { operator, operands });
  }
  (rewritten, changed)
}

#[cfg(test)]
mod tests {
  use super::*;
  use pdf_extract::{dictionary, Document, Object, Stream};

  fn pdf_document(pages: &[&str]) -> Document {
    let mut doc = Document::with_version("1.5");
    let tree = doc.new_object_id();
    let font = doc.add_object(
      dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" },
    );
    let image = doc.add_object(Stream::new(
      dictionary! {
        "Type" => "XObject", "Subtype" => "Image", "Width" => 1, "Height" => 1,
        "BitsPerComponent" => 8, "ColorSpace" => "DeviceGray",
      },
      vec![0],
    ));
    let kids = pages
      .iter()
      .map(|content| {
        let stream = doc.add_object(Stream::new(dictionary! {}, content.as_bytes().to_vec()));
        Object::Reference(doc.add_object(dictionary! {
          "Type" => "Page", "Parent" => tree, "Contents" => stream,
          "Resources" => dictionary! { "Font" => dictionary! { "F1" => font }, "XObject" => dictionary! { "I1" => image } },
        }))
      })
      .collect::<Vec<_>>();
    doc.objects.insert(
      tree,
      Object::Dictionary(dictionary! {
        "Type" => "Pages", "Count" => kids.len() as u32, "Kids" => kids,
        "MediaBox" => vec![0.into(), 0.into(), 200.into(), 200.into()],
      }),
    );
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
    doc.trailer.set("Root", catalog);
    doc
  }

  fn pdf(pages: &[&str]) -> Vec<u8> {
    let mut bytes = Vec::new();
    pdf_document(pages).save_to(&mut bytes).unwrap();
    bytes
  }

  #[test]
  fn extracts_pdf_pages_without_renumbering_blank_pages() {
    let bytes = pdf(&["", "BT /F1 12 Tf 10 100 Td (River on page two) Tj ET"]);
    let Ready {
      format: DocumentFormat::Pdf,
      sections,
      ..
    } = extract_document(&bytes[..], "source.pdf".into(), "application/pdf")
    else {
      panic!("expected extracted PDF pages");
    };
    assert_eq!(sections, ["", "River on page two"]);
  }

  #[test]
  fn detects_non_text_pdf_and_rejects_invalid_or_oversized_documents() {
    let bytes = pdf(&["q 32 0 0 32 0 0 cm /I1 Do Q"]);
    assert!(matches!(
      extract_document(&bytes[..], "scan.pdf".into(), "application/pdf"),
      Scanned
    ));
    assert!(matches!(
      extract_document(&b"%PDF-nope"[..], "bad.pdf".into(), "application/pdf"),
      Unsupported
    ));
    let pages = vec![""; MAX_PDF_PAGES + 1];
    assert!(matches!(
      extract_document(&pdf(&pages)[..], "large.pdf".into(), "application/pdf"),
      Oversized
    ));
    assert!(matches!(
      extract_document(std::io::repeat(0), "large.txt".into(), "text/plain"),
      Oversized
    ));
  }

  #[test]
  fn accepts_utf8_text_and_preserves_line_breaks_without_accepting_binary() {
    let text = "\u{feff}中文\r\n\r\nRiver\n";
    let Ready {
      format: DocumentFormat::Text,
      sections,
      ..
    } = extract_document(text.as_bytes(), "source.txt".into(), "text/plain")
    else {
      panic!("expected UTF-8 text");
    };
    assert_eq!(sections, ["中文\r\n\r\nRiver\n"]);
    assert!(matches!(
      extract_document(&b"\0\xff"[..], "invalid.txt".into(), "text/plain"),
      Unsupported
    ));
    assert!(matches!(
      extract_document(&b"hello"[..], "other.zip".into(), "application/zip"),
      Unsupported
    ));
    assert!(matches!(
      extract_document(&b" \n "[..], "empty.txt".into(), "text/plain"),
      Empty
    ));
  }

  fn extracted_pages(bytes: &[u8]) -> Vec<String> {
    match extract_document(bytes, "fixture.pdf".into(), "application/pdf") {
      Ready { format: DocumentFormat::Pdf, sections, .. } => sections,
      _ => panic!("expected extracted PDF pages"),
    }
  }

  fn non_empty_lines(text: &str) -> Vec<&str> {
    text.lines().map(str::trim).filter(|line| !line.is_empty()).collect()
  }

  #[test]
  fn extracts_lines_written_with_the_quote_operator() {
    // Ghostscript writes the first line of a text block with Tj and every
    // consecutive line with TL + ' ; pdf-extract 0.7.12 has no arm for '
    // and silently drops those lines (#216). Page 1 stays blank so the
    // section index keeps tracking the printed page number.
    let bytes = pdf(&[
      "",
      "BT /F1 12 Tf 1 0 0 1 72 706 Tm (first line) Tj 20 TL (second line) ' 20 TL (third line) ' ET",
    ]);
    let sections = extracted_pages(&bytes);
    assert_eq!(sections.len(), 2);
    assert!(sections[0].trim().is_empty());
    assert_eq!(
      non_empty_lines(&sections[1]),
      ["first line", "second line", "third line"]
    );
  }

  #[test]
  fn extracts_lines_written_with_the_double_quote_operator() {
    let bytes = pdf(&[
      "BT /F1 12 Tf 1 0 0 1 72 706 Tm (first line) Tj 20 TL 0 0 (second line) \" 20 TL 0 0 (third line) \" ET",
    ]);
    let sections = extracted_pages(&bytes);
    assert_eq!(
      non_empty_lines(&sections[0]),
      ["first line", "second line", "third line"]
    );
  }

  #[test]
  fn keeps_quote_characters_inside_text_strings() {
    // The rewrite works on parsed operators, never on raw bytes: an
    // apostrophe or quote inside a literal string must survive untouched.
    // pdf-extract maps the 0x27 byte to U+2019 through the font encoding;
    // that mapping predates this fix and stays as it is.
    let bytes = pdf(&[
      "BT /F1 12 Tf 1 0 0 1 72 706 Tm (it's a \"quote\") Tj 20 TL (second line) ' ET",
    ]);
    let sections = extracted_pages(&bytes);
    assert_eq!(
      non_empty_lines(&sections[0]),
      ["it\u{2019}s a \"quote\"", "second line"]
    );
  }

  #[test]
  fn leaves_malformed_quote_operators_unrewritten() {
    // Only valid operands are normalized; a ' carrying a non-string operand
    // stays an unknown operator and is dropped, exactly as before.
    let bytes = pdf(&[
      "BT /F1 12 Tf 1 0 0 1 72 706 Tm (first line) Tj 20 TL 15 ' ET",
    ]);
    let sections = extracted_pages(&bytes);
    assert_eq!(non_empty_lines(&sections[0]), ["first line"]);
  }

  #[test]
  fn extracts_lines_from_a_contents_array_split_across_streams() {
    // lopdf concatenates a page's content streams and pdf-extract decodes the
    // concatenation once, so normalization has to parse it that way too: here
    // the string operand of the first `'` ends one stream and the operator
    // starts the next, while the second `'` is complete inside the second.
    let mut doc = pdf_document(&["BT /F1 12 Tf 10 100 Td (first line) Tj 20 TL (second line)"]);
    let page = doc.get_pages()[&1];
    let first = doc.get_page_contents(page)[0];
    let second = doc.add_object(Stream::new(dictionary! {}, b" ' 20 TL (third line) ' ET".to_vec()));
    let streams = Object::Array(vec![Object::Reference(first), Object::Reference(second)]);
    doc.get_object_mut(page).unwrap().as_dict_mut().unwrap().set("Contents", streams);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    let sections = extracted_pages(&bytes);
    assert_eq!(
      non_empty_lines(&sections[0]),
      ["first line", "second line", "third line"]
    );
  }

  #[test]
  fn pages_sharing_one_content_stream_both_get_the_quote_lines() {
    // The rewrite must never mutate or remove a stream another page still
    // references; each page gets its own temporary stream instead.
    let mut doc = pdf_document(&["BT /F1 12 Tf 10 100 Td (first line) Tj 20 TL (second line) ' ET", ""]);
    let pages = doc.get_pages();
    let shared = doc.get_page_contents(pages[&1])[0];
    doc.get_object_mut(pages[&2]).unwrap().as_dict_mut().unwrap().set("Contents", shared);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    let sections = extracted_pages(&bytes);
    assert_eq!(sections.len(), 2);
    for section in &sections {
      assert_eq!(
        non_empty_lines(section),
        ["first line", "second line"],
        "{section:?}"
      );
    }
  }
}
