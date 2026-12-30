import type {
  ConversationArchive,
  PdfBlock,
  PdfDocumentInput,
  PdfLabels,
} from '@/lib/chat/actions/conversationExportTypes';
import { historyService } from '@/lib/historyService';

export type {
  ConversationArchive,
  PdfBlock,
  PdfDocumentInput,
  PdfLabels,
} from '@/lib/chat/actions/conversationExportTypes';
export type MobileExportFormat = 'markdown' | 'pdf' | 'json';
export type MobileExportOutcome = 'shared' | 'cancelled' | 'saved' | 'failed';

export class MobileExportError extends Error {
  constructor(
    readonly code: 'too_large' | 'failed',
    message: string,
  ) {
    super(message);
    this.name = 'MobileExportError';
  }
}

const PDF_DOCUMENT_CHAR_LIMIT = 4_000_000;

function cleanInline(line: string, labels: PdfLabels): string {
  return line
    .replace(
      /!\[([^\]]*)\]\([^)]*\)/g,
      (_m, alt) => `[${labels.image}${alt ? `: ${alt}` : ''}]`,
    )
    .replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      (_m, label, url) =>
        `${label}${url.startsWith('data:') ? '' : ` (${url})`}`,
    )
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/~~(.*?)~~/g, '$1');
}

function markdownBlocks(
  text: string,
  style: PdfBlock['style'],
  labels: PdfLabels,
): PdfBlock[] {
  const blocks: PdfBlock[] = [];
  let paragraph: string[] = [];
  let code: string[] = [];
  let inCode = false;
  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    blocks.push({ text: paragraph.join('\n'), style });
    paragraph = [];
  };
  const flushCode = () => {
    if (code.length === 0) return;
    blocks.push({ text: code.join('\n'), style: 'code' });
    code = [];
  };
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    if (raw.trimStart().startsWith('```')) {
      if (inCode) {
        flushCode();
        inCode = false;
      } else {
        flushParagraph();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      code.push(raw);
      continue;
    }
    if (!raw.trim()) {
      flushParagraph();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw);
    if (heading) {
      flushParagraph();
      blocks.push({
        text: cleanInline(heading[2], labels),
        style: heading[1].length <= 2 ? 'heading' : style,
      });
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(raw);
    if (quote) {
      flushParagraph();
      blocks.push({ text: cleanInline(quote[1], labels), style: 'quote' });
      continue;
    }
    paragraph.push(cleanInline(raw, labels));
  }
  flushParagraph();
  flushCode();
  return blocks;
}

function capped(text: string, limit = 12000): string {
  return text.length > limit ? `${text.slice(0, limit)}\n…` : text;
}

function messageTime(message: Record<string, unknown>): string {
  const raw = message.created_at ?? message.createdAt;
  const date = new Date(typeof raw === 'number' ? raw : String(raw ?? ''));
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function buildPdfDocument(
  archive: ConversationArchive,
  labels: PdfLabels,
): PdfDocumentInput {
  const blocks: PdfBlock[] = [];
  const conversation = archive.conversation ?? {};
  const title =
    typeof conversation.title === 'string' && conversation.title.trim()
      ? conversation.title
      : labels.untitled;
  blocks.push({ text: title, style: 'title' });
  const exported = archive.exportedAt
    ? archive.exportedAt.replace('T', ' ').slice(0, 16)
    : '';
  const meta = [
    conversation.model_full_id || conversation.model_id || conversation.modelId,
    exported,
  ]
    .filter(Boolean)
    .join(' · ');
  if (meta) blocks.push({ text: meta, style: 'meta' });

  for (const rawMessage of archive.messages ?? []) {
    const message = rawMessage as Record<string, unknown>;
    const role = message.role === 'user' ? labels.user : labels.assistant;
    const time = messageTime(message);
    blocks.push({
      text: `${role}${time ? ` · ${time}` : ''}`,
      style: 'heading',
    });
    const segments = Array.isArray(message.segments)
      ? (message.segments as Record<string, unknown>[])
      : [];
    const hasSegments = segments.length > 0;
    if (hasSegments) {
      for (const segment of segments) {
        if (segment.kind === 'text' || segment.type === 'text') {
          const text = String(segment.text ?? '');
          if (text.trim()) blocks.push(...markdownBlocks(text, 'body', labels));
        } else if (segment.kind === 'think' || segment.type === 'think') {
          const text = String(segment.text ?? '');
          if (text.trim()) {
            blocks.push({ text: labels.thinking, style: 'meta' });
            blocks.push(...markdownBlocks(text, 'quote', labels));
          }
        } else if (segment.kind === 'toolCard' || segment.kind === 'card') {
          const server = String(segment.server ?? '');
          const tool = String(segment.tool ?? '');
          const status = String(segment.status ?? '');
          blocks.push({
            text: `${labels.tool}: ${server ? `${server}/` : ''}${tool}${status ? ` · ${status}` : ''}`,
            style: 'meta',
          });
          if (
            segment.args &&
            typeof segment.args === 'object' &&
            Object.keys(segment.args).length > 0
          ) {
            blocks.push({
              text: capped(
                `${labels.arguments}\n${JSON.stringify(segment.args, null, 2)}`,
              ),
              style: 'code',
            });
          }
          if (segment.errorMessage) {
            blocks.push({
              text: capped(`${labels.error}\n${String(segment.errorMessage)}`),
              style: 'code',
            });
          } else if (segment.resultPreview) {
            blocks.push({
              text: capped(
                `${labels.result}\n${String(segment.resultPreview)}`,
              ),
              style: 'code',
            });
          }
        }
      }
    } else if (typeof message.content === 'string' && message.content.trim()) {
      blocks.push(...markdownBlocks(message.content, 'body', labels));
    }
    if (Array.isArray(message.images) && message.images.length > 0) {
      blocks.push({
        text: `${labels.image}: ${message.images.length}`,
        style: 'meta',
      });
    }
  }
  return { title, blocks };
}

export function exportFileBaseName(title: string): string {
  return (
    (title || 'chatless-conversation')
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'chatless-conversation'
  );
}

async function shareOrSave(
  name: string,
  blob: Blob,
): Promise<MobileExportOutcome> {
  if (typeof navigator !== 'undefined' && typeof File !== 'undefined') {
    try {
      const file = new File([blob], name, { type: blob.type });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: name });
        return 'shared';
      }
    } catch (error) {
      if ((error as { name?: string })?.name === 'AbortError')
        return 'cancelled';
    }
  }
  try {
    const { isAndroidRuntime } = await import('@/lib/utils/runtimePlatform');
    if (isAndroidRuntime()) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let index = 0; index < bytes.length; index += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
      }
      const { invoke } = await import('@tauri-apps/api/core');
      const receipt = await invoke<{ status?: string }>(
        'share_android_export_file',
        {
          name,
          mimeType: blob.type,
          base64: btoa(binary),
        },
      );
      return receipt?.status === 'shared' ? 'shared' : 'failed';
    }
  } catch {
    // Native sharing is Android-only; other hosts keep the save dialog below.
  }
  try {
    const { downloadService } = await import('@/lib/utils/downloadService');
    return (await downloadService.downloadFile(name, blob, blob.type))
      ? 'saved'
      : 'failed';
  } catch {
    return 'failed';
  }
}

async function buildAndroidPdf(document: PdfDocumentInput): Promise<Blob> {
  const serialized = JSON.stringify(document);
  if (serialized.length > PDF_DOCUMENT_CHAR_LIMIT) {
    throw new MobileExportError('too_large', 'PDF export is too large');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  let receipt: { pdfBase64?: string };
  try {
    receipt = await invoke<{ pdfBase64?: string }>('create_android_pdf', {
      document: serialized,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/too large|maximum 4 MB|needs a document up to 4 MB/i.test(message)) {
      throw new MobileExportError('too_large', message);
    }
    throw error;
  }
  if (!receipt?.pdfBase64) throw new Error('Empty PDF');
  const binary = atob(receipt.pdfBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1)
    bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: 'application/pdf' });
}

export async function exportMobileConversation(args: {
  conversationId: string;
  title: string;
  format: MobileExportFormat;
  labels: PdfLabels;
}): Promise<MobileExportOutcome> {
  const { conversationId, title, format, labels } = args;
  if (!conversationId) return 'failed';
  const base = exportFileBaseName(title);
  if (format === 'markdown') {
    const markdown = await historyService.exportConversation(
      conversationId,
      'markdown',
    );
    if (!markdown) return 'failed';
    return shareOrSave(
      `${base}.md`,
      new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
    );
  }
  const archive =
    await historyService.exportConversationArchive(conversationId);
  if (!archive) return 'failed';
  if (format === 'json') {
    const json = JSON.stringify(archive, null, 2);
    return shareOrSave(
      `${base}.json`,
      new Blob([json], { type: 'application/json;charset=utf-8' }),
    );
  }
  const document = buildPdfDocument(archive, labels);
  const pdf = await buildAndroidPdf(document);
  return shareOrSave(`${base}.pdf`, pdf);
}
