import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConversationEventLog } from '../pipeline/context/ConversationEventLog';
import { ToolInvocation } from '../pipeline/ToolInvocation';
import { ToolResultAdapter } from '../pipeline/adapters/ToolResultAdapter';
import { externalizeLargeToolResult } from '../toolResultAttachments';

const store = vi.hoisted(() => ({
  files: new Map<string, string>(),
  rows: new Map<string, string>(),
  reads: vi.fn(),
}));
vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: async () => '/virtual',
  join: async (...parts: string[]) => parts.join('/'),
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: async () => {},
  writeTextFile: async (path: string, data: string) =>
    store.files.set(path, data),
  readTextFile: async (path: string) => {
    store.reads(path);
    return store.files.get(path);
  },
}));
vi.mock('../toolResultCleanup', () => ({
  drainPendingToolResultCleanup: async () => {},
}));
// This fixture checks the adapter passes the scope. The recursive lineage SQL
// is verified separately against SQLite, not simulated by this exact-run map.
vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      getDbManager: () => ({
        execute: async (_sql: string, [id, conv, run, , path]: string[]) =>
          store.rows.set([run, id, conv].join('/'), path),
        select: async (_sql: string, params: string[]) => {
          const path = store.rows.get(params.join('/'));
          return path ? [{ file_path: path }] : [];
        },
      }),
    }),
  },
}));
const save = (output: unknown) =>
  externalizeLargeToolResult({
    conversationId: 'chat',
    runId: 'run',
    callId: 'call',
    output,
  });
async function read(
  attachmentId: string,
  offset: number,
  limit: number,
  conversationId = 'chat',
) {
  const invocation = new ToolInvocation({
    assistantMessageId: 'run',
    conversationId,
    server: 'tool_result',
    tool: 'read',
    provider: 'synthetic',
    model: 'local',
    historyForLlm: [],
    originalUserContent: 'audit',
    args: { attachmentId, offset, limit },
  });
  return (await new ToolResultAdapter().execute(invocation)) as {
    ok: boolean;
    text: string;
    nextOffset?: number;
    complete: boolean;
  };
}
beforeEach(() => {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  store.files.clear();
  store.rows.clear();
  store.reads.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  [{ ok: false }, 'failed'],
  [{ success: true }, 'succeeded'],
  [{ ok: false, resultStatus: 'unknown' }, 'unknown'],
  [{ error: { code: 'NOT_DISPATCHED' } }, 'not-executed'],
] as const)(
  'distinguishes storage from execution for %j',
  async (out, state) => {
    const saved = await save({ ...out, body: 'x'.repeat(20000) });
    expect(saved).toMatchObject({
      stored: true,
      truncated: true,
      resultStatus: state,
    });
    expect(saved).not.toHaveProperty('ok');
  },
);

it('uses the displayed page boundary for the next read on small windows', async () => {
  const body = '🌍"\n'.repeat(5000);
  const { attachmentId } = (await save(body)) as { attachmentId: string };
  const page = await read(attachmentId, 0, 8000);
  const log = new ConversationEventLog();
  const call = { server: 'tool_result', tool: 'read', callId: 'r' };
  log.append({ ...call, type: 'tool_call_requested' });
  log.append({ ...call, type: 'tool_call_output', output: page });
  const content = log.renderForModel('tool_role', 1024).at(-1)!.content;
  expect(JSON.stringify(content).length).toBeLessThanOrEqual(1024);
  const shown = JSON.parse(content);
  expect(shown.complete).toBe(false);
  expect(shown.text.length).toBeGreaterThan(0);
  expect(shown.nextOffset).toBe(shown.text.length);
  const next = await read(attachmentId, shown.nextOffset, 8000);
  expect(shown.text + next.text).toBe(body.slice(0, next.nextOffset));
});

it('reassembles pages across a surrogate pair and passes the conversation scope', async () => {
  const body = 'a'.repeat(7999) + '🌎' + '余'.repeat(9000);
  const receipt = (await save(body)) as { attachmentId: string };
  expect(await read(receipt.attachmentId, 0, 8000, 'other')).toMatchObject({
    ok: false,
  });
  expect(store.reads).not.toHaveBeenCalled();
  let restored = '';
  for (let i = 0; i < 3; i++) {
    const page = await read(receipt.attachmentId, restored.length, 8000);
    expect(await save(page)).toBe(page);
    restored += page.text;
    expect(page.nextOffset).toBe(i === 2 ? undefined : restored.length);
  }
  expect(restored).toBe(body);
  expect(store.reads).toHaveBeenCalledTimes(3);
});

it.each([
  [16000, '\u0001'],
  [16000, 'x'],
  [8000, '"'],
] as const)(
  'returns a readable %i-unit request without creating another attachment',
  async (limit, char) => {
    const receipt = (await save(char.repeat(20000))) as {
      attachmentId: string;
    };
    const page = await read(receipt.attachmentId, 0, limit);
    expect(page.text.length).toBeGreaterThan(0);
    expect(page.nextOffset).toBe(page.text.length);
    let restored = '';
    for (let i = 0; i < 10; i++) {
      const chunk =
        i === 0
          ? page
          : await read(receipt.attachmentId, restored.length, limit);
      expect(JSON.stringify(chunk).length).toBeLessThanOrEqual(16000);
      expect(await save(chunk)).toBe(chunk);
      restored += chunk.text;
      if (chunk.complete) break;
      expect(chunk.nextOffset).toBe(restored.length);
    }
    expect(restored).toBe(char.repeat(20000));
    expect(store.files.size).toBe(1);
  },
);
