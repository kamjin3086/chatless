/**
 * What the phone sends the model every step, as numbers (issue #269 step 0).
 *
 * The phone carries a second copy of its own story: platform rules that stay in the system
 * prompt, tool descriptions that explain strategy as well as parameters, and rejection
 * messages that repeat both. None of that was measured, so "the prompt is too heavy" was an
 * opinion and any later trim was uncheckable. This file pins the three figures that a model
 * actually receives, at the seam where they become text.
 *
 * The ceilings are today's measured value plus a little room, not an ambition. Step 4 of
 * #269 moves the strategy half into a builtin Skill and is expected to lower the first two
 * ceilings - the ceiling is lowered in the same commit that moves the prose, so the ratchet
 * only ever tightens and never fails a change that has not been made yet.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isTauri } from '@tauri-apps/api/core';
import { platform } from '@tauri-apps/plugin-os';
import { getShellGuidance } from '@/lib/utils/runtimePlatform';
import { mobileUnsupportedReason } from '@/lib/mcp/nativeTools/mobileUnsupported';
import { ANDROID_COUNTDOWN_TOOL } from '@/lib/mcp/nativeTools/androidCountdown';
import { ANDROID_DIRECTORY_TOOLS } from '@/lib/mcp/nativeTools/androidDirectory';
import { ANDROID_DOCUMENT_TOOLS } from '@/lib/mcp/nativeTools/androidDocument';
import { ANDROID_PHOTOS_TOOL } from '@/lib/mcp/nativeTools/androidPhotos';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn() }));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: vi.fn() }));

/**
 * Every `description` string inside a tool definition, including the ones on properties:
 * those are what a model reads to decide what to pass, so they cost the same as the tool's
 * own description. Walked rather than counted from source, because the injected object is the
 * thing that has a budget.
 */
function guidanceChars(node: unknown): number {
  if (Array.isArray(node))
    return node.reduce((n, item) => n + guidanceChars(item), 0);
  if (!node || typeof node !== 'object') return 0;
  let total = 0;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'description' && typeof value === 'string')
      total += value.length;
    else total += guidanceChars(value);
  }
  return total;
}

/** The block `promptBuilder` writes into every step's system prompt on a phone. */
function runtimeBlock(): { label: string; rules: string[] } {
  const g = getShellGuidance('android');
  return { label: g.platformLabel, rules: g.rules };
}

const CEILINGS = {
  /** Measured: 9 rules, 2,400 chars. Step 4 lowers this to about 800. */
  runtimeRulesChars: 2500,
  runtimeRulesLines: 9,
  /** Measured: 9,713 chars of description text over the four Android servers. */
  toolGuidanceChars: 9900,
  /** The refusal a `fs__`/`shell__` call gets on a phone: fact plus one next step. */
  mobileUnsupportedChars: 400,
};

beforeEach(() => {
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(platform).mockReturnValue('android');
});

describe('the phone model-facing guidance budget (#269)', () => {
  it('keeps the always-on platform block inside its ceiling', () => {
    const { label, rules } = runtimeBlock();
    expect(label).toBe('Android');
    expect(rules.length).toBeLessThanOrEqual(CEILINGS.runtimeRulesLines);
    const chars = rules.join('\n').length;
    expect(chars).toBeLessThanOrEqual(CEILINGS.runtimeRulesChars);
  });

  it('keeps the injected Android tool descriptions inside their ceiling', () => {
    const tools = [
      ...ANDROID_DIRECTORY_TOOLS,
      ...ANDROID_DOCUMENT_TOOLS,
      ANDROID_PHOTOS_TOOL,
      ANDROID_COUNTDOWN_TOOL,
    ];
    const chars = tools.reduce((n, tool) => n + guidanceChars(tool), 0);
    expect(chars).toBeLessThanOrEqual(CEILINGS.toolGuidanceChars);
  });

  it('keeps the advice a refused desktop tool call gives inside its ceiling', () => {
    const reason = mobileUnsupportedReason('fs', 'ls');
    expect(reason).toBeTruthy();
    expect((reason || '').length).toBeLessThanOrEqual(
      CEILINGS.mobileUnsupportedChars,
    );
  });
});
