/**
 * The embedded script runtime as a contribution (#324).
 *
 * The grant is the availability: default off means the tool is not advertised
 * at all, which is the whole product decision - a conversation or the global
 * switch must say "yes" before a model ever sees `script__run`.
 */
import { describe, expect, it } from 'vitest';
import {
  SCRIPT_RUN_TOOL,
  SCRIPT_RUN_TOOL_DEFINITION,
  SCRIPT_SERVER,
} from '@/lib/mcp/nativeTools/androidScript';
import {
  isPlanOnlyAllowed,
  isReplayableRead,
  toolRisk,
} from '@/lib/mcp/pipeline/policy/toolRisk';
import { createScriptExtension, SCRIPT_EXTENSION_ID } from '../contribution';

function deps(granted: boolean, platform = true) {
  return {
    isAndroidPlatform: () => platform,
    isScriptExecutionEnabled: async () => granted,
  };
}

describe('script contribution (#324)', () => {
  it('claims exactly one group carrying exactly the run tool', () => {
    const extension = createScriptExtension(deps(true));
    expect(extension.id).toBe(SCRIPT_EXTENSION_ID);
    expect(extension.defaultEnabled).toBe(true);
    expect(extension.toolGroups).toHaveLength(1);
    const [group] = extension.toolGroups;
    expect(group.server).toBe(SCRIPT_SERVER);
    expect(group.tools.map((tool) => tool.definition.name)).toEqual([
      SCRIPT_RUN_TOOL_DEFINITION.name,
    ]);
    expect(SCRIPT_RUN_TOOL).toBe('run');
  });

  it('declares the risk the one table answers, not a friendlier one', () => {
    const extension = createScriptExtension(deps(true));
    const [declared] = extension.toolGroups[0].tools;
    expect(declared.risk).toBe(toolRisk(SCRIPT_SERVER, 'run'));
    // Arbitrary code is not a read: plan mode and auto-replay stay closed.
    expect(declared.risk).toBe('unknown');
    expect(isPlanOnlyAllowed(SCRIPT_SERVER, 'run')).toBe(false);
    expect(isReplayableRead(SCRIPT_SERVER, 'run')).toBe(false);
  });

  it('is not offered off the phone or without the grant', async () => {
    const [offPhone] = createScriptExtension(deps(true, false)).toolGroups;
    // A false platform short-circuits to a plain boolean; await both shapes.
    await expect(
      Promise.resolve(offPhone.availability!({ conversationId: 'conv-1' })),
    ).resolves.toBe(false);

    const [grantedOff] = createScriptExtension(deps(false)).toolGroups;
    await expect(
      Promise.resolve(grantedOff.availability!({ conversationId: 'conv-1' })),
    ).resolves.toBe(false);

    const [grantedOn] = createScriptExtension(deps(true)).toolGroups;
    await expect(
      grantedOn.availability!({ conversationId: 'conv-1' }),
    ).resolves.toBe(true);
  });

  it('hands the pipeline an adapter for its own server', async () => {
    const [group] = createScriptExtension(deps(true)).toolGroups;
    const adapter = await group.loadAdapter!();
    expect(adapter.server).toBe(SCRIPT_SERVER);
  });
});
