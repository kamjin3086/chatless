/**
 * #128 corrective: a declared send must survive the real send path.
 *
 * The first cut of the carrier declaration was exercised by calling the policy and the
 * telemetry builder directly, and both halves were green - but a real send does not work
 * that way. `composeChatOptions` runs the parameter policy before the interpreter ever
 * sees the bag, and that policy removes `thinkingLevel` from it. The telemetry watcher,
 * reading the composed bag, therefore saw no level at all and recorded every declared
 * send as `auto` / not sent, while the declared field itself did leave on the wire.
 *
 * These tests run the actual composition and the actual interpreter against the actual
 * OpenAI-compatible provider with a mocked transport, and assert on the body the
 * transport receives and on the telemetry record the interpreter files:
 *
 * - the declared wire value arrives (`enable_thinking: false`, `thinking_budget: 0` -
 *   a boolean false and a zero budget are real values, never omissions);
 * - the app-only names (`thinkingLevel`, `thinkingCarrier`, and the level the policy
 *   captures for the watcher) never appear in the body at any depth;
 * - the telemetry record names the declared carrier with declared provenance, distinct
 *   from a table-verified row;
 * - a level the declaration cannot express, a native-JSON field that outranks the level,
 *   and a run with no declaration at all keep behaving exactly as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeChatOptions } from '@/lib/chat/OptionComposer';
import { LLMInterpreter } from '../interpreter';
import { ProviderRegistry } from '../ProviderRegistry';
import { OpenAICompatibleProvider } from '../providers/OpenAICompatibleProvider';
import { parseThinkingCarrier } from '../thinkingLevels';

const mocks = vi.hoisted(() => ({
  tauriFetch: vi.fn(
    (_url: string, _init: Record<string, any>): Promise<any> =>
      Promise.resolve(null),
  ),
  recordThinkingTurn: vi.fn(async (_record: unknown) => {}),
}));
vi.mock('@/lib/request', () => ({ tauriFetch: mocks.tauriFetch }));
vi.mock('@/lib/telemetry/thinkingTelemetryStore', () => ({
  recordThinkingTurn: mocks.recordThinkingTurn,
}));

/** An endpoint the mapping table has never met, and is not a named dialect. */
const GATEWAY = 'mystery-gateway';
const MODEL = 'mystery-9000';

/** One content delta, then the terminal frame: a completed turn the watcher may file. */
function completedStream(): Response {
  return new Response(
    'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}

let interpreter: LLMInterpreter;

beforeEach(() => {
  vi.clearAllMocks();
  const provider = new OpenAICompatibleProvider(
    'https://gateway.example.test',
    'fixture-key',
    GATEWAY,
  );
  vi.spyOn(provider as any, 'getApiKey').mockResolvedValue('fixture-key');
  ProviderRegistry.register(provider as any);
  mocks.tauriFetch.mockResolvedValue(completedStream());
  interpreter = new LLMInterpreter();
});

afterEach(() => ProviderRegistry.clear());

/** The body the transport actually received, as a parsed object. */
function sentBody(): Record<string, any> {
  expect(mocks.tauriFetch).toHaveBeenCalledOnce();
  return mocks.tauriFetch.mock.calls[0][1].body;
}

function onlyRecord(): any {
  expect(mocks.recordThinkingTurn).toHaveBeenCalledOnce();
  return mocks.recordThinkingTurn.mock.calls[0][0];
}

const APP_ONLY_NAMES = [
  'thinkingLevel',
  'thinkingCarrier',
  'thinkingDeclaredLevel',
];

describe('a declared send through the real composition and interpreter', () => {
  it('puts the boolean false on the wire and files the declared carrier', async () => {
    const composed = await composeChatOptions(
      GATEWAY,
      MODEL,
      {
        thinkingLevel: 'off',
        thinkingCarrier: { field: 'enable_thinking' },
        conversationId: 'conv-1',
        messageId: 'msg-1',
      },
      'conv-1',
      'hello',
    );
    // The policy removes the generic level from the bag, but a valid declaration keeps
    // the chosen level for the watcher as app-only metadata - never as `thinkingLevel`.
    expect(composed.thinkingLevel).toBeUndefined();
    expect(composed.thinkingDeclaredLevel).toBe('off');

    await interpreter.streamChat(
      GATEWAY,
      MODEL,
      [],
      { onEvent: () => {} },
      composed,
    );

    const body = sentBody();
    // A boolean false is a value, not an omission: `off` must arrive as `false`.
    expect(body.enable_thinking).toBe(false);
    const serialized = JSON.stringify(body);
    for (const name of APP_ONLY_NAMES) {
      expect(serialized).not.toContain(`"${name}"`);
    }

    const record = onlyRecord();
    expect(record).toMatchObject({
      provider: GATEWAY,
      model: MODEL,
      level: 'off',
      sent: true,
      carrier: 'enable_thinking',
      provenance: 'declared',
    });
  });

  it('puts a declared budget of zero on the wire', async () => {
    const composed = await composeChatOptions(
      GATEWAY,
      MODEL,
      {
        thinkingLevel: 'off',
        thinkingCarrier: {
          field: 'thinking_budget',
          budgets: { off: 0, medium: 4096 },
        },
        messageId: 'msg-1',
      },
      null,
      'hello',
    );
    expect(composed.thinkingDeclaredLevel).toBe('off');

    await interpreter.streamChat(
      GATEWAY,
      MODEL,
      [],
      { onEvent: () => {} },
      composed,
    );

    const body = sentBody();
    // Zero is Gemini's way of saying "do not think": it must reach the wire as 0.
    expect(body.thinking_budget).toBe(0);
    const serialized = JSON.stringify(body);
    for (const name of APP_ONLY_NAMES) {
      expect(serialized).not.toContain(`"${name}"`);
    }
    expect(onlyRecord()).toMatchObject({
      level: 'off',
      sent: true,
      carrier: 'thinking_budget',
      provenance: 'declared',
    });
  });

  it('sends nothing for a level the declaration cannot express', async () => {
    const composed = await composeChatOptions(
      GATEWAY,
      MODEL,
      {
        thinkingLevel: 'high',
        thinkingCarrier: { field: 'enable_thinking' },
        messageId: 'msg-1',
      },
      null,
      'hello',
    );

    await interpreter.streamChat(
      GATEWAY,
      MODEL,
      [],
      { onEvent: () => {} },
      composed,
    );

    const body = sentBody();
    expect(body.enable_thinking).toBeUndefined();
    // Nothing was declared onto the wire, so nothing is captured for the watcher.
    expect(composed.thinkingDeclaredLevel).toBeUndefined();
    expect(onlyRecord()).toMatchObject({
      level: 'auto',
      sent: false,
      carrier: null,
    });
  });

  it('lets an explicit native JSON field keep precedence over the level', async () => {
    const composed = await composeChatOptions(
      GATEWAY,
      MODEL,
      {
        thinkingLevel: 'off',
        thinkingCarrier: { field: 'enable_thinking' },
        enable_thinking: true,
        messageId: 'msg-1',
      },
      null,
      'hello',
    );

    await interpreter.streamChat(
      GATEWAY,
      MODEL,
      [],
      { onEvent: () => {} },
      composed,
    );

    const body = sentBody();
    expect(body.enable_thinking).toBe(true);
    // The level was not applied, so the declaration captured nothing.
    expect(composed.thinkingDeclaredLevel).toBeUndefined();
  });

  it('files the declared carrier when the interpreter composes the bag itself', async () => {
    // No pre-composition: the policy runs inside the interpreter, and the watcher still
    // names the declared carrier with declared provenance.
    await interpreter.streamChat(
      GATEWAY,
      MODEL,
      [],
      { onEvent: () => {} },
      {
        thinkingLevel: 'medium',
        thinkingCarrier: { field: 'enable_thinking' },
        messageId: 'msg-1',
      },
    );

    expect(sentBody().enable_thinking).toBe(true);
    expect(onlyRecord()).toMatchObject({
      level: 'medium',
      sent: true,
      carrier: 'enable_thinking',
      provenance: 'declared',
    });
  });

  it('leaves a run with no declaration exactly as it was', async () => {
    const composed = await composeChatOptions(
      GATEWAY,
      MODEL,
      { thinkingLevel: 'low', messageId: 'msg-1' },
      null,
      'hello',
    );

    await interpreter.streamChat(
      GATEWAY,
      MODEL,
      [],
      { onEvent: () => {} },
      composed,
    );

    // The generic guess still leaves the wire, and no declaration metadata exists.
    expect(sentBody().reasoning_effort).toBe('low');
    expect(composed.thinkingDeclaredLevel).toBeUndefined();
  });
});

describe('invalid budget entries in a declaration', () => {
  it('ignores the auto key whatever it says', () => {
    expect(
      parseThinkingCarrier({
        field: 'thinking_budget',
        budgets: { auto: 100, low: 1024 },
      })?.budgets,
    ).toEqual({ low: 1024 });
  });

  it('rejects a non-zero budget for off, which means zero thinking', () => {
    expect(
      parseThinkingCarrier({
        field: 'thinking_budget',
        budgets: { off: 512, medium: 4096 },
      })?.budgets,
    ).toEqual({ medium: 4096 });
    // Zero is the one valid off budget and survives.
    expect(
      parseThinkingCarrier({
        field: 'thinking_budget',
        budgets: { off: 0, medium: 4096 },
      })?.budgets,
    ).toEqual({ off: 0, medium: 4096 });
  });
});
