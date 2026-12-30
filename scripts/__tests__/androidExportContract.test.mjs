import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('registers the Android PDF export plugin and command', () => {
  const read = (path) =>
    readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const mobile = read('src-tauri/src/mobile.rs');
  const plugin = read(
    'src-tauri/gen/android/app/src/main/java/com/kamjin/chatless/AndroidExportPlugin.kt',
  );
  expect(mobile).toContain('android_export::init()');
  expect(mobile).toContain('android_export::create_android_pdf');
  expect(plugin).toContain('fun createPdf(invoke: Invoke)');
  expect(plugin).toContain('PdfDocument()');
  expect(plugin).toContain('pdfBase64');
  expect(mobile).toContain('share_android_export_file');
  expect(plugin).toContain('fun shareFile(invoke: Invoke)');
  expect(plugin).toContain('thread(name = "chatless-export-share")');
  expect(plugin).toContain('codePointCount');
  expect(read('src-tauri/src/mobile/android_export.rs')).toContain(
    'PDF_DOCUMENT_CHAR_LIMIT',
  );
});
