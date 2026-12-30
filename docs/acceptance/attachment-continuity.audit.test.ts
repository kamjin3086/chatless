import { expect, it, vi } from 'vitest';
import { AgentRunControlPlane } from '@/lib/mcp/agentLoop/AgentRunControlPlane';
import { buildResultPreview } from '@/lib/mcp/toolResultAttachments';
import { estimateTokens } from '@/lib/mcp/pipeline/context/ContextWindowManager';

vi.mock('@/lib/llm', () => ({
  chat: async () => ({ content: '## Progress\nA large inspection failed.' }),
}));
vi.mock('@/lib/mcp/agentLoop/AgentRunEventStore', () => ({
  AgentRunEventStore: { saveCheckpoint: async () => {} },
}));

// Characterize model-visible evidence, not the continued existence of the file.
it.each(['tool_role', 'text_wrapper'] as const)(
  'audits retrieval references across a lossy summary (%s)',
  async (renderMode) => {
    const plane = new AgentRunControlPlane(renderMode, renderMode, renderMode);
    const log = plane.eventLog;
    log.appendUserMessage('Inspect the middle of the large output.');
    const call = { server: 'fs', tool: 'read', callId: 'audit-1' };
    const attachmentId = 'result_synthetic_901';
    log.append({ ...call, type: 'tool_call_requested' });
    log.append({ ...call, type: 'tool_call_started' });
    const raw = 'x'.repeat(9000) + 'MIDDLE_MARKER' + 'z'.repeat(9000);
    const output = {
      ok: true,
      truncated: true,
      attachmentId,
      totalChars: raw.length,
      preview: buildResultPreview(raw),
      message:
        'The full tool result was saved. Use tool_result__read for more of it.',
    };
    log.append({
      ...call,
      type: 'tool_call_output',
      output,
      isError: true,
      resultAttachmentId: attachmentId,
    });
    const small = await plane.assembleRoundMessages({
      provider: 'local',
      model: 'synthetic',
      contextWindowTokens: 4096,
      reserveOutputTokens: 1024,
      renderMode,
      baseHistory: [],
      prefixMessages: [],
    });
    expect(estimateTokens(small)).toBeLessThan(2744);
    expect(small.at(-1)?.content).toContain(attachmentId);
    expect(small.at(-1)?.content).toMatch(/"resultStatus":\s*"failed"/);
    expect(small.at(-1)?.content).not.toMatch(/"ok":\s*true/);
    for (let i = 0; i < 10; i++)
      log.append({ type: 'assistant_message', content: `Observation ${i}` });
    const before = log.renderForModel(renderMode);
    expect(JSON.stringify(before)).toContain(attachmentId);
    expect(JSON.stringify(before)).not.toContain('MIDDLE_MARKER');
    expect(estimateTokens(before)).toBeGreaterThan(3200);
    const after = await plane.assembleRoundMessages(
      {
        provider: 'local',
        model: 'synthetic',
        contextWindowTokens: 16384,
        reserveOutputTokens: 1024,
        renderMode,
        baseHistory: [],
        prefixMessages: [],
      },
      { forceCompact: true },
    );
    expect(JSON.stringify(after)).toContain('[Task ledger]');
    expect(JSON.stringify(after)).toContain('failed');
    expect(after[1]?.content).toContain(attachmentId);
    expect(after[1]?.content).toContain('tool_result__read');
    expect(after[1]?.content).not.toContain('xxxxxxxx');
    const clean = new AgentRunControlPlane('fresh', renderMode, 'new');
    clean.eventLog.appendUserMessage('A different task');
    expect(
      JSON.stringify(clean.buildLlmMessages([], renderMode)),
    ).not.toContain(attachmentId);
    expect(JSON.stringify(log.snapshot())).toContain(attachmentId);
  },
);
