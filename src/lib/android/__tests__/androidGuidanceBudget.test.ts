/**
 * What the phone sends the model, as numbers (issue #269 steps 0 and 4).
 *
 * The phone used to carry a second copy of its own story: platform rules in the system
 * prompt, tool descriptions that explained strategy as well as parameters, and rejection
 * messages that repeated both. Step 4 moved the strategy half into the phone's built-in
 * skills, and this file is what keeps that from creeping back: every figure here is measured
 * at the seam where the text becomes a string a model receives.
 *
 * Each ceiling is a measured value plus a little room, and it moves only in the commit that
 * moves the prose, so the ratchet tightens and never fails a change that has not been made.
 *
 * Measured now, after step 4:
 *
 * | what                                     | before  | now   |
 * |------------------------------------------|---------|-------|
 * | always-on platform block                 | 2,400   |   810 |
 * | injected Android tool descriptions       | 9,713   | 7,581 |
 * | rejection messages (4 Android adapters)  | 4,352   | 4,177 |
 * | the empty-search hint on a phone         |   845   |   430 |
 * | the refusal a `fs__`/`shell__` call gets |   346   |   346 |
 *
 * The prose this replaces now lives in the phone's built-in skills, under
 * `src/lib/skills/builtin/` in one SKILL.md per skill, which is
 * read on demand by `skill__guide` instead of paid for in every step - and the skill *index*
 * line is budgeted by `skillIndex.ts` itself, which `builtinSkills.test.ts` checks against
 * the shipped manifest.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isTauri } from '@tauri-apps/api/core';
import { platform } from '@tauri-apps/plugin-os';
import { platformContext } from '@/lib/mcp/prompt/platformContext';
import { builtinSkillsForPlatform } from '@/lib/skills/builtin';
import { mobileUnsupportedReason } from '@/lib/mcp/nativeTools/mobileUnsupported';
import { ANDROID_COUNTDOWN_TOOL } from '@/lib/mcp/nativeTools/androidCountdown';
import { ANDROID_DIRECTORY_TOOLS } from '@/lib/mcp/nativeTools/androidDirectory';
import { ANDROID_DOCUMENT_TOOLS } from '@/lib/mcp/nativeTools/androidDocument';
import { ANDROID_PHOTOS_TOOL } from '@/lib/mcp/nativeTools/androidPhotos';
import { androidHint } from '@/lib/mcp/pipeline/adapters/ToolsRegistryAdapter';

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
  const g = platformContext('android', {
    entries: builtinSkillsForPlatform('android').map(
      ({ id, name, description }) => ({ id, name, description, builtin: true }),
    ),
    rung: 'full',
  });
  return { label: g.platformLabel, rules: g.rules };
}

const ADAPTERS = [
  'AndroidDirectoryAdapter.ts',
  'AndroidDocumentAdapter.ts',
  'AndroidPhotosAdapter.ts',
  'AndroidCountdownAdapter.ts',
];

/**
 * The rejection texts, read out of the adapters that write them.
 *
 * A scan rather than a call, because they are string literals on the far end of a device
 * receipt, and driving every one of them through the pipeline would test the harness instead
 * of the prose. What they *do* is asserted where they are produced
 * (`src/lib/mcp/pipeline/__tests__/androidDirectory.test.ts`); what they cost is what this
 * seam can see.
 */
function rejectionMessages(): { code: string; message: string }[] {
  const out: { code: string; message: string }[] = [];
  for (const file of ADAPTERS) {
    const src = readFileSync(
      join(__dirname, '..', '..', 'mcp', 'pipeline', 'adapters', file),
      'utf8',
    );
    const pattern =
      /failure\(\s*'([A-Z_]+)',\s*(`(?:\\.|[^`])*`|'(?:\\.|[^'])*'|"(?:\\.|[^"])*")/g;
    for (const m of src.matchAll(pattern)) {
      out.push({ code: m[1], message: m[2].slice(1, -1) });
    }
  }
  return out;
}

const CEILINGS = {
  /** Six rules after adding the Android skill-use guidance; the block is what the model
   * cannot know about the device; the operational half lives in the built-in skills. */
  runtimeRulesChars: 1150,
  runtimeRulesLines: 6,
  /** Measured after step 4: 7,581 chars over the four Android servers (was 9,713). What is
   * left is the parameter contract and what each rejection code means. */
  toolGuidanceChars: 7800,
  /** The refusal a `fs__`/`shell__` call gets on a phone: fact plus one next step. */
  mobileUnsupportedChars: 400,
  /** A rejection is guidance the model asked for: the fact and one next step, no essay. */
  rejectionMessagesTotalChars: 4300,
  /** Measured: the longest is 275 (the `root` rejection, which has to carry both the names
   * that do exist and the fact that a folder's name is not a path). */
  rejectionMessageMaxChars: 300,
  /** What an empty `tools__search` says on a phone. */
  searchHintChars: 480,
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

  it('keeps every rejection to a fact and one next step', () => {
    const messages = rejectionMessages();
    // Not vacuous: the four adapters do answer with these, and a new one is checked here
    // before anything drives it.
    expect(messages.length).toBeGreaterThanOrEqual(45);
    const total = messages.reduce((n, m) => n + m.message.length, 0);
    expect(total).toBeLessThanOrEqual(CEILINGS.rejectionMessagesTotalChars);
    const tooLong = messages
      .filter((m) => m.message.length > CEILINGS.rejectionMessageMaxChars)
      .map((m) => `${m.code} (${m.message.length})`);
    expect(tooLong).toEqual([]);
  });

  it('keeps the empty-search hint to the platform fact and where files come from', () => {
    const hint = androidHint(true);
    expect(hint).toContain('Android phone');
    expect(hint).toContain('android_directory__');
    expect(hint.length).toBeLessThanOrEqual(CEILINGS.searchHintChars);
    expect(androidHint(false).length).toBeLessThanOrEqual(
      CEILINGS.searchHintChars,
    );
    // Nothing attached yet: the hint has to say what to ask for, not just what is missing.
    expect(androidHint(false)).toContain('attach');
  });
});
