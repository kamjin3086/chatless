/**
 * The options bag that reaches a provider is this app's working set, not the wire body.
 * #151 was that distinction going missing: NVIDIA NIM answered
 * `Validation: Unsupported parameter(s): __schedulerLease, __requestId, streaming` because
 * every provider spread the bag into its request body behind a four-key denylist.
 *
 * These are the rules for what may cross that boundary. The provider tests next to this
 * file assert the same thing against each request body, which is where a regression would
 * be visible.
 */
import { describe, expect, it } from 'vitest';
import { PROVIDER_CONFIGS } from '../provider-field-support';
import { isAppOnlyOption, toWireOptions } from '../wireOptions';

describe('app options never become wire fields', () => {
  it('drops what only this app reads', () => {
    expect(
      toWireOptions({
        temperature: 0.4,
        streaming: true,
        conversationId: 'conversation-1',
        messageId: 'message-1',
        contextWindowTokens: 8192,
        thinkingModelSuffixes: ['-thinking'],
        thinkingLevel: 'high',
        // #128: the declaration travels in the bag so the telemetry watcher can name the
        // carrier, and is stripped here like every other app-only name.
        thinkingCarrier: { field: 'enable_thinking' },
        // #128: the level a valid declaration carried onto the wire, captured by the
        // policy at composition; app-only like the declaration itself.
        thinkingDeclaredLevel: 'off',
        __schedulerLease: true,
        __requestId: 'request-1',
        __signal: new AbortController().signal,
        __priority: 'low',
        __internal: true,
        __silentMode: true,
      }),
    ).toEqual({ temperature: 0.4 });
  });

  it('drops the parameter names this app invents and a provider renames', () => {
    expect(
      toWireOptions({
        maxTokens: 300,
        maxOutputTokens: 300,
        topP: 0.9,
        topK: 40,
        minP: 0.05,
        frequencyPenalty: 0.1,
        presencePenalty: 0.2,
        stop: ['<|im_end|>'],
        stopSequences: ['<|im_end|>'],
        format: 'json',
        numPredict: 300,
        numCtx: 8192,
        repeatLastN: 64,
        repeatPenalty: 1.1,
      }),
    ).toEqual({});
  });

  it('drops the app-shaped payloads a provider rebuilds', () => {
    expect(
      toWireOptions({
        tools: [{ name: 'read_file' }],
        toolChoice: 'auto',
        parallelToolCalls: true,
        extensions: { mcpServers: [] },
        mcpServers: [],
        options: { seed: 1 },
      }),
    ).toEqual({});
  });

  it('keeps fields that are already wire names, including provider-native ones', () => {
    expect(
      toWireOptions({
        temperature: 0,
        max_tokens: 300,
        top_p: 0.9,
        stream: false,
        thinking: { type: 'enabled', budget_tokens: 4000 },
        reasoning_effort: 'high',
        response_format: { type: 'json_object' },
      }),
    ).toEqual({
      temperature: 0,
      max_tokens: 300,
      top_p: 0.9,
      stream: false,
      thinking: { type: 'enabled', budget_tokens: 4000 },
      reasoning_effort: 'high',
      response_format: { type: 'json_object' },
    });
  });

  it('reads an absent bag as no options', () => {
    expect(toWireOptions(undefined)).toEqual({});
    expect(toWireOptions(null)).toEqual({});
  });

  it('names the rule the providers share', () => {
    expect(isAppOnlyOption('__requestId')).toBe(true);
    expect(isAppOnlyOption('maxTokens')).toBe(true);
    expect(isAppOnlyOption('format')).toBe(true);
    expect(isAppOnlyOption('max_tokens')).toBe(false);
    expect(isAppOnlyOption('temperature')).toBe(false);
  });

  it('agrees with the dialogs’ field table about which names are ours', () => {
    // `provider-field-support.ts` is where the parameter dialogs read the same names, and
    // #142 is about merging it with the request path. Until then this refuses to let the
    // two drift apart silently: a name the table can map but this rule does not know is a
    // name that would travel to the server beside its translation.
    for (const [provider, config] of Object.entries(PROVIDER_CONFIGS)) {
      for (const [genericName, wireName] of Object.entries(
        config.fieldMapping,
      )) {
        // An identity mapping whose name is already a wire field (`temperature`) is not
        // the app inventing a name. An identity mapping for an app-side name (`format`)
        // is exactly what this rule needs to see.
        if (genericName === wireName && !isAppOnlyOption(genericName)) continue;
        expect(
          isAppOnlyOption(genericName),
          `${provider}.fieldMapping.${genericName} is not recognised as an app-side name`,
        ).toBe(true);
      }
    }
  });
});
