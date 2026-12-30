import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ConversationArchive,
  PdfLabels,
} from '../conversationExportTypes';

const mocks = vi.hoisted(() => ({
  exportConversation: vi.fn(),
  exportConversationArchive: vi.fn(),
  downloadFile: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@/lib/historyService', () => ({
  historyService: {
    exportConversation: mocks.exportConversation,
    exportConversationArchive: mocks.exportConversationArchive,
  },
}));
vi.mock('@/lib/utils/downloadService', () => ({
  downloadService: { downloadFile: mocks.downloadFile },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));

import {
  MobileExportError,
  buildPdfDocument,
  exportFileBaseName,
  exportMobileConversation,
} from '../mobileConversationExport';

const labels: PdfLabels = {
  untitled: '未命名',
  user: '用户',
  assistant: '助手',
  thinking: '思考',
  tool: '工具调用',
  arguments: '参数',
  result: '结果',
  error: '错误',
  image: '图片',
};

const archive: ConversationArchive = {
  schemaVersion: 1,
  exportedAt: '2026-12-29T08:00:00.000Z',
  conversation: { id: 'c1', title: '排查计划', model_full_id: 'Local/Qwen' },
  messages: [
    { role: 'user', content: '查一下今天天气', created_at: 1766995200000 },
    {
      role: 'assistant',
      created_at: 1766995260000,
      segments: [
        { kind: 'think', text: '需要调用搜索工具。' },
        {
          kind: 'toolCard',
          server: 'web_search',
          tool: 'search',
          status: 'error',
          args: { query: '杭州天气' },
          errorMessage: '命令不存在',
        },
        {
          kind: 'text',
          text: '## 结论\n\n**今天**有雨，[来源](https://example.test)',
        },
      ],
    },
  ],
  agentRuns: [{ id: 'run-1', status: 'completed' }],
  agentRunEvents: [
    { seq: 1, event_type: 'tool_result', payload: { ok: false } },
  ],
  agentApprovals: [{ tool: 'search', status: 'granted' }],
  agentRunCheckpoints: [{ kind: 'summary', payload: { summary: 's' } }],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('navigator', {});
  mocks.downloadFile.mockResolvedValue(true);
  mocks.exportConversation.mockResolvedValue('# 排查计划\n\n内容');
  mocks.exportConversationArchive.mockResolvedValue(archive);
});

afterEach(() => vi.unstubAllGlobals());

describe('phone conversation export', () => {
  it('builds a readable PDF document with thinking and tool details', () => {
    const doc = buildPdfDocument(archive, labels);
    expect(doc.title).toBe('排查计划');
    expect(doc.blocks[0]).toEqual({ text: '排查计划', style: 'title' });
    expect(
      doc.blocks.some(
        (b) => b.style === 'heading' && b.text.startsWith('用户'),
      ),
    ).toBe(true);
    expect(
      doc.blocks.some(
        (b) => b.style === 'quote' && b.text.includes('需要调用搜索工具'),
      ),
    ).toBe(true);
    expect(
      doc.blocks.some(
        (b) =>
          b.style === 'body' &&
          b.text.includes('今天有雨') &&
          b.text.includes('(https://example.test)'),
      ),
    ).toBe(true);
    expect(
      doc.blocks.some((b) => b.style === 'meta' && b.text.includes('search')),
    ).toBe(true);
    expect(
      doc.blocks.some((b) => b.style === 'code' && b.text.includes('杭州天气')),
    ).toBe(true);
    expect(
      doc.blocks.some(
        (b) => b.style === 'code' && b.text.includes('命令不存在'),
      ),
    ).toBe(true);
    expect(doc.blocks.some((b) => b.text.includes('**'))).toBe(false);
  });

  it('sanitizes file names and writes markdown through download fallback', async () => {
    expect(exportFileBaseName('a/b:c*?')).toBe('a_b_c__');
    const outcome = await exportMobileConversation({
      conversationId: 'c1',
      title: 'a/b',
      format: 'markdown',
      labels,
    });
    expect(outcome).toBe('saved');
    expect(mocks.exportConversation).toHaveBeenCalledWith('c1', 'markdown');
    expect(mocks.downloadFile.mock.calls[0][0]).toBe('a_b.md');
    expect(mocks.downloadFile.mock.calls[0][2]).toContain('text/markdown');
  });

  it('exports JSON with messages, tool segments, runs, events, approvals and checkpoints', async () => {
    const outcome = await exportMobileConversation({
      conversationId: 'c1',
      title: '排查计划',
      format: 'json',
      labels,
    });
    expect(outcome).toBe('saved');
    const [name, blob] = mocks.downloadFile.mock.calls[0];
    expect(name).toBe('排查计划.json');
    const parsed = JSON.parse(await blob.text());
    expect(parsed.messages[1].segments[1].args).toEqual({ query: '杭州天气' });
    expect(parsed.agentRuns[0].id).toBe('run-1');
    expect(parsed.agentRunEvents[0].event_type).toBe('tool_result');
    expect(parsed.agentApprovals[0].status).toBe('granted');
    expect(parsed.agentRunCheckpoints[0].payload.summary).toBe('s');
  });

  it('sends the PDF document to Android and saves the returned PDF', async () => {
    mocks.invoke.mockResolvedValue({
      pdfBase64: Buffer.from('%PDF-1.4 test').toString('base64'),
    });
    const outcome = await exportMobileConversation({
      conversationId: 'c1',
      title: '排查计划',
      format: 'pdf',
      labels,
    });
    expect(outcome).toBe('saved');
    expect(mocks.invoke).toHaveBeenCalledWith(
      'create_android_pdf',
      expect.objectContaining({ document: expect.any(String) }),
    );
    const [name, blob] = mocks.downloadFile.mock.calls[0];
    expect(name).toBe('排查计划.pdf');
    expect(blob.type).toBe('application/pdf');
    expect(await blob.text()).toContain('%PDF-');
  });

  it('reports oversized PDF content with a specific too_large error before invoking Android', async () => {
    mocks.exportConversationArchive.mockResolvedValue({
      ...archive,
      messages: [{ role: 'assistant', content: 'x'.repeat(4_000_001) }],
    });
    await expect(
      exportMobileConversation({
        conversationId: 'c1',
        title: 'huge',
        format: 'pdf',
        labels,
      }),
    ).rejects.toMatchObject({ name: 'MobileExportError', code: 'too_large' });
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(new MobileExportError('too_large', 'x').code).toBe('too_large');
  });

  it('returns failed when the archive cannot be read or the system share is unavailable', async () => {
    mocks.exportConversationArchive.mockResolvedValue(null);
    expect(
      await exportMobileConversation({
        conversationId: 'c1',
        title: 'x',
        format: 'json',
        labels,
      }),
    ).toBe('failed');
    mocks.exportConversationArchive.mockResolvedValue(archive);
    mocks.downloadFile.mockResolvedValue(false);
    expect(
      await exportMobileConversation({
        conversationId: 'c1',
        title: 'x',
        format: 'markdown',
        labels,
      }),
    ).toBe('failed');
  });
});
