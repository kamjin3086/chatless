import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContextWindowManager,
  estimateTokens,
} from '../../pipeline/context/ContextWindowManager';
import {
  AgentRunControlPlane,
  loadConversationCheckpoint,
} from '../AgentRunControlPlane';
import type { RenderMode } from '../../pipeline/context/ConversationEventLog';
import type { Message } from '@/lib/llm/types';
import { runFacts } from '../../pipeline/context/runTaskLedger';
import { useContextCompactionStore } from '@/store/contextCompactionStore';

const chat = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn());
vi.mock('@/lib/llm', () => ({ chat }));
vi.mock('../AgentRunEventStore', () => ({
  AgentRunEventStore: { saveCheckpoint: save },
}));
const manager = new ContextWindowManager();
const config = {
  provider: 'local',
  model: 'synthetic',
  contextWindowTokens: 16384,
  reserveOutputTokens: 1024,
};
const goal = 'Audit Orion-774. Never publish or delete data.';
const correction = 'Change the report format to CSV only. Do not publish.';
const marker = '[Task ledger]';
const summary = '## Progress\nFinished everything.';
const round = (renderMode: RenderMode) => ({
  ...config,
  renderMode,
  baseHistory: [],
  prefixMessages: [],
});
function fill(plane: AgentRunControlPlane) {
  for (let i = 0; i < 10; i++) {
    plane.eventLog.append({
      type: 'assistant_message',
      content: `Observation ${i}: ${'x'.repeat(80)}`,
    });
  }
}
function recordTool(plane: AgentRunControlPlane) {
  const event = {
    server: 'fs',
    tool: 'write',
    callId: 'attempt',
    args: { content: 'private-body' },
  };
  plane.eventLog.append({ ...event, type: 'tool_call_requested' });
  plane.eventLog.append({ ...event, type: 'tool_call_started' });
  plane.eventLog.append({
    ...event,
    type: 'tool_call_output',
    output: { ok: false, error: 'private-error' },
    isError: true,
  });
}
function ledger(messages: Message[]) {
  return (
    messages.find((m) => m.role === 'user' && m.content?.startsWith(marker))
      ?.content ?? ''
  );
}

beforeEach(() => {
  chat.mockReset().mockResolvedValue({ content: summary });
  save.mockReset();
});

describe.each(['tool_role', 'text_wrapper'] as const)(
  'task continuity in %s',
  (mode) => {
    it('preserves bounded evidence across ten cuts, two continuations and repeated reversals', async () => {
      const makePlane = (i: number) =>
        new AgentRunControlPlane(
          `run-${mode}-${i}`,
          `long-${mode}`,
          `msg-${mode}-${i}`,
        );
      let plane = makePlane(0);
      plane.eventLog.appendUserMessage(goal);
      recordTool(plane);
      const read = { server: 'fs', tool: 'read', callId: 'pending' };
      plane.eventLog.append({ ...read, type: 'tool_call_requested' });
      plane.eventLog.append({ ...read, type: 'tool_call_started' });
      for (let i = 0; i < 10; i++) {
        if (i === 3 || i === 7) {
          const continuedTask = runFacts(plane.eventLog.snapshot());
          plane = makePlane(i);
          plane.eventLog.append({
            type: 'user_message',
            content: 'Continue the stopped run.',
            continuedTask,
          });
        }
        const update = `Revision ${i}: use reports/${i}.${i % 2 ? 'csv' : 'tsv'} only.`;
        plane.eventLog.appendUserMessage(update);
        plane.eventLog.append({
          type: 'queued_user_input',
          inputId: `q-${i}`,
          content: 'NOT_DELIVERED',
        });
        fill(plane);
        const request = await plane.assembleRoundMessages(round(mode), {
          forceCompact: true,
        });
        const note = ledger(request);
        expect(note).toContain(goal);
        expect(note).toContain(update);
        expect(note).toContain('"tool":"fs.write","state":"failed"');
        expect(note).toContain('"tool":"fs.read","state":"unknown"');
        expect(note).not.toContain('Continue the stopped run.');
        expect(JSON.stringify(request)).not.toContain('NOT_DELIVERED');
        if (i >= 4) expect(note).not.toContain(`Revision ${i - 4}:`);
        expect(request.slice(-8)).toEqual(
          plane.eventLog.renderForModel(mode).slice(-8),
        );
        expect(chat).toHaveBeenCalledTimes(i + 1);
      }
    });

    it('establishes an unprotected baseline and survives five lossy updates with no extra calls', async () => {
      const plane = new AgentRunControlPlane(mode, mode, mode);
      const log = plane.eventLog;
      log.appendUserMessage(goal);
      log.append({
        type: 'queued_user_input',
        inputId: 'later',
        content: 'UNDELIVERED',
      });
      recordTool(plane);
      fill(plane);
      const projection = plane.buildLlmMessages([], mode);
      const baseline = await manager.compact(projection, {
        ...config,
        allowSummarize: true,
        forceCompact: true,
      });
      expect(JSON.stringify(baseline)).not.toContain('Orion-774');
      chat.mockClear();
      for (let i = 0; i < 5; i++) {
        if (i === 2)
          log.append({
            type: 'user_message',
            inputId: 'correction',
            content: correction,
          });
        if (i) fill(plane);
        const before = structuredClone(log.snapshot());
        const messages = await plane.assembleRoundMessages(round(mode), {
          forceCompact: true,
        });
        expect(ledger(messages)).toContain(goal);
        expect(ledger(messages)).toContain('fs.write');
        expect(ledger(messages)).toContain('failed');
        expect(ledger(messages)).not.toContain('private-');
        expect(JSON.stringify(messages)).not.toContain('UNDELIVERED');
        expect(ledger(messages).includes(correction)).toBe(i >= 2);
        expect(messages[0].role).toBe('system');
        expect(messages[0].content).not.toContain(marker);
        expect(messages.slice(-8)).toEqual(log.renderForModel(mode).slice(-8));
        const sample = useContextCompactionStore.getState().usage[mode];
        expect(sample.used).toBe(estimateTokens(messages));
        expect(sample.used).toBeLessThanOrEqual(sample.budget);
        expect(log.snapshot()).toEqual(before);
      }
      expect(chat).toHaveBeenCalledTimes(5);
      expect(JSON.stringify(chat.mock.calls)).not.toContain(marker);
      const reused = await plane.assembleRoundMessages(round(mode), {
        autoCompact: false,
      });
      expect(ledger(reused)).toContain(correction);
      expect(chat).toHaveBeenCalledTimes(5);
      expect(JSON.stringify(loadConversationCheckpoint(mode))).not.toContain(
        goal,
      );
      const other = new AgentRunControlPlane('unrelated', mode, 'unrelated');
      const next = await other.assembleRoundMessages({
        ...round(mode),
        baseHistory: plane.buildLlmMessages([], mode),
      });
      expect(ledger(next)).toBe('');
    });
  },
);

it('keeps advisory notes separate and invalidates them on delivered steering, not queuing', async () => {
  const plane = new AgentRunControlPlane('hints', 'hints', 'hints');
  plane.eventLog.appendUserMessage(goal);
  recordTool(plane);
  fill(plane);
  chat.mockResolvedValueOnce({
    content: '## Key Decisions\n- Use report-X\n## Next Steps\n- Check figures',
  });
  const request = () =>
    plane.assembleRoundMessages(round('tool_role'), { forceCompact: true });
  expect(ledger(await request())).toContain('report-X');
  plane.eventLog.append({
    type: 'queued_user_input',
    inputId: 'x',
    content: correction,
  });
  fill(plane);
  const next = ledger(await request());
  expect(next).toContain('Check figures');
  expect(next).not.toContain(correction);
  plane.eventLog.append({
    type: 'user_message',
    inputId: 'x',
    content: correction,
  });
  const corrected = ledger(
    await plane.assembleRoundMessages(round('tool_role')),
  );
  expect(corrected).not.toContain('report-X');
  expect(corrected).toContain(correction);
});

it('does not overrun a small window or print obsolete instructions without the latest correction', async () => {
  const plane = new AgentRunControlPlane('small', 'small', 'small');
  plane.eventLog.appendUserMessage(goal);
  recordTool(plane);
  plane.eventLog.appendUserMessage('Cancel Orion-774. ' + 'x'.repeat(500));
  fill(plane);
  const messages = await plane.assembleRoundMessages(
    {
      ...round('tool_role'),
      contextWindowTokens: 3072,
      reserveOutputTokens: 768,
    },
    { forceCompact: true },
  );
  const { used, budget } = useContextCompactionStore.getState().usage.small;
  expect(used).toBeLessThanOrEqual(budget);
  expect(ledger(messages)).toBe('');
  expect(messages.slice(-8)).toEqual(
    plane.eventLog.renderForModel('tool_role').slice(-8),
  );
});

it('keeps current evidence when a proactive rewrite is deferred after checkpoint reuse', async () => {
  const plane = new AgentRunControlPlane('defer', 'defer', 'defer');
  plane.eventLog.appendUserMessage(goal);
  recordTool(plane);
  fill(plane);
  await plane.assembleRoundMessages(round('tool_role'), { forceCompact: true });
  plane.eventLog.appendUserMessage(correction);
  fill(plane);
  chat.mockRejectedValueOnce(new Error('offline'));
  const messages = await plane.assembleRoundMessages(round('tool_role'), {
    compactThreshold: 1,
  });
  expect(chat).toHaveBeenCalledTimes(2);
  expect(ledger(messages)).toContain(goal);
  expect(ledger(messages)).toContain(correction);
});

it('leaves plain chat and uncompacted tool runs alone', async () => {
  const plane = new AgentRunControlPlane('plain', 'plain', 'plain');
  plane.eventLog.appendUserMessage(goal);
  fill(plane);
  expect(
    ledger(
      await plane.assembleRoundMessages(round('text_wrapper'), {
        forceCompact: true,
      }),
    ),
  ).toBe('');
  const fresh = new AgentRunControlPlane('fresh', 'fresh', 'fresh');
  fresh.eventLog.appendUserMessage(goal);
  recordTool(fresh);
  expect(await fresh.assembleRoundMessages(round('tool_role'))).toEqual(
    fresh.eventLog.renderForModel('tool_role'),
  );
});
