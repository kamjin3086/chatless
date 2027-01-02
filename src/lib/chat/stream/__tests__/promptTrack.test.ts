import { describe, expect, test } from 'vitest';
import type { StreamEvent } from '@/lib/llm/types/stream-events';
import { createStreamEvent } from '@/lib/llm/types/stream-events';
import { createPromptToolTrack } from '../promptTrack';

/**
 * A format the parser already reads today (`<use_mcp_tool>`), so this file stays
 * about the wiring: whether the track turns text into calls, and whether a
 * native run is left alone.
 */
const TEXT_CALL =
  '<use_mcp_tool><server_name>mcp</server_name><tool_name>search</tool_name><arguments>{"q":"x"}</arguments></use_mcp_tool>';

function sink() {
  const seen: StreamEvent[] = [];
  return {
    seen,
    dispatch: (event: StreamEvent) => {
      seen.push(event);
    },
  };
}

function visibleText(events: StreamEvent[]): string {
  return events
    .filter((event) => event.type === 'content_token')
    .map(
      (event) =>
        (event as Extract<StreamEvent, { type: 'content_token' }>).content,
    )
    .join('');
}

describe('createPromptToolTrack', () => {
  test.each([
    ['skill', 'skill__guide', 'guide'],
    ['skill', 'skill__list', 'list'],
    ['script', 'script__run', 'run'],
    ['script', 'run', 'run'],
    ['skill', 'script__run', 'script__run'],
    ['other', 'other__run', 'other__run'],
    ['script', 'script__script__run', 'script__script__run'],
    ['script', 'tool', 'tool'],
    ['skill', 'skill__uninstall', 'skill__uninstall'],
  ])(
    'routes split fields %s / %s as %s without guessing another server',
    async (server, tool, expected) => {
      const { seen, dispatch } = sink();
      const track = createPromptToolTrack({ track: 'prompt', dispatch });
      const args = { id: 'android-scripting' };
      await track.onEvent(
        createStreamEvent.contentToken(
          `<use_mcp_tool><server_name>${server}</server_name><tool_name>${tool}</tool_name><arguments>${JSON.stringify(args)}</arguments></use_mcp_tool>`,
        ),
      );
      await track.flush();
      expect(seen.filter((e) => e.type === 'tool_call')).toMatchObject([
        {
          parsed: {
            serverName: server,
            toolName: expected,
            arguments: JSON.stringify(args),
          },
        },
      ]);
    },
  );

  test('deduplicates the same script before dispatch and keeps code text intact', async () => {
    const { seen, dispatch } = sink();
    const track = createPromptToolTrack({ track: 'prompt', dispatch });
    const source = 'const d = new Date(); JSON.stringify({iso: d.toISOString()})';
    for (const [tool, args] of [
      ['script__run', { code: source, timeoutMs: 1000 }],
      ['run', { source, timeoutMs: 1000 }],
    ]) {
      await track.onEvent(
        createStreamEvent.contentToken(
          '<tool_call>' +
            JSON.stringify({ server: 'script', tool, args }) +
            '</tool_call>',
        ),
      );
    }
    await track.flush();
    const calls = seen.filter((e) => e.type === 'tool_call');
    expect(calls).toHaveLength(1);
    expect(calls[0].parsed?.toolName).toBe('run');
    expect(JSON.parse(calls[0].parsed?.arguments ?? '{}')).toEqual({
      source,
      timeoutMs: 1000,
    });
  });

  test('a text call becomes one tool_call, and its markup never reaches the answer', async () => {
    const { seen, dispatch } = sink();
    const track = createPromptToolTrack({ track: 'prompt', dispatch });

    await track.onEvent(createStreamEvent.contentToken('prefix '));
    await track.onEvent(createStreamEvent.contentToken(TEXT_CALL));
    await track.flush();

    expect(visibleText(seen)).toBe('prefix ');
    const calls = seen.filter((event) => event.type === 'tool_call');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      type: 'tool_call',
      parsed: { serverName: 'mcp', toolName: 'search' },
    });
    expect(JSON.parse((calls[0] as any).parsed.arguments)).toEqual({ q: 'x' });
    expect((calls[0] as any).notExecuted).toBeUndefined();
  });

  test('a native run forwards the same text and executes nothing extra', async () => {
    const { seen, dispatch } = sink();
    const track = createPromptToolTrack({ track: 'native', dispatch });

    await track.onEvent(createStreamEvent.contentToken(`prefix ${TEXT_CALL}`));
    await track.flush();

    expect(seen.some((event) => event.type === 'tool_call')).toBe(false);
    expect(visibleText(seen)).toBe(`prefix ${TEXT_CALL}`);
  });

  test('a disabled run parses no text either', async () => {
    const { seen, dispatch } = sink();
    const track = createPromptToolTrack({ track: 'disabled', dispatch });

    await track.onEvent(createStreamEvent.contentToken(TEXT_CALL));
    await track.flush();

    expect(seen.some((event) => event.type === 'tool_call')).toBe(false);
    expect(visibleText(seen)).toBe(TEXT_CALL);
  });

  test('prose without a call passes through untouched', async () => {
    const { seen, dispatch } = sink();
    const track = createPromptToolTrack({ track: 'prompt', dispatch });

    await track.onEvent(createStreamEvent.contentToken('卡布奇诺的水温'));
    await track.onEvent(
      createStreamEvent.thinkingToken('thinking is not a call'),
    );
    await track.flush();

    expect(visibleText(seen)).toBe('卡布奇诺的水温');
    expect(
      seen.filter((event) => event.type === 'thinking_token'),
    ).toHaveLength(1);
    expect(seen.some((event) => event.type === 'tool_call')).toBe(false);
  });

  test('one turn parses once, even if the provider ends the stream before onComplete', async () => {
    const { seen, dispatch } = sink();
    const track = createPromptToolTrack({ track: 'prompt', dispatch });

    await track.onEvent(createStreamEvent.contentToken(TEXT_CALL));
    await track.onEvent(createStreamEvent.streamComplete());
    await track.flush();

    expect(seen.filter((event) => event.type === 'tool_call')).toHaveLength(1);
  });

  test('a look-alike nothing can read becomes a not-executed call, not silent prose', async () => {
    const { seen, dispatch } = sink();
    const track = createPromptToolTrack({ track: 'prompt', dispatch });

    // An opener without its closer: the stream must stop showing it, and no
    // handler can read a call out of it.
    await track.onEvent(createStreamEvent.contentToken('先列出文档。'));
    await track.onEvent(createStreamEvent.contentToken('<|tool_call>call:knowledge__list{}'));
    await track.flush();

    expect(visibleText(seen)).toBe('先列出文档。');
    const notExecuted = seen.filter(
      (event) => event.type === 'tool_call' && (event as any).notExecuted,
    );
    expect(notExecuted).toHaveLength(1);
    expect((notExecuted[0] as any).toolCall).toBe('<|tool_call>call:knowledge__list{}');
    // The card is the turn's output; the loop must not call it an empty answer.
    expect(track.producedOutput()).toBe(true);
  });

  test('an empty turn reports no output', async () => {
    const { dispatch } = sink();
    const track = createPromptToolTrack({ track: 'prompt', dispatch });

    await track.flush();

    expect(track.producedOutput()).toBe(false);
  });

  test('a regeneration is told not to call tools, so its text is not parsed either', async () => {
    const { seen, dispatch } = sink();
    const track = createPromptToolTrack({
      track: 'prompt',
      allowTextCalls: false,
      dispatch,
    });

    await track.onEvent(createStreamEvent.contentToken(TEXT_CALL));
    await track.flush();

    expect(seen.some((event) => event.type === 'tool_call')).toBe(false);
    expect(visibleText(seen)).toBe(TEXT_CALL);
  });
});
